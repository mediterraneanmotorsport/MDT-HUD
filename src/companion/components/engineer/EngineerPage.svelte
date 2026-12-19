<script lang="ts" module>
  export type EngineerSection = "voz" | "cerebro" | "radio" | "parada" | "setup" | "audio" | "probar";
  // Kept between visits to the tab.
  let lastSection = $state<EngineerSection>("voz");
</script>

<script lang="ts">
  // Ajustes › Ingeniero IA: a header with the engineer on/off and what it is using now (voice,
  // brain, radio level), then one section at a time — Voz, Cerebro, Radio, Parada, Micro y
  // audio, Probar — with a sliding tab bar and an animated change between them. In «Ver todo»
  // every section is shown one after another. The settings search opens a section with the
  // "mdt-open-section" event (ids "ai-voz", "ai-cerebro"…).
  import { onMount, tick } from "svelte";
  import { fly } from "svelte/transition";
  import { cubicOut } from "svelte/easing";
  import { aiEngineer } from "../../../lib/aiEngineer.svelte";
  import { audioDevices } from "../../../lib/audioDevices.svelte";
  import { baseVoiceFor, displayName } from "../../../lib/baseVoices";
  import { config, saveConfig } from "../../../lib/config.svelte";
  import { radio, RADIO_LEVELS } from "../../../lib/radioPolicy.svelte";
  import { initials, nameHue } from "../../../lib/voicePhoto";
  import Toggle from "../Toggle.svelte";
  import AudioPanel from "./AudioPanel.svelte";
  import BrainPanel from "./BrainPanel.svelte";
  import PitPanel from "./PitPanel.svelte";
  import SetupPanel from "./SetupPanel.svelte";
  import RadioPanel from "./RadioPanel.svelte";
  import TestPanel from "./TestPanel.svelte";
  import VoicePanel from "./VoicePanel.svelte";

  let { showAll = false }: { showAll?: boolean } = $props();

  if (!config.value.aiEngineer) {
    config.value.aiEngineer = {
      enabled: false,
      brainMode: "local_rules",
      endpoint: "http://127.0.0.1:11434",
      model: "gemma3:4b",
      personality: "wec_pro",
      voiceEngine: "perf",
      onnxModelPath: "",
      onnxSpeed: 0.96,
      radioFilter: true,
      volume: 0.9,
      proactiveEnabled: false,
      proactiveEveryLaps: 3,
    };
  }
  const ai = $derived(config.value.aiEngineer!);

  const SECTIONS: { id: EngineerSection; label: string }[] = [
    { id: "voz", label: "Voz" },
    { id: "cerebro", label: "Cerebro y personalidad" },
    { id: "radio", label: "Radio" },
    { id: "parada", label: "Parada" },
    { id: "setup", label: "Setup" },
    { id: "audio", label: "Micro y audio" },
    { id: "probar", label: "Probar" },
  ];

  let section = $state<EngineerSection>(lastSection);
  let dir = $state(1);
  const tabEls: Record<string, HTMLButtonElement | undefined> = $state({});
  let bar = $state({ left: 0, width: 0 });

  function open(id: EngineerSection) {
    if (id === section) return;
    dir = SECTIONS.findIndex((s) => s.id === id) > SECTIONS.findIndex((s) => s.id === section) ? 1 : -1;
    section = id;
    lastSection = id;
  }

  $effect(() => {
    const el = tabEls[section];
    if (el) bar = { left: el.offsetLeft, width: el.offsetWidth };
  });

  onMount(() => {
    void aiEngineer.refreshVoices();
    void aiEngineer.refreshQwen3Voices();
    void audioDevices.refresh(false);
    const onOpen = async (e: Event) => {
      const id = String((e as CustomEvent).detail ?? "");
      if (!id.startsWith("ai-")) return;
      const s = (id === "ai-avisos" ? "radio" : id.slice(3)) as EngineerSection;
      if (SECTIONS.some((x) => x.id === s)) {
        open(s);
        await tick();
      }
    };
    const onResize = () => {
      const el = tabEls[section];
      if (el) bar = { left: el.offsetLeft, width: el.offsetWidth };
    };
    window.addEventListener("mdt-open-section", onOpen);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mdt-open-section", onOpen);
      window.removeEventListener("resize", onResize);
    };
  });

  // What the header shows: the voice in use, the brain and the radio level.
  const voice = $derived.by(() => {
    if (ai.voiceEngine === "qwen3") {
      const name = ai.qwen3Profile ?? "";
      const p = aiEngineer.qwen3Status?.profiles?.find((x) => x.name === name);
      const b = name ? baseVoiceFor(name) : undefined;
      return {
        name: name ? displayName(name) : "Sin voz elegida",
        engine: "ApexPit",
        photo: b?.photo ?? p?.photo ?? null,
        accent: b?.accent ?? (name ? `hsl(${nameHue(name)} 85% 58%)` : "var(--color-accent)"),
        key: name,
      };
    }
    if (ai.voiceEngine === "perf") {
      const name = ai.perfVoice?.trim() || "Clara";
      const b = baseVoiceFor(name);
      const own = aiEngineer.perfStatus?.voices.find((v) => v.name === name)?.photo ?? null;
      return { name, engine: "Rendimiento", photo: own ?? b?.photo ?? null, accent: b?.accent ?? `hsl(${nameHue(name)} 85% 58%)`, key: `perf-${name}` };
    }
    return {
      name: ai.voiceEngine === "elevenlabs" ? "MDTLabs" : "Rendimiento",
      engine: ai.voiceEngine === "elevenlabs" ? "Nube" : "Procesador",
      photo: null,
      accent: "var(--color-accent)",
      key: ai.voiceEngine,
    };
  });
  const brainLabel = $derived(
    ({ mdt_ia: "MDT IA", local_rules: "Frases programadas", ollama: "Ollama", lmstudio: "LM Studio" } as Record<string, string>)[ai.brainMode] ??
      ai.brainMode,
  );
  const radioLabel = $derived(RADIO_LEVELS.find((l) => l.id === radio.levelFor("all"))?.label ?? "—");
</script>

<div class="eng-page mb-6 space-y-5">
  <!-- Header -->
  <header class="hero" style="--acc:{voice.accent}">
    <div class="hero-glow"></div>
    <div class="relative flex flex-wrap items-center gap-5">
      {#key voice.key}
        <div class="avatar" in:fly={{ y: 8, duration: 400, easing: cubicOut }}>
          {#if voice.photo}
            <img src={voice.photo} alt={voice.name} />
          {:else}
            <span
              class="flex h-full w-full items-center justify-center font-display text-2xl font-black text-white"
              style="background: radial-gradient(120% 90% at 30% 20%, hsl({nameHue(voice.key)} 70% 48%), hsl({(nameHue(voice.key) + 50) % 360} 70% 14%))"
              >{initials(voice.name)}</span
            >
          {/if}
          <span class={["live-dot", ai.enabled && "on"]}></span>
        </div>
      {/key}

      <div class="min-w-0 flex-1">
        <div class="text-[10px] font-bold uppercase tracking-[0.22em] text-muted">Ingeniero de pista</div>
        <h2 class="font-display text-3xl font-bold leading-tight text-fg">Ingeniero MDT IA</h2>
        <div class="mt-2 flex flex-wrap gap-1.5">
          <span class="pill"><b>Voz</b>{voice.name} · {voice.engine}</span>
          <span class="pill"><b>Cerebro</b>{brainLabel}</span>
          <span class="pill"><b>Radio</b>{radioLabel}</span>
        </div>
      </div>

      <div class="power">
        <div class="text-right">
          <div class={["text-sm font-bold", ai.enabled ? "text-emerald-300" : "text-muted"]}>{ai.enabled ? "Activado" : "Apagado"}</div>
          <div class="text-[11px] text-muted">{ai.enabled ? "Te habla en pista" : "No hablará en pista"}</div>
        </div>
        <Toggle
          checked={ai.enabled}
          label="Activar Ingeniero IA"
          onchange={(v) => {
            ai.enabled = v;
            saveConfig();
            // Its voice and brain follow the switch: Companion.svelte starts or closes them.
          }}
        />
      </div>
    </div>
  </header>

  {#if showAll}
    {#each SECTIONS as s (s.id)}
      <div class="space-y-3">
        <div class="eng-label px-1">{s.label}</div>
        {#if s.id === "voz"}<VoicePanel />
        {:else if s.id === "cerebro"}<BrainPanel />
        {:else if s.id === "radio"}<RadioPanel />
        {:else if s.id === "parada"}<PitPanel />
        {:else if s.id === "setup"}<SetupPanel />
        {:else if s.id === "audio"}<AudioPanel />
        {:else}<TestPanel />{/if}
      </div>
    {/each}
  {:else}
    <!-- Section tabs -->
    <nav class="tabs" aria-label="Secciones del ingeniero">
      <span class="tab-bar" style="left:{bar.left}px; width:{bar.width}px"></span>
      {#each SECTIONS as s (s.id)}
        <button
          type="button"
          bind:this={tabEls[s.id]}
          class={["tab", section === s.id && "on"]}
          aria-current={section === s.id ? "page" : undefined}
          onclick={() => open(s.id)}>{s.label}</button
        >
      {/each}
    </nav>

    <div class="relative">
      {#key section}
        <div in:fly={{ x: dir * 36, duration: 420, easing: cubicOut, opacity: 0 }}>
          {#if section === "voz"}<VoicePanel />
          {:else if section === "cerebro"}<BrainPanel />
          {:else if section === "radio"}<RadioPanel />
          {:else if section === "parada"}<PitPanel />
          {:else if section === "setup"}<SetupPanel />
          {:else if section === "audio"}<AudioPanel />
          {:else}<TestPanel />{/if}
        </div>
      {/key}
    </div>
  {/if}
</div>

<style>
  .hero {
    position: relative;
    overflow: hidden;
    padding: 22px 24px;
    border-radius: 1.5rem;
    background:
      linear-gradient(135deg, rgb(255 255 255 / 0.05), rgb(255 255 255 / 0.01)),
      var(--color-surface);
    border: 1px solid rgb(255 255 255 / 0.08);
    box-shadow: 0 20px 50px -30px rgb(0 0 0 / 0.9);
  }
  .hero-glow {
    position: absolute;
    left: -60px;
    top: -120px;
    width: 360px;
    height: 300px;
    border-radius: 9999px;
    background: var(--acc);
    opacity: 0.16;
    filter: blur(80px);
    transition: background 0.8s ease;
    pointer-events: none;
  }
  .avatar {
    position: relative;
    width: 76px;
    height: 76px;
    flex-shrink: 0;
    border-radius: 1.25rem;
    overflow: visible;
  }
  .avatar img,
  .avatar > span:first-child {
    width: 100%;
    height: 100%;
    border-radius: 1.25rem;
    object-fit: cover;
    object-position: center 15%;
    box-shadow:
      0 0 0 2px color-mix(in srgb, var(--acc) 70%, transparent),
      0 10px 30px -10px color-mix(in srgb, var(--acc) 80%, transparent);
  }
  .live-dot {
    position: absolute;
    right: -3px;
    bottom: -3px;
    width: 16px;
    height: 16px;
    border-radius: 9999px;
    background: #4b5160;
    border: 3px solid var(--color-surface);
  }
  .live-dot.on {
    background: #22c55e;
    box-shadow: 0 0 12px #22c55e;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 9999px;
    font-size: 11px;
    color: var(--color-fg);
    background: rgb(255 255 255 / 0.05);
    border: 1px solid rgb(255 255 255 / 0.08);
  }
  .pill b {
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--color-muted);
  }
  .power {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 14px;
    border-radius: 1rem;
    background: rgb(0 0 0 / 0.25);
    border: 1px solid rgb(255 255 255 / 0.07);
  }
  .tabs {
    position: relative;
    display: flex;
    gap: 2px;
    overflow-x: auto;
    padding: 5px;
    border-radius: 1rem;
    background: rgb(255 255 255 / 0.03);
    border: 1px solid rgb(255 255 255 / 0.07);
    scrollbar-width: none;
  }
  .tab-bar {
    position: absolute;
    top: 5px;
    bottom: 5px;
    border-radius: 0.75rem;
    background: var(--color-accent);
    box-shadow: 0 6px 22px -8px var(--color-accent);
    transition:
      left 0.45s cubic-bezier(0.22, 1, 0.36, 1),
      width 0.45s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .tab {
    position: relative;
    z-index: 1;
    flex: 1 0 auto;
    padding: 9px 16px;
    border-radius: 0.75rem;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    color: var(--color-muted);
    cursor: pointer;
    transition: color 0.3s ease;
  }
  .tab:hover {
    color: var(--color-fg);
  }
  .tab.on {
    color: #fff;
  }

  /* Shared look of the sections (used by the panels in this folder). */
  .eng-page :global(.eng-card) {
    position: relative;
    padding: 20px 22px;
    border-radius: 1.25rem;
    background: linear-gradient(180deg, rgb(255 255 255 / 0.035), rgb(255 255 255 / 0.015));
    border: 1px solid rgb(255 255 255 / 0.07);
  }
  .eng-page :global(.eng-head) {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .eng-page :global(.eng-title) {
    font-family: var(--font-display);
    font-size: 17px;
    font-weight: 700;
    line-height: 1.2;
    color: var(--color-fg);
  }
  .eng-page :global(.eng-sub) {
    margin-top: 3px;
    max-width: 48rem;
    font-size: 12px;
    color: var(--color-muted);
  }
  .eng-page :global(.eng-label) {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--color-muted);
  }
  .eng-page :global(.eng-tile) {
    padding: 12px 14px;
    border-radius: 0.9rem;
    text-align: left;
    background: rgb(0 0 0 / 0.18);
    border: 1px solid rgb(255 255 255 / 0.07);
    cursor: pointer;
    transition:
      border-color 0.25s ease,
      background 0.25s ease,
      transform 0.2s ease,
      box-shadow 0.25s ease;
  }
  .eng-page :global(.eng-tile:hover) {
    border-color: rgb(255 255 255 / 0.16);
    transform: translateY(-1px);
  }
  .eng-page :global(.eng-tile.on) {
    border-color: color-mix(in srgb, var(--color-accent) 70%, transparent);
    background: color-mix(in srgb, var(--color-accent) 12%, transparent);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-accent) 30%, transparent), 0 8px 24px -14px var(--color-accent);
  }
  .eng-page :global(.eng-tile-add) {
    border-style: dashed;
    border-color: rgb(255 255 255 / 0.14);
    background: transparent;
  }
  .eng-page :global(.eng-range) {
    accent-color: var(--color-accent);
  }
  .eng-page :global(.eng-fold > summary) {
    cursor: pointer;
    list-style: none;
  }
  .eng-page :global(.eng-fold > summary::-webkit-details-marker) {
    display: none;
  }
  .eng-page :global(.eng-fold > summary .eng-title::after) {
    content: " ›";
    display: inline-block;
    margin-left: 4px;
    color: var(--color-muted);
    transition: transform 0.2s;
  }
  .eng-page :global(.eng-fold[open] > summary .eng-title::after) {
    transform: rotate(90deg);
  }

  @media (prefers-reduced-motion: reduce) {
    .tab-bar {
      transition: none;
    }
  }
</style>
