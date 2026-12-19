import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(`export async function resolve(s, c, next) {
      try { return await next(s, c); } catch (e) {
        if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c);
        throw e;
      } }`),
);

const { buildPackPlan, packKey, planCharacters } = await import("../src/lib/elevenPack.ts");
const { getStaticSpotterLines } = await import("../src/lib/spotterPhrases.ts");

test("a phrase is found in a pack however it is spaced or marked up", () => {
  assert.equal(packKey("  Coche a tu   *izquierda*. "), "coche a tu izquierda.");
  assert.equal(packKey("¡Victoria!"), packKey("¡victoria!"));
});

test("each fixed call gets the expression of its situation, and reactions get two takes", () => {
  const plan = buildPackPlan(
    [
      { folder: "Coche Izquierda", text: "Izquierda." },
      { folder: "Victoria", text: "¡Victoria!" },
      { folder: "Coche Izquierda", text: "izquierda." },
    ],
    "full",
  );
  assert.equal(plan.length, 2, "the same phrase is generated once");
  assert.deepEqual(plan[0].variants, ["[urgent] Izquierda."]);
  assert.deepEqual(plan[1].variants, ["[excited] ¡Victoria! [laughs]", "[excited] ¡Victoria!"]);
  assert.equal(planCharacters(plan), plan.flatMap((p) => p.variants).join("").length);

  const subtle = buildPackPlan([{ folder: "Victoria", text: "¡Victoria!" }], "subtle");
  assert.deepEqual(subtle[0].variants, ["[excited] ¡Victoria!"]);
  const off = buildPackPlan([{ folder: "Victoria", text: "¡Victoria!" }], "off", (t) => t.toUpperCase());
  assert.deepEqual(off[0].variants, ["¡VICTORIA!"]);
  assert.equal(off[0].key, "¡victoria!", "the key is the line as written, not as spoken");
});

test("the pack covers the fixed spotter calls and leaves out the ones with data", () => {
  const lines = getStaticSpotterLines("wec_pro");
  const texts = lines.map((l) => l.text);
  assert.ok(texts.includes("Coche a tu izquierda."), "shared variety is included");
  assert.ok(lines.length > 50);
  assert.ok(texts.every((t) => !t.includes("{")));
  const custom = getStaticSpotterLines("custom_x", { custom_x: { phrases: { Libre: ["Libre del todo.", "Libre, {driver}."] } } });
  const libre = custom.filter((l) => l.folder === "Libre").map((l) => l.text);
  assert.deepEqual(libre, ["Libre del todo."], "the driver's own lines replace the built-in ones");
});

test("lines with a sector or the slower class ahead are written out with every value", () => {
  const texts = getStaticSpotterLines("wec_pro").map((l) => l.text);
  for (const s of ["1", "2", "3"]) assert.ok(texts.includes(`Sector ${s}, mejoras.`), s);
  assert.ok(texts.includes("Tráfico lento delante: un GT3."));
  assert.ok(texts.includes("Te acercas a dos LMP3, paciencia y pasa limpio."));
  assert.ok(!texts.some((t) => /\{(eta|count|driver|place)\}/.test(t)));
});
