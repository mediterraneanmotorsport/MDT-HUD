// The session sheet the engineer's language model answers from. The app computes every number
// (pace, gaps and their trend, stint, tyres, where a stop rejoins); the model only understands the
// question and says the answer. The history is kept as laps close; the sheet itself is built at
// question time, so the live part is from that instant.

import { FieldTracker, rejoinAfterStop } from "./raceStrategy";
import type { Snapshot, Vehicle } from "./types";

const carKey = (v: Vehicle) => v.slotId ?? v.id;

/** m:ss.s, or "—". */
export function lapClock(s: number): string {
  if (!(s > 0)) return "—";
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r < 10 ? "0" : ""}${r.toFixed(1)}`;
}

const sec = (s: number) => `${s.toFixed(1)}s`;
const pct = (x: number) => `${Math.round(x * 100)}%`;

interface PlayerLap {
  lap: number;
  time: number;
  pit: boolean;
  fuelUsed: number;
  veUsed: number;
  classPlace: number;
  /** Race-time gap (s) of each class rival to the player at the line, + = behind. */
  gaps: Map<number, number>;
}

/** Race time of a car, comparable across cars: laps down × lap time + gap to the leader. */
const raceTime = (v: Vehicle, lap: number) => v.lapsBehindLeader * lap + v.timeBehindLeader;

/** The player's laps and the class gaps at each line, kept while the session runs. */
export class SessionLog {
  laps: PlayerLap[] = [];
  private lastTotal = -1;
  private fuelAtLine = 0;
  private veAtLine = 0;
  private lapHadPit = false;
  private track = "";
  private kind = "";

  update(snap: Snapshot) {
    const me = snap.vehicles.find((v) => v.isPlayer);
    const p = snap.player;
    if (!me || !p) return;
    if (snap.session.track !== this.track || snap.session.kind !== this.kind) {
      this.track = snap.session.track;
      this.kind = snap.session.kind;
      this.laps = [];
      this.lastTotal = -1;
    }
    if (p.inPits) this.lapHadPit = true;
    if (this.lastTotal < 0) {
      this.lastTotal = me.totalLaps;
      this.fuelAtLine = p.fuel;
      this.veAtLine = p.virtualEnergy;
      return;
    }
    if (me.totalLaps === this.lastTotal) return;
    const lapRef = snap.strategy.avgLapTime > 0 ? snap.strategy.avgLapTime : me.lastLap;
    const mine = raceTime(me, lapRef);
    const gaps = new Map<number, number>();
    for (const v of snap.vehicles) {
      if (!v.isPlayer && v.class === me.class && v.finishStatus === 0) gaps.set(carKey(v), raceTime(v, lapRef) - mine);
    }
    this.laps.push({
      lap: me.totalLaps,
      time: me.lastLap,
      pit: this.lapHadPit,
      // A refuel at the stop makes the difference negative: not a usage then.
      fuelUsed: Math.max(0, this.fuelAtLine - p.fuel),
      veUsed: Math.max(0, this.veAtLine - p.virtualEnergy),
      classPlace: me.classPlace,
      gaps,
    });
    if (this.laps.length > 60) this.laps.shift();
    this.lastTotal = me.totalLaps;
    this.fuelAtLine = p.fuel;
    this.veAtLine = p.virtualEnergy;
    this.lapHadPit = p.inPits;
  }

  /** Seconds per lap a rival gains (+) or loses (−) on the player, over the last `n` laps. */
  trend(v: Vehicle, n = 3): number | null {
    const k = carKey(v);
    const xs = this.laps.filter((l) => !l.pit && l.gaps.has(k)).slice(-(n + 1));
    if (xs.length < 2) return null;
    const first = xs[0].gaps.get(k)!;
    const last = xs[xs.length - 1].gaps.get(k)!;
    // gap = rival − me: falling gap behind = rival gaining; falling gap ahead (negative) = me gaining.
    return (first - last) / (xs.length - 1);
  }
}

export interface SheetExtras {
  /** Stop time as programmed in LMU's pit menu, s. */
  standing?: number;
  /** "4 ruedas medio, 60 de energía…" when read. */
  pitPlan?: string;
}

/** The compact text the model reads: one fact per line, numbers already computed. */
export function buildSessionSheet(snap: Snapshot | null, field: FieldTracker, log: SessionLog, extras: SheetExtras = {}): string {
  if (!snap?.player) return "No hay sesión activa en pista.";
  const p = snap.player;
  const s = snap.session;
  const st = snap.strategy;
  const me = snap.vehicles.find((v) => v.isPlayer);
  if (!me) return "No hay sesión activa en pista.";
  const lines: string[] = [];
  const myPace = field.pace(me) || st.avgLapTime;

  const left =
    s.timeRemaining > 0 && s.kind === "race"
      ? `quedan ${Math.floor(s.timeRemaining / 60)} min (${st.lapsRemaining > 0 ? `~${Math.ceil(st.lapsRemaining)} vueltas` : "vueltas sin calcular"})`
      : s.timeRemaining > 0
        ? `quedan ${Math.floor(s.timeRemaining / 60)} min`
        : "";
  lines.push(`SESIÓN: ${s.kind} en ${s.track}, vuelta ${me.totalLaps + 1}${left ? `, ${left}` : ""}.`);
  const classCount = snap.vehicles.filter((v) => v.class === me.class).length;
  lines.push(`POSICIÓN: P${me.classPlace} de ${classCount} en ${me.class} (P${me.place} general). Paradas hechas: ${me.numPitstops}.${p.inPits ? " Ahora en boxes." : ""}`);

  // Pace
  const clean = log.laps.filter((l) => !l.pit && l.time > 0);
  const last5 = clean.slice(-5).map((l) => lapClock(l.time));
  lines.push(
    `TU RITMO: última ${lapClock(me.lastLap)}, mejor ${lapClock(me.bestLap)}, ritmo actual ${lapClock(myPace)}` +
      (last5.length ? `; últimas limpias ${last5.join(", ")}` : "") +
      (snap.timing.deltaPb != null ? `; delta con tu mejor en esta vuelta ${snap.timing.deltaPb >= 0 ? "+" : ""}${snap.timing.deltaPb.toFixed(2)}` : "") +
      ".",
  );
  const bestSectors = snap.timing.personalBestSectors;
  const lastSectors = snap.timing.lastSectors;
  if (bestSectors.some((x) => x > 0) && lastSectors.some((x) => x > 0)) {
    const d = lastSectors.map((x, i) => (x > 0 && bestSectors[i] > 0 ? x - bestSectors[i] : null));
    lines.push(`TUS SECTORES en la última vuelta comparados con tu mejor: ${d.map((x, i) => `S${i + 1} ${x == null ? "—" : `${x >= 0 ? "+" : ""}${x.toFixed(2)}`}`).join(", ")}.`);
  }

  // Fuel, energy, stint
  const stint: string[] = [];
  if (p.fuel > 0) stint.push(`gasolina ${p.fuel.toFixed(1)} L${st.fuelPerLap > 0 ? ` (${st.fuelPerLap.toFixed(2)} L/vuelta, da para ${st.lapsOfFuel.toFixed(1)} vueltas)` : ""}`);
  if (p.virtualEnergy > 0) stint.push(`energía virtual ${pct(p.virtualEnergy)}${st.vePerLap > 0 ? ` (${(st.vePerLap * 100).toFixed(1)}%/vuelta, da para ${st.lapsOfVe.toFixed(1)} vueltas)` : ""}`);
  if (stint.length) lines.push(`COMBUSTIBLE: ${stint.join("; ")}.`);
  const usage = [
    { laps: st.lapsOfFuel, what: "gasolina" },
    { laps: st.lapsOfVe, what: "energía" },
  ].filter((x) => x.laps > 0);
  if (usage.length && st.lapsRemaining > 0 && s.kind === "race") {
    const limit = usage.reduce((a, b) => (b.laps < a.laps ? b : a));
    const saving = 1 - limit.laps / st.lapsRemaining;
    lines.push(
      limit.laps >= st.lapsRemaining
        ? `FINAL: llegas al final sin parar (sobran ${(limit.laps - st.lapsRemaining).toFixed(1)} vueltas).`
        : `FINAL: NO llegas sin parar, te faltan ${(st.lapsRemaining - limit.laps).toFixed(1)} vueltas de ${limit.what}` +
            (saving <= 0.15 ? `; ahorrando un ${Math.round(saving * 100)}% por vuelta llegarías.` : `; ahorrando no llegas, tienes que parar (tu ${limit.what} da para ${limit.laps.toFixed(1)} vueltas más).`),
    );
  }
  lines.push(`STINT: ${snap.timing.stintLaps} vueltas, ${Math.round(snap.timing.stintTime / 60)} min.`);

  // Tyres and car
  const corner = ["DI", "DD", "TI", "TD"];
  const wear = p.wheels.map((w, i) => `${corner[i]} ${pct(w.wear)}`).join(", ");
  const temps = p.wheels.map((w, i) => `${corner[i]} ${Math.round((w.surfaceTemp[0] + w.surfaceTemp[1] + w.surfaceTemp[2]) / 3)}°`).join(", ");
  const press = p.wheels.map((w, i) => `${corner[i]} ${Math.round(w.pressure)}`).join(", ");
  const perLap = st.tyreSamples > 0 ? Math.max(...st.tyreWearPerLap) : 0;
  lines.push(
    `TUS NEUMÁTICOS ${p.frontCompound || "?"}, ${me.tyreLaps} vueltas con este juego: goma restante ${wear}` +
      (perLap > 0 ? `; la que más gasta pierde ${(perLap * 100).toFixed(1)}% por vuelta` : "") +
      `. Temperatura ${temps}. Presión kPa ${press}. Frenos máx ${Math.round(Math.max(...p.wheels.map((w) => w.brakeTemp)))}°.`,
  );
  const dmg = p.damage;
  if (dmg && (dmg.aero > 0.02 || dmg.suspension.some((x) => x > 0.02))) {
    lines.push(`DAÑOS: aero ${pct(dmg.aero)}, suspensión ${dmg.suspension.map((x, i) => `${corner[i]} ${pct(x)}`).join(", ")}.`);
  }
  lines.push(`ELECTRÓNICA: TC ${p.tc}, ABS ${p.abs}, mapa motor ${p.motorMap}, reparto de frenada ${(p.brakeBiasFront * 100).toFixed(1)}% delante.`);

  // Rivals in class: 3 ahead, 3 behind, with gap, pace and trend
  const lapRef = st.avgLapTime > 0 ? st.avgLapTime : myPace;
  const mine = raceTime(me, lapRef);
  const rivals = snap.vehicles
    .filter((v) => !v.isPlayer && v.class === me.class && v.finishStatus === 0)
    .map((v) => ({ v, gap: raceTime(v, lapRef) - mine }))
    .sort((a, b) => a.gap - b.gap);
  const near = [...rivals.filter((r) => r.gap < 0).slice(-3), ...rivals.filter((r) => r.gap >= 0).slice(0, 3)];
  if (near.length) {
    const desc = near.map(({ v, gap }) => {
      const t = log.trend(v);
      const pace = field.pace(v);
      const trend = t == null || Math.abs(t) < 0.05 ? "" : gap < 0 ? (t > 0 ? `, le recortas ${t.toFixed(1)}s/vuelta` : `, se escapa ${(-t).toFixed(1)}s/vuelta`) : t > 0 ? `, te recorta ${t.toFixed(1)}s/vuelta` : `, pierde ${(-t).toFixed(1)}s/vuelta`;
      return (
        `P${v.classPlace} ${v.driver} ${gap < 0 ? `${sec(-gap)} delante` : `${sec(gap)} detrás`}` +
        `, ritmo ${lapClock(pace)}, mejor ${lapClock(v.bestLap)}, ${v.numPitstops} ${v.numPitstops === 1 ? "parada" : "paradas"}, gomas ${v.tyreLaps} vueltas` +
        (v.inPits ? ", EN BOXES" : "") +
        trend
      );
    });
    lines.push(`RIVALES DE CLASE: ${desc.join(" | ")}.`);
  }
  const ahead = rivals.filter((r) => r.gap < 0).at(-1);
  const behind = rivals.find((r) => r.gap >= 0);
  const trendText = (v: Vehicle, isAhead: boolean) => {
    const t = log.trend(v);
    if (t == null || Math.abs(t) < 0.05) return "distancia estable";
    return isAhead ? (t > 0 ? `le recortas ${t.toFixed(1)}s por vuelta` : `se te escapa ${(-t).toFixed(1)}s por vuelta`) : t > 0 ? `te recorta ${t.toFixed(1)}s por vuelta` : `le sacas ${(-t).toFixed(1)}s por vuelta`;
  };
  lines.push(ahead ? `COCHE JUSTO DELANTE DE TI: ${ahead.v.driver} (P${ahead.v.classPlace}) a ${sec(-ahead.gap)}, ${trendText(ahead.v, true)}.` : "COCHE JUSTO DELANTE DE TI: nadie, vas líder de clase.");
  lines.push(behind ? `COCHE JUSTO DETRÁS DE TI: ${behind.v.driver} (P${behind.v.classPlace}) a ${sec(behind.gap)}, ${trendText(behind.v, false)}.` : "COCHE JUSTO DETRÁS DE TI: nadie de tu clase.");
  const leader = rivals.length ? snap.vehicles.find((v) => v.class === me.class && v.classPlace === 1) : null;
  if (leader && !leader.isPlayer) lines.push(`LÍDER DE CLASE: ${leader.driver}, ${sec(raceTime(leader, lapRef) - mine < 0 ? mine - raceTime(leader, lapRef) : 0)} por delante.`);
  const fastest = snap.vehicles.filter((v) => v.class === me.class && v.bestLap > 0).sort((a, b) => a.bestLap - b.bestLap)[0];
  if (fastest) lines.push(`VUELTA RÁPIDA DE CLASE: ${fastest.driver} ${lapClock(fastest.bestLap)}.`);

  // Pit stop now
  const { lane, measured } = field.laneLoss(s.track);
  const r = s.kind === "race" ? rejoinAfterStop(snap, lane, extras.standing ?? 0, measured, field) : null;
  if (r) {
    const out = [`SI ENTRAS A BOXES AHORA: sales P${r.classPlace} de tu clase`];
    if (r.ahead) out.push(`, ${sec(r.ahead.gap)} detrás de ${r.ahead.driver}`);
    if (r.behind) out.push(`, ${sec(r.behind.gap)} delante de ${r.behind.driver}`);
    out.push(`. La parada te cuesta ${Math.round(r.loss)}s en total (${Math.round(lane)}s de pit lane${measured ? "" : " estimado"} + ${Math.round(r.loss - lane)}s parado).`);
    if (r.virtualPlace != null) {
      out.push(` Posición virtual P${r.virtualPlace}: ${r.owe.join(" y ")} ${r.owe.length === 1 ? "tiene" : "tienen"} una parada pendiente más que tú y caerá${r.owe.length === 1 ? "" : "n"} detrás.`);
    }
    if (r.threat) out.push(` ${r.threat.driver} sale justo detrás y te alcanzará en la vuelta de salida.`);
    if (r.traffic) {
      out.push(` Tráfico a la salida: ${r.traffic.count > 1 ? `${r.traffic.count} coches cerca, el más cercano ` : ""}${r.traffic.driver} (${r.traffic.cls}) a ${sec(r.traffic.gap)} ${r.traffic.ahead ? "delante" : "detrás"}.`);
    }
    if (r.nextLap) out.push(r.nextLap.reaches === false ? " No te da para otra vuelta: hay que parar en esta." : ` Si esperas una vuelta más, sales P${r.nextLap.classPlace}.`);
    lines.push(out.join(""));
  }
  if (extras.pitPlan) lines.push(`PARADA PROGRAMADA: ${extras.pitPlan}.`);

  // Weather, flags, penalties
  const w = s.weather;
  lines.push(
    `CLIMA: ${w.raining > 0.05 ? `lloviendo ${pct(w.raining)}` : "seco"}, pista ${Math.round(w.trackTemp)}°, aire ${Math.round(w.ambientTemp)}°, humedad de pista ${pct(w.avgWetness)}.`,
  );
  const yellow = s.sectorYellow.map((y, i) => (y ? `S${i + 1}` : "")).filter(Boolean);
  if (yellow.length) lines.push(`BANDERAS: amarilla en ${yellow.join(", ")}.`);
  if (me.numPenalties > 0) lines.push(`SANCIONES PENDIENTES: ${me.numPenalties}.`);
  if (p.trackLimitsStepsPerPenalty > 0 && p.trackLimitsSteps > 0) {
    lines.push(`LÍMITES DE PISTA: ${p.trackLimitsSteps} de ${p.trackLimitsStepsPerPenalty} avisos antes de sanción.`);
  }
  return lines.join("\n");
}
