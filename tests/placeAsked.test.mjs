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

const place = (q) => placeAsked(q)?.place ?? null;

test("positions said in every usual way", () => {
  assert.equal(place("quién va en quinta posición"), 5);
  assert.equal(place("en qué tiempos está rodando el décimo"), 10);
  assert.equal(place("a cuánto está el P3"), 3);
  assert.equal(place("cómo va el que va tercero"), 3);
  assert.equal(place("quién va en la posición número siete"), 7);
  assert.equal(place("quién está en el puesto 12"), 12);
  assert.equal(place("cuánto me saca el primero"), 1);
  assert.equal(place("qué ritmo lleva el segundo"), 2);
  assert.equal(placeAsked("quién va quinto en la general")?.overall, true);
});

test("questions that name no position", () => {
  assert.equal(place("en qué posición voy"), null);
  assert.equal(place("a cuántos segundos está el de delante"), null);
  assert.equal(place("en qué curva pierdo, la primera curva"), null);
  assert.equal(place("cómo voy en el segundo sector"), null);
  assert.equal(place("cuánta gasolina me queda"), null);
  assert.equal(place("cuándo es la segunda parada"), null);
  assert.equal(place("por qué me han puesto 20 segundos de sanción"), null);
  assert.equal(place("me han puesto un drive through"), null);
});
