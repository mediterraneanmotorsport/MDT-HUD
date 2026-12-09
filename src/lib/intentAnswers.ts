// Radio answers for the intent model's labels (training/intents/catalog.py): the model only says
// WHAT the driver asked; every number here comes from the telemetry, the session log and the pit
// calculations, so nothing is invented. Short, radio length. Null = the caller answers it
// (repeat, thanks, corner coach, programmed stop) or there is nothing to say.

import { FieldTracker, rejoinAfterStop } from "./raceStrategy";
import { lapClock, SessionLog } from "./sessionSheet";
import type { Snapshot, Vehicle } from "./types";

export interface AnswerContext {
  snap: Snapshot | null;
  field: FieldTracker;
  log: SessionLog;
  /** Stop time as programmed in LMU's pit menu, s. */
  standing: number;
}

/** Labels the caller handles with the existing radio code. */
export const CALLER_INTENTS = new Set(["repeat", "thanks", "corners", "pit_plan"]);

const raceTime = (v: Vehicle, lap: number) => v.lapsBehindLeader * lap + v.timeBehindLeader;
/** "2 coma 7" (what the voice says well). */
const one = (s: number) => String(Math.round(Math.abs(s) * 10) / 10).replace(".", " coma ");
const pct = (x: number) => `${Math.round(x * 100)} por ciento`;
const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();
/** A lap time as said on the radio: "3 29 coma 8". */
const sayLap = (s: number) => {
  if (!(s > 0)) return "sin tiempo";
  const m = Math.floor(s / 60);
  return m > 0 ? `${m} ${one(s - m * 60)}` : one(s);
};

interface Field {
  me: Vehicle;
  rivals: { v: Vehicle; gap: number }[];
  lap: number;
}

function classField(ctx: AnswerContext): Field | null {
  const snap = ctx.snap;
  const me = snap?.vehicles.find((v) => v.isPlayer);
  if (!snap || !me) return null;
  const lap = snap.strategy.avgLapTime > 0 ? snap.strategy.avgLapTime : ctx.field.pace(me) || 100;
  const mine = raceTime(me, lap);
  const rivals = snap.vehicles
    .filter((v) => !v.isPlayer && v.class === me.class && v.finishStatus === 0)
    .map((v) => ({ v, gap: raceTime(v, lap) - mine }))
    .sort((a, b) => a.gap - b.gap);
  return { me, rivals, lap };
}

/** The car a rival label names: dorsal, brand/model or driver, best match. */
export function findRival(snap: Snapshot | null, said: string): Vehicle | null {
  if (!snap) return null;
  const words = norm(said)
    .split(/\s+/)
    .filter((w) => !["el", "la", "coche", "numero", "del", "de"].includes(w));
  const numbers: Record<string, string> = { uno: "1", dos: "2", tres: "3", cuatro: "4", cinco: "5", seis: "6", siete: "7", ocho: "8", nueve: "9", diez: "10", doce: "12" };
  let best: Vehicle | null = null;
  let bestScore = 0;
  for (const v of snap.vehicles) {
    if (v.isPlayer) continue;
    const num = String(Number(v.number || "") || "");
    const text = norm(`${v.driver} ${v.team} ${v.model} ${v.vehicle}`);
    let score = 0;
    for (const w of words) {
      const n = numbers[w] ?? w;
      if (/^\d+$/.test(n) && n === num) score += 3;
      else if (w.length >= 3 && text.includes(w)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best;
}

function trendText(ctx: AnswerContext, v: Vehicle, ahead: boolean): string {
  const t = ctx.log.trend(v);
  if (t == null || Math.abs(t) < 0.05) return "la distancia está estable";
  if (ahead) return t > 0 ? `le recortas ${one(t)} por vuelta` : `se te escapa ${one(t)} por vuelta`;
  return t > 0 ? `te recorta ${one(t)} por vuelta` : `le sacas ${one(t)} por vuelta`;
}

function one_intent(label: string, ctx: AnswerContext): string | null {
  const [intent, slot = ""] = label.split("|");
  const snap = ctx.snap;
  if (CALLER_INTENTS.has(intent)) return null;
  if (intent === "unknown") return "Ese dato no lo tengo.";
  if (!snap?.player) return "No tengo datos: no estás en pista.";
  const p = snap.player;
  const st = snap.strategy;
  const s = snap.session;
  const f = classField(ctx);
  if (!f) return "No tengo datos de la sesión.";
  const { me, rivals } = f;
  const ahead = rivals.filter((r) => r.gap < 0).at(-1);
  const behind = rivals.find((r) => r.gap >= 0);
  const leader = rivals.find((r) => r.v.classPlace === 1);
  const usage = [
    { laps: st.lapsOfFuel, what: "gasolina" },
    { laps: st.lapsOfVe, what: "energía" },
  ].filter((x) => x.laps > 0);
  const limit = usage.length ? usage.reduce((a, b) => (b.laps < a.laps ? b : a)) : null;

  switch (intent) {
    case "position":
      return `Vas P${me.classPlace} de tu clase, P${me.place} en la general.`;
    // Who, how far and the trend: "a cuánto está el de delante" and "le recorto" get the same answer.
    case "gap_ahead":
      return ahead ? `${ahead.v.driver} a ${one(ahead.gap)}, ${trendText(ctx, ahead.v, true)}.` : "Nadie delante: vas líder de tu clase.";
    case "gap_behind":
      return behind ? `${behind.v.driver} a ${one(behind.gap)}, ${trendText(ctx, behind.v, false)}.` : "No tienes a nadie de tu clase detrás.";
    case "gap_leader":
      return leader && leader.v !== me ? `${leader.v.driver} lidera, a ${one(leader.gap)}.` : "El líder eres tú.";
    case "leader":
      return me.classPlace === 1 ? "Lideras tú la clase." : leader ? `${leader.v.driver} lidera tu clase.` : "No tengo el líder.";
    case "rival": {
      const v = findRival(snap, slot);
      if (!v) return "No encuentro a ese coche.";
      if (v.class !== me.class) return `${v.driver} va P${v.classPlace} en ${v.class}, ${v.numPitstops} paradas.`;
      const r = rivals.find((x) => x.v === v);
      const where = r ? (r.gap < 0 ? `a ${one(r.gap)} delante` : `a ${one(r.gap)} detrás`) : "";
      return `${v.driver}, P${v.classPlace}, ${where}, ritmo ${sayLap(ctx.field.pace(v))}, ${v.numPitstops} ${v.numPitstops === 1 ? "parada" : "paradas"}${v.inPits ? ", ahora en boxes" : ""}.`;
    }
    case "standings": {
      const top = [me, ...rivals.map((r) => r.v)].sort((a, b) => a.classPlace - b.classPlace).slice(0, 3);
      return `${top.map((v) => `P${v.classPlace} ${v.isPlayer ? "tú" : v.driver}`).join(", ")}. Tú vas P${me.classPlace}.`;
    }
    case "my_pace":
      return `Última ${sayLap(me.lastLap)}, ritmo ${sayLap(ctx.field.pace(me) || st.avgLapTime)}.`;
    case "best_lap":
      return `Tu mejor vuelta, ${sayLap(me.bestLap)}.`;
    case "fastest_lap": {
      const fastest = snap.vehicles.filter((v) => v.class === me.class && v.bestLap > 0).sort((a, b) => a.bestLap - b.bestLap)[0];
      return fastest ? `${fastest.isPlayer ? "La tienes tú" : fastest.driver}, ${sayLap(fastest.bestLap)}.` : "Aún no hay vuelta rápida.";
    }
    case "compare_pace": {
      const mine = ctx.field.pace(me) || st.avgLapTime;
      const others = rivals.filter((r) => Math.abs(r.gap) < 60).map((r) => ctx.field.pace(r.v)).filter((x) => x > 0);
      if (!others.length || !(mine > 0)) return "Aún no tengo ritmos para comparar.";
      const avg = others.reduce((a, b) => a + b, 0) / others.length;
      const d = mine - avg;
      return Math.abs(d) < 0.15 ? "Vas al ritmo de los que tienes cerca." : d < 0 ? `Eres ${one(d)} más rápido que los de tu zona.` : `Eres ${one(d)} más lento que los de tu zona.`;
    }
    case "sectors": {
      const best = snap.timing.personalBestSectors;
      const last = snap.timing.lastSectors;
      const d = last.map((x, i) => (x > 0 && best[i] > 0 ? x - best[i] : 0));
      const worst = d.indexOf(Math.max(...d));
      return d[worst] > 0.05 ? `Pierdes en el sector ${worst + 1}, ${one(d[worst])} sobre tu mejor.` : "Los tres sectores están en tu mejor nivel.";
    }
    case "delta": {
      const dpb = snap.timing.deltaPb;
      return dpb == null ? "Sin delta en esta vuelta." : dpb < 0 ? `Vas ${one(dpb)} por debajo de tu mejor.` : `Vas ${one(dpb)} por encima de tu mejor.`;
    }
    case "fuel":
      return p.fuel > 0 ? `${Math.round(p.fuel)} litros${st.lapsOfFuel > 0 ? `, para ${one(st.lapsOfFuel)} vueltas` : ""}.` : "Este coche no da gasolina, va por energía.";
    case "energy":
      return p.virtualEnergy > 0 ? `${pct(p.virtualEnergy)} de energía${st.lapsOfVe > 0 ? `, para ${one(st.lapsOfVe)} vueltas` : ""}.` : "Este coche no usa energía virtual.";
    case "consumption":
      return st.vePerLap > 0
        ? `Gastas ${one(st.vePerLap * 100)} por ciento de energía por vuelta.`
        : st.fuelPerLap > 0
          ? `Gastas ${one(st.fuelPerLap)} litros por vuelta.`
          : "Aún no tengo consumo: dame una vuelta lanzada.";
    case "reach_end":
      if (!limit || !(st.lapsRemaining > 0)) return "Aún no tengo consumo para calcularlo.";
      return limit.laps >= st.lapsRemaining
        ? `Sí, llegas. Te sobran ${one(limit.laps - st.lapsRemaining)} vueltas.`
        : `No llegas: te faltan ${one(st.lapsRemaining - limit.laps)} vueltas de ${limit.what}.`;
    case "save_target": {
      if (!limit || !(st.lapsRemaining > 0)) return "Aún no tengo consumo para calcularlo.";
      const saving = 1 - limit.laps / st.lapsRemaining;
      if (saving <= 0) return "No hace falta ahorrar, llegas.";
      return saving <= 0.15 ? `Ahorra un ${Math.round(saving * 100)} por ciento por vuelta y llegas.` : "Ahorrando no llegas: toca parar.";
    }
    case "stint_left":
      return limit ? `Te quedan ${one(limit.laps)} vueltas de ${limit.what}.` : "Aún no tengo consumo para calcularlo.";
    case "race_left":
      return s.timeRemaining > 0
        ? `Quedan ${Math.floor(s.timeRemaining / 60)} minutos${st.lapsRemaining > 0 ? `, unas ${Math.ceil(st.lapsRemaining)} vueltas` : ""}.`
        : st.lapsRemaining > 0
          ? `Quedan ${Math.ceil(st.lapsRemaining)} vueltas.`
          : "No tengo el final de la sesión.";
    case "pit_rejoin":
    case "pit_when":
    case "pit_cost":
    case "stops_pending": {
      const { lane, measured } = ctx.field.laneLoss(s.track);
      const r = rejoinAfterStop(snap, lane, ctx.standing, measured, ctx.field);
      if (!r) return "Aún no tengo datos: dame una vuelta lanzada.";
      if (intent === "pit_cost") return `La parada cuesta unos ${Math.round(r.loss)} segundos${measured ? "" : ", estimado"}.`;
      if (intent === "stops_pending") {
        return r.owe.length ? `Les falta parar a ${r.owe.slice(0, 3).join(", ")}. Posición virtual P${r.virtualPlace}.` : "Los de delante ya han hecho sus paradas.";
      }
      const head = `Si paras ahora sales P${r.classPlace}${r.ahead ? `, a ${one(r.ahead.gap)} de ${r.ahead.driver}` : ""}.`;
      if (intent === "pit_rejoin") return r.threat ? `${head} Ojo, ${r.threat.driver} sale detrás y te atacará.` : head;
      if (r.nextLap?.reaches === false) return `${head} No te da para otra vuelta: para en esta.`;
      return r.nextLap && r.nextLap.classPlace !== r.classPlace
        ? `${head} Esperando una vuelta, P${r.nextLap.classPlace}.`
        : `${head} Esperar una vuelta no cambia la posición.`;
    }
    case "tyre_wear": {
      const w = p.wheels.map((x) => x.wear);
      const names = ["delantera izquierda", "delantera derecha", "trasera izquierda", "trasera derecha"];
      const worst = w.indexOf(Math.min(...w));
      return `Goma al ${Math.round((w.reduce((a, b) => a + b, 0) / 4) * 100)} por ciento de media; la peor, la ${names[worst]} al ${Math.round(w[worst] * 100)}.`;
    }
    case "tyre_temps": {
      const t = p.wheels.map((w) => (w.surfaceTemp[0] + w.surfaceTemp[1] + w.surfaceTemp[2]) / 3);
      return `Delante ${Math.round((t[0] + t[1]) / 2)} grados, detrás ${Math.round((t[2] + t[3]) / 2)}.`;
    }
    case "tyre_pressures":
      return `Presiones: delante ${Math.round((p.wheels[0].pressure + p.wheels[1].pressure) / 2)}, detrás ${Math.round((p.wheels[2].pressure + p.wheels[3].pressure) / 2)} kilopascales.`;
    case "tyre_life": {
      const perLap = st.tyreSamples > 0 ? Math.max(...st.tyreWearPerLap) : 0;
      if (!(perLap > 0)) return "Aún no tengo desgaste por vuelta.";
      const worst = Math.min(...p.wheels.map((w) => w.wear));
      return `Las gomas aguantan unas ${Math.floor(Math.max(0, worst - 0.3) / perLap)} vueltas más hasta el 30 por ciento.`;
    }
    case "brakes":
      return `Frenos a ${Math.round(Math.max(...p.wheels.map((w) => w.brakeTemp)))} grados como máximo.`;
    case "damage": {
      const d = p.damage;
      if (!d || (d.aero < 0.02 && d.suspension.every((x) => x < 0.02))) return "El coche está sin daños.";
      return `Daño aero ${pct(d.aero)}, suspensión hasta ${pct(Math.max(...d.suspension))}.`;
    }
    case "electronics":
      return `TC ${p.tc}, ABS ${p.abs}, mapa ${p.motorMap}, reparto ${one(p.brakeBiasFront * 100)} delante.`;
    case "engine":
      return `Agua a ${Math.round(p.waterTemp)} grados, aceite a ${Math.round(p.oilTemp)}${p.overheating ? ". Se está calentando" : ""}.`;
    case "weather": {
      const w = s.weather;
      return w.raining > 0.05
        ? `Llueve, ${pct(w.raining)}. Pista mojada al ${pct(w.avgWetness)}.`
        : `Seco. Pista a ${Math.round(w.trackTemp)} grados${w.avgWetness > 0.05 ? `, aún húmeda al ${pct(w.avgWetness)}` : ""}. No tengo previsión.`;
    }
    case "flags": {
      const y = s.sectorYellow.map((on, i) => (on ? i + 1 : 0)).filter(Boolean);
      return y.length ? `Amarilla en el sector ${y.join(" y ")}.` : "Pista limpia, sin banderas.";
    }
    case "penalties":
      return me.numPenalties > 0 ? `Tienes ${me.numPenalties === 1 ? "una sanción pendiente" : `${me.numPenalties} sanciones pendientes`}.` : "No tienes sanciones.";
    case "track_limits":
      return p.trackLimitsStepsPerPenalty > 0
        ? `Llevas ${p.trackLimitsSteps} de ${p.trackLimitsStepsPerPenalty} avisos de límites.`
        : "No tengo los avisos de límites.";
    case "summary": {
      const parts = [`P${me.classPlace}`];
      if (ahead) parts.push(`${ahead.v.driver} a ${one(ahead.gap)} delante`);
      if (behind) parts.push(`${behind.v.driver} a ${one(behind.gap)} detrás`);
      if (limit) parts.push(`${one(limit.laps)} vueltas de ${limit.what}`);
      return `${parts.join(", ")}.`;
    }
    default:
      return null;
  }
}

/** The answer for a label ("tyre_wear", "rival|el ferrari 51", "tyre_wear+energy"). */
export function answerIntent(label: string, ctx: AnswerContext): string | null {
  const parts = label
    .split("+")
    .slice(0, 2)
    .map((l) => one_intent(l.trim(), ctx))
    .filter((x): x is string => !!x);
  return parts.length ? parts.join(" ") : null;
}

export { lapClock };
