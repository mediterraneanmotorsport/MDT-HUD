import test from "node:test";
import assert from "node:assert/strict";
import {
  abbreviateCarModel,
  abbreviateTrack,
  abbreviateDriver,
  formatMdtSetupFilename,
} from "../src/lib/setupName.ts";

test("formatMdtSetupFilename produces MDT-499P-MON-VAL.svm for Ferrari 499P at Monza by Miguel Valiente", () => {
  assert.equal(
    formatMdtSetupFilename("Ferrari 499P #51", "Autodromo Nazionale Monza", "Miguel Valiente"),
    "MDT-499P-MON-VAL.svm",
  );
  assert.equal(
    formatMdtSetupFilename("Ferrari 499P", "Monza", "[MDT] Valiente"),
    "MDT-499P-MON-VAL.svm",
  );
});

test("formatMdtSetupFilename handles LMU Hypercar, LMP2, LMGT3 and GTE cars & tracks", () => {
  assert.equal(
    formatMdtSetupFilename("Porsche 963 #5", "Circuit de Spa-Francorchamps", "Carlos Sainz"),
    "MDT-963-SPA-SAI.svm",
  );
  assert.equal(
    formatMdtSetupFilename("Toyota GR010 Hybrid", "Circuit de la Sarthe (Le Mans)", "Fernando Alonso"),
    "MDT-GR010-LEM-ALO.svm",
  );
  assert.equal(
    formatMdtSetupFilename("McLaren 720S LMGT3 Evo", "Autodromo Enzo e Dino Ferrari Imola", "José Núñez"),
    "MDT-720S-IMO-NUN.svm",
  );
  assert.equal(
    formatMdtSetupFilename("Oreca 07 Gibson", "Algarve International Circuit Portimão", "Alex Palou"),
    "MDT-ORECA07-POR-PAL.svm",
  );
  assert.equal(
    formatMdtSetupFilename("Cadillac V-Series.R", "Circuit of the Americas", "Álex Márquez"),
    "MDT-VSR-COT-MAR.svm",
  );
});

test("abbreviate helpers fall back cleanly on unknown values", () => {
  assert.equal(abbreviateCarModel("Aston Martin Valkyrie AMR-LMH"), "VALK");
  assert.equal(abbreviateTrack("Circuito de Jerez"), "JER");
  assert.equal(abbreviateDriver(""), "DRV");
});
