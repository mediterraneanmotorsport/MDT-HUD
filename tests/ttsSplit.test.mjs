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
