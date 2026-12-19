import test from "node:test";
import assert from "node:assert/strict";

const { modelSupportsTags, moodOfSpotterCall, moodOfTopic, stripTags, withExpression } = await import("../src/lib/voiceExpressions.ts");

test("only Eleven v3 / v4 models get expression tags", () => {
  assert.equal(modelSupportsTags("eleven_v4_turbo"), true);
  assert.equal(modelSupportsTags("eleven_v4"), true);
  assert.equal(modelSupportsTags("eleven_v3"), true);
  assert.equal(modelSupportsTags("eleven_v3_conversational"), false);
  assert.equal(modelSupportsTags("eleven_flash_v2_5"), false);
  assert.equal(modelSupportsTags("eleven_multilingual_v2"), false);
});

test("each situation gets its tone, and reactions only in the full level", () => {
  const always = () => 0;
  const never = () => 0.99;
  assert.equal(withExpression("Coche a la izquierda.", moodOfSpotterCall("Coche Izquierda"), "full", always), "[urgent] Coche a la izquierda.");
  assert.equal(withExpression("Bandera amarilla en el sector 2.", moodOfSpotterCall("Bandera Amarilla"), "subtle"), "[serious] Bandera amarilla en el sector 2.");
  assert.equal(withExpression("¡Victoria!", moodOfSpotterCall("Victoria"), "full", always), "[excited] ¡Victoria! [laughs]");
  assert.equal(withExpression("¡Victoria!", moodOfSpotterCall("Victoria"), "subtle", always), "[excited] ¡Victoria!");
  assert.equal(withExpression("Nos ha pasado.", moodOfSpotterCall("Posicion Perdida"), "full", always), "[sighs] [disappointed] Nos ha pasado.");
  assert.equal(withExpression("Nos ha pasado.", moodOfSpotterCall("Posicion Perdida"), "full", never), "[disappointed] Nos ha pasado.");
  assert.equal(withExpression("Te quedan 26 litros.", moodOfTopic("penalty"), "off"), "Te quedan 26 litros.");
  assert.equal(withExpression("Hola.", moodOfSpotterCall("Evento Desconocido"), "full", always), "Hola.");
});

test("tags never leak where they do not belong", () => {
  assert.equal(stripTags("[excited] ¡Bien hecho! [laughs]"), "¡Bien hecho!");
  // A text that already had tags is not tagged twice.
  assert.equal(withExpression("[sad] Vamos.", "excited", "subtle"), "[excited] Vamos.");
});
