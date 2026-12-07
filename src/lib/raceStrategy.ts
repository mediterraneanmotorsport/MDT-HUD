// Race strategy from the telemetry: where you would rejoin after a stop, how much energy to save
// to reach the end without one more stop, and the time a stop really costs (measured on your own
// stops at each track). Pure functions plus a small tracker; the engineer says the results.

import type { Snapshot, Vehicle } from "./types";

/** Time lost in the pit lane alone (without standing still) when not measured yet at a track. */
export const DEFAULT_LANE_LOSS = 22;

/** Race time of a car, comparable across cars: laps down × lap time + gap to the leader. */
function raceTime(v: Vehicle, lap: number): number {
  return v.lapsBehindLeader * lap + v.timeBehindLeader;
}

export interface Rejoin {
  /** Position in class after the stop. */
  classPlace: number;
  ahead: { driver: string; gap: number } | null;
  behind: { driver: string; gap: number } | null;
  /** Seconds the stop costs (lane + standing). */
  loss: number;
  measured: boolean;
}

/** Where the player would rejoin, in class, if the stop cost `loss` seconds now. */
export function rejoinAfterStop(snap: Snapshot | null, loss: number, measured: boolean): Rejoin | null {
  const me = snap?.vehicles.find((v) => v.isPlayer);
  const lap = snap?.strategy.avgLapTime ?? 0;
  if (!snap || !me || lap <= 0) return null;
  const mine = raceTime(me, lap) + loss;
  const rivals = snap.vehicles
    .filter((v) => !v.isPlayer && v.class === me.class && v.finishStatus === 0 && !v.inGarage)
    .map((v) => ({ driver: v.driver, t: raceTime(v, lap) }));
  const before = rivals.filter((r) => r.t <= mine).sort((a, b) => b.t - a.t);
  const after = rivals.filter((r) => r.t > mine).sort((a, b) => a.t - b.t);
  return {
    classPlace: before.length + 1,
    ahead: before[0] ? { driver: before[0].driver, gap: mine - before[0].t } : null,
    behind: after[0] ? { driver: after[0].driver, gap: after[0].t - mine } : null,
    loss,
    measured,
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

/**
 * Measures what a stop costs at a track: in-lap + out-lap against two normal laps. Kept per track
 * in localStorage as the pit lane loss (the standing time is taken out: it changes every stop).
 */
export class PitLossTracker {
  private lapHadPit = false;
  private lastLapNumber = -1;
  private laps: { time: number; pit: boolean }[] = [];
  private standing = 0;

  /** Seconds the stop as now configured would cost here, and whether the lane part was measured. */
  loss(track: string, standing: number): { loss: number; measured: boolean } {
    const saved = Number(localStorage.getItem(key(track)) || "0");
    return { loss: (saved > 0 ? saved : DEFAULT_LANE_LOSS) + standing, measured: saved > 0 };
  }

  /** Feed every snapshot; `standing` is the stop time the game estimated at pit entry. */
  update(snap: Snapshot, standing: number | null) {
    const me = snap.vehicles.find((v) => v.isPlayer);
    const p = snap.player;
    if (!me || !p) return;
    if (p.inPits && !me.inGarage) {
      this.lapHadPit = true;
      if (standing != null && standing > 0) this.standing = standing;
    }
    if (this.lastLapNumber < 0) this.lastLapNumber = me.totalLaps;
    if (me.totalLaps === this.lastLapNumber) return;
    this.lastLapNumber = me.totalLaps;
    if (me.lastLap > 0) this.laps.push({ time: me.lastLap, pit: this.lapHadPit });
    this.lapHadPit = p.inPits;
    if (this.laps.length > 8) this.laps.shift();
    // In-lap then out-lap, both touching the lane, then a normal lap closes the measurement.
    const n = this.laps.length;
    if (n >= 3 && this.laps[n - 3].pit && this.laps[n - 2].pit && !this.laps[n - 1].pit) {
      const normal = this.laps.filter((l) => !l.pit).map((l) => l.time);
      const ref = Math.min(...normal);
      const lane = this.laps[n - 3].time + this.laps[n - 2].time - 2 * ref - this.standing;
      if (lane > 5 && lane < 90) localStorage.setItem(key(snap.session.track), String(Math.round(lane * 10) / 10));
    }
  }
}

const key = (track: string) => `mdt_pitlane_loss_${track.toLowerCase().replace(/\s+/g, "_")}`;
