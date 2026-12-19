import test from "node:test";
import assert from "node:assert/strict";

const { SaidMemory, dataOf } = await import("../src/lib/radioSaid.ts");

function memory() {
  let t = 0;
  const m = new SaidMemory({ forMs: 1000, now: () => t });
  return { m, advance: (ms) => (t += ms) };
}

test("the data of a message: figures (also «3 coma 1») and names, not the wording", () => {
  assert.equal(dataOf("Vas bien de energía: 3 coma 1 por ciento por vuelta."), "3.1#");
  assert.equal(dataOf("Energía a 3,1 por ciento, sigue así."), "3.1#");
  assert.equal(dataOf("Tienes a Pérez a 1.2 segundos."), "1.2#Pérez");
  assert.equal(dataOf("Ya llegas con la energía. Puedes atacar."), null);
});

test("the same figures on the same subject are not said again", () => {
  const { m } = memory();
  m.heard("energyCoach", "Vas bien de energía: 3 coma 1 por ciento por vuelta.");
  assert.equal(m.isRepeat("energyCoach", "Energía bien, 3 coma 1 por ciento por vuelta."), true);
});

test("a change in the data is news and is said", () => {
  const { m } = memory();
  m.heard("energyCoach", "Vas bien de energía: 3 coma 1 por ciento por vuelta.");
  assert.equal(m.isRepeat("energyCoach", "Vas bien de energía: 3 coma 4 por ciento por vuelta."), false);
});

test("other subjects and messages without figures are not affected", () => {
  const { m } = memory();
  m.heard("energyCoach", "Vas bien de energía: 3 coma 1 por ciento por vuelta.");
  assert.equal(m.isRepeat("strategy", "Quedan 3 coma 1 por ciento."), false);
  m.heard("penalty", "Sanción cumplida.");
  assert.equal(m.isRepeat("penalty", "Sanción cumplida."), false);
  assert.equal(m.isRepeat(null, "3 coma 1"), false);
});

test("after a while the same data can be said again as a reminder", () => {
  const { m, advance } = memory();
  m.heard("Ventana Parada", "Parada en 2 vueltas.");
  advance(500);
  assert.equal(m.isRepeat("Ventana Parada", "Para dentro de 2 vueltas."), true);
  advance(600);
  assert.equal(m.isRepeat("Ventana Parada", "Para dentro de 2 vueltas."), false);
});

test("what was never heard (cut, dropped) is not remembered", () => {
  const { m } = memory();
  assert.equal(m.isRepeat("energyCoach", "Vuelta en 3 coma 1 por ciento."), false);
});

const { aboutWords } = await import("../src/lib/radioSaid.ts");

test("«¿qué me has dicho de la gasolina?» finds the last message about energy or fuel", () => {
  const { m, advance } = memory();
  m.heard("energyCoach", "Vas bien de energía: 3 coma 1 por ciento por vuelta.");
  advance(10);
  m.heard("Coche Delante Cerca", "Pérez delante a 0.6 segundos.", false);
  const found = m.lastAbout(aboutWords("la gasolina"));
  assert.match(found.text, /energía/);
  assert.match(m.lastAbout(aboutWords("Pérez")).text, /Pérez/);
  assert.equal(m.lastAbout(aboutWords("los neumáticos")), null);
});

test("the history keeps what was heard, also urgent calls and answers, without their data blocking repeats", () => {
  const { m } = memory();
  m.heard("Presion Detras", "García a 0.4 segundos, defiende.", false);
  assert.equal(m.recent().length, 1);
  assert.equal(m.isRepeat("Presion Detras", "García a 0.4 segundos, defiende."), false);
});
