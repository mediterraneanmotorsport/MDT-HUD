import assert from "node:assert/strict";
import { test } from "node:test";

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
let clock = 0;
globalThis.performance = { now: () => clock };

const { StartCountdown } = await import("../src/lib/startCountdown.ts");

// Watkins Glen Short, as in the real start logs: track ~3943 m, green with the leader ~130 m before the line.
const snap = (phase, leaderDist, speed = 16.5) => ({
  session: { phase, kind: "race", track: "Watkins Glen Short", trackLength: 3943 },
  vehicles: [{ place: 1, lapDist: leaderDist, speed }],
});

test("counts down to green on a rolling start and learns the green point", () => {
  const c = new StartCountdown();
  c.update(snap(3, 2229, 0)); // formation starts, leader still
  clock = 60_000;
  assert.equal(c.update(snap(3, 3000)), null); // far from the line
  clock = 90_000;
  const t = c.update(snap(3, 3700)); // (3943-130-3700)/16.5 ≈ 6.8 s
  assert.ok(t > 6 && t < 7.5, `t=${t}`);
  clock = 96_000;
  c.update(snap(3, 3790));
  clock = 96_500;
  assert.equal(c.update(snap(5, -150)), null); // green
  const learnt = JSON.parse(store.get("mdt_green_point_Watkins Glen Short"));
  assert.equal(learnt.length, 1);
  assert.ok(Math.abs(learnt[0] - 145) < 10, `learnt ${learnt[0]}`);
});

test("no countdown right after the formation begins", () => {
  const c = new StartCountdown(false);
  clock = 200_000;
  c.update(snap(2, 3800, 0));
  clock = 205_000;
  assert.equal(c.update(snap(3, 3700)), null);
});
