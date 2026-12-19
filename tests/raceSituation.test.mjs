import test from "node:test";
import assert from "node:assert/strict";

const { trackGap, clearOutcome, CLEAR_CALL, DuelMemory } = await import("../src/lib/raceSituation.ts");

test("metres ahead or behind on track, also across the line", () => {
  assert.equal(trackGap(1010, 1000, 5000), 10);
  assert.equal(trackGap(990, 1000, 5000), -10);
  // You just crossed the line (10 m), the car is still 5 m before it: it is 15 m behind.
  assert.equal(trackGap(4995, 10, 5000), -15);
  assert.equal(trackGap(5, 4990, 5000), 15);
});

test("how a car alongside ended: stayed behind, you passed it, it passed you, or plain", () => {
  assert.equal(clearOutcome(-1, -8), "held");
  assert.equal(clearOutcome(2, -8), "passed");
  assert.equal(clearOutcome(-2, 9), "lost");
  assert.equal(clearOutcome(2, 9), "plain");
  assert.equal(clearOutcome(-1, 1), "plain");
  assert.equal(CLEAR_CALL.held, "Libre Detras");
  assert.equal(CLEAR_CALL.plain, "Libre");
});

test("a duel is said once, and again only if the rival closes in clearly", () => {
  const d = new DuelMemory();
  assert.equal(d.shouldCall("behind", 7, "García", 0.6, 0), true);
  assert.equal(d.shouldCall("behind", 7, "García", 0.5, 10_000), false);
  assert.equal(d.shouldCall("behind", 7, "García", 0.6, 20_000), false);
  assert.equal(d.shouldCall("behind", 7, "García", 0.25, 30_000), true, "closed 0.35 s since it was said");
});

test("a new rival or a long while in the same duel is worth saying", () => {
  const d = new DuelMemory();
  d.shouldCall("ahead", 1, "Pérez", 0.7, 0);
  assert.equal(d.shouldCall("ahead", 2, "López", 0.7, 1_000), true);
  assert.equal(d.shouldCall("ahead", 2, "López", 0.7, 100_000), true);
});

test("after the duel ends, the next one is said again, and the engineer knows what is going on", () => {
  const d = new DuelMemory();
  d.shouldCall("behind", 7, "García", 0.6, 0);
  d.update("behind", 7, 0.4);
  d.shouldCall("ahead", 3, "Pérez", 0.8, 0);
  assert.deepEqual(d.describe(), ["atacas a Pérez, a 0,8 s delante", "defiendes de García, a 0,4 s detrás"]);
  d.end("behind");
  assert.equal(d.shouldCall("behind", 7, "García", 0.6, 5_000), true);
});
