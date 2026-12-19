import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { api, isNativeTauri } from "./api";
import { aiEngineer } from "./aiEngineer.svelte";
import { radio } from "./radioPolicy.svelte";
import { applyCompleteOverlayTheme, config, cycleNextProfile, DEFAULT_ONBOARD_FX, saveConfig, type PresetThemeId } from "./config.svelte";
import { electronics } from "./electronics.svelte";
import { fuelPage } from "./fuelPage.svelte";
import { mfdFollow, pitMenu, type PitNav } from "./pitMenu.svelte";
import { toasts } from "./toasts.svelte";
import type { Snapshot } from "./types";

export type WheelGlobalAction =
  | "toggleOverlay"
  | "toggleSpotter"
  | "nextProfile"
  | "markLapNote"
  | "aiEngineerReport"
  | "aiEngineerPtt"
  | "toggleFx"
  | "mfdUp"
  | "mfdDown"
  | "mfdLeft"
  | "mfdRight";

/** MFD panel navigation (pit menu): held buttons repeat, like LMU's own pit menu buttons. */
const MFD_NAV: Partial<Record<WheelGlobalAction, PitNav>> = {
  mfdUp: "up",
  mfdDown: "down",
  mfdLeft: "left",
  mfdRight: "right",
};
/** The clean-HUD key as a KeyboardEvent.code ("F10", "a" → "KeyA", "7" → "Digit7"). */
function panicCode(key: string | undefined): string {
  const k = (key || "F10").trim();
  if (/^[a-z]$/i.test(k)) return `Key${k.toUpperCase()}`;
  if (/^[0-9]$/.test(k)) return `Digit${k}`;
  return k;
}

const REPEAT_DELAY_MS = 380;
const REPEAT_EVERY_MS = 95;

export type MfdPageId =
  | "dashboard"
  | "relative"
  | "standings"
  | "damage"
  | "tyres"
  | "fuel"
  | "liftcoast"
  | "pacecatch"
  | "tracklimits"
  | "electronics"
  | "radar"
  | "laptiming"
  | "trackmap"
  | "inputs"
  | "stintplanner"
  | "pitmenu"
  | "elecctl"
  | "carburante"
  | "customdash";

export interface MfdPageDef {
  id: MfdPageId;
  short: string;
  shortTitle: string;
  title: string;
  description: string;
}

export const ALL_MOBILE_PAGES: MfdPageDef[] = [
  {
    id: "dashboard",
    short: "Dashboard DDU",
    shortTitle: "DASHBOARD DDU",
    title: "Cuadro de Mandos (Dashboard)",
    description: "Velocidad, marcha, luces LED de RPM, pedales y volante a pantalla completa.",
  },
  {
    id: "relative",
    short: "Relativo",
    shortTitle: "RELATIVO",
    title: "Relativo en Pista",
    description: "Coches cercanos en pista, diferencias en vivo, doblados y energía.",
  },
  {
    id: "standings",
    short: "Clasificación",
    shortTitle: "CLASIFICACIÓN",
    title: "Clasificación (Standings)",
    description: "Torre de tiempos de tu categoría y rivales con paradas y neumáticos.",
  },
  {
    id: "damage",
    short: "Daños",
    shortTitle: "DAÑOS DEL COCHE",
    title: "Daños del Coche",
    description: "Silueta detallada de daños de aerodinámica, alerones y suspensión.",
  },
  {
    id: "tyres",
    short: "Neumáticos",
    shortTitle: "NEUMÁTICOS Y FRENOS",
    title: "Neumáticos y Frenos",
    description: "Temperaturas, desgaste, ritmo por vuelta, vueltas restantes y frenos.",
  },
  {
    id: "fuel",
    short: "Combustible",
    shortTitle: "COMBUSTIBLE Y ENERGÍA",
    title: "Combustible y Energía",
    description: "Autonomía de combustible/energía, consumo por vuelta y parada estimada.",
  },
  {
    id: "liftcoast",
    short: "Lift & Coast",
    shortTitle: "LIFT & COAST",
    title: "Ahorro Lift & Coast",
    description: "Objetivo de ahorro por vuelta y regeneración híbrida ERS.",
  },
  {
    id: "pacecatch",
    short: "Cazador",
    shortTitle: "CAZADOR DE RIVALES",
    title: "Cazador de Rivales",
    description: "Vueltas estimadas para dar caza al coche de delante o ser alcanzado.",
  },
  {
    id: "tracklimits",
    short: "Límites",
    shortTitle: "LÍMITES DE PISTA",
    title: "Límites de Pista",
    description: "Contador de avisos y puntos de sanción por Track Limits.",
  },
  {
    id: "electronics",
    short: "Electrónica",
    shortTitle: "ELECTRÓNICA DEL COCHE",
    title: "Electrónica (TC / ABS / Mapa)",
    description: "Control de tracción, ABS, mapa motor, reparto de frenada y ARB.",
  },
  {
    id: "laptiming",
    short: "Tiempos Vuelta",
    shortTitle: "TIEMPOS Y SECTORES",
    title: "Tiempos por Vuelta y Sectores",
    description: "Tiempo actual, última vuelta, mejor vuelta y parciales S1/S2/S3.",
  },
  {
    id: "radar",
    short: "Radar",
    shortTitle: "RADAR SPOTTER",
    title: "Radar de Proximidad",
    description: "Vista cenital de coches en paralelo a izquierda y derecha.",
  },
  {
    id: "trackmap",
    short: "Mapa Circuito",
    shortTitle: "MAPA DEL CIRCUITO",
    title: "Mapa del Circuito en Vivo",
    description: "Trazado del circuito con posición GPS de todos los rivales y compañeros MDT.",
  },
  {
    id: "inputs",
    short: "Pedales/Volante",
    shortTitle: "TELEMETRÍA PEDALES",
    title: "Gráfico de Pedales y Dirección",
    description: "Traza en tiempo real de acelerador, freno, embrague y giro de volante.",
  },
  {
    id: "stintplanner",
    short: "Estrategia WEC",
    shortTitle: "ESTRATEGIA Y STINTS",
    title: "Calculadora de Estrategia y Stints WEC",
    description: "Paradas necesarias, repostaje exacto por parada, splash final y ahorro.",
  },
  {
    id: "pitmenu",
    short: "Parada en boxes",
    shortTitle: "PARADA EN BOXES",
    title: "Parada en Boxes (menú de LMU)",
    description: "Energía, neumáticos, presiones, alerón y frenos de la próxima parada, cambiados desde el volante.",
  },
  {
    id: "elecctl",
    short: "Electrónica (ajustes)",
    shortTitle: "ELECTRÓNICA",
    title: "Electrónica (ajustes desde el volante)",
    description: "TC, ABS, mapa motor, reparto y migración de frenada, regeneración y barras, cambiados desde el volante.",
  },
  {
    id: "carburante",
    short: "Carburante",
    shortTitle: "CARBURANTE",
    title: "Carburante y energía para acabar",
    description: "Consumo por vuelta, vueltas que te quedan y la energía justa para terminar, que puedes poner en la parada desde el volante.",
  },
  {
    id: "customdash",
    short: "Dash Studio",
    shortTitle: "MDT DASH STUDIO",
    title: "Mi Dashboard Personalizado (Dash Studio)",
    description: "Tu volante o DDU personalizado diseñado en MDT Dash Studio a pantalla completa.",
  },
];

export const DEFAULT_MOBILE_PAGE_IDS: MfdPageId[] = [
  "dashboard",
  "relative",
  "standings",
  "damage",
  "tyres",
  "fuel",
  "liftcoast",
  "pacecatch",
];

// Backwards-compatible export for components iterating over all known definitions
export const MFD_PAGES = ALL_MOBILE_PAGES;

export interface WheelButtonBind {
  kind: "gamepad" | "key";
  gamepadIndex?: number;
  buttonIndex?: number;
  gamepadId?: string;
  key?: string;
  label: string;
}

/** A wheel or button box read through Windows Raw Input (src-tauri/src/wheel_input.rs). */
interface NativeWheelDevice {
  id: string;
  index: number;
  buttons: number;
  hats: number;
}

/** Raw Input devices get indexes from here, apart from the Gamepad API's 0–3. */
const NATIVE_INDEX_BASE = 100;
/** Hat/D-pad directions come as buttons from this index: up, right, down, left. */
const HAT_BASE = 200;

export function buttonName(bi: number): string {
  return bi >= HAT_BASE && bi < HAT_BASE + 4 ? `Cruceta ${["▲", "▶", "▼", "◀"][bi - HAT_BASE]}` : `Botón ${bi + 1}`;
}

const shortName = (id: string, index: number) => id.replace(/\s*\([^)]*\)\s*/g, "").trim() || `Volante/Mando #${index + 1}`;

/** Same physical device: equal ids, or the same "Vendor: xxxx Product: yyyy" in both. */
function sameDevice(a: string | undefined, b: string): boolean {
  if (!a) return false;
  if (a === b) return true;
  const key = (id: string) => id.match(/Vendor:\s*([0-9a-f]+)\s*Product:\s*([0-9a-f]+)/i)?.slice(1).join(":").toLowerCase();
  const ka = key(a);
  return !!ka && ka === key(b);
}

const STORAGE_KEY = "mdt_wheel_mfd_v3";

export const MOBILE_SERVER_BASE =
  typeof window !== "undefined" && isNativeTauri() && location.port !== "1420"
    ? "http://127.0.0.1:1420"
    : "";

class WheelController {
  pageIndex = $state(0);
  enabledPageIds = $state<MfdPageId[]>([...DEFAULT_MOBILE_PAGE_IDS]);
  mobileTheme = $state<PresetThemeId>("mdt-aura");
  autoPopups = $state(false);
  learning = $state<"next" | "prev" | WheelGlobalAction | null>(null);
  nextBind = $state<WheelButtonBind | null>({
    kind: "key",
    key: "PageDown",
    label: "Tecla AvPág",
  });
  prevBind = $state<WheelButtonBind | null>({
    kind: "key",
    key: "PageUp",
    label: "Tecla RePág",
  });
  /** #19 Global Steering Wheel Button Actions */
  actionBinds = $state<Record<WheelGlobalAction, WheelButtonBind | null>>({
    toggleOverlay: null,
    toggleSpotter: null,
    nextProfile: null,
    markLapNote: null,
    aiEngineerReport: null,
    aiEngineerPtt: null,
    toggleFx: null,
    mfdUp: null,
    mfdDown: null,
    mfdLeft: null,
    mfdRight: null,
  });
  /** Hide LMU's own MFD while the MDT MFD panel is on screen. */
  hideLmuMfd = $state(false);
  private holdStart = new Map<string, number>();
  private lastRepeat = new Map<string, number>();
  telemetryMarks = $state<{ time: string; label: string }[]>([]);
  connectedGamepads = $state<string[]>([]);
  mobileUrl = $state(
    typeof window !== "undefined" && location.hostname && location.hostname !== "localhost" && location.hostname !== "127.0.0.1"
      ? `http://${location.hostname}:1420/#mobile`
      : "http://127.0.0.1:1420/#mobile",
  );
  pitwallUrl = $state(
    typeof window !== "undefined" && location.hostname && location.hostname !== "localhost" && location.hostname !== "127.0.0.1"
      ? `http://${location.hostname}:1420/#pitwall`
      : "http://127.0.0.1:1420/#pitwall",
  );
  lanIps = $state<string[]>([]);
  selectedIp = $state<string>("");
  firewallOpen = $state<boolean>(true);
  firewallBusy = $state<boolean>(false);
  lastPressedInfo = $state<string>("");

  private channel: BroadcastChannel | null = null;
  private prevPressed = new Map<string, boolean>();
  private baselinePressed = new Set<string>();
  private nativeDevices: NativeWheelDevice[] = [];
  private nativeDown = new Map<string, { gi: number; id: string; bi: number }>();
  private lastSyncSent = 0;
  private lastKnownSeq = 0;
  private lastKnownConfigSeq = 0;
  private started = false;

  get activePages(): MfdPageDef[] {
    const list = this.enabledPageIds
      .map((id) => ALL_MOBILE_PAGES.find((p) => p.id === id))
      .filter((p): p is MfdPageDef => !!p);
    return list.length > 0 ? list : [ALL_MOBILE_PAGES[0]];
  }

  get availableToAdd(): MfdPageDef[] {
    return ALL_MOBILE_PAGES.filter((p) => !this.enabledPageIds.includes(p.id));
  }

  get page(): MfdPageId {
    const pages = this.activePages;
    return pages[this.pageIndex % pages.length]?.id ?? "dashboard";
  }

  set page(val: MfdPageId | number) {
    const pages = this.activePages;
    if (typeof val === "number") {
      this.pageIndex = ((val % pages.length) + pages.length) % pages.length;
    } else {
      const idx = pages.findIndex((p) => p.id === val);
      if (idx >= 0) this.pageIndex = idx;
    }
  }

  constructor() {
    if (typeof window !== "undefined") {
      this.loadStored();
    }
    // The driver changed something in LMU's own MFD: show the matching MDT page (if it has it).
    mfdFollow.go = (page) => {
      if (this.activePages.some((p) => p.id === page) && this.page !== page) this.setPage(page as MfdPageId);
    };
  }

  formatBinding(b: WheelButtonBind | null): string {
    if (!b) return "Sin asignar";
    // Older saves carry "Tecla AvPág (o asigna botón del volante)".
    const label = b.label?.replace(/\s*\(o asigna botón del volante\)$/, "");
    return label || (b.kind === "key" ? `Tecla ${b.key}` : `Botón ${(b.buttonIndex ?? 0) + 1}`);
  }

  private loadStored() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.enabledPageIds) && parsed.enabledPageIds.length > 0) {
        const valid = parsed.enabledPageIds.filter((id: string) =>
          ALL_MOBILE_PAGES.some((p) => p.id === id),
        ) as MfdPageId[];
        if (valid.length > 0) this.enabledPageIds = valid;
      }
      if (typeof parsed.mobileTheme === "string") {
        this.mobileTheme = parsed.mobileTheme as PresetThemeId;
      }
      if (typeof parsed.autoPopups === "boolean") {
        this.autoPopups = parsed.autoPopups;
      }
      if (typeof parsed.pageIndex === "number") {
        const len = this.activePages.length;
        this.pageIndex = ((parsed.pageIndex % len) + len) % len;
      }
      if ("nextBind" in parsed) this.nextBind = parsed.nextBind;
      if ("prevBind" in parsed) this.prevBind = parsed.prevBind;
      if (parsed.actionBinds && typeof parsed.actionBinds === "object") {
        this.actionBinds = { ...this.actionBinds, ...parsed.actionBinds };
      }
      if (typeof parsed.hideLmuMfd === "boolean") this.hideLmuMfd = parsed.hideLmuMfd;
      if (Array.isArray(parsed.telemetryMarks)) {
        this.telemetryMarks = parsed.telemetryMarks.slice(0, 30);
      }
    } catch {
      // ignore
    }
  }

  /** Tells Raw Input which keys are bound (KeyboardEvent.code), so they work with LMU in front. */
  syncWatchedKeys() {
    if (!isNativeTauri() || typeof location === "undefined" || location.hash.startsWith("#overlay")) return;
    const codes = [this.nextBind, this.prevBind, ...Object.values(this.actionBinds)]
      .filter((b): b is WheelButtonBind => b?.kind === "key" && !!b.key)
      .map((b) => b.key!);
    const panic = panicCode(config.value.general.panicModeKey);
    if (panic) codes.push(panic);
    void invoke("set_watched_keys", { codes }).catch(() => {});
  }

  private saveStored() {
    this.syncWatchedKeys();
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          pageIndex: this.pageIndex,
          enabledPageIds: this.enabledPageIds,
          mobileTheme: this.mobileTheme,
          autoPopups: this.autoPopups,
          nextBind: this.nextBind,
          prevBind: this.prevBind,
          actionBinds: this.actionBinds,
          hideLmuMfd: this.hideLmuMfd,
          telemetryMarks: this.telemetryMarks.slice(0, 30),
        }),
      );
    } catch {
      // ignore
    }
  }

  private syncConfigToServer() {
    this.saveStored();
    this.channel?.postMessage({
      page: this.pageIndex,
      pages: $state.snapshot(this.enabledPageIds),
      mobileTheme: this.mobileTheme,
      autoPopups: this.autoPopups,
    });
    void fetch(`${MOBILE_SERVER_BASE}/__mobile_state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        page: this.pageIndex,
        pages: $state.snapshot(this.enabledPageIds),
        mobileTheme: this.mobileTheme,
        autoPopups: this.autoPopups,
      }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (typeof d.pageSeq === "number") this.lastKnownSeq = d.pageSeq;
        if (typeof d.configSeq === "number") this.lastKnownConfigSeq = d.configSeq;
      })
      .catch(() => {});
  }

  movePage(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= this.enabledPageIds.length) return;
    const currentId = this.page;
    const copy = [...this.enabledPageIds];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    this.enabledPageIds = copy;
    const newIdx = copy.indexOf(currentId);
    if (newIdx >= 0) this.pageIndex = newIdx;
    this.syncConfigToServer();
  }

  removePage(id: MfdPageId) {
    if (this.enabledPageIds.length <= 1) return; // Keep at least 1 page
    const copy = this.enabledPageIds.filter((x) => x !== id);
    if (copy.length === 0) return;
    this.enabledPageIds = copy;
    if (this.pageIndex >= copy.length) {
      this.pageIndex = copy.length - 1;
    }
    this.syncConfigToServer();
  }

  addPage(id: MfdPageId) {
    if (this.enabledPageIds.includes(id)) return;
    this.enabledPageIds = [...this.enabledPageIds, id];
    this.syncConfigToServer();
  }

  /** Atomically adds a page (if needed), switches to it, and optionally pushes the latest appConfig in a single request. */
  activatePage(id: MfdPageId, appConfig?: unknown) {
    if (!this.enabledPageIds.includes(id)) {
      this.enabledPageIds = [...this.enabledPageIds, id];
    }
    const idx = this.enabledPageIds.indexOf(id);
    if (idx >= 0) {
      this.pageIndex = idx;
    }
    this.saveStored();
    const payload: Record<string, unknown> = {
      page: this.pageIndex,
      pages: $state.snapshot(this.enabledPageIds),
      mobileTheme: this.mobileTheme,
      autoPopups: this.autoPopups,
    };
    if (appConfig) payload.appConfig = appConfig;
    this.channel?.postMessage(payload);
    void fetch(`${MOBILE_SERVER_BASE}/__mobile_state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })
      .then((r) => r.json())
      .then((d) => {
        if (typeof d.pageSeq === "number") this.lastKnownSeq = d.pageSeq;
        if (typeof d.configSeq === "number") this.lastKnownConfigSeq = d.configSeq;
      })
      .catch(() => {});
  }

  resetPages() {
    this.enabledPageIds = [...DEFAULT_MOBILE_PAGE_IDS];
    this.pageIndex = 0;
    this.syncConfigToServer();
  }

  setMobileTheme(theme: PresetThemeId, syncPcTheme = true) {
    this.mobileTheme = theme;
    this.syncConfigToServer();
    if (syncPcTheme) {
      applyCompleteOverlayTheme(theme, true);
    }
  }

  setAutoPopups(val: boolean) {
    this.autoPopups = val;
    this.syncConfigToServer();
  }

  startHost() {
    if (this.started || typeof window === "undefined") return;
    this.started = true;

    void this.fetchMobileInfo();
    const isClientView =
      location.hash.startsWith("#mobile") ||
      location.hash.startsWith("#dash") ||
      location.hash.startsWith("#pitwall") ||
      location.pathname === "/mobile" ||
      location.pathname === "/dash" ||
      /android|iphone|ipod/i.test(navigator.userAgent);

    const isOverlayWindow = location.hash.startsWith("#overlay");

    if (!isClientView && !isOverlayWindow) {
      // Only the PC Companion pushes initial config on startup
      this.syncConfigToServer();
      setInterval(() => {
        void this.fetchMobileInfo();
      }, 5000);
    }

    if ("BroadcastChannel" in window) {
      this.channel = new BroadcastChannel("mdt_mfd_channel");
      this.channel.onmessage = (ev) => {
        if (Array.isArray(ev.data?.pages) && ev.data.pages.length > 0) {
          this.enabledPageIds = ev.data.pages;
        }
        if (typeof ev.data?.mobileTheme === "string") {
          this.mobileTheme = ev.data.mobileTheme;
        }
        if (typeof ev.data?.page === "number") {
          const len = this.activePages.length;
          this.pageIndex = ((ev.data.page % len) + len) % len;
        }
        if ("nextBind" in (ev.data ?? {})) {
          this.nextBind = ev.data.nextBind;
        }
        if ("prevBind" in (ev.data ?? {})) {
          this.prevBind = ev.data.prevBind;
        }
        if ("actionBinds" in (ev.data ?? {})) {
          this.actionBinds = { ...this.actionBinds, ...ev.data.actionBinds };
        }
        if (typeof ev.data?.hideLmuMfd === "boolean") {
          this.hideLmuMfd = ev.data.hideLmuMfd;
        }
      };
    }

    const triggerWheelPage = (dir: 1 | -1) => {
      // Cross-window dedup so Companion + Overlay never double-step on the same wheel press
      try {
        const nowMs = Date.now();
        const lastMs = Number(localStorage.getItem("mdt_wheel_last_step") || "0");
        if (nowMs - lastMs < 260) return;
        localStorage.setItem("mdt_wheel_last_step", String(nowMs));
      } catch {}
      if (dir === 1) this.nextPage();
      else this.prevPage();
    };

    const triggerGlobalAction = (action: WheelGlobalAction) => {
      try {
        const nowMs = Date.now();
        const k = `mdt_wheel_act_${action}`;
        const lastMs = Number(localStorage.getItem(k) || "0");
        if (nowMs - lastMs < (MFD_NAV[action] ? 60 : 350)) return;
        localStorage.setItem(k, String(nowMs));
      } catch {}
      const navDir = MFD_NAV[action];
      if (navDir) {
        // Only the page on screen acts (each controller ignores presses while it is not shown).
        pitMenu.nav(navDir);
        electronics.nav(navDir);
        fuelPage.nav(navDir);
        return;
      }
      if (action === "toggleOverlay") {
        void api.getStatus().then((st) => api.setOverlayVisible(!st.overlayVisible)).catch(() => {});
        toasts.push("Overlay alternado desde volante", { kind: "info", durationMs: 2000 });
      } else if (action === "toggleSpotter") {
        const muted = radio.toggleSilence();
        toasts.push(muted ? "🔇 Radio en silencio (solo coches al lado)" : "🎙️ Radio activa de nuevo", { kind: "info", durationMs: 2200 });
      } else if (action === "nextProfile") {
        cycleNextProfile();
        const activeName = config.value.profiles[config.value.activeProfile]?.name ?? "Perfil";
        toasts.push(`🗂️ Perfil: ${activeName}`, { kind: "success", durationMs: 2200 });
      } else if (action === "markLapNote") {
        const stamp = new Date().toTimeString().slice(0, 8);
        this.telemetryMarks = [{ time: stamp, label: `Marca volante (${stamp})` }, ...this.telemetryMarks.slice(0, 29)];
        this.saveStored();
        toasts.push(`📌 Marca de telemetría guardada (${stamp})`, { kind: "success", durationMs: 2400 });
      } else if (action === "aiEngineerReport") {
        toasts.push("🧠 Pidiendo informe táctico al Ingeniero IA...", { kind: "info", durationMs: 2200 });
        void api.getSnapshot().then((s) => aiEngineer.ask("", s)).catch(() => aiEngineer.ask("", null));
      } else if (action === "aiEngineerPtt") {
        toasts.push("🎙️ Radio PTT activa: habla mientras mantienes pulsado...", { kind: "info", durationMs: 2000 });
        void api.getSnapshot().then((s) => aiEngineer.beginPushToTalk(s)).catch(() => aiEngineer.beginPushToTalk(null));
      } else if (action === "toggleFx") {
        if (!config.value.general.onboardFx) {
          config.value.general.onboardFx = { ...DEFAULT_ONBOARD_FX };
        }
        config.value.general.onboardFx.enabled = !config.value.general.onboardFx.enabled;
        saveConfig();
        if (isNativeTauri()) void invoke("fx_set_enabled", { enabled: config.value.general.onboardFx.enabled }).catch(() => {});
        toasts.push(
          config.value.general.onboardFx.enabled ? "🎥 FX Onboard ACTIVADO" : "🎥 FX Onboard DESACTIVADO",
          { kind: "info", durationMs: 2000 },
        );
      }
    };

    const assignLearnedBind = (bind: WheelButtonBind) => {
      const target = this.learning;
      if (!target) return;
      if (target === "next") this.nextBind = bind;
      else if (target === "prev") this.prevBind = bind;
      else this.actionBinds = { ...this.actionBinds, [target]: bind };
      this.learning = null;
      this.saveStored();
      this.channel?.postMessage({
        nextBind: $state.snapshot(this.nextBind),
        prevBind: $state.snapshot(this.prevBind),
        actionBinds: $state.snapshot(this.actionBinds),
      });
    };

    const keyIs = (b: WheelButtonBind | null | undefined, code: string, key: string) =>
      b?.kind === "key" && (code === b.key || key === b.key);

    /** A key going down or up, from this window or from Raw Input. True if it was bound. */
    const onKey = (code: string, key: string, down: boolean, repeat: boolean): boolean => {
      if (!down) {
        if (keyIs(this.actionBinds.aiEngineerPtt, code, key)) void aiEngineer.endPushToTalk();
        return false;
      }
      if (panicCode(config.value.general.panicModeKey) === code) {
        if (!repeat) void emit("panic-mode-toggle");
        return true;
      }
      if (keyIs(this.nextBind, code, key)) {
        triggerWheelPage(1);
        return true;
      }
      if (keyIs(this.prevBind, code, key)) {
        triggerWheelPage(-1);
        return true;
      }
      for (const [act, b] of Object.entries(this.actionBinds) as [WheelGlobalAction, WheelButtonBind | null][]) {
        if (keyIs(b, code, key)) {
          if (!(repeat && act === "aiEngineerPtt")) triggerGlobalAction(act);
          return true;
        }
      }
      return false;
    };

    if (!isClientView) {
      if (!isOverlayWindow) {
        window.addEventListener("keydown", (e) => {
          if (
            e.target instanceof HTMLInputElement ||
            e.target instanceof HTMLSelectElement ||
            e.target instanceof HTMLTextAreaElement
          ) {
            return;
          }
          if (this.learning) {
            e.preventDefault();
            if (e.key === "Escape") {
              this.learning = null;
              return;
            }
            const bind: WheelButtonBind = {
              kind: "key",
              key: e.code || e.key,
              label: `Tecla ${e.key.toUpperCase()}`,
            };
            assignLearnedBind(bind);
            return;
          }

          if (onKey(e.code, e.key, true, e.repeat)) e.preventDefault();
        });

        window.addEventListener("keyup", (e) => {
          onKey(e.code, e.key, false, false);
        });

        // Keys bound here also work with LMU in front: Raw Input reports them (only these keys) while
        // MDT's window has no focus. With focus, the listeners above already have them.
        if (isNativeTauri()) {
          this.syncWatchedKeys();
          void listen<{ code: string; down: boolean; repeat: boolean }>("key-input", (e) => {
            if (document.hasFocus() || this.learning) return;
            onKey(e.payload.code, e.payload.code, e.payload.down, e.payload.repeat);
          });
        }
      }

      const matches = (b: WheelButtonBind | null | undefined, gi: number, padId: string, bi: number) =>
        b?.kind === "gamepad" && b.buttonIndex === bi && (b.gamepadIndex === gi || sameDevice(b.gamepadId, padId));

      // The same wheel can reach us twice: through Windows Raw Input and through the browser's
      // Gamepad API (whose device name may not match). A press of the same button number from the
      // other path within this window is the same press, and is ignored with its repeats.
      const DUPLICATE_MS = 300;
      const lastDown = { native: new Map<number, number>(), pad: new Map<number, number>() };
      const duplicates = new Set<string>();

      // One button changing state, from the Gamepad API or from Windows Raw Input (wheel_input.rs).
      const onButton = (gi: number, padId: string, padName: string, bi: number, isDown: boolean, source: "native" | "pad") => {
        const k = `${gi}:${bi}`;
        if ((this.prevPressed.get(k) ?? false) === isDown) return;
        this.prevPressed.set(k, isDown);
        if (!isDown) {
          duplicates.delete(k);
          if (matches(this.actionBinds.aiEngineerPtt, gi, padId, bi)) void aiEngineer.endPushToTalk();
          this.baselinePressed.delete(k);
          return;
        }
        const now = performance.now();
        this.holdStart.set(k, now);
        lastDown[source].set(bi, now);
        const other = lastDown[source === "native" ? "pad" : "native"].get(bi);
        if (other != null && now - other < DUPLICATE_MS) {
          duplicates.add(k);
          return;
        }
        if (this.baselinePressed.has(k)) return;
        const label = `${padName} · ${buttonName(bi)}`;
        this.lastPressedInfo = label;
        if (!isOverlayWindow && this.learning) {
          assignLearnedBind({ kind: "gamepad", gamepadIndex: gi, buttonIndex: bi, gamepadId: padId, label });
          return;
        }
        if (matches(this.nextBind, gi, padId, bi)) triggerWheelPage(1);
        else if (matches(this.prevBind, gi, padId, bi)) triggerWheelPage(-1);
        else {
          for (const [act, b] of Object.entries(this.actionBinds) as [WheelGlobalAction, WheelButtonBind | null][]) {
            if (matches(b, gi, padId, bi)) {
              triggerGlobalAction(act);
              break;
            }
          }
        }
      };

      // A button still held: MFD navigation repeats, like LMU's own pit menu buttons.
      const onHeld = (gi: number, padId: string, bi: number) => {
        const k = `${gi}:${bi}`;
        if (this.learning || duplicates.has(k)) return;
        const now = performance.now();
        const start = this.holdStart.get(k) ?? now;
        if (now - start <= REPEAT_DELAY_MS || now - (this.lastRepeat.get(k) ?? 0) <= REPEAT_EVERY_MS) return;
        for (const [act, b] of Object.entries(this.actionBinds) as [WheelGlobalAction, WheelButtonBind | null][]) {
          if (MFD_NAV[act] && matches(b, gi, padId, bi)) {
            this.lastRepeat.set(k, now);
            triggerGlobalAction(act);
            break;
          }
        }
      };

      // Windows Raw Input: every report of the wheel (hat/D-pad, short encoder pulses, all buttons),
      // also with the app in the background. Devices it covers are skipped in the Gamepad API.
      // Only the main window acts on it: listen() hears an event whatever window it was sent to,
      // so the overlay acting too (directly, and again when the main window relayed the press)
      // moved the pit menu two rows/steps per press.
      if (isNativeTauri() && !isOverlayWindow) {
        const loadDevices = (list: NativeWheelDevice[]) => {
          this.nativeDevices = list.filter((d) => d.buttons > 0 || d.hats > 0);
        };
        const reload = () => void invoke<NativeWheelDevice[]>("wheel_input_devices").then(loadDevices).catch(() => {});
        reload();
        // The reader may not have listed the devices yet when this window starts.
        const retry = setInterval(() => (this.nativeDevices.length ? clearInterval(retry) : reload()), 3000);
        void listen<NativeWheelDevice[]>("wheel-devices", (e) => loadDevices(e.payload));
        void listen<{ id: string; index: number; button: number; down: boolean }>("wheel-input", (e) => {
          const { id, index, button, down } = e.payload;
          const gi = NATIVE_INDEX_BASE + index;
          const k = `${gi}:${button}`;
          if (down) this.nativeDown.set(k, { gi, id, bi: button });
          else this.nativeDown.delete(k);
          if (!this.nativeDevices.some((d) => d.id === id)) {
            void invoke<NativeWheelDevice[]>("wheel_input_devices").then(loadDevices).catch(() => {});
          }
          onButton(gi, id, shortName(id, index), button, down, "native");
        });
      }

      // Poll gamepads every 50 ms. In the desktop app only the main window reads input (the wheel
      // comes through Raw Input there, also with the window hidden): the overlay acting on the same
      // press as well made every pit menu step count twice.
      const pollGamepads = () => {
        if (isOverlayWindow && isNativeTauri()) return;
        const names = this.nativeDevices.map((d) => shortName(d.id, d.index));
        for (const { gi, id, bi } of this.nativeDown.values()) onHeld(gi, id, bi);
        if (typeof navigator !== "undefined" && "getGamepads" in navigator) {
          const pads = navigator.getGamepads ? navigator.getGamepads() : [];
          for (let gi = 0; gi < pads.length; gi++) {
            const pad = pads[gi];
            if (!pad || this.nativeDevices.some((d) => sameDevice(d.id, pad.id))) continue;
            const padName = shortName(pad.id, gi);
            names.push(padName);
            for (let bi = 0; bi < pad.buttons.length; bi++) {
              const isDown = pad.buttons[bi]?.pressed ?? false;
              const wasDown = this.prevPressed.get(`${gi}:${bi}`) ?? false;
              onButton(gi, pad.id, padName, bi, isDown, "pad");
              if (isDown && wasDown) onHeld(gi, pad.id, bi);
            }
          }
        }
        // Assign only on change: a new array every 50 ms re-ran everything that reads the list.
        const prev = this.connectedGamepads;
        if (!isOverlayWindow && (names.length !== prev.length || names.some((n, i) => n !== prev[i]))) {
          this.connectedGamepads = names;
        }
      };
      setInterval(pollGamepads, 50);
    }

    if (!isClientView) {
      setInterval(async () => {
        try {
          const res = await fetch(`${MOBILE_SERVER_BASE}/__mobile_state?lite=1`, { cache: "no-store" });
          if (!res.ok) return;
          const data = await res.json();
          if (typeof data.configSeq === "number" && data.configSeq > this.lastKnownConfigSeq) {
            this.lastKnownConfigSeq = data.configSeq;
            if (Array.isArray(data.pages) && data.pages.length > 0) {
              this.enabledPageIds = data.pages;
            }
            if (typeof data.mobileTheme === "string") {
              const newTheme = data.mobileTheme as PresetThemeId;
              if (this.mobileTheme !== newTheme) {
                this.mobileTheme = newTheme;
              }
            }
            if (typeof data.autoPopups === "boolean") {
              this.autoPopups = data.autoPopups;
            }
            this.saveStored();
          }
          if (typeof data.pageSeq === "number" && data.pageSeq > this.lastKnownSeq) {
            this.lastKnownSeq = data.pageSeq;
            const len = this.activePages.length;
            if (typeof data.page === "number" && data.page !== this.pageIndex) {
              this.pageIndex = ((data.page % len) + len) % len;
              this.channel?.postMessage({ page: this.pageIndex });
            }
          }
        } catch {
          // ignore
        }
      }, 350);
    }
  }

  selectIp(ip: string) {
    this.selectedIp = ip;
    this.mobileUrl = `http://${ip}:1420/#mobile`;
    this.pitwallUrl = `http://${ip}:1420/#pitwall`;
  }

  async openFirewall(): Promise<boolean> {
    if (this.firewallBusy) return this.firewallOpen;
    this.firewallBusy = true;
    try {
      if (isNativeTauri()) {
        const ok = await api.openMobileFirewall();
        this.firewallOpen = ok;
      }
      await this.fetchMobileInfo();
      return this.firewallOpen;
    } catch {
      return false;
    } finally {
      this.firewallBusy = false;
    }
  }

  async fetchMobileInfo() {
    try {
      let info: { ips?: string[]; port?: number; url?: string; pitwallUrl?: string; firewallOpen?: boolean } | null = null;
      if (isNativeTauri()) {
        info = await api.getMobileNetworkInfo().catch(() => null);
      }
      if (!info) {
        const res = await fetch(`${MOBILE_SERVER_BASE}/__mobile_info`, { cache: "no-store" });
        if (res.ok && res.headers.get("content-type")?.includes("json")) {
          info = await res.json();
        }
      }
      if (info) {
        if (typeof info.firewallOpen === "boolean") {
          this.firewallOpen = info.firewallOpen;
        }
        if (Array.isArray(info.ips) && info.ips.length > 0) {
          this.lanIps = info.ips;
          const activeIp = this.selectedIp && info.ips.includes(this.selectedIp) ? this.selectedIp : info.ips[0];
          this.selectedIp = activeIp;
          const port = info.port || 1420;
          this.mobileUrl = `http://${activeIp}:${port}/#mobile`;
          this.pitwallUrl = `http://${activeIp}:${port}/#pitwall`;
        } else if (info.url) {
          this.mobileUrl = info.url;
          this.pitwallUrl = info.url.replace("#mobile", "#pitwall");
        }
      }
    } catch {
      // ignore
    }
  }

  startLearning(target: "next" | "prev" | WheelGlobalAction) {
    this.baselinePressed.clear();
    if (typeof navigator !== "undefined" && navigator.getGamepads) {
      const pads = navigator.getGamepads();
      for (let gi = 0; gi < pads.length; gi++) {
        const pad = pads[gi];
        if (!pad) continue;
        for (let bi = 0; bi < pad.buttons.length; bi++) {
          if (pad.buttons[bi]?.pressed) {
            this.baselinePressed.add(`${gi}:${bi}`);
          }
        }
      }
    }
    for (const k of this.nativeDown.keys()) this.baselinePressed.add(k);
    this.learning = target;
  }

  /** Removes the next / previous MFD page binding. */
  clearPageBind(target: "next" | "prev") {
    if (target === "next") this.nextBind = null;
    else this.prevBind = null;
    this.saveStored();
    this.channel?.postMessage({
      nextBind: $state.snapshot(this.nextBind),
      prevBind: $state.snapshot(this.prevBind),
    });
  }

  clearActionBind(action: WheelGlobalAction) {
    this.actionBinds = { ...this.actionBinds, [action]: null };
    this.saveStored();
    this.channel?.postMessage({ actionBinds: $state.snapshot(this.actionBinds) });
  }

  setHideLmuMfd(val: boolean) {
    this.hideLmuMfd = val;
    this.saveStored();
    this.channel?.postMessage({ hideLmuMfd: val });
  }

  /** LMU actions bound to wheel buttons that also drive MDT's pit menu panel (each press then counts twice). */
  lmuPitBinds = $state<{ action: string; device: string; id: number; clash: boolean }[]>([]);

  /** Reads LMU's control assignments and flags its own pit menu buttons, and those MDT also uses. */
  async checkLmuPitBinds() {
    if (!isNativeTauri()) return;
    try {
      const controls = await invoke<any>("lmu_controls");
      const input: Record<string, unknown> = controls?.allControls?.directInput?.Input ?? {};
      const ours = (["mfdUp", "mfdDown", "mfdLeft", "mfdRight"] as const)
        .map((a) => this.actionBinds[a])
        .filter((b): b is WheelButtonBind => b?.kind === "gamepad");
      this.lmuPitBinds = Object.entries(input)
        .filter(([action, v]) => /^Pit Menu/i.test(action) && v && typeof v === "object")
        .map(([action, v]) => {
          const { device = "", id = -1 } = v as { device?: string; id?: number };
          const dev = device.replace(/-[0-9A-F]{8,}$/i, "");
          // LMU numbers DirectInput buttons from 0, like the Gamepad API index.
          const clash = ours.some((b) => b.buttonIndex === id && shortName(b.gamepadId ?? "", 0) === dev);
          return { action, device: dev, id, clash };
        });
    } catch {
      this.lmuPitBinds = [];
    }
  }

  cancelLearning() {
    this.learning = null;
  }

  setPage(target: number | MfdPageId) {
    const pages = this.activePages;
    const idx =
      typeof target === "number"
        ? ((target % pages.length) + pages.length) % pages.length
        : Math.max(0, pages.findIndex((p) => p.id === target));
    this.pageIndex = idx;
    this.saveStored();
    this.channel?.postMessage({ page: idx });
    void fetch(`${MOBILE_SERVER_BASE}/__mobile_state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ page: idx }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (typeof d.pageSeq === "number") this.lastKnownSeq = d.pageSeq;
      })
      .catch(() => {});
  }

  nextPage() {
    this.setPage(this.pageIndex + 1);
  }

  prevPage() {
    this.setPage(this.pageIndex - 1);
  }

  pushSnapshotToMobile(snap: Snapshot | null) {
    if (!snap) return;
    const now = performance.now();
    if (now - this.lastSyncSent < 33) return;
    this.lastSyncSent = now;
    void fetch(`${MOBILE_SERVER_BASE}/__mobile_state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snap }),
    }).catch(() => {});
  }
}

export const wheelControl = new WheelController();
