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

const {
  classifyLap1Start,
  classifyPositionChange,
  detectFasterClassTrain,
  detectSlowerClassAhead,
  evaluatePitWindowPreAlert,
  evaluateRaceFinishState,
  evaluateRainTyreStrategy,
  evaluateTyreWearBalance,
  isLastTrackLimitsWarning,
  isPrivateQualifying,
  needsFuelOrEnergySave,
  relevantYellowFlag,
  selectAutoFxCondition,
  trackLimitsMargin,
  trackLimitsWarningPhrase,
} = await import("../src/lib/spotterFilters.ts");
const { pickSpotterPhrase } = await import("../src/lib/spotterPhrases.ts");
const { answerAtPlace, answerDirectQuestion, answerFollowUp, answerIntent } = await import("../src/lib/intentAnswers.ts");
const { createPitPrepSession, isPitPrepStart, startPitPrep, stepPitPrep } = await import("../src/lib/pitPrepWizard.ts");
const { PMC } = await import("../src/lib/pitVoice.ts");
const { FieldTracker } = await import("../src/lib/raceStrategy.ts");
const { SessionLog } = await import("../src/lib/sessionSheet.ts");

function makeSnap(overrides = {}) {
  const me = {
    id: 1,
    place: 3,
    classPlace: 2,
    driver: "Miguel",
    vehicle: "Ferrari 296",
    team: "MDT",
    class: "LMGT3",
    isPlayer: true,
    totalLaps: 5,
    lapDist: 500,
    sector: 1,
    bestLap: 112.4,
    lastLap: 113.1,
    bestS1: 35,
    bestS2: 40,
    lastS1: 35.1,
    lastS2: 40.2,
    curS1: 0,
    curS2: 0,
    timeBehindNext: 1.8,
    lapsBehindNext: 0,
    timeBehindLeader: 4.2,
    lapsBehindLeader: 0,
    timeIntoLap: 15,
    estimatedLapTime: 113,
    inPits: false,
    pitState: 0,
    inGarage: false,
    numPitstops: 1,
    numPenalties: 0,
    penalties: [],
    finishStatus: 0,
    qualification: 4,
    flag: 0,
    fuelFraction: 0.5,
    control: 0,
    speed: 55,
    pos: [0, 0, 0],
    ...(overrides.me ?? {}),
  };
  const rival = {
    ...me,
    id: 2,
    isPlayer: false,
    place: 2,
    classPlace: 1,
    driver: "Rossi",
    lapDist: 2500,
    sector: 2,
    bestLap: 111.9,
    lastLap: 112.5,
    timeBehindLeader: 0,
    numPitstops: 1,
    speed: 56,
    ...(overrides.rival ?? {}),
  };
  return {
    connected: true,
    inRealtime: true,
    source: "lmu",
    session: {
      track: "Monza",
      trackLength: 5793,
      code: 10,
      kind: "race",
      phase: 5,
      currentEt: 600,
      endEt: 1800,
      timeRemaining: 1200,
      maxLaps: 0,
      timeOfDay: 50000,
      yellowFlagState: 0,
      sectorYellow: [false, false, false],
      sectorFlagsRaw: [11, 11, 11],
      startLight: 0,
      numRedLights: 5,
      playerName: "Miguel",
      weather: {
        ambientTemp: 22,
        trackTemp: 30,
        raining: 0,
        darkCloud: 0,
        cloudCoverage: 0,
        windSpeed: 2,
        windDirection: 0,
        minWetness: 0,
        maxWetness: 0,
        avgWetness: 0,
        gripLevel: 1,
      },
      ...(overrides.session ?? {}),
    },
    player: {
      id: 1,
      lapNumber: 5,
      lapDist: me.lapDist,
      sector: me.sector,
      inPits: false,
      speed: 55,
      fuel: 34,
      fuelCapacity: 80,
      virtualEnergy: 0.52,
      waterTemp: 88,
      oilTemp: 96,
      overheating: false,
      tc: 3,
      abs: 2,
      motorMap: 1,
      brakeBiasFront: 0.54,
      frontCompound: "Medium",
      rearCompound: "Medium",
      trackLimitsSteps: 1,
      trackLimitsStepsPerPenalty: 3,
      wheels: [
        { surfaceTemp: [85, 86, 85], pressure: 168, wear: 0.82, brakeTemp: 480 },
        { surfaceTemp: [86, 87, 86], pressure: 168, wear: 0.80, brakeTemp: 490 },
        { surfaceTemp: [84, 85, 84], pressure: 166, wear: 0.85, brakeTemp: 450 },
        { surfaceTemp: [84, 85, 84], pressure: 166, wear: 0.84, brakeTemp: 460 },
      ],
      ...(overrides.player ?? {}),
    },
    strategy: {
      samples: 4,
      avgLapTime: 113,
      fuelPerLap: 3.0,
      vePerLap: 0.05,
      lapsOfFuel: 11.3,
      lapsOfVe: 10.4,
      lapsRemaining: 10.6,
      tyreSamples: 3,
      tyreWearPerLap: [0.02, 0.02, 0.015, 0.015],
      ...(overrides.strategy ?? {}),
    },
    timing: {
      personalBest: 112.4,
      sessionBest: 111.9,
      lastLapTime: 113.1,
      deltaPb: -0.25,
      personalBestSectors: [35, 40, 37.4],
      lastSectors: [35.1, 40.2, 37.8],
    },
    vehicles: [me, rival],
  };
}

test("private qualifying suppresses yellow flags even if sectorYellow or personal flag is set", () => {
  const snap = makeSnap({
    session: { kind: "qualifying", sectorYellow: [true, true, true] },
    me: { flag: 1, sector: 1 },
  });
  assert.equal(isPrivateQualifying(snap), true);
  assert.equal(relevantYellowFlag(snap, snap.vehicles[0]).affected, false);
});

test("race yellow in a distant sector does NOT trigger a warning", () => {
  const snap = makeSnap({
    session: { kind: "race", sectorYellow: [false, false, true] },
    me: { sector: 1, lapDist: 400 },
  });
  assert.equal(relevantYellowFlag(snap, snap.vehicles[0]).affected, false);
});

test("race yellow in next sector does NOT trigger when player is far from the sector boundary", () => {
  const snap = makeSnap({
    session: { kind: "race", sectorYellow: [false, true, false] },
    me: { sector: 1, lapDist: 300 }, // S1 ends around ~1931m; 1631m away
  });
  assert.equal(relevantYellowFlag(snap, snap.vehicles[0]).affected, false);
});

test("race yellow in next sector triggers when player approaches the sector boundary", () => {
  const snap = makeSnap({
    session: { kind: "race", sectorYellow: [false, true, false] },
    me: { sector: 1, lapDist: 1650 }, // ~281m before S2 boundary (<650m)
  });
  const res = relevantYellowFlag(snap, snap.vehicles[0]);
  assert.equal(res.affected, true);
  assert.equal(res.sector, 2);
  assert.equal(res.reason, "approaching_sector");
});

test("race yellow in player's own sector triggers immediately", () => {
  const snap = makeSnap({
    session: { kind: "race", sectorYellow: [false, true, false] },
    me: { sector: 2, lapDist: 2400 },
  });
  const res = relevantYellowFlag(snap, snap.vehicles[0]);
  assert.equal(res.affected, true);
  assert.equal(res.sector, 2);
  assert.equal(res.reason, "same_sector");
});

test("race yellow with a stopped car ahead within 500m triggers nearby_incident", () => {
  const snap = makeSnap({
    session: { kind: "race", sectorYellow: [false, true, false] },
    me: { sector: 1, lapDist: 500 },
    rival: { sector: 2, lapDist: 820, speed: 2 }, // 320m ahead, almost stopped
  });
  const res = relevantYellowFlag(snap, snap.vehicles[0]);
  assert.equal(res.affected, true);
  assert.equal(res.reason, "nearby_incident");
});

test("conversational follow-up remembers the rival just discussed", () => {
  const snap = makeSnap();
  const memory = {};
  const ctx = { snap, field: new FieldTracker(), log: new SessionLog(), standing: 0, memory };

  const first = answerAtPlace("quien va primero", ctx);
  assert.match(first, /Rossi/);
  assert.equal(memory.lastRivalId, 2);

  const stops = answerFollowUp("y cuantas paradas lleva", ctx);
  assert.match(stops, /Rossi/);
  assert.match(stops, /1 parada/);

  const pace = answerFollowUp("y en que tiempos rueda", ctx);
  assert.match(pace, /Rossi/);

  // Must NOT hijack questions explicitly about the player ("yo" / "llevo")
  assert.equal(answerFollowUp("y cuantas paradas llevo yo", ctx), null);
});

test("AI engineer answers flags and traffic appropriately in private qualifying and distant yellow", () => {
  const qualySnap = makeSnap({ session: { kind: "qualifying", sectorYellow: [true, false, false] } });
  const qCtx = { snap: qualySnap, field: new FieldTracker(), log: new SessionLog(), standing: 0 };
  assert.match(answerIntent("flags", qCtx), /clasificación privada/i);
  assert.match(answerIntent("traffic", qCtx), /clasificación privada/i);

  const raceSnap = makeSnap({
    session: { kind: "race", sectorYellow: [false, false, true] },
    me: { sector: 1 },
  });
  const rCtx = { snap: raceSnap, field: new FieldTracker(), log: new SessionLog(), standing: 0 };
  const flagAns = answerIntent("flags", rCtx);
  assert.match(flagAns, /sector 3/i);
  assert.match(flagAns, /no te afecta/i);
});

test("conversational follow-up works for pit strategy and tyres", () => {
  const snap = makeSnap();
  const memory = {};
  const ctx = { snap, field: new FieldTracker(), log: new SessionLog(), standing: 25, memory };

  // Ask about pit rejoin -> follow up about waiting one more lap and cost
  const rejoin = answerIntent("pit_rejoin", ctx);
  assert.match(rejoin, /sales P/i);
  assert.equal(memory.lastTopic, "pit");

  const waitOne = answerFollowUp("y si aguanto una vuelta mas", ctx);
  assert.match(waitOne, /P\d|entrar en esta/i);

  const cost = answerFollowUp("y cuanto cuesta", ctx);
  assert.match(cost, /segundos/i);

  // Ask about tyre wear -> follow up about temperature & life
  const wear = answerIntent("tyre_wear", ctx);
  assert.match(wear, /Gomas al/i);
  assert.equal(memory.lastTopic, "tyres");

  const temp = answerFollowUp("y de temperatura", ctx);
  assert.match(temp, /grados/i);

  const life = answerFollowUp("y cuanto aguantan", ctx);
  assert.match(life, /vueltas/i);
});

test("personality styling adapts tone across all 4 built-in personalities and custom prompts", () => {
  const snap = makeSnap();
  const base = { snap, field: new FieldTracker(), log: new SessionLog(), standing: 0 };

  const pro = answerIntent("best_lap", { ...base, personality: "wec_pro" });
  const mot = answerIntent("best_lap", { ...base, personality: "motivator" });
  const str = answerIntent("best_lap", { ...base, personality: "strategist" });
  const hyp = answerIntent("best_lap", { ...base, personality: "streamer_hype" });
  const cus = answerIntent("best_lap", { ...base, personality: "custom_1", customPrompt: "Estilo vacilón y hermano tipo Xokas" });

  // All preserve the exact telemetry lap time ("1 52 coma 4")
  for (const ans of [pro, mot, str, hyp, cus]) {
    assert.match(ans, /52 coma 4/);
  }
  assert.match(mot, /Vamos|apretando|grande|volando/i);
  assert.match(str, /plan|óptimo|ventana/i);
  assert.match(hyp, /hermano|crono|crack|tío/i);
  assert.match(cus, /hermano|crono|crack|tío/i);
});

test("spotter never tells the driver to save fuel/energy when telemetry shows plenty of margin", () => {
  const plenty = makeSnap({
    strategy: { samples: 5, avgLapTime: 110, fuelPerLap: 2.5, vePerLap: 0.04, lapsOfFuel: 18, lapsOfVe: 16, lapsRemaining: 10 },
  });
  assert.equal(needsFuelOrEnergySave(plenty), false);

  const tight = makeSnap({
    strategy: { samples: 5, avgLapTime: 110, fuelPerLap: 2.5, vePerLap: 0.08, lapsOfFuel: 12, lapsOfVe: 9.8, lapsRemaining: 10 },
  });
  assert.equal(needsFuelOrEnergySave(tight), true);

  for (let i = 0; i < 20; i++) {
    const line = pickSpotterPhrase("Coche Delante Cerca", "strategist", "fallback", {
      driver: "Rossi",
      gap: "0.5",
      needsSave: false,
      hasVe: false,
    });
    assert.doesNotMatch(line, /ahorr|consumo|energ[ií]a virtual/i);
  }
});

test("classifyPositionChange distinguishes clean overtakes, incident gains, battle losses, mistake drops, P1, and pit passes", () => {
  // Clean 1-spot overtake
  assert.deepEqual(
    classifyPositionChange({ startPlace: 5, endPlace: 4, playerMistake: false, incidentAhead: false, onlyPitPasses: false }),
    { event: "Posicion Ganada", gained: 1, lost: 0 },
  );

  // Taking P1
  assert.deepEqual(
    classifyPositionChange({ startPlace: 2, endPlace: 1, playerMistake: false, incidentAhead: false, onlyPitPasses: false }),
    { event: "Lider Carrera", gained: 1, lost: 0 },
  );

  // Gaining multiple spots from an incident ahead
  assert.deepEqual(
    classifyPositionChange({ startPlace: 7, endPlace: 4, playerMistake: false, incidentAhead: true, onlyPitPasses: false }),
    { event: "Ganadas Incidente", gained: 3, lost: 0 },
  );

  // Gaining 1 spot specifically because of a yellow/incident ahead
  assert.deepEqual(
    classifyPositionChange({ startPlace: 6, endPlace: 5, playerMistake: false, incidentAhead: true, onlyPitPasses: false }),
    { event: "Ganadas Incidente", gained: 1, lost: 0 },
  );

  // Passing cars that merely pitted (not P1) -> silent
  assert.deepEqual(
    classifyPositionChange({ startPlace: 6, endPlace: 4, playerMistake: false, incidentAhead: false, onlyPitPasses: true }),
    { event: null, gained: 2, lost: 0 },
  );

  // Losing 1 spot cleanly in battle
  assert.deepEqual(
    classifyPositionChange({ startPlace: 4, endPlace: 5, playerMistake: false, incidentAhead: false, onlyPitPasses: false }),
    { event: "Posicion Perdida", gained: 0, lost: 1 },
  );

  // Losing multiple spots (e.g. spin / off-track)
  assert.deepEqual(
    classifyPositionChange({ startPlace: 4, endPlace: 8, playerMistake: false, incidentAhead: false, onlyPitPasses: false }),
    { event: "Perdidas Por Fallo", gained: 0, lost: 4 },
  );

  // Losing 1 spot right after a driver mistake
  assert.deepEqual(
    classifyPositionChange({ startPlace: 4, endPlace: 5, playerMistake: true, incidentAhead: false, onlyPitPasses: false }),
    { event: "Perdidas Por Fallo", gained: 0, lost: 1 },
  );
});

test("all 4 personalities render congratulatory and encouraging position-change phrases without unresolved placeholders", () => {
  const personalities = ["wec_pro", "motivator", "strategist", "streamer_hype"];
  for (const p of personalities) {
    const win1 = pickSpotterPhrase("Posicion Ganada", p, "fallback", { place: 4, gained: 1 });
    const winInc = pickSpotterPhrase("Ganadas Incidente", p, "fallback", { place: 3, gained: 3 });
    const lose1 = pickSpotterPhrase("Posicion Perdida", p, "fallback", { place: 6, lost: 1 });
    const loseErr = pickSpotterPhrase("Perdidas Por Fallo", p, "fallback", { place: 9, lost: 3 });
    for (const line of [win1, winInc, lose1, loseErr]) {
      assert.notEqual(line, "fallback");
      assert.doesNotMatch(line, /\{[a-z]+\}/i);
    }
    assert.match(win1, /P4/);
    assert.match(winInc, /3/);
    assert.match(winInc, /P3/);
    assert.match(lose1, /P6/);
    assert.match(loseErr, /3/);
    assert.match(loseErr, /P9/);
  }
});

test("classifyLap1Start distinguishes clean gain, solid hold, chaotic start, and single clean loss", () => {
  assert.deepEqual(
    classifyLap1Start({ startPlace: 8, currentPlace: 5, hadIncident: false }),
    { event: "Salida Limpia Ganando", gained: 3, lost: 0 },
  );
  assert.deepEqual(
    classifyLap1Start({ startPlace: 5, currentPlace: 5, hadIncident: false }),
    { event: "Salida Limpia Solida", gained: 0, lost: 0 },
  );
  assert.deepEqual(
    classifyLap1Start({ startPlace: 5, currentPlace: 8, hadIncident: false }),
    { event: "Salida Caotica", gained: 0, lost: 3 },
  );
  assert.deepEqual(
    classifyLap1Start({ startPlace: 5, currentPlace: 5, hadIncident: true }),
    { event: "Salida Caotica", gained: 0, lost: 0 },
  );
  assert.deepEqual(
    classifyLap1Start({ startPlace: 5, currentPlace: 6, hadIncident: false }),
    { event: null, gained: 0, lost: 1 },
  );
});

test("evaluateRainTyreStrategy gives accurate slick <-> wet crossover recommendations", () => {
  const drySnap = makeSnap({ session: { weather: { raining: 0, avgWetness: 0, trackTemp: 29 } } });
  assert.equal(evaluateRainTyreStrategy(drySnap).action, "dry");

  const lightRainSlicks = makeSnap({ session: { weather: { raining: 0.12, avgWetness: 0.14, trackTemp: 24 } } });
  assert.equal(evaluateRainTyreStrategy(lightRainSlicks).action, "stay_slicks");

  const heavyWetSlicks = makeSnap({ session: { weather: { raining: 0.45, avgWetness: 0.34, trackTemp: 20 } } });
  assert.equal(evaluateRainTyreStrategy(heavyWetSlicks).action, "box_for_wets");

  const wetOnWets = makeSnap({
    player: { frontCompound: "Wet", rearCompound: "Wet" },
    session: { weather: { raining: 0.3, avgWetness: 0.4, trackTemp: 19 } },
  });
  assert.equal(evaluateRainTyreStrategy(wetOnWets).action, "stay_wets");

  const dryingOnWets = makeSnap({
    player: { frontCompound: "Wet", rearCompound: "Wet" },
    session: { weather: { raining: 0, avgWetness: 0.1, trackTemp: 24 } },
  });
  assert.equal(evaluateRainTyreStrategy(dryingOnWets).action, "box_for_slicks");
});

test("all 4 personalities render Lap 1, wheel-to-wheel battle, and rain strategy calls cleanly", () => {
  const personalities = ["wec_pro", "motivator", "strategist", "streamer_hype"];
  for (const p of personalities) {
    const lines = [
      pickSpotterPhrase("Salida Limpia Ganando", p, "fallback", { place: 4, gained: 3 }),
      pickSpotterPhrase("Salida Limpia Solida", p, "fallback", { place: 5 }),
      pickSpotterPhrase("Salida Caotica", p, "fallback", { place: 9, lost: 3 }),
      pickSpotterPhrase("Duelo Rueda a Rueda", p, "fallback", { driver: "Rossi" }),
      pickSpotterPhrase("Batalla Ganada", p, "fallback", { driver: "Rossi", place: 3 }),
      pickSpotterPhrase("Cambiar a Lluvia", p, "fallback", { wet: 36 }),
      pickSpotterPhrase("Cambiar a Slicks", p, "fallback", { wet: 10 }),
    ];
    for (const line of lines) {
      assert.notEqual(line, "fallback");
      assert.doesNotMatch(line, /\{[a-z]+\}/i);
    }
  }
});

test("answerDirectQuestion handles rain tyre advice, Lap 1 review, and leader pace comparison + follow-up", () => {
  const memory = {};
  const wetSnap = makeSnap({
    session: { weather: { raining: 0.5, avgWetness: 0.35, trackTemp: 19 } },
    me: { qualification: 5, classPlace: 2, lastLap: 112.0, bestLap: 111.8 },
  });
  const ctx = { snap: wetSnap, field: new FieldTracker(), log: new SessionLog(), standing: 0, memory, personality: "motivator" };

  const rainAns = answerDirectQuestion("pongo lluvia ya", ctx);
  assert.match(rainAns, /lluvia/i);
  assert.equal(memory.lastTopic, "weather");

  const rainFollow = answerFollowUp("y entro ya", ctx);
  assert.match(rainFollow, /lluvia|entrar/i);

  const startAns = answerDirectQuestion("que tal ha ido la salida", ctx);
  assert.match(startAns, /3 puestos|P2/i);

  const paceAns = answerDirectQuestion("como voy de ritmo comparado con el lider", ctx);
  assert.match(paceAns, /Rossi/i);
  assert.equal(memory.lastRivalId, 2);
});

test("detectFasterClassTrain detects approaching Hypercar/LMP2 train behind a GT3 and stays silent in private qualy", () => {
  const snap = makeSnap({
    me: { class: "LMGT3", lapDist: 1000 },
    player: { speed: 55 },
  });
  snap.vehicles.push(
    { id: 10, isPlayer: false, inPits: false, class: "Hypercar", lapDist: 920, speed: 75 },
    { id: 11, isPlayer: false, inPits: false, class: "Hypercar", lapDist: 860, speed: 75 },
  );
  const train = detectFasterClassTrain(snap, snap.vehicles[0]);
  assert.ok(train);
  assert.equal(train.count, 2);
  assert.equal(train.classLabel, "Hypercars");
  assert.ok(train.etaSec >= 1 && train.etaSec <= 10);

  const qualySnap = makeSnap({
    session: { kind: "qualifying" },
    me: { class: "LMGT3", lapDist: 1000 },
  });
  qualySnap.vehicles.push({ id: 10, isPlayer: false, inPits: false, class: "Hypercar", lapDist: 920, speed: 75 });
  assert.equal(detectFasterClassTrain(qualySnap, qualySnap.vehicles[0]), null);
});

test("evaluateTyreWearBalance detects front vs rear degradation imbalance and suggests setup/driving coaching", () => {
  const frontWorn = makeSnap({
    player: { wheels: [{ wear: 0.56 }, { wear: 0.58 }, { wear: 0.72 }, { wear: 0.74 }] },
  });
  const resFront = evaluateTyreWearBalance(frontWorn);
  assert.ok(resFront);
  assert.equal(resFront.axle, "delantero");
  assert.match(resFront.advice, /reparto de frenada/i);

  const rearWorn = makeSnap({
    player: { wheels: [{ wear: 0.75 }, { wear: 0.75 }, { wear: 0.6 }, { wear: 0.62 }] },
  });
  const resRear = evaluateTyreWearBalance(rearWorn);
  assert.ok(resRear);
  assert.equal(resRear.axle, "trasero");
  assert.match(resRear.advice, /control de tracción/i);

  const balanced = makeSnap({
    player: { wheels: [{ wear: 0.65 }, { wear: 0.66 }, { wear: 0.64 }, { wear: 0.65 }] },
  });
  assert.equal(evaluateTyreWearBalance(balanced), null);
});

test("evaluatePitWindowPreAlert fires ~2 laps before stop with tyre-change recommendation", () => {
  const snap = makeSnap({
    player: { virtualEnergy: 0.14, wheels: [{ wear: 0.52 }, { wear: 0.55 }, { wear: 0.6 }, { wear: 0.61 }] },
    strategy: { samples: 5, avgLapTime: 110, fuelPerLap: 2.5, vePerLap: 0.07, lapsOfFuel: 4.5, lapsOfVe: 2.0, lapsRemaining: 10 },
  });
  const pre = evaluatePitWindowPreAlert(snap);
  assert.ok(pre);
  assert.equal(pre.reason, "energía virtual");
  assert.equal(pre.lapsLeft, 2);
  assert.match(pre.tyreAdvice, /conviene cambiarlas/i);

  const plenty = makeSnap({
    strategy: { samples: 5, avgLapTime: 110, fuelPerLap: 2.5, vePerLap: 0.05, lapsOfFuel: 8, lapsOfVe: 8, lapsRemaining: 10 },
  });
  assert.equal(evaluatePitWindowPreAlert(plenty), null);
});

test("all 4 personalities render multiclass traffic, tyre balance, and pit window phrases cleanly", () => {
  for (const p of ["wec_pro", "motivator", "strategist", "streamer_hype"]) {
    const t2 = pickSpotterPhrase("Trafico Rapido Detras", p, "fallback", { count: 2, classLabel: "Hypercars", eta: 4 });
    const t1 = pickSpotterPhrase("Trafico Rapido Detras", p, "fallback", { count: 1, classLabel: "Hypercar", eta: 3 });
    const deg = pickSpotterPhrase("Degradacion Desequilibrada", p, "fallback", {
      axle: "delantero",
      advice: "retrasa un punto el reparto de frenada",
    });
    const pit = pickSpotterPhrase("Ventana Parada", p, "fallback", {
      laps: "2",
      reason: "energía virtual",
      advice: "gomas al 52 por ciento, conviene cambiarlas",
    });
    for (const line of [t2, t1, deg, pit]) {
      assert.notEqual(line, "fallback");
      assert.doesNotMatch(line, /\{[a-z]+\}/i);
    }
    assert.doesNotMatch(t1, /\b(vienen|llegan|se acercan) 1\b/i);
  }
});

test("evaluateRaceFinishState separates leader checkered flag (phase 8) from player actually crossing the finish line", () => {
  const racing = makeSnap({ session: { kind: "race", phase: 5 }, me: { finishStatus: 0 } });
  assert.equal(evaluateRaceFinishState(racing, racing.vehicles[0]), "running");

  // Leader crossed checkered flag (phase 8), but player has NOT finished yet (finishStatus 0)
  const leaderDone = makeSnap({ session: { kind: "race", phase: 8 }, me: { finishStatus: 0 } });
  assert.equal(evaluateRaceFinishState(leaderDone, leaderDone.vehicles[0]), "leader_finished");

  // Player crosses finish line (finishStatus 1)
  const playerDone = makeSnap({ session: { kind: "race", phase: 8 }, me: { finishStatus: 1 } });
  assert.equal(evaluateRaceFinishState(playerDone, playerDone.vehicles[0]), "player_finished");

  for (const p of ["wec_pro", "motivator", "strategist", "streamer_hype"]) {
    const line = pickSpotterPhrase("Bandera a Cuadros Lider", p, "fallback");
    assert.notEqual(line, "fallback");
    assert.match(line, /líder|cuadros|meta/i);
  }
});

test("pitPrepWizard runs a natural step-by-step pit stop dialog with corrections, readback, and final summary", () => {
  assert.equal(isPitPrepStart("prepara la parada"), true);
  assert.equal(isPitPrepStart("vamos a preparar la parada"), true);
  assert.equal(isPitPrepStart("que tengo en la parada"), false);

  const mockMenu = [
    { "PMC Value": PMC.tires, name: "TIRES:", currentSetting: 0, settings: [{ text: "Sin cambios" }, { text: "Nuevo Blando" }, { text: "Nuevo Medio" }, { text: "Nuevo Mojado" }] },
    { "PMC Value": PMC.tireFL, name: "FL TIRE:", currentSetting: 0, settings: [{ text: "Sin cambios" }, { text: "Nuevo Blando" }, { text: "Nuevo Medio" }, { text: "Nuevo Mojado" }] },
    { "PMC Value": PMC.tireFR, name: "FR TIRE:", currentSetting: 0, settings: [{ text: "Sin cambios" }, { text: "Nuevo Blando" }, { text: "Nuevo Medio" }, { text: "Nuevo Mojado" }] },
    { "PMC Value": PMC.tireRL, name: "RL TIRE:", currentSetting: 0, settings: [{ text: "Sin cambios" }, { text: "Nuevo Blando" }, { text: "Nuevo Medio" }, { text: "Nuevo Mojado" }] },
    { "PMC Value": PMC.tireRR, name: "RR TIRE:", currentSetting: 0, settings: [{ text: "Sin cambios" }, { text: "Nuevo Blando" }, { text: "Nuevo Medio" }, { text: "Nuevo Mojado" }] },
    { "PMC Value": PMC.pressFL, name: "FL PRESS:", currentSetting: 1, settings: [{ text: "139" }, { text: "140" }, { text: "141" }] },
    { "PMC Value": PMC.pressFR, name: "FR PRESS:", currentSetting: 1, settings: [{ text: "139" }, { text: "140" }, { text: "141" }] },
    { "PMC Value": PMC.pressRL, name: "RL PRESS:", currentSetting: 1, settings: [{ text: "139" }, { text: "140" }, { text: "141" }] },
    { "PMC Value": PMC.pressRR, name: "RR PRESS:", currentSetting: 1, settings: [{ text: "139" }, { text: "140" }, { text: "141" }] },
    { "PMC Value": PMC.damage, name: "DAMAGE:", currentSetting: 0, settings: [{ text: "No reparar" }, { text: "Reparar todo" }] },
    { "PMC Value": PMC.virtualEnergy, name: "VIRTUAL ENERGY:", currentSetting: 0, settings: [{ text: "40% 10 Vueltas" }, { text: "60% 15 Vueltas" }, { text: "100% 25 Vueltas" }] },
    { "PMC Value": PMC.replaceBrakes, name: "REPLACE BRAKES:", currentSetting: 0, settings: [{ text: "No" }, { text: "Sí" }] },
  ];

  const snap = makeSnap({ player: { frontCompound: "Soft", virtualEnergy: 0.35 } });
  const session = createPitPrepSession();

  // Start
  const s0 = startPitPrep(session, snap, "wec_pro");
  assert.equal(session.active, true);
  assert.equal(session.step, "tyres");
  assert.match(s0.reply, /neumáticos/i);

  // Step 1: tyres -> medios
  const s1 = stepPitPrep(session, "pon medios", mockMenu, snap, null, "wec_pro");
  assert.ok(s1.changes.length > 0);
  assert.equal(session.step, "pressures");
  assert.match(s1.reply, /presiones/i);

  // Step 2: pressures -> vague "sí" then "sube 1 clic"
  const s2a = stepPitPrep(session, "si", mockMenu, snap, null, "wec_pro");
  assert.equal(session.step, "pressures");
  assert.match(s2a.reply, /subimos o bajamos/i);

  const s2b = stepPitPrep(session, "sube un clic", mockMenu, snap, null, "wec_pro");
  assert.ok(s2b.changes.length > 0);
  assert.equal(session.step, "damage");
  assert.match(s2b.reply, /daños/i);

  // Step 3: damage -> no
  const s3 = stepPitPrep(session, "no", mockMenu, snap, null, "wec_pro");
  assert.equal(session.step, "fuel");
  assert.match(s3.reply, /cuántas vueltas/i);

  // Mid-dialog rectification: while on fuel, change mind about tyres!
  const rect = stepPitPrep(session, "perdon, mejor pon gomas de lluvia", mockMenu, snap, null, "wec_pro");
  assert.equal(session.step, "fuel");
  assert.match(rect.reply, /rectificado/i);
  assert.match(session.summary.tyres, /mojad|lluvia/i);

  // Readback mid-dialog
  const rb = stepPitPrep(session, "que llevamos puesto", mockMenu, snap, null, "wec_pro");
  assert.equal(session.step, "fuel");
  assert.match(rb.reply, /mojad|lluvia/i);

  // Step 4: fuel -> 15 vueltas
  const s4 = stepPitPrep(session, "para 15 vueltas", mockMenu, snap, null, "wec_pro");
  assert.ok(s4.changes.length > 0);
  assert.equal(session.step, "extras");
  assert.match(s4.reply, /cambio más/i);

  // Step 5: extras -> cambia frenos, then nada más
  const s5a = stepPitPrep(session, "cambia frenos", mockMenu, snap, null, "wec_pro");
  assert.equal(session.step, "extras");
  assert.ok(s5a.changes.length > 0);

  const s5b = stepPitPrep(session, "nada mas", mockMenu, snap, 28, "wec_pro");
  assert.equal(session.active, false);
  assert.equal(s5b.finished, true);
  assert.match(s5b.reply, /Parada lista/i);
  assert.match(s5b.reply, /28 segundos/);
});

test("selectAutoFxCondition classifies day, night, and rain from LMU telemetry", () => {
  assert.equal(selectAutoFxCondition(makeSnap({ session: { timeOfDay: 14 * 3600, weather: { raining: 0, avgWetness: 0 } } })), "day");
  assert.equal(selectAutoFxCondition(makeSnap({ session: { timeOfDay: 22 * 3600, weather: { raining: 0, avgWetness: 0 } } })), "night");
  assert.equal(selectAutoFxCondition(makeSnap({ session: { timeOfDay: 4 * 3600, weather: { raining: 0, avgWetness: 0 } } })), "night");
  assert.equal(selectAutoFxCondition(makeSnap({ session: { timeOfDay: 14 * 3600, weather: { raining: 0.25, avgWetness: 0.1 } } })), "rain");
  assert.equal(selectAutoFxCondition(makeSnap({ session: { timeOfDay: 23 * 3600, weather: { raining: 0, avgWetness: 0.25 } } })), "rain");
});




test("detectSlowerClassAhead names the slower class you are catching on the road, in practice too", () => {
  const snap = makeSnap({
    session: { kind: "practice" },
    me: { class: "Hypercar", lapDist: 1000 },
    player: { speed: 70 },
  });
  snap.vehicles.push(
    { id: 20, isPlayer: false, inPits: false, class: "LMGT3", lapDist: 1120, speed: 45 },
    { id: 21, isPlayer: false, inPits: false, class: "LMGT3", lapDist: 1230, speed: 46 },
    { id: 22, isPlayer: false, inPits: false, class: "LMP2", lapDist: 1700, speed: 60 },
  );
  const slow = detectSlowerClassAhead(snap, snap.vehicles[0]);
  assert.ok(slow);
  assert.equal(slow.classLabel, "dos GT3");
  assert.equal(slow.id, 20);
  assert.ok(slow.etaSec >= 1 && slow.etaSec <= 8);

  // Too far away in time: nothing yet.
  const far = makeSnap({ me: { class: "LMP2", lapDist: 1000 }, player: { speed: 60 } });
  far.vehicles.push({ id: 30, isPlayer: false, inPits: false, class: "LMP3", lapDist: 1400, speed: 55 });
  assert.equal(detectSlowerClassAhead(far, far.vehicles[0]), null);

  // A GT3 has no slower class; private qualifying has ghosts.
  const gt3 = makeSnap({ me: { class: "LMGT3", lapDist: 1000 }, player: { speed: 60 } });
  gt3.vehicles.push({ id: 31, isPlayer: false, inPits: false, class: "LMGT3", lapDist: 1100, speed: 40 });
  assert.equal(detectSlowerClassAhead(gt3, gt3.vehicles[0]), null);
  const qualy = makeSnap({ session: { kind: "qualifying" }, me: { class: "Hypercar", lapDist: 1000 }, player: { speed: 70 } });
  qualy.vehicles.push({ id: 32, isPlayer: false, inPits: false, class: "LMGT3", lapDist: 1150, speed: 45 });
  assert.equal(detectSlowerClassAhead(qualy, qualy.vehicles[0]), null);
});

test("summary in practice compares best laps, not race gaps", () => {
  const snap = makeSnap({ session: { kind: "practice" }, me: { bestLap: 100.5, classPlace: 2, timeBehindNext: 217.3 } });
  snap.vehicles.push({
    ...snap.vehicles[0], id: 40, isPlayer: false, driver: "Kai", classPlace: 1, bestLap: 100.2, timeBehindLeader: 0, lapsBehindLeader: 0,
  });
  const ans = answerIntent("summary", { snap, field: new FieldTracker(), log: new SessionLog(), standing: 0 });
  assert.doesNotMatch(ans, /minuto|217|3:37/);
  assert.match(ans, /Kai/);
});

test("track limits: \"one more and it is a penalty\" only when it is true", () => {
  const tl = (steps) => trackLimitsMargin({ trackLimitsSteps: steps, trackLimitsStepsPerPenalty: 20, trackLimitsStepsPerPoint: 4 });
  assert.deepEqual(tl(4), { have: 1, max: 5, left: 4 });
  const first = trackLimitsWarningPhrase(tl(4), () => 0);
  assert.match(first, /quedan cuatro/);
  assert.doesNotMatch(first, /uno más|siguiente es sanción|último/i);
  assert.equal(isLastTrackLimitsWarning(tl(12)), false, "2 left");
  assert.match(trackLimitsWarningPhrase(tl(13), () => 0), /margen para uno más/, "1.75 left: one full warning still fits");
  assert.equal(isLastTrackLimitsWarning(tl(16)), true, "1 left");
  assert.match(trackLimitsWarningPhrase(tl(16), () => 0), /Último aviso/);
  assert.equal(trackLimitsMargin({ trackLimitsSteps: 3, trackLimitsStepsPerPenalty: 0, trackLimitsStepsPerPoint: 4 }), null);
  assert.doesNotMatch(trackLimitsWarningPhrase(null, () => 0), /uno más|último/i);
});

test("«¿me da tiempo a otra vuelta?»: the lap being driven still counts when the clock ends", () => {
  const ask = (timeRemaining) =>
    answerIntent("lap_chance", { snap: makeSnap({ session: { kind: "qualifying", timeRemaining }, me: { lapDist: 500 } }), field: new FieldTracker(), log: new SessionLog(), standing: 0 });
  assert.match(ask(60), /última vuelta/); // the clock ends before the line
  assert.match(ask(110), /Justo/); // crosses with a few seconds left
  assert.match(ask(1200), /Sí, te da para \d+ vueltas más/);
});

test("qualifying: the gap to the leader is the gap to pole, by best lap", () => {
  const snap = makeSnap({ session: { kind: "qualifying" }, me: { bestLap: 100.5, classPlace: 2 } });
  snap.vehicles.push({ ...snap.vehicles[0], id: 40, isPlayer: false, driver: "Kai", classPlace: 1, bestLap: 100.2 });
  const ans = answerIntent("gap_leader", { snap, field: new FieldTracker(), log: new SessionLog(), standing: 0 });
  assert.match(ans, /pole la tiene Kai, 0 coma 3 mejor/);
  assert.match(answerIntent("race_left", { snap, field: new FieldTracker(), log: new SessionLog(), standing: 0 }), /de clasificación/);
  assert.match(answerIntent("pit_when", { snap, field: new FieldTracker(), log: new SessionLog(), standing: 0 }), /no hay estrategia de parada/);
});
