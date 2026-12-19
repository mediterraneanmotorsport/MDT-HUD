import assert from "node:assert/strict";
import { test } from "node:test";

const { isHybrid, forgetHybrids } = await import("../src/lib/hybrid.ts");

const car = (over) => ({ vehicleName: "Coche", vehicleModel: "", vehFile: "", electricMotorState: 1, battery: 1, regenKw: 0, ...over });

test("el Valkyrie no es híbrido aunque LMU diga que tiene motor y batería llena", () => {
  forgetHybrids();
  const v = car({ vehicleName: "Aston Martin Valkyrie AMR-LMH #007", electricMotorState: 2 });
  assert.equal(isHybrid(v), false);
});

test("un coche con motor que nunca lo usa y batería fija no cuenta como híbrido", () => {
  forgetHybrids();
  for (let i = 0; i < 50; i++) assert.equal(isHybrid(car({ vehicleName: "Sin uso" })), false);
});

test("un híbrido de verdad se confirma al desplegar, regenerar o mover la batería, y se queda", () => {
  forgetHybrids();
  assert.equal(isHybrid(car({ vehicleName: "A", electricMotorState: 2 })), true);
  assert.equal(isHybrid(car({ vehicleName: "A" })), true);
  assert.equal(isHybrid(car({ vehicleName: "B", regenKw: 120 })), true);
  assert.equal(isHybrid(car({ vehicleName: "C", battery: 0.8 })), false);
  assert.equal(isHybrid(car({ vehicleName: "C", battery: 0.75 })), true);
  assert.equal(isHybrid(car({ vehicleName: "D", electricMotorState: 0 })), false);
});
