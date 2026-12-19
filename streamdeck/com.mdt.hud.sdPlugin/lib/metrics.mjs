// What each «Dato en vivo» key shows, from MDT's snapshot (src/lib/types.ts, served by the app
// at /__deck/state with the player's car and its class rivals one place ahead and behind).

import { adviceChanges, adviseTyres, DAMAGE_MIN, damageOf, entryOf, fuelOption, fuelPmc, optText, PMC, pitDue, repairSet, repairTarget, tyreSwitch } from "./boxes.mjs";
import { COLORS } from "./keyImage.mjs";

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const comma = (v, d = 1) => v.toFixed(d).replace(".", ",");

/** 83.456 → "1:23.456"; with `short` one decimal ("1:23.4"). */
export function lapText(secs, short = false) {
  const s = num(secs);
  if (s == null || s <= 0) return "—";
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const r = short ? rest.toFixed(1) : rest.toFixed(3);
  return `${m}:${rest < 10 ? "0" : ""}${r}`;
}

/** 4521 → "1:15:21", 754 → "12:34". */
export function clockText(secs) {
  const s = num(secs);
  if (s == null || s < 0) return "—";
  const t = Math.floor(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Signed seconds: "+0,35", "-1,20". */
export function signed(v, d = 2) {
  const s = num(v);
  if (s == null) return "—";
  return `${s > 0 ? "+" : s < 0 ? "-" : "±"}${comma(Math.abs(s), d)}`;
}

const me = (snap) => snap?.vehicles?.find((v) => v.isPlayer) ?? null;
const isRace = (snap) => snap?.session?.kind === "race";

/** Laps a "for the whole race" count has to cover. */
function raceLapsLeft(snap) {
  const st = snap?.strategy;
  return isRace(snap) ? num(st?.lapsRemaining) : null;
}

/** Colour of laps-of-fuel/energy against what the race still needs. */
function lapsColor(laps, need) {
  if (laps == null) return COLORS.text;
  if (need == null || need <= 0) return COLORS.text;
  if (laps + 0.05 < need) return laps < need - 1 ? COLORS.red : COLORS.orange;
  return laps < need + 1 ? COLORS.yellow : COLORS.green;
}

/**
 * Time to stop (lib/boxes.mjs pitDue): the key blinks, red this lap, orange the next ones, and
 * says so under the value.
 */
function withDue(snap, face) {
  const due = pitDue(snap);
  if (!due) return face;
  return { ...face, sub: due === "now" ? "¡BOX YA!" : "box pronto", alert: due === "now" ? COLORS.red : COLORS.orange };
}

/** Brake temperature range by class, as in src/lib/setupAdvisor.ts (BRAKE_TEMPS). */
function brakeRange(snap) {
  const c = String(snap?.player?.vehicleClass ?? "").toLowerCase();
  if (/hyper|lmh|lmdh|lmp1/.test(c)) return [350, 950];
  if (/gt3|gte|lmgt/.test(c)) return [250, 750];
  return [300, 850];
}

function tempCell(t, lo, hi) {
  if (t == null || t <= 0) return { text: "—", color: COLORS.panel, ink: COLORS.dim };
  const color = t < lo ? COLORS.blue : t > hi ? COLORS.red : t > hi - (hi - lo) * 0.15 ? COLORS.yellow : COLORS.green;
  return { text: String(Math.round(t)), color };
}

const avg = (a) => (Array.isArray(a) && a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

/** The metrics a «Dato en vivo» key can show: id → [name in the list, face(snap)]. */
export const METRICS = {
  position: [
    "Posición",
    (snap) => {
      const v = me(snap);
      if (!v) return { label: "POSICIÓN", value: "—" };
      const cls = v.classPlace > 0 && v.classPlace !== v.place;
      return { label: "POSICIÓN", value: `P${cls ? v.classPlace : v.place}`, sub: cls ? `P${v.place} general` : v.class || "" };
    },
  ],
  gap_ahead: [
    "Distancia al de delante",
    (snap) => {
      const g = num(snap?.player?.gapAhead);
      if (g == null || g <= 0) return { label: "DELANTE", value: "—" };
      return { label: "DELANTE", value: comma(g, 1), sub: "segundos", color: g < 1 ? COLORS.green : COLORS.text };
    },
  ],
  gap_behind: [
    "Distancia al de detrás",
    (snap) => {
      const g = num(snap?.player?.gapBehind);
      if (g == null || g <= 0) return { label: "DETRÁS", value: "—" };
      return { label: "DETRÁS", value: comma(g, 1), sub: "segundos", color: g < 1 ? COLORS.red : COLORS.text };
    },
  ],
  fuel_laps: [
    "Combustible (vueltas)",
    (snap) => {
      const st = snap?.strategy;
      const laps = num(st?.lapsOfFuel);
      const p = snap?.player;
      if (!p || !(p.fuel > 0)) return { label: "COMBUST.", value: "—" };
      if (laps == null || !(st.fuelPerLap > 0)) return { label: "COMBUST.", value: `${Math.round(p.fuel)} L`, sub: "sin consumo aún" };
      const color = lapsColor(laps, raceLapsLeft(snap));
      return withDue(snap, { label: `COMBUST. ${Math.round(p.fuel)} L`, value: comma(laps, 1), sub: "vueltas", color, bar: color });
    },
  ],
  energy_laps: [
    "Energía virtual (vueltas)",
    (snap) => {
      const st = snap?.strategy;
      const p = snap?.player;
      if (!p || !(p.virtualEnergy > 0)) return { label: "ENERGÍA", value: "—" };
      const laps = num(st?.lapsOfVe);
      const pct = `${Math.round(p.virtualEnergy * 100)}%`;
      if (laps == null || !(st.vePerLap > 0)) return { label: "ENERGÍA", value: pct, sub: "sin consumo aún" };
      const color = lapsColor(laps, raceLapsLeft(snap));
      return withDue(snap, { label: `ENERGÍA ${pct}`, value: comma(laps, 1), sub: "vueltas", color, bar: color });
    },
  ],
  fuel_to_add: [
    "Combustible para acabar",
    (snap) => {
      const st = snap?.strategy;
      const p = snap?.player;
      if (!isRace(snap) || !p || !(st?.fuelPerLap > 0)) return { label: "PARA ACABAR", value: "—" };
      if (p.virtualEnergy > 0 && st.vePerLap > 0) {
        const add = Math.max(0, st.veToFinish - p.virtualEnergy) * 100;
        return add < 0.5
          ? { label: "PARA ACABAR", value: "LLEGAS", sub: "energía", color: COLORS.green }
          : { label: "PARA ACABAR", value: `+${Math.ceil(add)}%`, sub: "energía", color: COLORS.yellow };
      }
      const add = Math.max(0, st.fuelToFinish - p.fuel);
      return add < 0.5
        ? { label: "PARA ACABAR", value: "LLEGAS", sub: "combustible", color: COLORS.green }
        : { label: "PARA ACABAR", value: `+${Math.ceil(add)} L`, sub: "combustible", color: COLORS.yellow };
    },
  ],
  delta: [
    "Delta con tu mejor vuelta",
    (snap) => {
      const d = num(snap?.timing?.deltaPb) ?? num(snap?.player?.deltaBest);
      if (d == null || !(snap?.timing?.personalBest > 0)) return { label: "DELTA", value: "—" };
      const color = d < -0.05 ? COLORS.green : d > 0.05 ? COLORS.red : COLORS.text;
      return { label: "DELTA", value: signed(d, 2), color, bar: color };
    },
  ],
  last_lap: [
    "Última vuelta",
    (snap) => {
      const t = snap?.timing;
      if (!(t?.lastLapTime > 0)) return { label: "ÚLTIMA", value: "—" };
      const best = t.personalBest > 0 && Math.abs(t.lastLapTime - t.personalBest) < 0.0005;
      const color = !t.lastLapValid ? COLORS.red : best ? COLORS.purple : COLORS.text;
      return { label: "ÚLTIMA", value: lapText(t.lastLapTime), sub: !t.lastLapValid ? "no válida" : best ? "tu mejor" : "", color };
    },
  ],
  best_lap: [
    "Mejor vuelta",
    (snap) => {
      const t = snap?.timing;
      return { label: "MEJOR", value: lapText(t?.personalBest), color: COLORS.purple };
    },
  ],
  predicted: [
    "Vuelta prevista",
    (snap) => {
      const t = snap?.timing;
      const p = num(t?.predictedLap);
      if (p == null || p <= 0) return { label: "PREVISTA", value: "—" };
      const color = t.personalBest > 0 && p < t.personalBest ? COLORS.green : COLORS.text;
      return { label: "PREVISTA", value: lapText(p), color };
    },
  ],
  session_left: [
    "Lo que queda de sesión",
    (snap) => {
      const s = snap?.session;
      if (!s) return { label: "QUEDA", value: "—" };
      const v = me(snap);
      if (s.maxLaps > 0 && s.maxLaps < 10000 && v) {
        const left = Math.max(0, s.maxLaps - v.totalLaps);
        return { label: "QUEDAN", value: String(left), sub: left === 1 ? "vuelta" : "vueltas" };
      }
      const left = num(s.timeRemaining);
      if (left == null || left <= 0) return { label: "QUEDA", value: "—" };
      const laps = isRace(snap) ? num(snap.strategy?.lapsRemaining) : null;
      return { label: "QUEDA", value: clockText(left), sub: laps != null && laps > 0 ? `~${Math.ceil(laps)} vueltas` : "", color: left < 300 ? COLORS.yellow : COLORS.text };
    },
  ],
  stint: [
    "Vueltas del stint",
    (snap) => {
      const t = snap?.timing;
      if (!t) return { label: "STINT", value: "—" };
      return { label: "STINT", value: String(t.stintLaps ?? 0), sub: t.stintTime > 0 ? clockText(t.stintTime) : "vueltas" };
    },
  ],
  tyre_temps: [
    "Temperatura de neumáticos",
    (snap) => {
      const w = snap?.player?.wheels;
      if (!w) return { label: "NEUMÁTICOS °C", value: "—" };
      const cells = w.map((x) => {
        const t = avg(x.surfaceTemp);
        const opt = x.optimalTemp > 0 ? x.optimalTemp : 85;
        return tempCell(t, opt - 12, opt + 15);
      });
      return { label: "NEUMÁTICOS °C", cells };
    },
  ],
  brake_temps: [
    "Temperatura de frenos",
    (snap) => {
      const w = snap?.player?.wheels;
      if (!w) return { label: "FRENOS °C", value: "—" };
      const [lo, hi] = brakeRange(snap);
      return { label: "FRENOS °C", cells: w.map((x) => tempCell(x.brakeTemp, lo, hi)) };
    },
  ],
  pressures: [
    "Presiones (kPa)",
    (snap) => {
      const w = snap?.player?.wheels;
      if (!w) return { label: "PRESIONES", value: "—" };
      return { label: "PRESIONES kPa", cells: w.map((x) => ({ text: x.pressure > 0 ? String(Math.round(x.pressure)) : "—", color: COLORS.panel, ink: COLORS.text })) };
    },
  ],
  tyre_wear: [
    "Desgaste de neumáticos",
    (snap) => {
      const w = snap?.player?.wheels;
      if (!w) return { label: "GOMA %", value: "—" };
      const cells = w.map((x) => {
        const pct = Math.round((x.wear ?? 0) * 100);
        const color = pct < 30 ? COLORS.red : pct < 50 ? COLORS.yellow : COLORS.green;
        return { text: `${pct}`, color };
      });
      return { label: "GOMA QUEDA %", cells };
    },
  ],
  engine: [
    "Agua y aceite",
    (snap) => {
      const p = snap?.player;
      if (!p) return { label: "MOTOR", value: "—" };
      const water = Math.round(p.waterTemp ?? 0);
      const oil = Math.round(p.oilTemp ?? 0);
      return {
        label: "MOTOR °C",
        lines: [
          { text: `Agua ${water}`, color: water > 108 ? COLORS.red : water > 100 ? COLORS.yellow : COLORS.text },
          { text: `Aceite ${oil}`, color: oil > 125 ? COLORS.red : oil > 115 ? COLORS.yellow : COLORS.text },
        ],
      };
    },
  ],
  electronics: [
    "TC, ABS y mapa",
    (snap) => {
      const p = snap?.player;
      if (!p) return { label: "ELECTRÓNICA", value: "—" };
      const lines = [];
      if (p.tcMax > 0) lines.push({ text: `TC ${p.tc}` });
      if (p.absMax > 0) lines.push({ text: `ABS ${p.abs}` });
      if (p.motorMapMax > 0) lines.push({ text: `MAPA ${p.motorMap}` });
      return lines.length ? { label: "ELECTRÓNICA", lines } : { label: "ELECTRÓNICA", value: "—" };
    },
  ],
  speed: [
    "Velocidad y marcha",
    (snap) => {
      const p = snap?.player;
      if (!p) return { label: "VELOCIDAD", value: "—" };
      const gear = p.gear < 0 ? "R" : p.gear === 0 ? "N" : String(p.gear);
      return { label: `MARCHA ${gear}`, value: String(Math.round((p.speed ?? 0) * 3.6)), sub: "km/h" };
    },
  ],
};

// The «Bandera» key: the plugin draws it from lib/flags.mjs (it needs what happened before).
METRICS.flag = ["Bandera actual", () => ({ label: "BANDERA", icon: "flag", lines: [{ text: "SIN BANDERA" }] })];

// ── Rivals of the player's class (the app sends the cars one class place ahead and behind) ──

/** Race time from the leader, as src/lib/intentAnswers.ts raceTime. */
const raceTime = (v, lap) => (num(v.lapsBehindLeader) ?? 0) * lap + (num(v.timeBehindLeader) ?? 0);

/** "Lucas García" → "GARCÍA", at most 10 letters. */
export function shortName(driver) {
  const words = String(driver ?? "").trim().split(/\s+/).filter(Boolean);
  const last = words.length ? words[words.length - 1] : "";
  return last.toUpperCase().slice(0, 10);
}

/**
 * The class rival one place ahead or behind: { v, gap (s, always ≥ 0), laps (whole laps between),
 * pace (s per lap the player gains on the rival, from the last laps; null if unknown), race }.
 */
export function classRival(snap, ahead) {
  const me = snap?.vehicles?.find((v) => v.isPlayer);
  if (!me || !(me.classPlace > 0)) return null;
  const want = me.classPlace + (ahead ? -1 : 1);
  const v = snap.vehicles.find((x) => !x.isPlayer && x.class === me.class && x.classPlace === want);
  if (!v) return null;
  const race = snap.session?.kind === "race";
  const lap = num(snap.strategy?.avgLapTime) > 0 ? snap.strategy.avgLapTime : me.bestLap > 0 ? me.bestLap : 100;
  let gap;
  let laps = 0;
  if (race) {
    gap = Math.abs(raceTime(me, lap) - raceTime(v, lap));
    laps = Math.abs((v.lapsBehindLeader ?? 0) - (me.lapsBehindLeader ?? 0));
    if (laps > 0 && gap < lap) laps = 0;
  } else {
    if (!(me.bestLap > 0) || !(v.bestLap > 0)) return { v, gap: null, laps: 0, pace: null, race };
    gap = Math.abs(v.bestLap - me.bestLap);
  }
  // Last-lap pace: a pit lap or an out lap (5 s or more apart) says nothing.
  let pace = null;
  if (race && me.lastLap > 0 && v.lastLap > 0 && Math.abs(v.lastLap - me.lastLap) < 5) pace = v.lastLap - me.lastLap;
  return { v, gap, laps, pace, race };
}

function rivalFace(snap, ahead) {
  const title = ahead ? "DELANTE" : "DETRÁS";
  const r = classRival(snap, ahead);
  if (!r) {
    const me = snap?.vehicles?.find((v) => v.isPlayer);
    const none = ahead && me?.classPlace === 1 ? "LÍDER" : "—";
    return { label: title, value: none, sub: ahead ? "nadie delante" : "nadie detrás", color: none === "LÍDER" ? COLORS.green : COLORS.text };
  }
  const label = `P${r.v.classPlace} ${shortName(r.v.driver)}`;
  if (r.gap == null) return { label, value: "—", sub: "sin vuelta aún" };
  const value = r.laps > 0 ? `${r.laps} V` : r.gap >= 60 ? lapText(r.gap, true) : comma(r.gap, 1);
  if (!r.race) return { label, value, sub: ahead ? "más rápido" : "más lento" };
  // Good news green, bad news red: catching the car ahead / pulling away from the one behind.
  // Second line, short and large: ▲ you gain that much a lap (green), ▼ you lose it (red).
  let color = COLORS.text;
  let sub = "= RITMO";
  let subColor = COLORS.text;
  if (r.pace != null && Math.abs(r.pace) >= 0.1) {
    const good = r.pace > 0;
    color = subColor = good ? COLORS.green : COLORS.red;
    sub = `${good ? "▲" : "▼"} ${comma(Math.abs(r.pace), 1)}`;
  } else if (r.pace == null) {
    sub = "—";
    subColor = COLORS.dim;
  }
  if (r.laps === 0 && r.gap < 1) color = ahead ? COLORS.green : COLORS.red;
  // The car behind within a second: the key blinks red.
  const alert = !ahead && r.laps === 0 && r.gap < 1 ? COLORS.red : null;
  return { label, value, sub, subColor, bigSub: true, color, alert };
}

METRICS.rival_ahead = ["Rival de delante (tu clase)", (snap) => rivalFace(snap, true)];
METRICS.rival_behind = ["Rival de detrás (tu clase)", (snap) => rivalFace(snap, false)];

// ── Fuel or energy to the end, ready to load with one press ──

/** Laps after a stop at the end of this lap (src/lib/pitAdvisor.ts lapsAfterStop). */
function lapsAfterStop(snap) {
  const len = snap.session?.trackLength;
  const frac = len > 0 ? Math.min(1, Math.max(0, (snap.player?.lapDist ?? 0) / len)) : 0;
  return Math.max(0, snap.strategy.lapsRemaining - (1 - frac));
}

/**
 * What «Repostaje calculado» would set: the same sum as src/lib/pitAdvisor.ts energyToFinish (the
 * app does the real change), with the margin in laps from Ajustes. null without consumption data.
 */
export function refuelNeed(snap) {
  const p = snap?.player;
  const st = snap?.strategy;
  if (!p || !st || !(st.lapsRemaining > 0)) return null;
  const margin = num(snap.deckFuelMargin) ?? 0.5;
  const after = lapsAfterStop(snap);
  if (p.virtualEnergy > 0 && st.vePerLap > 0) {
    const pct = Math.ceil((after + margin) * st.vePerLap * 100);
    return { value: Math.min(100, Math.max(1, pct)), unit: "%", after, margin, enough: st.lapsOfVe >= after + 1 + margin };
  }
  if (st.fuelPerLap > 0) {
    const litres = Math.ceil((after + margin) * st.fuelPerLap);
    const cap = p.fuelCapacity > 0 ? p.fuelCapacity : litres;
    return { value: Math.min(cap, Math.max(1, litres)), unit: "L", after, margin, enough: st.lapsOfFuel >= after + 1 + margin };
  }
  return null;
}

METRICS.refuel = [
  "Repostaje calculado (pulsa para cargarlo)",
  (snap) => {
    const n = refuelNeed(snap);
    if (!n) return { label: "REPOSTAJE", value: "—", sub: "sin consumo aún" };
    const value = n.unit === "%" ? `${n.value}%` : `${n.value} L`;
    const due = pitDue(snap);
    const m = comma(n.margin, 1).replace(",0", "");
    return {
      label: "CARGAR",
      value,
      // Laps it covers + margin, short and large.
      sub: `${Math.round(n.after)}V +${m}`,
      subColor: COLORS.text,
      bigSub: true,
      color: n.enough ? COLORS.green : COLORS.yellow,
      alert: due ? (due === "now" ? COLORS.red : COLORS.orange) : null,
    };
  },
];

// ── Rain: how wet the track is, where it is going, and when to change tyres ──

/**
 * Track wetness and rain over the last minutes, to say whether the track gets wetter or dries.
 * The plugin feeds it every poll (`add`); one sample every `everyMs`, kept for `windowMs`.
 */
export class RainTrend {
  constructor(windowMs = 180000, everyMs = 5000) {
    this.windowMs = windowMs;
    this.everyMs = everyMs;
    this.samples = [];
  }

  add(snap, now = Date.now()) {
    const w = snap?.session?.weather;
    if (!w) return;
    const last = this.samples.at(-1);
    // A gap (MDT or the game was off): the old samples say nothing about now.
    if (last && now - last.t > 60000) this.samples = [];
    else if (last && now - last.t < this.everyMs) return;
    this.samples.push({ t: now, wet: num(w.avgWetness) ?? 0, rain: num(w.raining) ?? 0 });
    while (this.samples.length && now - this.samples[0].t > this.windowMs) this.samples.shift();
  }

  /** Change per minute { wet, rain } over at least one minute of samples; null before that. */
  trend() {
    const a = this.samples[0];
    const b = this.samples.at(-1);
    if (!a || !b || b.t - a.t < 60000) return null;
    const min = (b.t - a.t) / 60000;
    return { wet: (b.wet - a.wet) / min, rain: (b.rain - a.rain) / min };
  }
}

/** Wetness change per minute that counts as getting wetter or drying (1 point a minute). */
const RAIN_STEP = 0.01;

METRICS.rain = [
  "Lluvia y pista mojada (pulsa: pregunta al ingeniero)",
  (snap, ctx = {}) => {
    const w = snap?.session?.weather;
    if (!w) return { label: "LLUVIA", value: "—" };
    const wet = num(w.avgWetness) ?? 0;
    const rain = num(w.raining) ?? 0;
    const label = rain >= 0.05 ? `LLUEVE ${Math.round(rain * 100)}%` : "NO LLUEVE";
    const value = wet < 0.02 ? "SECA" : `${Math.round(wet * 100)}%`;
    const color = wet < 0.02 ? COLORS.text : COLORS.blue;
    // Tyres that no longer fit the track: big, and the key blinks.
    const change = tyreSwitch(snap);
    if (change === "wet") return { label, value, color, sub: "A MOJADO", subColor: COLORS.blue, bigSub: true, alert: COLORS.blue };
    if (change === "dry") return { label, value, color, sub: "A SECO", subColor: COLORS.orange, bigSub: true, alert: COLORS.orange };
    const t = ctx.rain?.trend?.() ?? null;
    let sub = "—";
    let subColor = COLORS.dim;
    if (t) {
      const wetter = t.wet > RAIN_STEP || (wet < 0.02 && t.rain > 2 * RAIN_STEP);
      const drier = t.wet < -RAIN_STEP;
      sub = wetter ? "▲ MOJA" : drier ? "▼ SECA" : "= IGUAL";
      subColor = wetter ? COLORS.blue : drier ? COLORS.orange : COLORS.text;
    }
    return { label, value, color, sub, subColor, bigSub: true };
  },
];

// ── «Parada lista»: what the stop has loaded against what it needs ──

/**
 * The stop as set in LMU's pit menu against the advice: fuel or energy to the end (refuelNeed),
 * the tyres (adviseTyres) and the repair when the car is damaged. Each check is
 * { id, ok, text } (null when there is nothing to check), plus what would load what is missing:
 * `changes` ([pmc, option] pairs for the menu) and `fuel` (load the fuel to the end).
 * null without the pit menu.
 */
export function stopCheck(snap, menu) {
  if (!Array.isArray(menu) || !snap?.player) return null;
  const changes = [];
  let fuel = false;

  // Fuel or energy: what the menu fills to, against the sum of the «Repostaje» key.
  let fuelItem = null;
  const need = refuelNeed(snap);
  const pmc = fuelPmc(menu);
  const e = entryOf(menu, pmc);
  if (need && e && (need.unit === "%") === (pmc === PMC.ve)) {
    const loaded = Number(String(fuelOption(optText(e, e.currentSetting)).value).replace(",", ".").replace(/[^\d.]/g, ""));
    if (Number.isFinite(loaded)) {
      const name = pmc === PMC.ve ? "ENERGÍA" : "GAS";
      const short = Math.ceil(need.value - loaded);
      const ok = short <= 0;
      if (!ok) fuel = true;
      fuelItem = { id: "fuel", ok, text: ok ? `${name} ✓` : `${name} −${short}${need.unit === "%" ? "%" : " L"}` };
    }
  }

  // Tyres: the advice already in the menu.
  let tyreItem = null;
  const advice = adviseTyres(snap, menu);
  const fit = adviceChanges(advice, menu);
  if (advice && fit) {
    const ok = fit.length === 0;
    if (!ok) changes.push(...fit);
    tyreItem = { id: "tyres", ok, text: ok ? "RUEDAS ✓" : `RUEDAS ${advice.value}` };
  }

  // Repair: only when the car is damaged.
  let repairItem = null;
  if (damageOf(snap).level >= DAMAGE_MIN) {
    const ok = repairSet(menu) === true;
    const target = ok ? null : repairTarget(menu);
    if (target != null) changes.push([PMC.damage, target]);
    repairItem = { id: "repair", ok, text: ok ? "REPARA ✓" : "SIN REPARAR" };
  }

  const items = [fuelItem, tyreItem, repairItem];
  const checked = items.filter(Boolean);
  return { items, ready: checked.length > 0 && checked.every((i) => i.ok), changes, fuel };
}

METRICS.pit_ready = [
  "Parada lista (pulsa: carga lo que falta)",
  (snap, ctx = {}) => {
    const c = stopCheck(snap, ctx.menu);
    if (!c) return { label: "PARADA", value: "—", sub: "sin menú de boxes" };
    const [fuelItem, tyreItem, repairItem] = c.items;
    const line = (item, none) => (item ? { text: item.text, color: item.ok ? COLORS.green : COLORS.yellow } : { text: none, color: COLORS.dim });
    return {
      label: c.ready ? "PARADA LISTA" : "PARADA",
      lines: [line(fuelItem, "GAS —"), line(tyreItem, "RUEDAS —"), line(repairItem, "SIN DAÑOS")],
      border: c.ready ? COLORS.green : null,
    };
  },
];

/** Data keys that do something when pressed: id → the action sent to MDT («local»: the plugin does it). */
export const METRIC_PRESS = {
  rival_ahead: { action: "ask", text: "a cuánto tengo al de delante" },
  rival_behind: { action: "ask", text: "a cuánto tengo al de detrás" },
  refuel: { action: "energy_finish" },
  fuel_to_add: { action: "energy_finish" },
  rain: { action: "ask", text: "conviene poner lluvia" },
  pit_ready: { local: "load_stop" },
};

/** Data keys that need LMU's pit menu. */
export const METRIC_NEEDS_PIT = new Set(["pit_ready"]);

export const DEFAULT_METRIC = "fuel_laps";

/**
 * Face of a «Dato en vivo» key; `null` snap → no game data (MDT open, LMU not on track).
 * `ctx`: what some keys need besides the snapshot ({ menu: LMU's pit menu, rain: RainTrend }).
 */
export function metricFace(id, snap, ctx = {}) {
  const m = METRICS[id] ?? METRICS[DEFAULT_METRIC];
  const badge = BADGES[id] ?? null;
  if (!snap) {
    const label = m[1](null, {}).label;
    return { badge, label, value: "—", sub: "sin datos", color: COLORS.dim };
  }
  return { badge, ...m[1](snap, ctx) };
}

/** Electronics a key can change, with the value LMU reports now. */
export const ELEC = {
  tc: ["TC", "TC", "tc", (p) => (p.tcMax > 0 ? String(p.tc) : null)],
  tcCut: ["TC corte", "TC CORTE", "tc", (p) => (p.tcMax > 0 ? String(p.tcCut) : null)],
  tcSlip: ["TC deslizamiento", "TC SLIP", "tc", (p) => (p.tcMax > 0 ? String(p.tcSlip) : null)],
  abs: ["ABS", "ABS", "abs", (p) => (p.absMax > 0 ? String(p.abs) : null)],
  motorMap: ["Mapa motor", "MAPA", "engine", (p) => (p.motorMapMax > 0 ? String(p.motorMap) : null)],
  bias: ["Reparto de frenada", "REPARTO", "balance", (p) => (p.brakeBiasFront > 0 ? comma(p.brakeBiasFront > 1 ? p.brakeBiasFront : p.brakeBiasFront * 100, 1) : null)],
  migration: ["Migración", "MIGRACIÓN", "balance", (p) => String(p.migration)],
  arbF: ["Barra delantera", "BARRA DEL.", "bar", (p) => String(p.frontArb)],
  arbR: ["Barra trasera", "BARRA TRAS.", "bar", (p) => String(p.rearArb)],
};

/**
 * An electronics key. `view`: "big" the step as a large arrow (the electronics page), "menu" the
 * value with a mark that it opens its page (COCHE), "value" the value alone, large; else the value
 * with the setting and the arrow under it (a key set up by hand).
 */
export function elecFace(id, delta, snap, view = "") {
  const [, short, icon, read] = ELEC[id] ?? ELEC.tc;
  const p = snap?.player;
  const now = p ? read(p) : null;
  const up = delta > 0;
  const arrow = up ? "▲" : "▼";
  if (view === "big") return { value: arrow, sub: `${up ? "subir" : "bajar"} ${short}`, color: now == null ? COLORS.dim : up ? COLORS.green : COLORS.orange };
  if (view === "menu") return { icon, value: now ?? "—", color: now == null ? COLORS.dim : COLORS.text, sub: now == null ? "no tiene" : short, more: now != null };
  if (view === "value") return { label: short, badge: icon, value: now ?? "—", color: now == null ? COLORS.dim : COLORS.text, sub: now == null ? "este coche no lo tiene" : "ahora" };
  return { icon, value: now ?? "—", color: now == null ? COLORS.dim : COLORS.text, sub: `${short} ${arrow}` };
}

// ---- Rows of keys: delta bar and shift lights (each key is one piece, by its column) ------------

METRICS.delta_bar = ["Barra de delta (pon 5 en una fila)", () => ({ label: "DELTA", value: "—" })];
METRICS.shift_lights = ["Luces de cambio (pon 5 en una fila)", () => ({ label: "MARCHA", value: "—" })];

/** Seconds each segment of the delta bar stands for. */
export const DELTA_STEP = 0.25;

/**
 * Piece `col` of a delta bar `cols` keys wide. The middle key shows the number; the segments
 * to its left fill in green when faster than the best lap, those to its right in red when slower.
 * Returns { kind: "face", face } or { kind: "segment", fraction, color, from }.
 */
export function deltaBarPiece(col, cols, snap) {
  const mid = Math.floor(cols / 2);
  const d = num(snap?.timing?.deltaPb) ?? num(snap?.player?.deltaBest);
  const valid = d != null && snap?.timing?.personalBest > 0;
  if (col === mid) {
    if (!valid) return { kind: "face", face: { label: "DELTA", value: "—", color: COLORS.dim } };
    const color = d < -0.05 ? COLORS.green : d > 0.05 ? COLORS.red : COLORS.text;
    return { kind: "face", face: { label: "DELTA", value: signed(d, 2), color } };
  }
  const k = Math.abs(col - mid);
  const faster = col < mid;
  if (!valid || (faster ? d >= 0 : d <= 0)) return { kind: "segment", fraction: 0, color: COLORS.dim, from: faster ? "right" : "left" };
  const fraction = Math.max(0, Math.min(1, (Math.abs(d) - (k - 1) * DELTA_STEP) / DELTA_STEP));
  return { kind: "segment", fraction, color: faster ? COLORS.green : COLORS.red, from: faster ? "right" : "left" };
}

/** RPM share (of the limiter) that lights each shift light, first to last. */
export const SHIFT_FROM = 0.8;
export const SHIFT_TO = 0.97;
export const SHIFT_NOW = 0.985;

/**
 * Light `col` of a row of `cols` shift lights: green, yellow, then red as the revs rise, all
 * flashing MDT blue at the shift point. The middle light carries the gear.
 * Returns { color (null = off), gear }.
 */
export function shiftPiece(col, cols, snap, now = Date.now()) {
  const p = snap?.player;
  const mid = Math.floor(cols / 2);
  const gear = p ? (p.gear < 0 ? "R" : p.gear === 0 ? "N" : String(p.gear)) : null;
  const out = { color: null, gear: col === mid ? gear : null };
  if (!p || !(p.maxRpm > 0)) return out;
  const r = p.rpm / p.maxRpm;
  if (r >= SHIFT_NOW) {
    out.color = Math.floor(now / 90) % 2 === 0 ? "#2287ec" : null;
    return out;
  }
  const at = SHIFT_FROM + ((SHIFT_TO - SHIFT_FROM) * col) / Math.max(1, cols - 1);
  if (r >= at) {
    const share = col / Math.max(1, cols - 1);
    out.color = share < 0.4 ? COLORS.green : share < 0.8 ? COLORS.yellow : COLORS.red;
  }
  return out;
}

// ---- One key per wheel and per brake (GOMAS page) -----------------------------------------------

const WHEELS = [
  ["fl", 0, "DEL. IZQ."],
  ["fr", 1, "DEL. DER."],
  ["rl", 2, "TRAS. IZQ."],
  ["rr", 3, "TRAS. DER."],
];
for (const [id, i, name] of WHEELS) {
  METRICS[`wheel_${id}`] = [
    `Neumático ${name.toLowerCase()} (temperatura, presión, desgaste)`,
    (snap) => {
      const w = snap?.player?.wheels?.[i];
      const t = w ? avg(w.surfaceTemp) : null;
      if (!w || t == null || t <= 0) return { label: name, value: "—" };
      const opt = w.optimalTemp > 0 ? w.optimalTemp : 85;
      const color = t < opt - 12 ? COLORS.blue : t > opt + 15 ? COLORS.red : t > opt + 8 ? COLORS.yellow : COLORS.green;
      const wear = Math.round((w.wear ?? 0) * 100);
      return { label: name, value: `${Math.round(t)}°`, color, sub: `${w.pressure > 0 ? Math.round(w.pressure) : "—"} kPa · ${wear}%` };
    },
  ];
  METRICS[`brake_${id}`] = [
    `Freno ${name.toLowerCase()}`,
    (snap) => {
      const w = snap?.player?.wheels?.[i];
      if (!w || !(w.brakeTemp > 0)) return { label: `FRENO ${name}`, value: "—" };
      const [lo, hi] = brakeRange(snap);
      const t = w.brakeTemp;
      const color = t < lo ? COLORS.blue : t > hi ? COLORS.red : t > hi - (hi - lo) * 0.15 ? COLORS.yellow : COLORS.green;
      return { label: `FRENO ${name}`, value: `${Math.round(t)}°`, color, sub: t < lo ? "fríos" : t > hi ? "muy calientes" : "en rango" };
    },
  ];
}

/** Small icon next to each data key's label. */
export const BADGES = {
  position: "flag",
  gap_ahead: "updown",
  gap_behind: "updown",
  rival_ahead: "driver",
  rival_behind: "driver",
  refuel: "pump",
  fuel_laps: "pump",
  energy_laps: "battery",
  fuel_to_add: "pump",
  delta: "stopwatch",
  last_lap: "stopwatch",
  best_lap: "stopwatch",
  predicted: "stopwatch",
  session_left: "clock",
  stint: "clock",
  tyre_temps: "tyre",
  brake_temps: "brake",
  pressures: "tyre",
  tyre_wear: "tyre",
  engine: "thermo",
  electronics: "sliders",
  speed: "gauge",
  flag: "flag",
  rain: "rain",
  pit_ready: "wrench",
};
for (const [id] of WHEELS) {
  BADGES[`wheel_${id}`] = "tyre";
  BADGES[`brake_${id}`] = "brake";
}

/** The race page's top row: the delta bar, with the RPM lights in the background of its keys. */
export function raceBarPiece(col, cols, snap, now = Date.now()) {
  const led = shiftPiece(col, cols, snap, now).color;
  const piece = deltaBarPiece(col, cols, snap);
  const p = snap?.player;
  if (piece.kind === "face" && p) piece.face.sub = p.gear < 0 ? "marcha R" : p.gear === 0 ? "punto muerto" : `marcha ${p.gear}`;
  return { ...piece, led };
}
