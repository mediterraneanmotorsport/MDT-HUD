import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

// src/lib imports its siblings without the .ts extension (Vite resolves them): do the same here.
register(
  "data:text/javascript," +
    encodeURIComponent(`export async function resolve(s, c, next) {
      try { return await next(s, c); } catch (e) {
        if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c);
        throw e;
      } }`),
);
const { FieldTracker } = await import("../src/lib/raceStrategy.ts");
const { SessionLog, buildSessionSheet, lapClock } = await import("../src/lib/sessionSheet.ts");

const L = 13626;
const wheel = (wear, t) => ({ surfaceTemp: [t, t + 2, t + 1], innerTemp: [0, 0, 0], carcassTemp: 0, optimalTemp: 90, pressure: 168, wear, compound: "Medium", brakeTemp: 420 });

function car(id, o = {}) {
  return { id, slotId: id, driver: `Piloto ${id}`, class: "Hypercar", isPlayer: false, totalLaps: 20, lapDist: 0, lastLap: 210, bestLap: 207.5, timeBehindLeader: 0, lapsBehindLeader: 0, inPits: false, inGarage: false, numPitstops: 1, finishStatus: 0, speed: 70, classPlace: 1, place: 1, tyreLaps: 8, ...o };
}

export function sampleSnap(lap = 20) {
  const vehicles = [
    car(1, { driver: "Ruiz", classPlace: 1, place: 1, timeBehindLeader: 0, lapDist: 9000, totalLaps: lap }),
    car(2, { driver: "García", classPlace: 2, place: 2, timeBehindLeader: 12.4, lapDist: 8300, totalLaps: lap, numPitstops: 0 }),
    car(3, { driver: "TU", isPlayer: true, classPlace: 3, place: 3, timeBehindLeader: 15.1, lapDist: 8100, totalLaps: lap }),
    car(4, { driver: "Smith", classPlace: 4, place: 4, timeBehindLeader: 16.0, lapDist: 8040, totalLaps: lap }),
    car(5, { driver: "Müller", classPlace: 5, place: 5, timeBehindLeader: 44.0, lapDist: 6200, totalLaps: lap }),
    car(6, { driver: "Rossi", class: "LMGT3", classPlace: 1, place: 9, timeBehindLeader: 90, lapDist: 4400, totalLaps: lap - 1, bestLap: 236 }),
  ];
  return {
    source: "lmu", connected: true, inRealtime: true,
    session: { track: "Circuit de la Sarthe", trackLength: L, kind: "race", timeRemaining: 5400, sectorYellow: [false, true, false], weather: { raining: 0, trackTemp: 31, ambientTemp: 22, avgWetness: 0 } },
    player: { fuel: 0, virtualEnergy: 0.46, inPits: false, wheels: [wheel(0.81, 88), wheel(0.78, 91), wheel(0.86, 85), wheel(0.84, 86)], frontCompound: "Medium", damage: null, tc: 4, abs: 0, motorMap: 2, brakeBiasFront: 0.535, trackLimitsSteps: 1, trackLimitsStepsPerPenalty: 3 },
    vehicles,
    timing: { deltaPb: 0.42, personalBestSectors: [38.1, 92.4, 77.0], lastSectors: [38.3, 92.9, 77.1], stintLaps: 8, stintTime: 1690 },
    strategy: { avgLapTime: 209.8, lapsRemaining: 25.7, lapsOfFuel: 0, lapsOfVe: 6.5, fuelPerLap: 0, vePerLap: 0.07, tyreWearPerLap: [0.024, 0.027, 0.017, 0.02], tyreSamples: 8 },
  };
}

test("lap clock", () => {
  assert.equal(lapClock(209.84), "3:29.8");
  assert.equal(lapClock(65.04), "1:05.0");
  assert.equal(lapClock(0), "—");
});

test("the sheet carries every section with computed numbers", () => {
  const store = new Map();
  const field = new FieldTracker({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
  const log = new SessionLog();
  // three laps: Smith gains 0.4 s a lap on the player
  for (let i = 0; i < 4; i++) {
    const s = sampleSnap(17 + i);
    s.vehicles[3].timeBehindLeader = 17.2 - 0.4 * i;
    field.update(s, 1000 * i);
    log.update(s);
  }
  const sheet = buildSessionSheet(sampleSnap(20), field, log, { standing: 28, pitPlan: "4 ruedas medio, 60 de energía" });
  process.stdout.write(`\n${sheet}\n\n~${Math.round(sheet.length / 3.6)} tokens\n`);
  for (const k of ["SESIÓN", "POSICIÓN: P3", "TU RITMO", "COMBUSTIBLE", "FINAL: NO llegas sin parar", "TUS NEUMÁTICOS", "RIVALES DE CLASE", "SI ENTRAS A BOXES AHORA: sales P5", "PARADA PROGRAMADA", "CLIMA", "BANDERAS: amarilla en S2"]) {
    assert.ok(sheet.includes(k), k);
  }
  assert.match(sheet, /Smith 0\.9s detrás[^|]*te recorta 0\.4s\/vuelta/);
  assert.ok(!sheet.includes("Rossi") || sheet.includes("LMGT3"));
});
