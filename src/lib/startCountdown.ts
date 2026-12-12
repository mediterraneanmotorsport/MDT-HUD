// Countdown to green for rolling starts. LMU gives no countdown there: the formation (phase 3)
// turns green (phase 5) when the leader reaches a point shortly before the line, ~125-130 m at
// Watkins Glen, at pace-car speed. From the leader's distance and speed we know how many seconds
// are left. The green point is learnt per track from the starts seen (shared by every window).

import type { Snapshot } from "./types";

/** Metres before the line where LMU turns a rolling start green, until a track has been seen. */
const DEFAULT_GREEN_BEFORE_LINE = 130;
/** No countdown in the first part of the formation (the leader may start near the line). */
const MIN_FORMATION_SECONDS = 40;
/** Show the countdown from this many seconds before green. */
export const COUNTDOWN_FROM = 15;

const key = (track: string) => `mdt_green_point_${track}`;

function learntGreenPoint(track: string): number {
  try {
    const list = JSON.parse(localStorage.getItem(key(track)) ?? "[]") as number[];
    if (!list.length) return DEFAULT_GREEN_BEFORE_LINE;
    const sorted = [...list].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  } catch {
    return DEFAULT_GREEN_BEFORE_LINE;
  }
}

function rememberGreenPoint(track: string, beforeLine: number) {
  if (!(beforeLine > 0 && beforeLine < 1500)) return;
  try {
    const list = JSON.parse(localStorage.getItem(key(track)) ?? "[]") as number[];
    list.push(Math.round(beforeLine));
    localStorage.setItem(key(track), JSON.stringify(list.slice(-5)));
  } catch {}
}

export class StartCountdown {
  /** Only one user per window should learn, or every start counts twice. */
  private learn: boolean;
  constructor(learn = true) {
    this.learn = learn;
  }
  private prevPhase = -1;
  private formationSince = 0;
  private lastLeader: { dist: number; speed: number; length: number; at: number } | null = null;

  /** Seconds until green during a rolling start's last approach, else null. */
  update(snap: Snapshot | null): number | null {
    const s = snap?.session;
    if (!snap || !s) return null;
    const now = performance.now();
    if (s.phase === 3 && this.prevPhase !== 3) this.formationSince = now;
    // Green: learn where it happened for this track.
    if (this.learn && s.phase === 5 && this.prevPhase === 3 && this.lastLeader && now - this.lastLeader.at < 1500) {
      const l = this.lastLeader;
      const travelled = (l.speed * (now - l.at)) / 1000;
      rememberGreenPoint(s.track, l.length - (l.dist + travelled));
    }
    this.prevPhase = s.phase;
    if (s.phase !== 3 || s.kind !== "race") {
      this.lastLeader = null;
      return null;
    }
    const leader = snap.vehicles.find((v) => v.place === 1);
    const length = s.trackLength;
    if (!leader || !(length > 0)) return null;
    this.lastLeader = { dist: leader.lapDist, speed: leader.speed, length, at: now };
    if ((now - this.formationSince) / 1000 < MIN_FORMATION_SECONDS || leader.speed < 5) return null;
    const left = length - learntGreenPoint(s.track) - leader.lapDist;
    if (left < 0) return null;
    const t = left / leader.speed;
    return t <= COUNTDOWN_FROM ? t : null;
  }
}
