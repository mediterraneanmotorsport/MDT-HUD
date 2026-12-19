import test from "node:test";
import assert from "node:assert/strict";

const { tenthsText } = await import("../src/lib/raceSituation.ts");
const { veSaid } = await import("../src/lib/pitVoice.ts");
const { topicOnIn } = await import("../src/lib/radioRules.ts");

test("how far off a lap is, said like a person", () => {
  assert.equal(tenthsText(0.04), "menos de una décima");
  assert.equal(tenthsText(0.12), "una décima");
  assert.equal(tenthsText(0.31), "tres décimas");
  assert.equal(tenthsText(1.24), "1,2 segundos");
});

test("LMU's energy option is read naturally, whatever its spacing", () => {
  assert.equal(veSaid("5% 1 Vuelta"), "energía virtual al 5 por ciento, para 1 vuelta");
  assert.equal(veSaid("100 % 37 Vueltas"), "energía virtual al 100 por ciento, para 37 vueltas");
  assert.equal(veSaid("60\u00a0% 12"), "energía virtual al 60 por ciento, para 12 vueltas");
  assert.equal(veSaid("Sin cambio"), null);
});

test("words of support come from the normal radio level", () => {
  assert.equal(topicOnIn({ level: "normal" }, "encouragement", "all"), true);
  assert.equal(topicOnIn({ level: "essential" }, "encouragement", "all"), false);
});
