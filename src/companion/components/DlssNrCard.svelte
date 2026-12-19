<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { onDestroy, onMount } from "svelte";
  import { isNativeTauri } from "../../lib/api";
  import {
    config,
    DEFAULT_DLSS_NR,
    saveConfig,
    type DlssNrConfig,
  } from "../../lib/config.svelte";
  import Toggle from "./Toggle.svelte";
  import NvidiaNrPanel from "./NvidiaNrPanel.svelte";

  let {
    fxEnabled = false,
    onEnsureFxEnabled = () => {},
    onEnablePerformanceMode = () => {},
    monitorHz = 0,
  }: {
    fxEnabled?: boolean;
    onEnsureFxEnabled?: () => void;
    onEnablePerformanceMode?: () => void;
    /** Refresh rate of the monitor MDT-FX presents on (0 = unknown). */
    monitorHz?: number;
  } = $props();

  interface DlssNrStatus {
    installed: boolean;
    loaded: boolean;
    enabled: boolean;
    installDir: string;
    availableModels: string[];
    detectedPackageDir: string | null;
    detectedNvngxDll: string | null;
    gpuMs: number;
    lastLogLines: string[];
    lastError: string;
    gpuNames: string[];
    gpuSupport: string;
    nvidia?: { running: boolean; gpuMs: number; networkMs: number; lastError: string };
  }

  let status = $state<DlssNrStatus>({
    installed: false,
    loaded: false,
    enabled: false,
    installDir: "",
    availableModels: [],
    detectedPackageDir: null,
    detectedNvngxDll: null,
    gpuMs: 0,
    lastLogLines: [],
    lastError: "",
    gpuNames: [],
    gpuSupport: "unknown",
  });
  // DLSSNR-AMD only runs on AMD RX 9000 / RX 7000: on other GPUs keep MDT-FG / MDT-SR, hide DLSS 5.
  const gpuUnsupported = $derived(status.gpuSupport === "unsupported");
  // NVIDIA RTX: DLSS 5 through our host + the user's nvngx_dlssnr.dll (nr_nvidia.rs).
  const isNvidia = $derived(status.gpuSupport.startsWith("nvidia"));

  let pkgPath = $state("");
  let dllPath = $state("");
  let installing = $state(false);
  let showSetup = $state(false);
  let showLogs = $state(false);
  let showGuide = $state(false);
  let guideGpu = $state<"amd" | "nvidia" | "intel">("amd");
  let feedback = $state("");
  let feedbackErr = $state("");
  let pollTimer: number | null = null;
  let syncDebounce: number | null = null;

  function ensureCfg(): DlssNrConfig {
    if (!config.value.general.dlssNr) {
      config.value.general.dlssNr = { ...DEFAULT_DLSS_NR };
    }
    return config.value.general.dlssNr;
  }

  const nr = $derived(config.value.general.dlssNr ?? DEFAULT_DLSS_NR);

  async function refreshStatus() {
    if (!isNativeTauri()) return;
    try {
      const s = await invoke<DlssNrStatus>("get_dlssnr_status");
      status = s;
      if (!pkgPath && s.detectedPackageDir) pkgPath = s.detectedPackageDir;
      if (!dllPath && s.detectedNvngxDll) dllPath = s.detectedNvngxDll;
    } catch {
      // ignore
    }
  }

  async function pushConfig(next: DlssNrConfig, immediate = false) {
    if (!isNativeTauri()) return;
    const run = async () => {
      try {
        const s = await invoke<DlssNrStatus>("update_dlssnr_config", {
          config: next,
        });
        status = s;
        feedbackErr = "";
      } catch (e) {
        feedbackErr = String(e);
      }
    };
    if (syncDebounce) clearTimeout(syncDebounce);
    if (immediate) {
      await run();
    } else {
      syncDebounce = window.setTimeout(() => void run(), 180);
    }
  }

  function updateField<K extends keyof DlssNrConfig>(
    key: K,
    val: DlssNrConfig[K],
    immediate = false,
  ) {
    const target = ensureCfg();
    target[key] = val;
    saveConfig();
    if (
      (key === "enabled" && val === true) ||
      (key === "fgMultiplier" && Number(val) >= 2) ||
      (key === "srMode" && Number(val) > 0)
    ) {
      if (!fxEnabled) onEnsureFxEnabled();
    }
    if (key === "showPerfHud") return;
    void pushConfig(
      { ...target },
      immediate ||
        key === "enabled" ||
        key === "turboBypass" ||
        key === "fgMultiplier" ||
        key === "latencyBoost" ||
        key === "baseFpsCap" ||
        key === "fgEngine" ||
        key === "xessVsync",
    );
  }

  async function handleInstall() {
    if (!isNativeTauri() || installing) return;
    installing = true;
    feedback = "Copiando shaders ACO y extrayendo pesos de nvngx_dlssnr.dll...";
    feedbackErr = "";
    try {
      const s = await invoke<DlssNrStatus>("install_dlssnr_amd", {
        packageDir: pkgPath.trim() || null,
        nvngxDll: dllPath.trim() || null,
      });
      status = s;
      showSetup = false;
      feedback = `Instalado correctamente (${s.availableModels.length} redes neuronales listas).`;
    } catch (e) {
      feedback = "";
      feedbackErr = String(e);
    } finally {
      installing = false;
    }
  }

  async function handleOpenFolder() {
    if (!isNativeTauri()) return;
    try {
      await invoke("open_dlssnr_folder");
    } catch {
      // ignore
    }
  }

  const MODELS: {
    id: DlssNrConfig["model"];
    label: string;
    tag: string;
    desc: string;
  }[] = [
    {
      id: "CC_SMALL_FP8",
      label: "CC_SMALL_FP8",
      tag: "310.9.16 · Recomendada",
      desc: "Red por defecto de DLSS 5 (FP8). Excelente equilibrio calidad/latencia en RDNA4.",
    },
    {
      id: "CC_SMALL_FP8_OPTIMIZED",
      label: "SMALL_FP8 Opt. (INT4)",
      tag: "ACO RDNA4 · +22% FPS",
      desc: "CC_SMALL_FP8 acelerada con capas INT4 (Calidad → Ultra Rendimiento, 4.3 ms en RX 9070 XT).",
    },
    {
      id: "CC_SILVER_AARDWOLD",
      label: "SILVER_AARDWOLD",
      tag: "310.8.0 · Máxima fidelidad",
      desc: "Red original completa (Preset 1). Máxima reconstrucción de iluminación y textura.",
    },
    {
      id: "CC_SILVER_AARDWOLD_OPTIMIZED",
      label: "SILVER_AARDWOLD Opt.",
      tag: "ACO INT4 · Configurable",
      desc: "Silver Aardwold con capas INT4 seleccionables (Quality → Ultra Performance).",
    },
  ];

  const OPT_LAYERS = [
    { value: 0, label: "Quality" },
    { value: 1, label: "Balanced" },
    { value: 2, label: "Performance" },
    { value: 3, label: "Ultra Perf" },
  ];

  const STYLES = [
    { value: 0, label: "Standard" },
    { value: 1, label: "Natural" },
    { value: 2, label: "Cinematic" },
  ];

  const OSD_MODES: { value: DlssNrConfig["osd"]; label: string }[] = [
    { value: "switch", label: "Al cambiar (3s)" },
    { value: "always", label: "Siempre" },
    { value: "cost", label: "Coste GPU (ms)" },
    { value: "off", label: "Oculto" },
  ];

  const UPSAMPLE_MODES = [
    { value: 3, label: "Edge-Aware SDR (Rec.)" },
    { value: 1, label: "Edge-Aware" },
    { value: 0, label: "Auto" },
    { value: 2, label: "Bilineal (suave)" },
  ];

  interface SpeedPreset {
    id: string;
    label: string;
    fpsHint: string;
    model: DlssNrConfig["model"];
    scale: number;
    upsample: number;
    passes: number;
    perfMode: boolean;
    foveated219?: boolean;
  }

  const SPEED_PRESETS: SpeedPreset[] = [
    {
      id: "foveated_auto",
      label: "🏎️ Foveated Auto (Centro HD)",
      fpsHint: "Auto 16:9 / 21:9 / 32:9 · -40% píxeles",
      model: "CC_SMALL_FP8_OPTIMIZED",
      scale: 0.80,
      upsample: 3,
      passes: 1,
      perfMode: true,
      foveated219: true,
    },
    {
      id: "max_fps",
      label: "🚀 Máximos FPS (50%)",
      fpsHint: "Edge-Aware SDR · Mínimo ms GPU",
      model: "CC_SMALL_FP8_OPTIMIZED",
      scale: 0.50,
      upsample: 3,
      passes: 1,
      perfMode: true,
      foveated219: false,
    },
    {
      id: "balanced",
      label: "⚡ Fluido (62%)",
      fpsHint: "Edge-Aware SDR · Equilibrado",
      model: "CC_SMALL_FP8_OPTIMIZED",
      scale: 0.62,
      upsample: 3,
      passes: 1,
      perfMode: true,
      foveated219: false,
    },
    {
      id: "high",
      label: "🎬 Calidad Alta (72%)",
      fpsHint: "Edge-Aware SDR · Máxima nitidez",
      model: "CC_SMALL_FP8_OPTIMIZED",
      scale: 0.72,
      upsample: 3,
      passes: 1,
      perfMode: false,
      foveated219: false,
    },
  ];

  function applySpeedPreset(p: SpeedPreset) {
    const target = ensureCfg();
    const chosenModel = status.availableModels.includes(p.model)
      ? p.model
      : (status.availableModels[0] as DlssNrConfig["model"]) || "CC_SMALL_FP8";
    target.model = chosenModel;
    target.resolutionScale = p.scale;
    target.lookUpsample = p.upsample;
    target.passes = p.passes;
    target.foveated219 = Boolean(p.foveated219);
    target.turboBypass = true;
    target.enabled = true;
    saveConfig();
    if (!fxEnabled) onEnsureFxEnabled();
    if (p.perfMode) onEnablePerformanceMode();
    void pushConfig({ ...target }, true);
  }

  onMount(() => {
    void refreshStatus().then(() => {
      // Sync saved MDT-FG, Latency Boost & Turbo Bypass to Rust backend immediately on mount
      const cur = config.value.general.dlssNr;
      if (cur && (cur.fgMultiplier > 1 || cur.latencyBoost || cur.turboBypass || cur.enabled)) {
        void pushConfig({ ...DEFAULT_DLSS_NR, ...cur }, true);
      }
    });
    pollTimer = window.setInterval(() => {
      if (status.loaded || showLogs) void refreshStatus();
    }, 3000);
  });

  onDestroy(() => {
    if (pollTimer) clearInterval(pollTimer);
    if (syncDebounce) clearTimeout(syncDebounce);
  });
</script>

<div
  class="card relative overflow-hidden border border-violet-500/35 bg-gradient-to-br from-violet-950/25 via-surface-1 to-surface-1 p-5"
>
  <div class="flex flex-wrap items-start justify-between gap-4">
    <div class="space-y-1">
      <div class="flex flex-wrap items-center gap-2">
        <span
          class="inline-flex items-center gap-1.5 rounded-full border border-violet-400/40 bg-violet-500/20 px-2.5 py-0.5 text-[11px] font-bold tracking-wide text-violet-200 uppercase"
        >
          ⚡ AMD RDNA4 / RDNA3 · Vulkan ACO
        </span>
        <span
          class="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300"
        >
          🛡️ 100% Externo · 0% Riesgo EAC
        </span>
        {#if status.installed}
          <span
            class="inline-flex items-center gap-1 rounded-full border border-sky-400/35 bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-sky-300"
          >
            {status.loaded ? "● Hook DXGI Activo" : "● Instalado (" + status.availableModels.length + " redes)"}
          </span>
        {:else}
          <span
            class="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300"
          >
            Pendiente de instalar
          </span>
        {/if}
      </div>
      <h2 class="text-lg font-bold tracking-tight text-fg">
        🧠 DLSS 5 Neural Rendering (DLSSNR-AMD)
      </h2>
      <p class="max-w-3xl text-xs text-muted leading-relaxed">
        Ejecuta el motor neural <strong>DLSS 5</strong> de NVIDIA recompilado en código máquina
        <strong>AMD Vulkan ACO</strong> directamente sobre el SwapChain externo de
        <strong>MDT-FX Engine</strong> (sin tocar ni inyectar archivos en
        <code>Le Mans Ultimate.exe</code>). El HUD permanece siempre por encima 100% nítido.
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-2.5">
      <button
        type="button"
        class="btn border border-violet-400/40 bg-violet-500/15 px-3 py-1.5 text-xs font-bold text-violet-200 hover:bg-violet-500/25 cursor-pointer transition-colors"
        onclick={() => (showGuide = true)}
      >
        📖 Guía y Ajustes GPU
      </button>
      {#if (status.installed || isNvidia) && !gpuUnsupported}
        {#if !isNvidia}
        <button
          type="button"
          class="btn border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-muted hover:text-fg cursor-pointer"
          onclick={() => (showSetup = !showSetup)}
        >
          ⚙️ Rutas / Reinstalar
        </button>
        <button
          type="button"
          class="btn border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-muted hover:text-fg cursor-pointer"
          onclick={handleOpenFolder}
        >
          📂 Carpeta
        </button>
        {/if}
        <div
          class="flex items-center gap-2.5 rounded-xl border border-violet-400/35 bg-surface-2 px-3.5 py-2"
        >
          <span class="text-xs font-bold text-fg">
            {nr.enabled ? "DLSS 5 NR: ON" : "DLSS 5 NR: OFF"}
          </span>
          <Toggle
            checked={nr.enabled}
            onchange={(v) => {
              if (v && isNvidia && !(nr.nvidiaDllPath ?? "").trim()) {
                feedbackErr = "Primero elige tu nvngx_dlssnr.dll en el panel de NVIDIA.";
                return;
              }
              updateField("enabled", v, true);
            }}
          />
        </div>
      {/if}
    </div>
  </div>

  {#if feedback}
    <div
      class="mt-3 rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200"
    >
      ✅ {feedback}
    </div>
  {/if}
  {#if feedbackErr || status.lastError}
    <div
      class="mt-3 rounded-lg border border-rose-400/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200"
    >
      ⚠️ {feedbackErr || status.lastError}
    </div>
  {/if}

  {#if gpuUnsupported}
    <div class="mt-3 rounded-lg border border-amber-400/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-100 leading-relaxed">
      ℹ️ <strong>DLSS 5 no es compatible con tu tarjeta</strong>{status.gpuNames.length ? ` (${status.gpuNames.join(", ")})` : ""}.
      DLSS 5 funciona en <strong>NVIDIA RTX 20/30/40/50</strong> y en <strong>AMD Radeon RX 9000 y RX 7000</strong>.
      Puedes usar <strong>🤖 Realismo IA</strong> (nuestra red propia, funciona en cualquier GPU), <strong>MDT-FG</strong>, <strong>MDT-SR</strong> y la <strong>Baja Latencia</strong> de abajo.
    </div>
  {/if}

  <!-- Panel de instalación 1-clic -->
  {#if isNvidia}
    <NvidiaNrPanel
      tier={status.gpuSupport}
      gpuNames={status.gpuNames}
      nv={status.nvidia}
      detectedDll={status.detectedNvngxDll}
      dllPath={nr.nvidiaDllPath ?? ""}
      preset={nr.nvidiaPreset ?? -1}
      style={nr.style}
      enabled={nr.enabled}
      onDll={(p) => updateField("nvidiaDllPath", p, true)}
      onPreset={(p) => updateField("nvidiaPreset", p, true)}
      onStyle={(v) => updateField("style", v, true)}
      interval={nr.nvidiaInterval ?? 1}
      onInterval={(v) => updateField("nvidiaInterval", v, true)}
    />
  {/if}

  <!-- Panel de instalación 1-clic -->
  {#if (!status.installed || showSetup) && !gpuUnsupported && !isNvidia}
    <div
      class="mt-4 rounded-xl border border-white/10 bg-black/25 p-4 space-y-3"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-xs font-bold uppercase tracking-wider text-violet-300">
            Instalación automática en MDT-HUD (1 clic)
          </h3>
          <p class="text-[11px] text-muted mt-0.5">
            Copia <code>dlssnr-amd.asi</code> + shaders ACO junto a <code>MDT-HUD.exe</code> y extrae los pesos
            de tu <code>nvngx_dlssnr.dll</code> (nunca se carga ni ejecuta la DLL de NVIDIA).
          </p>
        </div>
      </div>

      <div class="grid gap-3 md:grid-cols-2">
        <label class="flex flex-col gap-1 text-xs">
          <span class="font-semibold text-muted">
            Carpeta del paquete <code>DLSSNR-AMD-Vulkan-Windows-*</code>
          </span>
          <input
            type="text"
            class="rounded-lg border border-white/15 bg-surface-2 px-3 py-2 text-xs text-fg font-mono focus:border-violet-400 focus:outline-none"
            bind:value={pkgPath}
            placeholder="C:\Users\...\Downloads\DLSSNR-AMD-Vulkan-Windows-0.0.9m12-preview-x86_64"
          />
        </label>
        <label class="flex flex-col gap-1 text-xs">
          <span class="font-semibold text-muted">
            Archivo <code>nvngx_dlssnr.dll</code> (310.9.16 o 310.8.0)
          </span>
          <input
            type="text"
            class="rounded-lg border border-white/15 bg-surface-2 px-3 py-2 text-xs text-fg font-mono focus:border-violet-400 focus:outline-none"
            bind:value={dllPath}
            placeholder="C:\Users\...\Downloads\nvngx_dlssnr.dll"
          />
        </label>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
        <span class="text-[11px] text-muted">
          Destino interno: <code class="text-fg/80">{status.installDir || "carpeta de MDT-HUD.exe"}</code>
        </span>
        <button
          type="button"
          disabled={installing}
          class="btn rounded-lg border border-violet-400/50 bg-violet-600/80 px-4 py-2 text-xs font-bold text-white hover:bg-violet-500 disabled:opacity-50 cursor-pointer transition-colors"
          onclick={handleInstall}
        >
          {installing
            ? "⏳ Instalando y extrayendo modelos..."
            : "🚀 Instalar y Extraer Modelos (4 Redes)"}
        </button>
      </div>
    </div>
  {/if}

  <!-- Controles en tiempo real (hot-reload dlssnr-amd.ini) -->
  {#if status.installed || gpuUnsupported || isNvidia}
    <div class="mt-4 space-y-4">
      {#if nr.enabled && !fxEnabled}
        <div
          class="flex items-center justify-between gap-3 rounded-lg border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          <span>
            ℹ️ <strong>MDT-FX Engine</strong> debe estar activo para capturar LMU y pasar los frames a DLSS 5 NR.
          </span>
          <button
            type="button"
            class="btn rounded-md border border-amber-400/50 bg-amber-500/20 px-2.5 py-1 text-xs font-bold text-amber-100 hover:bg-amber-500/30 cursor-pointer"
            onclick={onEnsureFxEnabled}
          >
            Activar MDT-FX Engine
          </button>
        </div>
      {/if}

      <!-- Presets rápidos de Rendimiento + Reescalado Neuronal Edge-Aware -->
      <div class="rounded-xl border border-emerald-400/25 bg-emerald-950/15 p-3.5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span class="text-xs font-bold uppercase tracking-wider text-emerald-300">
              ⚡ Optimización de FPS · Reescalado Neuronal Edge-Aware (Juego 100% Nativo)
            </span>
            <p class="text-[11px] text-muted mt-0.5">
              Mantiene LMU a resolución <strong>100% nativa</strong> (texto, espejos y cockpit intactos) y ejecuta
              solo la red neuronal DLSS 5 a menor escala, reescalando su luz/material con filtro guiado por bordes.
            </p>
          </div>
        </div>

        <!-- Switches de Máximo Rendimiento y Contador FPS Real -->
        <div class="grid gap-2.5 md:grid-cols-2">
          {#if !gpuUnsupported && !isNvidia}
          <div class="flex items-center justify-between gap-3 rounded-lg border border-emerald-400/30 bg-black/30 px-3 py-2.5">
            <div>
              <div class="text-xs font-bold text-emerald-200">
                🚀 Modo Turbo Bypass (0 Shaders MDT-FX · &lt;0,1 ms)
              </div>
              <div class="text-[11px] text-muted">
                Copia LMU directo GPU→SwapChain saltando los shaders HLSL de MDT-FX para máximos FPS con DLSS 5 puro.
              </div>
            </div>
            <Toggle
              checked={nr.turboBypass ?? true}
              onchange={(v) => updateField("turboBypass", v, true)}
            />
          </div>
          {/if}

          <div class="flex items-center justify-between gap-3 rounded-lg border border-sky-400/30 bg-black/30 px-3 py-2.5">
            <div>
              <div class="text-xs font-bold text-sky-200">
                📊 Contador FPS Reales / 1% Low / Frame-Time en pantalla
              </div>
              <div class="text-[11px] text-muted">
                Muestra los FPS reales de salida de DLSS 5 + 1% Low + ms GPU arriba a la derecha (Adrenalin no los ve).
              </div>
            </div>
            <Toggle
              checked={nr.showPerfHud ?? true}
              onchange={(v) => updateField("showPerfHud", v, true)}
            />
          </div>
        </div>

        <!-- ==================== SECCIÓN ORDENADA: FRAME GENERATION + SUPER RESOLUTION ==================== -->
        <div class="space-y-3">
          <!-- 1. GENERACIÓN DE FOTOGRAMAS (MDT-FG) -->
          <div class="rounded-xl border border-white/12 bg-black/30 p-3.5 space-y-3">
            {#if (nr.fgMultiplier ?? 1) >= 2 && monitorHz > 0 && monitorHz < 100}
              <div class="rounded-lg border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-100">
                ⚠️ <strong>Tu monitor va a {Math.round(monitorHz)} Hz.</strong> Con MDT-FG {nr.fgMultiplier}x la pantalla no puede
                mostrar más de {Math.round(monitorHz)} FPS, así que solo {Math.round(monitorHz / (nr.fgMultiplier ?? 2))} por segundo
                son fotogramas reales de LMU y el resto, generados: se nota peor que sin MDT-FG. La generación de fotogramas solo
                compensa en monitores de 120 Hz o más, cuando LMU va por debajo de ese refresco. Con {Math.round(monitorHz)} Hz, déjala en OFF.
              </div>
            {/if}
            <!-- Cabecera + Multiplicador -->
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div class="flex items-center gap-2">
                  <span class="text-xs font-bold uppercase tracking-wider text-fg">
                    🌀 Generación de Fotogramas (MDT-FG)
                  </span>
                  <span class="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                    0% EAC
                  </span>
                </div>
                <p class="text-[11px] text-muted mt-0.5">
                  Funciona con o sin DLSS 5 activo · 100% externo sobre tu resolución nativa sin alterar la pantalla.
                </p>
              </div>
              <div class="flex items-center gap-1.5">
                {#each [
                  { v: 1, l: "OFF", multiOnly: false },
                  { v: 2, l: "2x", multiOnly: false },
                  { v: 3, l: "3x", multiOnly: true },
                  { v: 4, l: "4x", multiOnly: true },
                ] as fg}
                  {@const supportsMulti = (nr.fgEngine ?? 0) === 0 || (nr.fgEngine ?? 0) === 4}
                  {@const disabled = fg.multiOnly && !supportsMulti}
                  <button
                    type="button"
                    {disabled}
                    onclick={() => updateField("fgMultiplier", fg.v, true)}
                    class={[
                      "min-w-[44px] rounded-lg border px-2.5 py-1.5 text-xs font-bold transition-colors",
                      disabled
                        ? "border-white/5 bg-white/[0.02] text-muted/35 cursor-not-allowed"
                        : (nr.fgMultiplier ?? 1) === fg.v
                          ? "border-cyan-400/80 bg-cyan-500/30 text-white shadow-[0_0_10px_rgba(34,211,238,0.22)] cursor-pointer"
                          : "border-white/10 bg-white/[0.04] text-muted hover:text-fg cursor-pointer",
                    ]}
                  >
                    {fg.l}
                  </button>
                {/each}
              </div>
            </div>

            <!-- Método de Generación de Fotogramas (1 fila limpia) -->
            <div class="space-y-1.5 pt-2 border-t border-white/10">
              <div class="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Método de generación de fotogramas
              </div>
              <div class="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {#each [
                  { v: 4, l: "Intel XeSS-FG", sub: "DX12 + XeLL · 2x/3x/4x" },
                  { v: 2, l: "AMD FSR 4 ML", sub: "RX 9000 · DX12 · 2x" },
                  { v: 3, l: "AMD FSR 3.1", sub: "DX12 · 2x" },
                  { v: 1, l: "AMD AMF FRC", sub: "Hardware AFMF · 2x" },
                  { v: 0, l: "FFX Piramidal", sub: "DX11 · 2x / 3x / 4x" },
                ] as eng}
                  <button
                    type="button"
                    onclick={() => {
                      const target = ensureCfg();
                      target.fgEngine = eng.v;
                      if (eng.v !== 0 && eng.v !== 4 && target.fgMultiplier > 2) {
                        target.fgMultiplier = 2;
                      }
                      saveConfig();
                      void pushConfig({ ...target }, true);
                    }}
                    class={[
                      "flex flex-col items-start rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer",
                      (nr.fgEngine ?? 0) === eng.v
                        ? eng.v === 4
                          ? "border-sky-400/80 bg-sky-500/25 text-white"
                          : eng.v >= 1
                            ? "border-rose-400/75 bg-rose-500/20 text-white"
                            : "border-cyan-400/75 bg-cyan-500/20 text-white"
                        : "border-white/10 bg-white/[0.03] text-muted hover:border-white/25 hover:text-fg",
                    ]}
                  >
                    <span class="text-xs font-bold">{eng.l}</span>
                    <span class="text-[10px] opacity-75">{eng.sub}</span>
                  </button>
                {/each}
              </div>
            </div>

            <!-- Opciones específicas SOLO del motor seleccionado -->
            {#if (nr.fgMultiplier ?? 1) >= 2}
              <div class="grid gap-3 md:grid-cols-2 pt-2 border-t border-white/10">
                <!-- Columna izquierda: Estabilizador FPS Base -->
                <div class="space-y-1.5">
                  <div class="flex items-center justify-between text-[11px]">
                    <span class="font-semibold text-fg">🎯 Estabilizador FPS Base</span>
                    <span class="font-mono text-cyan-300">
                      {#if (nr.baseFpsCap ?? 0) === 0}
                        {(nr.fgEngine ?? 0) === 4
                          ? (nr.xessVsync ?? false) ? "Auto (V-Sync = Hz)" : "Auto (FreeSync ≤ Hz)"
                          : "Auto (VBlank Lock)"}
                      {:else if (nr.baseFpsCap ?? 0) === 999}
                        Sin límite
                      {:else}
                        {nr.baseFpsCap} → {nr.baseFpsCap * (nr.fgMultiplier ?? 1)} FPS
                      {/if}
                    </span>
                  </div>
                  <div class="grid grid-cols-5 gap-1">
                    {#each [
                      { v: 0, l: "Auto" },
                      { v: 40, l: "40" },
                      { v: 48, l: "48" },
                      { v: 54, l: "54" },
                      { v: 60, l: "60" },
                      { v: 72, l: "72" },
                      { v: 80, l: "80" },
                      { v: 90, l: "90" },
                      { v: 120, l: "120" },
                      { v: 999, l: "Libre" },
                    ] as cap}
                      <button
                        type="button"
                        onclick={() => updateField("baseFpsCap", cap.v, true)}
                        class={[
                          "rounded-md border px-1 py-1 text-[11px] font-mono font-bold transition-colors cursor-pointer",
                          (nr.baseFpsCap ?? 0) === cap.v
                            ? "border-cyan-400/80 bg-cyan-500/30 text-white"
                            : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
                        ]}
                      >
                        {cap.l}
                      </button>
                    {/each}
                  </div>
                </div>

                <!-- Columna derecha: Ajustes del motor activo -->
                <div class="space-y-2">
                  {#if (nr.fgEngine ?? 0) === 4}
                    <!-- SOLO visible cuando el motor es Intel XeSS-FG -->
                    <div class="rounded-lg border border-sky-400/25 bg-sky-950/20 px-2.5 py-2 space-y-1">
                      <div class="flex items-center justify-between gap-2">
                        <span class="text-[11px] font-semibold text-fg">🖥️ V-Sync (XeSS-FG)</span>
                        <Toggle
                          checked={nr.xessVsync ?? false}
                          onchange={(v) => updateField("xessVsync", v, true)}
                        />
                      </div>
                      <p class="text-[10px] text-muted leading-snug">
                        Ata cada fotograma, real o generado, al refresco del monitor: nunca más FPS que Hz y sin
                        cortes. Añade algo de latencia. Apagado, usa FreeSync con la salida justo por debajo de los Hz.
                      </p>
                    </div>
                  {/if}
                  {#if (nr.fgEngine ?? 0) >= 1}
                    <label class="flex flex-col gap-1">
                      <div class="flex justify-between text-[11px]">
                        <span class="font-semibold text-fg">🛡️ Protección Cockpit / Espejos / HUD</span>
                        <span class="font-mono text-rose-300">{Math.round((nr.amfHudProtect ?? 0.55) * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min="0"
                        max="1"
                        step="0.05"
                        value={nr.amfHudProtect ?? 0.55}
                        oninput={(e) => updateField("amfHudProtect", parseFloat(e.currentTarget.value))}
                        class="accent-rose-400"
                      />
                    </label>
                  {/if}

                  {#if (nr.fgEngine ?? 0) === 1}
                    <!-- SOLO visible cuando el motor es AMD AMF FRC -->
                    <div class="grid grid-cols-2 gap-2">
                      <div class="space-y-1">
                        <div class="text-[10px] font-semibold text-muted">Perfil AMD FRC</div>
                        <div class="grid grid-cols-3 gap-1">
                          {#each [
                            { v: 0, l: "Low" },
                            { v: 1, l: "High" },
                            { v: 2, l: "Super" },
                          ] as prof}
                            <button
                              type="button"
                              onclick={() => updateField("amfProfile", prof.v, true)}
                              class={[
                                "rounded-md border px-1 py-1 text-[10px] font-bold transition-colors cursor-pointer",
                                (nr.amfProfile ?? 2) === prof.v
                                  ? "border-rose-400/80 bg-rose-500/30 text-white"
                                  : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
                              ]}
                            >
                              {prof.l}
                            </button>
                          {/each}
                        </div>
                      </div>
                      <div class="space-y-1">
                        <div class="text-[10px] font-semibold text-muted">Búsqueda MV</div>
                        <div class="grid grid-cols-2 gap-1">
                          {#each [
                            { v: false, l: "Nativa" },
                            { v: true, l: "Rend." },
                          ] as mv}
                            <button
                              type="button"
                              onclick={() => updateField("amfPerfSearch", mv.v, true)}
                              class={[
                                "rounded-md border px-1 py-1 text-[10px] font-bold transition-colors cursor-pointer",
                                (nr.amfPerfSearch ?? false) === mv.v
                                  ? "border-rose-400/80 bg-rose-500/30 text-white"
                                  : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
                              ]}
                            >
                              {mv.l}
                            </button>
                          {/each}
                        </div>
                      </div>
                    </div>
                  {/if}
                </div>
              </div>
            {/if}
          </div>

          <!-- 2. SUPER RESOLUTION (MDT-SR) + BAJA LATENCIA (2 columnas limpias y alineadas) -->
          <div class="grid gap-3 md:grid-cols-3">
            <div class="md:col-span-2 rounded-xl border border-emerald-400/30 bg-emerald-950/15 p-3.5 space-y-2.5">
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-bold uppercase tracking-wider text-emerald-200">
                  🔬 Super Resolution / Escalado (MDT-SR)
                </span>
                <span class="font-mono text-[11px] text-emerald-300">
                  {(nr.srMode ?? 0) === 0
                    ? "OFF"
                    : (nr.srMode ?? 0) === 4
                      ? "FSR 3.1 / 4 ML (DX12)"
                      : (nr.srMode ?? 0) === 1
                        ? "AMD VideoSR 1.1"
                        : (nr.srMode ?? 0) === 2
                          ? "AMD FSR 1.0"
                          : "NVIDIA NIS / RCAS"}
                </span>
              </div>
              <div class="grid grid-cols-5 gap-1.5">
                {#each [
                  { v: 0, l: "OFF", sub: "Sin SR" },
                  { v: 4, l: "FSR 3.1/4", sub: "DX12 Auto" },
                  { v: 1, l: "VideoSR 1.1", sub: "AMD AMF" },
                  { v: 2, l: "FSR 1.0", sub: "AMD AMF" },
                  { v: 3, l: "NIS / RCAS", sub: "Multi-GPU" },
                ] as sr}
                  <button
                    type="button"
                    onclick={() => updateField("srMode", sr.v, true)}
                    class={[
                      "flex flex-col items-center rounded-lg border px-1.5 py-1.5 transition-colors cursor-pointer",
                      (nr.srMode ?? 0) === sr.v
                        ? "border-emerald-400/80 bg-emerald-500/30 text-white"
                        : "border-white/10 bg-black/30 text-muted hover:text-fg",
                    ]}
                  >
                    <span class="text-[11px] font-bold">{sr.l}</span>
                    <span class="text-[9px] opacity-75">{sr.sub}</span>
                  </button>
                {/each}
              </div>
              {#if (nr.srMode ?? 0) > 0}
                <label class="flex flex-col gap-1 pt-0.5">
                  <div class="flex justify-between text-[11px]">
                    <span class="font-semibold text-emerald-100">✨ Nitidez Super Resolution</span>
                    <span class="font-mono text-emerald-300">{Math.round((nr.srSharpness ?? 0.50) * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={nr.srSharpness ?? 0.50}
                    oninput={(e) => updateField("srSharpness", parseFloat(e.currentTarget.value))}
                    class="accent-emerald-400"
                  />
                </label>
              {/if}
            </div>

            <div class="flex flex-col justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-950/15 p-3.5">
              <div>
                <div class="text-xs font-bold text-amber-200">
                  ⚡ Baja Latencia (Anti-Lag Externo)
                </div>
                <p class="text-[11px] text-muted mt-1 leading-snug">
                  Temporizador a 1 ms + prioridad máxima de hilo + vaciado inmediato GPU para mínimo input lag.
                </p>
              </div>
              <div class="flex items-center justify-between pt-2 border-t border-amber-400/15">
                <span class="text-xs font-semibold text-fg">
                  {(nr.latencyBoost ?? true) ? "Activado" : "Desactivado"}
                </span>
                <Toggle
                  checked={nr.latencyBoost ?? true}
                  onchange={(v) => updateField("latencyBoost", v, true)}
                />
              </div>
            </div>
          </div>
        </div>
        {#if !gpuUnsupported}
        <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {#each SPEED_PRESETS as sp}
            {@const isCurrent =
              Math.abs(nr.resolutionScale - sp.scale) < 0.03 &&
              nr.passes === sp.passes}
            <button
              type="button"
              onclick={() => applySpeedPreset(sp)}
              class={[
                "flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-all cursor-pointer",
                isCurrent
                  ? "border-emerald-400/70 bg-emerald-500/20 text-emerald-100"
                  : "border-white/10 bg-black/25 text-fg hover:border-emerald-400/45 hover:bg-emerald-500/10",
              ]}
            >
              <span class="text-xs font-bold">{sp.label}</span>
              <span class="text-[10px] text-emerald-300/90">{sp.fpsHint}</span>
            </button>
          {/each}
        </div>
        {/if}
      </div>

      {#if !gpuUnsupported && !isNvidia}
      <!-- Selector de Red Neuronal -->
      <div>
        <div class="mb-2 flex items-center justify-between">
          <span class="text-xs font-bold uppercase tracking-wider text-muted">
            Red Neuronal DLSS 5
          </span>
          <span class="text-[11px] text-muted">
            Atajos en pista: <kbd class="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-fg">End</kbd> NR Control ·
            <kbd class="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-fg">F6</kbd> ON/OFF ·
            <kbd class="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-fg">Ctrl+F11</kbd> Cambiar red
          </span>
        </div>
        <div class="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {#each MODELS as m}
            {@const available = status.availableModels.includes(m.id)}
            {@const active = nr.model === m.id}
            <button
              type="button"
              disabled={!available}
              onclick={() => updateField("model", m.id, true)}
              class={[
                "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-all cursor-pointer",
                active
                  ? "border-violet-400/70 bg-violet-500/20 shadow-[0_0_16px_rgba(139,92,246,0.22)]"
                  : available
                    ? "border-white/10 bg-white/[0.03] hover:border-violet-400/40 hover:bg-white/[0.05]"
                    : "border-white/5 bg-white/[0.01] opacity-40 cursor-not-allowed",
              ]}
            >
              <div class="flex w-full items-center justify-between gap-1">
                <span class="text-xs font-bold text-fg">{m.label}</span>
                {#if active}
                  <span class="h-2 w-2 rounded-full bg-violet-400"></span>
                {/if}
              </div>
              <span class="text-[10px] font-semibold text-violet-300">{m.tag}</span>
              <span class="text-[11px] leading-snug text-muted">{m.desc}</span>
            </button>
          {/each}
        </div>
      </div>

      <!-- Capas INT4 + Estilo + Upscaler Edge-Aware + OSD -->
      <div class="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
        <div class="rounded-xl border border-white/10 bg-black/20 p-3">
          <div class="mb-2 text-[11px] font-bold uppercase tracking-wider text-muted">
            Reescalado NR (Upsample)
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            {#each UPSAMPLE_MODES as up}
              <button
                type="button"
                onclick={() => updateField("lookUpsample", up.value, true)}
                class={[
                  "rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer",
                  (nr.lookUpsample ?? 3) === up.value
                    ? "border-emerald-400/60 bg-emerald-500/25 text-emerald-100"
                    : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
                ]}
              >
                {up.label}
              </button>
            {/each}
          </div>
        </div>

        <div class="rounded-xl border border-white/10 bg-black/20 p-3">
          <div class="mb-2 text-[11px] font-bold uppercase tracking-wider text-muted">
            Estilo Neural (NRStyle)
          </div>
          <div class="flex gap-1.5">
            {#each STYLES as st}
              <button
                type="button"
                onclick={() => updateField("style", st.value, true)}
                class={[
                  "flex-1 rounded-lg border px-2 py-1.5 text-xs font-semibold transition-colors cursor-pointer",
                  nr.style === st.value
                    ? "border-violet-400/60 bg-violet-500/25 text-violet-100"
                    : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
                ]}
              >
                {st.label}
              </button>
            {/each}
          </div>
        </div>

        <div class="rounded-xl border border-white/10 bg-black/20 p-3">
          <div class="mb-2 text-[11px] font-bold uppercase tracking-wider text-muted">
            OSD en pantalla
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            {#each OSD_MODES as o}
              <button
                type="button"
                onclick={() => updateField("osd", o.value, true)}
                class={[
                  "rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer",
                  nr.osd === o.value
                    ? "border-violet-400/60 bg-violet-500/25 text-violet-100"
                    : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
                ]}
              >
                {o.label}
              </button>
            {/each}
          </div>
        </div>

        <div class="rounded-xl border border-white/10 bg-black/20 p-3">
          <div class="mb-2 flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-muted">
            <span>Capas INT4 (Optimized)</span>
            {#if nr.model !== "CC_SILVER_AARDWOLD_OPTIMIZED"}
              <span class="text-[10px] font-normal opacity-60">Solo Opt.</span>
            {/if}
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            {#each OPT_LAYERS as lv}
              <button
                type="button"
                disabled={nr.model !== "CC_SILVER_AARDWOLD_OPTIMIZED" && nr.model !== "CC_SMALL_FP8_OPTIMIZED"}
                onclick={() => updateField("optimizedLayers", lv.value, true)}
                class={[
                  "rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed",
                  nr.optimizedLayers === lv.value
                    ? "border-violet-400/60 bg-violet-500/25 text-violet-100"
                    : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
                ]}
              >
                {lv.label}
              </button>
            {/each}
          </div>
        </div>
      </div>

      {/if}
      {#if !gpuUnsupported}
      <!-- Sliders en vivo -->
      <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <label class="flex flex-col gap-1.5 rounded-xl border border-white/10 bg-black/20 p-3">
          <div class="flex items-center justify-between text-xs">
            <span class="font-semibold text-fg">Intensidad NR</span>
            <span class="font-mono text-violet-300">{nr.intensity.toFixed(2)}</span>
          </div>
          <input
            type="range"
            min="0"
            max="2"
            step="0.05"
            value={nr.intensity}
            oninput={(e) => updateField("intensity", parseFloat(e.currentTarget.value))}
            class="accent-violet-400"
          />
        </label>

        <label class="flex flex-col gap-1.5 rounded-xl border border-white/10 bg-black/20 p-3">
          <div class="flex items-center justify-between text-xs">
            <span class="font-semibold text-fg">Tono Local</span>
            <span class="font-mono text-violet-300">{nr.localTone.toFixed(2)}</span>
          </div>
          <input
            type="range"
            min="0"
            max="2"
            step="0.05"
            value={nr.localTone}
            oninput={(e) => updateField("localTone", parseFloat(e.currentTarget.value))}
            class="accent-violet-400"
          />
        </label>

        <label class="flex flex-col gap-1.5 rounded-xl border border-white/10 bg-black/20 p-3">
          <div class="flex items-center justify-between text-xs">
            <span class="font-semibold text-fg">Estructura Local</span>
            <span class="font-mono text-violet-300">{nr.localStructure.toFixed(2)}</span>
          </div>
          <input
            type="range"
            min="0"
            max="2"
            step="0.05"
            value={nr.localStructure}
            oninput={(e) => updateField("localStructure", parseFloat(e.currentTarget.value))}
            class="accent-violet-400"
          />
        </label>

        <label class="flex flex-col gap-1.5 rounded-xl border border-white/10 bg-black/20 p-3">
          <div class="flex items-center justify-between text-xs">
            <span class="font-semibold text-fg">Escala Red NR</span>
            <span class="font-mono text-violet-300">{Math.round(nr.resolutionScale * 100)}%</span>
          </div>
          <input
            type="range"
            min="0.33"
            max="1"
            step="0.01"
            value={nr.resolutionScale}
            oninput={(e) => updateField("resolutionScale", parseFloat(e.currentTarget.value))}
            class="accent-violet-400"
          />
        </label>

        <label class="flex flex-col gap-1.5 rounded-xl border border-white/10 bg-black/20 p-3">
          <div class="flex items-center justify-between text-xs">
            <span class="font-semibold text-fg">Pasadas (Passes)</span>
            <span class="font-mono text-violet-300">{nr.passes}x</span>
          </div>
          <input
            type="range"
            min="1"
            max="4"
            step="1"
            value={nr.passes}
            oninput={(e) => updateField("passes", parseInt(e.currentTarget.value, 10))}
            class="accent-violet-400"
          />
        </label>
      </div>

      {/if}
      {#if !gpuUnsupported && !isNvidia}
      <!-- Detalle Visual Avanzado & Fast Passes (0 pérdida de FPS) -->
      <div class="rounded-xl border border-violet-400/25 bg-violet-950/15 p-3.5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span class="text-xs font-bold uppercase tracking-wider text-violet-300">
              ✨ Detalle Visual Avanzado &amp; Fast Passes (0 pérdida de FPS)
            </span>
            <p class="text-[11px] text-muted mt-0.5">
              Multiplican el impacto visual y el micro-detalle de DLSS 5 ejecutando la red neuronal
              <strong>una sola vez por frame</strong> (cambios instantáneos sin reiniciar la red).
            </p>
          </div>
        </div>

        <div class="grid gap-2.5 md:grid-cols-3">
          <div class="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/25 px-3 py-2">
            <div>
              <div class="text-xs font-bold text-violet-200">⚡ Fast Passes (Extrapolación)</div>
              <div class="text-[10px] text-muted">Aspecto de 2x–4x pasadas al coste de 1x</div>
            </div>
            <Toggle
              checked={nr.fastPasses ?? false}
              onchange={(v) => updateField("fastPasses", v, true)}
            />
          </div>

          <div class="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/25 px-3 py-2">
            <div>
              <div class="text-xs font-bold text-violet-200">🎨 Ajuste Fino de Look</div>
              <div class="text-[10px] text-muted">Detalle, luz, color, sombras y anti-halo</div>
            </div>
            <Toggle
              checked={nr.lookMode ?? false}
              onchange={(v) => updateField("lookMode", v, true)}
            />
          </div>

          <div class="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/25 px-3 py-2">
            <div>
              <div class="text-xs font-bold text-violet-200">🧊 Semilla Estable</div>
              <div class="text-[10px] text-muted">Reduce chisporroteo en asfalto lejano</div>
            </div>
            <Toggle
              checked={!(nr.noiseEveryFrame ?? true)}
              onchange={(v) => updateField("noiseEveryFrame", !v, true)}
            />
          </div>
        </div>

        {#if nr.fastPasses}
          <div class="grid gap-2.5 sm:grid-cols-3 rounded-lg border border-violet-400/20 bg-black/25 p-3">
            <label class="flex flex-col gap-1">
              <div class="flex justify-between text-xs">
                <span class="font-semibold text-fg">Fuerza Fast Passes</span>
                <span class="font-mono text-violet-300">{(nr.fastPassesStrength ?? 2.2).toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min="1"
                max="5"
                step="0.1"
                value={nr.fastPassesStrength ?? 2.2}
                oninput={(e) => updateField("fastPassesStrength", parseFloat(e.currentTarget.value))}
                class="accent-violet-400"
              />
            </label>

            <label class="flex flex-col gap-1">
              <div class="flex justify-between text-xs">
                <span class="font-semibold text-fg">Micro-Detalle Extra</span>
                <span class="font-mono text-violet-300">{(nr.fastPassesFine ?? 0.35).toFixed(2)}</span>
              </div>
              <input
                type="range"
                min="0"
                max="2"
                step="0.05"
                value={nr.fastPassesFine ?? 0.35}
                oninput={(e) => updateField("fastPassesFine", parseFloat(e.currentTarget.value))}
                class="accent-violet-400"
              />
            </label>

            <div class="flex items-center justify-between gap-2 px-1">
              <span class="text-xs font-semibold text-fg">Limitar Halos</span>
              <Toggle
                checked={nr.fastPassesHaloLimit ?? true}
                onchange={(v) => updateField("fastPassesHaloLimit", v, true)}
              />
            </div>
          </div>
        {/if}

        {#if nr.lookMode}
          <div class="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 rounded-lg border border-violet-400/20 bg-black/25 p-3">
            <label class="flex flex-col gap-1">
              <div class="flex justify-between text-xs">
                <span class="font-semibold text-fg">Micro-Detalle (Asfalto/Carbono)</span>
                <span class="font-mono text-violet-300">{(nr.lookDetail ?? 1.0).toFixed(2)}</span>
              </div>
              <input
                type="range"
                min="0"
                max="2"
                step="0.05"
                value={nr.lookDetail ?? 1.0}
                oninput={(e) => updateField("lookDetail", parseFloat(e.currentTarget.value))}
                class="accent-violet-400"
              />
            </label>

            <label class="flex flex-col gap-1">
              <div class="flex justify-between text-xs">
                <span class="font-semibold text-fg">Iluminación Global (Tono)</span>
                <span class="font-mono text-violet-300">{(nr.lookTone ?? 1.0).toFixed(2)}</span>
              </div>
              <input
                type="range"
                min="0"
                max="2"
                step="0.05"
                value={nr.lookTone ?? 1.0}
                oninput={(e) => updateField("lookTone", parseFloat(e.currentTarget.value))}
                class="accent-violet-400"
              />
            </label>

            <label class="flex flex-col gap-1">
              <div class="flex justify-between text-xs">
                <span class="font-semibold text-fg">Color Neural</span>
                <span class="font-mono text-violet-300">{(nr.lookColour ?? 1.0).toFixed(2)}</span>
              </div>
              <input
                type="range"
                min="0"
                max="2"
                step="0.05"
                value={nr.lookColour ?? 1.0}
                oninput={(e) => updateField("lookColour", parseFloat(e.currentTarget.value))}
                class="accent-violet-400"
              />
            </label>

            <label class="flex flex-col gap-1">
              <div class="flex justify-between text-xs">
                <span class="font-semibold text-fg">Sombras / Cockpit</span>
                <span class="font-mono text-violet-300">{(nr.lookShadows ?? 1.0).toFixed(2)}</span>
              </div>
              <input
                type="range"
                min="0"
                max="2"
                step="0.05"
                value={nr.lookShadows ?? 1.0}
                oninput={(e) => updateField("lookShadows", parseFloat(e.currentTarget.value))}
                class="accent-violet-400"
              />
            </label>

            <label class="flex flex-col gap-1">
              <div class="flex justify-between text-xs">
                <span class="font-semibold text-fg">Luces Altas / Cielo</span>
                <span class="font-mono text-violet-300">{(nr.lookHighlights ?? 1.0).toFixed(2)}</span>
              </div>
              <input
                type="range"
                min="0"
                max="2"
                step="0.05"
                value={nr.lookHighlights ?? 1.0}
                oninput={(e) => updateField("lookHighlights", parseFloat(e.currentTarget.value))}
                class="accent-violet-400"
              />
            </label>

            <label class="flex flex-col gap-1">
              <div class="flex justify-between text-xs">
                <span class="font-semibold text-fg">Anti-Halo (Coches/Pianos)</span>
                <span class="font-mono text-violet-300">{Math.round((nr.lookHalo ?? 0) * 100)}%</span>
              </div>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={nr.lookHalo ?? 0}
                oninput={(e) => updateField("lookHalo", parseFloat(e.currentTarget.value))}
                class="accent-violet-400"
              />
            </label>
          </div>
        {/if}

        <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs">
          <span class="font-semibold text-muted">Restauración de Negros SDR (Cockpit):</span>
          <div class="flex gap-1.5">
            {#each [
              { v: 0, l: "Estándar" },
              { v: 2, l: "Suave" },
              { v: 1, l: "Negro Profundo" },
            ] as opt}
              <button
                type="button"
                onclick={() => updateField("sdrBlackRestore", opt.v, true)}
                class={[
                  "rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer",
                  (nr.sdrBlackRestore ?? 0) === opt.v
                    ? "border-violet-400/60 bg-violet-500/25 text-violet-100"
                    : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
                ]}
              >
                {opt.l}
              </button>
            {/each}
          </div>
        </div>
      </div>

      <!-- Log en vivo -->
      <div class="flex items-center justify-between border-t border-white/10 pt-2.5 text-[11px] text-muted">
        <span>
          💡 La 1ª vez que actives DLSS 5 NR el driver compila los shaders ACO (~15–60 s) y luego queda en caché.
        </span>
        <button
          type="button"
          class="text-violet-300 hover:underline cursor-pointer"
          onclick={() => {
            showLogs = !showLogs;
            if (showLogs) void refreshStatus();
          }}
        >
          {showLogs ? "Ocultar log" : "Ver dlssnr-amd.log"}
        </button>
      </div>

      {#if showLogs}
        <div
          class="max-h-44 overflow-y-auto rounded-lg border border-white/10 bg-black/50 p-3 font-mono text-[11px] text-zinc-300 space-y-0.5"
        >
          {#if status.lastLogLines.length === 0}
            <div class="text-muted">Aún no hay entradas en dlssnr-amd.log (activa DLSS 5 NR con MDT-FX activo).</div>
          {:else}
            {#each status.lastLogLines as line}
              <div class="break-all">{line}</div>
            {/each}
          {/if}
        </div>
      {/if}
      {/if}
    </div>
  {/if}
</div>

{#if showGuide}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-[1000] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    onclick={(e) => {
      if (e.target === e.currentTarget) showGuide = false;
    }}
  >
    <div
      class="relative flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-violet-400/35 bg-[#0c0e14] shadow-[0_24px_80px_rgba(0,0,0,0.85)]"
    >
      <!-- Header modal -->
      <div class="flex items-center justify-between gap-3 border-b border-white/10 bg-violet-950/25 px-5 py-4">
        <div>
          <h3 class="text-base font-bold text-fg">
            📖 Guía Completa · DLSS 5 Neural Rendering, MDT-FG y Optimización por GPU
          </h3>
          <p class="mt-0.5 text-xs text-muted">
            Cómo funciona el pipeline 100% externo (0% riesgo EAC), límite de FPS en LMU y ajustes en AMD / NVIDIA / Intel.
          </p>
        </div>
        <button
          type="button"
          class="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-bold text-fg hover:bg-white/15 cursor-pointer"
          onclick={() => (showGuide = false)}
        >
          ✕ Cerrar
        </button>
      </div>

      <!-- Contenido desplazable -->
      <div class="overflow-y-auto p-5 space-y-5 text-xs text-zinc-200 leading-relaxed">
        <!-- 1. Cómo funciona -->
        <section class="rounded-xl border border-white/10 bg-white/[0.025] p-4 space-y-2">
          <h4 class="text-xs font-bold uppercase tracking-wider text-violet-300">
            1. ¿Cómo funciona todo sin tocar Le Mans Ultimate? (0% Riesgo EAC)
          </h4>
          <p class="text-zinc-300">
            MDT-HUD <strong>no inyecta ninguna DLL en <code>Le Mans Ultimate.exe</code></strong>. En su lugar,
            <code>MDT-FX Engine</code> captura la imagen de LMU GPU-a-GPU (DXGI Desktop Duplication), aplica
            <strong>DLSS 5 Neural Rendering</strong> y/o <strong>MDT-FG (2x/3x/4x)</strong> en su propia ventana externa y
            deja el overlay del HUD por encima, siempre 100% nítido.
          </p>
          <div class="grid gap-2 pt-1 sm:grid-cols-3">
            <div class="rounded-lg border border-white/10 bg-black/30 p-2.5">
              <div class="font-bold text-emerald-300">🚀 Turbo Bypass (&lt;0,1 ms)</div>
              <div class="text-[11px] text-muted mt-0.5">
                Salta los shaders HLSL de MDT-FX y manda LMU directo a DLSS 5 / MDT-FG para sacar los máximos FPS.
              </div>
            </div>
            <div class="rounded-lg border border-white/10 bg-black/30 p-2.5">
              <div class="font-bold text-violet-300">⚡ Fast Passes + Look Fino</div>
              <div class="text-[11px] text-muted mt-0.5">
                Multiplican el detalle de asfalto, carbono e iluminación ejecutando la red solo 1 vez (<strong>0 FPS perdidos</strong>).
              </div>
            </div>
            <div class="rounded-lg border border-white/10 bg-black/30 p-2.5">
              <div class="font-bold text-cyan-300">🌀 MDT-FG + Low-Latency</div>
              <div class="text-[11px] text-muted mt-0.5">
                Generación de frames 2x/3x/4x en DX11 + timer de 1 ms + <code>Flush</code> GPU inmediato (AMD, NVIDIA e Intel).
              </div>
            </div>
          </div>
        </section>

        <!-- 2. Ajustes obligatorios en Le Mans Ultimate -->
        <section class="rounded-xl border border-amber-400/30 bg-amber-950/15 p-4 space-y-2">
          <h4 class="text-xs font-bold uppercase tracking-wider text-amber-300">
            2. Ajustes clave en Le Mans Ultimate (imprescindibles para 0 stuttering)
          </h4>
          <ul class="list-disc pl-5 space-y-1.5 text-zinc-200">
            <li>
              <strong>Modo de pantalla:</strong> pon siempre <strong>Ventana sin bordes (Borderless)</strong>. Nunca Pantalla completa exclusiva.
            </li>
            <li>
              <strong>V-Sync dentro de LMU:</strong> <strong>DESACTIVADO (OFF)</strong>. Evita doble espera de sincronización y caídas a la mitad de FPS.
            </li>
            <li>
              <strong>Límite de FPS en LMU (MUY IMPORTANTE):</strong> limita los FPS del juego a un valor donde tu GPU trabaje al
              <strong>80–85% de carga</strong>. Si LMU satura la GPU al 99–100%, no deja los 3–5 ms de margen a DLSS 5 / MDT-FG y aparecen tirones.
              <div class="mt-1 text-[11px] text-amber-200/90">
                • <strong>Sin MDT-FG:</strong> limita LMU a 90–115 FPS (o 3–5 FPS por debajo de los Hz de tu monitor).<br />
                • <strong>Con MDT-FG 2x:</strong> limita LMU a la mitad de los Hz de tu monitor (ej. 60–72 FPS base → 120–144 FPS finales ultra-suaves).
              </div>
            </li>
            <li>
              <strong>Contador real:</strong> activa <strong>📊 Contador FPS Reales</strong> en este panel (las superposiciones de AMD/NVIDIA miden LMU y no ven los frames finales de DLSS 5 / MDT-FG).
            </li>
          </ul>
        </section>

        <!-- 3. Configuración según tu tarjeta gráfica -->
        <section class="rounded-xl border border-white/10 bg-white/[0.025] p-4 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h4 class="text-xs font-bold uppercase tracking-wider text-sky-300">
              3. Configuración recomendada según tu Tarjeta Gráfica
            </h4>
            <div class="flex gap-1.5">
              <button
                type="button"
                onclick={() => (guideGpu = "amd")}
                class={[
                  "rounded-lg border px-3 py-1 text-xs font-bold cursor-pointer transition-colors",
                  guideGpu === "amd"
                    ? "border-rose-400/70 bg-rose-500/25 text-rose-100"
                    : "border-white/10 bg-black/30 text-muted hover:text-fg",
                ]}
              >
                🔴 AMD Radeon
              </button>
              <button
                type="button"
                onclick={() => (guideGpu = "nvidia")}
                class={[
                  "rounded-lg border px-3 py-1 text-xs font-bold cursor-pointer transition-colors",
                  guideGpu === "nvidia"
                    ? "border-emerald-400/70 bg-emerald-500/25 text-emerald-100"
                    : "border-white/10 bg-black/30 text-muted hover:text-fg",
                ]}
              >
                🟢 NVIDIA GeForce
              </button>
              <button
                type="button"
                onclick={() => (guideGpu = "intel")}
                class={[
                  "rounded-lg border px-3 py-1 text-xs font-bold cursor-pointer transition-colors",
                  guideGpu === "intel"
                    ? "border-sky-400/70 bg-sky-500/25 text-sky-100"
                    : "border-white/10 bg-black/30 text-muted hover:text-fg",
                ]}
              >
                🔵 Intel Arc
              </button>
            </div>
          </div>

          {#if guideGpu === "amd"}
            <div class="space-y-3 rounded-lg border border-rose-400/25 bg-rose-950/15 p-3.5">
              <div class="font-bold text-rose-200">
                AMD Radeon · RX 9000 (RDNA4) y RX 7000 / 700M–8000S (RDNA3)
              </div>
              <div class="grid gap-3 md:grid-cols-2">
                <div class="space-y-1.5">
                  <div class="text-[11px] font-bold uppercase text-rose-300">Ajustes dentro de MDT-HUD</div>
                  <ul class="list-disc pl-4 space-y-1 text-[11px] text-zinc-200">
                    <li><strong>Requisitos DLSS 5:</strong> Driver AMD 26.9+ y <code>nvngx_dlssnr.dll</code> oficial <code>310.9.16</code> (4 redes) o <code>310.8.0</code>.</li>
                    <li><strong>RX 9070 XT / 9070 (RDNA4):</strong> usa <strong>🎬 Calidad Alta (72%)</strong> o <strong>🏎️ Foveated Auto</strong> + <code>CC_SMALL_FP8_OPTIMIZED</code> (Ultra Perf INT4) + <strong>Turbo Bypass ON</strong>.</li>
                    <li><strong>RX 7900 / 7800 / 7700 (RDNA3):</strong> usa <strong>🚀 Máximos FPS (45%)</strong> o <strong>⚡ Fluido (58%)</strong> con <code>CC_SMALL_FP8_OPTIMIZED</code> o <code>SILVER_AARDWOLD Opt. (Ultra Perf)</code>.</li>
                    <li><strong>Más nitidez sin perder FPS:</strong> activa <strong>⚡ Fast Passes (2.0x)</strong> + <strong>🎨 Ajuste Fino</strong> (Micro-Detalle <code>1.30</code>, Negros SDR: <code>Suave</code>).</li>
                  </ul>
                </div>
                <div class="space-y-1.5">
                  <div class="text-[11px] font-bold uppercase text-rose-300">Panel AMD Software: Adrenalin</div>
                  <ul class="list-disc pl-4 space-y-1 text-[11px] text-zinc-200">
                    <li><strong>Radeon Anti-Lag:</strong> <strong>Activado</strong> (junto a <strong>MDT Low-Latency Boost ON</strong>).</li>
                    <li><strong>Radeon Chill / Enhanced Sync / Esperar actualización vertical:</strong> <strong>Desactivados</strong>.</li>
                    <li><strong>Truco 1% Low (Rendimiento → Ajuste):</strong> sube la <strong>Frecuencia mínima de GPU</strong> a unos 200–300 MHz por debajo de la máxima para evitar bajones de reloj entre frames.</li>
                    <li><strong>AFMF 2 (opcional):</strong> puedes activarlo sobre <code>MDT-HUD.exe</code> en lugar de MDT-FG, pero <strong>nunca actives AFMF 2 y MDT-FG a la vez</strong>.</li>
                  </ul>
                </div>
              </div>
            </div>
          {:else if guideGpu === "nvidia"}
            <div class="space-y-3 rounded-lg border border-emerald-400/25 bg-emerald-950/15 p-3.5">
              <div class="font-bold text-emerald-200">
                NVIDIA GeForce · RTX 20 / 30 / 40 / 50 (y GTX 16)
              </div>
              <div class="rounded-lg border border-emerald-400/25 bg-black/30 p-2.5 text-[11px] text-emerald-100">
                ℹ️ El backend <code>DLSSNR-AMD</code> usa código máquina exclusivo de AMD ACO, pero en NVIDIA tienes al 100%
                <strong>MDT-FX Engine</strong> (436 presets OnBoard ReShade + LUTs 3D + Lumen GI),
                <strong>🌀 MDT-FG (2x/3x/4x)</strong> y <strong>⚡ MDT Low-Latency Boost</strong> con 0% riesgo EAC.
              </div>
              <div class="grid gap-3 md:grid-cols-2">
                <div class="space-y-1.5">
                  <div class="text-[11px] font-bold uppercase text-emerald-300">Ajustes dentro de MDT-HUD</div>
                  <ul class="list-disc pl-4 space-y-1 text-[11px] text-zinc-200">
                    <li>Activa <strong>MDT-FX Engine</strong> (usa <strong>⚡ Modo Rendimiento</strong> si buscas &lt;0,25 ms por frame).</li>
                    <li>Activa <strong>🌀 MDT-FG 2x</strong> (o 3x en monitores 240Hz+) + <strong>⚡ MDT Low-Latency Boost ON</strong>.</li>
                    <li>Combínalo con un preset de la biblioteca <code>MDT-xxxx</code> o tu LUT 3D propio para un look fotorealista a 144+ FPS.</li>
                  </ul>
                </div>
                <div class="space-y-1.5">
                  <div class="text-[11px] font-bold uppercase text-emerald-300">Panel de Control NVIDIA / NVIDIA App</div>
                  <ul class="list-disc pl-4 space-y-1 text-[11px] text-zinc-200">
                    <li><strong>Modo de baja latencia:</strong> <strong>Ultra</strong> (o Activado).</li>
                    <li><strong>Administración de energía:</strong> <strong>Preferir rendimiento máximo</strong>.</li>
                    <li><strong>Sincronización vertical (V-Sync):</strong> <strong>Desactivado</strong> en <code>Le Mans Ultimate.exe</code> y <code>MDT-HUD.exe</code>.</li>
                    <li><strong>G-Sync:</strong> actívalo para <em>Modo ventana y pantalla completa</em> y limita LMU a la mitad de los Hz si usas MDT-FG 2x.</li>
                  </ul>
                </div>
              </div>
            </div>
          {:else}
            <div class="space-y-3 rounded-lg border border-sky-400/25 bg-sky-950/15 p-3.5">
              <div class="font-bold text-sky-200">
                Intel Arc · Serie A (Alchemist) y Serie B (Battlemage)
              </div>
              <div class="rounded-lg border border-sky-400/25 bg-black/30 p-2.5 text-[11px] text-sky-100">
                ℹ️ El backend <code>DLSSNR-AMD</code> es exclusivo de AMD ACO, pero en Intel Arc funcionan al 100%
                <strong>MDT-FX Engine</strong>, <strong>🌀 MDT-FG (2x/3x/4x)</strong> y <strong>⚡ MDT Low-Latency Boost</strong>.
              </div>
              <div class="grid gap-3 md:grid-cols-2">
                <div class="space-y-1.5">
                  <div class="text-[11px] font-bold uppercase text-sky-300">Ajustes dentro de MDT-HUD</div>
                  <ul class="list-disc pl-4 space-y-1 text-[11px] text-zinc-200">
                    <li>Activa <strong>MDT-FX Engine</strong> en <strong>⚡ Modo Rendimiento</strong> para máxima fluidez.</li>
                    <li>Activa <strong>🌀 MDT-FG 2x</strong> + <strong>⚡ MDT Low-Latency Boost ON</strong> y el <strong>📊 Contador FPS Reales</strong>.</li>
                  </ul>
                </div>
                <div class="space-y-1.5">
                  <div class="text-[11px] font-bold uppercase text-sky-300">Intel Graphics Software / Arc Control</div>
                  <ul class="list-disc pl-4 space-y-1 text-[11px] text-zinc-200">
                    <li><strong>Low Latency Mode:</strong> <strong>On + Boost</strong>.</li>
                    <li><strong>Smooth Sync / V-Sync:</strong> <strong>Desactivado</strong> para LMU y MDT-HUD.</li>
                    <li><strong>Resizable BAR (BIOS):</strong> imprescindible tenerlo <strong>Activado</strong> en Intel Arc para evitar tirones.</li>
                  </ul>
                </div>
              </div>
            </div>
          {/if}
        </section>

        <!-- 4. Atajos y trucos rápidos -->
        <section class="rounded-xl border border-white/10 bg-white/[0.025] p-4 space-y-2">
          <h4 class="text-xs font-bold uppercase tracking-wider text-emerald-300">
            4. Atajos en pista y resolución rápida de problemas
          </h4>
          <div class="flex flex-wrap gap-2 text-[11px]">
            <span class="rounded-md border border-white/10 bg-black/35 px-2.5 py-1"><kbd class="font-bold text-violet-300">End</kbd> Abrir menú NR Control</span>
            <span class="rounded-md border border-white/10 bg-black/35 px-2.5 py-1"><kbd class="font-bold text-violet-300">F6</kbd> Activar / Desactivar DLSS 5</span>
            <span class="rounded-md border border-white/10 bg-black/35 px-2.5 py-1"><kbd class="font-bold text-violet-300">Ctrl+F11</kbd> Cambiar red neuronal</span>
            <span class="rounded-md border border-white/10 bg-black/35 px-2.5 py-1"><kbd class="font-bold text-violet-300">F5</kbd> Captura comparativa antes/después</span>
          </div>
          <p class="text-[11px] text-muted pt-1">
            • <strong>¿La primera vez tarda ~30–60 s en aplicarse?</strong> Normal: AMD compila la caché de shaders ACO una sola vez.<br />
            • <strong>¿Bajan los FPS de golpe tras probar muchos presets?</strong> MDT-HUD usa <code>Residency = minimal</code> para liberar VRAM automáticamente; si Windows paginó memoria, reinicia MDT-HUD.<br />
            • <strong>¿Notas stuttering?</strong> Revisa en el contador el valor <strong>1% LOW</strong>: baja 10 FPS el límite de LMU o baja 1 nivel Sombras/Retrovisores hasta que la GPU tenga ~15% de margen libre.
          </p>
        </section>
      </div>
    </div>
  </div>
{/if}
