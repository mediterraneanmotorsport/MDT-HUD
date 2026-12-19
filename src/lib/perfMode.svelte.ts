// «Máximo rendimiento»: live resource use of MDT-HUD (perf_monitor.rs) and real switches for the
// modules that cost the most. Every feature here drives the same setting or command the rest of
// the app uses (no parallel system): switching one off here is the same as switching it off on
// its own page, and the previous values are kept so switching it on again restores them.

import { invoke } from "@tauri-apps/api/core";
import { isNativeTauri } from "./api";
import { aiEngineer } from "./aiEngineer.svelte";
import { pushAudio3D } from "./audio3d";
import { config, DEFAULT_ONBOARD_FX, saveConfig } from "./config.svelte";
import { pushHaptics } from "./haptics";

export interface GroupUsage {
  id: string;
  label: string;
  processes: number;
  threads: number;
  cpuPct: number;
  ramMb: number;
  gpuPct: number | null;
  vramMb: number | null;
}

export interface PerfSnapshot {
  app: GroupUsage;
  groups: GroupUsage[];
  systemCpuPct: number;
  systemRamTotalMb: number;
  systemRamUsedMb: number;
  systemGpuPct: number | null;
  cores: number;
  gpuAvailable: boolean;
  warmingUp: boolean;
}

export type Impact = "alto" | "medio" | "bajo";

export interface PerfFeature {
  id: string;
  name: string;
  description: string;
  /** Process groups whose numbers belong to this feature (see perf_monitor.rs). */
  groups: string[];
  /** True when those groups also hold other things: the numbers are an upper bound. */
  shared: boolean;
  /** Expected weight when it cannot be measured on its own. */
  impact: Impact;
  /** In the Máximo rendimiento profile unless the user changes it. */
  defaultInProfile: boolean;
  available: () => boolean;
  isOn: () => boolean;
  /** Settings to keep before switching off, restored by switching on. */
  capture: () => unknown;
  turnOff: () => Promise<void> | void;
  turnOn: (saved: unknown) => Promise<void> | void;
}

function g() {
  return config.value.general;
}

function dlssPush() {
  const d = g().dlssNr;
  if (!d || !isNativeTauri()) return;
  void invoke("update_dlssnr_config", { config: { ...d } }).catch(() => {});
}

/** Decorative animations only: start lights, TV event cards, lock-up, lift & coast and penalty
 *  warnings carry information and stay on. */
const DECORATIVE_ANIMS = [
  "standingsOvertake",
  "dashboardGForcePulse",
  "sectorSweepFlash",
  "checkeredBanner",
  "liveMicWaveform",
  "pitStopLiveAnim",
  "ersFlowAnim",
  "dayNightTransition",
  "lapInvalidShake",
  "electronicsPopupAnim",
] as const;

export const PERF_FEATURES: PerfFeature[] = [
  {
    id: "dlss",
    name: "DLSS 5 y generación de fotogramas",
    description: "Red neuronal de imagen, multiplicador de fotogramas y escalado. Lo que más GPU usa.",
    groups: ["fg", "core"],
    shared: true,
    impact: "alto",
    defaultInProfile: true,
    available: () => Boolean(g().dlssNr),
    isOn: () => {
      const d = g().dlssNr;
      return Boolean(d && (d.enabled || (d.fgMultiplier ?? 1) >= 2 || (d.srMode ?? 0) > 0));
    },
    capture: () => {
      const d = g().dlssNr!;
      return { enabled: d.enabled, fgMultiplier: d.fgMultiplier, srMode: d.srMode };
    },
    turnOff: () => {
      const d = g().dlssNr!;
      d.enabled = false;
      d.fgMultiplier = 1;
      d.srMode = 0;
      saveConfig();
      dlssPush();
    },
    turnOn: (saved) => {
      const d = g().dlssNr!;
      const s = (saved ?? {}) as { enabled?: boolean; fgMultiplier?: number; srMode?: number };
      d.enabled = s.enabled ?? true;
      d.fgMultiplier = s.fgMultiplier ?? d.fgMultiplier;
      d.srMode = s.srMode ?? d.srMode;
      saveConfig();
      dlssPush();
    },
  },
  {
    id: "fx",
    name: "Efectos visuales (MDT-FX)",
    description: "Captura la imagen de LMU y le aplica los efectos de color y óptica.",
    groups: ["core"],
    shared: true,
    impact: "alto",
    defaultInProfile: true,
    available: () => true,
    isOn: () => Boolean(g().onboardFx?.enabled),
    capture: () => true,
    turnOff: () => {
      if (!g().onboardFx) g().onboardFx = { ...DEFAULT_ONBOARD_FX };
      g().onboardFx!.enabled = false;
      saveConfig();
    },
    turnOn: () => {
      if (!g().onboardFx) g().onboardFx = { ...DEFAULT_ONBOARD_FX };
      g().onboardFx!.enabled = true;
      saveConfig();
    },
  },
  {
    id: "voice",
    name: "Voz ApexPit",
    description: "Voz clonada del ingeniero en la GPU. Apagada, habla con la voz «Rendimiento» (en el procesador) y libera la VRAM.",
    groups: ["voice"],
    shared: false,
    impact: "alto",
    defaultInProfile: false,
    available: () => Boolean(config.value.aiEngineer),
    isOn: () => config.value.aiEngineer?.voiceEngine === "qwen3",
    capture: () => "qwen3",
    turnOff: async () => {
      const ai = config.value.aiEngineer;
      if (!ai) return;
      // The «Rendimiento» voice: on the CPU, no graphics card.
      ai.voiceEngine = "perf";
      saveConfig();
      await aiEngineer.stopQwen3Server();
    },
    turnOn: async () => {
      const ai = config.value.aiEngineer;
      if (!ai) return;
      ai.voiceEngine = "qwen3";
      saveConfig();
      await aiEngineer.startQwen3Server();
    },
  },
  {
    id: "llm",
    name: "MDT IA (preguntas al ingeniero)",
    description: "Modelo local que entiende tus preguntas. Apagado, el ingeniero responde solo con reglas.",
    groups: ["llm"],
    shared: false,
    impact: "medio",
    defaultInProfile: false,
    available: () => {
      const ai = config.value.aiEngineer;
      return Boolean(ai && (ai.brainMode === "mdt_ia" || g().perfMode?.saved?.llm));
    },
    isOn: () => config.value.aiEngineer?.brainMode === "mdt_ia",
    capture: () => "mdt_ia",
    turnOff: async () => {
      const ai = config.value.aiEngineer;
      if (!ai) return;
      ai.brainMode = "local_rules";
      saveConfig();
      if (isNativeTauri()) await invoke("llm_local_stop").catch(() => {});
    },
    turnOn: () => {
      const ai = config.value.aiEngineer;
      if (!ai) return;
      // The engineer starts the server again before the next question (warmLlm on track).
      ai.brainMode = "mdt_ia";
      saveConfig();
    },
  },
  {
    id: "telemetryRate",
    name: "Telemetría a más de 30 Hz",
    description: "Frecuencia con la que se envían los datos a las ventanas. A 30 Hz el HUD sigue fluido.",
    groups: ["core", "ui"],
    shared: true,
    impact: "medio",
    defaultInProfile: true,
    available: () => true,
    isOn: () => (g().updateHz ?? 30) > 30,
    capture: () => g().updateHz,
    turnOff: () => {
      g().updateHz = 30;
      saveConfig();
    },
    turnOn: (saved) => {
      g().updateHz = typeof saved === "number" && saved > 30 ? saved : 60;
      saveConfig();
    },
  },
  {
    id: "animations",
    name: "Animaciones decorativas",
    description: "Transiciones de la app y efectos del HUD que no dan información. Se mantienen semáforo, avisos y bloqueos.",
    groups: ["ui"],
    shared: true,
    impact: "medio",
    defaultInProfile: true,
    available: () => true,
    isOn: () => {
      const a = (g().animations ?? {}) as unknown as Record<string, boolean | undefined>;
      return g().appAnimations !== false || DECORATIVE_ANIMS.some((k) => a[k] !== false);
    },
    capture: () => {
      const a = (g().animations ?? {}) as unknown as Record<string, boolean | undefined>;
      return { appAnimations: g().appAnimations, anims: Object.fromEntries(DECORATIVE_ANIMS.map((k) => [k, a[k]])) };
    },
    turnOff: () => {
      g().appAnimations = false;
      if (g().animations) {
        const a = g().animations as unknown as Record<string, boolean>;
        for (const k of DECORATIVE_ANIMS) a[k] = false;
      }
      saveConfig();
    },
    turnOn: (saved) => {
      const s = (saved ?? {}) as { appAnimations?: boolean; anims?: Record<string, boolean | undefined> };
      g().appAnimations = s.appAnimations ?? true;
      if (g().animations) {
        const a = g().animations as unknown as Record<string, boolean>;
        for (const k of DECORATIVE_ANIMS) a[k] = s.anims?.[k] ?? true;
      }
      saveConfig();
    },
  },
  {
    id: "broadcast",
    name: "Retransmisión en directo",
    description: "Envía tu telemetría por internet (Pit Wall remoto y retransmisión).",
    groups: ["ui"],
    shared: true,
    impact: "bajo",
    defaultInProfile: true,
    available: () => Boolean(config.value.broadcast),
    isOn: () => Boolean(config.value.broadcast?.enabled),
    capture: () => true,
    turnOff: () => {
      config.value.broadcast.enabled = false;
      saveConfig();
    },
    turnOn: () => {
      config.value.broadcast.enabled = true;
      saveConfig();
    },
  },
  {
    id: "audio3d",
    name: "Audio 3D",
    description: "Procesado espacial del sonido del juego en tiempo real (WASAPI).",
    groups: ["core"],
    shared: true,
    impact: "medio",
    defaultInProfile: true,
    available: () => Boolean(g().audio3d),
    isOn: () => Boolean(g().audio3d?.enabled),
    capture: () => true,
    turnOff: () => {
      g().audio3d!.enabled = false;
      saveConfig();
      pushAudio3D(g().audio3d!);
    },
    turnOn: () => {
      g().audio3d!.enabled = true;
      saveConfig();
      pushAudio3D(g().audio3d!);
    },
  },
  {
    id: "soundFx",
    name: "Sonidos de telemetría",
    description: "Pitidos de cambio de marcha y avisos sonoros generados por la app.",
    groups: ["ui"],
    shared: true,
    impact: "bajo",
    defaultInProfile: false,
    available: () => Boolean(g().soundFx),
    isOn: () => Boolean(g().soundFx?.enabled),
    capture: () => true,
    turnOff: () => {
      g().soundFx!.enabled = false;
      saveConfig();
    },
    turnOn: () => {
      g().soundFx!.enabled = true;
      saveConfig();
    },
  },
  {
    id: "haptics",
    name: "Vibración (bass shakers)",
    description: "Envía los efectos de vibración al dispositivo háptico.",
    groups: ["core"],
    shared: true,
    impact: "bajo",
    defaultInProfile: false,
    available: () => Boolean(g().haptics),
    isOn: () => Boolean(g().haptics?.enabled),
    capture: () => true,
    turnOff: () => {
      g().haptics!.enabled = false;
      saveConfig();
      pushHaptics();
    },
    turnOn: () => {
      g().haptics!.enabled = true;
      saveConfig();
      pushHaptics();
    },
  },
];

function state() {
  const gen = g();
  if (!gen.perfMode) gen.perfMode = { active: false, profile: {}, saved: {}, applied: [] };
  gen.perfMode.profile ??= {};
  gen.perfMode.saved ??= {};
  gen.perfMode.applied ??= [];
  return gen.perfMode;
}

export function inProfile(f: PerfFeature): boolean {
  // Read-only: called while rendering, where writing $state (as state() does) throws.
  return g().perfMode?.profile?.[f.id] ?? f.defaultInProfile;
}

export function setInProfile(f: PerfFeature, on: boolean) {
  state().profile[f.id] = on;
  saveConfig();
}

/** Switches one feature, keeping its settings to restore them later. */
export async function setFeature(f: PerfFeature, on: boolean) {
  if (!f.available() || f.isOn() === on) return;
  const st = state();
  if (on) {
    await f.turnOn(st.saved[f.id]);
    delete st.saved[f.id];
    st.applied = st.applied.filter((id) => id !== f.id);
  } else {
    st.saved[f.id] = f.capture();
    await f.turnOff();
  }
  saveConfig();
}

class PerfMonitor {
  open = $state(false);
  last = $state<PerfSnapshot | null>(null);
  error = $state("");
  /** Last 90 s of the app's totals and the machine's, for the charts. */
  history = $state<{ cpu: number; ram: number; gpu: number | null; sysCpu: number; sysGpu: number | null }[]>([]);
  /** Averages over the 10 s before Máximo rendimiento was switched on (this session). */
  baseline = $state<{ cpu: number; ram: number; gpu: number | null } | null>(null);
  lastRelease = $state("");
  busy = $state(false);
  private timer: ReturnType<typeof setInterval> | null = null;

  get active(): boolean {
    return Boolean(config.value.general.perfMode?.active);
  }

  start() {
    if (this.timer || !isNativeTauri()) return;
    this.open = true;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), 1000);
  }

  stop() {
    this.open = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (isNativeTauri()) void invoke("perf_stop").catch(() => {});
  }

  private async tick() {
    try {
      const s = await invoke<PerfSnapshot>("perf_sample");
      this.last = s;
      this.error = "";
      if (s.warmingUp) return;
      this.history = [
        ...this.history.slice(-89),
        { cpu: s.app.cpuPct, ram: s.app.ramMb, gpu: s.app.gpuPct, sysCpu: s.systemCpuPct, sysGpu: s.systemGpuPct },
      ];
    } catch (e) {
      this.error = String(e);
    }
  }

  /** Average of the app's last `n` samples. */
  recent(n = 5): { cpu: number; ram: number; gpu: number | null } | null {
    const h = this.history.slice(-n);
    if (h.length === 0) return null;
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const gpus = h.map((x) => x.gpu).filter((x): x is number => x != null);
    return { cpu: avg(h.map((x) => x.cpu)), ram: avg(h.map((x) => x.ram)), gpu: gpus.length ? avg(gpus) : null };
  }

  /** Frees what can go without affecting anything: the engineer's in-memory audio cache. */
  releaseMemory(): number {
    const n = aiEngineer.releaseAudioCache();
    this.lastRelease = n > 0 ? `Liberadas ${n} frases de voz de la memoria.` : "No había memoria temporal que liberar.";
    return n;
  }

  /** Switches the Máximo rendimiento profile on or off. */
  async setActive(on: boolean) {
    if (this.busy) return;
    this.busy = true;
    try {
      const st = state();
      if (on) {
        this.baseline = this.recent(10);
        const applied: string[] = [];
        for (const f of PERF_FEATURES) {
          if (inProfile(f) && f.available() && f.isOn()) {
            await setFeature(f, false);
            applied.push(f.id);
          }
        }
        this.releaseMemory();
        st.applied = applied;
        st.active = true;
      } else {
        for (const id of st.applied) {
          const f = PERF_FEATURES.find((x) => x.id === id);
          if (f && !f.isOn()) await setFeature(f, true);
        }
        st.applied = [];
        st.active = false;
      }
      saveConfig();
    } finally {
      this.busy = false;
    }
  }
}

export const perfMonitor = new PerfMonitor();

/** Numbers for one feature from the latest sample, or null when it cannot be measured alone. */
export function featureUsage(f: PerfFeature, s: PerfSnapshot | null): GroupUsage | null {
  if (!s) return null;
  const gs = s.groups.filter((x) => f.groups.includes(x.id));
  if (gs.length === 0) return null;
  return gs.reduce<GroupUsage>(
    (a, x) => ({
      ...a,
      processes: a.processes + x.processes,
      threads: a.threads + x.threads,
      cpuPct: a.cpuPct + x.cpuPct,
      ramMb: a.ramMb + x.ramMb,
      gpuPct: a.gpuPct == null || x.gpuPct == null ? null : Math.min(100, a.gpuPct + x.gpuPct),
      vramMb: a.vramMb == null || x.vramMb == null ? null : a.vramMb + x.vramMb,
    }),
    { id: f.id, label: f.name, processes: 0, threads: 0, cpuPct: 0, ramMb: 0, gpuPct: s.gpuAvailable ? 0 : null, vramMb: s.gpuAvailable ? 0 : null },
  );
}

/** High / medium / low from measured numbers (CPU share of the whole machine, RAM, GPU). */
export function levelOf(u: { cpuPct: number; ramMb: number; gpuPct: number | null }): Impact {
  const gpu = u.gpuPct ?? 0;
  if (gpu >= 15 || u.cpuPct >= 8 || u.ramMb >= 1500) return "alto";
  if (gpu >= 5 || u.cpuPct >= 3 || u.ramMb >= 500) return "medio";
  return "bajo";
}
