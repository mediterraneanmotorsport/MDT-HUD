// «Panel automático»: the MDT profile puts this action on all 15 keys. The bottom row never changes:
// VOLVER (back to the driver's own profile) and four tabs (CARRERA, BOXES, GOMAS, COCHE), the active
// one lit. The 10 keys above show the page. The page follows the moment by itself (garage → setup,
// pit lane → boxes, on track → race); a tab press shows that page until the moment changes again.
// BOXES and COCHE are menus: each key shows what is set now and opens its own page (fuel, tyres,
// one electronics setting) with the keys to add or take away; «‹ BOXES» / «‹ COCHE» goes back.

export const A = {
  data: "com.mdt.hud.dato",
  talk: "com.mdt.hud.hablar",
  ask: "com.mdt.hud.pregunta",
  feel: "com.mdt.hud.sensacion",
  pit: "com.mdt.hud.parada",
  elec: "com.mdt.hud.electronica",
  app: "com.mdt.hud.app",
  auto: "com.mdt.hud.auto",
  open: "com.mdt.hud.abrir",
};
/** Slots that only exist on the automatic panel. */
export const TAB_KEY = "tab";
export const BACK_KEY = "back";
export const LOGO_KEY = "logo";
/** The top row of the race page: delta bar with the RPM lights in its background. */
export const RACE_BAR = "race_bar";
/** Keys of the menus and their pages (only on the automatic panel). */
export const OPEN_KEY = "open"; // opens a page: { sub: "fuel" | "tyres" | "elec", elec }
export const UP_KEY = "up"; // back to the menu: { to: "pits" | "car" }
export const WHEEL_KEY = "wheel"; // one wheel's compound (or the four, pmc 8): { pmc }
export const KEEP_KEY = "keep"; // the four wheels without change
export const ADVICE_KEY = "advice"; // the tyre advice, loaded on press
export const ELEC_VALUE = "elec_value"; // the setting now, large
/** Every slot action that is not a Stream Deck action. */
export const PANEL_KEYS = [TAB_KEY, BACK_KEY, LOGO_KEY, OPEN_KEY, UP_KEY, WHEEL_KEY, KEEP_KEY, ADVICE_KEY, ELEC_VALUE, "empty"];

const D = (metric) => ({ action: A.data, settings: { metric } });
const Q = (question) => ({ action: A.ask, settings: { question } });
const F = (feeling) => ({ action: A.feel, settings: { feeling } });
const P = (row, step) => ({ action: A.pit, settings: { row: String(row), step: String(step) } });
const E = (elec, delta) => ({ action: A.elec, settings: { elec, delta: String(delta) } });
const TALK = { action: A.talk, settings: {} };
const OPEN = (sub, elec) => ({ action: OPEN_KEY, settings: elec ? { sub, elec } : { sub } });
const UP = (to) => ({ action: UP_KEY, settings: { to } });
const STEP = (step) => ({ action: A.pit, settings: { row: "fuel", step: String(step), view: "step" } });
const CYCLE = (row) => ({ action: A.pit, settings: { row: String(row), step: "cycle", hide: "1" } });
const W = (pmc) => ({ action: WHEEL_KEY, settings: { pmc: String(pmc) } });
const NONE = { action: "empty", settings: {} };
/** In the electronics page, the setting opened (filled in by slotOf). */
const THIS = "$";
const LOGO = { action: LOGO_KEY, settings: {} };
const BAR = { action: A.data, settings: { metric: RACE_BAR } };

/** The tabs of the bottom row, left to right after VOLVER: id → [name, icon]. */
export const TABS = {
  race: ["CARRERA", "flag"],
  pits: ["BOXES", "pump"],
  tyres: ["GOMAS", "tyre"],
  car: ["COCHE", "car"],
};
/** Which tab lights for each page. */
export const TAB_OF = { home: null, race: "race", qualy: "race", practice: "race", start: "race", pits: "pits", fuel: "pits", tyreset: "pits", tyres: "tyres", car: "car", elec: "car", setup: "car" };
/** The menu page each opened page belongs to. */
export const MENU_OF = { fuel: "pits", tyreset: "pits", elec: "car" };

/** The 10 keys above the tabs (two rows of five) of each page. */
export const PAGES = {
  home: {
    name: "MDT",
    keys: [
      [LOGO, LOGO, LOGO, LOGO, LOGO],
      [LOGO, LOGO, LOGO, LOGO, LOGO],
    ],
  },
  race: {
    name: "CARRERA",
    keys: [
      [BAR, BAR, BAR, BAR, BAR],
      [TALK, D("fuel_laps"), D("rival_ahead"), D("rival_behind"), D("session_left")],
    ],
  },
  qualy: {
    name: "CLASIFICACIÓN",
    keys: [
      [BAR, BAR, BAR, BAR, BAR],
      [TALK, D("predicted"), D("best_lap"), D("last_lap"), D("session_left")],
    ],
  },
  practice: {
    name: "PRÁCTICA",
    keys: [
      [BAR, BAR, BAR, BAR, BAR],
      [TALK, D("predicted"), D("best_lap"), D("fuel_laps"), D("session_left")],
    ],
  },
  start: {
    name: "SALIDA",
    keys: [
      [D("position"), D("rival_ahead"), D("rival_behind"), D("fuel_laps"), D("session_left")],
      [TALK, E("tc", -1), E("tc", 1), E("motorMap", 1), Q("summary")],
    ],
  },
  pits: {
    name: "BOXES",
    keys: [
      [OPEN("fuel"), OPEN("tyres"), CYCLE(2), CYCLE(35), D("refuel")],
      [TALK, { action: ADVICE_KEY, settings: {} }, CYCLE(5), Q("pit_when"), D("pit_ready")],
    ],
  },
  fuel: {
    name: "GASOLINA",
    keys: [
      [STEP(-10), STEP(-1), { action: A.pit, settings: { row: "fuel", step: "1", view: "value" } }, STEP(1), STEP(10)],
      [TALK, D("refuel"), D("fuel_laps"), CYCLE(7), UP("pits")],
    ],
  },
  tyreset: {
    name: "RUEDAS",
    keys: [
      [W(8), W(13), W(14), { action: KEEP_KEY, settings: {} }, { action: ADVICE_KEY, settings: {} }],
      [TALK, W(15), W(16), D("tyre_wear"), UP("pits")],
    ],
  },
  tyres: {
    name: "GOMAS",
    keys: [
      [D("wheel_fl"), D("wheel_fr"), D("brake_fl"), D("brake_fr"), D("rain")],
      [D("wheel_rl"), D("wheel_rr"), D("brake_rl"), D("brake_rr"), TALK],
    ],
  },
  car: {
    name: "COCHE",
    keys: [
      [OPEN("elec", "tc"), OPEN("elec", "abs"), OPEN("elec", "motorMap"), OPEN("elec", "bias"), OPEN("elec", "migration")],
      [TALK, OPEN("elec", "tcCut"), OPEN("elec", "tcSlip"), D("engine"), D("brake_temps")],
    ],
  },
  elec: {
    name: "ELECTRÓNICA",
    keys: [
      [NONE, E(THIS, -1), { action: ELEC_VALUE, settings: { elec: THIS } }, E(THIS, 1), NONE],
      [TALK, NONE, NONE, NONE, UP("car")],
    ],
  },
  setup: {
    name: "SETUP",
    keys: [
      [Q("setup"), F("under_entry_slow"), F("under_mid_fast"), F("under_exit"), F("bumps")],
      [Q("setup_compare"), F("over_entry"), F("over_exit_slow"), F("braking"), TALK],
    ],
  },
};

/** The moment from MDT's snapshot (home: MDT open, no session). */
export function contextOf(snap) {
  const s = snap?.session;
  const p = snap?.player;
  if (!s || !p) return "home";
  const me = snap.vehicles?.find((v) => v.isPlayer);
  if (me?.inGarage) return "setup";
  if (me?.inPits || p.inPits) return "pits";
  if (s.kind === "race") return s.phase < 5 ? "start" : "race";
  if (s.kind === "qualifying") return "qualy";
  return "practice";
}

/** The driving page for this session (what the CARRERA tab opens). */
function drivingPage(snap) {
  const s = snap?.session;
  if (s?.kind === "race") return s.phase < 5 ? "start" : "race";
  if (s?.kind === "qualifying") return "qualy";
  return s ? "practice" : "race";
}

/**
 * What the automatic key at (col, row) is: the bottom row is VOLVER and the tabs, the rows above
 * the page. null: an empty key (a deck bigger than 5×3).
 */
export function slotOf(page, col, row, param = null) {
  if (row === 2) {
    if (col === 0) return { action: BACK_KEY, settings: {} };
    const tab = Object.keys(TABS)[col - 1];
    return tab ? { action: TAB_KEY, settings: { tab } } : null;
  }
  const slot = PAGES[page]?.keys[row]?.[col] ?? null;
  if (slot?.settings?.elec === THIS) return { ...slot, settings: { ...slot.settings, elec: param?.elec ?? "tc", view: "big" } };
  return slot;
}

/**
 * Follows the moment without jumping on a blip (a new moment must last `holdMs`; the start and
 * leaving «no session» change at once). A tab press shows its page until the moment changes.
 */
export class PageChooser {
  constructor(holdMs = 1200) {
    this.holdMs = holdMs;
    this.moment = "home";
    this.page = "home";
    this.pending = null;
    this.pendingSince = 0;
    this.changedAt = 0;
    /** The page chosen with a tab, kept until the moment changes. */
    this.picked = null;
    /** What the opened page is about ({ elec: "tc" } for the electronics page). */
    this.param = null;
  }

  update(snap, now = Date.now()) {
    const want = contextOf(snap);
    if (want === this.moment) {
      this.pending = null;
      return { page: this.page, changed: false };
    }
    const at = this.moment === "home" || want === "start" || want === "home";
    if (!at) {
      if (this.pending !== want) {
        this.pending = want;
        this.pendingSince = now;
      }
      if (now - this.pendingSince < this.holdMs) return { page: this.page, changed: false };
    }
    this.moment = want;
    this.picked = null;
    return this.go(want, now);
  }

  go(page, now) {
    this.pending = null;
    if (page === this.page) return { page, changed: false };
    this.page = page;
    this.changedAt = now;
    return { page, changed: true };
  }

  /** A menu key: opens its page ("fuel", "tyres" → tyreset, "elec" with the setting). */
  open(sub, param = null, now = Date.now()) {
    const page = sub === "tyres" ? "tyreset" : sub;
    if (!PAGES[page]) return { page: this.page, changed: false };
    this.param = param;
    this.picked = page;
    // The same page with another setting still has to redraw.
    if (page === this.page) {
      this.changedAt = now;
      return { page, changed: true };
    }
    return this.go(page, now);
  }

  /** «‹ BOXES» / «‹ COCHE»: back to the menu. */
  up(to = null, now = Date.now()) {
    const page = to ?? MENU_OF[this.page] ?? this.page;
    this.picked = page;
    return this.go(page, now);
  }

  /** A tab press: CARRERA opens the driving page of this session, COCHE switches car ↔ setup. */
  pick(tab, snap, now = Date.now()) {
    let page = tab === "race" ? drivingPage(snap) : tab;
    if (tab === "car" && TAB_OF[this.page] === "car") page = this.page === "car" ? "setup" : "car";
    this.picked = page;
    return this.go(page, now);
  }
}
