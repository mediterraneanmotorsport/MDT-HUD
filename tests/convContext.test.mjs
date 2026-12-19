import assert from "node:assert/strict";
import { test } from "node:test";

const { bareQuestionIntent, ConversationContext, fichaText, topicOfAnswer, topicOfRadio, fichaSessionOf } = await import("../src/lib/convContext.ts");

test("the card is written exactly as the model was trained (training/intents/ficha.py SAMPLE)", () => {
  const text = fichaText("carrera", [{ intent: "penalties", source: "radio", ageMs: 5000 }, { intent: "fuel", source: "piloto", ageMs: 60000 }], "garcia", "y de que");
  assert.equal(text, "sesion: carrera\ntemas: penalties radio ahora, fuel piloto antes\nrival: garcia\npregunta: y de que");
  assert.equal(fichaText("practica", [], null, "hola"), "sesion: practica\ntemas: -\nrival: -\npregunta: hola");
});

test("session kinds", () => {
  assert.equal(fichaSessionOf("race"), "carrera");
  assert.equal(fichaSessionOf("qualifying"), "clasificacion");
  assert.equal(fichaSessionOf("practice"), "practica");
  assert.equal(fichaSessionOf("warmup"), "practica");
});

test("topics: newest first, at most 3, older than two minutes gone", () => {
  const c = new ConversationContext();
  c.updateSession("Spa", "race", 100);
  const t0 = 1_000_000;
  c.note("weather", "radio", t0);
  c.note("fuel", "piloto", t0 + 10_000);
  c.note("tyre_wear", "piloto", t0 + 20_000);
  c.note("penalties", "radio", t0 + 100_000);
  c.note("fuel", "piloto", t0 + 110_000); // asked again: moves to the top, once
  const card = c.text("race", "¿Y de qué?", t0 + 125_000);
  assert.equal(card, "sesion: carrera\ntemas: fuel piloto ahora, penalties radio ahora, tyre_wear piloto antes\nrival: -\npregunta: y de que");
  // weather (125 s old) is not on the card any more
  assert.ok(!card.includes("weather"));
});

test("the card's car: the last one named, for two minutes", () => {
  const c = new ConversationContext();
  c.updateSession("Spa", "race", 100);
  c.noteRival("Jean-Éric Dubois", 1000);
  assert.match(c.text("race", "y su mejor vuelta", 2000), /rival: dubois/);
  assert.match(c.text("race", "y su mejor vuelta", 1000 + 121_000), /rival: -/);
});

test("a new session, or the same one restarted, starts an empty card", () => {
  const c = new ConversationContext();
  c.updateSession("Spa", "practice", 500);
  c.note("fuel", "piloto", 1000);
  c.noteRival("Rossi", 1000);
  c.updateSession("Spa", "qualifying", 10);
  assert.equal(c.text("qualifying", "hola", 2000), "sesion: clasificacion\ntemas: -\nrival: -\npregunta: hola");
  c.note("fuel", "piloto", 3000);
  c.updateSession("Spa", "qualifying", 600);
  c.updateSession("Spa", "qualifying", 5); // restarted: the clock went back
  assert.match(c.text("qualifying", "hola", 4000), /temas: -/);
});

test("what a radio call was about", () => {
  assert.equal(topicOfRadio("Aviso Limites Pista", "Llevas 3 de 5 avisos de límites."), "track_limits");
  assert.equal(topicOfRadio("Bandera Azul", "Bandera azul, déjale pasar."), "traffic");
  assert.equal(topicOfRadio("Combustible Bajo", "Vas justo de gasolina."), "fuel");
  assert.equal(topicOfRadio("Daños Coche", "Tienes daños en el alerón."), "damage");
  assert.equal(topicOfRadio("Coche Izquierda", "Coche a la izquierda."), null);
  assert.equal(topicOfRadio("Animo Sigue Asi", "Muy bien, sigue así."), null);
  assert.equal(topicOfRadio("penalty", "Recuerda: tienes un drive through pendiente."), "penalties");
  assert.equal(topicOfRadio("rivals", "García te recorta 3 décimas por vuelta, viene detrás."), "gap_behind");
  assert.equal(topicOfRadio("session", "Va a llover en unos minutos."), "weather");
});

test("what the driver asked, from what answered it", () => {
  assert.equal(topicOfAnswer("penalties · 98% · 60 ms"), "penalties");
  assert.equal(topicOfAnswer("rival|garcia · 90% · 70 ms"), "rival");
  assert.equal(topicOfAnswer("tyre_wear+energy · 90% · 70 ms"), "tyre_wear");
  assert.equal(topicOfAnswer("compuesto (regla)"), "tyre_compound");
  assert.equal(topicOfAnswer("posición (regla)"), "place_car");
  assert.equal(topicOfAnswer("asistente parada (fuel)"), "pit_plan");
  assert.equal(topicOfAnswer("setup sensación (regla)"), "setup_feel");
  assert.equal(topicOfAnswer("setup antes/después (regla)"), "setup_compare");
  assert.equal(topicOfAnswer("setup (regla)"), "setup_advice");
  assert.equal(topicOfAnswer("unknown · 70% · 50 ms"), null);
  assert.equal(topicOfAnswer(""), null);
});

test("«¿cuántas vueltas?» with nothing talked about: the laps left; with a topic, the model decides", () => {
  for (const q of ["¿Cuántas vueltas?", "Cuántas vueltas.", "cuantas vueltas quedan", "Oye, ¿cuántas vueltas faltan?"]) {
    assert.equal(bareQuestionIntent(q, false), "race_left", q);
  }
  assert.equal(bareQuestionIntent("¿Cuántas vueltas?", true), null);
  assert.equal(bareQuestionIntent("cuantas vueltas me quedan de combustible", false), null);
  assert.equal(bareQuestionIntent("cuantas vueltas aguantan las gomas", false), null);
  const c = new ConversationContext();
  assert.equal(c.hasTopics(1000), false);
  c.note("fuel", "piloto", 1000);
  assert.equal(c.hasTopics(2000), true);
  assert.equal(c.hasTopics(1000 + 121_000), false);
});

test("prueba de radio y saludo: respuesta fija, sin confundirlos con tráfico", async () => {
  const { smallTalkReply } = await import("../src/lib/convContext.ts");
  assert.match(smallTalkReply("hay alguien ahi"), /te recibo/);
  assert.match(smallTalkReply("me oyes"), /te recibo/);
  assert.match(smallTalkReply("oye estas ahi ingeniero"), /te recibo/);
  assert.match(smallTalkReply("hola"), /te escucho/);
  assert.equal(smallTalkReply("hay alguien detras"), null);
  assert.equal(smallTalkReply("que tal las gomas"), null);
  assert.equal(smallTalkReply("hola cuanta gasolina me queda"), null);
});
