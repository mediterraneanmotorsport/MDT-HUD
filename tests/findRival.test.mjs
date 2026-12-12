import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

// src/lib imports its siblings without the .ts extension (Vite resolves them): do the same here.
register(
  "data:text/javascript," +
    encodeURIComponent(`export async function resolve(s, c, next) {
      try { return await next(s, c); } catch (e) {
        if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c);
        throw e;
      } }`),
);
const { findRival } = await import("../src/lib/intentAnswers.ts");

const car = (id, driver, number, team = "") => ({ id, driver, number, team, model: "Oreca 07", vehicle: "", isPlayer: false });
const snap = {
  vehicles: [
    { ...car(0, "Yo", "77"), isPlayer: true },
    car(1, "Natan Lesniak", "12", "Inter Europol"),
    car(2, "George Purchase", "8", "United Autosports"),
    car(3, "Brown", "31"),
  ],
};

test("finds a rival by surname as the speech recognition spells it", () => {
  assert.equal(findRival(snap, "como va lesniac")?.id, 1);
  assert.equal(findRival(snap, "a cuanto esta perchase")?.id, 2);
});

test("finds a rival by number, said in words", () => {
  assert.equal(findRival(snap, "el numero ocho")?.id, 2);
  assert.equal(findRival(snap, "el 31")?.id, 3);
});

test("question words alone match nobody", () => {
  assert.equal(findRival(snap, "a cuanto esta"), null);
});
