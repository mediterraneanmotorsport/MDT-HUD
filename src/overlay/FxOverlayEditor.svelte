<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { onMount } from "svelte";
  import { isNativeTauri } from "../lib/api";
  import {
    CLEAN_FX_SLIDERS,
    applyFxLook,
    config,
    DEFAULT_ONBOARD_FX,
    ONBOARD_FX_PRESETS,
    saveConfig,
    type OnboardFxConfig,
    type OnboardFxPresetId,
    type UserFxPreset,
  } from "../lib/config.svelte";

  let { onClose }: { onClose: () => void } = $props();

  type FxTab = "quick" | "color" | "nextgen" | "optics";
  type SliderDef = {
    key: keyof OnboardFxConfig;
    label: string;
    tab: "color" | "nextgen" | "optics";
    min: number;
    max: number;
    step: number;
    fmt?: (v: number) => string;
  };

  let tab = $state<FxTab>("quick");
  let search = $state("");
  let savedToast = $state("");
  let cubeLuts = $state<{ name: string; path: string }[]>([]);
  let newPresetName = $state("");
  let renamingPresetId = $state<string | null>(null);
  let renamingText = $state("");
  let showDiscordWebhook = $state(false);
  let sendingDiscord = $state(false);

  // Hold-to-compare Original (temporarily turns FX off while pressed)
  let holdingOriginal = $state(false);
  let enabledBeforeHold = false;

  // Undo / Redo stacks (up to 30 snapshots)
  let undoStack = $state<UserFxPreset["values"][]>([]);
  let redoStack = $state<UserFxPreset["values"][]>([]);
  let lastPushAt = 0;

  // A / B quick comparator slots
  let slotA = $state<UserFxPreset["values"] | null>(null);
  let slotB = $state<UserFxPreset["values"] | null>(null);
  let activeSlot = $state<"A" | "B" | null>(null);

  function toast(msg: string, ms = 1900) {
    savedToast = msg;
    setTimeout(() => {
      if (savedToast === msg) savedToast = "";
    }, ms);
  }

  function ensureFx(): OnboardFxConfig {
    if (!config.value.general.onboardFx) {
      config.value.general.onboardFx = { ...DEFAULT_ONBOARD_FX };
    }
    return config.value.general.onboardFx;
  }

  const fx = $derived(config.value.general.onboardFx ?? DEFAULT_ONBOARD_FX);
  const isDocked = $derived(fx.editorDocked ?? true);

  function snapshotFxValues(src: OnboardFxConfig): UserFxPreset["values"] {
    const copy = { ...src } as Record<string, unknown>;
    delete copy.enabled;
    delete copy.onlyOnTrack;
    delete copy.recordingCapture;
    delete copy.outsideGame;
    delete copy.preset;
    delete copy.toggleKey;
    delete copy.userPresets;
    delete copy.editorDocked;
    delete copy.autoConditionEnabled;
    delete copy.dayPreset;
    delete copy.nightPreset;
    delete copy.rainPreset;
    delete copy.discordWebhookUrl;
    return copy as UserFxPreset["values"];
  }

  function pushUndoSnapshot(force = false) {
    const now = Date.now();
    if (!force && now - lastPushAt < 450) return;
    lastPushAt = now;
    const snap = snapshotFxValues(ensureFx());
    undoStack = [...undoStack.slice(-29), snap];
    redoStack = [];
  }

  function undo() {
    if (undoStack.length === 0) return;
    const cur = snapshotFxValues(ensureFx());
    const prev = undoStack[undoStack.length - 1];
    undoStack = undoStack.slice(0, -1);
    redoStack = [...redoStack.slice(-29), cur];
    const target = ensureFx();
    applyFxLook(target, prev);
    target.preset = "custom";
    saveConfig();
    toast("↶ Deshecho");
  }

  function redo() {
    if (redoStack.length === 0) return;
    const cur = snapshotFxValues(ensureFx());
    const next = redoStack[redoStack.length - 1];
    redoStack = redoStack.slice(0, -1);
    undoStack = [...undoStack.slice(-29), cur];
    const target = ensureFx();
    applyFxLook(target, next);
    target.preset = "custom";
    saveConfig();
    toast("↷ Rehecho");
  }

  function handleSlot(slot: "A" | "B", overwrite = false) {
    const target = ensureFx();
    const stored = slot === "A" ? slotA : slotB;
    if (!stored || overwrite) {
      const snap = snapshotFxValues(target);
      if (slot === "A") slotA = snap;
      else slotB = snap;
      activeSlot = slot;
      toast(`Guardado en ranura ${slot}`);
      return;
    }
    pushUndoSnapshot(true);
    applyFxLook(target, stored);
    target.preset = "custom";
    target.enabled = true;
    activeSlot = slot;
    saveConfig();
    toast(`Cargada ranura ${slot}`);
  }

  function startHoldOriginal() {
    if (holdingOriginal) return;
    const target = ensureFx();
    enabledBeforeHold = Boolean(target.enabled);
    holdingOriginal = true;
    if (enabledBeforeHold) {
      target.enabled = false;
      saveConfig();
    }
  }

  function endHoldOriginal() {
    if (!holdingOriginal) return;
    holdingOriginal = false;
    if (enabledBeforeHold) {
      ensureFx().enabled = true;
      saveConfig();
    }
  }

  async function refreshCubeLuts() {
    if (!isNativeTauri()) return;
    try {
      cubeLuts = await invoke<{ name: string; path: string }[]>("list_fx_cube_luts");
    } catch {}
  }

  async function selectCubeLut(entry: { name: string; path: string }) {
    if (!isNativeTauri()) return;
    try {
      pushUndoSnapshot(true);
      await invoke("load_fx_cube_lut_file", { path: entry.path });
      const target = ensureFx();
      target.lutPreset = 6;
      target.customLutPath = entry.path;
      if ((target.lutStrength ?? 0) < 0.05) target.lutStrength = 0.85;
      target.preset = "custom";
      saveConfig();
      toast(`✓ ${entry.name.replace(/\.cube$/i, "")}`);
    } catch {}
  }

  function saveUserPreset() {
    const name = newPresetName.trim();
    if (!name) return;
    const target = ensureFx();
    const list = [...(target.userPresets ?? [])];
    const idx = list.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
    const values = snapshotFxValues(target);
    if (idx >= 0) list[idx] = { ...list[idx], name, values };
    else list.push({ id: `up_${Date.now()}`, name, values });
    target.userPresets = list;
    newPresetName = "";
    saveConfig();
    toast(`✓ "${name}"`);
  }

  function applyUserPreset(preset: UserFxPreset) {
    pushUndoSnapshot(true);
    const target = ensureFx();
    applyFxLook(target, preset.values);
    target.preset = "custom";
    target.enabled = true;
    saveConfig();
    if (target.lutPreset === 6 && target.customLutPath && isNativeTauri()) {
      void invoke("load_fx_cube_lut_file", { path: target.customLutPath }).catch(() => {});
    }
    toast(`⭐ ${preset.name}`);
  }

  function commitRenamePreset(id: string) {
    const trimmed = renamingText.trim();
    if (trimmed) {
      const target = ensureFx();
      target.userPresets = (target.userPresets ?? []).map((p) => (p.id === id ? { ...p, name: trimmed } : p));
      saveConfig();
    }
    renamingPresetId = null;
    renamingText = "";
  }

  function deleteUserPreset(id: string) {
    const target = ensureFx();
    target.userPresets = (target.userPresets ?? []).filter((p) => p.id !== id);
    saveConfig();
  }

  function buildSharePayload(): { name: string; json: string } {
    const target = ensureFx();
    const presetName =
      target.preset && target.preset !== "custom" && target.preset in ONBOARD_FX_PRESETS
        ? ONBOARD_FX_PRESETS[target.preset as Exclude<OnboardFxPresetId, "custom">].name
        : newPresetName.trim() || "MDT-FX Personalizado";
    const values = snapshotFxValues(target);
    // Keep only non-default values so the shared JSON stays compact and readable
    const cleanMap = CLEAN_FX_SLIDERS as unknown as Record<string, unknown>;
    const compact: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) {
      if (v !== cleanMap[k] && v !== undefined && v !== null && v !== "") {
        compact[k] = typeof v === "number" ? Math.round(v * 1000) / 1000 : v;
      }
    }
    return {
      name: presetName,
      json: JSON.stringify({ mdtFxPreset: 1, name: presetName, values: compact }),
    };
  }

  async function copyPresetToClipboard() {
    try {
      const { json } = buildSharePayload();
      await navigator.clipboard.writeText(json);
      toast("📋 Preset copiado");
    } catch {
      toast("⚠️ No se pudo copiar");
    }
  }

  async function pastePresetFromClipboard() {
    try {
      const raw = (await navigator.clipboard.readText()).trim();
      const match = raw.match(/\{[\s\S]*"values"[\s\S]*\}/);
      if (!match) {
        toast("⚠️ Portapapeles sin preset FX");
        return;
      }
      const parsed = JSON.parse(match[0]);
      if (!parsed?.values || typeof parsed.values !== "object") {
        toast("⚠️ Formato de preset inválido");
        return;
      }
      pushUndoSnapshot(true);
      const target = ensureFx();
      applyFxLook(target, parsed.values);
      target.preset = "custom";
      target.enabled = true;
      saveConfig();
      toast(`📥 Importado: ${parsed.name || "Preset FX"}`);
    } catch {
      toast("⚠️ Error leyendo portapapeles");
    }
  }

  async function sharePresetToDiscord() {
    if (!isNativeTauri() || sendingDiscord) return;
    sendingDiscord = true;
    try {
      const { name, json } = buildSharePayload();
      const driver = config.value.spotter?.driverName?.trim() || config.value.broadcast?.driverName?.trim() || "Piloto MDT";
      const content = `🎛️ **Preset MDT-FX compartido por ${driver}**: \`${name}\`\nCopia el bloque de abajo y pulsa **📥 Pegar** en el Editor FX de MDT-HUD:\n\`\`\`json\n${json}\n\`\`\``;
      await invoke("send_discord_webhook", {
        customWebhook: fx.discordWebhookUrl?.trim() || null,
        username: "MDT-FX Presets",
        content,
        imagePngBase64: null,
        filename: null,
        channel: "fx",
      });
      toast("💬 Enviado a Discord FX", 2400);
    } catch (e) {
      const msg = String(e);
      if (/webhook/i.test(msg)) showDiscordWebhook = true;
      toast(`⚠️ ${msg.slice(0, 42)}`, 3200);
    } finally {
      sendingDiscord = false;
    }
  }

  onMount(() => {
    void refreshCubeLuts();
  });

  // Draggable floating panel position (used when user switches to Floating mode)
  let posX = $state(28);
  let posY = $state(64);
  let drag: { px: number; py: number; ox: number; oy: number } | null = null;

  function onHeaderDown(e: PointerEvent) {
    if (isDocked || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, input, select")) return;
    drag = { px: e.clientX, py: e.clientY, ox: posX, oy: posY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onHeaderMove(e: PointerEvent) {
    if (!drag) return;
    posX = Math.max(8, Math.min(window.innerWidth - 360, drag.ox + (e.clientX - drag.px)));
    posY = Math.max(8, Math.min(window.innerHeight - 120, drag.oy + (e.clientY - drag.py)));
  }
  function onHeaderUp() {
    drag = null;
  }

  function setField<K extends keyof OnboardFxConfig>(key: K, val: OnboardFxConfig[K], recordUndo = true) {
    const target = ensureFx();
    const metaKeys = new Set([
      "enabled",
      "onlyOnTrack",
      "recordingCapture",
      "outsideGame",
      "preset",
      "toggleKey",
      "editorDocked",
      "autoConditionEnabled",
      "dayPreset",
      "nightPreset",
      "rainPreset",
      "discordWebhookUrl",
    ]);
    if (recordUndo && !metaKeys.has(String(key))) {
      pushUndoSnapshot(false);
    }
    target[key] = val;
    if (!metaKeys.has(String(key))) {
      target.preset = "custom";
    }
    saveConfig();
  }

  function resetSingleField(key: keyof OnboardFxConfig, label: string) {
    const neutral = (CLEAN_FX_SLIDERS as unknown as Record<string, unknown>)[String(key)];
    if (neutral === undefined) return;
    pushUndoSnapshot(true);
    setField(key, neutral as OnboardFxConfig[typeof key], false);
    toast(`↺ ${label}`);
  }

  function applyPreset(id: Exclude<OnboardFxPresetId, "custom">) {
    pushUndoSnapshot(true);
    const target = ensureFx();
    applyFxLook(target, ONBOARD_FX_PRESETS[id].values);
    target.preset = id;
    target.enabled = true;
    saveConfig();
  }

  function saveNow() {
    saveConfig();
    toast("✓ Guardado");
  }

  function closeEditor() {
    endHoldOriginal();
    if (isNativeTauri()) {
      void invoke("set_fx_editor_mode", { enabled: false }).catch(() => {});
    }
    onClose();
  }

  function onWindowKeyDown(e: KeyboardEvent) {
    const tag = (e.target as HTMLElement | null)?.tagName;
    const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    if (e.key === "Escape") {
      if (search) {
        search = "";
        e.preventDefault();
      } else {
        closeEditor();
      }
      return;
    }
    if (typing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redo();
    } else if (e.code === "Space" && !e.repeat) {
      e.preventDefault();
      startHoldOriginal();
    }
  }

  function onWindowKeyUp(e: KeyboardEvent) {
    if (e.code === "Space") endHoldOriginal();
  }

  const shortcutLabel = $derived(config.value.general.shortcuts?.fxEditor || "Ctrl+Shift+F4");

  const LUT_OPTIONS = [
    { value: 0, label: "Ninguno" },
    { value: 7, label: "📹 IMSA Onboard Real" },
    { value: 1, label: "WEC Le Mans Film" },
    { value: 2, label: "F1 T-Cam Broadcast" },
    { value: 3, label: "Kodak 2383 Cinema" },
    { value: 4, label: "GoPro Action" },
    { value: 5, label: "Noche HDR" },
    { value: 6, label: "Personalizado (.cube)" },
  ];

  const COLOR_SPACE_OPTIONS = [
    { value: 0, label: "sRGB (Nativo)" },
    { value: 1, label: "Rec.709 (Broadcast 2.4)" },
    { value: 2, label: "Rec.709 HLG (HDR)" },
    { value: 3, label: "DCI-P3 (Cine)" },
    { value: 4, label: "BT.2020 (UHD)" },
    { value: 5, label: "ACEScg (AP1)" },
  ];

  const ALL_SLIDERS: SliderDef[] = [
    // Color
    { key: "exposure", tab: "color", label: "Exposición (EV)", min: -1, max: 1, step: 0.02, fmt: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}` },
    { key: "contrast", tab: "color", label: "Contraste", min: 0.7, max: 1.5, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: "saturation", tab: "color", label: "Saturación", min: 0.5, max: 1.6, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: "vibrance", tab: "color", label: "Vibrance", min: -0.5, max: 1, step: 0.02, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: "warmth", tab: "color", label: "Temperatura", min: -30, max: 30, step: 1, fmt: (v) => `${v > 0 ? "+" : ""}${v}` },
    { key: "tint", tab: "color", label: "Tinte (Verde/Magenta)", min: -30, max: 30, step: 1, fmt: (v) => `${v > 0 ? "+" : ""}${v}` },
    { key: "lift", tab: "color", label: "Lift (Sombras)", min: -0.2, max: 0.2, step: 0.005, fmt: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(3)}` },
    { key: "gamma", tab: "color", label: "Gamma (Medios)", min: 0.75, max: 1.35, step: 0.01, fmt: (v) => v.toFixed(2) },
    { key: "gain", tab: "color", label: "Gain (Altas Luces)", min: 0.75, max: 1.35, step: 0.01, fmt: (v) => v.toFixed(2) },
    { key: "acesTonemap", tab: "color", label: "ACES Filmic", min: 0, max: 1, step: 0.01 },
    { key: "agxTonemap", tab: "color", label: "AgX Filmic", min: 0, max: 1, step: 0.01 },
    { key: "highlightRolloff", tab: "color", label: "Highlight Roll-Off", min: 0, max: 1, step: 0.01 },
    // Next-Gen
    { key: "lumenGi", tab: "nextgen", label: "🌟 Lumen GI · Irradiancia Multi-Escala", min: 0, max: 1, step: 0.01 },
    { key: "lumenSkyBounce", tab: "nextgen", label: "🌤️ Lumen GI · Rebote de Cielo Vivo", min: 0, max: 1, step: 0.01 },
    { key: "broadcastSensor", tab: "nextgen", label: "📹 Sensor CMOS Broadcast (4:2:2 + Mate)", min: 0, max: 1, step: 0.01 },
    { key: "dirtyLens", tab: "nextgen", label: "🧽 Parabrisas Reactivo a la Luz", min: 0, max: 1, step: 0.01 },
    { key: "starburst", tab: "nextgen", label: "✨ Destellos Faros 6 Puntas (Starburst)", min: 0, max: 1, step: 0.01 },
    { key: "wetReflections", tab: "nextgen", label: "🌧️ Reflejos Asfalto Mojado (Lluvia LMU)", min: 0, max: 1, step: 0.01 },
    { key: "deband", tab: "nextgen", label: "🌈 Debanding 10-Bit (Cielo / Noche)", min: 0, max: 1, step: 0.01 },
    { key: "surfaceBlur", tab: "nextgen", label: "🫧 Surface Blur Bilateral (Suaviza ruido 3D)", min: 0, max: 1, step: 0.01 },
    { key: "dpxFilm", tab: "nextgen", label: "🎞️ Película DPX / Tinte Broadcast", min: 0, max: 1, step: 0.01 },
    { key: "vhsRf", tab: "nextgen", label: "📺 Señal Analógica RF / VHS (90s / 2000s)", min: 0, max: 1, step: 0.01 },
    { key: "fxaaAntialias", tab: "nextgen", label: "🛡️ FXAA 3.11 (Bordes finos sin ghosting)", min: 0, max: 1, step: 0.01 },
    { key: "taaAntialias", tab: "nextgen", label: "6. TAA Inteligente (Quita Shimmering)", min: 0, max: 1, step: 0.01 },
    { key: "pyramidalBloom", tab: "nextgen", label: "1. Bloom Piramidal UE5 (Dual-Kawase)", min: 0, max: 1, step: 0.01 },
    { key: "grassRealism", tab: "nextgen", label: "2A. Realismo HSL · Hierba y Árboles", min: 0, max: 1, step: 0.01 },
    { key: "skyRealism", tab: "nextgen", label: "2B. Realismo HSL · Azul del Cielo", min: 0, max: 1, step: 0.01 },
    { key: "sunGodRays", tab: "nextgen", label: "4. Rayos Volumétricos de Sol", min: 0, max: 1, step: 0.01 },
    { key: "film35mm", tab: "nextgen", label: "7. Película Fotoquímica 35mm", min: 0, max: 1, step: 0.01 },
    { key: "heatHaze", tab: "nextgen", label: "8. Heat Haze (Asfalto Caliente)", min: 0, max: 1, step: 0.01 },
    { key: "longExposure", tab: "nextgen", label: "📸 RealLongExposure / Obturador", min: 0, max: 1, step: 0.01 },
    { key: "temporalMotionBlur", tab: "nextgen", label: "10. Motion Blur Temporal", min: 0, max: 1, step: 0.01 },
    { key: "cinematicDof", tab: "nextgen", label: "🎥 Replay DoF (Bokeh Cinemático)", min: 0, max: 1, step: 0.01 },
    { key: "dofFocus", tab: "nextgen", label: "🎯 Enfoque DoF (Horizonte ↔ Volante)", min: 0.15, max: 0.85, step: 0.01 },
    // Optics
    { key: "casSharpen", tab: "optics", label: "Nitidez AMD CAS", min: 0, max: 1, step: 0.01 },
    { key: "clarity", tab: "optics", label: "Clarity (Micro-contraste)", min: 0, max: 1, step: 0.01 },
    { key: "dehaze", tab: "optics", label: "Dehaze (Quitar neblina)", min: 0, max: 1, step: 0.01 },
    { key: "proMist", tab: "optics", label: "Black Pro-Mist 1/4", min: 0, max: 1, step: 0.01 },
    { key: "bloom", tab: "optics", label: "Bloom Óptico", min: 0, max: 1, step: 0.01 },
    { key: "halation", tab: "optics", label: "Halación Fílmica", min: 0, max: 1, step: 0.01 },
    { key: "lensDistortion", tab: "optics", label: "Lente Gran Angular", min: 0, max: 1, step: 0.01 },
    { key: "chromaticAberration", tab: "optics", label: "Aberración Cromática", min: 0, max: 1, step: 0.01 },
    { key: "vignette", tab: "optics", label: "Viñeta Óptica", min: 0, max: 1, step: 0.01 },
    { key: "filmGrain", tab: "optics", label: "Grano CMOS", min: 0, max: 0.5, step: 0.01 },
    { key: "cameraShakeIntensity", tab: "optics", label: "Intensidad Vibración Pianos", min: 0.1, max: 2.5, step: 0.05 },
    { key: "rpmVibrationIntensity", tab: "optics", label: "Intensidad Vibración RPM", min: 0.1, max: 2.5, step: 0.05 },
    { key: "autoExposureSpeed", tab: "optics", label: "Velocidad Iris Auto-Exposure", min: 0.05, max: 1.0, step: 0.05 },
  ];

  const searchQuery = $derived(
    search
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, ""),
  );

  const visibleSliders = $derived.by(() => {
    if (searchQuery) {
      return ALL_SLIDERS.filter((s) => {
        const hay = `${s.label} ${String(s.key)}`
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "");
        return hay.includes(searchQuery);
      });
    }
    return ALL_SLIDERS.filter((s) => s.tab === tab);
  });

  const allPresetOptions = $derived([
    { value: "", label: "— Sin cambio —" },
    ...Object.entries(ONBOARD_FX_PRESETS).map(([id, p]) => ({ value: id, label: p.name })),
    ...(fx.userPresets ?? []).map((u) => ({ value: `user:${u.id}`, label: `⭐ ${u.name}` })),
  ]);
</script>

<svelte:window onkeydown={onWindowKeyDown} onkeyup={onWindowKeyUp} />

<!-- NVIDIA-style left docked panel (default) OR draggable floating panel -->
<div
  class={[
    "pointer-events-auto fixed z-[90] flex flex-col overflow-hidden text-white backdrop-blur-xl select-none",
    isDocked
      ? "inset-y-0 left-0 h-screen w-[min(416px,92vw)] border-r border-white/15 bg-[#070b14]/90 shadow-[14px_0_48px_rgba(0,0,0,0.65)]"
      : "w-[396px] max-w-[92vw] max-h-[86vh] rounded-2xl border border-white/15 bg-[#070b14]/90 shadow-[0_24px_64px_rgba(0,0,0,0.75)]",
  ]}
  style:left={isDocked ? undefined : `${posX}px`}
  style:top={isDocked ? undefined : `${posY}px`}
>
  <!-- Header -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class={[
      "flex items-center justify-between gap-2 border-b border-white/10 bg-white/[0.04] px-3.5 py-2.5",
      !isDocked && "cursor-grab active:cursor-grabbing",
    ]}
    onpointerdown={onHeaderDown}
    onpointermove={onHeaderMove}
    onpointerup={onHeaderUp}
  >
    <div class="flex min-w-0 items-center gap-2">
      <span class={["h-2 w-2 shrink-0 rounded-full", fx.enabled ? "bg-emerald-400 shadow-[0_0_8px_#34d399]" : "bg-white/30"]}></span>
      <div class="min-w-0">
        <div class="truncate text-xs font-extrabold tracking-wide text-white">🎛️ MDT-FX Editor en Vivo</div>
        <div class="text-[10px] font-mono text-white/55">
          {isDocked ? "Panel lateral" : "Arrastra"} · {shortcutLabel} · doble clic resetea
        </div>
      </div>
    </div>
    <div class="flex items-center gap-1">
      <button
        type="button"
        class="rounded-lg border border-white/15 bg-white/5 px-1.5 py-1 text-[10px] font-bold text-white/80 hover:bg-white/15 cursor-pointer"
        onclick={() => setField("editorDocked", !isDocked, false)}
        title={isDocked ? "Cambiar a ventana flotante" : "Acoplar al lateral izquierdo (estilo NVIDIA)"}
      >
        {isDocked ? "❐" : "◧"}
      </button>
      <button
        type="button"
        class={[
          "rounded-lg px-2 py-1 text-[10px] font-bold transition-colors cursor-pointer",
          fx.performanceMode ? "bg-amber-500/25 text-amber-300 border border-amber-400/45" : "bg-white/5 text-white/65 border border-white/10",
        ]}
        onclick={() => setField("performanceMode", !fx.performanceMode)}
        title="Modo Rendimiento: 1 sola pasada GPU (<0.25 ms)"
      >
        ⚡
      </button>
      <button
        type="button"
        class={[
          "rounded-lg px-2 py-1 text-[11px] font-bold transition-colors cursor-pointer",
          fx.enabled ? "bg-emerald-500/25 text-emerald-300 border border-emerald-400/40" : "bg-white/10 text-white/70 border border-white/15",
        ]}
        onclick={() => setField("enabled", !fx.enabled)}
      >
        {fx.enabled ? "ON" : "OFF"}
      </button>
      <button
        type="button"
        class="rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-xs font-bold text-white/80 hover:bg-red-500/30 hover:text-white cursor-pointer"
        onclick={closeEditor}
        title="Cerrar editor FX"
      >
        ✕
      </button>
    </div>
  </div>

  <!-- Pro Toolbar: Hold Original | A/B Comparator | Undo/Redo -->
  <div class="flex items-center justify-between gap-1.5 border-b border-white/10 bg-black/30 px-2.5 py-1.5 text-[10px]">
    <button
      type="button"
      class={[
        "rounded-md border px-2 py-1 font-bold transition-colors cursor-pointer",
        holdingOriginal
          ? "border-amber-400 bg-amber-500/30 text-amber-200"
          : "border-white/15 bg-white/5 text-white/80 hover:bg-white/15",
      ]}
      onpointerdown={startHoldOriginal}
      onpointerup={endHoldOriginal}
      onpointerleave={endHoldOriginal}
      onpointercancel={endHoldOriginal}
      title="Mantén pulsado (o Espacio) para ver el juego sin FX"
    >
      👁 {holdingOriginal ? "ORIGINAL" : "Original"}
    </button>

    <div class="flex items-center gap-1">
      <button
        type="button"
        class={[
          "rounded-md border px-2 py-1 font-extrabold cursor-pointer",
          activeSlot === "A"
            ? "border-sky-400 bg-sky-500/30 text-white"
            : slotA
              ? "border-sky-400/40 bg-sky-500/10 text-sky-200"
              : "border-white/15 bg-white/5 text-white/55 hover:text-white",
        ]}
        onclick={() => handleSlot("A")}
        oncontextmenu={(e) => {
          e.preventDefault();
          handleSlot("A", true);
        }}
        title={slotA ? "Clic: cargar A · Clic derecho: sobrescribir A" : "Guardar ajuste actual en ranura A"}
      >
        A{slotA ? "●" : ""}
      </button>
      <button
        type="button"
        class={[
          "rounded-md border px-2 py-1 font-extrabold cursor-pointer",
          activeSlot === "B"
            ? "border-sky-400 bg-sky-500/30 text-white"
            : slotB
              ? "border-sky-400/40 bg-sky-500/10 text-sky-200"
              : "border-white/15 bg-white/5 text-white/55 hover:text-white",
        ]}
        onclick={() => handleSlot("B")}
        oncontextmenu={(e) => {
          e.preventDefault();
          handleSlot("B", true);
        }}
        title={slotB ? "Clic: cargar B · Clic derecho: sobrescribir B" : "Guardar ajuste actual en ranura B"}
      >
        B{slotB ? "●" : ""}
      </button>
      {#if activeSlot}
        <button
          type="button"
          class="rounded-md border border-white/15 bg-white/5 px-1.5 py-1 font-bold text-white/70 hover:text-white cursor-pointer"
          onclick={() => handleSlot(activeSlot!, true)}
          title="Actualizar ranura {activeSlot} con los valores actuales"
        >
          ↻
        </button>
      {/if}
    </div>

    <div class="flex items-center gap-1">
      <button
        type="button"
        class="rounded-md border border-white/15 bg-white/5 px-2 py-1 font-bold text-white/80 hover:bg-white/15 disabled:opacity-35 cursor-pointer"
        disabled={undoStack.length === 0}
        onclick={undo}
        title="Deshacer (Ctrl+Z)"
      >
        ↶
      </button>
      <button
        type="button"
        class="rounded-md border border-white/15 bg-white/5 px-2 py-1 font-bold text-white/80 hover:bg-white/15 disabled:opacity-35 cursor-pointer"
        disabled={redoStack.length === 0}
        onclick={redo}
        title="Rehacer (Ctrl+Y)"
      >
        ↷
      </button>
    </div>
  </div>

  <!-- Quick Parameter Search -->
  <div class="flex items-center gap-1.5 border-b border-white/10 bg-black/20 px-2.5 py-1.5">
    <span class="text-xs text-white/45">🔍</span>
    <input
      type="text"
      class="min-w-0 flex-1 bg-transparent text-[11px] text-white placeholder:text-white/40 focus:outline-none"
      placeholder="Buscar parámetro: bloom, nitidez, contraste, viñeta..."
      bind:value={search}
    />
    {#if search}
      <button type="button" class="text-[10px] text-white/55 hover:text-white cursor-pointer" onclick={() => (search = "")}>✕</button>
    {/if}
  </div>

  <!-- Compact Tabs (hidden while searching across all tabs) -->
  {#if !searchQuery}
    <div class="flex items-center gap-1 border-b border-white/10 bg-black/25 px-2.5 py-1.5">
      {#each [
        { id: "quick", label: "⚡ Rápido" },
        { id: "color", label: "🎨 Color" },
        { id: "nextgen", label: "🚀 Next-Gen" },
        { id: "optics", label: "📷 Óptica" },
      ] as t (t.id)}
        <button
          type="button"
          class={[
            "flex-1 rounded-lg px-1.5 py-1 text-[11px] font-bold transition-colors cursor-pointer",
            tab === t.id ? "bg-[#2287ec] text-white shadow-[0_0_12px_rgba(34,135,236,0.45)]" : "text-white/65 hover:bg-white/10 hover:text-white",
          ]}
          onclick={() => (tab = t.id as FxTab)}
        >
          {t.label}
        </button>
      {/each}
    </div>
  {/if}

  <!-- Scrollable Controls -->
  <div class="flex flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-3 text-xs">
    {#if searchQuery}
      {#if visibleSliders.length === 0}
        <div class="py-6 text-center text-white/50">Sin parámetros para "{search}"</div>
      {:else}
        {#each visibleSliders as s (s.key)}
          {@const val = Number(fx[s.key] ?? 0)}
          <div class="flex flex-col gap-0.5">
            <div class="flex justify-between text-[11px]">
              <button
                type="button"
                class="text-left text-white/85 hover:text-sky-300 cursor-pointer"
                ondblclick={() => resetSingleField(s.key, s.label)}
                title="Doble clic para restablecer"
              >
                {s.label}
              </button>
              <span class="font-mono font-bold text-sky-400">{s.fmt ? s.fmt(val) : `${Math.round(val * 100)}%`}</span>
            </div>
            <input
              type="range"
              min={s.min}
              max={s.max}
              step={s.step}
              value={val}
              ondblclick={() => resetSingleField(s.key, s.label)}
              oninput={(e) => setField(s.key as any, parseFloat(e.currentTarget.value))}
            />
          </div>
        {/each}
      {/if}
    {:else if tab === "quick"}
      <!-- Split-Screen Antes / Después -->
      <div class="flex flex-col gap-1 rounded-xl border border-white/10 bg-white/[0.04] p-2.5">
        <div class="flex items-center justify-between">
          <span class="font-bold text-white">🌓 Antes / Después (Split)</span>
          <span class="font-mono font-bold text-sky-400">
            {(fx.splitScreen ?? 0) > 0.01 ? `${Math.round((fx.splitScreen ?? 0) * 100)}%` : "OFF"}
          </span>
        </div>
        <input
          type="range"
          min="0"
          max="0.95"
          step="0.01"
          value={fx.splitScreen ?? 0}
          ondblclick={() => setField("splitScreen", 0)}
          oninput={(e) => setField("splitScreen", parseFloat(e.currentTarget.value))}
        />
      </div>

      <!-- 1-Click Presets -->
      <div class="flex flex-col gap-1.5">
        <span class="text-[10px] font-bold uppercase tracking-wider text-white/55">Presets 1 Clic</span>
        <div class="grid grid-cols-2 gap-1.5">
          {#each Object.entries(ONBOARD_FX_PRESETS) as [id, p] (id)}
            <button
              type="button"
              class={[
                "truncate rounded-lg border px-2 py-1.5 text-left text-[11px] font-bold transition-colors cursor-pointer",
                fx.preset === id ? "border-sky-400 bg-sky-500/25 text-white" : "border-white/10 bg-white/[0.04] text-white/80 hover:border-white/25",
              ]}
              onclick={() => applyPreset(id as Exclude<OnboardFxPresetId, "custom">)}
            >
              {p.name}
            </button>
          {/each}
        </div>
      </div>

      <!-- Auto-Preset Día / Noche / Lluvia -->
      <div class="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
        <label class="flex items-center justify-between cursor-pointer">
          <span class="text-[10px] font-bold uppercase tracking-wider text-amber-300">🌤️ Auto Día / Noche / Lluvia</span>
          <input
            type="checkbox"
            checked={Boolean(fx.autoConditionEnabled)}
            onchange={(e) => setField("autoConditionEnabled", e.currentTarget.checked, false)}
          />
        </label>
        {#if fx.autoConditionEnabled}
          <div class="flex flex-col gap-1.5 text-[11px]">
            <div class="flex items-center justify-between gap-2">
              <span class="text-white/75">☀️ Día</span>
              <select
                class="w-48 rounded-lg border border-white/15 bg-[#0c1220] px-2 py-1 text-[11px] font-semibold text-white"
                value={fx.dayPreset ?? ""}
                onchange={(e) => setField("dayPreset", e.currentTarget.value, false)}
              >
                {#each allPresetOptions as o (o.value)}
                  <option value={o.value}>{o.label}</option>
                {/each}
              </select>
            </div>
            <div class="flex items-center justify-between gap-2">
              <span class="text-white/75">🌙 Noche</span>
              <select
                class="w-48 rounded-lg border border-white/15 bg-[#0c1220] px-2 py-1 text-[11px] font-semibold text-white"
                value={fx.nightPreset ?? ""}
                onchange={(e) => setField("nightPreset", e.currentTarget.value, false)}
              >
                {#each allPresetOptions as o (o.value)}
                  <option value={o.value}>{o.label}</option>
                {/each}
              </select>
            </div>
            <div class="flex items-center justify-between gap-2">
              <span class="text-white/75">🌧️ Lluvia</span>
              <select
                class="w-48 rounded-lg border border-white/15 bg-[#0c1220] px-2 py-1 text-[11px] font-semibold text-white"
                value={fx.rainPreset ?? ""}
                onchange={(e) => setField("rainPreset", e.currentTarget.value, false)}
              >
                {#each allPresetOptions as o (o.value)}
                  <option value={o.value}>{o.label}</option>
                {/each}
              </select>
            </div>
          </div>
        {/if}
      </div>

      <!-- Mis Presets Guardados + Compartir -->
      <div class="flex flex-col gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
        <div class="flex items-center justify-between">
          <span class="text-[10px] font-bold uppercase tracking-wider text-sky-300">⭐ Mis Presets & Compartir</span>
          <button
            type="button"
            class="text-[10px] font-bold text-white/60 hover:text-sky-300 cursor-pointer"
            onclick={() => (showDiscordWebhook = !showDiscordWebhook)}
            title="Configurar Webhook de Discord dedicado a presets FX"
          >
            ⚙ Webhook FX
          </button>
        </div>

        <div class="flex items-center gap-1.5">
          <input
            type="text"
            class="min-w-0 flex-1 rounded-lg border border-white/15 bg-[#0c1220] px-2 py-1 text-[11px] text-white placeholder:text-white/40"
            placeholder="Guardar como preset..."
            bind:value={newPresetName}
            onkeydown={(e) => {
              if (e.key === "Enter") saveUserPreset();
            }}
          />
          <button
            type="button"
            class="rounded-lg bg-[#2287ec] px-2.5 py-1 text-[11px] font-bold text-white hover:brightness-110 cursor-pointer disabled:opacity-40"
            disabled={!newPresetName.trim()}
            onclick={saveUserPreset}
          >
            💾
          </button>
        </div>

        <!-- Copy / Paste / Share to dedicated FX Discord webhook -->
        <div class="grid grid-cols-3 gap-1 pt-0.5">
          <button
            type="button"
            class="rounded-lg border border-white/15 bg-white/[0.05] px-2 py-1 text-[10px] font-bold text-white/85 hover:bg-white/15 cursor-pointer"
            onclick={copyPresetToClipboard}
          >
            📋 Copiar
          </button>
          <button
            type="button"
            class="rounded-lg border border-white/15 bg-white/[0.05] px-2 py-1 text-[10px] font-bold text-white/85 hover:bg-white/15 cursor-pointer"
            onclick={pastePresetFromClipboard}
          >
            📥 Pegar
          </button>
          <button
            type="button"
            class="rounded-lg border border-indigo-400/40 bg-indigo-500/20 px-2 py-1 text-[10px] font-bold text-indigo-200 hover:bg-indigo-500/35 disabled:opacity-45 cursor-pointer"
            disabled={sendingDiscord}
            onclick={sharePresetToDiscord}
            title="Enviar este preset al canal de Discord dedicado a FX"
          >
            {sendingDiscord ? "⏳..." : "💬 Discord"}
          </button>
        </div>

        {#if showDiscordWebhook}
          <div class="flex flex-col gap-1 rounded-lg border border-indigo-400/25 bg-indigo-950/30 p-2 text-[10px]">
            <span class="font-bold text-indigo-200">Webhook Discord solo para FX (distinto al de carreras)</span>
            <input
              type="text"
              class="rounded border border-white/15 bg-black/50 px-2 py-1 text-[10px] text-white placeholder:text-white/35"
              placeholder="https://discord.com/api/webhooks/..."
              value={fx.discordWebhookUrl ?? ""}
              onchange={(e) => setField("discordWebhookUrl", e.currentTarget.value.trim(), false)}
            />
          </div>
        {/if}

        {#if (fx.userPresets ?? []).length > 0}
          <div class="flex flex-wrap gap-1 pt-0.5">
            {#each fx.userPresets ?? [] as up (up.id)}
              <div class="flex items-center gap-0.5 rounded-lg border border-white/15 bg-white/[0.05] px-1.5 py-0.5">
                {#if renamingPresetId === up.id}
                  <input
                    type="text"
                    class="w-24 rounded bg-black/50 px-1 py-0.5 text-[10px] text-white"
                    bind:value={renamingText}
                    onkeydown={(e) => {
                      if (e.key === "Enter") commitRenamePreset(up.id);
                      if (e.key === "Escape") renamingPresetId = null;
                    }}
                  />
                  <button type="button" class="px-1 text-[10px] text-emerald-300 cursor-pointer" onclick={() => commitRenamePreset(up.id)}>✓</button>
                {:else}
                  <button
                    type="button"
                    class="pr-0.5 text-[11px] font-bold text-white/90 hover:text-sky-300 cursor-pointer"
                    onclick={() => applyUserPreset(up)}
                  >
                    ⭐ {up.name}
                  </button>
                  <button
                    type="button"
                    class="text-[10px] text-white/45 hover:text-white cursor-pointer"
                    title="Renombrar"
                    onclick={() => {
                      renamingPresetId = up.id;
                      renamingText = up.name;
                    }}
                  >
                    ✏️
                  </button>
                  <button
                    type="button"
                    class="text-[10px] text-white/45 hover:text-red-400 cursor-pointer"
                    title="Eliminar"
                    onclick={() => deleteUserPreset(up.id)}
                  >
                    🗑️
                  </button>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <!-- LUT 3D + Color Space -->
      <div class="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold text-white/85">LUT 3D</span>
          <select
            class="rounded-lg border border-white/15 bg-[#0c1220] px-2 py-1 text-[11px] font-semibold text-white"
            value={fx.lutPreset ?? 0}
            onchange={(e) => setField("lutPreset", parseInt(e.currentTarget.value, 10))}
          >
            {#each LUT_OPTIONS as o (o.value)}
              <option value={o.value}>{o.label}</option>
            {/each}
          </select>
        </div>
        <div class="flex flex-col gap-0.5">
          <div class="flex justify-between text-[11px]">
            <span class="text-white/75">Intensidad LUT</span>
            <span class="font-mono font-bold text-sky-400">{Math.round((fx.lutStrength ?? 0) * 100)}%</span>
          </div>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={fx.lutStrength ?? 0}
            ondblclick={() => resetSingleField("lutStrength", "Intensidad LUT")}
            oninput={(e) => setField("lutStrength", parseFloat(e.currentTarget.value))}
          />
        </div>

        {#if cubeLuts.length > 0}
          <div class="flex flex-col gap-1 border-t border-white/10 pt-1.5">
            <div class="flex items-center justify-between">
              <span class="text-[10px] font-bold uppercase tracking-wider text-white/55">🎞️ Galería .cube (1 Clic)</span>
              <button type="button" class="text-[10px] text-sky-300 hover:underline cursor-pointer" onclick={refreshCubeLuts}>🔄</button>
            </div>
            <div class="flex flex-wrap gap-1">
              {#each cubeLuts as entry (entry.path)}
                {@const active = fx.lutPreset === 6 && fx.customLutPath === entry.path}
                <button
                  type="button"
                  class={[
                    "rounded-md border px-2 py-0.5 text-[10px] font-semibold cursor-pointer",
                    active ? "border-sky-400 bg-sky-500/25 text-white" : "border-white/15 bg-white/[0.04] text-white/80 hover:border-sky-400/60",
                  ]}
                  onclick={() => selectCubeLut(entry)}
                >
                  {entry.name.replace(/\.cube$/i, "")}
                </button>
              {/each}
            </div>
          </div>
        {/if}

        <div class="mt-1 flex items-center justify-between gap-2 border-t border-white/10 pt-2">
          <span class="font-semibold text-white/85">Perfil Color</span>
          <select
            class="rounded-lg border border-white/15 bg-[#0c1220] px-2 py-1 text-[11px] font-semibold text-white"
            value={fx.colorSpace ?? 0}
            onchange={(e) => setField("colorSpace", parseInt(e.currentTarget.value, 10))}
          >
            {#each COLOR_SPACE_OPTIONS as o (o.value)}
              <option value={o.value}>{o.label}</option>
            {/each}
          </select>
        </div>
        <div class="flex items-center justify-between text-[11px]">
          <span class="text-white/75">Linear Color Space (EOTF/OETF)</span>
          <input
            type="checkbox"
            checked={Boolean(fx.linearColorSpace)}
            onchange={(e) => setField("linearColorSpace", e.currentTarget.checked)}
          />
        </div>
        <div class="flex items-center justify-between text-[11px]">
          <span class="text-white/75">Solo activo en pista</span>
          <input
            type="checkbox"
            checked={Boolean(fx.onlyOnTrack)}
            onchange={(e) => setField("onlyOnTrack", e.currentTarget.checked)}
          />
        </div>
      </div>

    {:else}
      {#each visibleSliders as s (s.key)}
        {@const val = Number(fx[s.key] ?? 0)}
        <div class="flex flex-col gap-0.5">
          <div class="flex justify-between text-[11px]">
            <button
              type="button"
              class="text-left text-white/85 hover:text-sky-300 cursor-pointer"
              ondblclick={() => resetSingleField(s.key, s.label)}
              title="Doble clic para restablecer"
            >
              {s.label}
            </button>
            <span class="font-mono font-bold text-sky-400">{s.fmt ? s.fmt(val) : `${Math.round(val * 100)}%`}</span>
          </div>
          <input
            type="range"
            min={s.min}
            max={s.max}
            step={s.step}
            value={val}
            ondblclick={() => resetSingleField(s.key, s.label)}
            oninput={(e) => setField(s.key as any, parseFloat(e.currentTarget.value))}
          />
        </div>
      {/each}

      {#if tab === "optics"}
        <div class="grid grid-cols-2 gap-1.5 pt-1 text-[11px]">
          <label class="flex items-center justify-between rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5">
            <span>Pianos</span>
            <input type="checkbox" checked={Boolean(fx.cameraShake)} onchange={(e) => setField("cameraShake", e.currentTarget.checked)} />
          </label>
          <label class="flex items-center justify-between rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5">
            <span>RPM</span>
            <input type="checkbox" checked={Boolean(fx.rpmVibration)} onchange={(e) => setField("rpmVibration", e.currentTarget.checked)} />
          </label>
          <label class="flex items-center justify-between rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5">
            <span>G-Shift</span>
            <input type="checkbox" checked={Boolean(fx.gforceShift)} onchange={(e) => setField("gforceShift", e.currentTarget.checked)} />
          </label>
          <label class="flex items-center justify-between rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5">
            <span>Auto-Exp</span>
            <input type="checkbox" checked={Boolean(fx.autoExposure)} onchange={(e) => setField("autoExposure", e.currentTarget.checked)} />
          </label>
        </div>
      {/if}
    {/if}
  </div>

  <!-- Footer -->
  <div class="flex items-center justify-between gap-2 border-t border-white/10 bg-black/35 px-3.5 py-2">
    <button
      type="button"
      class="truncate rounded-lg bg-[#2287ec] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#3a9bff] cursor-pointer"
      onclick={saveNow}
    >
      {savedToast || "💾 Guardar FX"}
    </button>
    <button
      type="button"
      class="shrink-0 rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-white/20 cursor-pointer"
      onclick={closeEditor}
    >
      Listo (Volver a LMU)
    </button>
  </div>
</div>
