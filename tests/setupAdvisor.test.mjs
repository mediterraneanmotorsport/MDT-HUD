import assert from "node:assert/strict";
import { test } from "node:test";

const { adviseSetup, compareStints, diffSetups, feelAdvice, parseSvm, placeName, readFeeling, setupClassOf, setupReply, SetupSampler } = await import("../src/lib/setupAdvisor.ts");

// Lines as LMU writes them (Peugeot 9X8 in English, a GT3 saved with the game in German).
const SVM = `VehicleClassSetting="Hypercar Peugeot_9x8 WEC2023"
[GENERAL]
FuelSetting=73//0.78
[BODYAERO]
WaterRadiatorSetting=0//No tape
BrakeDuctSetting=0//Open
BrakeDuctRearSetting=0//Open
[SUSPENSION]
FrontAntiSwaySetting=3//P3
LeftCasterSetting=0//Non-adjustable
[CONTROLS]
RearBrakeSetting=14//53.7:46.3
TractionControlMapSetting=8//8
[FRONTLEFT]
CamberSetting=28//-1.2 deg
PressureSetting=0//131 kPa
SpringSetting=0//1
RideHeightSetting=5//4.5 cm
[REARLEFT]
CamberSetting=30//-2.0 Grad
RideHeightSetting=10//6.7 cm
TenderSpringSetting=0//N/A
`;

test("reads the setup file: click, what it shows and its number; skips what cannot be set", () => {
  const s = parseSvm(SVM);
  assert.deepEqual(s["FRONTLEFT.CamberSetting"], { click: 28, shown: "-1.2 deg", num: -1.2 });
  assert.equal(s["REARLEFT.CamberSetting"].num, -2);
  assert.equal(s["FRONTLEFT.RideHeightSetting"].shown, "4.5 cm");
  assert.equal(s["SUSPENSION.LeftCasterSetting"], undefined);
  assert.equal(s["REARLEFT.TenderSpringSetting"], undefined);
  assert.equal(s["CONTROLS.RearBrakeSetting"].shown, "53.7:46.3");
});

test("car classes", () => {
  assert.equal(setupClassOf("Hypercar"), "hypercar");
  assert.equal(setupClassOf("LMGT3"), "gt3");
  assert.equal(setupClassOf("LMP2"), "other");
});

test("corners named like the lap coach: by braking zone", () => {
  assert.equal(placeName(1560, [500, 1500, 2400]), "la frenada 2");
  assert.equal(placeName(1000, [500, 1500, 2400]), "a unos 1000 metros de la línea");
});

/** Three laps of 3000 m at 50 m/s, braking at 500 and 1500 m; the front floor touches at 1550-1600. */
function drive({ laps = 3, frontBrake = 600, rubFront = true } = {}) {
  const s = new SetupSampler();
  let t = 0;
  for (let lap = 0; lap <= laps; lap++) {
    for (let d = 0; d < 3000; d += 5) {
      t += 100;
      const braking = (d >= 500 && d < 600) || (d >= 1500 && d < 1600);
      const rub = rubFront && d >= 1550 && d <= 1600;
      // Front tyres: inside 100, middle 95, outside 80 (too much camber, a bit too much pressure).
      // surfaceTemp is left / centre / right: the left tyre's outside is its left.
      const fl = [80, 95, 100];
      const fr = [100, 95, 80];
      const rl = [84, 87, 90];
      const rr = [90, 87, 84];
      s.add({
        t, lap, lapDist: d, speed: 50, brake: braking ? 0.8 : 0, throttle: braking ? 0 : 1, inPits: false, waterTemp: 90,
        wheels: [
          { surfaceTemp: fl, brakeTemp: frontBrake, rideHeight: rub ? 0.002 : 0.03 },
          { surfaceTemp: fr, brakeTemp: frontBrake, rideHeight: rub ? 0.002 : 0.03 },
          { surfaceTemp: rl, brakeTemp: 500, rideHeight: 0.05 },
          { surfaceTemp: rr, brakeTemp: 500, rideHeight: 0.05 },
        ],
      });
    }
  }
  return s.stats();
}

test("rubbing at the front in the same corner every lap: raise the front, with today's value", () => {
  const advice = adviseSetup(drive(), parseSvm(SVM), "hypercar");
  const rub = advice.find((a) => a.id === "bottoming-front");
  assert.ok(rub, JSON.stringify(advice.map((a) => a.id)));
  assert.equal(rub.radio, "Rozas delante en la frenada 2: sube la altura delantera unos 2 milímetros (ahora 4,5 cm).");
  assert.equal(advice[0].id, "bottoming-front", "the most important first");
  assert.equal(advice.find((a) => a.id === "bottoming-rear"), undefined);
});

test("tread temperatures: camber and pressure, only where they are off", () => {
  const advice = adviseSetup(drive(), parseSvm(SVM), "hypercar");
  assert.match(advice.find((a) => a.id === "camber-front").radio, /20 grados más calientes por dentro: quita algo de caída negativa delante \(ahora -1,2 grados\)/);
  assert.match(advice.find((a) => a.id === "pressure-front").radio, /baja unos 2 kPa la presión delantera \(ahora 131 kPa\)/);
  assert.equal(advice.find((a) => a.id === "camber-rear"), undefined);
  assert.equal(advice.find((a) => a.id === "pressure-rear"), undefined);
});

test("brakes by class: 1000 degrees is too hot for a hypercar, 600 is fine", () => {
  assert.match(adviseSetup(drive({ frontBrake: 1000 }), parseSvm(SVM), "hypercar").find((a) => a.id === "brakes-front").radio, /abre los conductos delanteros \(ahora abiertos\)/);
  assert.equal(adviseSetup(drive({ frontBrake: 600 }), null, "hypercar").find((a) => a.id === "brakes-front"), undefined);
  assert.ok(adviseSetup(drive({ frontBrake: 800 }), null, "gt3").find((a) => a.id === "brakes-front"));
});

test("no advice before two clean laps; the radio answer says so", () => {
  const st = drive({ laps: 1 });
  assert.equal(st.laps, 1);
  assert.deepEqual(adviseSetup(st, null, "gt3"), []);
  assert.match(setupReply([], st.laps, false), /par de vueltas limpias/);
});

test("the radio answer: the two most important, the rest in the panel", () => {
  const st = drive({ frontBrake: 1000 });
  const advice = adviseSetup(st, parseSvm(SVM), "hypercar");
  const reply = setupReply(advice, st.laps, true);
  assert.match(reply, /^Rozas delante en la frenada 2/);
  assert.match(reply, /Y otra cosa: Los frenos delanteros/);
  assert.match(reply, /en el panel\.$/);
  assert.match(setupReply(advice, st.laps, false), /No he encontrado tu archivo de setup/);
});

// ---- What the driver feels

const GT3 = `[SUSPENSION]
FrontAntiSwaySetting=9//740 N/mm
RearAntiSwaySetting=0//Abmontiert
[CONTROLS]
RearBrakeSetting=10//54.0:46.0
TractionControlMapSetting=6//6
[DRIVELINE]
DiffPowerSetting=36//74%
DiffCoastSetting=2//12%
[REARWING]
RWSetting=3//4.5 Grad
`;

test("reading what the driver says: symptom, part of the corner, kind of corner", () => {
  assert.deepEqual(readFeeling("El coche subvira en las lentas a la salida"), { symptom: "understeer", phase: "exit", speed: "slow" });
  assert.deepEqual(readFeeling("se me va de atrás en las rápidas"), { symptom: "oversteer", phase: null, speed: "fast" });
  assert.deepEqual(readFeeling("no gira al entrar en las horquillas"), { symptom: "understeer", phase: "entry", speed: "slow" });
  assert.equal(readFeeling("rebota mucho en los pianos").symptom, "bumps");
  assert.equal(readFeeling("está muy inestable al frenar").symptom, "braking");
  assert.equal(readFeeling("me falta punta").symptom, "topspeed");
  assert.equal(readFeeling("cuánta gasolina me queda").symptom, null);
  assert.deepEqual(readFeeling("patino mucho en las lentas"), { symptom: "oversteer", phase: "exit", speed: "slow" });
  assert.equal(readFeeling("subviro en los pianos").symptom, "understeer", "the first symptom said wins");
});

test("understeer at the exit of slow corners: the differential first, with today's value", () => {
  const a = feelAdvice(readFeeling("subviro al salir de las lentas"), parseSvm(GT3));
  assert.equal(a.needsPhase, false);
  assert.equal(a.radio, "Subviraje al salir en las lentas: menos bloqueo de diferencial en aceleración (ahora 74%), para que gire al dar gas, o ablanda un punto la barra delantera (ahora 740 N/mm). Prueba una cosa cada vez.");
});

test("without saying where, it asks; a bar already removed is never softened", () => {
  const ask = feelAdvice(readFeeling("se me va de atrás"), parseSvm(GT3));
  assert.equal(ask.needsPhase, true);
  assert.match(ask.radio, /al entrar, en el medio o al salir/);
  const mid = feelAdvice({ symptom: "oversteer", phase: "mid", speed: "slow" }, parseSvm(GT3));
  assert.doesNotMatch(mid.radio, /ablanda un punto la barra trasera/i);
  assert.match(mid.radio, /endurece un punto la delantera \(ahora 740 N\/mm\)/);
  const fast = feelAdvice({ symptom: "oversteer", phase: "mid", speed: "fast" }, parseSvm(GT3));
  assert.match(fast.radio, /más de ala trasera \(ahora 4,5 grados\)/);
});

// ---- Before and after a change

test("what changed in the setup file, said once for both sides", () => {
  const a = parseSvm(`[FRONTLEFT]\nRideHeightSetting=5//4.5 cm\n[FRONTRIGHT]\nRideHeightSetting=5//4.5 cm\n[SUSPENSION]\nFrontAntiSwaySetting=3//P3\n[GENERAL]\nFuelSetting=73//0.78`);
  const b = parseSvm(`[FRONTLEFT]\nRideHeightSetting=7//4.7 cm\n[FRONTRIGHT]\nRideHeightSetting=7//4.7 cm\n[SUSPENSION]\nFrontAntiSwaySetting=3//P3\n[GENERAL]\nFuelSetting=60//0.64`);
  assert.deepEqual(diffSetups(a, b), [{ key: "FRONTLEFT.RideHeightSetting", label: "altura delantera", before: "4,5 cm", after: "4,7 cm" }]);
});

/** A stint: lap times (sector 2 carries the difference) and front rubbing per lap. */
function stint(times, rubPerLap, setupText) {
  return {
    setup: setupText ? parseSvm(setupText) : null,
    stats: {
      laps: times.length,
      tread: [], treadSamples: 0, brakePeak: [0, 0, 0, 0], waterMax: 90, lockups: [], spins: [], brakePoints: [500, 1500],
      bottoming: times.flatMap((_, lap) => Array.from({ length: rubPerLap }, () => ({ axle: "front", dist: 1560, lap, t: lap }))),
      lapTimes: times.map((t) => ({ time: t, sectors: [30, t - 60, 30] })),
    },
  };
}

test("before and after: pace, the sector where it changed, and what the measurements say", () => {
  const before = stint([92.4, 92.6, 92.5, 93.0], 1, "[FRONTLEFT]\nRideHeightSetting=5//4.5 cm");
  const after = stint([92.1, 92.2, 92.3], 0, "[FRONTLEFT]\nRideHeightSetting=7//4.7 cm");
  const r = compareStints(before, after);
  assert.equal(r.radio, "Con el cambio (altura delantera de 4,5 cm a 4,7 cm) vas 3 décimas más rápido por vuelta, sobre todo en el sector 2 (ganas 3 décimas). Además, ya no rozas delante.");
  assert.ok(r.lines.some((l) => /Ya no rozas delante/.test(l)));
});

test("before and after: not enough laps yet, or the file did not change", () => {
  const before = stint([92.4, 92.6, 92.5], 0, "[FRONTLEFT]\nRideHeightSetting=5//4.5 cm");
  assert.match(compareStints(before, stint([92.1], 0, null)).radio, /Dame 2 vueltas limpias más/);
  const same = compareStints(before, stint([92.5, 92.4, 92.6], 0, "[FRONTLEFT]\nRideHeightSetting=5//4.5 cm"));
  assert.match(same.radio, /^Con el cambio vas igual de rápido\. Ojo: el archivo de setup no ha cambiado/);
});

test("the meter keeps clean lap times only", () => {
  const s = new SetupSampler();
  let t = 0;
  const lapTimes = [0, 95, 92.5, 92.3];
  for (let lap = 0; lap < 4; lap++) {
    for (let d = 0; d < 3000; d += 25) {
      t += 100;
      s.add({ t, lap, lapDist: d, speed: 50, brake: 0, throttle: 1, inPits: lap === 1 && d < 300, waterTemp: 90, lastLapTime: lapTimes[lap] || undefined,
        lastLapValid: true, lastSectors: [30, 32.5, 30], wheels: Array.from({ length: 4 }, () => ({ surfaceTemp: [90, 90, 90], brakeTemp: 500, rideHeight: 0.03 })) });
    }
  }
  // 95 is the first time seen (only a reference: it may be from before measuring), 92.5 is the lap
  // that went through the pits (dropped), 92.3 a clean one (kept).
  assert.deepEqual(s.stats().lapTimes.map((l) => l.time), [92.3]);
});

test("rozar el suelo es una sensación de altura; rozar con un coche no", () => {
  for (const t of ["El coche está rozando el suelo.", "toca fondo en la frenada", "rasca el fondo en las rápidas", "va pegando en el suelo"]) {
    assert.equal(readFeeling(t).symptom, "bottoming", t);
  }
  assert.notEqual(readFeeling("me ha rozado el de atrás").symptom, "bottoming");
  const a = feelAdvice(readFeeling("roza el suelo"), parseSvm(SVM));
  assert.match(a.radio, /altura delantera \(ahora 4,5 cm\)/);
  assert.match(a.radio, /trasera \(ahora 6,7 cm\)/);
});

test("lo que se dijo en pista el 17-12: rosa/rozando, rebote de atrás, pianos y punta sin aero", async () => {
  const { bottomingSaid } = await import("../src/lib/setupAdvisor.ts");
  for (const t of ["El coche rosa.", "El coche está rozando.", "Solamente quiero saber si es roza.", "Quiero saber si está rozando en el suelo."]) {
    assert.equal(readFeeling(t).symptom, "bottoming", t);
  }
  assert.notEqual(readFeeling("me he rozado con el de delante").symptom, "bottoming");
  const rear = readFeeling("El coche rebota demasiado en la parte de atrás al pisar pianos.");
  assert.equal(rear.symptom, "bumps");
  assert.equal(rear.axle, "rear");
  const setup = parseSvm(SVM);
  assert.doesNotMatch(feelAdvice(rear, setup).radio, /delante/);
  assert.equal(readFeeling("El coche se va de atrás al pisar pianos.").symptom, "bumps");
  const top = readFeeling("Necesito más velocidad punta sin perder aerodinámica.");
  assert.equal(top.symptom, "topspeed");
  assert.ok(top.keepAero);
  assert.doesNotMatch(feelAdvice(top, setup).radio, /ala/);
  assert.match(feelAdvice(top, setup).radio, /altura trasera/);
  // "¿Está rozando?" with data.
  const st = (min, n = 0) => ({ minRide: min, bottoming: Array.from({ length: n }, () => ({ axle: "front" })) });
  assert.equal(bottomingSaid(st([Infinity, Infinity])), null);
  assert.match(bottomingSaid(st([0.012, 0.018])), /No he visto que roce.*12 milímetros delante y 18 milímetros detrás/);
  assert.match(bottomingSaid(st([0.001, 0.02], 2)), /roza 2 veces delante/);
});
