// The pit stop from the deck: what each key of BOXES and its pages (fuel, tyres) shows and changes,
// read from LMU's pit menu (/__deck/pit, an array of entries { "PMC Value", currentSetting,
// settings: [{ text }] }), plus the tyre advice and the «box now» warning. Pure: no I/O here.

import { COLORS } from "./keyImage.mjs";
import { PIT_ROWS } from "./presets.mjs";

/** PMC ids (src/lib/pitVoice.ts PMC). */
export const PMC = { fuel: 1, damage: 2, driver: 5, ve: 6, ratio: 7, tires: 8, fl: 13, fr: 14, rl: 15, rr: 16, brakes: 35 };
export const WHEEL_PMC = [PMC.fl, PMC.fr, PMC.rl, PMC.rr];
export const WHEEL_NAMES = ["DEL. IZQ.", "DEL. DER.", "TRAS. IZQ.", "TRAS. DER."];

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const comma = (v, d = 1) => v.toFixed(d).replace(".", ",");

// ---- The menu -------------------------------------------------------------------------------------

export const entryOf = (menu, pmc) => (Array.isArray(menu) ? menu.find((e) => e["PMC Value"] === pmc) ?? null : null);
export const optText = (e, i) => String(e?.settings?.[i]?.text ?? "").trim();
const currentText = (e) => (e ? optText(e, e.currentSetting) : "");

/** Options the player may pick (as lmu_pit.rs selectable): not empty, not INVALID, not «Mixed». */
export function selectable(e, i) {
  const t = optText(e, i);
  return t !== "" && !/^invalid$/i.test(t) && !(e["PMC Value"] === PMC.tires && /mixed|mixt/i.test(t));
}

/** Option `step` selectable places from the current one, stopping at the ends; null if none. */
export function stepTarget(e, step) {
  if (!e) return null;
  const last = (e.settings?.length ?? 1) - 1;
  let target = Math.max(0, Math.min(last, e.currentSetting + step));
  while (target !== e.currentSetting && !selectable(e, target)) target += step > 0 ? -1 : 1;
  return target === e.currentSetting ? null : target;
}

/** Next selectable option going round (a toggle or a compound list); null if there is no other. */
export function cycleTarget(e) {
  const n = e?.settings?.length ?? 0;
  for (let k = 1; k < n; k++) {
    const i = (e.currentSetting + k) % n;
    if (selectable(e, i)) return i;
  }
  return null;
}

/** The fuel row of this car: virtual energy when it has it, else litres. */
export function fuelPmc(menu) {
  const ve = entryOf(menu, PMC.ve);
  return ve && ve.settings?.filter((_, i) => selectable(ve, i)).length > 1 ? PMC.ve : PMC.fuel;
}

/** A key's row setting: a PMC number, or "fuel" (energy or litres, whichever the car uses). */
export const rowPmc = (row, menu) => (row === "fuel" ? fuelPmc(menu) : Number(row ?? PMC.fuel));

/** "60% 19 Vueltas" → { value: "60%", laps: "19 V" }; "40.0 L (12 laps)" → { value: "40 L", laps: "12 V" }. */
export function fuelOption(text) {
  const t = String(text ?? "").trim();
  const laps = t.match(/(\d+(?:[.,]\d+)?)\s*(?:vueltas?|laps?)/i);
  const amount = t.match(/^(\d+(?:[.,]\d+)?)\s*(%|l\b|litros?)?/i);
  let value = t;
  if (amount) {
    const n = Number(amount[1].replace(",", "."));
    const unit = amount[2] ? (amount[2] === "%" ? "%" : " L") : "";
    value = `${Number.isInteger(n) ? n : comma(n)}${unit}`;
  }
  return { value, laps: laps ? `${Math.round(Number(laps[1].replace(",", ".")))} V` : "" };
}

// ---- Compounds ------------------------------------------------------------------------------------

/** id, matches the option text, the word on the key, its colour (src/lib/brands.ts compoundStyle). */
export const COMPOUNDS = [
  ["wet", /wet|lluv|moj|rain/i, "LLUVIA", "#3b8cff"],
  ["inter", /inter/i, "INTER", "#2fbf5b"],
  ["soft", /soft|bland/i, "BLANDO", "#ffffff"],
  ["medium", /med/i, "MEDIO", "#f5c518"],
  ["hard", /hard|dur/i, "DURO", "#ef3b3b"],
];
export const isNoChange = (t) => t === "" || /sin cambio|no change|^no$/i.test(String(t).trim());
export const compoundOf = (t) => (isNoChange(t) ? null : COMPOUNDS.find(([, re]) => re.test(t))?.[0] ?? null);
const compoundWord = (id) => COMPOUNDS.find(([c]) => c === id)?.[2] ?? "?";
const compoundColor = (id) => COMPOUNDS.find(([c]) => c === id)?.[3] ?? COLORS.text;

/** What a tyre option says on a key: { word, used, color }. */
function tyreWord(t) {
  if (isNoChange(t)) return { word: "SIN CAMBIO", used: false, color: COLORS.dim };
  const id = compoundOf(t);
  if (!id) return { word: t.toUpperCase().slice(0, 10), used: false, color: COLORS.text };
  return { word: compoundWord(id), used: /usad|used/i.test(t), color: compoundColor(id) };
}

/** Option of a wheel entry for compound `id` (new before used) or for «no change» (id null). */
export function tyreOptionIndex(e, id) {
  if (!e) return null;
  const opts = (e.settings ?? []).map((_, i) => i).filter((i) => selectable(e, i));
  if (id == null) return opts.find((i) => isNoChange(optText(e, i))) ?? null;
  const fit = opts.filter((i) => compoundOf(optText(e, i)) === id);
  return fit.find((i) => !/usad|used/i.test(optText(e, i))) ?? fit[0] ?? null;
}

/** The compounds this car can fit now (from the front-left entry). */
export function availableCompounds(menu) {
  const e = entryOf(menu, PMC.fl) ?? entryOf(menu, PMC.tires);
  if (!e) return null;
  return [...new Set(e.settings.map((_, i) => i).filter((i) => selectable(e, i)).map((i) => compoundOf(optText(e, i))).filter(Boolean))];
}

/** The four wheels as set in the menu, in words: "4 MEDIO", "SIN CAMBIO" or the two axles. */
export function tyresSummary(menu) {
  const t = WHEEL_PMC.map((p) => currentText(entryOf(menu, p)));
  if (t.every((x) => !x)) return null;
  const w = t.map(tyreWord);
  const same = (a, b) => a.word === b.word;
  if (w.every((x) => same(x, w[0]))) {
    return w[0].word === "SIN CAMBIO" ? { value: "SIN CAMBIO", sub: "las 4 igual", color: COLORS.dim } : { value: w[0].word, sub: "las 4", color: w[0].color };
  }
  // Mixed: one line per axle, large enough to read.
  const axle = (a, b, name) =>
    same(a, b) ? { text: `${name} ${a.word === "SIN CAMBIO" ? "IGUAL" : a.word}`, color: a.word === "SIN CAMBIO" ? COLORS.dim : a.color } : { text: `${name} MIXTA`, color: COLORS.text };
  return { value: "MIXTO", lines: [axle(w[0], w[1], "DEL"), axle(w[2], w[3], "TRAS")], color: COLORS.text };
}

// ---- Tyre advice ------------------------------------------------------------------------------------

/** Remaining tread under which a tyre is worth changing (as src/lib/pitAdvisor.ts). */
const WORN_AT_END = 0.3;
const WORN_NOW = 0.6;

/** Laps after a stop at the end of this lap; null outside a race. */
function lapsAfterStop(snap) {
  const st = snap?.strategy;
  if (snap?.session?.kind !== "race" || !(st?.lapsRemaining > 0)) return null;
  const len = snap.session?.trackLength;
  const frac = len > 0 ? Math.min(1, Math.max(0, (snap.player?.lapDist ?? 0) / len)) : 0;
  return Math.max(0, st.lapsRemaining - (1 - frac));
}

/**
 * The dry compound for this track temperature and stint: hot track or a long stint → hard, cold
 * track and a short one → soft, else medium; the nearest one the car has.
 */
export function dryCompound(trackTemp, laps, have = null) {
  const t = num(trackTemp);
  let want = "medium";
  if ((t != null && t >= 38) || (laps != null && laps >= 30)) want = "hard";
  else if (t != null && t <= 22 && (laps == null || laps <= 15)) want = "soft";
  if (!have) return want;
  const order = { soft: ["soft", "medium", "hard"], medium: ["medium", "hard", "soft"], hard: ["hard", "medium", "soft"] }[want];
  return order.find((c) => have.includes(c)) ?? null;
}

/** The compound on the car now (front axle). */
const fittedCompound = (p) => compoundOf(p?.frontCompound ?? p?.wheels?.[0]?.compound ?? "");

/**
 * The tyres no longer fit the track: "wet" (slicks on a wet track) or "dry" (wets on a dry one),
 * as src/lib/spotterFilters.ts evaluateRainTyreStrategy; null while they fit.
 */
export function tyreSwitch(snap) {
  const p = snap?.player;
  if (!p) return null;
  const w = snap.session?.weather ?? {};
  const rain = num(w.raining) ?? 0;
  const wet = num(w.avgWetness) ?? 0;
  const fitted = fittedCompound(p);
  const onWets = fitted === "wet" || fitted === "inter";
  if (!onWets && (wet >= 0.3 || (rain >= 0.35 && wet >= 0.18))) return "wet";
  if (onWets && wet < 0.08 && rain < 0.05) return "dry";
  return null;
}

/**
 * Which tyres to fit at the stop: { wheels: [compound id or null (no change) ×4], value, sub,
 * color, why }. Rain → wets (tyreSwitch), a drying track → slicks, else by wear to the end (as
 * src/lib/pitAdvisor.ts adviseStop), with the compound from the track temperature and the laps
 * left. null without the car's data.
 */
export function adviseTyres(snap, menu = null) {
  const p = snap?.player;
  if (!p || !Array.isArray(p.wheels) || p.wheels.length !== 4) return null;
  const w = snap.session?.weather ?? {};
  const have = availableCompounds(menu);
  const fitted = fittedCompound(p);
  const onWets = fitted === "wet" || fitted === "inter";
  const laps = lapsAfterStop(snap);
  const all = (id, why) => (id ? { wheels: [id, id, id, id], value: compoundWord(id), sub: "las 4", color: compoundColor(id), why } : null);

  const change = tyreSwitch(snap);
  if (change === "wet") {
    const id = !have || have.includes("wet") ? "wet" : have.includes("inter") ? "inter" : null;
    return all(id, "pista mojada") ?? { wheels: [null, null, null, null], value: "SIN LLUVIA", sub: "no hay de agua", color: COLORS.orange, why: "pista mojada" };
  }
  if (change === "dry") return all(dryCompound(w.trackTemp, laps, have), "pista seca");

  const st = snap.strategy ?? {};
  const end = p.wheels.map((x, i) => {
    const per = st.tyreSamples > 0 ? num(st.tyreWearPerLap?.[i]) : null;
    if (per != null && laps != null) return (x.wear ?? 1) - per * laps;
    return (x.wear ?? 1) >= WORN_NOW ? 1 : 0;
  });
  const front = Math.min(end[0], end[1]) < WORN_AT_END;
  const rear = Math.min(end[2], end[3]) < WORN_AT_END;
  if (!front && !rear) return { wheels: [null, null, null, null], value: "SIN CAMBIO", sub: "aguantan", color: COLORS.green, why: "las ruedas aguantan" };
  const id = onWets ? fitted : dryCompound(w.trackTemp, laps, have);
  if (!id) return null;
  if (front && rear) return all(id, "no aguantan");
  return {
    wheels: front ? [id, id, null, null] : [null, null, id, id],
    value: compoundWord(id),
    sub: front ? "delanteras" : "traseras",
    color: compoundColor(id),
    why: front ? "las delanteras no aguantan" : "las traseras no aguantan",
  };
}

/** The menu changes ([pmc, option] pairs) that fit the advice; null if the menu cannot. */
export function adviceChanges(advice, menu) {
  if (!advice) return null;
  const out = [];
  for (let i = 0; i < 4; i++) {
    const e = entryOf(menu, WHEEL_PMC[i]);
    const idx = tyreOptionIndex(e, advice.wheels[i]);
    if (idx == null) return null;
    if (idx !== e.currentSetting) out.push([WHEEL_PMC[i], idx]);
  }
  return out;
}

// ---- «Box now» -------------------------------------------------------------------------------------

/**
 * In a race, when the fuel or energy will not reach the end: "now" (less than 1,2 laps left in the
 * tank: stop this lap) or "soon" (less than 2,5); null otherwise.
 */
export function pitDue(snap) {
  const st = snap?.strategy;
  const p = snap?.player;
  if (snap?.session?.kind !== "race" || !st || !p || !(st.lapsRemaining > 0)) return null;
  const ve = p.virtualEnergy > 0 && st.vePerLap > 0;
  const left = ve ? num(st.lapsOfVe) : st.fuelPerLap > 0 ? num(st.lapsOfFuel) : null;
  if (left == null || left + 0.05 >= st.lapsRemaining) return null;
  return left < 1.2 ? "now" : left < 2.5 ? "soon" : null;
}

// ---- Damage -----------------------------------------------------------------------------------------

/** Damage worth a repair (repair-screen fraction). */
export const DAMAGE_MIN = 0.05;

/** The worst damage now, 0..1, and where: { level, where: "aero" | "susp" }. */
export function damageOf(snap) {
  const d = snap?.player?.damage;
  if (!d) return { level: 0, where: "aero" };
  const aero = num(d.aero) ?? 0;
  const susp = Math.max(0, ...(Array.isArray(d.suspension) ? d.suspension.map((x) => num(x) ?? 0) : []));
  return { level: Math.max(aero, susp), where: aero >= susp ? "aero" : "susp" };
}

/** «No», «No reparar», «Do not repair»…: an option that repairs nothing. */
const noRepair = (t) => /^(no\b|ningun|none|do not|don'?t)|sin repar/i.test(String(t ?? "").trim());

/** Whether the stop repairs now: true / false, null without the damage row. */
export function repairSet(menu) {
  const e = entryOf(menu, PMC.damage);
  if (!e) return null;
  const t = currentText(e);
  return t !== "" && !noRepair(t);
}

/** The option that repairs the most («Reparar todo», else the last one that repairs); null if none. */
export function repairTarget(menu) {
  const e = entryOf(menu, PMC.damage);
  if (!e) return null;
  const opts = (e.settings ?? []).map((_, i) => i).filter((i) => selectable(e, i) && !noRepair(optText(e, i)));
  return opts.find((i) => /todo|all|complet/i.test(optText(e, i))) ?? opts.at(-1) ?? null;
}

/**
 * The damage row of the pit menu with the car's damage: blinks while the car is damaged and the
 * stop does not repair it; green once it does.
 */
function damageFace(e, menu, snap) {
  const { level, where } = damageOf(snap);
  const pct = `${Math.round(level * 100)}%`;
  const part = where === "aero" ? "aero" : "suspensión";
  if (repairSet(menu)) return { icon: "wrench", value: "REPARA", color: COLORS.green, sub: `${pct} ${part}`, border: COLORS.green };
  const color = level >= 0.3 ? COLORS.red : COLORS.orange;
  return { icon: "wrench", value: pct, color, sub: e ? `${part}: sin reparar` : `${part}: sin menú`, alert: color };
}

// ---- Faces ----------------------------------------------------------------------------------------

const PIT_ICON = { 1: "pump", 6: "battery", 8: "tyre", 2: "wrench", 35: "brake", 7: "gauge", 5: "driver" };
const MISSING = { lines: [], accent: COLORS.dim };

/**
 * A pit menu key. Settings: row (PMC or "fuel"), step (±n or "cycle"), and how it looks:
 *   view "step"  the step drawn large ("−10", the unit under it): the +/− keys of a page
 *   view "value" the option now, large (the middle key of the fuel page)
 *   else         the option now with the row and the step under it (a key set up by hand)
 * `hide` "1": an empty key when the car's menu has no such row.
 * With `snap`, the damage row shows the car's damage and blinks while the stop does not repair it.
 */
export function pitFace(s, menu, snap = null) {
  const damaged = snap && s.view !== "step" && s.view !== "value" && rowPmc(s.row, menu) === PMC.damage && damageOf(snap).level >= DAMAGE_MIN;
  return damaged ? damageFace(entryOf(menu, PMC.damage), menu, snap) : plainPitFace(s, menu);
}

function plainPitFace(s, menu) {
  const pmc = rowPmc(s.row, menu);
  const [, short] = PIT_ROWS[pmc] ?? PIT_ROWS[1];
  const e = entryOf(menu, pmc);
  const icon = PIT_ICON[pmc] ?? "pump";
  if (s.step === "cycle") {
    if (!e) return s.hide === "1" ? MISSING : { label: short, icon, value: "—", color: COLORS.dim };
    const t = currentText(e) || "—";
    return { icon, value: t.toUpperCase(), sub: short };
  }
  const step = Number(s.step ?? 1) || 1;
  const sign = step > 0 ? `+${step}` : `−${Math.abs(step)}`;
  const isFuel = pmc === PMC.fuel || pmc === PMC.ve;
  if (s.view === "step") {
    if (!e && s.hide === "1") return MISSING;
    return { value: sign, sub: pmc === PMC.ve ? "% energía" : pmc === PMC.fuel ? "litros" : short, color: step > 0 ? COLORS.green : COLORS.orange, bigSub: false };
  }
  if (s.view === "value") {
    const label = pmc === PMC.ve ? "ENERGÍA" : pmc === PMC.fuel ? "GASOLINA" : short;
    if (!e) return { label, badge: icon, value: "—", sub: "sin menú", color: COLORS.dim };
    const o = isFuel ? fuelOption(currentText(e)) : { value: currentText(e), laps: "" };
    return { label, badge: icon, value: o.value || "—", sub: o.laps || " ", subColor: COLORS.text, bigSub: !!o.laps };
  }
  if (!e) return s.hide === "1" ? MISSING : { icon, value: "—", sub: `${short} ${sign}`, color: COLORS.dim };
  const text = currentText(e) || "—";
  return { icon, value: isFuel ? fuelOption(text).value : text, sub: `${short} ${sign}` };
}

/** A BOXES key that opens a page ("fuel" or "tyres"): what is set now, and a mark that it opens. */
export function boxMenuFace(sub, menu) {
  if (sub === "fuel") {
    const pmc = fuelPmc(menu);
    const label = pmc === PMC.ve ? "ENERGÍA" : "GASOLINA";
    const e = entryOf(menu, pmc);
    if (!e) return { label, badge: pmc === PMC.ve ? "battery" : "pump", value: "—", sub: "sin menú", color: COLORS.dim, more: true };
    const o = fuelOption(currentText(e));
    return { label, badge: pmc === PMC.ve ? "battery" : "pump", value: o.value || "—", sub: o.laps || "cargar", subColor: COLORS.text, bigSub: true, more: true };
  }
  const t = tyresSummary(menu);
  if (!t) return { label: "RUEDAS", badge: "tyre", value: "—", sub: "sin menú", color: COLORS.dim, more: true };
  if (t.lines) return { label: "RUEDAS", badge: "tyre", lines: t.lines, more: true };
  return { label: "RUEDAS", badge: "tyre", value: t.value, color: t.color, sub: t.sub, more: true };
}

/** One wheel (or «LAS 4» with PMC 8) on the tyre page: the compound set for it. */
export function wheelFace(pmc, menu) {
  const i = WHEEL_PMC.indexOf(pmc);
  const label = i >= 0 ? WHEEL_NAMES[i] : "LAS 4";
  const e = entryOf(menu, pmc);
  if (!e) return { label, badge: "tyre", value: "—", sub: "sin menú", color: COLORS.dim };
  if (pmc === PMC.tires) {
    const t = tyresSummary(menu);
    return { label, badge: "tyre", value: t?.value ?? "—", color: t?.color ?? COLORS.text, sub: "pulsa: cambia" };
  }
  const w = tyreWord(currentText(e));
  return { label, badge: "tyre", value: w.word, color: w.color, sub: w.used ? "usado" : w.word === "SIN CAMBIO" ? "pulsa: cambia" : "nuevo" };
}

/** «SIN CAMBIO»: lit when the four wheels already stay. */
export function keepFace(menu) {
  const all = WHEEL_PMC.every((p) => isNoChange(currentText(entryOf(menu, p))));
  return { icon: "tyre", lines: [{ text: "SIN" }, { text: "CAMBIO" }], border: all ? COLORS.green : null };
}

/** «RECOMIENDA»: the advice, ready to load with one press. */
export function adviceFace(snap, menu) {
  const a = adviseTyres(snap, menu);
  if (!a) return { label: "RECOMIENDA", badge: "tyre", value: "—", sub: "sin datos", color: COLORS.dim };
  const changes = adviceChanges(a, menu);
  const loaded = Array.isArray(changes) && changes.length === 0;
  return { label: loaded ? "PUESTO ✓" : "RECOMIENDA", badge: "tyre", value: a.value, color: a.color, sub: a.sub, border: loaded ? COLORS.green : null };
}
