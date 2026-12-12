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
const { pickSpotterPhrase } = await import("../src/lib/spotterPhrases.ts");

test("a call does not repeat until its lines are used up", () => {
  const ctx = { driver: "Brown", gap: "0.6" };
  const said = [];
  for (let i = 0; i < 12; i++) said.push(pickSpotterPhrase("Coche Delante Cerca", "strategist", "x", ctx));
  assert.ok(new Set(said).size >= 11, `only ${new Set(said).size} different in 12`);
  for (let i = 1; i < said.length; i++) assert.notEqual(said[i], said[i - 1]);
});

test("placeholders are always filled", () => {
  for (const folder of ["Coche Delante Cerca", "Posicion Ganada", "Sector Verde", "Tiempo Restante", "Caza Rival", "Libre"]) {
    for (let i = 0; i < 20; i++) {
      const s = pickSpotterPhrase(folder, "strategist", "fallback", { driver: "Brown", gap: "0.6", classPlace: 7, sector: 2, mins: 10, delta: "3 décimas", laps: "4" });
      assert.ok(!/\{\w+\}/.test(s), `${folder}: ${s}`);
    }
  }
});

test("a line needing a missing value is not used", () => {
  for (let i = 0; i < 20; i++) {
    const s = pickSpotterPhrase("Coche Delante Cerca", "strategist", "Coche delante cerca.", {});
    assert.ok(!/\{\w+\}/.test(s), s);
  }
});

test("the name to call the driver", async () => {
  const { driverCallName } = await import("../src/lib/spotterPhrases.ts");
  assert.equal(driverCallName("", "Miguel Valiente", "M Valiente"), "Miguel");
  assert.equal(driverCallName(undefined, "", "M Valiente"), "");
  assert.equal(driverCallName("Migue", "Miguel Valiente"), "Migue");
  assert.equal(driverCallName("", "", "carlos sainz"), "Carlos");
});

test("with a name the spotter sometimes uses it", () => {
  let named = 0;
  for (let i = 0; i < 200; i++) {
    const s = pickSpotterPhrase("Posicion Ganada", "strategist", "x", { classPlace: 5 }, undefined, "Miguel", 0.35);
    if (s.includes("Miguel")) named++;
    assert.ok(!/\{\w+\}/.test(s), s);
  }
  assert.ok(named > 5 && named < 130, `named ${named}/200`);
});

test("no comma next to the name (the voice would pause)", async () => {
  const { noPauseAroundName } = await import("../src/lib/spotterPhrases.ts");
  assert.equal(noPauseAroundName("Miguel, tienes a Brown a 0.6.", "Miguel"), "Miguel tienes a Brown a 0.6.");
  assert.equal(noPauseAroundName("Bien hecho, Miguel.", "Miguel"), "Bien hecho Miguel.");
  assert.equal(noPauseAroundName("Vamos, Miguel, a por él.", "Miguel"), "Vamos Miguel a por él.");
  assert.equal(noPauseAroundName("P5. Miguel, abre hueco.", "Miguel"), "P5. Miguel abre hueco.");
  for (let i = 0; i < 300; i++) {
    const s = pickSpotterPhrase("Posicion Ganada", "strategist", "x", { classPlace: 5 }, undefined, "Miguel", 0.5);
    assert.ok(!/,\s*Miguel|Miguel\s*,/.test(s), s);
  }
});
