<script lang="ts">
  // In-game quick settings menu (Ctrl+Shift+F3 by default): the most used settings, grouped by topic,
  // driven by keyboard, mouse or a gamepad like a game's pause menu. Every change is saved at once.
  import { invoke } from "@tauri-apps/api/core";
  import { onMount } from "svelte";
  import { api, isNativeTauri } from "../lib/api";
  import {
    applyCompleteOverlayTheme,
    CLEAN_FX_SLIDERS,
    config,
    DEFAULT_ANIMATIONS,
    DEFAULT_HAPTICS,
    DEFAULT_MY_CARD,
    DEFAULT_ONBOARD_FX,
    DEFAULT_SOUND_FX,
    HUD_THEMES,
    ONBOARD_FX_PRESETS,
    saveConfig,
    switchProfile,
    toggleBroadcastMode,
    TRACK_ENTRY_ANIMS,
    type HapticsConfig,
    type HudAnimationsConfig,
    type OnboardFxConfig,
    type OnboardFxPresetId,
    type PresetThemeId,
    type SoundFxConfig,
    type TrackEntryAnim,
  } from "../lib/config.svelte";
  import { pushHaptics } from "../lib/haptics";
  import Logo from "../lib/Logo.svelte";
  import { radio, RADIO_LEVELS, type RadioLevel } from "../lib/radioPolicy.svelte";

  let { panic, onPanic, onClose }: { panic: boolean; onPanic: (v: boolean) => void; onClose: () => void } = $props();

  type Opt = { value: string; label: string };
  type Base = { label: string; hint: string; visible?: () => boolean };
  type Item = Base &
    (
      | { kind: "toggle"; get: () => boolean; set: (v: boolean) => void }
      | { kind: "choice"; options: () => Opt[]; get: () => string; set: (v: string) => void }
      | { kind: "slider"; min: number; max: number; step: number; get: () => number; set: (v: number) => void; fmt?: (v: number) => string }
      | { kind: "action"; run: () => void; accent?: boolean }
    );
  type Category = { id: string; icon: string; title: string; subtitle: string; items: Item[] };

  const g = () => config.value.general;
  const pct = (v: number) => `${Math.round(v * 100)}%`;

  function sound(): SoundFxConfig {
    if (!g().soundFx) g().soundFx = { ...DEFAULT_SOUND_FX };
    return g().soundFx!;
  }
  function fx(): OnboardFxConfig {
    if (!g().onboardFx) g().onboardFx = { ...DEFAULT_ONBOARD_FX };
    return g().onboardFx!;
  }
  function haptics(): HapticsConfig {
    if (!g().haptics) g().haptics = { ...DEFAULT_HAPTICS, zones: [...DEFAULT_HAPTICS.zones] };
    return g().haptics!;
  }
  function anims(): HudAnimationsConfig {
    if (!g().animations) g().animations = { ...DEFAULT_ANIMATIONS };
    return g().animations!;
  }

  const soundToggle = (key: keyof SoundFxConfig, label: string, hint: string): Item => ({
    kind: "toggle",
    label,
    hint,
    visible: () => sound().enabled,
    get: () => Boolean(sound()[key]),
    set: (v) => {
      (sound() as unknown as Record<string, unknown>)[key] = v;
      saveConfig();
    },
  });

  const hapticSlider = (key: keyof Omit<HapticsConfig, "enabled" | "port" | "zones">, label: string, hint: string): Item => ({
    kind: "slider",
    label,
    hint,
    min: 0,
    max: 1,
    step: 0.05,
    fmt: pct,
    visible: () => haptics().enabled,
    get: () => haptics()[key],
    set: (v) => {
      haptics()[key] = v;
      saveConfig();
      pushHaptics();
    },
  });

  const spotterToggle = (key: "traffic" | "flags" | "strategy" | "carStatus", label: string, hint: string): Item => ({
    kind: "toggle",
    label,
    hint,
    visible: () => config.value.spotter.enabled,
    get: () => config.value.spotter[key],
    set: (v) => {
      config.value.spotter[key] = v;
      saveConfig();
    },
  });

  const CATEGORIES: Category[] = [
    {
      id: "hud",
      icon: "🏁",
      title: "HUD",
      subtitle: "Lo que ves en pantalla",
      items: [
        {
          kind: "choice",
          label: "Perfil",
          hint: "Cambia de golpe todo el diseño: widgets, tamaño y opacidad.",
          options: () => Object.entries(config.value.profiles).map(([id, p]) => ({ value: id, label: p.name })),
          get: () => config.value.activeProfile,
          set: (v) => switchProfile(v),
        },
        {
          kind: "choice",
          label: "Tema",
          hint: "Colores y estilo de todos los widgets.",
          options: () => [
            ...Object.entries(HUD_THEMES).map(([id, t]) => ({ value: id, label: t.label })),
            ...(g().theme === "custom" ? [{ value: "custom", label: "Personalizado" }] : []),
          ],
          get: () => g().theme,
          set: (v) => {
            if (v !== "custom") applyCompleteOverlayTheme(v as PresetThemeId);
          },
        },
        {
          kind: "slider",
          label: "Tamaño",
          hint: "Escala de todos los widgets a la vez.",
          min: 0.6,
          max: 1.6,
          step: 0.05,
          fmt: pct,
          get: () => g().scale,
          set: (v) => {
            g().scale = v;
            saveConfig();
          },
        },
        {
          kind: "slider",
          label: "Opacidad",
          hint: "Transparencia del HUD. Más baja deja ver mejor el juego.",
          min: 0.3,
          max: 1,
          step: 0.05,
          fmt: pct,
          get: () => g().opacity,
          set: (v) => {
            g().opacity = v;
            saveConfig();
          },
        },
        {
          kind: "toggle",
          label: "HUD limpio",
          hint: `Deja solo lo imprescindible (velocidad, radar, banderas, spotter). También con ${g().panicModeKey || "F10"}.`,
          get: () => panic,
          set: (v) => onPanic(v),
        },
        {
          kind: "toggle",
          label: "Atenuar de noche",
          hint: "Baja el brillo del HUD cuando es de noche en el juego para no deslumbrarte.",
          get: () => Boolean(g().autoNightDim),
          set: (v) => {
            g().autoNightDim = v;
            saveConfig();
          },
        },
        {
          kind: "slider",
          label: "Brillo de noche",
          hint: "Cuánto se ve el HUD de noche.",
          min: 0.35,
          max: 1,
          step: 0.05,
          fmt: pct,
          visible: () => Boolean(g().autoNightDim),
          get: () => g().nightOpacity ?? 0.68,
          set: (v) => {
            g().nightOpacity = v;
            saveConfig();
          },
        },
        {
          kind: "toggle",
          label: "Modo qualy automático",
          hint: "En clasificación oculta combustible, estrategia y clasificación para que solo veas la vuelta.",
          get: () => Boolean(g().autoQualyMode),
          set: (v) => {
            g().autoQualyMode = v;
            saveConfig();
          },
        },
        {
          kind: "toggle",
          label: "Luces en los bordes",
          hint: "Ilumina los bordes de la pantalla con banderas, coches al lado y cambio de marcha.",
          get: () => Boolean(g().ambientEdgeLighting),
          set: (v) => {
            g().ambientEdgeLighting = v;
            saveConfig();
          },
        },
        {
          kind: "toggle",
          label: "Solo en pista",
          hint: "Oculta el HUD en menús y en el garaje.",
          get: () => g().onlyOnTrack,
          set: (v) => {
            g().onlyOnTrack = v;
            saveConfig();
          },
        },
        {
          kind: "action",
          label: "✥ Mover widgets…",
          hint: "Cierra este menú y abre el modo edición para arrastrar y redimensionar los widgets.",
          accent: true,
          run: () => {
            close();
            api.setEditMode(true);
          },
        },
      ],
    },
    {
      id: "radio",
      icon: "📻",
      title: "Radio",
      subtitle: "Spotter e ingeniero",
      items: [
        {
          kind: "toggle",
          label: "Spotter",
          hint: "Voces de radio: coches al lado, banderas, estrategia…",
          get: () => config.value.spotter.enabled,
          set: (v) => {
            config.value.spotter.enabled = v;
            saveConfig();
          },
        },
        {
          kind: "choice",
          label: "Cuánto habla",
          hint: RADIO_LEVELS.map((l) => `${l.label}: ${l.hint.toLowerCase()}`).join(" · "),
          options: () => RADIO_LEVELS.map((l) => ({ value: l.id, label: l.label })),
          get: () => radio.level,
          set: (v) => radio.setLevel(v as RadioLevel),
        },
        {
          kind: "slider",
          label: "Volumen de voz",
          hint: "Volumen de las frases del spotter.",
          min: 0,
          max: 1,
          step: 0.05,
          fmt: pct,
          visible: () => config.value.spotter.enabled,
          get: () => config.value.spotter.volume,
          set: (v) => {
            config.value.spotter.volume = v;
            saveConfig();
          },
        },
        {
          kind: "slider",
          label: "Volumen de pitidos",
          hint: "Pitidos de coche al lado y avisos cortos.",
          min: 0,
          max: 1,
          step: 0.05,
          fmt: pct,
          visible: () => config.value.spotter.enabled,
          get: () => config.value.spotter.beepsVolume ?? config.value.spotter.volume,
          set: (v) => {
            config.value.spotter.beepsVolume = v;
            saveConfig();
          },
        },
        {
          kind: "toggle",
          label: "Efecto de radio",
          hint: "Suena como una radio de equipo real (filtro y chasquidos).",
          visible: () => config.value.spotter.enabled,
          get: () => config.value.spotter.radioEffect,
          set: (v) => {
            config.value.spotter.radioEffect = v;
            saveConfig();
          },
        },
        spotterToggle("traffic", "Coches al lado", "Avisa de coches a tu izquierda o derecha."),
        spotterToggle("flags", "Banderas", "Amarillas, azules, FCY y lluvia."),
        spotterToggle("strategy", "Estrategia y boxes", "Combustible, energía y cuándo parar."),
        spotterToggle("carStatus", "Estado del coche", "Gomas frías, frenos, motor y daños."),
        {
          kind: "toggle",
          label: "Ingeniero de carrera",
          hint: "Le puedes preguntar por radio: huecos, a qué posición sales si paras, ritmo de rivales…",
          visible: () => Boolean(config.value.aiEngineer),
          get: () => Boolean(config.value.aiEngineer?.enabled),
          set: (v) => {
            if (!config.value.aiEngineer) return;
            config.value.aiEngineer.enabled = v;
            saveConfig();
          },
        },
        {
          kind: "choice",
          label: "Cerebro del ingeniero",
          hint: "MDT IA entiende la pregunta aunque uses otras palabras. Frases programadas solo reconoce palabras exactas.",
          options: () => [
            { value: "mdt_ia", label: "MDT IA" },
            { value: "local_rules", label: "Frases programadas" },
            { value: "ollama", label: "Ollama" },
            { value: "lmstudio", label: "LM Studio" },
          ],
          visible: () => Boolean(config.value.aiEngineer?.enabled),
          get: () => config.value.aiEngineer?.brainMode ?? "local_rules",
          set: (v) => {
            if (!config.value.aiEngineer) return;
            config.value.aiEngineer.brainMode = v as "local_rules" | "mdt_ia" | "ollama" | "lmstudio";
            saveConfig();
          },
        },
        {
          kind: "slider",
          label: "Volumen del ingeniero",
          hint: "Volumen de la voz del ingeniero.",
          min: 0,
          max: 1,
          step: 0.05,
          fmt: pct,
          visible: () => Boolean(config.value.aiEngineer?.enabled),
          get: () => config.value.aiEngineer?.volume ?? 1,
          set: (v) => {
            if (!config.value.aiEngineer) return;
            config.value.aiEngineer.volume = v;
            saveConfig();
          },
        },
      ],
    },
    {
      id: "sound",
      icon: "🔊",
      title: "Sonidos",
      subtitle: "Pitidos del coche",
      items: [
        {
          kind: "toggle",
          label: "Sonidos del coche",
          hint: "Pitidos de cambio de marcha, semáforo de salida, limitador, banderas…",
          get: () => sound().enabled,
          set: (v) => {
            sound().enabled = v;
            saveConfig();
          },
        },
        {
          kind: "slider",
          label: "Volumen",
          hint: "Volumen de todos los pitidos del coche.",
          min: 0,
          max: 1,
          step: 0.05,
          fmt: pct,
          visible: () => sound().enabled,
          get: () => sound().volume,
          set: (v) => {
            sound().volume = v;
            saveConfig();
          },
        },
        soundToggle("startLightsBeep", "Semáforo de salida", "Pitido con cada luz roja y otro al apagarse (verde)."),
        soundToggle("shiftBeep", "Pitido de cambio", "Avisa del momento de subir marcha."),
        {
          kind: "slider",
          label: "Punto de cambio",
          hint: "A qué porcentaje de las revoluciones máximas suena el pitido.",
          min: 0.92,
          max: 0.98,
          step: 0.01,
          fmt: pct,
          visible: () => sound().enabled && sound().shiftBeep,
          get: () => sound().shiftRpmPct / 100,
          set: (v) => {
            sound().shiftRpmPct = Math.round(v * 100);
            saveConfig();
          },
        },
        soundToggle("pitLimiterPulse", "Limitador de boxes", "Pulso mientras llevas el limitador puesto."),
        soundToggle("flagsAlert", "Banderas", "Aviso sonoro de bandera amarilla o azul."),
        soundToggle("sectorChime", "Sectores", "Campanilla al mejorar un sector."),
        soundToggle("absTcPulse", "ABS y TC", "Pulso cuando actúan el ABS o el control de tracción."),
        soundToggle("lapInvalidBuzz", "Vuelta invalidada", "Zumbido cuando pierdes la vuelta por límites de pista."),
      ],
    },
    {
      id: "haptics",
      icon: "📳",
      title: "Vibración",
      subtitle: "Asiento HF8",
      items: [
        {
          kind: "toggle",
          label: "Vibración",
          hint: "Motores del asiento por USB. El puerto se elige en Ajustes › Dispositivos.",
          get: () => haptics().enabled,
          set: (v) => {
            haptics().enabled = v;
            saveConfig();
            pushHaptics();
          },
        },
        hapticSlider("master", "Intensidad general", "Fuerza de todos los efectos a la vez."),
        hapticSlider("engine", "Motor", "Vibración del motor según las revoluciones."),
        hapticSlider("kerbs", "Pianos", "Golpes al pisar los pianos, en el lado que toca."),
        hapticSlider("road", "Baches", "Irregularidades del asfalto y la suspensión."),
        hapticSlider("abs", "ABS", "Vibración cuando actúa el ABS."),
        hapticSlider("tc", "Control de tracción", "Vibración cuando corta el TC."),
        hapticSlider("slip", "Patinar ruedas", "Ruedas traseras patinando al acelerar."),
        hapticSlider("slide", "Deslizar", "El coche se va de lado."),
        hapticSlider("impact", "Golpes", "Choques y contactos."),
        hapticSlider("spotter", "Coche al lado", "Un toque en el lado donde tienes un coche."),
      ],
    },
    {
      id: "fx",
      icon: "🎥",
      title: "Imagen",
      subtitle: "Filtro FX onboard",
      items: [
        {
          kind: "toggle",
          label: "Filtro FX",
          hint: `Aspecto de cámara onboard de televisión. También con ${g().onboardFx?.toggleKey || "F9"}.`,
          get: () => fx().enabled,
          set: (v) => {
            fx().enabled = v;
            saveConfig();
          },
        },
        {
          kind: "choice",
          label: "Estilo",
          hint: "Estilos ya preparados. Para ajustar cada valor usa el editor FX completo.",
          options: () => [
            ...Object.entries(ONBOARD_FX_PRESETS).map(([id, p]) => ({ value: id, label: p.name })),
            ...(fx().preset === "custom" ? [{ value: "custom", label: "Personalizado" }] : []),
          ],
          visible: () => fx().enabled,
          get: () => fx().preset ?? "custom",
          set: (v) => {
            if (v === "custom") return;
            const id = v as Exclude<OnboardFxPresetId, "custom">;
            Object.assign(fx(), CLEAN_FX_SLIDERS, ONBOARD_FX_PRESETS[id].values);
            fx().preset = id;
            saveConfig();
          },
        },
        {
          kind: "toggle",
          label: "Modo rendimiento",
          hint: "Una sola pasada en la GPU: menos efectos pero casi sin coste.",
          visible: () => fx().enabled,
          get: () => Boolean(fx().performanceMode),
          set: (v) => {
            fx().performanceMode = v;
            saveConfig();
          },
        },
        {
          kind: "action",
          label: "🎛️ Editor FX completo…",
          hint: "Cierra este menú y abre el editor con todos los ajustes de color y óptica.",
          accent: true,
          run: () => {
            close();
            if (isNativeTauri()) void invoke("set_fx_editor_mode", { enabled: true }).catch(() => {});
          },
        },
      ],
    },
    {
      id: "tv",
      icon: "📺",
      title: "Retransmisión",
      subtitle: "Estilo TV y animaciones",
      items: [
        {
          kind: "toggle",
          label: "Avisos de retransmisión",
          hint: "Vuelta rápida, nuevo líder, adelantamientos, boxes y FCY en pantalla.",
          get: () => g().broadcastAlerts ?? true,
          set: (v) => {
            g().broadcastAlerts = v;
            saveConfig();
          },
        },
        {
          kind: "toggle",
          label: "Avisos estilo TV",
          hint: "Los avisos usan la tarjeta de televisión con los colores del equipo.",
          get: () => anims().tvEventCards ?? true,
          set: (v) => {
            anims().tvEventCards = v;
            saveConfig();
          },
        },
        {
          kind: "toggle",
          label: "Mi tarjeta",
          hint: "Usa tu propio diseño de tarjeta (se diseña en Ajustes › General › Mi tarjeta).",
          get: () => Boolean(g().myCard?.enabled),
          set: (v) => {
            if (!g().myCard) g().myCard = { ...DEFAULT_MY_CARD };
            g().myCard!.enabled = v;
            saveConfig();
          },
        },
        {
          kind: "choice",
          label: "Al salir a pista",
          hint: "Animación del HUD al salir del garaje.",
          options: () => TRACK_ENTRY_ANIMS.map((a) => ({ value: a.value, label: a.label })),
          get: () => g().trackEntryAnim ?? "ignition",
          set: (v) => {
            g().trackEntryAnim = v as TrackEntryAnim;
            saveConfig();
          },
        },
        {
          kind: "toggle",
          label: "Animar cambio de perfil",
          hint: "Transición al cambiar de perfil de HUD.",
          get: () => g().animateProfileSwitch ?? true,
          set: (v) => {
            g().animateProfileSwitch = v;
            saveConfig();
          },
        },
        {
          kind: "toggle",
          label: "Modo broadcast",
          hint: "Cambia al perfil de retransmisión para OBS o streaming. Vuelve a pulsar para regresar al tuyo.",
          get: () => Boolean(g().broadcastMode),
          set: (v) => toggleBroadcastMode(v),
        },
      ],
    },
  ];

  let catIdx = $state(0);
  let rowIdx = $state(0);
  let listEl = $state<HTMLElement | null>(null);

  const cat = $derived(CATEGORIES[catIdx]);
  const items = $derived(cat.items.filter((it) => !it.visible || it.visible()));
  const current = $derived(items[Math.min(rowIdx, items.length - 1)]);
  const shortcutLabel = $derived(g().shortcuts?.quickMenu || "Ctrl+Shift+F3");
  const profileName = $derived(config.value.profiles[config.value.activeProfile]?.name ?? "");

  $effect(() => {
    if (rowIdx > items.length - 1) rowIdx = Math.max(0, items.length - 1);
  });

  $effect(() => {
    const i = rowIdx;
    listEl?.querySelector<HTMLElement>(`[data-row="${i}"]`)?.scrollIntoView({ block: "nearest" });
  });

  function close() {
    if (isNativeTauri()) void invoke("set_quick_menu_mode", { enabled: false }).catch(() => {});
    onClose();
  }

  function selectCat(i: number) {
    catIdx = (i + CATEGORIES.length) % CATEGORIES.length;
    rowIdx = 0;
  }

  function stepValue(it: Item, dir: -1 | 1) {
    if (it.kind === "toggle") it.set(!it.get());
    else if (it.kind === "choice") {
      const opts = it.options();
      if (!opts.length) return;
      const i = opts.findIndex((o) => o.value === it.get());
      it.set(opts[(i + dir + opts.length) % opts.length].value);
    } else if (it.kind === "slider") {
      const v = Math.min(it.max, Math.max(it.min, it.get() + dir * it.step));
      it.set(Math.round(v / it.step) * it.step);
    }
  }

  function activate(it: Item) {
    if (it.kind === "action") it.run();
    else if (it.kind === "toggle") it.set(!it.get());
    else if (it.kind === "choice") stepValue(it, 1);
  }

  function onKey(e: KeyboardEvent) {
    const k = e.key;
    let handled = true;
    if (k === "Escape" || k === "Backspace") close();
    else if (k === "ArrowDown" || k === "s" || k === "S") rowIdx = (rowIdx + 1) % Math.max(1, items.length);
    else if (k === "ArrowUp" || k === "w" || k === "W") rowIdx = (rowIdx - 1 + items.length) % Math.max(1, items.length);
    else if (k === "ArrowLeft" || k === "a" || k === "A") current && stepValue(current, -1);
    else if (k === "ArrowRight" || k === "d" || k === "D") current && stepValue(current, 1);
    else if (k === "Enter" || k === " ") current && activate(current);
    else if (k === "Tab") selectCat(catIdx + (e.shiftKey ? -1 : 1));
    else if (k === "q" || k === "Q" || k === "PageUp") selectCat(catIdx - 1);
    else if (k === "e" || k === "E" || k === "PageDown") selectCat(catIdx + 1);
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function sliderPointer(e: PointerEvent, it: Item) {
    if (it.kind !== "slider") return;
    const bar = e.currentTarget as HTMLElement;
    const apply = (clientX: number) => {
      const r = bar.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
      const v = it.min + f * (it.max - it.min);
      it.set(Math.round(v / it.step) * it.step);
    };
    apply(e.clientX);
    bar.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => apply(ev.clientX);
    const up = () => {
      bar.removeEventListener("pointermove", move);
      bar.removeEventListener("pointerup", up);
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up);
  }

  function choiceLabel(it: Item): string {
    if (it.kind !== "choice") return "";
    const v = it.get();
    return it.options().find((o) => o.value === v)?.label ?? v;
  }

  // Gamepad (standard mapping): d-pad moves, A changes, B closes, LB/RB switch tabs.
  onMount(() => {
    let raf = 0;
    const prev: Record<number, boolean> = {};
    const poll = () => {
      raf = requestAnimationFrame(poll);
      const pads = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
      const pad = Array.from(pads).find((p) => p && p.mapping === "standard");
      if (!pad) return;
      const press = (b: number) => {
        const down = Boolean(pad.buttons[b]?.pressed);
        const edge = down && !prev[b];
        prev[b] = down;
        return edge;
      };
      if (press(12)) rowIdx = (rowIdx - 1 + items.length) % Math.max(1, items.length);
      if (press(13)) rowIdx = (rowIdx + 1) % Math.max(1, items.length);
      if (press(14) && current) stepValue(current, -1);
      if (press(15) && current) stepValue(current, 1);
      if (press(0) && current) activate(current);
      if (press(1)) close();
      if (press(4)) selectCat(catIdx - 1);
      if (press(5)) selectCat(catIdx + 1);
    };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  });
</script>

<svelte:window onkeydown={onKey} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="qm-backdrop pointer-events-auto fixed inset-0 z-[95] flex items-center justify-center p-6" onclick={(e) => e.target === e.currentTarget && close()}>
  <div class="qm-panel flex h-[min(640px,86vh)] w-[min(980px,94vw)] flex-col overflow-hidden rounded-2xl text-white select-none">
    <!-- Header -->
    <div class="flex items-center gap-3 border-b border-white/10 px-5 py-3">
      <Logo size={26} />
      <div class="min-w-0 flex-1">
        <div class="font-display text-lg font-black uppercase italic leading-none tracking-wider">Menú rápido</div>
        <div class="mt-0.5 text-[11px] text-white/50">Los cambios se guardan al momento</div>
      </div>
      {#if profileName}
        <span class="rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-bold text-white/75">Perfil · {profileName}</span>
      {/if}
      <button type="button" class="qm-close" onclick={close} title="Cerrar ({shortcutLabel} o Esc)">✕</button>
    </div>

    <div class="flex min-h-0 flex-1">
      <!-- Categories -->
      <nav class="flex w-56 shrink-0 flex-col gap-1 border-r border-white/10 bg-black/25 p-2.5">
        {#each CATEGORIES as c, i (c.id)}
          <button type="button" class={["qm-cat", i === catIdx && "qm-cat-on"]} onclick={() => selectCat(i)}>
            <span class="text-xl leading-none">{c.icon}</span>
            <span class="min-w-0 text-left">
              <span class="block truncate text-sm font-extrabold uppercase tracking-wide">{c.title}</span>
              <span class="block truncate text-[10px] text-white/50">{c.subtitle}</span>
            </span>
          </button>
        {/each}
      </nav>

      <!-- Settings of the category -->
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="min-h-0 flex-1 overflow-y-auto p-3" bind:this={listEl}>
          {#key cat.id}
            <div class="qm-list flex flex-col gap-1">
              {#each items as it, i (it.label)}
                <!-- svelte-ignore a11y_mouse_events_have_key_events -->
                <div
                  class={["qm-row", i === rowIdx && "qm-row-on"]}
                  data-row={i}
                  onmouseenter={() => (rowIdx = i)}
                  onclick={() => it.kind === "action" && it.run()}
                >
                  <span class={["flex-1 truncate text-sm font-bold", it.kind === "action" && "text-accent-hi"]}>{it.label}</span>

                  {#if it.kind === "toggle"}
                    {@const on = it.get()}
                    <button type="button" class={["qm-toggle", on && "qm-toggle-on"]} onclick={() => it.set(!on)}>
                      <span class={["qm-pill", !on && "qm-pill-sel"]}>OFF</span>
                      <span class={["qm-pill", on && "qm-pill-sel"]}>ON</span>
                    </button>
                  {:else if it.kind === "choice"}
                    <div class="flex w-72 items-center gap-1">
                      <button type="button" class="qm-arrow" onclick={() => stepValue(it, -1)}>◀</button>
                      <span class="flex-1 truncate text-center text-sm font-bold">{choiceLabel(it)}</span>
                      <button type="button" class="qm-arrow" onclick={() => stepValue(it, 1)}>▶</button>
                    </div>
                  {:else if it.kind === "slider"}
                    {@const v = it.get()}
                    <div class="flex w-72 items-center gap-2">
                      <button type="button" class="qm-arrow" onclick={() => stepValue(it, -1)}>◀</button>
                      <div class="qm-bar" onpointerdown={(e) => sliderPointer(e, it)}>
                        <div class="qm-bar-fill" style:width="{((v - it.min) / (it.max - it.min)) * 100}%"></div>
                      </div>
                      <button type="button" class="qm-arrow" onclick={() => stepValue(it, 1)}>▶</button>
                      <span class="w-11 text-right font-mono text-xs font-bold tabular-nums">{it.fmt ? it.fmt(v) : v.toFixed(2)}</span>
                    </div>
                  {:else}
                    <span class="text-xs font-bold text-white/50">Enter ↵</span>
                  {/if}
                </div>
              {/each}
            </div>
          {/key}
        </div>

        <!-- Description of the selected setting -->
        <div class="min-h-[58px] border-t border-white/10 bg-black/30 px-4 py-2.5">
          {#if current}
            <div class="text-xs font-extrabold uppercase tracking-wide text-accent-hi">{current.label}</div>
            <div class="mt-0.5 text-xs leading-snug text-white/70">{current.hint}</div>
          {/if}
        </div>
      </div>
    </div>

    <!-- Controls -->
    <div class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-white/10 bg-black/40 px-4 py-2 text-[11px] text-white/55">
      <span><kbd class="qm-kbd">↑</kbd><kbd class="qm-kbd">↓</kbd> elegir</span>
      <span><kbd class="qm-kbd">←</kbd><kbd class="qm-kbd">→</kbd> cambiar</span>
      <span><kbd class="qm-kbd">Q</kbd><kbd class="qm-kbd">E</kbd> / <kbd class="qm-kbd">Tab</kbd> apartado</span>
      <span><kbd class="qm-kbd">Enter</kbd> activar</span>
      <span><kbd class="qm-kbd">Esc</kbd> / <kbd class="qm-kbd">{shortcutLabel}</kbd> cerrar</span>
      <span class="text-white/35">· mando: cruceta, A, B, LB/RB</span>
    </div>
  </div>
</div>

<style>
  .qm-backdrop {
    background: radial-gradient(ellipse at center, rgb(0 0 0 / 0.45), rgb(0 0 0 / 0.75));
    backdrop-filter: blur(3px);
    animation: qm-fade 0.16s ease-out;
  }
  .qm-panel {
    background: linear-gradient(160deg, rgb(14 20 34 / 0.96), rgb(5 7 12 / 0.97));
    border: 1px solid rgb(255 255 255 / 0.12);
    box-shadow:
      0 30px 80px rgb(0 0 0 / 0.7),
      inset 0 1px 0 rgb(255 255 255 / 0.06);
    animation: qm-in 0.22s cubic-bezier(0.2, 0.9, 0.25, 1.1);
  }
  .qm-close {
    border-radius: 0.5rem;
    border: 1px solid rgb(255 255 255 / 0.15);
    background: rgb(255 255 255 / 0.05);
    padding: 0.25rem 0.6rem;
    font-weight: 800;
    cursor: pointer;
  }
  .qm-close:hover {
    background: rgb(239 68 68 / 0.35);
  }
  .qm-cat {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    border-radius: 0.6rem;
    padding: 0.6rem 0.7rem;
    border-left: 3px solid transparent;
    color: rgb(255 255 255 / 0.7);
    cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .qm-cat:hover {
    background: rgb(255 255 255 / 0.06);
    color: white;
  }
  .qm-cat-on {
    background: linear-gradient(90deg, color-mix(in srgb, var(--color-accent, #2287ec) 35%, transparent), transparent);
    border-left-color: var(--color-accent, #2287ec);
    color: white;
  }
  .qm-list {
    animation: qm-slide 0.18s ease-out;
  }
  .qm-row {
    display: flex;
    align-items: center;
    gap: 1rem;
    min-height: 2.6rem;
    border-radius: 0.55rem;
    padding: 0.35rem 0.8rem;
    border: 1px solid transparent;
    cursor: default;
  }
  .qm-row-on {
    background: linear-gradient(90deg, color-mix(in srgb, var(--color-accent, #2287ec) 22%, transparent), rgb(255 255 255 / 0.03));
    border-color: color-mix(in srgb, var(--color-accent, #2287ec) 55%, transparent);
    box-shadow: 0 0 18px color-mix(in srgb, var(--color-accent, #2287ec) 18%, transparent);
  }
  .qm-toggle {
    display: flex;
    gap: 2px;
    border-radius: 0.45rem;
    background: rgb(0 0 0 / 0.4);
    padding: 2px;
    cursor: pointer;
  }
  .qm-pill {
    min-width: 2.6rem;
    border-radius: 0.35rem;
    padding: 0.2rem 0.5rem;
    font-size: 0.72rem;
    font-weight: 900;
    color: rgb(255 255 255 / 0.35);
    text-align: center;
  }
  .qm-pill-sel {
    background: rgb(255 255 255 / 0.14);
    color: white;
  }
  .qm-toggle-on .qm-pill-sel {
    background: #16a34a;
  }
  .qm-arrow {
    width: 1.6rem;
    height: 1.6rem;
    border-radius: 0.4rem;
    font-size: 0.65rem;
    color: rgb(255 255 255 / 0.6);
    background: rgb(255 255 255 / 0.06);
    cursor: pointer;
  }
  .qm-arrow:hover {
    background: var(--color-accent, #2287ec);
    color: white;
  }
  .qm-bar {
    position: relative;
    flex: 1;
    height: 0.55rem;
    border-radius: 999px;
    background: rgb(255 255 255 / 0.1);
    overflow: hidden;
    cursor: pointer;
  }
  .qm-bar-fill {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, color-mix(in srgb, var(--color-accent, #2287ec) 70%, black), var(--color-accent, #2287ec));
    transition: width 0.08s;
  }
  .qm-kbd {
    display: inline-block;
    min-width: 1.3rem;
    margin: 0 1px;
    border-radius: 0.3rem;
    border: 1px solid rgb(255 255 255 / 0.2);
    background: rgb(255 255 255 / 0.07);
    padding: 0 0.3rem;
    text-align: center;
    font-family: ui-monospace, monospace;
    color: rgb(255 255 255 / 0.85);
  }
  @keyframes qm-fade {
    from {
      opacity: 0;
    }
  }
  @keyframes qm-in {
    from {
      opacity: 0;
      transform: scale(0.96) translateY(10px);
    }
  }
  @keyframes qm-slide {
    from {
      opacity: 0;
      transform: translateX(10px);
    }
  }
</style>
