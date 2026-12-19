import assert from "node:assert/strict";
import { test } from "node:test";

// The Stream Deck plugin (streamdeck/com.mdt.hud.sdPlugin): what its keys show and send.
const { METRICS, metricFace, elecFace, lapText, clockText, signed } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/metrics.mjs");
const { keySvg, svgDataUrl, COLORS } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/keyImage.mjs");
const { FEELINGS, QUESTIONS, PIT_ROWS } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/presets.mjs");
const { readFeeling } = await import("../src/lib/setupAdvisor.ts");
const { PMC } = await import("../src/lib/pitVoice.ts");

const wheel = (t, brake, wear = 0.8) => ({ surfaceTemp: [t, t, t], optimalTemp: 85, pressure: 172.4, wear, brakeTemp: brake });

/** A race lap 20 of 40 in a GT3, as /__deck/state sends it (only the player among the cars). */
function snap(over = {}) {
  return {
    session: { kind: "race", maxLaps: 40, timeRemaining: 1800 },
    player: {
      vehicleClass: "LMGT3",
      fuel: 30,
      virtualEnergy: 0,
      gapAhead: 0.8,
      gapBehind: 2.35,
      deltaBest: 0.4,
      waterTemp: 95,
      oilTemp: 110,
      tc: 4,
      tcMax: 10,
      abs: 6,
      absMax: 10,
      motorMap: 1,
      motorMapMax: 3,
      brakeBiasFront: 0.545,
      speed: 50,
      gear: 5,
      wheels: [wheel(84, 500), wheel(105, 800), wheel(60, 200), wheel(88, 600, 0.25)],
      ...over.player,
    },
    vehicles: [{ isPlayer: true, place: 5, classPlace: 2, class: "LMGT3", totalLaps: 20 }],
    timing: { lastLapTime: 101.234, lastLapValid: true, personalBest: 100.5, deltaPb: -0.21, predictedLap: 100.3, stintLaps: 7, stintTime: 710 },
    strategy: { fuelPerLap: 2.5, lapsOfFuel: 12, lapsRemaining: 20, fuelToFinish: 50, vePerLap: 0, lapsOfVe: 0, veToFinish: 0 },
    ...over,
  };
}

test("formatos de tiempo", () => {
  assert.equal(lapText(83.456), "1:23.456");
  assert.equal(lapText(65.04, true), "1:05.0");
  assert.equal(lapText(0), "—");
  assert.equal(clockText(4521), "1:15:21");
  assert.equal(clockText(754), "12:34");
  assert.equal(signed(-0.214), "-0,21");
  assert.equal(signed(0.35), "+0,35");
});

test("cada dato se calcula sin fallar, con y sin datos del juego", () => {
  for (const id of Object.keys(METRICS)) {
    const live = metricFace(id, snap());
    assert.ok(live.label, id);
    assert.ok(live.value != null || live.cells || live.lines, id);
    const none = metricFace(id, null);
    assert.equal(none.value, "—", id);
    // A car with no data at all (just out of the garage) does not break a key either.
    metricFace(id, { session: {}, player: { wheels: [{}, {}, {}, {}] }, vehicles: [], timing: {}, strategy: {} });
  }
});

test("combustible: vueltas, consumo y color según lo que falta de carrera", () => {
  const f = metricFace("fuel_laps", snap());
  assert.equal(f.value, "12,0");
  assert.equal(f.label, "COMBUST. 30 L");
  assert.equal(f.color, COLORS.red); // 12 laps of fuel, 20 to go
  const enough = metricFace("fuel_laps", snap({ strategy: { fuelPerLap: 2.5, lapsOfFuel: 25, lapsRemaining: 20 } }));
  assert.equal(enough.color, COLORS.green);
  // Fuel to add: 50 L needed, 30 in the tank.
  assert.equal(metricFace("fuel_to_add", snap()).value, "+20 L");
});

test("energía virtual cuando el coche la usa", () => {
  const s = snap({
    player: { virtualEnergy: 0.62 },
    strategy: { fuelPerLap: 2.5, vePerLap: 0.045, lapsOfVe: 13.8, lapsRemaining: 12, veToFinish: 0.5 },
  });
  const e = metricFace("energy_laps", s);
  assert.equal(e.value, "13,8");
  assert.equal(e.label, "ENERGÍA 62%");
  assert.equal(metricFace("fuel_to_add", s).value, "LLEGAS");
});

test("posición en clase, distancias, delta y vueltas", () => {
  const p = metricFace("position", snap());
  assert.equal(p.value, "P2");
  assert.match(p.sub, /P5 general/);
  assert.equal(metricFace("gap_ahead", snap()).value, "0,8");
  assert.equal(metricFace("gap_behind", snap()).value, "2,4");
  const d = metricFace("delta", snap());
  assert.equal(d.value, "-0,21");
  assert.equal(d.color, COLORS.green);
  assert.equal(metricFace("session_left", snap()).value, "20");
  assert.equal(metricFace("last_lap", snap()).value, "1:41.234");
  assert.equal(metricFace("speed", snap()).value, "180");
});

test("ruedas: colores de temperatura de gomas y frenos, y desgaste", () => {
  const t = metricFace("tyre_temps", snap()).cells;
  assert.deepEqual(
    t.map((c) => c.color),
    [COLORS.green, COLORS.red, COLORS.blue, COLORS.green],
  );
  // GT3 brakes: 250–750 °C.
  const b = metricFace("brake_temps", snap()).cells;
  assert.equal(b[1].color, COLORS.red);
  assert.equal(b[2].color, COLORS.blue);
  const w = metricFace("tyre_wear", snap()).cells;
  assert.equal(w[3].text, "25");
  assert.equal(w[3].color, COLORS.red);
});

test("electrónica: valor actual en la tecla", () => {
  assert.equal(elecFace("tc", 1, snap()).value, "4");
  assert.equal(elecFace("bias", -1, snap()).value, "54,5");
  assert.equal(elecFace("tc", 1, null).value, "—");
});

test("las sensaciones las entiende el asesor de setup, con la fase de la curva", () => {
  for (const [id, [, , text]] of Object.entries(FEELINGS)) {
    const f = readFeeling(text);
    assert.ok(f.symptom, `${id}: «${text}» sin síntoma`);
    if (/entrada|salida|medio|acelerar|frenar/.test(text)) assert.ok(f.phase, `${id}: «${text}» sin fase`);
  }
  assert.equal(readFeeling(FEELINGS.over_exit_slow[2]).symptom, "oversteer");
  assert.equal(readFeeling(FEELINGS.under_mid_fast[2]).speed, "fast");
  assert.equal(readFeeling(FEELINGS.braking[2]).symptom, "braking");
});

test("las preguntas no son sensaciones (no van al asesor por error)", () => {
  for (const [id, [, , text]] of Object.entries(QUESTIONS)) {
    assert.equal(readFeeling(text).symptom, null, id);
  }
});

test("filas de boxes: los mismos identificadores que el menú de la app", () => {
  assert.ok(PIT_ROWS[PMC.fuel] && PIT_ROWS[PMC.virtualEnergy] && PIT_ROWS[PMC.tires] && PIT_ROWS[PMC.damage] && PIT_ROWS[PMC.replaceBrakes]);
});

test("la imagen de la tecla es un SVG válido y escapa el texto", () => {
  const svg = keySvg({ label: "A<B", value: "1 & 2", sub: "x" });
  assert.match(svg, /^<svg [^>]*width="144"/);
  assert.match(svg, /A&lt;B/);
  assert.match(svg, /1 &amp; 2/);
  assert.match(svgDataUrl(svg), /^data:image\/svg\+xml;charset=utf8,%3Csvg/);
});

const { FlagTracker, BLINK_MS, WAVE_STEP_MS } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/flags.mjs");
const { greenSvg, lightSvg, segmentSvg, shiftSvg } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/keyImage.mjs");
const { INTROS, DEFAULT_INTRO, pageWipe } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/intro.mjs");
const { PAGES, PageChooser, contextOf, slotOf, A, TABS, TAB_OF, PANEL_KEYS, MENU_OF } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/pages.mjs");
const { deltaBarPiece, shiftPiece, raceBarPiece } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/metrics.mjs");

/** A race snapshot in phase `phase` with the player in sector 2. */
function race(phase, over = {}) {
  const s = snap();
  s.session = { kind: "race", phase, yellowFlagState: 0, sectorYellow: [false, false, false], startLight: 0, numRedLights: 5, ...over.session };
  s.vehicles = [{ isPlayer: true, place: 3, sector: 2, inPits: false, flag: 0, numPenalties: 0, finishStatus: 0, ...over.me }];
  s.player = { ...s.player, trackLimitsSteps: 0, trackLimitsStepsPerPoint: 1, trackLimitsStepsPerPenalty: 4, ...over.player };
  return s;
}

test("banderas: prioridad como el widget del HUD", () => {
  const f = new FlagTracker();
  assert.equal(f.update(race(5), 0).main, null);
  assert.equal(f.update(race(5, { session: { sectorYellow: [false, true, false] } }), 100).main.id, "yellow-2");
  // A yellow in another sector is not the driver's.
  assert.equal(new FlagTracker().update(race(5, { session: { sectorYellow: [true, false, false] } }), 0).main, null);
  assert.equal(f.update(race(6), 200).main.id, "fcy");
  assert.equal(f.update(race(5, { me: { flag: 6 } }), 300).main.id, "blue");
  assert.equal(f.update(race(7), 400).main.color, "red");
  assert.equal(f.update(race(8), 500).main.color, "chequered");
  assert.equal(f.update(race(5, { me: { finishStatus: 3 } }), 600).main.color, "black");
});

test("banderas: verde 3,5 s después de una amarilla", () => {
  const f = new FlagTracker();
  f.update(race(6), 0);
  assert.equal(f.update(race(5), 1000).main.color, "green");
  assert.equal(f.update(race(5), 4600).main, null);
});

test("sanción, daños y límites de pista van a la tecla «Bandera», sin pintar todas", () => {
  const f = new FlagTracker();
  f.update(race(5), 0);
  const v = f.update(race(5, { me: { numPenalties: 1 }, player: { trackLimitsSteps: 2, overheating: true } }), 100);
  assert.equal(v.main, null);
  assert.deepEqual(
    v.notes.map((n) => n.id),
    ["penalty", "damage", "limits"],
  );
});

test("salida parada: semáforo y luego salida; lanzada (3 → 5): solo salida", () => {
  const f = new FlagTracker();
  f.update(race(3), 0);
  assert.deepEqual(f.update(race(4, { session: { startLight: 3 } }), 100).lights, { lit: 3, total: 5 });
  f.update(race(5), 200);
  assert.equal(f.startAt, 200);
  const r = new FlagTracker();
  r.update(race(3), 0);
  assert.equal(r.update(race(5), 50).lights, null);
  assert.equal(r.startAt, 50);
  // A green flag in practice is no start.
  const p = new FlagTracker();
  p.update({ ...race(3), session: { ...race(3).session, kind: "practice" } }, 0);
  p.update({ ...race(5), session: { ...race(5).session, kind: "practice" } }, 10);
  assert.equal(p.startAt, 0);
});

test("la bandera llega en ola por columnas y la amarilla parpadea con la cara de la tecla", () => {
  const f = new FlagTracker();
  f.update(race(6), 1000);
  assert.ok(f.paint(0, 1000));
  assert.equal(f.paint(4, 1000), null); // the wave has not reached column 4 yet
  assert.ok(f.paint(4, 1000 + 4 * WAVE_STEP_MS));
  assert.equal(f.paint(0, 1000 + BLINK_MS), null); // blink: the key's own face
  assert.ok(f.paint(0, 1000 + 2 * BLINK_MS));
});

test("sobre una bandera no se pierde nada: texto en negro o blanco y el color de estado pasa al marco", () => {
  const face = { accent: "#19d3ff", label: "COMBUST.", value: "12,0", color: COLORS.red };
  const yellow = keySvg(face, { color: "yellow" });
  assert.match(yellow, />12,0</);
  assert.match(yellow, /fill="#000000"[^>]*>12,0</);
  assert.match(yellow, /stroke="#e74c3c" stroke-width="4"/); // the red «not enough» on the frame
  // On a red flag a red frame would vanish: it turns white.
  assert.match(keySvg(face, { color: "red" }), /stroke="#ffffff" stroke-width="4"/);
});

test("animaciones de inicio: todas en azul MDT, terminan y devuelven cada tecla", () => {
  const logo = () => "data:image/png;base64,AAAA";
  assert.ok(INTROS[DEFAULT_INTRO]);
  for (const [id, it] of Object.entries(INTROS)) {
    for (let c = 0; c < 5; c++) for (let r = 0; r < 3; r++) assert.equal(it.frame(it.ms + 1, c, r, 5, 3, logo), null, `${id} ${c},${r}`);
    if (it.ms === 0) continue;
    const mid = [...Array(15)].map((_, i) => it.frame(it.ms * 0.4, i % 5, Math.floor(i / 5), 5, 3, logo)).filter(Boolean).join("");
    assert.ok(mid.length > 0, id);
    assert.doesNotMatch(mid, /#e10600/, `${id} sin rojo`);
  }
  assert.match(INTROS.toro.frame(1500, 2, 1, 5, 3, logo), /xlink:href="data:image\/png/);
  assert.match(INTROS.letras.frame(1500, 2, 1, 5, 3, logo), />D</);
  assert.equal(pageWipe(0, 3), "old");
  assert.equal(pageWipe(1000, 3), null);
  assert.match(greenSvg(800, 0, 1, 5, 3), />V</);
  assert.equal(greenSvg(3000, 0, 0, 5, 3), null);
  assert.match(lightSvg("red"), /#e3101f/);
  assert.doesNotMatch(lightSvg("off"), /#e3101f/);
});

test("páginas automáticas: el momento sale del snapshot", () => {
  assert.equal(contextOf(null), "home");
  assert.equal(contextOf(race(5, { me: { inGarage: true } })), "setup");
  assert.equal(contextOf(race(5, { me: { inPits: true } })), "pits");
  assert.equal(contextOf(race(3)), "start");
  assert.equal(contextOf(race(5)), "race");
  const q = race(5);
  q.session.kind = "qualifying";
  assert.equal(contextOf(q), "qualy");
  q.session.kind = "practice";
  assert.equal(contextOf(q), "practice");
});

test("la fila de abajo es siempre VOLVER y las 4 pestañas; arriba 10 teclas por página", () => {
  const known = new Set([...Object.values(A), ...PANEL_KEYS]);
  for (const [id, page] of Object.entries(PAGES)) {
    assert.equal(page.keys.length, 2, id);
    for (const row of page.keys) assert.equal(row.length, 5, id);
    for (const row of page.keys) for (const slot of row) assert.ok(known.has(slot.action), `${id}: ${slot.action}`);
    if (id !== "home") assert.ok(page.keys.flat().some((k) => k.action === A.talk), `${id} sin HABLAR`);
    assert.equal(slotOf(id, 0, 2).action, "back", id);
    assert.deepEqual(
      [1, 2, 3, 4].map((c) => slotOf(id, c, 2).settings.tab),
      Object.keys(TABS),
    );
    assert.ok(id === "home" || TAB_OF[id], `${id} sin pestaña`);
  }
  assert.equal(slotOf("race", 7, 0), null); // a bigger deck: keys beyond 5×3 stay empty
});

test("gomas: una tecla por rueda y por freno, en el sitio de cada rueda", () => {
  const p = PAGES.tyres.keys.map((r) => r.map((k) => k.settings.metric ?? k.action));
  assert.deepEqual(p[0].slice(0, 4), ["wheel_fl", "wheel_fr", "brake_fl", "brake_fr"]);
  assert.deepEqual(p[1].slice(0, 4), ["wheel_rl", "wheel_rr", "brake_rl", "brake_rr"]);
  const f = metricFace("wheel_rr", snap());
  assert.equal(f.value, "88°");
  assert.match(f.sub, /172 kPa · 25%/);
  assert.equal(f.badge, "tyre");
});

test("páginas: siguen el momento sin saltar por un parpadeo; una pestaña manda hasta el siguiente cambio", () => {
  const p = new PageChooser(1200);
  assert.equal(p.update(race(5), 0).page, "race"); // from no session, at once
  const pit = race(5, { me: { inPits: true } });
  assert.equal(p.update(pit, 100).page, "race");
  assert.equal(p.update(race(5), 400).page, "race"); // back on track before 1.2 s: no change
  p.update(pit, 500);
  assert.deepEqual(p.update(pit, 1800), { page: "pits", changed: true });
  assert.equal(p.pick("tyres", pit, 2000).page, "tyres");
  assert.equal(p.update(pit, 3000).page, "tyres"); // same moment: the tab stays
  p.update(race(5), 3100);
  assert.equal(p.update(race(5), 4400).page, "race"); // the moment changed: follows it again
  assert.equal(p.pick("car", race(5), 5000).page, "car");
  assert.equal(p.pick("car", race(5), 5100).page, "setup"); // COCHE again: setup
  const q = race(5);
  q.session.kind = "qualifying";
  assert.equal(p.pick("race", q, 6000).page, "qualy"); // CARRERA opens this session's driving page
});

test("fila de carrera: luces de RPM de fondo y barra de delta encima, a la vez", () => {
  const s = { player: { rpm: 9000, maxRpm: 10000, gear: 4 }, timing: { deltaPb: 0.3, personalBest: 90 } };
  const left = raceBarPiece(0, 5, s);
  assert.equal(left.led, COLORS.green);
  assert.equal(left.fraction, 0);
  const right = raceBarPiece(3, 5, s);
  assert.equal(right.color, COLORS.red);
  assert.ok(right.fraction > 0);
  const mid = raceBarPiece(2, 5, s);
  assert.equal(mid.face.value, "+0,30");
  assert.equal(mid.face.sub, "marcha 4");
});

test("barra de delta: verde a la izquierda si vas más rápido, roja a la derecha si no", () => {
  const s = (d) => ({ timing: { deltaPb: d, personalBest: 90 } });
  assert.equal(deltaBarPiece(2, 5, s(-0.3)).face.value, "-0,30");
  assert.equal(deltaBarPiece(1, 5, s(-0.3)).fraction, 1);
  assert.ok(Math.abs(deltaBarPiece(0, 5, s(-0.3)).fraction - 0.2) < 1e-9);
  assert.equal(deltaBarPiece(1, 5, s(-0.3)).color, COLORS.green);
  assert.equal(deltaBarPiece(3, 5, s(-0.3)).fraction, 0);
  assert.equal(deltaBarPiece(3, 5, s(0.1)).color, COLORS.red);
  assert.match(segmentSvg(0.5, COLORS.green, "right"), /#2ecc71/);
});

test("luces de cambio: se encienden por orden y parpadean en azul MDT al cortar", () => {
  const s = (rpm, gear = 4) => ({ player: { rpm, maxRpm: 10000, gear } });
  assert.equal(shiftPiece(0, 5, s(7000)).color, null);
  assert.equal(shiftPiece(0, 5, s(8100)).color, COLORS.green);
  assert.equal(shiftPiece(4, 5, s(8100)).color, null);
  assert.equal(shiftPiece(4, 5, s(9750)).color, COLORS.red);
  assert.equal(shiftPiece(2, 5, s(9000)).gear, "4");
  assert.equal(shiftPiece(1, 5, s(9900), 0).color, "#2287ec");
  assert.equal(shiftPiece(1, 5, s(9900), 90).color, null);
  assert.match(shiftSvg("#2287ec", "N"), />N</);
});

test("rival keys: class car ahead and behind, gap and last-lap trend", async () => {
  const { METRIC_PRESS, classRival, shortName } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/metrics.mjs");
  const car = (over) => ({ isPlayer: false, class: "LMGT3", lapsBehindLeader: 0, timeBehindLeader: 0, bestLap: 100, lastLap: 100, ...over });
  const s = {
    session: { kind: "race" },
    strategy: { avgLapTime: 100 },
    vehicles: [
      car({ classPlace: 2, driver: "Lucas García", timeBehindLeader: 10, lastLap: 100.5 }),
      car({ isPlayer: true, classPlace: 3, timeBehindLeader: 11.4, lastLap: 100.2 }),
      car({ classPlace: 4, driver: "Ana Pérez", timeBehindLeader: 11.9, lastLap: 99.8 }),
    ],
  };
  assert.equal(shortName("Lucas García"), "GARCÍA");
  const a = metricFace("rival_ahead", s);
  assert.equal(a.label, "P2 GARCÍA");
  assert.equal(a.value, "1,4");
  assert.equal(a.sub, "▲ 0,3");
  assert.equal(a.color, COLORS.green);
  const b = metricFace("rival_behind", s);
  assert.equal(b.value, "0,5");
  assert.equal(b.sub, "▼ 0,4");
  assert.equal(b.color, COLORS.red);
  // A lapped rival shows laps; the class leader has nobody ahead.
  s.vehicles[2] = car({ classPlace: 4, driver: "Ana Pérez", lapsBehindLeader: 1, timeBehindLeader: 20 });
  assert.equal(classRival(s, false).laps, 1);
  assert.equal(metricFace("rival_behind", s).value, "1 V");
  s.vehicles[1].classPlace = 1;
  assert.equal(metricFace("rival_ahead", s).value, "LÍDER");
  // Qualifying: best-lap difference.
  const q = { session: { kind: "qualifying" }, strategy: {}, vehicles: [car({ classPlace: 1, driver: "X Y", bestLap: 99.65 }), car({ isPlayer: true, classPlace: 2 })] };
  assert.equal(metricFace("rival_ahead", q).value, "0,3");
  assert.equal(METRIC_PRESS.rival_ahead.action, "ask");
});

test("refuel key: litres or energy to the end with the margin, pressed loads it", async () => {
  const { METRIC_PRESS, refuelNeed } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/metrics.mjs");
  const base = (over = {}) => ({
    session: { kind: "race", trackLength: 5000 },
    player: { lapDist: 2500, fuel: 30, fuelCapacity: 100, virtualEnergy: 0 },
    strategy: { lapsRemaining: 10.5, fuelPerLap: 3, lapsOfFuel: 10, vePerLap: 0 },
    deckFuelMargin: 1,
    ...over,
  });
  // 10 laps after this one + 1 of margin = 11 × 3 = 33 L.
  assert.deepEqual(refuelNeed(base()).value, 33);
  const f = metricFace("refuel", base());
  assert.equal(f.value, "33 L");
  assert.equal(f.sub, "10V +1");
  assert.equal(f.color, COLORS.yellow);
  const ve = base({ player: { lapDist: 2500, fuel: 30, virtualEnergy: 0.5 }, strategy: { lapsRemaining: 10.5, fuelPerLap: 3, vePerLap: 0.052, lapsOfVe: 9.6 } });
  assert.equal(metricFace("refuel", ve).value, "58%");
  assert.equal(metricFace("refuel", base({ strategy: { lapsRemaining: 10.5 } })).value, "—");
  assert.equal(METRIC_PRESS.refuel.action, "energy_finish");
});

// ── BOXES and COCHE as menus: enter the function, add or take away ──

const B = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/boxes.mjs");

/** A pit menu as LMU sends it: energy, four wheels and «all four», damage and brakes. */
function pitMenu({ ve = "60% 20 Vueltas", wheels = [1, 1, 1, 1] } = {}) {
  const opts = (texts) => texts.map((text) => ({ text }));
  const tyre = ["Sin cambio", "Nuevo Blando", "Nuevo Medio", "Usado Medio", "Nuevo Duro", "Nuevo Mojado"];
  const veOpts = ["INVALID", ...Array.from({ length: 101 }, (_, i) => `${i}% ${Math.round(i / 3)} Vueltas`)];
  return [
    { "PMC Value": 1, currentSetting: 0, settings: opts(["INVALID"]) },
    { "PMC Value": 6, currentSetting: veOpts.indexOf(ve), settings: opts(veOpts) },
    { "PMC Value": 8, currentSetting: 0, settings: opts(["Sin cambio", ...tyre.slice(1), "Mixed Tires"]) },
    ...[13, 14, 15, 16].map((p, i) => ({ "PMC Value": p, currentSetting: wheels[i], settings: opts(tyre) })),
    { "PMC Value": 2, currentSetting: 0, settings: opts(["No", "Reparar todo"]) },
    { "PMC Value": 35, currentSetting: 0, settings: opts(["No", "Sí"]) },
  ];
}

test("BOXES is a menu: each function opens its page, «‹ BOXES» goes back", () => {
  const top = PAGES.pits.keys[0].map((k) => k.action === "open" ? k.settings.sub : k.settings.metric ?? k.settings.row);
  assert.deepEqual(top.slice(0, 2), ["fuel", "tyres"]);
  const p = new PageChooser();
  const pit = race(5, { me: { inPits: true } });
  p.update(pit, 0);
  p.update(pit, 1300);
  assert.equal(p.page, "pits");
  assert.equal(p.open("fuel", null, 2000).page, "fuel");
  assert.equal(p.update(pit, 2500).page, "fuel"); // stays while in the pit lane
  assert.equal(TAB_OF.fuel, "pits");
  assert.equal(p.up(null, 3000).page, "pits");
  assert.equal(p.open("tyres", null, 3100).page, "tyreset");
  assert.equal(p.pick("pits", pit, 3200).page, "pits"); // the BOXES tab also goes back
  for (const page of Object.keys(MENU_OF)) assert.ok(PAGES[page].keys.flat().some((k) => k.action === "up"), page);
});

test("fuel page: −10 −1 value +1 +10 on energy when the car has it", () => {
  const menu = pitMenu();
  const row = PAGES.fuel.keys[0];
  assert.deepEqual(row.map((k) => k.settings.step), ["-10", "-1", "1", "1", "10"]);
  assert.equal(B.fuelPmc(menu), 6);
  assert.deepEqual(B.pitFace(row[2].settings, menu), { label: "ENERGÍA", badge: "battery", value: "60%", sub: "20 V", subColor: COLORS.text, bigSub: true });
  assert.equal(B.pitFace(row[0].settings, menu).value, "−10");
  assert.equal(B.pitFace(row[0].settings, menu).sub, "% energía");
  const e = B.entryOf(menu, 6);
  assert.equal(B.optText(e, B.stepTarget(e, -10)), "50% 17 Vueltas");
  e.currentSetting = 3; // 2%: −10 stops at 0%, never on INVALID
  assert.equal(B.optText(e, B.stepTarget(e, -10)), "0% 0 Vueltas");
  assert.deepEqual(B.fuelOption("40.0 L (12 laps)"), { value: "40 L", laps: "12 V" });
  const m = B.boxMenuFace("fuel", pitMenu());
  assert.equal(m.value, "60%");
  assert.equal(m.more, true);
});

test("tyre page: a compound per wheel or no change; damage and brakes toggle", () => {
  const menu = pitMenu({ wheels: [2, 2, 0, 0] });
  assert.deepEqual(B.tyresSummary(menu).lines.map((l) => l.text), ["DEL MEDIO", "TRAS IGUAL"]);
  const fl = B.wheelFace(13, menu);
  assert.equal(fl.value, "MEDIO");
  assert.equal(fl.sub, "nuevo");
  assert.equal(B.wheelFace(15, menu).value, "SIN CAMBIO");
  // A press goes to the next compound, round the list.
  const e = B.entryOf(menu, 16);
  e.currentSetting = 5;
  assert.equal(B.cycleTarget(e), 0);
  // «LAS 4» never stops on «Mixed Tires».
  const all = B.entryOf(menu, 8);
  all.currentSetting = 5;
  assert.equal(B.cycleTarget(all), 0);
  assert.equal(B.tyreOptionIndex(all, null), 0);
  assert.equal(B.keepFace(pitMenu({ wheels: [0, 0, 0, 0] })).border, COLORS.green);
  assert.equal(B.cycleTarget(B.entryOf(menu, 2)), 1);
  assert.equal(B.pitFace({ row: "2", step: "cycle" }, menu).value, "NO");
  assert.deepEqual(B.pitFace({ row: "5", step: "cycle", hide: "1" }, menu).lines, []); // no driver change: empty key
});

test("tyre advice: by wear to the end, track temperature and rain; one press loads it", () => {
  const s = snap();
  s.session.weather = { trackTemp: 30, raining: 0, avgWetness: 0 };
  s.player.frontCompound = "Medium";
  s.strategy = { ...s.strategy, lapsRemaining: 20, tyreSamples: 5, tyreWearPerLap: [0.01, 0.01, 0.03, 0.03] };
  s.player.wheels = [wheel(85, 500, 0.8), wheel(85, 500, 0.8), wheel(85, 500, 0.6), wheel(85, 500, 0.6)];
  const menu = pitMenu({ wheels: [0, 0, 0, 0] });
  const a = B.adviseTyres(s, menu);
  assert.deepEqual(a.wheels, [null, null, "medium", "medium"]); // the rears do not last
  assert.equal(a.sub, "traseras");
  assert.deepEqual(B.adviceChanges(a, menu), [[15, 2], [16, 2]]);
  // Hot track, long stint: hard. Cold, short: soft.
  assert.equal(B.dryCompound(42, 10), "hard");
  assert.equal(B.dryCompound(18, 8), "soft");
  assert.equal(B.dryCompound(18, 8, ["medium", "hard"]), "medium");
  // Wet track on slicks: four wets.
  s.session.weather = { trackTemp: 20, raining: 0.5, avgWetness: 0.35 };
  assert.deepEqual(B.adviseTyres(s, menu).wheels, ["wet", "wet", "wet", "wet"]);
  // Everything lasts: no change, and once loaded the key says so.
  s.session.weather = { trackTemp: 30, raining: 0, avgWetness: 0 };
  s.strategy.tyreWearPerLap = [0.005, 0.005, 0.005, 0.005];
  assert.equal(B.adviseTyres(s, menu).value, "SIN CAMBIO");
  assert.equal(B.adviceFace(s, menu).label, "PUESTO ✓");
});

test("COCHE is a menu too: each setting opens − value + ", () => {
  assert.ok(PAGES.car.keys.flat().filter((k) => k.action === "open" && k.settings.sub === "elec").length >= 5);
  const p = new PageChooser();
  p.open("elec", { elec: "abs" }, 0);
  assert.equal(p.page, "elec");
  const minus = slotOf("elec", 1, 0, p.param);
  assert.deepEqual(minus.settings, { elec: "abs", delta: "-1", view: "big" });
  assert.equal(slotOf("elec", 2, 0, p.param).settings.elec, "abs");
  assert.equal(elecFace("abs", -1, snap(), "big").value, "▼");
  assert.equal(elecFace("abs", 1, snap(), "value").value, "6");
  const menu = elecFace("tc", 1, snap(), "menu");
  assert.equal(menu.value, "4");
  assert.equal(menu.more, true);
  assert.equal(elecFace("tcCut", 1, snap({ player: { tcMax: 0 } }), "menu").sub, "no tiene");
  assert.equal(p.pick("car", null, 100).page, "car"); // COCHE from a setting: back to the menu
});

test("warnings blink: car behind within a second, and time to stop", () => {
  const car = (over) => ({ isPlayer: false, class: "LMGT3", lapsBehindLeader: 0, timeBehindLeader: 0, lastLap: 100, ...over });
  const s = snap({ vehicles: [car({ isPlayer: true, classPlace: 2, timeBehindLeader: 5 }), car({ classPlace: 3, driver: "Ana Pérez", timeBehindLeader: 5.6 })] });
  assert.equal(METRICS.rival_behind[1](s).alert, COLORS.red);
  s.vehicles[1].timeBehindLeader = 7;
  assert.equal(METRICS.rival_behind[1](s).alert, null);
  // 1 lap of fuel with 20 to go: box this lap.
  const due = snap({ strategy: { fuelPerLap: 2.5, lapsOfFuel: 1, lapsRemaining: 20 } });
  assert.equal(B.pitDue(due), "now");
  assert.equal(METRICS.fuel_laps[1](due).alert, COLORS.red);
  assert.equal(METRICS.fuel_laps[1](due).sub, "¡BOX YA!");
  assert.equal(B.pitDue(snap({ strategy: { fuelPerLap: 2.5, lapsOfFuel: 2, lapsRemaining: 20 } })), "soon");
  assert.equal(B.pitDue(snap()), null); // 12 laps of fuel: not yet
  assert.equal(B.pitDue(snap({ strategy: { fuelPerLap: 2.5, lapsOfFuel: 1, lapsRemaining: 0.8 } })), null); // it reaches the end
  const on = keySvg({ value: "1,0", alert: COLORS.red, alertOn: true });
  const off = keySvg({ value: "1,0", alert: COLORS.red, alertOn: false });
  assert.notEqual(on, off);
  assert.match(on, /stroke-width="10"/);
});

// ── Parada lista, lluvia y daños ──

test("damage key: blinks while the car is damaged and the stop does not repair it; a press repairs", () => {
  const menu = pitMenu();
  const s = snap({ player: { damage: { aero: 0.02, suspension: [0, 0.4, 0, 0] } } });
  const face = B.pitFace({ row: "2", step: "cycle", hide: "1" }, menu, s);
  assert.equal(face.value, "40%");
  assert.equal(face.alert, COLORS.red);
  assert.match(face.sub, /suspensión: sin reparar/);
  assert.equal(B.repairSet(menu), false);
  assert.equal(B.repairTarget(menu), 1);
  B.entryOf(menu, 2).currentSetting = 1;
  const fixed = B.pitFace({ row: "2", step: "cycle" }, menu, s);
  assert.equal(fixed.value, "REPARA");
  assert.equal(fixed.alert, undefined);
  assert.equal(fixed.border, COLORS.green);
  // No damage: the plain row, as before.
  assert.equal(B.pitFace({ row: "2", step: "cycle" }, pitMenu(), snap()).value, "NO");
  // LMU in English: «Do not repair» repairs nothing.
  const en = [{ "PMC Value": 2, currentSetting: 0, settings: [{ text: "Do not repair" }, { text: "Bodywork" }, { text: "Repair all" }] }];
  assert.equal(B.repairSet(en), false);
  assert.equal(B.repairTarget(en), 2);
});

test("rain key: wet track, trend over the minutes and the call to change tyres", async () => {
  const { RainTrend } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/metrics.mjs");
  const at = (wet, rain, compound = "Medium") => {
    const s = snap();
    s.session.weather = { trackTemp: 20, raining: rain, avgWetness: wet };
    s.player.frontCompound = compound;
    return s;
  };
  assert.equal(metricFace("rain", at(0, 0)).value, "SECA");
  assert.equal(metricFace("rain", at(0, 0)).label, "NO LLUEVE");
  // Getting wetter over two minutes.
  const t = new RainTrend();
  for (let i = 0; i <= 24; i++) t.add(at(0.05 + i * 0.004, 0.3), i * 5000);
  const f = metricFace("rain", at(0.15, 0.3), { rain: t });
  assert.equal(f.label, "LLUEVE 30%");
  assert.equal(f.value, "15%");
  assert.equal(f.sub, "▲ MOJA");
  // Before a minute of samples: no trend yet.
  const fresh = new RainTrend();
  fresh.add(at(0.1, 0.3), 0);
  assert.equal(metricFace("rain", at(0.1, 0.3), { rain: fresh }).sub, "—");
  // Slicks on a wet track: «A MOJADO», blinking; wets on a dry one: «A SECO».
  const wet = metricFace("rain", at(0.35, 0.5));
  assert.equal(wet.sub, "A MOJADO");
  assert.equal(wet.alert, COLORS.blue);
  assert.equal(B.tyreSwitch(at(0.35, 0.5)), "wet");
  assert.equal(metricFace("rain", at(0.02, 0, "Wet")).sub, "A SECO");
  assert.equal(B.tyreSwitch(at(0.1, 0.1)), null);
  // A gap in the data starts the trend again.
  t.add(at(0.5, 0.5), 24 * 5000 + 70000);
  assert.equal(t.trend(), null);
});

test("«Parada lista»: fuel, tyres and repair against the advice; green when all fit, a press loads what is missing", async () => {
  const { stopCheck } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/metrics.mjs");
  // Energy car, 10 laps after the stop + 0,5 margin at 5,2 % a lap: needs 55 % (as the «Repostaje» key).
  const s = snap({
    player: { lapDist: 2500, fuel: 30, virtualEnergy: 0.5, frontCompound: "Medium", damage: { aero: 0.2, suspension: [0, 0, 0, 0] } },
    strategy: { lapsRemaining: 10.5, fuelPerLap: 3, vePerLap: 0.052, lapsOfVe: 9.6, tyreSamples: 5, tyreWearPerLap: [0.005, 0.005, 0.005, 0.005] },
  });
  s.session.trackLength = 5000;
  s.session.weather = { trackTemp: 30, raining: 0, avgWetness: 0 };
  s.player.wheels = [wheel(85, 500, 0.9), wheel(85, 500, 0.9), wheel(85, 500, 0.9), wheel(85, 500, 0.9)];
  const menu = pitMenu({ ve: "50% 17 Vueltas", wheels: [0, 0, 0, 0] });
  const c = stopCheck(s, menu);
  assert.deepEqual(c.items.map((i) => i.ok), [false, true, false]);
  assert.equal(c.items[0].text, "ENERGÍA −5%");
  assert.equal(c.ready, false);
  assert.deepEqual(c.changes, [[2, 1]]); // repair all
  assert.equal(c.fuel, true);
  const face = metricFace("pit_ready", s, { menu });
  assert.equal(face.label, "PARADA");
  assert.equal(face.lines[2].text, "SIN REPARAR");
  // Everything loaded: green.
  const done = pitMenu({ ve: "60% 20 Vueltas", wheels: [0, 0, 0, 0] });
  B.entryOf(done, 2).currentSetting = 1;
  const ok = metricFace("pit_ready", s, { menu: done });
  assert.equal(ok.label, "PARADA LISTA");
  assert.equal(ok.border, COLORS.green);
  assert.deepEqual(ok.lines.map((l) => l.text), ["ENERGÍA ✓", "RUEDAS ✓", "REPARA ✓"]);
  // Without the pit menu, nothing to say.
  assert.equal(metricFace("pit_ready", s, {}).value, "—");
  const { METRIC_PRESS, METRIC_NEEDS_PIT } = await import("../streamdeck/com.mdt.hud.sdPlugin/lib/metrics.mjs");
  assert.equal(METRIC_PRESS.pit_ready.local, "load_stop");
  assert.ok(METRIC_NEEDS_PIT.has("pit_ready"));
  // On the panel: «Parada lista» in BOXES, «Lluvia» in GOMAS.
  assert.ok(PAGES.pits.keys.flat().some((k) => k.settings.metric === "pit_ready"));
  assert.ok(PAGES.tyres.keys.flat().some((k) => k.settings.metric === "rain"));
});
