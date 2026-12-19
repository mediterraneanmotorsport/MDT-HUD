// Exam with phrases the driver really said on the radio (RadioLog), as Whisper wrote them.
// Each one failed or could fail at some point: they must keep working. Add new ones here when a
// race log shows the engineer misunderstood something the app's rules should catch.
// (The MDT IA model has its own exam: training/intents/real_phrases.py.)
import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register(
  "data:text/javascript," +
    encodeURIComponent(`export async function resolve(s, c, next) {
      try { return await next(s, c); } catch (e) {
        if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c);
        throw e;
      } }`),
);
const { placeAsked } = await import("../src/lib/intentAnswers.ts");
const { isPitPrepStart, isPitPrepRestart } = await import("../src/lib/pitPrepWizard.ts");
const { fixCompoundWords, collapseRepeats } = await import("../src/lib/sttHints.ts");
const { normalizePitText } = await import("../src/lib/pitVoice.ts");

const place = (q) => placeAsked(q)?.place ?? null;

test("real questions about a position", () => {
  assert.equal(place("Quien va quinto?"), 5);
  assert.equal(place("¿Cuál es el mejor tiempo del quinto?"), 5);
  assert.equal(place("¿Quién va primero?"), 1);
});

test("real questions with a number that is not a position", () => {
  assert.equal(place("¿Por qué me han puesto 20 segundos de desanción?"), null);
  assert.equal(place("¿Cuántas vueltas queda?"), null);
  assert.equal(place("Cuantas vueltas de gasolina tengo?"), null);
  assert.equal(place("¿Cuál es el mejor tiempo de la sesión?"), null);
  assert.equal(place("Cuántas vueltas me quedan de combustible?"), null);
  assert.equal(place("Cuantas vueltas me van a durar los neumáticos."), null);
});

test("real ways the pit assistant was asked for", () => {
  for (const q of [
    "Preparar la parada.",
    "Prepara la parada.",
    "Preparar a parada.",
    "Preparar la varada.",
    "Preparar el aparado.",
    "Oye Carlos, prepara la parada",
  ]) {
    assert.equal(isPitPrepStart(q), true, q);
  }
  assert.equal(isPitPrepStart("¿Qué tengo en la parada?"), false);
  assert.equal(isPitPrepStart("Si, reparamos los daños de la parada."), false);
});

test("saying it again while the assistant is open starts over, answers don't", () => {
  for (const q of ["Preparar la parada.", "Prepara la parada.", "Preparar la varada.", "Carlos, prepara la parada"]) {
    assert.equal(isPitPrepRestart(q), true, q);
  }
  for (const q of ["Monta medios para la parada", "Si, reparamos los daños de la parada.", "Carlos, montamos neumáticos medios."]) {
    assert.equal(isPitPrepRestart(q), false, q);
  }
});

test("tyre compounds as Whisper wrote them", () => {
  for (const q of ["¡Medioso!", "Medioso.", "¡Me dios!", "Amor a mi dios."]) {
    assert.match(fixCompoundWords(normalizePitText(q)), /\bmedios\b/, q);
  }
});

test("Whisper stuck repeating the question counts once", () => {
  const stuck = Array(12).fill("Cuántas vueltas.").join(" ");
  assert.equal(collapseRepeats(stuck), "Cuántas vueltas.");
  assert.equal(collapseRepeats("Si, pero de que?"), "Si, pero de que?");
  assert.equal(collapseRepeats("No. No."), "No.");
});
