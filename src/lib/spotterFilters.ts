// Pure telemetry filters for the spotter and AI engineer:
// 1. Private qualifying in Le Mans Ultimate: rivals are ghosts on track, so lateral traffic,
//    pit-exit traffic, and yellow/green/blue/FCY flags never affect the driver.
// 2. Local yellow flags in race: only warn when the incident actually affects the driver
//    (personal flag, same sector, approaching the next sector boundary, or a slow/stopped car
//    ahead within proximity).

import type { Snapshot, Vehicle } from "./types";

/** In LMU, qualifying sessions are private (other cars are ghosted and flags don't affect you). */
export function isPrivateQualifying(snap: Snapshot | null | undefined): boolean {
  return snap?.session?.kind === "qualifying";
}

export interface YellowRelevance {
  affected: boolean;
  /** 1..3 sector where the relevant yellow is, or null if not affected. */
  sector: number | null;
  reason: "personal" | "same_sector" | "approaching_sector" | "nearby_incident" | null;
}

/**
 * Determines whether a local yellow flag currently affects the player on track.
 * Never fires in private qualifying or in the pit lane, and never fires for a yellow
 * in a distant sector on the other side of the circuit.
 */
export function relevantYellowFlag(snap: Snapshot, me: Vehicle | undefined): YellowRelevance {
  const p = snap.player;
  const s = snap.session;
  if (!p || p.inPits || isPrivateQualifying(snap)) {
    return { affected: false, sector: null, reason: null };
  }

  const curSec =
    me?.sector && me.sector >= 1 && me.sector <= 3
      ? me.sector
      : p.sector >= 1 && p.sector <= 3
        ? p.sector
        : 1;
  const nextSec = (curSec % 3) + 1;

  // 1. LMU itself is showing the player a personal yellow flag (1=single, 2=double)
  if (me?.flag === 1 || me?.flag === 2) {
    return { affected: true, sector: curSec, reason: "personal" };
  }

  // 2. Yellow active in the player's current sector
  const curSecYellow = Boolean(s.sectorYellow?.[curSec - 1]);
  if (curSecYellow) {
    return { affected: true, sector: curSec, reason: "same_sector" };
  }

  // 3. Yellow active in the immediately upcoming sector AND the player is close to entering it
  const nextSecYellow = Boolean(s.sectorYellow?.[nextSec - 1]);
  const L = s.trackLength > 0 ? s.trackLength : 0;
  if (nextSecYellow && L > 0) {
    const sectorLen = L / 3;
    const approxSectorEnd = curSec * sectorLen;
    const distToNext = approxSectorEnd - p.lapDist;
    // Warn when within ~650 m (or last 14% of the lap on shorter circuits) of the next sector.
    const warnDist = Math.min(650, L * 0.14);
    if (distToNext <= warnDist && distToNext >= -sectorLen * 0.25) {
      return { affected: true, sector: nextSec, reason: "approaching_sector" };
    }
  }

  // 4. Slow or stopped car ahead on track within 500 m while any local yellow is out
  if (L > 0 && s.sectorYellow?.some(Boolean)) {
    for (const v of snap.vehicles) {
      if (v.isPlayer || v.inPits || v.finishStatus !== 0) continue;
      if (v.speed >= 18) continue; // >= ~65 km/h is normal racing speed
      const aheadDist = (v.lapDist - p.lapDist + L) % L;
      if (aheadDist > 5 && aheadDist <= 500) {
        const sec = v.sector >= 1 && v.sector <= 3 ? v.sector : curSec;
        return { affected: true, sector: sec, reason: "nearby_incident" };
      }
    }
  }

  return { affected: false, sector: null, reason: null };
}

/**
 * True only when the driver actually needs to conserve fuel or virtual energy to finish the race
 * or stretch a stint (never true when fuel/VE comfortably exceeds remaining laps, or in qualy/practice).
 */
export function needsFuelOrEnergySave(snap: Snapshot | null | undefined): boolean {
  if (!snap?.player || snap.session?.kind !== "race") return false;
  const st = snap.strategy;
  if (!st || st.samples < 2 || !(st.lapsRemaining > 1.0)) return false;
  const candidates = [st.lapsOfFuel, snap.player.virtualEnergy > 0 ? st.lapsOfVe : 0].filter((x) => x > 0);
  if (candidates.length === 0) return false;
  const minRem = Math.min(...candidates);
  return minRem < st.lapsRemaining + 0.5;
}

export type PositionChangeEvent =
  | "Lider Carrera"
  | "Posicion Ganada"
  | "Ganadas Incidente"
  | "Posicion Perdida"
  | "Perdidas Por Fallo"
  | null;

export interface PositionChangeInput {
  startPlace: number;
  endPlace: number;
  /** True if the player recently had a spin, sudden speed drop, off-track, or lap invalidation. */
  playerMistake: boolean;
  /** True if a yellow flag or slow/stopped rival car was nearby when positions were gained. */
  incidentAhead: boolean;
  /** True if all gained positions were simply from rivals ahead entering the pit lane. */
  onlyPitPasses: boolean;
}

export interface PositionChangeDecision {
  event: PositionChangeEvent;
  gained: number;
  lost: number;
}

/**
 * Classifies a settled class-position change into the right race-engineer call:
 * - Gaining P1 -> "Lider Carrera"
 * - Gaining 1 spot cleanly -> "Posicion Ganada" (congratulations on overtake)
 * - Gaining >=2 spots (especially via an incident/yellow ahead) -> "Ganadas Incidente"
 * - Losing 1 spot cleanly in battle -> "Posicion Perdida" (encouragement)
 * - Losing >=2 spots OR losing spot(s) right after a mistake/off-track -> "Perdidas Por Fallo"
 * - Passing cars that merely pitted (with no on-track overtake) -> null (no false hype)
 */
export function classifyPositionChange(input: PositionChangeInput): PositionChangeDecision {
  const delta = input.startPlace - input.endPlace; // positive = gained positions
  if (delta === 0 || input.startPlace <= 0 || input.endPlace <= 0) {
    return { event: null, gained: 0, lost: 0 };
  }
  if (delta > 0) {
    if (input.onlyPitPasses && input.endPlace > 1) {
      return { event: null, gained: delta, lost: 0 };
    }
    if (input.endPlace === 1) {
      return { event: "Lider Carrera", gained: delta, lost: 0 };
    }
    if (delta >= 2 || input.incidentAhead) {
      return { event: "Ganadas Incidente", gained: delta, lost: 0 };
    }
    return { event: "Posicion Ganada", gained: delta, lost: 0 };
  }
  const lost = Math.abs(delta);
  if (lost >= 2 || input.playerMistake) {
    return { event: "Perdidas Por Fallo", gained: 0, lost };
  }
  return { event: "Posicion Perdida", gained: 0, lost };
}

export type Lap1StartEvent = "Salida Limpia Ganando" | "Salida Limpia Solida" | "Salida Caotica" | null;

export interface Lap1StartInput {
  startPlace: number;
  currentPlace: number;
  hadIncident: boolean;
}

export interface Lap1StartDecision {
  event: Lap1StartEvent;
  gained: number;
  lost: number;
}

/**
 * Evaluates the driver's opening lap (Lap 1) outcome in class:
 * - Incident/spin or >=2 places lost -> "Salida Caotica" (morale/recovery)
 * - Clean start gaining >=1 place -> "Salida Limpia Ganando" (congratulations)
 * - Clean start holding position -> "Salida Limpia Solida" (positive reinforcement)
 * - Cleanly losing just 1 spot -> null (already covered by Posicion Perdida)
 */
export function classifyLap1Start(input: Lap1StartInput): Lap1StartDecision {
  if (input.startPlace <= 0 || input.currentPlace <= 0) {
    return { event: null, gained: 0, lost: 0 };
  }
  const delta = input.startPlace - input.currentPlace;
  const gained = Math.max(0, delta);
  const lost = Math.max(0, -delta);
  if (input.hadIncident || lost >= 2) {
    return { event: "Salida Caotica", gained, lost };
  }
  if (gained >= 1) {
    return { event: "Salida Limpia Ganando", gained, lost: 0 };
  }
  if (delta === 0) {
    return { event: "Salida Limpia Solida", gained: 0, lost: 0 };
  }
  return { event: null, gained: 0, lost };
}

export function isWetCompound(frontCompound?: string | null, rearCompound?: string | null): boolean {
  const txt = `${frontCompound ?? ""} ${rearCompound ?? ""}`.toLowerCase();
  return /wet|rain|lluv|inter/.test(txt);
}

export type RainTyreAction = "box_for_wets" | "box_for_slicks" | "stay_slicks" | "stay_wets" | "dry";

export interface RainTyreAdvice {
  action: RainTyreAction;
  isWetTyre: boolean;
  rainingPct: number;
  wetnessPct: number;
  summaryEs: string;
}

/**
 * Evaluates current track wetness, rain intensity, and mounted tyre compound
 * so both proactive spotter calls and conversational AI answers give coherent
 * slick <-> wet crossover advice.
 */
export function evaluateRainTyreStrategy(snap: Snapshot | null | undefined): RainTyreAdvice {
  const w = snap?.session?.weather;
  const p = snap?.player;
  const rain = w?.raining ?? 0;
  const wet = w?.avgWetness ?? 0;
  const rainingPct = Math.round(rain * 100);
  const wetnessPct = Math.round(wet * 100);
  const onWets = isWetCompound(p?.frontCompound, p?.rearCompound);

  if (!onWets) {
    if (wet >= 0.3 || (rain >= 0.35 && wet >= 0.18)) {
      return {
        action: "box_for_wets",
        isWetTyre: false,
        rainingPct,
        wetnessPct,
        summaryEs: `Pista al ${wetnessPct} por ciento de humedad y llevas secos. Ya compensa entrar a montar gomas de lluvia.`,
      };
    }
    if (rain >= 0.05 || wet >= 0.08) {
      return {
        action: "stay_slicks",
        isWetTyre: false,
        rainingPct,
        wetnessPct,
        summaryEs: `Humedad al ${wetnessPct} por ciento${rain >= 0.05 ? ` con lluvia al ${rainingPct}` : ""}. Todavía es pista de secos, aguanta fuera y cuida los pianos.`,
      };
    }
    return {
      action: "dry",
      isWetTyre: false,
      rainingPct,
      wetnessPct,
      summaryEs: `Pista seca${w?.trackTemp ? ` a ${Math.round(w.trackTemp)} grados` : ""}. Vas perfecto con secos.`,
    };
  }

  // Currently on wet/inter tyres
  if (rain < 0.05 && wet <= 0.14) {
    return {
      action: "box_for_slicks",
      isWetTyre: true,
      rainingPct,
      wetnessPct,
      summaryEs: `La pista ya bajó al ${wetnessPct} por ciento de humedad y no llueve. Es momento de entrar y pasar a slicks.`,
    };
  }
  return {
    action: "stay_wets",
    isWetTyre: true,
    rainingPct,
    wetnessPct,
    summaryEs: `Humedad al ${wetnessPct} por ciento${rain >= 0.05 ? ` y lloviendo al ${rainingPct}` : ""}. Sigues en el compuesto correcto con gomas de lluvia.`,
  };
}

function classRank(cls?: string | null): number {
  const c = (cls ?? "").toLowerCase();
  if (/hyper|lmh|lmdh|gtp/.test(c)) return 3;
  if (/lmp2/.test(c)) return 2;
  if (/lmp3/.test(c)) return 1.5;
  if (/gt3|gte|lmgt/.test(c)) return 1;
  return 0;
}

export interface FasterClassTrain {
  count: number;
  classLabel: string;
  etaSec: number;
  nearestDistM: number;
}

/**
 * Detects faster-class prototypes (Hypercar / LMP2) closing in from behind to lap the driver.
 * Returns null in private qualifying, in pits, or when no faster-class car is within 450 m behind.
 */
export function detectFasterClassTrain(snap: Snapshot | null | undefined, me?: Vehicle | null): FasterClassTrain | null {
  if (!snap?.player || !me || snap.player.inPits || isPrivateQualifying(snap)) return null;
  const myRank = classRank(me.class);
  if (myRank <= 0 || myRank >= 3) return null;
  const trackLen = snap.session?.trackLength ?? 0;
  if (trackLen < 500) return null;

  const myDist = me.lapDist;
  const mySpeed = Math.max(15, snap.player.speed);
  const approaching: { dist: number; eta: number; rank: number }[] = [];

  for (const v of snap.vehicles) {
    if (v.isPlayer || v.inPits) continue;
    const r = classRank(v.class);
    if (r <= myRank) continue;
    const distBehind = (myDist - v.lapDist + trackLen) % trackLen;
    if (distBehind < 12 || distBehind > 450) continue;
    const closing = Math.max(4, v.speed - mySpeed, r - myRank >= 1.5 ? 10 : 6);
    const eta = distBehind / closing;
    if (eta <= 12) {
      approaching.push({ dist: distBehind, eta, rank: r });
    }
  }
  if (approaching.length === 0) return null;
  approaching.sort((a, b) => a.dist - b.dist);
  const nearest = approaching[0];
  const hasHyper = approaching.some((a) => a.rank >= 3);
  const hasLmp2 = approaching.some((a) => a.rank >= 2 && a.rank < 3);
  const classLabel =
    hasHyper && hasLmp2
      ? "prototipos"
      : hasHyper
        ? approaching.length > 1
          ? "Hypercars"
          : "Hypercar"
        : "LMP2";

  return {
    count: approaching.length,
    classLabel,
    etaSec: Math.max(1, Math.round(nearest.eta)),
    nearestDistM: Math.round(nearest.dist),
  };
}

export interface SlowerClassAhead {
  /** "un GT3", "dos LMP3"… ready to say. */
  classLabel: string;
  count: number;
  etaSec: number;
  nearestDistM: number;
  /** The nearest car, so the same one is not announced again. */
  id: number;
}

const SLOW_CLASS_NAME: Record<number, string> = { 1: "GT3", 1.5: "LMP3", 2: "LMP2" };
const COUNT_WORD = ["", "un", "dos", "tres", "cuatro"];

/**
 * A slower-class car ahead on the road (the relative, not the classification) that the driver
 * will reach within `maxEtaSec`: a Hypercar catching an LMP2 or GT3, an LMP2 catching an LMP3 or
 * GT3… Cars of that class within 150 m of the nearest one are counted with it ("dos GT3").
 * Any session except LMU's private qualifying (rivals are ghosts there); null in the pits.
 */
export function detectSlowerClassAhead(
  snap: Snapshot | null | undefined,
  me?: Vehicle | null,
  maxEtaSec = 6,
): SlowerClassAhead | null {
  if (!snap?.player || !me || snap.player.inPits || isPrivateQualifying(snap)) return null;
  const myRank = classRank(me.class);
  if (myRank <= 1) return null; // a GT3 has no slower class to catch
  const trackLen = snap.session?.trackLength ?? 0;
  if (trackLen < 500) return null;
  const mySpeed = snap.player.speed;
  if (mySpeed < 20) return null;

  const ahead: { v: Vehicle; dist: number; eta: number; rank: number }[] = [];
  for (const v of snap.vehicles) {
    if (v.isPlayer || v.inPits) continue;
    const r = classRank(v.class);
    if (r <= 0 || r >= myRank) continue;
    const dist = (v.lapDist - me.lapDist + trackLen) % trackLen;
    if (dist < 25 || dist > 450) continue;
    const closing = mySpeed - v.speed;
    if (closing < 2) continue; // not catching it (or it is on a straight and pulling away)
    ahead.push({ v, dist, eta: dist / closing, rank: r });
  }
  if (ahead.length === 0) return null;
  ahead.sort((a, b) => a.dist - b.dist);
  const nearest = ahead[0];
  if (nearest.eta > maxEtaSec) return null;
  const group = ahead.filter((a) => a.rank === nearest.rank && a.dist - nearest.dist <= 150).length;
  const name = SLOW_CLASS_NAME[nearest.rank] ?? (nearest.v.class || "coche lento");
  return {
    classLabel: `${COUNT_WORD[group] ?? String(group)} ${name}`,
    count: group,
    etaSec: Math.max(1, Math.round(nearest.eta)),
    nearestDistM: Math.round(nearest.dist),
    id: nearest.v.id,
  };
}

export interface TyreWearBalanceAdvice {
  axle: "delantero" | "trasero";
  frontPct: number;
  rearPct: number;
  diffPct: number;
  advice: string;
}

/**
 * Detects significant front-vs-rear tyre wear imbalance during a race stint (>= 10% gap
 * once the most-worn tyre drops below 72%) and returns actionable brake-bias / TC coaching.
 */
export function evaluateTyreWearBalance(snap: Snapshot | null | undefined): TyreWearBalanceAdvice | null {
  if (!snap?.player || snap.session?.kind !== "race" || snap.player.inPits) return null;
  const w = snap.player.wheels;
  if (!Array.isArray(w) || w.length < 4) return null;
  const wears = w.map((x) => Math.round((x.wear ?? 1) * 100));
  const minWear = Math.min(...wears);
  if (minWear >= 72 || minWear <= 5) return null;

  const frontPct = Math.round((wears[0] + wears[1]) / 2);
  const rearPct = Math.round((wears[2] + wears[3]) / 2);
  const diff = Math.abs(frontPct - rearPct);
  if (diff < 10) return null;

  if (frontPct < rearPct) {
    return {
      axle: "delantero",
      frontPct,
      rearPct,
      diffPct: diff,
      advice: "retrasa un punto el reparto de frenada y suelta freno antes de meter dirección",
    };
  }
  return {
    axle: "trasero",
    frontPct,
    rearPct,
    diffPct: diff,
    advice: "sube un punto el control de tracción o adelanta un punto el reparto de frenada",
  };
}

export interface PitWindowPreAlert {
  lapsLeft: number;
  tyreAdvice: string;
  reason: "combustible" | "energía virtual";
}

/**
 * Fires a proactive strategic pre-alert ~2 laps before the mandatory pit window
 * (between 1.5 and 2.6 laps of fuel/VE remaining when the race still has more laps to go),
 * including whether a tyre change is recommended based on current wear.
 */
export function evaluatePitWindowPreAlert(snap: Snapshot | null | undefined): PitWindowPreAlert | null {
  if (!snap?.player || snap.session?.kind !== "race" || snap.player.inPits) return null;
  const st = snap.strategy;
  if (!st || st.samples < 2 || !(st.lapsRemaining > 2.8)) return null;

  const hasVe = (snap.player.virtualEnergy ?? 0) > 0 && st.lapsOfVe > 0;
  const fuelLaps = st.lapsOfFuel > 0 ? st.lapsOfFuel : 999;
  const veLaps = hasVe ? st.lapsOfVe : 999;
  const minLaps = Math.min(fuelLaps, veLaps);
  if (minLaps < 1.5 || minLaps > 2.6) return null;

  const reason: "combustible" | "energía virtual" = veLaps < fuelLaps ? "energía virtual" : "combustible";
  const w = snap.player.wheels;
  const minWear = Array.isArray(w) && w.length >= 4 ? Math.min(...w.map((x) => Math.round((x.wear ?? 1) * 100))) : 100;
  const tyreAdvice =
    minWear < 58
      ? `gomas al ${minWear} por ciento, conviene cambiarlas`
      : `gomas todavía al ${minWear} por ciento, puedes aguantarlas si quieres ahorrar tiempo`;

  return {
    lapsLeft: Math.round(minLaps * 10) / 10,
    tyreAdvice,
    reason,
  };
}

export type RaceFinishState = "running" | "leader_finished" | "player_finished";

/**
 * Separates "the race leader has taken the checkered flag" (session.phase === 8 while
 * player's finishStatus is still 0) from "the player has actually crossed the finish line"
 * (me.finishStatus === 1). Prevents calling Victory/Podium/Final results before the driver finishes.
 */
export function evaluateRaceFinishState(snap: Snapshot | null | undefined, me?: Vehicle | null): RaceFinishState {
  if (!snap?.session) return "running";
  if (me?.finishStatus != null && me.finishStatus === 1) return "player_finished";
  if (snap.session.kind === "race" && snap.session.phase === 8) return "leader_finished";
  return "running";
}

export type FxCondition = "day" | "night" | "rain";

/**
 * Classifies live LMU weather & time-of-day into "rain" | "night" | "day"
 * for automatic onboard FX preset switching.
 */
export function selectAutoFxCondition(snap: Snapshot | null | undefined): FxCondition {
  const s = snap?.session;
  if (!s) return "day";
  const w = s.weather;
  if (w && (w.avgWetness >= 0.2 || w.raining >= 0.15)) return "rain";
  const tod = s.timeOfDay;
  if (typeof tod === "number" && tod > 0) {
    const secInDay = ((tod % 86400) + 86400) % 86400;
    if (secInDay < 6.5 * 3600 || secInDay >= 20.5 * 3600) return "night";
  }
  return "day";
}




/**
 * Track limits margin of the player, in LMU warning points: how many they have, how many give a
 * penalty, and how many are left. Null when the session has no track limits penalty.
 */
export function trackLimitsMargin(p: {
  trackLimitsSteps: number;
  trackLimitsStepsPerPenalty: number;
  trackLimitsStepsPerPoint: number;
} | null | undefined): { have: number; max: number; left: number } | null {
  if (!p || !(p.trackLimitsStepsPerPenalty > 0)) return null;
  const per = p.trackLimitsStepsPerPoint > 0 ? p.trackLimitsStepsPerPoint : 1;
  const have = Math.max(0, p.trackLimitsSteps) / per;
  const max = p.trackLimitsStepsPerPenalty / per;
  return { have, max, left: Math.max(0, max - have) };
}

/** True when one more warning point gives the penalty (the only time to say "one more and…"). */
export function isLastTrackLimitsWarning(margin: { left: number } | null): boolean {
  return margin != null && margin.left <= 1.001;
}

/**
 * What the engineer says when LMU gives a track limits warning: the real margin, never "one more
 * and they penalise us" while there are several left.
 */
export function trackLimitsWarningPhrase(margin: { have: number; max: number; left: number } | null, random: () => number = Math.random): string {
  const pick = (xs: string[]) => xs[Math.min(xs.length - 1, Math.floor(random() * xs.length))];
  if (!margin) return pick(["Aviso de límites de pista. Mete el coche dentro.", "Te han avisado por límites de pista, cuidado."]);
  if (isLastTrackLimitsWarning(margin)) {
    return pick([
      "Último aviso de límites de pista. El siguiente es sanción.",
      "Aviso de límites. Uno más y nos sancionan.",
      "Cuidado, estás al límite de avisos. Nada de pisar fuera.",
    ]);
  }
  const n = Math.floor(margin.left);
  if (n <= 1) return pick(["Aviso de límites de pista. Te queda margen para uno más, no lo gastes.", "Otro aviso de límites. Queda poco margen, cuidado."]);
  const nEs = ["", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez"][n] ?? String(n);
  return pick([
    `Aviso de límites de pista. Te quedan ${nEs} antes de la sanción.`,
    `Límites de pista, aviso. Margen para ${nEs} más, pero no te acostumbres.`,
    `Te avisan por límites de pista. Quedan ${nEs}, mete el coche dentro.`,
  ]);
}
