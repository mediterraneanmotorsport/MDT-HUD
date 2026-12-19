import assert from "node:assert/strict";
import { test } from "node:test";
import { startLeadSeconds, updateGenRate } from "../src/lib/streamBuffer.ts";

test("faster than real time: plays from the first piece", () => {
  assert.equal(startLeadSeconds(4, 1.5), 0);
});

test("slower than real time (game on the GPU): holds just what keeps the phrase whole", () => {
  // Measured in game: 4 s of audio arriving at 0.85 s per second.
  const lead = startLeadSeconds(4, 0.85);
  assert.ok(lead > 0.7 && lead < 1, String(lead));
  // Simulate: hold `lead` seconds, then play at 1x while audio keeps arriving at 0.85x.
  for (let t = 0; t <= 4; t += 0.05) {
    const arrived = Math.min(4, lead + 0.85 * t);
    assert.ok(arrived >= t - 1e-9, `sin audio en t=${t.toFixed(2)}`);
  }
  assert.equal(startLeadSeconds(2, 0.1), 2, "very slow: waits for the whole phrase, never more");
});

test("the learnt speed drops fast and recovers slowly", () => {
  const down = updateGenRate(1.2, 0.8);
  const up = updateGenRate(0.8, 1.2);
  assert.ok(1.2 - down > up - 0.8);
  assert.equal(updateGenRate(1, Number.NaN), 1);
  assert.equal(updateGenRate(1, 0), 1);
});
