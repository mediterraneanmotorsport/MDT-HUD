import assert from "node:assert/strict";
import { test } from "node:test";
import { tyreHue, tyreState } from "../src/lib/tyreWindow.ts";

test("cold below 60, in temperature 60-95, overheated from 95", () => {
  assert.equal(tyreState(30), "cold");
  assert.equal(tyreState(59.9), "cold");
  assert.equal(tyreState(60), "ok");
  assert.equal(tyreState(62), "ok", "the 62 °C that showed FRÍO");
  assert.equal(tyreState(78), "ok");
  assert.equal(tyreState(94.9), "ok");
  assert.equal(tyreState(95), "hot");
});

test("colours: blue when cold, green in the window (greenest at 75-80), red when overheated", () => {
  assert.ok(tyreHue(40) > 190, "blue");
  for (const t of [60, 70, 78, 85]) assert.ok(tyreHue(t) >= 110 && tyreHue(t) <= 155, `${t} green`);
  assert.ok(Math.abs(tyreHue(77) - 135) < 1 && tyreHue(78) > tyreHue(88), "greenest around 75-80");
  assert.ok(tyreHue(95) <= 40, "orange");
  assert.ok(tyreHue(120) === 0, "red");
});
