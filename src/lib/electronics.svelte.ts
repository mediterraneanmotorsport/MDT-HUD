// The car's electronics (TC, ABS, motor map, bias, regen, migration, ARB…) changed from MDT: the
// wheel's ▲▼◂▸ on the "Electrónica (ajustes)" MFD page, or by voice. LMU only lets them change
// through its own controls, so MDT presses the keyboard key LMU has bound to each action
// (src-tauri/src/lmu_keys.rs), only while the game is in front, and reads the result back from
// the telemetry.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { api, isNativeTauri } from "./api";
import { config, saveConfig } from "./config.svelte";
import { ELEC_LABELS, type ElecId, type ElecOrder } from "./elecVoice";
import { LMU_REACTION_MS, mfdFollow, pitMenu, type PitNav } from "./pitMenu.svelte";
import type { Player, Snapshot } from "./types";
import { isHybrid } from "./hybrid";

/** Presses closer than this to the previous one are the repeats of a held button. */
const HOLD_GAP_MS = 400;

type Reading = { t: number; v: Partial<Record<ElecId, number>> };

export interface ElecDef {
  id: ElecId;
  label: string;
  /** LMU action names for "up" and "down". */
  up: string;
  down: string;
  /** Live value from the telemetry, or null if the game does not report it. */
  read: (p: Player) => number | null;
  show: (p: Player) => string;
  /** The car has it. */
  has: (p: Player) => boolean;
}

const of = (v: number, max: number) => (max > 0 ? `${v}/${max}` : String(v));

export const ELEC: ElecDef[] = [
  { id: "tc", label: "TC", up: "Traction Control Up", down: "Traction Control Down", read: (p) => p.tc, show: (p) => of(p.tc, p.tcMax), has: (p) => p.tcMax > 0 },
  { id: "tcCut", label: "TC corte", up: "Traction Control 2 Up", down: "Traction Control 2 Down", read: (p) => p.tcCut, show: (p) => String(p.tcCut), has: (p) => p.tcMax > 0 },
  { id: "tcSlip", label: "TC slip", up: "Traction Control Slip Angle Up", down: "Traction Control Slip Angle Down", read: (p) => p.tcSlip, show: (p) => String(p.tcSlip), has: (p) => p.tcMax > 0 },
  { id: "abs", label: "ABS", up: "Antilock Brake System Up", down: "Antilock Brake System Down", read: (p) => p.abs, show: (p) => of(p.abs, p.absMax), has: (p) => p.absMax > 0 },
  { id: "motorMap", label: "Mapa motor", up: "Increment Motor Map", down: "Decrement Motor Map", read: (p) => p.motorMap, show: (p) => of(p.motorMap, p.motorMapMax), has: (p) => p.motorMapMax > 0 },
  { id: "regen", label: "Regeneración", up: "Increment Regeneration", down: "Decrement Regeneration", read: () => null /* telemetry only has the live kW harvested, not the setting */, show: (p) => `${Math.round(p.regenKw)} kW`, has: (p) => isHybrid(p) || p.regenKw > 0 },
  { id: "bias", label: "Reparto frenada", up: "Bias Forward", down: "Bias Rearward", read: (p) => Math.round(p.brakeBiasFront * 1000) / 10, show: (p) => `${(p.brakeBiasFront * 100).toFixed(1)}% del.`, has: () => true },
  { id: "migration", label: "Migración", up: "Brake Migration Forward", down: "Brake Migration Rearward", read: (p) => p.migration, show: (p) => String(p.migration), has: () => true },
  { id: "arbF", label: "Barra delantera", up: "Inc Front ARB", down: "Dec Front ARB", read: (p) => p.frontArb, show: (p) => String(p.frontArb), has: () => true },
  { id: "arbR", label: "Barra trasera", up: "Inc Rear ARB", down: "Dec Rear ARB", read: (p) => p.rearArb, show: (p) => String(p.rearArb), has: () => true },
  { id: "engineBrake", label: "Freno motor", up: "Engine Brake Map Up", down: "Engine Brake Map Down", read: () => null, show: () => "–", has: () => true },
];

const byId = (id: ElecId) => ELEC.find((d) => d.id === id)!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class ElectronicsController {
  /** LMU keyboard key (DirectInput scan code) per action name. */
  keys = $state<Record<string, number>>({});
  /** The keys were read from LMU at least once (it was running). */
  keysKnown = $state(false);
  cursor = $state<ElecId>("tc");
  /** Until when changes come from MDT itself (voice, profiles): the engineer does not announce them. */
  quietUntil = 0;
  error = $state("");
  busy = $state(false);

  private renderers = 0;
  private channel: BroadcastChannel | null = null;
  private keysAt = 0;
  private trackers = 0;
  private unlisten: Promise<UnlistenFn> | null = null;
  /** Electronics values of the last ~2 s of telemetry, to see what LMU changed after a press. */
  private history: Reading[] = [];
  private lastPress = 0;
  /** The pit menu as it was when the current hold started (what to put back if LMU changes it). */
  private pitGuard: typeof pitMenu.gameMenu = [];
  /** LMU reacts itself to the wheel's left/right (same buttons bound in the game); see pitMenu. */
  private lmuDrives: boolean | null = null;

  constructor() {
    if (typeof window !== "undefined" && "BroadcastChannel" in window) {
      this.channel = new BroadcastChannel("mdt_elecnav");
      this.channel.onmessage = (ev) => {
        if (ev.data?.nav) this.handleNav(ev.data.nav as PitNav);
      };
    }
  }

  /** Called by the panel while it is on screen. */
  attach(): () => void {
    this.renderers += 1;
    void this.loadKeys();
    const untrack = this.track();
    const unwatch = pitMenu.watch();
    return () => {
      this.renderers = Math.max(0, this.renderers - 1);
      untrack();
      unwatch();
    };
  }

  /** Records the electronics values from the telemetry while an MFD control page is shown. */
  track(): () => void {
    this.trackers += 1;
    if (this.trackers === 1 && isNativeTauri()) {
      this.unlisten = listen<Snapshot>("snapshot", (e) => {
        const p = e.payload?.player;
        if (!p) return;
        const v: Partial<Record<ElecId, number>> = {};
        for (const d of ELEC) {
          const x = d.read(p);
          if (x != null) v[d.id] = x;
        }
        const t = performance.now();
        this.history.push({ t, v });
        while (this.history.length && this.history[0].t < t - 2000) this.history.shift();
      });
    }
    return () => {
      this.trackers = Math.max(0, this.trackers - 1);
      if (this.trackers === 0 && this.unlisten) {
        void this.unlisten.then((f) => f());
        this.unlisten = null;
        this.history = [];
      }
    };
  }

  /** Electronics that changed since just before `pressAt`, with the direction they moved. */
  changedSince(pressAt: number): { id: ElecId; dir: 1 | -1 }[] {
    const base = [...this.history].reverse().find((r) => r.t <= pressAt - 30);
    const now = this.history[this.history.length - 1];
    if (!base || !now || now === base) return [];
    return (Object.keys(now.v) as ElecId[])
      .filter((id) => base.v[id] != null && now.v[id] !== base.v[id])
      .map((id) => ({ id, dir: (now.v[id]! > base.v[id]! ? 1 : -1) as 1 | -1 }));
  }

  /**
   * After a wheel press on another MDT page: if LMU's MFD was on its electronics page and changed
   * something there, the driver is using the game's menu: keep it and show MDT's electronics page.
   * Returns true if it did. (It used to press the opposite key, which fought the driver.)
   */
  async followLmuChange(pressAt: number): Promise<boolean> {
    if (!this.changedSince(pressAt).length) return false;
    mfdFollow.go("elecctl");
    return true;
  }

  /** Reads which actions have a keyboard key in LMU (cached for 10 s unless forced). */
  async loadKeys(force = false) {
    if (!isNativeTauri() || (!force && Date.now() - this.keysAt < 10_000)) return;
    this.keysAt = Date.now();
    try {
      const c = await invoke<any>("lmu_controls");
      const input: Record<string, unknown> = c?.allControls?.keyboard?.Input ?? {};
      const keys: Record<string, number> = {};
      for (const d of ELEC) {
        for (const a of [d.up, d.down]) if (typeof input[a] === "number" && (input[a] as number) > 0) keys[a] = input[a] as number;
      }
      this.keys = keys;
      this.keysKnown = true;
    } catch {
      // LMU closed: keep what we had
    }
  }

  /** Actions with no keyboard key in LMU (MDT cannot press them). */
  missing(): string[] {
    return ELEC.flatMap((d) => [d.up, d.down]).filter((a) => !this.keys[a]);
  }

  /** Rows the car has, in LMU's order. */
  rows(p: Player | null | undefined): ElecDef[] {
    return p ? ELEC.filter((d) => d.has(p)) : [];
  }

  /** A wheel press, handled by the window that shows the panel (as for the pit menu). */
  nav(dir: PitNav) {
    if (this.renderers > 0) this.handleNav(dir);
    else this.channel?.postMessage({ nav: dir });
  }

  private async handleNav(dir: PitNav) {
    if (this.renderers === 0) return;
    const pressAt = performance.now();
    const pitBase = pitMenu.gameMenu;
    const p = (await api.getSnapshot().catch(() => null))?.player;
    const rows = this.rows(p);
    if (!rows.length) return;
    const at = Math.max(0, rows.findIndex((d) => d.id === this.cursor));
    if (dir === "up" || dir === "down") {
      this.cursor = rows[Math.min(rows.length - 1, Math.max(0, at + (dir === "up" ? -1 : 1)))].id;
    } else {
      void this.step(rows[at].id, dir === "right" ? 1 : -1, pressAt, pitBase);
    }
  }

  /**
   * Left/right on the wheel. If LMU itself reacts to the same button (it stays bound in the game),
   * MDT follows the game; if LMU's hidden MFD took it on its pit page, that change is undone; else
   * MDT presses the key. The first press of each hold checks; repeats reuse the answer.
   */
  private async step(id: ElecId, d: 1 | -1, pressAt: number, pitBase: typeof pitMenu.gameMenu) {
    const firstOfHold = pressAt - this.lastPress > HOLD_GAP_MS;
    this.lastPress = pressAt;
    if (firstOfHold) this.pitGuard = pitBase;
    if (!firstOfHold && this.lmuDrives === true) return;
    if (!firstOfHold && this.lmuDrives === false) {
      await this.press(id, d).catch(() => {});
      // LMU's pit page may be taking the repeats: then follow the game there.
      setTimeout(() => void pitMenu.followLmuChange(this.pitGuard), LMU_REACTION_MS);
      return;
    }
    await sleep(LMU_REACTION_MS);
    const changed = this.changedSince(pressAt);
    if (changed.length) {
      this.lmuDrives = true;
      const p = (await api.getSnapshot().catch(() => null))?.player;
      if (this.rows(p).some((r) => r.id === changed[0].id)) this.cursor = changed[0].id;
      return;
    }
    // LMU's MFD was on its pit page and the press changed the stop there: the driver is setting up
    // the stop in the game, so keep it and follow to the pit page instead of pressing a key.
    if (await pitMenu.followLmuChange(this.pitGuard)) {
      this.lmuDrives = null;
      return;
    }
    this.lmuDrives = false;
    await this.press(id, d).catch(() => {});
  }

  /** Presses the up/down key of `id` |n| times. */
  async press(id: ElecId, n: number): Promise<void> {
    const d = byId(id);
    const action = n > 0 ? d.up : d.down;
    await this.loadKeys();
    const code = this.keys[action];
    if (!code) {
      this.error = `Sin tecla en LMU para «${action}»: Ajustes → Volante → Preparar teclas de electrónica`;
      throw new Error(this.error);
    }
    try {
      await invoke<number>("lmu_press_key", { code, times: Math.min(40, Math.abs(n)) });
      this.error = "";
    } catch (e) {
      this.error = String(e);
      throw e;
    }
  }

  private async read(id: ElecId): Promise<number | null> {
    const p = (await api.getSnapshot().catch(() => null))?.player;
    return p ? byId(id).read(p) : null;
  }

  /**
   * Carries out a voice order, pressing one step at a time and reading the telemetry back, so it
   * works whatever the car's step size (bias moves 0.2 % or 0.5 % depending on the car).
   * Returns the radio reply.
   */
  async apply(order: ElecOrder): Promise<string> {
    this.quietUntil = performance.now() + 60_000;
    try {
      return await this.applyOne(order);
    } finally {
      this.quietUntil = performance.now() + 2500;
    }
  }

  private async applyOne(order: ElecOrder): Promise<string> {
    const d = byId(order.id);
    const name = ELEC_LABELS[order.id];
    const p = (await api.getSnapshot().catch(() => null))?.player;
    if (!p) return "No veo el coche en pista.";
    if (!d.has(p)) return `Este coche no tiene ${name} ajustable.`;
    this.busy = true;
    try {
      if (order.target != null && d.read(p) == null) {
        return `El juego no me dice el valor del ${name}: pídeme subirlo o bajarlo.`;
      }
      if (order.target == null) {
        const n = order.delta ?? 1;
        const before = d.read(p);
        await this.press(order.id, n);
        await sleep(250);
        const after = await this.read(order.id);
        if (after == null || before == null) return `Hecho, ${name} ${n > 0 ? "más" : "menos"} ${Math.abs(n)}.`;
        if (after === before) return `El ${name} ya está en el ${n > 0 ? "máximo" : "mínimo"}: ${fmt(order.id, after)}.`;
        return `${cap(name)} en ${fmt(order.id, after)}.`;
      }
      const target = order.target;
      let cur = d.read(p)!;
      let prevDiff = target - cur;
      let stuck = 0;
      for (let i = 0; i < 40 && Math.abs(target - cur) > 0.05; i++) {
        const dir = target > cur ? 1 : -1;
        await this.press(order.id, dir);
        await sleep(140);
        const now = await this.read(order.id);
        if (now == null) break;
        if (now === cur) {
          if (++stuck >= 2) break; // at the end of its range
          continue;
        }
        stuck = 0;
        const diff = target - now;
        if (Math.sign(diff) !== Math.sign(prevDiff) && diff !== 0) {
          // Went past it (the step does not land on the value): keep the closer one.
          if (Math.abs(diff) > Math.abs(prevDiff)) {
            await this.press(order.id, -dir);
            await sleep(140);
            cur = (await this.read(order.id)) ?? now;
          } else cur = now;
          break;
        }
        cur = now;
        prevDiff = diff;
      }
      return Math.abs(cur - target) <= 0.05
        ? `${cap(name)} en ${fmt(order.id, cur)}.`
        : `${cap(name)} en ${fmt(order.id, cur)}, lo más cerca de ${fmt(order.id, target)} que permite el coche.`;
    } catch (e) {
      return String(e).includes("primer plano")
        ? "No puedo tocar la electrónica si Le Mans Ultimate no está en primer plano."
        : `No he podido cambiar ${name}: ${this.error || String(e)}`;
    } finally {
      this.busy = false;
    }
  }

  // ---------------------------------------------------------------- profiles

  profiles(): Record<string, Record<string, number>> {
    return config.value.aiEngineer?.elecProfiles ?? {};
  }

  /** Saves the car's current electronics as profile `name`. Returns the values saved. */
  saveProfile(name: string, p: Player | null | undefined): Record<string, number> | null {
    const cfg = config.value.aiEngineer;
    const clean = name.trim();
    if (!cfg || !p || !clean) return null;
    const values: Record<string, number> = {};
    for (const d of this.rows(p)) {
      const v = d.read(p);
      if (v != null) values[d.id] = v;
    }
    cfg.elecProfiles = { ...(cfg.elecProfiles ?? {}), [clean]: values };
    saveConfig();
    return values;
  }

  deleteProfile(name: string) {
    const cfg = config.value.aiEngineer;
    if (!cfg?.elecProfiles?.[name]) return;
    const { [name]: _, ...rest } = cfg.elecProfiles;
    cfg.elecProfiles = rest;
    saveConfig();
  }

  /** The saved profile whose name is said in `text` (accents and case ignored). */
  findProfile(text: string): string | null {
    const norm = (t: string) => t.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").trim();
    const said = norm(text);
    return Object.keys(this.profiles()).find((n) => said.includes(norm(n))) ?? null;
  }

  /** Sets every value of profile `name` the car has, one after another. Returns the radio reply. */
  async loadProfile(name: string): Promise<string> {
    const profile = this.profiles()[name];
    if (!profile) return `No tengo guardada la electrónica «${name}».`;
    const p = (await api.getSnapshot().catch(() => null))?.player;
    if (!p) return "No veo el coche en pista.";
    this.quietUntil = performance.now() + 120_000;
    try {
      const done: ElecId[] = [];
      for (const d of this.rows(p)) {
        const target = profile[d.id];
        if (target == null || d.read(p) === target) continue;
        const reply = await this.applyOne({ id: d.id, target });
        if (/primer plano|Sin tecla|No he podido/.test(reply)) return reply;
        done.push(d.id);
      }
      if (!done.length) return `Ya tenías la electrónica «${name}».`;
      const after = (await api.getSnapshot().catch(() => null))?.player;
      const list = done.map((id) => `${ELEC_LABELS[id]} ${after ? fmt(id, byId(id).read(after) ?? 0) : ""}`.trim());
      return `Electrónica «${name}» cargada: ${list.join(", ")}.`;
    } finally {
      this.quietUntil = performance.now() + 2500;
    }
  }
}

function fmt(id: ElecId, v: number): string {
  if (id === "bias") return `${v.toFixed(1).replace(".0", "")} por ciento delante`;
  if (id === "regen") return `${v} kilovatios`;
  return String(v);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const electronics = new ElectronicsController();
