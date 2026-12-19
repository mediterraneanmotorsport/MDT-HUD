// Setup advice from what the telemetry measures (no guessing): where the car touches the ground,
// how the tyres heat across the tread (camber, pressure), brake and water temperatures, lock-ups
// and wheelspin. Each advice names the change and the value the driver has now (read from LMU's
// .svm setup file), in physical terms: the file says which click it is, not which way a click goes.
// Kept free of Svelte and the DOM so it can be tested on its own (tests/setupAdvisor.test.mjs).

export type SetupClass = "hypercar" | "gt3" | "other";

export function setupClassOf(vehicleClass: string | null | undefined): SetupClass {
  const c = (vehicleClass ?? "").toLowerCase();
  if (/hyper|lmh|lmdh|gtp/.test(c)) return "hypercar";
  if (/gt3|gte|lmgt/.test(c)) return "gt3";
  return "other";
}

// ---------------------------------------------------------------------------------------------
// The setup file: "CamberSetting=28//-1.2 deg" = click 28, shown as "-1.2 deg". The text after //
// is in the game's language when it was saved ("-3.0 Grad", "Abmontiert"): only its number is used.

export interface SvmValue {
  click: number;
  shown: string;
  num: number | null;
}
export type SvmSetup = Record<string, SvmValue>;

const NOT_ADJUSTABLE = /n\/a|non-adjustable|nicht einstellbar|no ajustable|non regolabile|non réglable/i;

/** Values by "SECTION.Key" ("FRONTLEFT.CamberSetting"), only the adjustable ones. */
export function parseSvm(text: string): SvmSetup {
  const out: SvmSetup = {};
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const sec = line.match(/^\[([A-Z0-9_]+)\]$/i);
    if (sec) {
      section = sec[1].toUpperCase();
      continue;
    }
    const m = line.match(/^([A-Za-z0-9_]+Setting)=(-?\d+)\s*\/\/\s*(.*)$/);
    if (!m || !section) continue;
    const shown = m[3].trim();
    if (NOT_ADJUSTABLE.test(shown)) continue;
    const n = shown.match(/-?\d+(?:[.,]\d+)?/);
    out[`${section}.${m[1]}`] = { click: Number(m[2]), shown, num: n ? Number(n[0].replace(",", ".")) : null };
  }
  return out;
}

/** "-1.2 deg" → "−1,2 grados" style text for the radio: the number with a Spanish decimal comma. */
function said(v: SvmValue | undefined): string {
  if (!v) return "";
  return v.shown
    .replace(/(\d)\.(\d)/g, "$1,$2")
    .replace(/\b(deg|grad|grados?)\b/i, "grados")
    // The game's words, in whatever language it saved them.
    .replace(/\bno tape\b|\bkein(?:\s+tape|\s+klebeband)?\b/i, "sin cinta")
    .replace(/\b(open|offen|abierto)\b/i, "abiertos")
    .replace(/\b(closed|geschlossen|cerrado)\b/i, "cerrados")
    .replace(/\b(detached|abmontiert)\b/i, "quitado")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------------------------
// What is measured, tick by tick.

export interface SetupTick {
  /** ms */
  t: number;
  /** Completed laps (changes at the line). */
  lap: number;
  lapDist: number;
  speed: number;
  brake: number;
  throttle: number;
  inPits: boolean;
  waterTemp: number;
  /** The last completed lap as LMU gives it (it changes a moment after the line). */
  lastLapTime?: number;
  lastLapValid?: boolean;
  lastSectors?: [number, number, number];
  /** FL, FR, RL, RR. surfaceTemp is left / centre / right of the car, not inside / outside. */
  wheels: { surfaceTemp: [number, number, number]; brakeTemp: number; rideHeight: number; longPatchVel?: number }[];
}

type Axle = "front" | "rear";
interface Event {
  axle: Axle;
  dist: number;
  lap: number;
  t: number;
}

/** Ride height under this at speed is the floor touching the ground (m). */
export const BOTTOM_M = 0.003;

export interface SetupStats {
  laps: number;
  /** Per wheel: average inside / middle / outside surface temperature at speed. */
  tread: { inside: number; middle: number; outside: number }[];
  treadSamples: number;
  /** Per wheel, average of each lap's highest brake temperature. */
  brakePeak: number[];
  waterMax: number;
  bottoming: Event[];
  /** Lowest ride height seen at speed, front and rear (m); Infinity before any sample. */
  minRide: [number, number];
  lockups: Event[];
  spins: Event[];
  /** Where the driver starts braking on the last full lap (m from the line), in order. */
  brakePoints: number[];
  /** Clean, valid laps: time and the three sector times. */
  lapTimes: { time: number; sectors: [number, number, number] }[];
}

export class SetupSampler {
  private lap = -1;
  private lapClean = true;
  private lapSamples = 0;
  private laps = 0;
  private sum = [0, 1, 2, 3].map(() => ({ inside: 0, middle: 0, outside: 0 }));
  private n = 0;
  private lapBrakeMax = [0, 0, 0, 0];
  private brakePeaks: number[][] = [[], [], [], []];
  private waterMax = 0;
  private braking = false;
  private lapBrakePoints: number[] = [];
  private brakePoints: number[] = [];
  private bottoming: Event[] = [];
  private minRide: [number, number] = [Infinity, Infinity];
  private lockups: Event[] = [];
  private spins: Event[] = [];
  private lapTimes: SetupStats["lapTimes"] = [];
  private prevLastLap = 0;
  private finishedLapClean = false;

  reset() {
    Object.assign(this, new SetupSampler());
  }

  add(k: SetupTick) {
    if (k.lap !== this.lap) {
      this.finishedLapClean = this.lap >= 0 && this.lapClean && this.lapSamples > 50;
      if (this.lap >= 0 && this.lapClean && this.lapSamples > 50) {
        this.laps += 1;
        this.lapBrakeMax.forEach((m, i) => m > 0 && this.brakePeaks[i].push(m));
        if (this.lapBrakePoints.length) this.brakePoints = this.lapBrakePoints;
      }
      this.lap = k.lap;
      this.lapClean = !k.inPits;
      this.lapSamples = 0;
      this.lapBrakeMax = [0, 0, 0, 0];
      this.lapBrakePoints = [];
    }
    // The lap time arrives a moment after the line: kept if the lap just finished was clean.
    // The first one seen is only a reference (it may be from before we started measuring).
    if (k.lastLapTime && k.lastLapTime > 20 && Math.abs(k.lastLapTime - this.prevLastLap) > 0.001) {
      if (this.prevLastLap > 0 && this.finishedLapClean && k.lastLapValid !== false) {
        this.lapTimes.push({ time: k.lastLapTime, sectors: k.lastSectors ?? [0, 0, 0] });
      }
      this.prevLastLap = k.lastLapTime;
      this.finishedLapClean = false;
    }
    if (k.inPits) {
      this.lapClean = false;
      return;
    }
    if (k.speed < 10 || k.wheels.length < 4) return;
    this.lapSamples += 1;
    this.waterMax = Math.max(this.waterMax, k.waterTemp);
    k.wheels.forEach((w, i) => (this.lapBrakeMax[i] = Math.max(this.lapBrakeMax[i], w.brakeTemp)));

    // Tread temperatures at speed. Left wheels: the left of the tyre is its outside.
    if (k.speed > 20) {
      k.wheels.forEach((w, i) => {
        const left = i === 0 || i === 2;
        const [l, m, r] = w.surfaceTemp;
        this.sum[i].inside += left ? r : l;
        this.sum[i].middle += m;
        this.sum[i].outside += left ? l : r;
      });
      this.n += 1;
    }

    // Braking points (to name the corners as the lap coach does: "frenada 2").
    const brakingNow = k.brake > 0.3 && k.speed > 25;
    if (brakingNow && !this.braking && !this.lapBrakePoints.some((p) => Math.abs(p - k.lapDist) < 150)) {
      this.lapBrakePoints.push(k.lapDist);
    }
    this.braking = k.brake > 0.3 ? true : k.brake < 0.1 ? false : this.braking;

    const note = (list: Event[], axle: Axle, gapMs: number) => {
      const last = [...list].reverse().find((e) => e.axle === axle);
      if (!last || k.t - last.t > gapMs) list.push({ axle, dist: k.lapDist, lap: k.lap, t: k.t });
    };
    // The floor on the ground at speed.
    if (k.speed > 25) {
      const front = Math.min(k.wheels[0].rideHeight, k.wheels[1].rideHeight);
      const rear = Math.min(k.wheels[2].rideHeight, k.wheels[3].rideHeight);
      if (front > -0.05 && front < BOTTOM_M) note(this.bottoming, "front", 1500);
      if (rear > -0.05 && rear < BOTTOM_M) note(this.bottoming, "rear", 1500);
      if (front > -0.05) this.minRide[0] = Math.min(this.minRide[0], front);
      if (rear > -0.05) this.minRide[1] = Math.min(this.minRide[1], rear);
    }
    // Lock-ups: under braking the tyre slides along almost at the car's speed.
    const slide = (i: number) => Math.abs(k.wheels[i].longPatchVel ?? 0);
    if (k.brake > 0.3 && k.speed > 15) {
      if (Math.max(slide(0), slide(1)) > 0.4 * k.speed) note(this.lockups, "front", 1000);
      else if (Math.max(slide(2), slide(3)) > 0.4 * k.speed) note(this.lockups, "rear", 1000);
    }
    // Wheelspin: on power, the rear tyres slide well past the car's speed.
    if (k.throttle > 0.5 && k.brake < 0.05 && k.speed > 8 && Math.max(slide(2), slide(3)) > 0.15 * k.speed + 1) {
      note(this.spins, "rear", 1000);
    }
  }

  stats(): SetupStats {
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    return {
      laps: this.laps,
      tread: this.sum.map((s) => ({
        inside: this.n ? s.inside / this.n : 0,
        middle: this.n ? s.middle / this.n : 0,
        outside: this.n ? s.outside / this.n : 0,
      })),
      treadSamples: this.n,
      brakePeak: this.brakePeaks.map(avg),
      waterMax: this.waterMax,
      bottoming: [...this.bottoming],
      minRide: [...this.minRide] as [number, number],
      lockups: [...this.lockups],
      spins: [...this.spins],
      brakePoints: [...this.brakePoints].sort((a, b) => a - b),
      lapTimes: [...this.lapTimes],
    };
  }
}

// ---------------------------------------------------------------------------------------------
// From the measurements to advice.

export interface SetupAdvice {
  id: string;
  /** 1 = first to say. */
  priority: number;
  /** Radio length. */
  radio: string;
  /** Why, for the panel. */
  detail: string;
}

/** "frenada 2" for a place on the lap, or "a unos 1200 metros de la línea". */
export function placeName(dist: number, brakePoints: number[]): string {
  let idx = -1;
  for (let i = 0; i < brakePoints.length; i++) if (brakePoints[i] <= dist + 40) idx = i;
  if (idx >= 0 && dist - brakePoints[idx] < 400) return `la frenada ${idx + 1}`;
  return `a unos ${Math.round(dist / 100) * 100} metros de la línea`;
}

/** The place where most events happened, with how many and in how many laps. */
function mostOften(events: Event[], brakePoints: number[]) {
  const by = new Map<string, { n: number; laps: Set<number> }>();
  for (const e of events) {
    const p = placeName(e.dist, brakePoints);
    const x = by.get(p) ?? { n: 0, laps: new Set<number>() };
    x.n += 1;
    x.laps.add(e.lap);
    by.set(p, x);
  }
  return [...by.entries()].map(([place, x]) => ({ place, n: x.n, laps: x.laps.size })).sort((a, b) => b.n - a.n)[0] ?? null;
}

const BRAKE_TEMPS: Record<SetupClass, { cold: number; hot: number }> = {
  hypercar: { cold: 350, hot: 950 }, // carbon discs
  gt3: { cold: 250, hot: 750 }, // steel discs
  other: { cold: 300, hot: 850 },
};

export const MIN_LAPS = 2;

export function adviseSetup(st: SetupStats, setup: SvmSetup | null, cls: SetupClass): SetupAdvice[] {
  if (st.laps < MIN_LAPS) return [];
  const out: SetupAdvice[] = [];
  const now = (key: string) => {
    const v = said(setup?.[key]);
    return v ? ` (ahora ${v})` : "";
  };
  const word = { front: "delante", rear: "detrás" } as const;
  const adj = { front: "delantera", rear: "trasera" } as const;
  const side = { front: "FRONTLEFT", rear: "REARLEFT" } as const;

  for (const axle of ["front", "rear"] as const) {
    // 1. The floor touching the ground, in the same place on more than one lap.
    const hits = st.bottoming.filter((e) => e.axle === axle);
    const where = mostOften(hits, st.brakePoints);
    if (where && (where.laps >= 2 || where.n >= 3)) {
      const mm = where.n >= 6 ? 3 : 2;
      out.push({
        id: `bottoming-${axle}`,
        priority: 1,
        radio: `Rozas ${word[axle]} en ${where.place}: sube la altura ${adj[axle]} unos ${mm} milímetros${now(`${side[axle]}.RideHeightSetting`)}.`,
        detail:
          `El fondo toca el suelo ${word[axle]} en ${where.place} (${where.n} veces en ${where.laps} vueltas; ${hits.length} en total). ` +
          `Rozar frena el coche y lo desestabiliza. Si no quieres perder carga aerodinámica, la otra opción es un clic más de muelle ${adj[axle]}${now(`${side[axle]}.SpringSetting`)}.`,
      });
    }

    // Tread temperatures (only with enough running at speed).
    if (st.treadSamples >= 200) {
      const [a, b] = axle === "front" ? [0, 1] : [2, 3];
      const mean = (f: (t: SetupStats["tread"][number]) => number) => (f(st.tread[a]) + f(st.tread[b])) / 2;
      const inside = mean((t) => t.inside);
      const middle = mean((t) => t.middle);
      const outside = mean((t) => t.outside);
      const spread = inside - outside;
      const g = (x: number) => Math.round(Math.abs(x));
      // 2. Camber: the inside a few degrees hotter than the outside is right.
      if (spread > 12) {
        out.push({
          id: `camber-${axle}`,
          priority: 4,
          radio: `Las gomas ${word[axle]} van ${g(spread)} grados más calientes por dentro: quita algo de caída negativa ${word[axle]}${now(`${side[axle]}.CamberSetting`)}.`,
          detail: `Dentro ${Math.round(inside)}°, centro ${Math.round(middle)}°, fuera ${Math.round(outside)}°. Lo normal es que el interior vaya entre 3 y 10 grados más caliente; con tanta diferencia la goma trabaja solo por dentro y se gasta antes.`,
        });
      } else if (spread < 3) {
        out.push({
          id: `camber-${axle}`,
          priority: 4,
          radio: `Las gomas ${word[axle]} van casi igual por dentro que por fuera: pon algo más de caída negativa ${word[axle]}${now(`${side[axle]}.CamberSetting`)}.`,
          detail: `Dentro ${Math.round(inside)}°, centro ${Math.round(middle)}°, fuera ${Math.round(outside)}°. Con un poco más de caída la goma apoya mejor en curva y el interior va unos grados más caliente, que es lo buscado.`,
        });
      }
      // 3. Pressure: the middle hotter than the edges is too much pressure, colder is too little.
      const crown = middle - (inside + outside) / 2;
      if (Math.abs(crown) > 4) {
        const high = crown > 0;
        out.push({
          id: `pressure-${axle}`,
          priority: 3,
          radio: `El centro de las gomas ${word[axle]} va ${g(crown)} grados ${high ? "más caliente" : "más frío"} que los bordes: ${high ? "baja" : "sube"} unos 2 kPa la presión ${adj[axle]}${now(`${side[axle]}.PressureSetting`)}.`,
          detail: `Centro ${Math.round(middle)}°, bordes ${Math.round(inside)}° y ${Math.round(outside)}°. ${high ? "Un centro más caliente es una goma con demasiada presión: apoya menos y desliza." : "Un centro más frío es una goma con poca presión: se deforma y se calienta por los lados."}`,
        });
      }
    }

    // 4. Brakes: ducts.
    const [a, b] = axle === "front" ? [0, 1] : [2, 3];
    const peak = Math.max(st.brakePeak[a], st.brakePeak[b]);
    const range = BRAKE_TEMPS[cls];
    const duct = axle === "front" ? "BODYAERO.BrakeDuctSetting" : "BODYAERO.BrakeDuctRearSetting";
    if (peak > range.hot) {
      out.push({
        id: `brakes-${axle}`,
        priority: 2,
        radio: `Los frenos ${axle === "front" ? "delanteros" : "traseros"} llegan a ${Math.round(peak)} grados: abre los conductos ${axle === "front" ? "delanteros" : "traseros"}${now(duct)}.`,
        detail: `Pico medio por vuelta de ${Math.round(peak)}°; por encima de unos ${range.hot}° el freno pierde mordiente y se gasta más.`,
      });
    } else if (peak > 0 && peak < range.cold) {
      out.push({
        id: `brakes-${axle}`,
        priority: 5,
        radio: `Los frenos ${axle === "front" ? "delanteros" : "traseros"} no pasan de ${Math.round(peak)} grados: puedes cerrar un poco los conductos${now(duct)}.`,
        detail: `Pico medio por vuelta de ${Math.round(peak)}°; por debajo de unos ${range.cold}° el freno no muerde del todo y cerrar conductos también mejora un poco la aerodinámica.`,
      });
    }
  }

  // 5. Water temperature: radiator tape.
  if (st.waterMax > 108) {
    out.push({
      id: "water",
      priority: 2,
      radio: `El agua llega a ${Math.round(st.waterMax)} grados: quita cinta del radiador${now("BODYAERO.WaterRadiatorSetting")}.`,
      detail: `Máximo de ${Math.round(st.waterMax)}°. Con el motor tan caliente pierde potencia y puede romperse; sobre todo si vas a rodar en rebufo.`,
    });
  } else if (st.waterMax > 0 && st.waterMax < 75 && st.laps >= 3) {
    out.push({
      id: "water",
      priority: 6,
      radio: `El agua no pasa de ${Math.round(st.waterMax)} grados: puedes poner algo de cinta en el radiador${now("BODYAERO.WaterRadiatorSetting")}.`,
      detail: `Máximo de ${Math.round(st.waterMax)}°. Hay margen para tapar algo de radiador y ganar un poco de aerodinámica.`,
    });
  }

  // 6. Lock-ups: brake bias.
  for (const axle of ["front", "rear"] as const) {
    const locks = st.lockups.filter((e) => e.axle === axle);
    const laps = new Set(locks.map((e) => e.lap)).size;
    if (locks.length >= 3 && laps >= 2) {
      const where = mostOften(locks, st.brakePoints);
      out.push({
        id: `lockup-${axle}`,
        priority: 2,
        radio: `Bloqueas ${word[axle]}, sobre todo en ${where?.place ?? "las frenadas fuertes"}: lleva el reparto de frenada medio punto ${axle === "front" ? "atrás" : "adelante"}${now("CONTROLS.RearBrakeSetting")}.`,
        detail: `${locks.length} bloqueos ${word[axle]} en ${laps} vueltas. Si solo pasa en una curva, puede ser la forma de frenar ahí más que el reparto.`,
      });
    }
  }

  // 7. Wheelspin: traction control or differential.
  const spinLaps = new Set(st.spins.map((e) => e.lap)).size;
  if (st.spins.length >= 4 && spinLaps >= 2) {
    const where = mostOften(st.spins, st.brakePoints);
    const tc = now("CONTROLS.TractionControlMapSetting");
    const diff = now("DRIVELINE.DiffPowerSetting");
    out.push({
      id: "wheelspin",
      priority: 3,
      radio: `Patinas al acelerar, sobre todo tras ${where?.place ?? "las curvas lentas"}: un punto más de control de tracción${tc}.`,
      detail: `${st.spins.length} patinadas en ${spinLaps} vueltas. Otra opción es menos bloqueo de diferencial en aceleración${diff}, que deja girar más suelta la rueda interior.`,
    });
  }

  return out.sort((x, y) => x.priority - y.priority);
}

/** The radio answer to "¿qué cambiarías del setup?": the two most important things. */
export function setupReply(advice: SetupAdvice[], laps: number, haveSetup: boolean): string {
  if (laps < MIN_LAPS) return "Dame un par de vueltas limpias y te digo qué cambiaría del setup.";
  if (!advice.length) {
    return "Con lo que mido, el setup está bien: temperaturas, presiones y frenos en su sitio. Si notas algo raro, dímelo.";
  }
  const top = advice.slice(0, 2).map((a) => a.radio);
  const more = advice.length > 2 ? ` Tienes ${advice.length - 2} ${advice.length - 2 === 1 ? "cosa más" : "cosas más"} en el panel.` : "";
  const noFile = haveSetup ? "" : " No he encontrado tu archivo de setup, así que no te digo los valores actuales.";
  return `${top.join(" Y otra cosa: ")}${more}${noFile}`;
}

// ---------------------------------------------------------------------------------------------
// What the driver feels ("subviro en las lentas al salir"): the classic setup answer for it, with
// the values the car has now. One or two changes, never a list: one change at a time.

export type Symptom = "understeer" | "oversteer" | "bumps" | "braking" | "topspeed" | "bottoming";
export type Phase = "entry" | "mid" | "exit";
export type Speed = "slow" | "fast";
export interface Feeling {
  symptom: Symptom | null;
  phase: Phase | null;
  speed: Speed | null;
  /** Which end the driver means ("rebota de atrás"), when said. */
  axle?: Axle | null;
  /** "Más punta sin perder aerodinámica": not by taking wing off. */
  keepAero?: boolean;
}

function plain(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

/** The symptom, where in the corner and in which corners, from the driver's words. */
export function readFeeling(text: string): Feeling {
  const q = plain(text);
  let symptom: Symptom | null = null;
  if (/subvir\w*|no gira|no quiere girar|se va de (morro|delante|frente)|empuja de (morro|delante)|se abre|se me abre|se va recto|falta de giro|le cuesta girar/.test(q)) symptom = "understeer";
  else if (/sobrevir\w*|se va de (atras|cola|culo)|se me va (de )?atras|cole\w*|cule\w*|suelto de atras|trasera (suelta|nerviosa|viva)|me hace trompos?|se me cruza|se me gira/.test(q)) symptom = "oversteer";
  // Wheelspin is the rear letting go on power: oversteer at the exit.
  const spin = /patin\w*|no tracciona|sin traccion|falta de traccion|le cuesta traccionar/.test(q);
  if (!symptom && spin) symptom = "oversteer";
  // The floor on the ground ("roza el suelo", "toca fondo", "el coche roza", and "rosa" as speech
  // recognition writes it); "me ha rozado", "rozado con el de delante" are touches with a car.
  const ground = /\b(?:(?:roza|rosa|toca|arrastra|pega|golpea|rasca|da)\w* (?:con |en )?(?:el |la )?(?:suelo|fondo|asfalto|plano)|toca fondo|fondea\w*)\b/.test(q);
  const rubs = /\b(?:roza|rozan|rozando|rozar|rosa|rosando)\b/.test(q) && !/\brozad|\b(?:me|nos|le|te) (?:ha |han |hemos |has )?roza|\bcon (?:el|la|otro|un|una)\b|\bcoche de (?:delante|detras|atras)/.test(q);
  if (symptom !== "understeer" && (ground || rubs)) symptom = "bottoming";
  if (!symptom && /rebot\w*|salta\w*|pianos?|bach\w*|golpe\w*|duro en los/.test(q)) symptom = "bumps";
  if (!symptom && /(inestable|nervioso|se mueve|se descoloca|se cruza|bloque\w*) (en|al|con la) fren\w*|fren\w* (inestable|nervioso)|no frena/.test(q)) symptom = "braking";
  // Oversteer only over kerbs and bumps is the car jumping there: the dampers, not the balance.
  if (symptom === "oversteer" && /\b(pian\w*|piar\w*|bach\w*)/.test(q)) symptom = "bumps";
  if (!symptom && /(falta|poca|me falta) (de )?(punta|velocidad punta|velocidad en recta)|lento en (la )?recta|me pasan en (la )?recta|\b(necesito|quiero|busco|dame|ganar) (mas )?(velocidad )?punta|mas velocidad (punta|en (la )?recta)|mas punta/.test(q)) symptom = "topspeed";
  const phase: Phase | null = /\b(entrada|entrar|al meterlo|al frenar|frenando|en la frenada|tirarlo)\b/.test(q)
    ? "entry"
    : spin || /\b(salida|salir|al acelerar|acelerando|traccion|al dar gas|dar gas)\b/.test(q)
      ? "exit"
      : /\b(medio|vertice|apoyo|en la curva|a mitad|mitad de curva|paso por curva)\b/.test(q)
        ? "mid"
        : null;
  const speed: Speed | null = /\b(lentas?|horquillas?|chicanes?|curvas cerradas|baja velocidad|despacio)\b/.test(q)
    ? "slow"
    : /\b(rapidas?|alta velocidad|curvones?|curvas abiertas|deprisa)\b/.test(q)
      ? "fast"
      : null;
  const axle: Axle | null = (symptom !== "bumps" && symptom !== "bottoming") ? null : /\b(atras|detras|trasera|trasero|parte de atras|eje trasero)\b/.test(q) ? "rear" : /\b(delante|delantera|delantero|morro|eje delantero)\b/.test(q) ? "front" : null;
  const keepAero = /sin (perder|quitar|tocar) (la |el )?(aero\w*|carga|apoyo|alerones?|downforce)/.test(q);
  return { symptom, phase, speed, ...(axle ? { axle } : {}), ...(keepAero ? { keepAero } : {}) };
}

/** A change: what to touch, which way, and the value it has now (if the setup file says). */
function change(setup: SvmSetup | null, what: string, key: string | string[], then: string): string | null {
  const keys = Array.isArray(key) ? key : [key];
  const k = keys.find((x) => setup == null || setup[x] != null);
  if (setup && !k) return null; // this car cannot set it
  const v = k ? said(setup?.[k]) : "";
  // A bar already removed cannot be softened.
  if (v === "quitado" && /ablanda/i.test(what)) return null;
  return `${what}${v ? ` (ahora ${v})` : ""}${then}`;
}

export interface FeelAdvice {
  radio: string;
  detail: string;
  /** The driver has to say where: "¿al entrar, en el medio o al salir?". */
  needsPhase: boolean;
}

/**
 * The advice for what the driver feels. Classic setup rules (balance by mechanical grip in slow
 * corners, by aero in fast ones; the differential and bias at the ends of the corner).
 */
export function feelAdvice(f: Feeling, setup: SvmSetup | null): FeelAdvice | null {
  if (!f.symptom) return null;
  const pick = (...xs: (string | null)[]) => xs.filter((x): x is string => !!x).slice(0, 2);
  const FARB = "SUSPENSION.FrontAntiSwaySetting";
  const RARB = "SUSPENSION.RearAntiSwaySetting";
  const FW = "FRONTWING.FWSetting";
  const RW = "REARWING.RWSetting";
  const where = (p: Phase | null) => (p === "entry" ? "al entrar" : p === "exit" ? "al salir" : p === "mid" ? "en el medio de la curva" : "");
  const inCorners = f.speed === "slow" ? " en las lentas" : f.speed === "fast" ? " en las rápidas" : "";
  let changes: string[] = [];
  let why = "";

  if (f.symptom === "understeer" || f.symptom === "oversteer") {
    const under = f.symptom === "understeer";
    if (!f.phase) {
      return {
        radio: `Entendido, ${under ? "subviraje" : "sobreviraje"}${inCorners}. ¿Dónde lo notas: al entrar, en el medio o al salir de la curva?`,
        detail: "Cada fase de la curva se arregla con un ajuste distinto: frenada y diferencial al entrar, barras y alerones en el medio, diferencial y control de tracción al salir.",
        needsPhase: true,
      };
    }
    const aero = f.speed === "fast";
    if (f.phase === "entry") {
      changes = under
        ? pick(change(setup, "Menos bloqueo de diferencial en retención", "DRIVELINE.DiffCoastSetting", ", para que gire mejor al soltar el freno"), change(setup, "o el reparto de frenada medio punto atrás", "CONTROLS.RearBrakeSetting", ""))
        : pick(change(setup, "Más bloqueo de diferencial en retención", "DRIVELINE.DiffCoastSetting", ", para que la trasera vaya más asentada al frenar"), change(setup, "o el reparto de frenada medio punto adelante", "CONTROLS.RearBrakeSetting", ""));
      why = under
        ? "Al entrar, el diferencial en retención y el reparto deciden cuánto se deja girar el coche: menos bloqueo y algo más de freno atrás lo hacen entrar mejor."
        : "Al entrar, más bloqueo en retención y algo más de freno delante sujetan la trasera en la frenada.";
    } else if (f.phase === "mid") {
      changes = aero
        ? under
          ? pick(change(setup, "Un punto más de ala delantera", FW, ""), change(setup, "o un punto menos de ala trasera", RW, ""))
          : pick(change(setup, "Un punto más de ala trasera", RW, ""), change(setup, "o un punto menos de ala delantera", FW, ""))
        : under
          ? pick(change(setup, "Ablanda un punto la barra delantera", FARB, ""), change(setup, "o endurece un punto la trasera", RARB, ""))
          : pick(change(setup, "Ablanda un punto la barra trasera", RARB, ""), change(setup, "o endurece un punto la delantera", FARB, ""));
      why = aero
        ? "En las rápidas manda la aerodinámica: el reparto de carga entre los alerones mueve el equilibrio."
        : "En las lentas manda el agarre mecánico: la barra más blanda en un eje le da más agarre a ese eje.";
    } else {
      changes = under
        ? pick(change(setup, "Menos bloqueo de diferencial en aceleración", "DRIVELINE.DiffPowerSetting", ", para que gire al dar gas"), change(setup, "o ablanda un punto la barra delantera", FARB, ""))
        : pick(change(setup, "Un punto más de control de tracción", "CONTROLS.TractionControlMapSetting", ""), change(setup, "o ablanda un punto la barra trasera", RARB, ""));
      why = under
        ? "Al salir, mucho bloqueo de diferencial en aceleración empuja el coche hacia fuera."
        : "Al salir, la trasera se suelta por exceso de par: más control de tracción o una trasera más blanda la ayudan a traccionar.";
    }
    if (!changes.length) {
      return { radio: "Con este coche no veo en el setup el ajuste para eso. Mira el informe en el panel.", detail: why, needsPhase: false };
    }
    const lead = `${under ? "Subviraje" : "Sobreviraje"} ${where(f.phase)}${inCorners}:`;
    const list = changes.join(", ");
    return { radio: `${lead} ${list.charAt(0).toLowerCase()}${list.slice(1)}. Prueba una cosa cada vez.`, detail: why, needsPhase: false };
  }

  if (f.symptom === "bottoming") {
    changes = pick(
      change(setup, "Sube un par de milímetros la altura delantera", "FRONTLEFT.RideHeightSetting", ", si roza al frenar o en las curvas"),
      change(setup, "o la trasera", "REARLEFT.RideHeightSetting", ", si roza al acelerar o en las rápidas"),
    );
    why = "Rozar el suelo frena el coche y lo desestabiliza. Con un par de vueltas te digo en qué sitio y en qué eje roza, medido en pista.";
  } else if (f.symptom === "bumps") {
    changes =
      f.axle === "rear"
        ? pick(change(setup, "Ablanda un par de clics el amortiguador rápido de compresión detrás", "REARLEFT.FastBumpSetting", ""), change(setup, "y, si sigue, un clic menos de rebote rápido detrás", "REARLEFT.FastReboundSetting", ""))
        : f.axle === "front"
          ? pick(change(setup, "Ablanda un par de clics el amortiguador rápido de compresión delante", "FRONTLEFT.FastBumpSetting", ""), change(setup, "y, si sigue, un clic menos de rebote rápido delante", "FRONTLEFT.FastReboundSetting", ""))
          : pick(change(setup, "Ablanda un par de clics el amortiguador rápido de compresión delante", "FRONTLEFT.FastBumpSetting", ""), change(setup, "y detrás", "REARLEFT.FastBumpSetting", ""));
    why = "Los pianos y baches son golpes rápidos: los absorbe el amortiguador rápido de compresión. Si sigue rebotando, sube algo la altura.";
  } else if (f.symptom === "braking") {
    changes = pick(change(setup, "Reparto de frenada medio punto adelante", "CONTROLS.RearBrakeSetting", ""), change(setup, "y algo más de bloqueo en retención", "DRIVELINE.DiffCoastSetting", ""));
    why = "Un coche inestable al frenar suele llevar demasiado freno detrás o poco bloqueo del diferencial en retención.";
  } else if (f.keepAero) {
    changes = pick(
      change(setup, "Sin tocar los alerones: baja un par de milímetros la altura trasera", "REARLEFT.RideHeightSetting", ", menos inclinación es menos resistencia"),
      change(setup, "y cierra un poco la cinta del radiador si el agua va fresca", "BODYAERO.WaterRadiatorSetting", ""),
    );
    why = "Sin quitar ala, la punta sale de la resistencia: menos inclinación del coche (rake) y menos apertura de radiador. Vigila que no roce al bajar la trasera ni suba el agua de 105°.";
  } else {
    changes = pick(change(setup, "Quita un punto de ala trasera", RW, ""), change(setup, "o de ala delantera", FW, ""));
    why = "Menos ala es más velocidad en recta, a cambio de agarre en las curvas rápidas. Cambia poco y mira el tiempo por vuelta, no solo la punta.";
  }
  if (!changes.length) return { radio: "Con este coche no veo en el setup el ajuste para eso.", detail: why, needsPhase: false };
  return { radio: `${changes.join(", ")}.`, detail: why, needsPhase: false };
}

// ---------------------------------------------------------------------------------------------
// Before and after a change: what changed in the setup file and what changed on track.

const LABELS: Record<string, string> = {
  "FRONTLEFT.RideHeightSetting": "altura delantera",
  "REARLEFT.RideHeightSetting": "altura trasera",
  "FRONTLEFT.CamberSetting": "caída delantera",
  "REARLEFT.CamberSetting": "caída trasera",
  "FRONTLEFT.PressureSetting": "presión delantera",
  "REARLEFT.PressureSetting": "presión trasera",
  "FRONTLEFT.SpringSetting": "muelle delantero",
  "REARLEFT.SpringSetting": "muelle trasero",
  "FRONTLEFT.FastBumpSetting": "compresión rápida delante",
  "REARLEFT.FastBumpSetting": "compresión rápida detrás",
  "FRONTLEFT.SlowBumpSetting": "compresión lenta delante",
  "REARLEFT.SlowBumpSetting": "compresión lenta detrás",
  "FRONTLEFT.FastReboundSetting": "extensión rápida delante",
  "REARLEFT.FastReboundSetting": "extensión rápida detrás",
  "FRONTLEFT.SlowReboundSetting": "extensión lenta delante",
  "REARLEFT.SlowReboundSetting": "extensión lenta detrás",
  "SUSPENSION.FrontAntiSwaySetting": "barra delantera",
  "SUSPENSION.RearAntiSwaySetting": "barra trasera",
  "SUSPENSION.FrontToeInSetting": "convergencia delantera",
  "SUSPENSION.RearToeInSetting": "convergencia trasera",
  "FRONTWING.FWSetting": "ala delantera",
  "REARWING.RWSetting": "ala trasera",
  "BODYAERO.BrakeDuctSetting": "conductos de freno delanteros",
  "BODYAERO.BrakeDuctRearSetting": "conductos de freno traseros",
  "BODYAERO.WaterRadiatorSetting": "cinta del radiador",
  "CONTROLS.RearBrakeSetting": "reparto de frenada",
  "CONTROLS.TractionControlMapSetting": "control de tracción",
  "DRIVELINE.DiffPowerSetting": "diferencial en aceleración",
  "DRIVELINE.DiffCoastSetting": "diferencial en retención",
  "DRIVELINE.DiffPreloadSetting": "precarga del diferencial",
};

export interface SetupChange {
  key: string;
  label: string;
  before: string;
  after: string;
}

/** What changed between two setup files (left side only when both sides changed the same). */
export function diffSetups(a: SvmSetup, b: SvmSetup): SetupChange[] {
  const out: SetupChange[] = [];
  for (const key of Object.keys(b)) {
    const before = a[key];
    const after = b[key];
    if (!before || before.click === after.click) continue;
    if (/^GENERAL\./.test(key) || /CompoundSetting$/.test(key)) continue; // fuel, tyres: not setup
    const mirror = key.replace("RIGHT.", "LEFT.");
    if (mirror !== key && a[mirror] && b[mirror] && a[mirror].click === before.click && b[mirror].click === after.click) continue;
    const name = LABELS[key] ?? LABELS[mirror] ?? key.split(".")[1].replace(/Setting$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    out.push({ key, label: name, before: said(before), after: said(after) });
  }
  return out;
}

export interface Stint {
  setup: SvmSetup | null;
  stats: SetupStats;
}

/** Average of the best three of a list (a fair "pace" from a few laps). */
function bestThree(xs: number[]): number {
  const s = xs.filter((x) => x > 0).sort((a, b) => a - b).slice(0, 3);
  return s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
}

export const MIN_COMPARE_LAPS = 3;

/** The radio answer and the lines for the panel: before vs after a setup change. */
export function compareStints(before: Stint, after: Stint): { radio: string; lines: string[]; changes: SetupChange[] } {
  const changes = before.setup && after.setup ? diffSetups(before.setup, after.setup) : [];
  const what = changes.length
    ? changes.slice(0, 2).map((c) => `${c.label} de ${c.before} a ${c.after}`).join(" y ") + (changes.length > 2 ? ` y ${changes.length - 2} más` : "")
    : "";
  const la = before.stats.lapTimes;
  const lb = after.stats.lapTimes;
  if (la.length < MIN_COMPARE_LAPS || lb.length < MIN_COMPARE_LAPS) {
    const need = Math.max(0, MIN_COMPARE_LAPS - lb.length);
    return {
      radio:
        la.length < MIN_COMPARE_LAPS
          ? "Para comparar necesito al menos tres vueltas limpias antes del cambio y tres después."
          : `Dame ${need} ${need === 1 ? "vuelta limpia más" : "vueltas limpias más"} y te digo si el cambio funciona.`,
      lines: [],
      changes,
    };
  }
  const tenths = (s: number) => {
    const t = Math.round(Math.abs(s) * 10);
    return t === 0 ? "menos de una décima" : t === 1 ? "una décima" : t < 10 ? `${t} décimas` : `${(Math.abs(s)).toFixed(1).replace(".", ",")} segundos`;
  };
  const d = bestThree(lb.map((l) => l.time)) - bestThree(la.map((l) => l.time));
  const sec = [0, 1, 2].map((i) => bestThree(lb.map((l) => l.sectors[i])) - bestThree(la.map((l) => l.sectors[i])));
  const biggest = sec.map((x, i) => ({ x, i })).sort((p, q) => Math.abs(q.x) - Math.abs(p.x))[0];
  const lines: string[] = [];
  let verdict: string;
  if (Math.abs(d) < 0.05) verdict = "vas igual de rápido";
  else verdict = d < 0 ? `vas ${tenths(d)} más rápido por vuelta` : `vas ${tenths(d)} más lento por vuelta`;
  const sectorTxt =
    Math.abs(biggest.x) >= 0.05 && Math.abs(d) >= 0.05 ? `, sobre todo en el sector ${biggest.i + 1} (${biggest.x < 0 ? "ganas" : "pierdes"} ${tenths(biggest.x)})` : "";
  lines.push(`Ritmo (media de las 3 mejores): ${d <= 0 ? "−" : "+"}${Math.abs(d).toFixed(2)} s por vuelta.`);
  sec.forEach((x, i) => lines.push(`Sector ${i + 1}: ${x <= 0 ? "−" : "+"}${Math.abs(x).toFixed(2)} s.`));

  // What the measurements say changed too.
  const perLap = (n: number, st: SetupStats) => n / Math.max(1, st.laps);
  const extra: string[] = [];
  for (const axle of ["front", "rear"] as const) {
    const w = axle === "front" ? "delante" : "detrás";
    const was = perLap(before.stats.bottoming.filter((e) => e.axle === axle).length, before.stats);
    const now = perLap(after.stats.bottoming.filter((e) => e.axle === axle).length, after.stats);
    if (was >= 0.5 && now < 0.2) extra.push(`ya no rozas ${w}`);
    else if (was < 0.2 && now >= 0.5) extra.push(`ahora rozas ${w}`);
    const lockWas = perLap(before.stats.lockups.filter((e) => e.axle === axle).length, before.stats);
    const lockNow = perLap(after.stats.lockups.filter((e) => e.axle === axle).length, after.stats);
    if (lockWas >= 0.5 && lockNow < 0.2) extra.push(`ya no bloqueas ${w}`);
    else if (lockWas < 0.2 && lockNow >= 0.5) extra.push(`ahora bloqueas ${w}`);
  }
  const spinWas = perLap(before.stats.spins.length, before.stats);
  const spinNow = perLap(after.stats.spins.length, after.stats);
  if (spinWas >= 1 && spinNow < spinWas / 2) extra.push("patinas menos al salir");
  else if (spinNow >= 1 && spinNow > spinWas * 2) extra.push("patinas más al salir");
  extra.forEach((e) => lines.push(e.charAt(0).toUpperCase() + e.slice(1) + "."));

  const head = what ? `Con el cambio (${what})` : "Con el cambio";
  const tail = extra.length ? `. Además, ${extra.join(" y ")}` : "";
  const noDiff =
    before.setup && after.setup && !changes.length
      ? " Ojo: el archivo de setup no ha cambiado; si tocaste algo, guárdalo para que lo vea."
      : "";
  lines.push("La pista, la gasolina y las gomas también cambian entre tandas: tómalo como una pista, no como una certeza.");
  return { radio: `${head} ${verdict}${sectorTxt}${tail}.${noDiff}`, lines, changes };
}

/**
 * "¿Está rozando?" with what was measured this stint: where it touched isn't settled yet, or the
 * lowest the floor got. Null before any sample at speed (then the rule answers).
 */
export function bottomingSaid(st: SetupStats): string | null {
  const [f, r] = st.minRide;
  if (!Number.isFinite(f) && !Number.isFinite(r)) return null;
  const front = st.bottoming.filter((e) => e.axle === "front").length;
  const rear = st.bottoming.length - front;
  if (front || rear) {
    const parts = [front ? `${front} ${front === 1 ? "vez" : "veces"} delante` : "", rear ? `${rear} ${rear === 1 ? "vez" : "veces"} detrás` : ""].filter(Boolean);
    return `Sí, he visto que roza ${parts.join(" y ")}, todavía en sitios distintos. Dame un par de vueltas más y te digo dónde y cuánto subir.`;
  }
  const mm = (v: number) => (Number.isFinite(v) ? `${Math.max(0, Math.round(v * 1000))} milímetros` : "sin dato");
  return `No he visto que roce. Lo más bajo que ha ido el fondo: ${mm(f)} delante y ${mm(r)} detrás.`;
}
