// Interactive, human-like pit-stop preparation wizard for the AI Race Engineer.
// Triggered when the driver says "prepara la parada" (or similar): walks step by step through
// tyres -> pressures -> damage -> fuel/VE -> extras (brakes, wing, ducts), applies every change
// immediately to LMU's live pit menu via `parsePitCommand`, remembers every choice, supports
// mid-conversation corrections ("perdón, mejor pon medios"), readbacks ("¿qué llevamos puesto?"),
// and multi-item answers ("pon medios y sube un clic las presiones").

import { styleReply } from "./personalityVoice";
import type { PitMenuEntry } from "./pitMenu.svelte";
import { normalizePitText, parsePitCommand, type PitPlan } from "./pitVoice";
import type { Snapshot } from "./types";
import { fixCompoundWords } from "./sttHints";

export type PitPrepStep = "tyres" | "pressures" | "damage" | "fuel" | "extras";

export interface PitPrepSummary {
  tyres?: string;
  pressures?: string;
  damage?: string;
  fuel?: string;
  extras: string[];
}

export interface PitPrepSession {
  active: boolean;
  step: PitPrepStep;
  startedAt: number;
  updatedAt: number;
  summary: PitPrepSummary;
  awaitingPressureDir?: boolean;
  awaitingExtraDetail?: boolean;
  lastPrompt?: string;
}

export interface PitPrepResult {
  handled: boolean;
  reply: string;
  changes: [number, number][];
  /** True if the user asked to calculate exact fuel/VE to reach race end. */
  applyToEnd?: boolean;
  finished?: boolean;
}

const TIMEOUT_MS = 120_000;

export function createPitPrepSession(): PitPrepSession {
  return {
    active: false,
    step: "tyres",
    startedAt: 0,
    updatedAt: 0,
    summary: { extras: [] },
  };
}

export function isPitPrepActive(session: PitPrepSession | null | undefined, now = Date.now()): boolean {
  if (!session?.active) return false;
  if (now - session.updatedAt > TIMEOUT_MS) {
    session.active = false;
    return false;
  }
  return true;
}

/** True when the driver asks to start an interactive pit-stop setup conversation. */
export function isPitPrepStart(raw: string): boolean {
  const q = normalizePitText(raw);
  if (!q) return false;
  // Exclude "prepara tú la parada" (automatic offerStop) and readback questions ("qué tengo en la parada")
  if (/\btu\b/.test(q) || /^(que|como|dime|repasa|resumen)\b/.test(q)) return false;
  return (
    // "varada", "barada", "el aparado": how the recognizer hears "parada" (real RadioLog phrases).
    /\b(prepara\w*|configura\w*|organiza\w*|monta\w*|hacemos|vamos a preparar|ayudame a preparar)\b.*\b(parada|varada|barada|aparado|boxes|pit)\b/.test(q) ||
    /^(prepara la parada|preparamos la parada|preparar parada|vamos a boxes)$/.test(q)
  );
}

/**
 * Only "prepara la parada" and nothing else (a name before it is fine): said while the assistant is
 * open, it starts over. "Monta medios para la parada" stays an answer to the current step.
 */
export function isPitPrepRestart(raw: string): boolean {
  const q = normalizePitText(raw).replace(/[;,.]/g, " ").replace(/\s+/g, " ").trim();
  return /^(?:\w+ )?(?:oye |venga |vale )?(?:prepar\w*|vamos a preparar|empieza\w*|empezamos)(?: de nuevo| otra vez)? (?:la |el |a )?(?:parada|varada|barada|aparado)(?: de nuevo| otra vez)?$/.test(q);
}

const YES_RE = /^(si|vale|claro|venga|dale|ok|okay|perfecto|por supuesto|afirmativo|eso es|cambialos|cambialas|repara|reparalos|ajusta|ajustalas)\b/;
const NO_RE = /^(no|nada|ningun\w*|dejal\w*|sin cambios?|asi esta bien|listo|ya esta|eso es todo|nada mas|paso|siguiente|salt\w*|olvidal\w*)\b/;
const CANCEL_RE = /\b(cancela\w*|dejalo ya|olvidalo|cierra la parada|salir del menu|para ya|termina la conversacion)\b/;
const READBACK_RE = /\b(que llevamos|que tenemos|repasa|resumen|que has puesto|como queda|como va la parada)\b/;
const RECTIFY_CUE_RE = /\b(perdon\w*|rectific\w*|mejor|en realidad|al final|espera|cambia lo de|me equivoque|no perdon|quise decir)\b/;

const TYRE_TOPIC_RE = /\b(neumaticos?|gomas?|ruedas?|cubiertas?|blandos?|medios?|duros?|lluvia|mojad\w*|intermedios?|soft|medium|hard|wet)\b/;
const PRESSURE_TOPIC_RE = /\b(presion\w*|clics?|clicks?|psi|kpa)\b/;
const DAMAGE_TOPIC_RE = /\b(danos?|repar\w*|arregl\w*|carroceria|chapa)\b/;
const FUEL_TOPIC_RE = /\b(vueltas?|deposito|combustible|gasolina|fuel|energia|bateria|litros?|llena\w*|tope|hasta el final|para acabar)\b/;
const EXTRA_TOPIC_RE = /\b(frenos?|discos?|pastillas|aleron|wing|conductos?|rejilla|grille)\b/;

function currentCompoundEs(snap: Snapshot | null): string {
  const c = (snap?.player?.frontCompound || "").toLowerCase();
  if (/soft|blando/.test(c)) return "blandos";
  if (/med/.test(c)) return "medios";
  if (/hard|duro/.test(c)) return "duros";
  if (/wet|rain|lluv/.test(c)) return "de lluvia";
  if (/inter/.test(c)) return "intermedios";
  return "";
}

function minTyreWearPct(snap: Snapshot | null): number | null {
  const w = snap?.player?.wheels;
  if (!Array.isArray(w) || w.length < 4) return null;
  return Math.min(...w.map((x) => Math.round((x.wear ?? 1) * 100)));
}

function hasCarDamage(snap: Snapshot | null): boolean {
  const p = snap?.player;
  if (!p) return false;
  const maxDent = Array.isArray(p.dents) ? Math.max(0, ...p.dents) : 0;
  return Boolean(p.detached || maxDent >= 1);
}

function usesVirtualEnergy(snap: Snapshot | null): boolean {
  return (snap?.player?.virtualEnergy ?? 0) > 0;
}

function isTrackWet(snap: Snapshot | null): boolean {
  const w = snap?.session?.weather;
  return Boolean(w && (w.avgWetness >= 0.25 || w.raining >= 0.25));
}

function promptForStep(step: PitPrepStep, snap: Snapshot | null): string {
  switch (step) {
    case "tyres": {
      const wear = minTyreWearPct(snap);
      const comp = currentCompoundEs(snap);
      const wet = isTrackWet(snap);
      if (wet) {
        return "La pista está mojada, ¿cambiamos neumáticos a lluvia, otro compuesto o los dejamos?";
      }
      const info = comp && wear != null ? ` Ahora llevas ${comp} al ${wear} por ciento.` : wear != null ? ` Tus gomas están al ${wear} por ciento.` : "";
      return `¿Cambiamos neumáticos?${info} Dime no, sí, o el compuesto que quieras.`;
    }
    case "pressures":
      return "¿Ajustamos presiones? Puedes decirme no, o subir o bajar clics.";
    case "damage":
      return hasCarDamage(snap)
        ? "Detecto daños en el coche, ¿los reparamos en la parada?"
        : "El coche parece limpio, ¿reparamos daños o lo dejamos en no?";
    case "fuel": {
      const kind = usesVirtualEnergy(snap) ? "energía" : "combustible";
      return `¿Para cuántas vueltas cargamos de ${kind}? Puedes decirme llena el depósito, hasta el final, o un número de vueltas.`;
    }
    case "extras":
      return "¿Quieres hacer algún cambio más, como cambiar frenos, alerón o conductos?";
  }
}

function formatSummary(summary: PitPrepSummary): string {
  const parts: string[] = [];
  if (summary.tyres) parts.push(summary.tyres);
  if (summary.pressures) parts.push(summary.pressures);
  if (summary.damage) parts.push(summary.damage);
  if (summary.fuel) parts.push(summary.fuel);
  if (summary.extras.length) parts.push(...summary.extras);
  return parts.length ? parts.join(", ") : "sin cambios todavía";
}

function tryParse(cmd: string, menu: PitMenuEntry[], snap: Snapshot | null): PitPlan | null {
  return parsePitCommand(cmd, menu, snap?.player?.frontCompound ?? "");
}

function applyTyreAnswer(
  q: string,
  menu: PitMenuEntry[],
  snap: Snapshot | null,
  summary: PitPrepSummary,
): { changes: [number, number][]; ack: string } | null {
  // A compound is expected here: "amor a mi dios" was "pon medios" misheard.
  q = fixCompoundWords(q);
  if (NO_RE.test(q) || /\bno cambies?\b|\bsin cambiar\b|\bdeja\w* (las )?(gomas|ruedas|neumaticos)\b/.test(q)) {
    const plan = tryParse("no cambies ruedas", menu, snap);
    summary.tyres = "sin cambio de neumáticos";
    return { changes: plan?.changes ?? [], ack: "Entendido, aguantamos estas gomas." };
  }
  const hasCompound = /\b(blandos?|medios?|duros?|lluvia|mojad\w*|intermedios?|soft|medium|hard|wet)\b/.test(q);
  if (hasCompound) {
    const order = /\b(ruedas?|gomas?|neumaticos?|delanter\w*|traser\w*)\b/.test(q) ? q : `pon ruedas ${q}`;
    const plan = tryParse(order, menu, snap);
    const label = plan?.said.length ? plan.said.join(" y ") : `neumáticos ${q}`;
    summary.tyres = label;
    return { changes: plan?.changes ?? [], ack: `Anotado, ${label}.` };
  }
  if (YES_RE.test(q) || /\bcambi\w*\b/.test(q)) {
    const defaultComp = isTrackWet(snap) ? "lluvia" : currentCompoundEs(snap) || "medios";
    const plan = tryParse(`cambia las ruedas a ${defaultComp}`, menu, snap);
    const label = plan?.said.length ? plan.said.join(" y ") : `cuatro neumáticos nuevos de ${defaultComp}`;
    summary.tyres = label;
    return { changes: plan?.changes ?? [], ack: `Perfecto, ${label}.` };
  }
  return null;
}

function applyPressureAnswer(
  q: string,
  menu: PitMenuEntry[],
  snap: Snapshot | null,
  summary: PitPrepSummary,
): { changes: [number, number][]; ack: string; needDirection?: boolean } | null {
  if (NO_RE.test(q) || /\bno toques\b|\bsin ajustar\b|\bdeja\w* presiones\b/.test(q)) {
    summary.pressures = "presiones igual";
    return { changes: [], ack: "Vale, presiones sin tocar." };
  }
  const hasDirOrVal = /\b(sub[ea]\w*|aument\w*|mas|baj[ae]\w*|menos|quit\w*)\b|\d+/.test(q);
  if (hasDirOrVal) {
    let order = q.replace(/\baument\w*/g, "sube");
    if (!/\bpresion/.test(order)) order = `${order} presiones`;
    if (!/\d+/.test(order) && /\b(sube|baja)\b/.test(order)) order = order.replace(/\b(sube|baja)\b/, "$1 1 clic");
    const plan = tryParse(order, menu, snap);
    const label = plan?.said.length ? plan.said.join(" y ") : "presiones ajustadas";
    summary.pressures = label;
    return { changes: plan?.changes ?? [], ack: `Listo, ${label}.` };
  }
  if (YES_RE.test(q) || /\bajust\w*\b/.test(q)) {
    return { changes: [], ack: "¿Subimos o bajamos presiones, y cuántos clics?", needDirection: true };
  }
  return null;
}

function applyDamageAnswer(
  q: string,
  menu: PitMenuEntry[],
  snap: Snapshot | null,
  summary: PitPrepSummary,
): { changes: [number, number][]; ack: string } | null {
  if (NO_RE.test(q) || /\bno repar\w*\b|\bsin reparar\b|\bdeja\w* danos\b/.test(q)) {
    const plan = tryParse("no repares daños", menu, snap);
    summary.damage = "sin reparar daños";
    return { changes: plan?.changes ?? [], ack: "Perfecto, no reparamos daños." };
  }
  if (YES_RE.test(q) || /\b(repar\w*|arregl\w*|todo|carroceria)\b/.test(q)) {
    const plan = tryParse("repara daños", menu, snap);
    summary.damage = "reparar daños";
    return { changes: plan?.changes ?? [], ack: "Anotado, reparamos daños." };
  }
  return null;
}

function applyFuelAnswer(
  q: string,
  menu: PitMenuEntry[],
  snap: Snapshot | null,
  summary: PitPrepSummary,
): { changes: [number, number][]; ack: string; applyToEnd?: boolean } | null {
  const kind = usesVirtualEnergy(snap) ? "energia" : "combustible";
  if (NO_RE.test(q) || /\bno ech\w*\b|\bsin (combustible|gasolina|energia)\b/.test(q)) {
    summary.fuel = `sin añadir ${kind === "energia" ? "energía" : "combustible"}`;
    return { changes: [], ack: `Vale, sin añadir ${kind === "energia" ? "energía" : "combustible"}.` };
  }
  if (/\b(hasta el final|para acabar|para terminar|llegar al final|lo que falte|(?:el|al) final)\b/.test(q)) {
    summary.fuel = `${kind === "energia" ? "energía" : "combustible"} hasta el final`;
    return {
      changes: [],
      ack: `Calculado, cargamos ${kind === "energia" ? "energía" : "combustible"} justo para llegar al final.`,
      applyToEnd: true,
    };
  }
  if (/\b(llen\w*|tope|maximo|cien|100)\b/.test(q)) {
    const plan = tryParse(`llena ${kind}`, menu, snap);
    const label = plan?.said.length ? plan.said.join(" y ") : `${kind === "energia" ? "energía" : "combustible"} al 100 por ciento`;
    summary.fuel = label;
    return { changes: plan?.changes ?? [], ack: `Perfecto, ${label}.` };
  }
  const numMatch = q.match(/(\d+(?:\.\d+)?)/);
  if (numMatch) {
    const n = numMatch[1];
    let order = `pon ${kind} para ${n} vueltas`;
    if (/\blitro/.test(q)) order = `pon ${n} litros de combustible`;
    else if (/%|\bpor ciento\b/.test(q)) order = `pon ${kind} al ${n} por ciento`;
    const plan = tryParse(order, menu, snap);
    const label = plan?.said.length ? plan.said.join(" y ") : `${kind === "energia" ? "energía" : "combustible"} para ${n} vueltas`;
    summary.fuel = label;
    return { changes: plan?.changes ?? [], ack: `Anotado, ${label}.` };
  }
  return null;
}

function applyExtraAnswer(
  q: string,
  menu: PitMenuEntry[],
  snap: Snapshot | null,
  summary: PitPrepSummary,
): { changes: [number, number][]; ack: string; done?: boolean; needDetail?: boolean } | null {
  if (NO_RE.test(q)) {
    return { changes: [], ack: "", done: true };
  }
  if (EXTRA_TOPIC_RE.test(q)) {
    const plan = tryParse(q, menu, snap);
    if (plan && (plan.changes.length > 0 || plan.said.length > 0)) {
      const label = plan.said.length ? plan.said.join(" y ") : q;
      summary.extras.push(label);
      return { changes: plan.changes, ack: `Hecho, ${label}.` };
    }
    // Try phrasing with explicit verb if pilot just said "frenos" or "alerón"
    const fallbackOrder = /\b(frenos?|discos?|pastillas)\b/.test(q) ? "cambia frenos" : `ajusta ${q}`;
    const plan2 = tryParse(fallbackOrder, menu, snap);
    const label = plan2?.said.length ? plan2.said.join(" y ") : q;
    summary.extras.push(label);
    return { changes: plan2?.changes ?? [], ack: `Anotado, ${label}.` };
  }
  if (YES_RE.test(q)) {
    return { changes: [], ack: "¿Qué más quieres tocar: cambiar frenos, alerón, conductos o rejilla?", needDetail: true };
  }
  return null;
}

/**
 * Starts the interactive pit-stop preparation wizard.
 */
export function startPitPrep(
  session: PitPrepSession,
  snap: Snapshot | null,
  personality?: string,
  customPrompt?: string,
): PitPrepResult {
  const now = Date.now();
  session.active = true;
  session.step = "tyres";
  session.startedAt = now;
  session.updatedAt = now;
  session.summary = { extras: [] };
  session.awaitingPressureDir = false;
  session.awaitingExtraDetail = false;
  const firstQ = `Vale, vamos a preparar la parada. ${promptForStep("tyres", snap)}`;
  session.lastPrompt = firstQ;
  return {
    handled: true,
    reply: styleReply(firstQ, "pit", personality, customPrompt),
    changes: [],
  };
}

/**
 * Advances the active interactive pit-stop conversation by one driver turn,
 * handling direct answers, multi-step answers, mid-dialog corrections, readbacks, and cancellation.
 */
export function stepPitPrep(
  session: PitPrepSession,
  raw: string,
  menu: PitMenuEntry[],
  snap: Snapshot | null,
  stopEstimateSec?: number | null,
  personality?: string,
  customPrompt?: string,
): PitPrepResult {
  if (!isPitPrepActive(session)) {
    return { handled: false, reply: "", changes: [] };
  }
  const q = normalizePitText(raw);
  if (!q) return { handled: false, reply: "", changes: [] };
  session.updatedAt = Date.now();

  const say = (text: string) => styleReply(text, "pit", personality, customPrompt);

  // 1. Cancellation
  if (CANCEL_RE.test(q)) {
    session.active = false;
    return {
      handled: true,
      reply: say("Vale, dejamos la preparación de la parada aquí."),
      changes: [],
      finished: true,
    };
  }

  // 2. Mid-conversation readback ("¿qué llevamos puesto hasta ahora?")
  if (READBACK_RE.test(q)) {
    const rep = `De momento tenemos: ${formatSummary(session.summary)}. Seguimos: ${promptForStep(session.step, snap)}`;
    return { handled: true, reply: say(rep), changes: [] };
  }

  // 3. Mid-conversation rectification of a DIFFERENT topic (e.g. while on `fuel`, driver says "perdón, mejor pon gomas de lluvia")
  const mentionsOtherTopic =
    (session.step !== "tyres" && TYRE_TOPIC_RE.test(q)) ||
    (session.step !== "pressures" && PRESSURE_TOPIC_RE.test(q)) ||
    (session.step !== "damage" && DAMAGE_TOPIC_RE.test(q)) ||
    (session.step !== "fuel" && FUEL_TOPIC_RE.test(q)) ||
    (session.step !== "extras" && EXTRA_TOPIC_RE.test(q));

  if (mentionsOtherTopic && (RECTIFY_CUE_RE.test(q) || !isCurrentStepTopic(session.step, q))) {
    const changes: [number, number][] = [];
    const acks: string[] = [];
    let applyToEnd = false;

    if (TYRE_TOPIC_RE.test(q)) {
      const r = applyTyreAnswer(q, menu, snap, session.summary);
      if (r) {
        changes.push(...r.changes);
        acks.push(r.ack);
      }
    }
    if (PRESSURE_TOPIC_RE.test(q)) {
      const r = applyPressureAnswer(q, menu, snap, session.summary);
      if (r) {
        changes.push(...r.changes);
        acks.push(r.ack);
      }
    }
    if (DAMAGE_TOPIC_RE.test(q)) {
      const r = applyDamageAnswer(q, menu, snap, session.summary);
      if (r) {
        changes.push(...r.changes);
        acks.push(r.ack);
      }
    }
    if (FUEL_TOPIC_RE.test(q)) {
      const r = applyFuelAnswer(q, menu, snap, session.summary);
      if (r) {
        changes.push(...r.changes);
        acks.push(r.ack);
        if (r.applyToEnd) applyToEnd = true;
      }
    }
    if (EXTRA_TOPIC_RE.test(q)) {
      const r = applyExtraAnswer(q, menu, snap, session.summary);
      if (r && r.ack) {
        changes.push(...r.changes);
        acks.push(r.ack);
      }
    }

    if (acks.length > 0) {
      const resume = promptForStep(session.step, snap);
      return {
        handled: true,
        reply: say(`Sin problema, rectificado. ${acks.join(" ")} Seguimos: ${resume}`),
        changes,
        applyToEnd,
      };
    }
  }

  // 4. Process current step (and also capture any bundled next-step info said in the same sentence!)
  const allChanges: [number, number][] = [];
  const acks: string[] = [];
  let applyToEnd = false;

  if (session.step === "tyres") {
    const r = applyTyreAnswer(q, menu, snap, session.summary);
    if (!r) {
      return {
        handled: true,
        reply: say("No te he pillado bien con los neumáticos. Dime no, sí, o el compuesto: blandos, medios, duros o lluvia."),
        changes: [],
      };
    }
    allChanges.push(...r.changes);
    acks.push(r.ack);
    session.step = "pressures";
    // Check if the driver also answered pressures in the same breath!
    if (PRESSURE_TOPIC_RE.test(q)) {
      const p = applyPressureAnswer(q, menu, snap, session.summary);
      if (p && !p.needDirection) {
        allChanges.push(...p.changes);
        acks.push(p.ack);
        session.step = "damage";
      }
    }
    const nextQ = promptForStep(session.step, snap);
    session.lastPrompt = nextQ;
    return { handled: true, reply: say(`${acks.join(" ")} ${nextQ}`), changes: allChanges };
  }

  if (session.step === "pressures") {
    const r = applyPressureAnswer(q, menu, snap, session.summary);
    if (!r) {
      return {
        handled: true,
        reply: say("¿Subimos o bajamos presiones, o las dejamos como están?"),
        changes: [],
      };
    }
    if (r.needDirection) {
      session.awaitingPressureDir = true;
      return { handled: true, reply: say(r.ack), changes: [] };
    }
    session.awaitingPressureDir = false;
    allChanges.push(...r.changes);
    acks.push(r.ack);
    session.step = "damage";
    const nextQ = promptForStep("damage", snap);
    session.lastPrompt = nextQ;
    return { handled: true, reply: say(`${acks.join(" ")} ${nextQ}`), changes: allChanges };
  }

  if (session.step === "damage") {
    const r = applyDamageAnswer(q, menu, snap, session.summary);
    if (!r) {
      return {
        handled: true,
        reply: say("Dime si reparamos daños: sí o no."),
        changes: [],
      };
    }
    allChanges.push(...r.changes);
    acks.push(r.ack);
    session.step = "fuel";
    const nextQ = promptForStep("fuel", snap);
    session.lastPrompt = nextQ;
    return { handled: true, reply: say(`${acks.join(" ")} ${nextQ}`), changes: allChanges };
  }

  if (session.step === "fuel") {
    const r = applyFuelAnswer(q, menu, snap, session.summary);
    if (!r) {
      return {
        handled: true,
        reply: say("Dime para cuántas vueltas cargamos, si llenamos el depósito o si ajustamos hasta el final."),
        changes: [],
      };
    }
    allChanges.push(...r.changes);
    acks.push(r.ack);
    if (r.applyToEnd) applyToEnd = true;
    session.step = "extras";
    const nextQ = promptForStep("extras", snap);
    session.lastPrompt = nextQ;
    return { handled: true, reply: say(`${acks.join(" ")} ${nextQ}`), changes: allChanges, applyToEnd };
  }

  // step === "extras"
  const r = applyExtraAnswer(q, menu, snap, session.summary);
  if (!r) {
    return {
      handled: true,
      reply: say("¿Quieres cambiar algo más como frenos o alerón, o lo dejamos listo ya?"),
      changes: [],
    };
  }
  if (r.needDetail) {
    session.awaitingExtraDetail = true;
    return { handled: true, reply: say(r.ack), changes: [] };
  }
  if (r.done) {
    session.active = false;
    const est = stopEstimateSec != null && stopEstimateSec > 0.5 ? ` Parada estimada de unos ${Math.round(stopEstimateSec)} segundos.` : "";
    return {
      handled: true,
      reply: say(`Parada lista: ${formatSummary(session.summary)}.${est} Si cambias de idea antes de entrar, dímelo.`),
      changes: [],
      finished: true,
    };
  }
  session.awaitingExtraDetail = false;
  allChanges.push(...r.changes);
  return {
    handled: true,
    reply: say(`${r.ack} ¿Algún cambio más o la dejamos lista?`),
    changes: allChanges,
  };
}

function isCurrentStepTopic(step: PitPrepStep, q: string): boolean {
  switch (step) {
    case "tyres":
      return TYRE_TOPIC_RE.test(q);
    case "pressures":
      return PRESSURE_TOPIC_RE.test(q);
    case "damage":
      return DAMAGE_TOPIC_RE.test(q);
    case "fuel":
      return FUEL_TOPIC_RE.test(q);
    case "extras":
      return EXTRA_TOPIC_RE.test(q);
  }
}
