import test from "node:test";
import assert from "node:assert/strict";

const { asciiFold, buildSttPrompt, fixCompoundWords } = await import("../src/lib/sttHints.ts");

test("the recognizer prompt is ASCII, short and has the words of the moment", () => {
  const p = buildSttPrompt({ engineer: "Carlos", driver: "Miguel", rivals: ["Pérez", "Muñoz", "Pérez"], pitStep: "tyres" });
  assert.match(p, /^[\x20-\x7e]+$/);
  assert.ok(p.length <= 600);
  assert.match(p, /Carlos, Miguel, Perez, Munoz\./);
  assert.match(p, /Respuestas: si, no, blandos, medios/);
  assert.doesNotMatch(buildSttPrompt({}), /Respuestas/);
  assert.equal(asciiFold("neumáticos daños"), "neumaticos danos");
});

test("misheard compounds are fixed when a compound is expected", () => {
  assert.equal(fixCompoundWords("amor a mi dios"), "amor a medios");
  assert.equal(fixCompoundWords("pon blancos"), "pon blandos");
  assert.equal(fixCompoundWords("monta medios"), "monta medios");
  assert.equal(fixCompoundWords("no cambies las ruedas"), "no cambies las ruedas");
  assert.equal(fixCompoundWords("si"), "si");
});
