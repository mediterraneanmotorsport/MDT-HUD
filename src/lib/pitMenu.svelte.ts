// LMU pit menu driven from the MDT overlay: read and changed through the game's local REST API
// (see src-tauri/src/lmu_pit.rs), navigated with wheel buttons (up/down/left/right) or by voice.
//
// The wheel buttons are polled in every app window, but only the window that renders the panel
// acts on them: presses are relayed over a BroadcastChannel and claimed once in localStorage.

import { invoke } from "@tauri-apps/api/core";
import { isNativeTauri } from "./api";
import { electronics } from "./electronics.svelte";

export interface PitMenuEntry {
  "PMC Value": number;
  name: string;
  currentSetting: number;
  default?: number;
  settings: { text: string }[];
}

export type PitNav = "up" | "down" | "left" | "right";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Shows an MDT MFD page ("pitmenu", "elecctl"). Set by wheelControl (which imports this module, so
 * it cannot be imported from here). Used when the driver changes something in LMU's own MFD: MDT
 * follows the game to that page instead of undoing what the driver did.
 */
export const mfdFollow: { go: (page: string) => void } = { go: () => {} };

/** How long after a wheel press LMU's own reaction is looked for. */
export const LMU_REACTION_MS = 170;
/** Presses closer than this to the previous one are the repeats of a held button. */
const HOLD_GAP_MS = 400;

/** PMC ids whose option differs between two readings of the menu. */
export function menuDiff(a: PitMenuEntry[], b: PitMenuEntry[]): number[] {
  const before = new Map(a.map((e) => [e["PMC Value"], e.currentSetting]));
  return b.filter((e) => before.has(e["PMC Value"]) && before.get(e["PMC Value"]) !== e.currentSetting).map((e) => e["PMC Value"]);
}

import { PMC } from "./pitVoice";
export { PMC };

// Row labels as LMU shows them in Spanish; the game only localises the option texts.
const LABELS: Record<string, string> = {
  "DAMAGE:": "Reparar daños",
  "DRIVER:": "Piloto",
  "VIRTUAL ENERGY:": "Energía virtual",
  "FUEL:": "Combustible",
  "FUEL RATIO:": "Relación de carburante",
  "TIRES:": "NEUMÁTICOS:",
  "FL TIRE:": "Neumático DI",
  "FR TIRE:": "Neumático DD",
  "RL TIRE:": "Neumático TI",
  "RR TIRE:": "Neumático TD",
  "R WING:": "Alerón",
  "F WING:": "Alerón delantero",
  "GRILLE:": "Rejilla",
  "FL PRESS:": "Presión DI",
  "FR PRESS:": "Presión DD",
  "RL PRESS:": "Presión TI",
  "RR PRESS:": "Presión TD",
  "F BRAKE DUCT:": "Conducto de Freno D:",
  "R BRAKE DUCT:": "Conducto de Freno T:",
  "REPLACE BRAKES:": "Cambiar frenos",
};

export function pitLabel(e: PitMenuEntry): string {
  return LABELS[e.name] ?? e.name.replace(/:$/, "").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

export function pitValue(e: PitMenuEntry): string {
  return (e.settings[e.currentSetting]?.text ?? "").trim();
}

const selectable = (e: PitMenuEntry, i: number) => {
  const t = (e.settings[i]?.text ?? "").trim();
  return t !== "" && t.toUpperCase() !== "INVALID" && !(e["PMC Value"] === PMC.tires && /mixed/i.test(t));
};

/** Rows that can be changed (a single fixed option, like the driver name, is shown but skipped). */
export function isAdjustable(e: PitMenuEntry): boolean {
  return e.settings.filter((_, i) => selectable(e, i)).length > 1;
}

class PitMenuController {
  entries = $state<PitMenuEntry[]>([]);
  cursor = $state(0); // index into `entries`
  error = $state("");
  stopSeconds = $state<number | null>(null);
  busy = $state(false);

  /** The menu exactly as the game last reported it (the screen may show a change ahead of it). */
  gameMenu: PitMenuEntry[] = [];

  private renderers = 0;
  private watchers = 0;
  private poll: ReturnType<typeof setInterval> | null = null;
  private lastPress = 0;
  /**
   * Whether LMU itself reacts to the wheel's left/right (the driver keeps the same buttons bound in
   * LMU): then MDT only follows what the game did. null = not seen yet; checked again at the first
   * press of every hold.
   */
  private lmuDrives: boolean | null = null;
  private channel: BroadcastChannel | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private tick = 0;

  constructor() {
    if (typeof window !== "undefined" && "BroadcastChannel" in window) {
      this.channel = new BroadcastChannel("mdt_pitmenu");
      this.channel.onmessage = (ev) => {
        if (ev.data?.nav) this.handleNav(ev.data.nav as PitNav);
      };
    }
  }

  /** Called by the panel while it is on screen: polls the game only then. */
  attach(): () => void {
    this.renderers += 1;
    const unwatch = this.watch();
    const untrack = electronics.track();
    return () => {
      this.renderers = Math.max(0, this.renderers - 1);
      unwatch();
      untrack();
    };
  }

  /** Keeps `gameMenu` fresh (also while the electronics page is shown, to spot LMU's changes). */
  watch(): () => void {
    this.watchers += 1;
    if (this.watchers === 1) {
      void this.refresh();
      this.poll = setInterval(() => void this.refresh(), 1000);
    }
    return () => {
      this.watchers = Math.max(0, this.watchers - 1);
      if (this.watchers === 0 && this.poll) {
        clearInterval(this.poll);
        this.poll = null;
      }
    };
  }

  async refresh() {
    if (!isNativeTauri()) return;
    try {
      this.applyMenu(await invoke<PitMenuEntry[]>("lmu_pit_menu"));
      this.error = "";
      if (this.tick++ % 2 === 0) {
        const est = await invoke<{ total?: number }>("lmu_pitstop_estimate").catch(() => null);
        this.stopSeconds = typeof est?.total === "number" ? est.total : null;
      }
    } catch (e) {
      this.error = String(e);
    }
  }

  private applyMenu(menu: PitMenuEntry[]) {
    if (!Array.isArray(menu)) return;
    const changed = this.gameMenu.length ? menuDiff(this.gameMenu, menu) : [];
    this.gameMenu = menu;
    const keep = this.entries[this.cursor]?.["PMC Value"];
    this.entries = menu;
    const idx = keep == null ? -1 : menu.findIndex((e) => e["PMC Value"] === keep);
    this.cursor = idx >= 0 ? idx : Math.max(0, menu.findIndex(isAdjustable));
    // LMU moved its own (hidden) menu with the same buttons: follow its row.
    if (changed.length && this.lmuDrives && performance.now() - this.lastPress < 1500) this.follow(changed);
  }

  /** Puts the cursor on the row LMU changed (the summary TIRES row when all four wheels changed). */
  private follow(changed: number[]) {
    const wheels = [PMC.tireFL, PMC.tireFR, PMC.tireRL, PMC.tireRR] as number[];
    const target =
      wheels.every((w) => changed.includes(w)) && this.entries.some((e) => e["PMC Value"] === PMC.tires)
        ? PMC.tires
        : changed.find((c) => c !== PMC.tires && this.entries.some((e) => e["PMC Value"] === c && isAdjustable(e)));
    const idx = this.entries.findIndex((e) => e["PMC Value"] === target);
    if (idx >= 0) this.cursor = idx;
  }

  /**
   * After a wheel press on another MDT page: if LMU's own menu took the press (its MFD was on the
   * pit page), the driver is setting up the stop in the game. MDT keeps that change and shows its
   * pit page; returns true. (It used to put the menu back, which fought the driver.)
   */
  async followLmuChange(base: PitMenuEntry[]): Promise<boolean> {
    if (!isNativeTauri() || !base.length) return false;
    const after = await invoke<PitMenuEntry[]>("lmu_pit_menu").catch(() => null);
    if (!after || !menuDiff(base, after).length) return false;
    this.applyMenu(after);
    mfdFollow.go("pitmenu");
    return true;
  }

  /**
   * A wheel/keyboard press. Handled here if this window shows the panel, otherwise relayed to the
   * window that does: exactly one window acts on each press (a shared "claimed" flag raced when
   * two windows got the press at the same instant, and the menu moved twice).
   */
  nav(dir: PitNav) {
    if (this.renderers > 0) this.handleNav(dir);
    else this.channel?.postMessage({ nav: dir });
  }

  private handleNav(dir: PitNav) {
    if (this.renderers === 0) return;
    if (dir === "up" || dir === "down") this.moveCursor(dir === "up" ? -1 : 1);
    else void this.step(dir === "right" ? 1 : -1);
  }

  private moveCursor(d: -1 | 1) {
    const n = this.entries.length;
    for (let i = 1; i <= n; i++) {
      const j = this.cursor + d * i;
      if (j < 0 || j >= n) return; // no wrap-around, like LMU
      if (isAdjustable(this.entries[j])) {
        this.cursor = j;
        return;
      }
    }
  }

  /**
   * Left/right on the wheel. LMU may react to the same button itself (the driver keeps it bound in
   * LMU so the game works without MDT): MDT then follows the game instead of changing it again.
   * The first press of each hold checks that; repeats reuse the answer.
   */
  step(d: -1 | 1) {
    const entry = this.entries[this.cursor];
    if (!entry || !isAdjustable(entry)) return;
    const pressAt = performance.now();
    const firstOfHold = pressAt - this.lastPress > HOLD_GAP_MS;
    this.lastPress = pressAt;
    if (!firstOfHold && this.lmuDrives === true) {
      this.syncSoon();
      return;
    }
    if (!firstOfHold && this.lmuDrives === false) {
      // LMU's electronics page may be taking the repeats: then follow the game there.
      setTimeout(() => void electronics.followLmuChange(pressAt), LMU_REACTION_MS);
      return this.ownStep(entry, d);
    }
    const base = this.gameMenu;
    let followed = false;
    const run = this.queue.then(async () => {
      await sleep(LMU_REACTION_MS);
      const after = await invoke<PitMenuEntry[]>("lmu_pit_menu").catch(() => null);
      if (after && base.length && menuDiff(base, after).length) {
        this.lmuDrives = true;
        this.applyMenu(after);
        return;
      }
      this.lmuDrives = false;
      // LMU's MFD was on its electronics page and the press changed something there: the driver
      // is using the game's menu, so keep it and follow to the electronics page.
      followed = await electronics.followLmuChange(pressAt);
      if (followed) this.lmuDrives = null;
    });
    this.queue = run.catch(() => {});
    return run.then(() => (this.lmuDrives === false && !followed ? this.ownStep(entry, d) : undefined));
  }

  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private syncSoon() {
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => void this.refresh(), LMU_REACTION_MS);
  }

  /** Changes the selected row one option. Writes run one after another (each reads the live menu). */
  private ownStep(pressed: PitMenuEntry, d: -1 | 1) {
    // Show the change at once; the game's answer then replaces it.
    const at = this.entries.findIndex((e) => e["PMC Value"] === pressed["PMC Value"]);
    const entry = this.entries[at] ?? pressed;
    let i = entry.currentSetting + d;
    while (i >= 0 && i < entry.settings.length && !selectable(entry, i)) i += d;
    if (at >= 0 && i >= 0 && i < entry.settings.length) {
      this.entries[at] = { ...entry, currentSetting: i };
    }
    return this.write(() => invoke<PitMenuEntry[]>("lmu_pit_menu_set", { pmcValue: entry["PMC Value"], step: d }));
  }

  /** Several changes at once, `[[pmc, optionIndex], ...]` (used by voice commands). */
  applyChanges(changes: [number, number][]) {
    return this.write(() => invoke<PitMenuEntry[]>("lmu_pit_menu_apply", { changes }));
  }

  /** The live menu, read now (voice commands also work while the panel is not on screen). */
  async read(): Promise<PitMenuEntry[]> {
    const menu = await invoke<PitMenuEntry[]>("lmu_pit_menu");
    this.applyMenu(menu);
    return menu;
  }

  /** Seconds the game estimates for the stop as configured, or null. */
  async estimate(): Promise<number | null> {
    const est = await invoke<{ total?: number }>("lmu_pitstop_estimate").catch(() => null);
    return typeof est?.total === "number" ? est.total : null;
  }

  private write(op: () => Promise<PitMenuEntry[]>) {
    const run = this.queue.then(async () => {
      this.busy = true;
      try {
        this.applyMenu(await op());
        this.error = "";
      } catch (e) {
        this.error = String(e);
        void this.refresh();
        throw e;
      } finally {
        this.busy = false;
      }
    });
    this.queue = run.catch(() => {});
    return run;
  }
}

export const pitMenu = new PitMenuController();
