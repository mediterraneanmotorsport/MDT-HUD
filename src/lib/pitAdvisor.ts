// Pit stop advice from the telemetry: the energy to finish the race (with a margin in laps) and
// which tyres to change. The advice is written as a pit order ("energía al 62, cambia las
// delanteras…") and goes through the same parser as the driver's voice orders, so it is checked
// against the live menu in the same way before anything is applied.

import type { Snapshot } from "./types";

export interface EnergyNeed {
  /** Energy (VE % or fuel litres) to set in the pit menu: the level after the stop. */
  value: number;
  unit: "%" | "L";
  /** Laps to cover after the stop. */
  lapsAfter: number;
  /** Laps the energy in the car covers now. */
  lapsLeft: number;
  perLap: number;
}

export interface StopAdvice {
  /** The pit order to apply, in the words the pit parser understands. */
  order: string;
  /** Why, for the radio. */
  reasons: string[];
}

/** Laps after a stop at the end of the lap in progress. */
function lapsAfterStop(snap: Snapshot): number {
  const st = snap.strategy;
  const p = snap.player;
  const len = snap.session.trackLength;
  const frac = p && len > 0 ? Math.min(1, Math.max(0, p.lapDist / len)) : 0;
  return Math.max(0, st.lapsRemaining - (1 - frac));
}

/**
 * Energy to set at the next stop to reach the end plus `marginLaps`, or null without enough data
 * (no green lap yet, or no end to the session).
 */
export function energyToFinish(snap: Snapshot | null, marginLaps: number): EnergyNeed | null {
  const p = snap?.player;
  const st = snap?.strategy;
  if (!snap || !p || !st || st.lapsRemaining <= 0) return null;
  const lapsAfter = lapsAfterStop(snap);
  if (p.virtualEnergy > 0 && st.vePerLap > 0) {
    const pct = Math.ceil((lapsAfter + marginLaps) * st.vePerLap * 100);
    return { value: Math.min(100, Math.max(1, pct)), unit: "%", lapsAfter, lapsLeft: st.lapsOfVe, perLap: st.vePerLap * 100 };
  }
  if (st.fuelPerLap > 0) {
    const litres = Math.ceil((lapsAfter + marginLaps) * st.fuelPerLap);
    const cap = p.fuelCapacity > 0 ? p.fuelCapacity : litres;
    return { value: Math.min(cap, Math.max(1, litres)), unit: "L", lapsAfter, lapsLeft: st.lapsOfFuel, perLap: st.fuelPerLap };
  }
  return null;
}

/** The pit order that sets `need`. */
export function energyOrder(need: EnergyNeed): string {
  return need.unit === "%" ? `energia al ${need.value} %` : `combustible ${need.value} litros`;
}

/** Remaining tread under which a tyre is worth changing at the end of the race. */
const WORN_AT_END = 0.3;
/** Without wear history yet: change tyres already this worn. */
const WORN_NOW = 0.6;

const COMPOUND_WORDS: [RegExp, string][] = [
  [/wet|lluv|moj|rain/i, "lluvia"],
  [/inter/i, "intermedio"],
  [/soft|bland/i, "blando"],
  [/hard|dur/i, "duro"],
  [/med/i, "medio"],
];

const compoundWord = (raw: string) => COMPOUND_WORDS.find(([re]) => re.test(raw))?.[1] ?? "";

/** Full stop advice: energy to finish and tyres by axle (rain → wets). */
export function adviseStop(snap: Snapshot | null, marginLaps: number): StopAdvice | null {
  const p = snap?.player;
  if (!snap || !p) return null;
  const parts: string[] = [];
  const reasons: string[] = [];

  const need = energyToFinish(snap, marginLaps);
  if (need) {
    parts.push(energyOrder(need));
    reasons.push(
      need.lapsLeft >= need.lapsAfter + marginLaps + 1
        ? "con la energía que llevas casi llegas, así que cargo lo justo"
        : `quedan unas ${Math.round(need.lapsAfter)} vueltas tras la parada`,
    );
  }

  const raining = snap.session.weather.raining;
  const wetNow = /wet|lluv|moj|rain/i.test(p.frontCompound);
  const st = snap.strategy;
  const lapsAfter = need?.lapsAfter ?? lapsAfterStop(snap);
  if (raining > 0.25 && !wetNow) {
    parts.push("cuatro ruedas de lluvia");
    reasons.push("está lloviendo");
  } else if (raining < 0.05 && wetNow) {
    parts.push("cuatro ruedas de medio");
    reasons.push("la pista se ha secado");
  } else if (p.wheels.length === 4) {
    const end = p.wheels.map((w, i) =>
      st.tyreSamples > 0 ? w.wear - st.tyreWearPerLap[i] * lapsAfter : w.wear >= WORN_NOW ? 1 : 0,
    );
    const front = Math.min(end[0], end[1]) < WORN_AT_END;
    const rear = Math.min(end[2], end[3]) < WORN_AT_END;
    const word = compoundWord(p.frontCompound) || "medio";
    if (front && rear) {
      parts.push(`cuatro ruedas de ${word}`);
      reasons.push("las cuatro ruedas no aguantan hasta el final");
    } else if (front) {
      parts.push(`ruedas delanteras de ${word}`, "no cambies las ruedas traseras");
      reasons.push("las delanteras no aguantan hasta el final");
    } else if (rear) {
      parts.push(`ruedas traseras de ${word}`, "no cambies las ruedas delanteras");
      reasons.push("las traseras no aguantan hasta el final");
    } else {
      parts.push("no cambies las ruedas");
      reasons.push("las ruedas aguantan");
    }
  }

  if (!parts.length) return null;
  return { order: parts.join(", "), reasons };
}
