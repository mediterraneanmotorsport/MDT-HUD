// Race strategy from the telemetry: what a stop costs at each track (measured on every car's stops,
// lane and standing time apart), each car's pace, and where the player would rejoin: in class,
// counting the stops the cars ahead still owe, with the traffic around the pit exit, and against
// stopping one lap later. Pure functions plus a small tracker; the engineer says the results.

import type { Snapshot, Vehicle } from "./types";

/** Time lost in the pit lane alone (without standing still) when not measured yet at a track. */
export const DEFAULT_LANE_LOSS = 22;
/** Standing time assumed for a rival's stop when no stop has been seen yet. */
const DEFAULT_STANDING = 30;
/** Extra time of an out-lap on cold tyres, against a normal lap. */
const COLD_TYRES = 1.5;
/** Cars this close (s) to the player at the pit exit are traffic worth a word. */
const TRAFFIC_WINDOW = 2.5;
/** Lane samples kept per track. */
const MAX_SAMPLES = 10;

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const carKey = (v: Vehicle) => v.slotId ?? v.id;

interface Lap {
  time: number;
  /** The lap touched the pit lane. */
  pit: boolean;
  /** Seconds stood still in the lane during the lap. */
  still: number;
}

interface CarLog {
  laps: Lap[];
  lastTotal: number;
  lapHadPit: boolean;
  still: number;
}

interface Storage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

const sampleKey = (track: string) => `mdt_pitlane_samples_${track.toLowerCase().replace(/\s+/g, "_")}`;
const legacyKey = (track: string) => `mdt_pitlane_loss_${track.toLowerCase().replace(/\s+/g, "_")}`;

/**
 * Follows every car through the session: clean laps (pace) and stops. A stop is measured when a car
 * has gone in-lap, out-lap, normal lap: in + out against its normal pace is the whole loss, and the
 * time it stood still in the lane is taken out, leaving the lane loss of the track (kept per track).
 */
export class FieldTracker {
  private cars = new Map<number, CarLog>();
  private stills: number[] = [];
  private lastAt = 0;
  private track = "";
  private storage: Storage | null;

  constructor(storage: Storage | null = typeof localStorage !== "undefined" ? localStorage : null) {
    this.storage = storage;
  }

  /** Feed every snapshot; `nowMs` is a monotonic clock. */
  update(snap: Snapshot, nowMs: number = performance.now()) {
    const dt = this.lastAt > 0 ? Math.min(1, Math.max(0, (nowMs - this.lastAt) / 1000)) : 0;
    this.lastAt = nowMs;
    if (snap.session.track !== this.track) {
      this.track = snap.session.track;
      this.cars.clear();
      this.stills = [];
    }
    for (const v of snap.vehicles) {
      if (v.inGarage || v.finishStatus !== 0) continue;
      const k = carKey(v);
      let c = this.cars.get(k);
      if (!c) {
        c = { laps: [], lastTotal: v.totalLaps, lapHadPit: v.inPits, still: 0 };
        this.cars.set(k, c);
        continue;
      }
      if (v.inPits) {
        c.lapHadPit = true;
        if (v.speed < 0.5) c.still += dt;
      }
      if (v.totalLaps === c.lastTotal) continue;
      c.lastTotal = v.totalLaps;
      c.laps.push({ time: v.lastLap, pit: c.lapHadPit, still: c.still });
      c.lapHadPit = v.inPits;
      c.still = 0;
      if (c.laps.length > 12) c.laps.shift();
      this.measure(c);
    }
  }

  /** A stop just closed by a normal lap: one or two pit laps between clean laps. */
  private measure(c: CarLog) {
    const n = c.laps.length;
    const last = c.laps[n - 1];
    if (last.pit || last.time <= 0) return;
    const pit = c.laps[n - 2]?.pit ? (c.laps[n - 3]?.pit ? [c.laps[n - 3], c.laps[n - 2]] : [c.laps[n - 2]]) : [];
    if (!pit.length || pit.some((l) => l.time <= 0)) return;
    const ref = this.paceOf(c);
    if (ref <= 0) return;
    const still = pit.reduce((s, l) => s + l.still, 0);
    const lane = pit.reduce((s, l) => s + l.time, 0) - pit.length * ref - still;
    if (lane < 5 || lane > 90) return;
    if (still > 2) this.stills = [...this.stills.slice(-9), still];
    this.addSample(lane);
  }

  private addSample(lane: number) {
    if (!this.storage || !this.track) return;
    const key = sampleKey(this.track);
    let xs: number[] = [];
    try {
      xs = JSON.parse(this.storage.getItem(key) || "[]");
    } catch {}
    xs = [...xs.filter((x) => typeof x === "number"), Math.round(lane * 10) / 10].slice(-MAX_SAMPLES);
    this.storage.setItem(key, JSON.stringify(xs));
  }

  /** Lane loss at a track (without standing still) and whether it was measured there. */
  laneLoss(track: string): { lane: number; measured: boolean } {
    let xs: number[] = [];
    try {
      xs = JSON.parse(this.storage?.getItem(sampleKey(track)) || "[]");
    } catch {}
    if (xs.length) return { lane: median(xs), measured: true };
    const legacy = Number(this.storage?.getItem(legacyKey(track)) || "0");
    return legacy > 0 ? { lane: legacy, measured: true } : { lane: DEFAULT_LANE_LOSS, measured: false };
  }

  /** Typical standing time of the stops seen this session. */
  typicalStanding(fallback: number): number {
    return this.stills.length ? median(this.stills) : fallback > 0 ? fallback : DEFAULT_STANDING;
  }

  private paceOf(c: CarLog): number {
    const clean = c.laps.filter((l) => !l.pit && l.time > 0).map((l) => l.time);
    if (!clean.length) return 0;
    const best = Math.min(...clean);
    return median(clean.filter((t) => t < best * 1.07).slice(-5));
  }

  /** Green-flag pace of a car: median of its last clean laps, else its best lap. */
  pace(v: Vehicle): number {
    const c = this.cars.get(carKey(v));
    const p = c ? this.paceOf(c) : 0;
    return p > 0 ? p : v.bestLap > 0 ? v.bestLap * 1.01 : 0;
  }
}

/** Race time of a car, comparable across cars: laps down × lap time + gap to the leader. */
function raceTime(v: Vehicle, lap: number): number {
  return v.lapsBehindLeader * lap + v.timeBehindLeader;
}

/** Seconds `v` is behind `me` on the road (whatever the laps), at `v`'s pace. */
export function roadGapBehind(me: Vehicle, v: Vehicle, trackLength: number, pace: number): number {
  if (trackLength <= 0 || pace <= 0) return Infinity;
  const d = (((me.lapDist - v.lapDist) % trackLength) + trackLength) % trackLength;
  return (d / trackLength) * pace;
}

export interface StopCar {
  driver: string;
  /** Seconds, always positive. */
  gap: number;
}

export interface Rejoin {
  /** Position in class after the stop. */
  classPlace: number;
  ahead: StopCar | null;
  behind: StopCar | null;
  /** Seconds the stop costs (lane + standing). */
  loss: number;
  measured: boolean;
  /** Class place counting the stops the cars ahead still owe (null when it is the same). */
  virtualPlace: number | null;
  /** Cars ahead that drop behind once they stop. */
  owe: string[];
  /** Nearest car on the road at the pit exit, any class. */
  traffic: { driver: string; cls: string; sameClass: boolean; ahead: boolean; gap: number; count: number } | null;
  /** A class rival just behind at the exit that is quicker than your out-lap. */
  threat: { driver: string; gap: number; quicker: number } | null;
  /** Class place stopping one lap later, and whether the car reaches it (null = not known). */
  nextLap: { classPlace: number; reaches: boolean | null } | null;
}

/**
 * Where the player would rejoin if the stop cost `lane + standing` seconds now. `field` gives each
 * car's pace and what rivals' stops cost; without it every car runs at the player's average.
 */
export function rejoinAfterStop(
  snap: Snapshot | null,
  lane: number,
  standing: number,
  measured: boolean,
  field: FieldTracker | null = null,
): Rejoin | null {
  const me = snap?.vehicles.find((v) => v.isPlayer);
  const avg = snap?.strategy.avgLapTime ?? 0;
  const myPace = (me && field?.pace(me)) || avg;
  if (!snap || !me || myPace <= 0) return null;
  const loss = lane + standing;
  const pace = (v: Vehicle) => field?.pace(v) || myPace;
  const rivals = snap.vehicles.filter((v) => !v.isPlayer && v.class === me.class && v.finishStatus === 0 && !v.inGarage);

  const place = (laps: number) => {
    const mine = raceTime(me, myPace) + laps * myPace + loss;
    const ts = rivals.map((v) => ({ v, t: raceTime(v, myPace) + laps * pace(v) }));
    return { mine, ts, place: ts.filter((r) => r.t <= mine).length + 1 };
  };

  const now = place(0);
  const before = now.ts.filter((r) => r.t <= now.mine).sort((a, b) => b.t - a.t);
  const after = now.ts.filter((r) => r.t > now.mine).sort((a, b) => a.t - b.t);

  // Virtual: cars ahead that have stopped fewer times than the player will have, still owe one.
  let virtualPlace: number | null = null;
  const owe: string[] = [];
  if (snap.session.kind === "race" && snap.strategy.lapsRemaining > 2) {
    const rivalStop = lane + (field?.typicalStanding(standing) ?? (standing > 0 ? standing : DEFAULT_STANDING));
    for (const r of before) {
      if (!r.v.inPits && r.v.numPitstops < me.numPitstops + 1 && r.t + rivalStop > now.mine) owe.push(r.v.driver);
    }
    if (owe.length) virtualPlace = now.place - owe.length;
  }

  // Traffic: cars `g` s behind on the road now are `g - loss` s from the player at the exit.
  let traffic: Rejoin["traffic"] = null;
  const near = snap.vehicles
    .filter((v) => !v.isPlayer && !v.inGarage && !v.inPits && v.finishStatus === 0)
    .map((v) => ({ v, rel: roadGapBehind(me, v, snap.session.trackLength, pace(v)) - loss }))
    .filter((x) => Math.abs(x.rel) <= TRAFFIC_WINDOW)
    .sort((a, b) => Math.abs(a.rel) - Math.abs(b.rel));
  if (near.length) {
    const n = near[0];
    traffic = {
      driver: n.v.driver,
      cls: n.v.class,
      sameClass: n.v.class === me.class,
      ahead: n.rel < 0,
      gap: Math.abs(n.rel),
      count: near.length,
    };
  }

  // Threat: the first class car behind at the exit, if it gains more than the gap on the out-lap.
  let threat: Rejoin["threat"] = null;
  if (after[0]) {
    const gap = after[0].t - now.mine;
    const quicker = myPace + COLD_TYRES - pace(after[0].v);
    if (quicker > gap) threat = { driver: after[0].v.driver, gap, quicker };
  }

  const usage = [snap.strategy.lapsOfFuel, snap.strategy.lapsOfVe].filter((x) => x > 0);
  const reaches = usage.length ? Math.min(...usage) >= 1.3 : null;
  const later = place(1);

  return {
    classPlace: now.place,
    ahead: before[0] ? { driver: before[0].v.driver, gap: now.mine - before[0].t } : null,
    behind: after[0] ? { driver: after[0].v.driver, gap: after[0].t - now.mine } : null,
    loss,
    measured,
    virtualPlace,
    owe,
    traffic,
    threat,
    nextLap: { classPlace: later.place, reaches },
  };
}

export interface EnergyCoach {
  /** Energy per lap (fraction) that reaches the end with what is in the car. */
  target: number;
  /** Share to save against the current average, 0..1. */
  saving: number;
  lapsRemaining: number;
}

/** Most saving asked for: beyond it one more stop is the way, not lifting. */
export const MAX_SAVING = 0.12;

/**
 * Energy to use per lap to reach the end without another stop, when that is within reach
 * (missing at most `MAX_SAVING` of the use). Null when it already reaches, or cannot.
 */
export function energyCoach(snap: Snapshot | null): EnergyCoach | null {
  const p = snap?.player;
  const st = snap?.strategy;
  if (!snap || !p || !st || snap.session.kind !== "race") return null;
  if (p.virtualEnergy <= 0 || st.vePerLap <= 0 || st.lapsRemaining <= 1) return null;
  const reserve = 0.005;
  const target = Math.max(0, p.virtualEnergy - reserve) / st.lapsRemaining;
  if (target >= st.vePerLap) return null; // reaches the end already
  const saving = 1 - target / st.vePerLap;
  if (saving > MAX_SAVING) return null;
  return { target, saving, lapsRemaining: st.lapsRemaining };
}

