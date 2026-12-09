import assert from "node:assert/strict";
import { test } from "node:test";
import { FieldTracker, rejoinAfterStop, roadGapBehind } from "../src/lib/raceStrategy.ts";

const L = 5000; // track length, m

function car(id, o = {}) {
  return {
    id,
    slotId: id,
    driver: `D${id}`,
    class: "HY",
    isPlayer: false,
    totalLaps: 10,
    lapDist: 0,
    lastLap: 0,
    bestLap: 100,
    timeBehindLeader: 0,
    lapsBehindLeader: 0,
    inPits: false,
    inGarage: false,
    numPitstops: 0,
    finishStatus: 0,
    speed: 60,
    ...o,
  };
}

function snap(vehicles, o = {}) {
  return {
    session: { track: "Test", trackLength: L, kind: "race" },
    strategy: { avgLapTime: 100, lapsRemaining: 20, lapsOfFuel: 10, lapsOfVe: 8 },
    vehicles,
    ...o,
  };
}

function memStore() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
}

test("road gap counts the distance behind on the road, across the line", () => {
  const me = car(1, { lapDist: 1000 });
  assert.equal(roadGapBehind(me, car(2, { lapDist: 500 }), L, 100), 10);
  assert.equal(roadGapBehind(me, car(2, { lapDist: 4500 }), L, 100), 30);
});

test("a rival's stop measures the lane loss without its standing time", () => {
  const store = memStore();
  const f = new FieldTracker(store);
  let t = 0;
  const step = (laps, o = {}, secs = 1) => {
    t += secs * 1000;
    f.update(snap([car(1, { isPlayer: true }), car(2, { totalLaps: laps, ...o })]), t);
  };
  step(10);
  for (let lap = 11; lap <= 13; lap++) step(lap, { lastLap: 100 });
  // in-lap: 25 s standing in the lane inside it
  step(13, { inPits: true, speed: 20 });
  for (let i = 0; i < 25; i++) step(13, { inPits: true, speed: 0 });
  step(14, { lastLap: 140, inPits: true, speed: 20 });
  step(15, { lastLap: 110 });
  step(16, { lastLap: 100 });
  // 140 + 110 - 2 × 100 - 25 = 25 s of lane
  const { lane, measured } = f.laneLoss("Test");
  assert.equal(measured, true);
  assert.ok(Math.abs(lane - 25) < 1.5, `lane ${lane}`);
  assert.ok(Math.abs(f.typicalStanding(0) - 25) < 1.5);
});

test("rejoin place, virtual place for the cars that still owe a stop, next lap", () => {
  const me = car(1, { isPlayer: true, timeBehindLeader: 30, lapDist: 2500, numPitstops: 1 });
  const a = car(2, { timeBehindLeader: 0, numPitstops: 1, lapDist: 4000 }); // leader, stopped already
  const b = car(3, { timeBehindLeader: 10, numPitstops: 0, lapDist: 3500 }); // owes a stop
  const c = car(4, { timeBehindLeader: 60, numPitstops: 2, lapDist: 1000 });
  const d = car(5, { timeBehindLeader: 100, numPitstops: 2, lapDist: 100 });
  const r = rejoinAfterStop(snap([me, a, b, c, d]), 25, 30, true);
  // mine = 30 + 55 = 85: a, b, c ahead, d behind
  assert.equal(r.classPlace, 4);
  assert.equal(r.ahead.driver, "D4");
  assert.equal(r.behind.driver, "D5");
  assert.ok(Math.abs(r.behind.gap - 15) < 1e-9);
  // b (10 s) + its own stop (25 + 30) = 65 < 85: stays ahead even after stopping.
  assert.equal(r.virtualPlace, null);
  const r2 = rejoinAfterStop(snap([me, a, { ...b, timeBehindLeader: 40 }, c, d]), 25, 30, true);
  assert.equal(r2.virtualPlace, 3);
  assert.deepEqual(r2.owe, ["D3"]);
  assert.equal(r.nextLap.classPlace, 4);
  assert.equal(r.nextLap.reaches, true);
});

test("traffic at the exit and the car that catches you on the out-lap", () => {
  const me = car(1, { isPlayer: true, lapDist: 2500, timeBehindLeader: 0 });
  // 55 s of stop: a GT3 55.5 s behind on the road comes out 0.5 s behind
  const gt = car(2, { class: "GT3", lapDist: 2500 - (55.5 / 110) * L, bestLap: 110 / 1.01, timeBehindLeader: 0 });
  const rival = car(3, { lapDist: 2500 - 0.56 * L, timeBehindLeader: 56, bestLap: 98 / 1.01 });
  // no laps seen yet: each car runs at its best lap + 1 %
  const r = rejoinAfterStop(snap([me, gt, rival]), 25, 30, true, new FieldTracker(memStore()));
  // rival 0.56 × 98 = 54.9 s behind on the road: 0.1 s ahead at the exit; the GT3 0.5 s behind
  assert.equal(r.traffic.driver, "D3");
  assert.equal(r.traffic.ahead, true);
  assert.equal(r.traffic.count, 2);
  // rival 1 s behind, 2 s quicker + cold tyres 1.5 → it catches you
  assert.equal(r.threat.driver, "D3");
});

test("no stint left for one more lap is said as such", () => {
  const me = car(1, { isPlayer: true });
  const r = rejoinAfterStop(snap([me, car(2)], { strategy: { avgLapTime: 100, lapsRemaining: 20, lapsOfFuel: 1.1, lapsOfVe: 0 } }), 25, 30, true);
  assert.equal(r.nextLap.reaches, false);
});
