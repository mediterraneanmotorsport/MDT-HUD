import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The Castilian phonemes for the «Rendimiento» voice: the TypeScript port must give exactly what the
// Python converter the model was trained with gives (fixture made from D:/MDT-cache/kokoro/g2p_es.py).
const { phonemize, numberWords } = await import("../src/lib/castilianG2p.ts");
const fixture = JSON.parse(readFileSync(new URL("./castilianG2p.fixture.json", import.meta.url), "utf8"));

test("same phonemes as the converter the voice was trained with", () => {
  const bad = fixture.filter((f) => phonemize(f.t) !== f.p);
  assert.deepEqual(bad.slice(0, 3).map((f) => [f.t, f.p, phonemize(f.t)]), []);
  assert.ok(fixture.length > 300);
});

test("Castilian sounds: z/ce/ci as θ, ll and y, j, ñ, ch, r and rr, stress", () => {
  assert.equal(phonemize("Te quedan doce vueltas."), "te kˈeðan dˈoθe βwˈeltas.");
  assert.equal(phonemize("Cero."), "θˈeɾo.");
  assert.equal(phonemize("Izquierda."), "iθkjˈeɾða.");
  assert.equal(phonemize("Lluvia, mojada, niño, coche, carrera, rueda."), "ʝˈuβja, moxˈaða, nˈiɲo, kˈoʧe, karˈeɾa, rwˈeða.");
  assert.equal(phonemize("¿Me oyes?"), "me ˈoʝes?");
});

test("numbers and racing words in English", () => {
  assert.equal(numberWords(105), "ciento cinco");
  assert.equal(numberWords(1500), "mil quinientos");
  assert.equal(numberWords(21000), "veintiun mil");
  assert.match(phonemize("Box, box."), /^bˈoks, bˈoks\.$/);
  assert.match(phonemize("45,5 litros"), /kwaɾˈenta i θˈinko kˈoma θˈinko/);
});
