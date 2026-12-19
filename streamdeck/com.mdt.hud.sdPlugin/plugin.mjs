// MDT HUD for Stream Deck: keys with live data from MDT and buttons for the engineer, the pit menu,
// the car's electronics and the app. The «Panel automático» changes every key with the moment
// (garage, pit lane, start, race, qualifying, practice). Race flags light the keys in a wave without
// hiding their data, a standing start turns the deck into the start lights, and MDT coming online
// plays the start sequence the driver chose. Runs in Stream Deck's own Node.js (24: WebSocket and
// fetch built in, no packages). Talks to MDT through its local server, /__deck/ on 127.0.0.1:1422,
// which only answers this PC (src-tauri/src/mobile_server.rs, handle_deck).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { adviceChanges, adviceFace, adviseTyres, boxMenuFace, cycleTarget, DAMAGE_MIN, damageOf, entryOf, keepFace, PMC, pitDue, pitFace, repairSet, repairTarget, rowPmc, stepTarget, tyreOptionIndex, tyreSwitch, WHEEL_PMC, wheelFace } from "./lib/boxes.mjs";
import { FlagTracker } from "./lib/flags.mjs";
import { DEFAULT_INTRO, INTROS, PAGE_WIPE_MS, pageWipe } from "./lib/intro.mjs";
import { COLORS, greenSvg, keySvg, lightSvg, raceBarSvg, segmentSvg, shiftSvg, svgDataUrl } from "./lib/keyImage.mjs";
import { DEFAULT_METRIC, ELEC, METRICS, METRIC_NEEDS_PIT, METRIC_PRESS, RainTrend, deltaBarPiece, elecFace, metricFace, raceBarPiece, shiftPiece, stopCheck } from "./lib/metrics.mjs";
import { A, ADVICE_KEY, BACK_KEY, ELEC_VALUE, KEEP_KEY, LOGO_KEY, OPEN_KEY, PageChooser, RACE_BAR, TABS, TAB_KEY, TAB_OF, UP_KEY, WHEEL_KEY, slotOf } from "./lib/pages.mjs";
import { APP_ACTIONS, FEELINGS, PIT_ROWS, PIT_STEPS, QUESTIONS } from "./lib/presets.mjs";

// MDT_DECK_URL: only for the tests (a fake MDT on another port).
const MDT = process.env.MDT_DECK_URL ?? "http://127.0.0.1:1422/__deck";
const PROFILE = "profiles/MDT HUD";
const BLUE = "#2287ec";
/** Frame colour of each kind of key. */
const ACCENT = {
  [A.data]: "#19d3ff",
  [A.talk]: "#2ecc71",
  [A.ask]: BLUE,
  [A.feel]: "#ff8c1a",
  [A.pit]: "#ffd400",
  [A.elec]: "#b06bff",
  [A.app]: "#ffffff",
  [WHEEL_KEY]: "#ffd400",
  [KEEP_KEY]: "#ffd400",
  [ADVICE_KEY]: "#ffd400",
  [ELEC_VALUE]: "#b06bff",
  [UP_KEY]: "#ffffff",
};
/** Keys that need LMU's pit menu on screen. */
const PIT_KEYS = new Set([A.pit, WHEEL_KEY, KEEP_KEY, ADVICE_KEY]);
const needsPit = (e) =>
  PIT_KEYS.has(e.action) || (e.action === OPEN_KEY && e.settings.sub !== "elec") || (e.action === A.data && METRIC_NEEDS_PIT.has(e.settings.metric));

// ---- Stream Deck connection -------------------------------------------------------------------

const arg = (name) => {
  const i = process.argv.indexOf(`-${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const port = arg("port");
const pluginUUID = arg("pluginUUID");
const registerEvent = arg("registerEvent");
if (!port || !pluginUUID || !registerEvent) {
  console.error("Este programa lo arranca Stream Deck.");
  process.exit(1);
}

/** Each Stream Deck: { columns, rows, type }, from Stream Deck's info and deviceDidConnect. */
const devices = new Map();
try {
  const info = JSON.parse(arg("info") ?? "{}");
  for (const d of info.devices ?? []) devices.set(d.id, { ...(d.size ?? { columns: 5, rows: 3 }), type: d.type ?? 0 });
} catch {}

// The bull, one tile per key of a 5×3 deck and one for a single key (streamdeck/build_assets.py).
const here = dirname(fileURLToPath(import.meta.url));
const pngCache = new Map();
function png(rel) {
  if (!pngCache.has(rel)) {
    try {
      pngCache.set(rel, `data:image/png;base64,${readFileSync(join(here, rel)).toString("base64")}`);
    } catch {
      pngCache.set(rel, null);
    }
  }
  return pngCache.get(rel);
}
/** The bull: "key" one key, "home" the 5×2 home page, else the whole 5×3 deck (start sequence). */
const logo = (row, col, set = "deck") =>
  row === "key" ? png("imgs/logo/key.png") : row < (set === "home" ? 2 : 3) && col < 5 ? png(`imgs/logo/${set}-${row}-${col}.png`) : png("imgs/logo/key.png");

const ws = new WebSocket(`ws://127.0.0.1:${port}`);
const send = (msg) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
};
const log = (message) => send({ event: "logMessage", payload: { message: `[MDT] ${message}` } });

ws.addEventListener("open", () => {
  send({ event: registerEvent, uuid: pluginUUID });
  send({ event: "getGlobalSettings", context: pluginUUID });
  // Read MDT even with no MDT key on screen: entering a session has to bring the MDT profile.
  wake();
});
ws.addEventListener("close", () => process.exit(0));
ws.addEventListener("message", (ev) => {
  let msg;
  try {
    msg = JSON.parse(String(ev.data));
  } catch {
    return;
  }
  try {
    onEvent(msg);
  } catch (e) {
    log(`error en ${msg.event}: ${e}`);
  }
});

/** Settings for the whole plugin (pi.html, «Para todo el Stream Deck»). */
let globals = { intro: DEFAULT_INTRO };

// ---- Keys on screen ---------------------------------------------------------------------------

/** context → { action, settings, device, col, row, image, held } */
const keys = new Map();

function setImage(context, url) {
  const k = keys.get(context);
  if (!url || (k && k.image === url)) return;
  if (k) k.image = url;
  send({ event: "setImage", context, payload: { image: url, target: 0 } });
}

const showOk = (context) => send({ event: "showOk", context });
const showAlert = (context) => send({ event: "showAlert", context });

function onEvent(msg) {
  const { event, context, action, payload, device } = msg;
  switch (event) {
    case "willAppear": {
      const c = payload?.coordinates ?? { column: 0, row: 0 };
      keys.set(context, { action, settings: payload?.settings ?? {}, device, col: c.column ?? 0, row: c.row ?? 0, image: "", held: false });
      draw(context);
      wake();
      break;
    }
    case "willDisappear":
      keys.delete(context);
      break;
    case "deviceDidConnect":
      devices.set(device, { ...(msg.deviceInfo?.size ?? { columns: 5, rows: 3 }), type: msg.deviceInfo?.type ?? 0 });
      break;
    case "didReceiveSettings": {
      const k = keys.get(context);
      if (k) {
        k.settings = payload?.settings ?? {};
        draw(context);
      }
      break;
    }
    case "didReceiveGlobalSettings":
      globals = { ...globals, ...(payload?.settings ?? {}) };
      // The user picked the bull (option A) on 2026-12-17: set it once, later choices in the PI still stick.
      if (globals.introPicked !== "toro-1") {
        globals = { ...globals, intro: "toro", introPicked: "toro-1" };
        send({ event: "setGlobalSettings", context: pluginUUID, payload: globals });
      }
      drawAll();
      break;
    case "keyDown":
      void press(context, true);
      break;
    case "keyUp":
      void press(context, false);
      break;
    case "propertyInspectorDidAppear":
      send({ event: "sendToPropertyInspector", action, context, payload: { lists: lists(), globals } });
      break;
    case "sendToPlugin":
      if (payload?.globals) {
        globals = { ...globals, ...payload.globals };
        send({ event: "setGlobalSettings", context: pluginUUID, payload: globals });
        drawAll();
      }
      if (payload?.preview === "boot") play("boot", payload.intro);
      else if (payload?.preview === "lights") play("lights");
      else if (payload?.preview === "flag") previewFlag();
      break;
    case "systemDidWakeUp":
      wake();
      break;
  }
}

/** The choices the property inspector offers (pi.html). */
function lists() {
  const pairs = (o, f) => Object.entries(o).map(([id, v]) => [id, f(v)]);
  return {
    metrics: pairs(METRICS, (v) => v[0]),
    questions: pairs(QUESTIONS, (v) => v[0]),
    feelings: pairs(FEELINGS, (v) => v[0]),
    app: pairs(APP_ACTIONS, (v) => v[0]),
    pitRows: pairs(PIT_ROWS, (v) => v[0]),
    pitSteps: Object.entries(PIT_STEPS),
    elec: pairs(ELEC, (v) => v[0]),
    intros: pairs(INTROS, (v) => v.name),
  };
}

// ---- Talking to MDT ---------------------------------------------------------------------------

/** MDT answers (null while MDT is closed or still starting). */
async function mdt(path, body) {
  try {
    const res = await fetch(`${MDT}/${path}`, {
      method: body ? "POST" : "GET",
      headers: { "X-MDT-Deck": "1", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(body ? 4000 : 1500),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** Last /__deck/state answer and whether MDT answered at all. */
let state = null;
let online = false;
/** Last pit menu read (array of entries) and when. */
let pitMenu = null;
let pitReadAt = 0;
const flags = new FlagTracker();
/** Track wetness over the last minutes (the «Lluvia» key: wetter or drying). */
const rainTrend = new RainTrend();
let flagView = { main: null, notes: [], lights: null };
let seenStart = 0;
const pages = new PageChooser();

const textLines = (s) => String(s).split("|").map((text) => ({ text }));
const offline = (accent) => ({ accent, icon: "hud", lines: [{ text: "MDT", color: BLUE }, { text: "cerrado", color: COLORS.dim }] });

/** The key as it acts now: an automatic key takes the slot of the page for this moment. */
function effective(k) {
  if (k.action !== A.auto) return k;
  const slot = slotOf(pages.page, k.col, k.row, pages.param);
  if (!slot) return { ...k, action: "empty", settings: {} };
  return { ...k, action: slot.action, settings: { ...slot.settings } };
}

/** What a key shows now (its own face, before flags). */
function faceOf(k) {
  const s = k.settings ?? {};
  const snap = state?.snap ?? null;
  const accent = k.action === OPEN_KEY ? (s.sub === "elec" ? ACCENT[A.elec] : ACCENT[A.pit]) : ACCENT[k.action] ?? COLORS.dim;
  const face = (() => {
    switch (k.action) {
      case A.data:
        if (!online) return offline(accent);
        if ((s.metric ?? DEFAULT_METRIC) === "flag") return flagFace();
        return metricFace(s.metric ?? DEFAULT_METRIC, snap, { menu: pitMenu, rain: rainTrend });
      case A.talk:
        return k.held
          ? { icon: "mic", lines: [{ text: "TE ESCUCHO", color: COLORS.red }], border: COLORS.red }
          : { icon: "mic", lines: textLines(s.title || "HABLAR") };
      case A.ask: {
        const custom = (s.text ?? "").trim();
        const q = QUESTIONS[s.question ?? "summary"] ?? QUESTIONS.summary;
        const title = s.title?.trim() || (custom ? custom.slice(0, 14) : q[1]);
        return { icon: custom ? "ask" : q[3] ?? "ask", lines: textLines(title) };
      }
      case A.feel: {
        const f = FEELINGS[s.feeling ?? "under_entry_slow"] ?? FEELINGS.under_entry_slow;
        return { icon: "wheel", lines: textLines(s.title?.trim() || f[1]) };
      }
      case A.app: {
        const a = APP_ACTIONS[s.app ?? "report"] ?? APP_ACTIONS.report;
        const on = s.app === "toggle_overlay" ? state?.overlayVisible : s.app === "toggle_broadcast" ? state?.broadcastMode : null;
        return { icon: a[2], lines: textLines(s.title?.trim() || a[1]), accent: a[3], border: on ? COLORS.green : null };
      }
      case A.elec: {
        const delta = Number(s.delta ?? 1) || 1;
        return online ? elecFace(s.elec ?? "tc", delta, snap, s.view) : offline(accent);
      }
      case A.pit:
        return online ? pitFace(s, pitMenu, snap) : offline(accent);
      case OPEN_KEY:
        if (!online) return offline(accent);
        return s.sub === "elec" ? elecFace(s.elec ?? "tc", 1, snap, "menu") : boxMenuFace(s.sub, pitMenu);
      case UP_KEY:
        return { icon: "back", lines: [{ text: s.to === "car" ? "COCHE" : "BOXES" }] };
      case WHEEL_KEY:
        return online ? wheelFace(Number(s.pmc), pitMenu) : offline(accent);
      case KEEP_KEY:
        return online ? keepFace(pitMenu) : offline(accent);
      case ADVICE_KEY:
        return online ? adviceFace(snap, pitMenu) : offline(accent);
      case ELEC_VALUE:
        return online ? elecFace(s.elec ?? "tc", 1, snap, "value") : offline(accent);
      case TAB_KEY: {
        const [name, icon] = TABS[s.tab] ?? ["?", "flag"];
        const active = TAB_OF[pages.page] === s.tab;
        const label = s.tab === "car" && pages.page === "setup" ? "SETUP" : name;
        // Time to stop, or tyres that no longer fit the track: the BOXES tab blinks too, whatever
        // page is on (red: box this lap; blue: to wets; orange: to slicks or box soon).
        const due = s.tab === "pits" && online ? pitDue(snap) : null;
        const change = s.tab === "pits" && online ? tyreSwitch(snap) : null;
        const alert = due === "now" ? COLORS.red : change === "wet" ? COLORS.blue : change === "dry" || due ? COLORS.orange : null;
        return { icon, lines: [{ text: label }], accent: BLUE, fill: active && !alert ? BLUE : null, alert };
      }
      case BACK_KEY:
        return { icon: "back", lines: [{ text: "VOLVER" }], accent: "#ffffff" };
      case "empty":
        return { lines: [] };
    }
    return { value: "?" };
  })();
  return { accent, ...face };
}

/** The «Bandera» key: the flag now, else a penalty, damage or track limits warning. */
function flagFace() {
  const f = flagView.main ?? flagView.notes[0];
  if (!f) return { label: "BANDERA", icon: "flag", lines: [{ text: "SIN BANDERA", color: COLORS.dim }] };
  const more = flagView.main ? flagView.notes[0] : flagView.notes[1];
  const color = { yellow: COLORS.yellow, blue: COLORS.blue, red: COLORS.red, green: COLORS.green, orange: COLORS.orange }[f.color] ?? COLORS.text;
  return { label: "BANDERA", icon: "flag", lines: [{ text: f.name, color }, { text: more ? more.name : f.sub, color: more ? COLORS.orange : COLORS.dim }], border: f.color === "black" ? "#ffffff" : color };
}

// ---- Drawing: sequences, start lights, page changes, flags, faces --------------------------------

/** A full-deck sequence playing now: { kind: "boot" | "green" | "lights", intro, at, until }. */
let anim = null;
/** Preview of the start lights from the inspector: lights on one by one, then out. */
const PREVIEW_LIGHTS_MS = 4200;

function play(kind, intro) {
  const now = Date.now();
  const id = INTROS[intro ?? globals.intro] ? (intro ?? globals.intro) : DEFAULT_INTRO;
  const len = kind === "boot" ? INTROS[id].ms : kind === "lights" ? PREVIEW_LIGHTS_MS + 2600 : 2600;
  if (len <= 0) return;
  anim = { kind, intro: id, at: now, until: now + len };
  startFrames();
}

let previewFlagUntil = 0;
function previewFlag() {
  log("prueba de bandera (Ver efecto)");
  previewFlagUntil = Date.now() + 6000;
  flags.setMain({ id: "preview", color: "yellow", blink: true, name: "AMARILLA", sub: "prueba" }, Date.now());
  startFrames();
}

const sizeOf = (k) => devices.get(k.device) ?? { columns: 5, rows: 3 };

/** The picture (data URL) a key shows at `now`; null: leave the one it has. */
function frameOf(k, now) {
  const { columns, rows } = sizeOf(k);
  const svgUrl = (s) => (s ? svgDataUrl(s) : null);
  if (anim && now < anim.until) {
    const t = now - anim.at;
    if (anim.kind === "boot") {
      const s = INTROS[anim.intro].frame(t, k.col, k.row, columns, rows, logo);
      if (s) return svgDataUrl(s);
    } else if (anim.kind === "green") {
      const s = greenSvg(t, k.col, k.row, columns, rows);
      if (s) return svgDataUrl(s);
    } else if (anim.kind === "lights") {
      if (t < PREVIEW_LIGHTS_MS) return svgUrl(gantry(k, Math.min(5, Math.floor(t / 700)), 5, columns));
      const s = greenSvg(t - PREVIEW_LIGHTS_MS, k.col, k.row, columns, rows);
      if (s) return svgDataUrl(s);
    }
  }
  // A standing start: the whole deck is the start gantry.
  if (flagView.lights) return svgUrl(gantry(k, flagView.lights.lit, flagView.lights.total, columns));
  // The automatic panel changing page: column by column.
  if (k.action === A.auto && now - pages.changedAt < PAGE_WIPE_MS) {
    const w = pageWipe(now - pages.changedAt, k.col);
    if (w === "old") return null;
    if (w) return svgDataUrl(w);
  }

  const e = effective(k);
  const useFlags = (k.settings?.flags ?? "1") !== "0";
  const flag = useFlags ? flags.paint(k.col, now) : null;
  // «Abrir MDT» (in the driver's own profile): the bull, lit by the flag when there is one.
  if (e.action === A.open) return flag ? svgDataUrl(keySvg({ icon: "flag", lines: [{ text: flags.main?.name ?? "MDT" }] }, flag)) : logo("key");
  if (e.action === LOGO_KEY) return flag ? svgDataUrl(keySvg({ value: "" }, flag)) : logo(k.row, k.col, "home");
  if (e.action === A.data && online && e.settings.metric === RACE_BAR) {
    return svgDataUrl(raceBarSvg(raceBarPiece(k.col, columns, state?.snap ?? null, now), flag));
  }
  if (e.action === A.data && online && (e.settings.metric === "delta_bar" || e.settings.metric === "shift_lights")) {
    const snap = state?.snap ?? null;
    if (e.settings.metric === "shift_lights") {
      const l = shiftPiece(k.col, columns, snap, now);
      return svgDataUrl(shiftSvg(l.color, l.gear, flag));
    }
    const piece = deltaBarPiece(k.col, columns, snap);
    if (piece.kind === "segment") return svgDataUrl(segmentSvg(piece.fraction, piece.color, piece.from, flag));
    return svgDataUrl(keySvg({ accent: ACCENT[A.data], ...piece.face }, flag));
  }
  const face = faceOf(e);
  // A warning blinks: on and off every 450 ms.
  if (face.alert) face.alertOn = Math.floor(now / 450) % 2 === 0;
  return svgDataUrl(keySvg(face, flag));
}

/** The key's light on the gantry: the deck's columns stand for the lights. */
function gantry(k, lit, total, columns) {
  const light = Math.floor((k.col * total) / Math.max(1, columns));
  return lightSvg(light < lit ? "red" : "off");
}

function draw(context) {
  const k = keys.get(context);
  if (k) setImage(context, frameOf(k, Date.now()));
}

function drawAll() {
  for (const c of keys.keys()) draw(c);
}

/** While something moves (a sequence, a wave, a blink, a page change) the keys redraw 12 times a second. */
let frameTimer = null;
function moving(now) {
  return (
    (anim && now < anim.until) ||
    (flags.main && (flags.main.blink || now - flags.mainSince < 1500)) ||
    now < previewFlagUntil ||
    now - pages.changedAt < PAGE_WIPE_MS + 100
  );
}
function startFrames() {
  if (frameTimer) return;
  frameTimer = setInterval(() => {
    const now = Date.now();
    if (previewFlagUntil && now >= previewFlagUntil) {
      previewFlagUntil = 0;
      flags.setMain(null, now);
    }
    drawAll();
    if (!moving(now)) {
      clearInterval(frameTimer);
      frameTimer = null;
      anim = anim && now < anim.until ? anim : null;
    }
  }, 83);
}

// ---- Presses ----------------------------------------------------------------------------------

async function press(context, down) {
  const real = keys.get(context);
  if (!real) return;
  const k = effective(real);
  const s = k.settings ?? {};

  if (k.action === A.talk) {
    real.held = down;
    draw(context);
    const r = await mdt("action", { action: down ? "ptt_down" : "ptt_up" });
    if (!r && down) showAlert(context);
    return;
  }
  if (!down) return;

  let r = null;
  switch (k.action) {
    case TAB_KEY:
      pages.pick(s.tab, state?.snap ?? null);
      startFrames();
      return;
    case BACK_KEY:
      // Back to the profile the driver came from.
      send({ event: "switchToProfile", context: pluginUUID, device: real.device, payload: {} });
      return;
    case A.open:
      send({ event: "switchToProfile", context: pluginUUID, device: real.device, payload: { profile: PROFILE } });
      return;
    case LOGO_KEY:
      play("boot");
      return;
    case "empty":
    case ELEC_VALUE:
      return;
    case OPEN_KEY:
      pages.open(s.sub, s.elec ? { elec: s.elec } : null);
      startFrames();
      if (s.sub !== "elec") void readPit();
      return;
    case UP_KEY:
      pages.up(s.to);
      startFrames();
      return;
    case WHEEL_KEY: {
      const e = entryOf(pitMenu ?? (await readPit()), Number(s.pmc));
      const t = cycleTarget(e);
      r = t == null ? null : await pitSet({ pmc: Number(s.pmc), setting: t });
      break;
    }
    case KEEP_KEY:
      r = await keepTyres();
      break;
    case ADVICE_KEY: {
      const menu = pitMenu ?? (await readPit());
      const changes = adviceChanges(adviseTyres(state?.snap ?? null, menu), menu);
      r = changes ? await pitSetAll(changes) : null;
      break;
    }
    case A.ask: {
      const custom = (s.text ?? "").trim();
      const text = custom || (QUESTIONS[s.question ?? "summary"] ?? QUESTIONS.summary)[2];
      r = await mdt("action", { action: "ask", text });
      break;
    }
    case A.feel: {
      const f = FEELINGS[s.feeling ?? "under_entry_slow"] ?? FEELINGS.under_entry_slow;
      r = await mdt("action", { action: "ask", text: f[2] });
      break;
    }
    case A.app:
      r = await mdt("action", { action: s.app ?? "report" });
      break;
    case A.elec:
      r = await mdt("action", { action: "elec", id: s.elec ?? "tc", delta: Number(s.delta ?? 1) || 1 });
      setTimeout(() => void poll(), 300);
      break;
    case A.pit:
      r = await pitPress(s);
      break;
    case A.data: {
      // Rivals ask the engineer, «Repostaje calculado» loads the stop; other data keys just
      // show the latest value at once.
      const act = METRIC_PRESS[s.metric ?? ""];
      if (!act) {
        await poll();
        return;
      }
      if (act.local === "load_stop") {
        r = await loadStop();
        break;
      }
      r = await mdt("action", act);
      if (act.action === "energy_finish") setTimeout(() => void poll(), 600);
      break;
    }
  }
  if (r?.ok) showOk(context);
  else showAlert(context);
}

/**
 * «Parada lista» pressed: loads what the stop is missing, the recommended tyres and the repair in
 * the menu, then the fuel or energy to the end (the app does that sum, as «Repostaje calculado»).
 */
async function loadStop() {
  const menu = await readPit();
  const c = stopCheck(state?.snap ?? null, menu);
  if (!c) return null;
  let r = { ok: true };
  if (c.changes.length) r = await pitSetAll(c.changes);
  if (r?.ok && c.fuel) {
    r = await mdt("action", { action: "energy_finish" });
    setTimeout(() => void readPit(), 600);
  }
  return r;
}

/** Reads LMU's pit menu now (a page of BOXES just opened). */
async function readPit() {
  const p = await mdt("pit");
  if (p?.ok) setPitMenu(p.menu);
  return pitMenu;
}

async function pitSet(body) {
  const r = await mdt("pit_set", body);
  if (r?.ok) setPitMenu(r.menu);
  return r;
}

/** Several changes, one after the other ([pmc, option] pairs). */
async function pitSetAll(changes) {
  let r = { ok: true };
  for (const [pmc, setting] of changes) {
    r = await pitSet({ pmc, setting });
    if (!r?.ok) return r;
  }
  return r;
}

/** The four wheels without change: through «LAS 4» when it offers it, else wheel by wheel. */
async function keepTyres() {
  const menu = pitMenu ?? (await readPit());
  const all = tyreOptionIndex(entryOf(menu, PMC.tires), null);
  if (all != null) return pitSet({ pmc: PMC.tires, setting: all });
  const changes = [];
  for (const pmc of WHEEL_PMC) {
    const e = entryOf(menu, pmc);
    const i = tyreOptionIndex(e, null);
    if (i == null) return null;
    if (i !== e.currentSetting) changes.push([pmc, i]);
  }
  return pitSetAll(changes);
}

/**
 * A pit menu key: `step` options (skipping the ones LMU will not take), or the next one going
 * round ("cycle": damage, brakes, driver). Row "fuel": energy or litres, whichever the car uses.
 */
async function pitPress(s) {
  const menu = pitMenu ?? (await readPit());
  const pmc = rowPmc(s.row, menu);
  const e = entryOf(menu, pmc);
  // Damaged and the stop does not repair: the first press repairs (all of it).
  if (pmc === PMC.damage && damageOf(state?.snap ?? null).level >= DAMAGE_MIN && repairSet(menu) === false) {
    const t = repairTarget(menu);
    if (t != null) return pitSet({ pmc, setting: t });
  }
  if (s.step === "cycle") {
    const t = cycleTarget(e);
    return t == null ? (e ? { ok: true } : null) : pitSet({ pmc, setting: t });
  }
  const step = Number(s.step ?? 1) || 1;
  if (Math.abs(step) === 1) return pitSet({ pmc, step });
  if (!e) return null;
  const target = stepTarget(e, step);
  return target == null ? { ok: true } : pitSet({ pmc, setting: target });
}

function setPitMenu(menu) {
  if (!Array.isArray(menu)) return;
  pitMenu = menu;
  pitReadAt = Date.now();
  drawAll();
}

// ---- Live data --------------------------------------------------------------------------------

/**
 * What LMU sends about flags, written to the plugin's log each time it changes: the yellow codes
 * of the sectors are still a guess (src-tauri/src/lmu/mod.rs, sector_yellow), the first real yellow
 * settles it.
 */
let lastRawFlags = "";
function logRawFlags(snap) {
  const s = snap?.session;
  if (!s) return;
  const me = snap.vehicles?.find((v) => v.isPlayer);
  const raw = `fase ${s.phase} · amarilla pista ${s.yellowFlagState} · sectores ${JSON.stringify(s.sectorFlagsRaw)} → ${JSON.stringify(s.sectorYellow)} · tu sector ${me?.sector} · tu bandera ${me?.flag} · sanciones ${me?.numPenalties ?? 0}`;
  if (raw !== lastRawFlags) {
    lastRawFlags = raw;
    log(`datos de banderas: ${raw}`);
  }
}

/**
 * The car switching on: getting into the car (the game goes to driving), the ignition going from
 * off to on, or the engine starting. Once every 10 s at most (they come one after the other).
 */
let wasDriving = false;
let lastIgnition = null;
let lastRpm = null;
let lastStartAt = 0;
function ignitionOn(snap, now = Date.now()) {
  const p = snap?.player;
  const driving = !!(p && snap.inRealtime);
  let on = false;
  if (driving) {
    const ign = typeof p.ignition === "number" ? p.ignition : null;
    const rpm = typeof p.rpm === "number" ? p.rpm : 0;
    on = !wasDriving || (lastIgnition === 0 && ign > 0) || (lastRpm != null && lastRpm < 50 && rpm > 300);
    lastIgnition = ign;
    lastRpm = rpm;
  } else {
    lastIgnition = null;
    lastRpm = null;
  }
  wasDriving = driving;
  if (!on || now - lastStartAt < 10000) return false;
  lastStartAt = now;
  return true;
}

let timer = null;
let busy = false;
let lastTry = 0;
let period = 0;

/** How often to read MDT: fast for shift lights, quicker for the delta bar, else 4 times a second. */
function wantedPeriod() {
  // No MDT key on screen: once a second is enough to notice a session starting.
  if (keys.size === 0) return 1000;
  let p = 250;
  for (const k of keys.values()) {
    const e = effective(k);
    if (e.action !== A.data) continue;
    if (e.settings.metric === "shift_lights" || e.settings.metric === RACE_BAR) return 50;
    if (e.settings.metric === "delta_bar") p = 100;
  }
  return p;
}

async function poll() {
  if (busy) return;
  // With MDT closed, look for it once every 2 s.
  if (!online && Date.now() - lastTry < 2000) return;
  lastTry = Date.now();
  busy = true;
  try {
    const r = await mdt("state");
    const was = online;
    online = r != null;
    state = r;
    if (online !== was) {
      log(online ? "MDT conectado" : "MDT no responde");
      if (online) play("boot");
    }
    const now = Date.now();
    if (online) rainTrend.add(state?.snap ?? null, now);
    if (online && ignitionOn(state?.snap ?? null)) play("boot");
    logRawFlags(state?.snap ?? null);
    if (now >= previewFlagUntil) {
      const before = flagView.main?.id ?? null;
      flagView = flags.update(state?.snap ?? null, now);
      const after = flagView.main?.id ?? null;
      if (after !== before) log(after ? `bandera ${flagView.main.name} (${flagView.main.sub})` : "sin bandera");
    }
    if (flags.startAt && flags.startAt !== seenStart) {
      seenStart = flags.startAt;
      play("green");
    }
    const { changed } = pages.update(online ? (state?.snap ?? null) : null, now);
    if (changed) startFrames();
    if (flags.main && moving(now)) startFrames();
    const pitShown = [...keys.values()].some((k) => needsPit(effective(k)));
    if (online && pitShown && now - pitReadAt > 2000) {
      pitReadAt = now;
      const p = await mdt("pit");
      pitMenu = p?.ok ? p.menu : null;
    }
    if (!frameTimer) drawAll();
  } finally {
    busy = false;
  }
  const want = wantedPeriod();
  if (want !== period) restartTimer(want);
}

function restartTimer(ms) {
  period = ms;
  if (timer) clearInterval(timer);
  timer = setInterval(() => void poll(), ms);
}

function wake() {
  if (!timer) restartTimer(wantedPeriod());
  void poll();
}
