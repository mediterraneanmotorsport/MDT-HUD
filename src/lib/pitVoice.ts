// Spoken orders for LMU's pit menu: "pon 60 de energía, cuatro ruedas de medio y no cambies frenos".
// Pure parsing: from the transcript and the live menu it works out which option of each entry to
// pick, and the Spanish confirmation for the radio. pitMenu (lmu_pit.rs) does the writing.
//
// Option texts come from the game already localised ("60% 19 Vueltas", "Nuevo Medio ", "P12 (+1)"),
// so values are matched against them rather than against fixed tables.

import type { PitMenuEntry } from "./pitMenu.svelte";

/** PMC ids the game uses (stable across languages). */
export const PMC = {
  fuel: 1,
  damage: 2,
  driver: 5,
  virtualEnergy: 6,
  fuelRatio: 7,
  tires: 8,
  tireFL: 13,
  tireFR: 14,
  tireRL: 15,
  tireRR: 16,
  wing: 20,
  grille: 22,
  pressFL: 25,
  pressFR: 26,
  pressRL: 27,
  pressRR: 28,
  brakeDuctF: 33,
  brakeDuctR: 34,
  replaceBrakes: 35,
} as const;

export interface PitPlan {
  /** `[pmc, optionIndex]` pairs, in the order they were said. */
  changes: [number, number][];
  /** What will be done, as short Spanish phrases for the radio. */
  said: string[];
  /** Things asked for that this car or menu cannot do. */
  problems: string[];
}

// ---------------------------------------------------------------- text

const UNITS = ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce",
  "trece", "catorce", "quince", "dieciseis", "diecisiete", "dieciocho", "diecinueve", "veinte"];
const NUM_WORDS: [string, number][] = (() => {
  const out: [string, number][] = UNITS.map((w, i) => [w, i]);
  ["veintiuno", "veintidos", "veintitres", "veinticuatro", "veinticinco", "veintiseis", "veintisiete", "veintiocho", "veintinueve"]
    .forEach((w, i) => out.push([w, 21 + i]));
  ["treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"].forEach((t, k) => {
    out.push([t, 30 + 10 * k]);
    for (let u = 1; u <= 9; u++) out.push([`${t} y ${UNITS[u]}`, 30 + 10 * k + u]);
  });
  out.push(["cien", 100], ["ciento", 100]);
  return out.sort((a, b) => b[0].length - a[0].length);
})();
const NUM_MAP = new Map(NUM_WORDS);
const NUM_RE = new RegExp(`\\b(${NUM_WORDS.map(([w]) => w).join("|")})\\b`, "g");

/** Lower case, no accents, numbers as digits ("sesenta y cinco por ciento" → "65 %"), decimals with a dot. */
export function normalizePitText(raw: string): string {
  let t = raw.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  // Whisper joins "baja dos" / "sube dos" into one word.
  t = t.replace(/\b(baja|sube)(dos|tres)\b/g, "$1 $2");
  // Whisper base: "ponmedios" (pon medios), "traceras" (traseras).
  t = t.replace(/\bpon(blandos?|medios?|duros?|mojados?|intermedios?)\b/g, "pon $1");
  t = t.replace(/\btraceras?\b/g, (w) => w.replace("trac", "tras"));
  t = t.replace(/(\d),(\d)/g, "$1.$2");
  t = t.replace(/por ?ciento/g, "%");
  t = t.replace(/\bun[ao]?\s+(?=(clic|click|punto|posicion|paso|vuelta)s?\b)/g, "1 ");
  t = t.replace(NUM_RE, (w) => String(NUM_MAP.get(w)));
  t = t.replace(/(\d+) coma (\d+)/g, "$1.$2");
  t = t.replace(/[^a-z0-9.%,;\s+-]/g, " ");
  t = t.replace(/(?<!\d)\.|\.(?!\d)/g, " ; ");
  return t.replace(/\s+/g, " ").trim();
}

/** Clauses of an order: "pon 60 de energía, cuatro ruedas de medio y no cambies frenos" → 3. */
function clauses(t: string): string[] {
  const parts = t
    .split(/[,;]|\by\b|\be\b|\btambien\b|\bademas\b|\bluego\b|\bpero\b|\bdespues\b/)
    .map((s) => s.trim())
    .filter(Boolean);
  // A part that names nothing goes on with the one before: "cambia los neumáticos delanteros y
  // pon medios" is one order about the front tyres, not "front tyres" + "four mediums".
  const out: string[] = [];
  for (const p of parts) {
    if (out.length && !TOPIC.test(p)) out[out.length - 1] += ` ${p}`;
    else out.push(p);
  }
  return out;
}

/** Words that say what a part of an order is about (the stop item it changes). */
const TOPIC = /\b(energia|bateria|ve|combustible|gasolina|fuel|litros|carburante|ratio|ruedas?|gomas?|neumaticos?|cubiertas?|delanter\w*|traser\w*|izquierd\w*|derech\w*|frenos?|discos?|pastillas|conductos?|refrigeracion|presion\w*|aleron|wing|rejilla|danos|repar\w*|arregl\w*|vueltas?)\b/;

const NEG = String.raw`\b(no|sin|ni|deja\w*|manten\w*)\b(?:\s+\S+){0,3}?\s+`;
const negated = (s: string, noun: string) => new RegExp(`${NEG}(?:${noun})`).test(s);

// Words that may sit between a noun and its value: "energía virtual al 60", "alerón en la posición 12".
const FILLER = String.raw`(?:\s+(?:virtual|al?|en|el|la|las|los|del?|hasta|para|posicion|nivel|delanter[oa]s?|traser[oa]s?|freno|frenos|izquierd[oa]s?|derech[oa]s?|que|sea|quede|unos?|unas?))*`;
const NUMBER = String.raw`(\d+(?:\.\d+)?)`;

/** The number said for `noun` in clause `s` ("60 de energía", "energía al 60"), else the only number. */
function valueFor(s: string, noun: string): number | null {
  const after = s.match(new RegExp(`(?:${noun})${FILLER}\\s+p?\\s*${NUMBER}`));
  if (after) return Number(after[1]);
  const before = s.match(new RegExp(`${NUMBER}\\s*%?(?:\\s+(?:de|del|la|el|en))*\\s+(?:${noun})`));
  if (before) return Number(before[1]);
  const all = s.match(/\d+(?:\.\d+)?/g);
  return all && all.length === 1 ? Number(all[0]) : null;
}

// ---------------------------------------------------------------- menu

const text = (e: PitMenuEntry, i: number) => (e.settings[i]?.text ?? "").trim();

function selectable(e: PitMenuEntry, i: number): boolean {
  const t = text(e, i);
  return t !== "" && t.toUpperCase() !== "INVALID" && !(e["PMC Value"] === PMC.tires && /mixed/i.test(t));
}

const options = (e: PitMenuEntry) => e.settings.map((_, i) => i).filter((i) => selectable(e, i));
const adjustable = (e: PitMenuEntry | undefined): e is PitMenuEntry => !!e && options(e).length > 1;
const firstNum = (t: string) => {
  const m = t.match(/-?\d+(?:[.,]\d+)?/);
  return m ? Number(m[0].replace(",", ".")) : NaN;
};

/** Option whose leading number is closest to `n` ("60% 19 Vueltas", "140 (+9)", "30%", "0.95"). */
function closest(e: PitMenuEntry, n: number, num: (t: string) => number = firstNum): number | null {
  let best: number | null = null;
  let dist = Infinity;
  for (const i of options(e)) {
    const v = num(text(e, i));
    if (Number.isFinite(v) && Math.abs(v - n) < dist) {
      dist = Math.abs(v - n);
      best = i;
    }
  }
  return best;
}

const findOption = (e: PitMenuEntry, re: RegExp) => options(e).find((i) => re.test(text(e, i))) ?? null;

/** `steps` selectable options away from the current one, stopping at the ends. */
function stepped(e: PitMenuEntry, steps: number): number {
  const opts = options(e);
  const at = Math.max(0, opts.indexOf(e.currentSetting));
  return opts[Math.min(opts.length - 1, Math.max(0, at + steps))];
}

const lapsOf = (t: string) => {
  const m = t.match(/(\d+)\s*(vuelta|lap)/i);
  return m ? Number(m[1]) : NaN;
};

// ---------------------------------------------------------------- orders

const WIDGET = /\b(widget|panel|overlay|hud|pantalla|radar|mapa|perfil)\b/;
const QUESTION = /^(cuant[oa]s?|cuando|como|que|quien|donde|por que|va a|hay|cual)\b/;
const ACTION = /\b(pon\w*|poner\w*|met[ea]\w*|echa\w*|carg\w*|cambi\w*|prepar\w*|organiz\w*|program\w*|configur\w*|quiero|necesito|sub[ea]\w*|baj[ae]\w*|repar\w*|arregl\w*|dej\w*|ajust\w*|llen\w*|abr\w*|cierr\w*|toques|sin)\b/;
const NOUNS = /\b(energia|bateria|ve|combustible|gasolina|fuel|litros|ruedas?|gomas?|neumaticos?|cubiertas?|blandos?|duros?|mojados?|lluvia|intermedios?|frenos?|discos?|pastillas|aleron|wing|presion(es)?|conductos?|rejilla|danos|carburante|ratio)\b/;
// Car electronics are not in the pit menu ("reparto de frenos a 54" is brake bias, not brakes).
const ELECTRONICS = /\b(electronica|reparto|bias|balance|migracion|freno motor|freno de motor|tc|tc2|abs|mapa|traccion|regen\w*|estabilizadora|arb)\b/;
const RIVAL = /\b(lleva\w*|tiene\w*|va|van|rival|lider|piloto|coche|el de|los de)\b/;
const READBACK =/\b(que|como)\b.*\b(tengo|esta|hay|llevo|has puesto|queda)\b.*\b(parada|menu de boxes)\b|\b(resumen|repasa\w*|repite\w*|lee\w*|dime)\b.*\b(parada|menu de boxes)\b/;

/** A request to read back how the stop is set up ("¿qué tengo en la parada?"). */
export function isPitReadback(raw: string): boolean {
  return READBACK.test(normalizePitText(raw));
}

/** Cheap check, without the menu, of whether a phrase is an order for the pit menu. */
export function looksLikePitCommand(raw: string): boolean {
  const t = normalizePitText(raw);
  if (!t || WIDGET.test(t) || ELECTRONICS.test(t) || !NOUNS.test(t)) return false;
  // Terse orders over the radio have no verb: "alerón en P12", "presiones a 140", "delanteras de duro".
  const value = /\d|\b(bland|medi[oa]s?\b|dur[oa]s?\b|mojad|lluvia|intermedi|abiert|cerrad)/.test(t);
  if (QUESTION.test(t)) return false;
  if (ACTION.test(t)) return true;
  // Without a verb it must be a bare value, not a remark or question about someone else.
  return value && !raw.includes("?") && !RIVAL.test(t);
}

type Wheels = { ids: number[]; name: string; plural: boolean };

/** Which wheels a clause means: all four unless it says front/rear/left/right. */
function wheelsIn(s: string, ids: readonly [number, number, number, number]): Wheels {
  const [fl, fr, rl, rr] = ids;
  const front = /\bdelanter|\bdelante\b/.test(s);
  const rear = /\btraser|\bdetras\b|\batras\b/.test(s);
  const left = /\bizquierd/.test(s);
  const right = /\bderech/.test(s);
  if (front && !rear) {
    if (left && !right) return { ids: [fl], name: "delantera izquierda", plural: false };
    if (right && !left) return { ids: [fr], name: "delantera derecha", plural: false };
    return { ids: [fl, fr], name: "delanteras", plural: true };
  }
  if (rear && !front) {
    if (left && !right) return { ids: [rl], name: "trasera izquierda", plural: false };
    if (right && !left) return { ids: [rr], name: "trasera derecha", plural: false };
    return { ids: [rl, rr], name: "traseras", plural: true };
  }
  if (left && !right) return { ids: [fl, rl], name: "izquierdas", plural: true };
  if (right && !left) return { ids: [fr, rr], name: "derechas", plural: true };
  return { ids: [fl, fr, rl, rr], name: "", plural: true };
}

const COMPOUNDS: { spoken: RegExp; option: RegExp }[] = [
  { spoken: /\bintermedi/, option: /inter/i },
  { spoken: /\b(mojad\w*|lluvia|agua|wet)\b/, option: /moj|wet|lluv|rain/i },
  { spoken: /\b(bland\w*|soft)\b/, option: /bland|soft/i },
  { spoken: /\b(medi[oa]s?|medium)\b/, option: /medi/i },
  { spoken: /\b(dur[oa]s?|hard)\b/, option: /dur|hard/i },
];

/** Option of a tyre entry for the compound named in `s` (or `hint`), preferring new tyres. */
function tyreOption(e: PitMenuEntry, s: string, hint: string): number | null {
  const said = COMPOUNDS.find((c) => c.spoken.test(s)) ?? COMPOUNDS.find((c) => c.spoken.test(hint));
  if (!said) return null;
  const matches = options(e).filter((i) => said.option.test(text(e, i)));
  const used = /\busad/.test(s);
  return matches.find((i) => /usad|used/i.test(text(e, i)) === used) ?? matches[0] ?? null;
}

const compoundName = (t: string) => t.replace(/\b(nuev[oa]s?|new|usad[oa]s?|used)\b/gi, "").trim().toLowerCase();
const pct = (t: string) => t.replace(/%/g, " por ciento").replace(/\s+/g, " ").trim();

/**
 * LMU's energy option ("5% 1 Vuelta", "100 % / 37 vueltas") as the radio says it: "energía
 * virtual al 5 por ciento, para 1 vuelta". Null when the text is not like that.
 */
export function veSaid(t: string): string | null {
  const m = t.replace(/\u00a0/g, " ").match(/^\s*(\d+(?:[.,]\d+)?)\s*%\s*[\/(,-]?\s*(\d+(?:[.,]\d+)?)\s*(?:vueltas?|laps?)?/i);
  if (!m) return null;
  const laps = m[2].replace(".", ",");
  return `energía virtual al ${m[1].replace(".", ",")} por ciento, para ${laps} ${laps === "1" ? "vuelta" : "vueltas"}`;
}

/**
 * Parses an order for the pit menu. Returns null when the phrase is not one (it then goes on to
 * the other voice commands and questions). `compoundHint` is the compound fitted now, used for
 * "cambia las ruedas" without naming one.
 */
export function parsePitCommand(raw: string, menu: PitMenuEntry[], compoundHint = ""): PitPlan | null {
  if (!looksLikePitCommand(raw)) return null;
  const byId = new Map(menu.map((e) => [e["PMC Value"], e]));
  const plan: PitPlan = { changes: [], said: [], problems: [] };
  const hint = normalizePitText(compoundHint);
  const set = (pmc: number, i: number | null) => {
    if (i == null) return false;
    plan.changes.push([pmc, i]);
    return true;
  };

  for (const s of clauses(normalizePitText(raw))) {
    // Fuel ratio first: "relación de carburante" also says "carburante".
    if (/\b(carburante|ratio)\b/.test(s)) {
      const e = byId.get(PMC.fuelRatio);
      const n = valueFor(s, "carburante|ratio");
      if (!adjustable(e)) plan.problems.push("este coche no tiene relación de carburante");
      else if (n == null) plan.problems.push("no he entendido la relación de carburante");
      else if (set(PMC.fuelRatio, closest(e, n))) plan.said.push(`relación de carburante ${text(e, plan.changes.at(-1)![1])}`);
    } else if (/\b(energia|bateria|ve|combustible|gasolina|fuel|litros)\b/.test(s) || /\b(carg|echa)\w*\b.*\bvueltas?\b/.test(s)) {
      const ve = byId.get(PMC.virtualEnergy);
      const fuel = byId.get(PMC.fuel);
      const [id, e] = adjustable(ve) ? [PMC.virtualEnergy, ve] : adjustable(fuel) ? [PMC.fuel, fuel] : [0, undefined];
      if (!e) {
        plan.problems.push("no veo la energía en el menú de boxes");
        continue;
      }
      let i: number | null = null;
      const laps = s.match(/(\d+)\s*vueltas?/);
      if (/\b(llen\w*|tope|maximo|completa|full)\b/.test(s)) i = options(e).at(-1) ?? null;
      else if (laps) i = options(e).find((o) => lapsOf(text(e, o)) >= Number(laps[1])) ?? options(e).at(-1) ?? null;
      else {
        const n = valueFor(s, "energia|bateria|ve|combustible|gasolina|fuel|litros");
        if (n != null) i = closest(e, n);
      }
      if (i == null) plan.problems.push("no he entendido cuánta energía");
      else {
        set(id, i);
        const t = text(e, i);
        plan.said.push(
          id === PMC.virtualEnergy
            ? veSaid(t) ?? `energía virtual ${pct(t)}`
            : `combustible ${t}`,
        );
      }
    }

    // Brake ducts before brakes: "conductos de freno" also says "freno".
    if (/\bconductos?\b|\brefrigeracion\b/.test(s)) {
      const front = /\bdelanter/.test(s);
      const rear = /\btraser/.test(s);
      const ids = front && !rear ? [PMC.brakeDuctF] : rear && !front ? [PMC.brakeDuctR] : [PMC.brakeDuctF, PMC.brakeDuctR];
      const n = valueFor(s, "conductos?|refrigeracion");
      let phrase = "";
      for (const id of ids) {
        const e = byId.get(id);
        if (!adjustable(e)) continue;
        const i = /\b(abiert|abr)/.test(s) && n == null ? findOption(e, /abiert|open/i)
          : /\b(cerrad|cierr)/.test(s) && n == null ? findOption(e, /cerrad|clos/i)
          : n != null ? closest(e, n) : null;
        if (set(id, i)) phrase = pct(text(e, i!)).toLowerCase();
      }
      const which = ids.length === 2 ? "" : ids[0] === PMC.brakeDuctF ? " delanteros" : " traseros";
      if (phrase) plan.said.push(`conductos de freno${which} ${/^\d/.test(phrase) ? `al ${phrase}` : `${phrase}s`}`);
      else plan.problems.push("no he entendido los conductos de freno");
    } else if (/\b(frenos?|discos?|pastillas)\b/.test(s)) {
      const e = byId.get(PMC.replaceBrakes);
      if (!adjustable(e)) plan.problems.push("este coche no permite cambiar frenos");
      else if (negated(s, "frenos?|discos?|pastillas")) {
        if (set(PMC.replaceBrakes, findOption(e, /^no\b/i) ?? 0)) plan.said.push("sin cambio de frenos");
      } else if (/\b(cambi\w*|nuev\w*|pon\w*|si|met\w*)\b/.test(s)) {
        if (set(PMC.replaceBrakes, findOption(e, /^(s[ií]|yes)(?![a-z])/i))) plan.said.push("cambio de frenos");
      }
    }

    if (/\b(ruedas?|gomas?|neumaticos?|cubiertas?|blandos?|duros?|mojados?|lluvia|intermedios?|medios?)\b/.test(s) && !/\bpresion/.test(s)) {
      const w = wheelsIn(s, [PMC.tireFL, PMC.tireFR, PMC.tireRL, PMC.tireRR]);
      const all = w.ids.length === 4;
      const ids = all && byId.has(PMC.tires) ? [PMC.tires] : w.ids;
      const keep = negated(s, "ruedas?|gomas?|neumaticos?|cubiertas?|cambi\\w*");
      if (!keep && !COMPOUNDS.some((c) => c.spoken.test(s)) && !/\b(cambi|nuev)\w*/.test(s)) continue;
      let name = "";
      for (const id of ids) {
        const e = byId.get(id);
        if (!adjustable(e)) continue;
        const i = keep ? findOption(e, /sin cambio|no change/i) ?? 0 : tyreOption(e, s, hint);
        if (set(id, i)) name = compoundName(text(e, i!));
      }
      const asked = s.match(/\b(bland\w*|medi[oa]s?|dur[oa]s?|mojad\w*|lluvia|intermedi\w*)\b/)?.[1];
      if (!name) {
        plan.problems.push(
          keep ? "no puedo dejar esas ruedas sin cambiar"
          : asked ? `este coche no tiene neumático ${asked.replace(/s$/, "").replace("lluvia", "de lluvia")}`
          : "no he entendido qué compuesto quieres",
        );
      }
      else if (keep) plan.said.push(all ? "sin cambio de ruedas" : `sin cambiar las ${w.name}`);
      else plan.said.push(all ? `cuatro ruedas de ${name}` : `${w.plural ? "ruedas" : "rueda"} ${w.name} de ${name}`);
    }

    if (/\b(presion\w*)\b/.test(s)) {
      const w = wheelsIn(s, [PMC.pressFL, PMC.pressFR, PMC.pressRL, PMC.pressRR]);
      const rel = /\b(sub\w*|baj\w*)\b/.test(s) ? (/\bsub/.test(s) ? 1 : -1) : 0;
      const n = valueFor(s, "presion\\w*");
      let last = "";
      for (const id of w.ids) {
        const e = byId.get(id);
        if (!adjustable(e)) continue;
        const i = rel ? stepped(e, rel * (n ?? 1)) : n != null ? closest(e, n) : null;
        if (set(id, i)) last = String(firstNum(text(e, i!)));
      }
      const where = w.name ? ` ${w.name}` : "";
      if (!last) plan.problems.push("no he entendido las presiones");
      else plan.said.push(`presiones${where} a ${last}`);
    }

    if (/\b(aleron|wing)\b/.test(s)) {
      const e = byId.get(PMC.wing);
      const rel = /\b(sub\w*|mas)\b/.test(s) ? 1 : /\b(baj\w*|menos)\b/.test(s) ? -1 : 0;
      const n = valueFor(s, "aleron|wing");
      const i = !adjustable(e) ? null : rel ? stepped(e, rel * (n ?? 1)) : n != null ? closest(e, n, (t) => firstNum(t.replace(/^p/i, ""))) : null;
      if (set(PMC.wing, i)) plan.said.push(`alerón en ${text(e!, i!).split(" ")[0]}`);
      else plan.problems.push(adjustable(e) ? "no he entendido el alerón" : "el alerón no se puede tocar en este coche");
    }

    if (/\brejilla\b/.test(s)) {
      const e = byId.get(PMC.grille);
      const rel = /\b(sub\w*|abr\w*)\b/.test(s) ? 1 : /\b(baj\w*|cierr\w*)\b/.test(s) ? -1 : 0;
      const n = valueFor(s, "rejilla");
      const i = !adjustable(e) ? null : rel && n == null ? stepped(e, rel) : n != null ? closest(e, n) : null;
      if (set(PMC.grille, i)) plan.said.push(`rejilla en ${firstNum(text(e!, i!))}`);
      else plan.problems.push(adjustable(e) ? "no he entendido la rejilla" : "este coche no tiene rejilla ajustable");
    }

    if (/\b(danos|repar\w*|arregl\w*)\b/.test(s)) {
      const e = byId.get(PMC.damage);
      if (!adjustable(e)) plan.problems.push("no hay daños que reparar");
      else if (negated(s, "danos|repar\\w*|arregl\\w*")) {
        if (set(PMC.damage, findOption(e, /^no\b|ningun|none/i) ?? 0)) plan.said.push("sin reparar daños");
      } else if (set(PMC.damage, findOption(e, /^(?!no\b).*(repar|todo|all|fix|s[ií])/i) ?? options(e).at(-1) ?? null)) {
        plan.said.push(`reparación: ${text(e, plan.changes.at(-1)![1]).toLowerCase()}`);
      }
    }
  }

  return plan.changes.length || plan.problems.length ? plan : null;
}

/** How the stop is set up, for the radio ("energía al 60 por ciento, cuatro ruedas de medio…"). */
export function describePitMenu(menu: PitMenuEntry[]): string[] {
  const byId = new Map(menu.map((e) => [e["PMC Value"], e]));
  const cur = (id: number) => {
    const e = byId.get(id);
    return e ? text(e, e.currentSetting) : "";
  };
  const out: string[] = [];
  const ve = cur(PMC.virtualEnergy);
  const veText = ve ? veSaid(ve) : null;
  if (veText) out.push(veText);
  else if (cur(PMC.fuel)) out.push(`combustible ${cur(PMC.fuel)}`);

  const wheels = [PMC.tireFL, PMC.tireFR, PMC.tireRL, PMC.tireRR].map(cur);
  const noChange = (t: string) => /sin cambio|no change/i.test(t) || t === "";
  if (wheels.every((t) => t === wheels[0])) {
    out.push(noChange(wheels[0]) ? "sin cambio de ruedas" : `cuatro ruedas de ${compoundName(wheels[0])}`);
  } else {
    const axle = (a: string, b: string, name: string) =>
      a === b ? (noChange(a) ? `${name} sin cambiar` : `${name} de ${compoundName(a)}`) : `${name} mixtas`;
    out.push(`${axle(wheels[0], wheels[1], "delanteras")}, ${axle(wheels[2], wheels[3], "traseras")}`);
  }
  const brakes = cur(PMC.replaceBrakes);
  if (brakes) out.push(/^s[ií]|yes/i.test(brakes) ? "cambio de frenos" : "sin cambio de frenos");
  return out;
}
