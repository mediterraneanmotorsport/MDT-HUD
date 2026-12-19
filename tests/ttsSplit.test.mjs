import assert from "node:assert/strict";
import { test } from "node:test";
import { splitForTts } from "../src/lib/ttsSplit.ts";

const words = (t) => t.split(/\s+/).filter(Boolean).length;

test("short replies stay whole", () => {
  assert.deepEqual(splitForTts("Sales P5, a 2 coma 3 de García."), ["Sales P5, a 2 coma 3 de García."]);
});

test("long replies split by sentence, and long sentences at commas, nothing lost", () => {
  const text =
    "Si paras ahora sales P5 de tu clase, 2 coma 3 detrás de García, 4 coma 1 por delante de Smith, con tráfico de GT3 a la salida y las ruedas frías. " +
    "Contando las paradas que faltan, P3. La parada cuesta unos 58 segundos.";
  const pieces = splitForTts(text, 12);
  assert.ok(pieces.length >= 3);
  for (const p of pieces) assert.ok(words(p) <= 12 || !p.includes(","), p);
  assert.equal(pieces.join(" "), text);
});

test("short sentences of a long reply go together: fewer requests, fewer gaps", () => {
  const text =
    "Vas tercero de clase. Sawyerr a 0 coma 6 delante. Lassalle a 0 coma 5 detrás. " +
    "Te quedan 18 coma 4 vueltas de energía y la parada cuesta unos 58 segundos con ruedas.";
  const pieces = splitForTts(text, 18);
  assert.equal(pieces.length, 2);
  assert.equal(pieces[0], "Vas tercero de clase. Sawyerr a 0 coma 6 delante. Lassalle a 0 coma 5 detrás.");
  for (const p of pieces) assert.ok(words(p) <= 18, p);
  assert.equal(pieces.join(" "), text);
});
