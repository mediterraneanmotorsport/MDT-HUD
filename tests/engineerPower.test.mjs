// The engineer's main switch starts and closes its voice and brain (src/lib/engineerPower.ts,
// run by Companion.svelte): «encendido el general pero la voz y la IA apagadas» must not happen again.
import test from "node:test";
import assert from "node:assert/strict";
import { powerPlan, powerStep } from "../src/lib/engineerPower.ts";

test("abrir MDT-HUD con el ingeniero encendido lo arranca; apagado no cierra nada", () => {
  assert.equal(powerStep(null, true), "up");
  assert.equal(powerStep(null, false), null);
});

test("encender arranca, apagar cierra, sin cambios no hace nada", () => {
  assert.equal(powerStep(false, true), "up");
  assert.equal(powerStep(true, false), "down");
  assert.equal(powerStep(true, true), null);
  assert.equal(powerStep(false, false), null);
});

test("una secuencia de clics: cada cambio da una orden, y solo una", () => {
  let was = null;
  const steps = [true, true, false, false, true].map((on) => {
    const s = powerStep(was, on);
    was = on;
    return s;
  });
  assert.deepEqual(steps, ["up", null, "down", null, "up"]);
});

test("arranca la voz ApexPit y MDT IA solo si son la voz y el cerebro elegidos", () => {
  assert.deepEqual(powerPlan({ enabled: true, brainMode: "mdt_ia", voiceEngine: "qwen3" }), { llm: true, voice: true });
  assert.deepEqual(powerPlan({ enabled: true, brainMode: "local_rules", voiceEngine: "qwen3" }), { llm: false, voice: true });
  // Performance mode swaps them: what it turned off stays off.
  assert.deepEqual(powerPlan({ enabled: true, brainMode: "local_rules", voiceEngine: "onnx" }), { llm: false, voice: false });
  assert.deepEqual(powerPlan({ enabled: true, brainMode: "mdt_ia", voiceEngine: "elevenlabs" }), { llm: true, voice: false });
});

test("con el ingeniero apagado no arranca nada", () => {
  assert.deepEqual(powerPlan({ enabled: false, brainMode: "mdt_ia", voiceEngine: "qwen3" }), { llm: false, voice: false });
  assert.deepEqual(powerPlan(null), { llm: false, voice: false });
  assert.deepEqual(powerPlan(undefined), { llm: false, voice: false });
});
