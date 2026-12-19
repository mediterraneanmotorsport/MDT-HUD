<script lang="ts">
  // The engineer's voice: which engine speaks (ApexPit on the graphics card, Rendimiento on the CPU — it also runs the
  // old «Ligero» Piper voices — or MDTLabs in the cloud),
  // the voices of that engine (the ApexPit showroom), and how it sounds (volume, radio effect).
  import { invoke } from "@tauri-apps/api/core";
  import { aiEngineer } from "../../../lib/aiEngineer.svelte";
  import { config, saveConfig } from "../../../lib/config.svelte";
  import { toasts } from "../../../lib/toasts.svelte";
  import { initials, nameHue } from "../../../lib/voicePhoto";
  import ElevenLabsCard from "../ElevenLabsCard.svelte";
  import PerfVoiceWizard from "../PerfVoiceWizard.svelte";
  import ElevenPackCard from "../ElevenPackCard.svelte";
  import VoiceShowroom from "./VoiceShowroom.svelte";

  const ai = $derived(config.value.aiEngineer!);

  const ENGINES = [
    { id: "qwen3", name: "ApexPit", hint: "Voces clonadas en tu tarjeta gráfica", tag: "Recomendado" },
    { id: "perf", name: "Rendimiento", hint: "En el procesador · 0 % de gráfica", tag: "" },
    { id: "elevenlabs", name: "MDTLabs", hint: "En la nube · tu cuenta · con expresiones", tag: "" },
  ] as const;

  function setEngine(id: (typeof ENGINES)[number]["id"]) {
    if (ai.voiceEngine === id) return;
    ai.voiceEngine = id;
    saveConfig();
    if (id === "qwen3") void aiEngineer.refreshQwen3Voices();
  }

  // «Rendimiento»: own models on the CPU (src-tauri/src/perf_voice.rs), one per character.
  const perf = $derived(aiEngineer.perfStatus);
  let perfWizard = $state(false);
  $effect(() => {
    if (ai.voiceEngine === "perf") void aiEngineer.refreshPerfVoices();
  });

  function pickPerfVoice(name: string) {
    if (ai.perfVoice === name) return;
    ai.perfVoice = name;
    saveConfig();
  }

  async function deletePerfVoice(name: string) {
    if (!confirm(`¿Borrar el personaje «${name}»? Se borra su modelo de este equipo.`)) return;
    try {
      await invoke("perf_voice_delete", { name });
    } catch (e) {
      toasts.push("No se pudo borrar", { desc: String(e), kind: "error" });
    }
    await aiEngineer.refreshPerfVoices();
  }

  const preset = $derived(ai.radioPreset ?? (ai.radioFilter ? "wec" : "studio"));
  const PRESETS = [
    { id: "studio", name: "Estudio", hint: "Sin filtro" },
    { id: "wec", name: "Radio WEC", hint: "La de verdad" },
    { id: "f1_vintage", name: "F1 clásica", hint: "Saturada" },
    { id: "walkie", name: "Walkie", hint: "Con ruido" },
  ] as const;
</script>

<div class="space-y-4">
  <!-- Engine -->
  <div class="eng-card" data-setting-row>
    <h3 class="eng-title">Motor de voz</h3>
    <p class="eng-sub">Quién pone la voz al ingeniero. Puedes cambiarlo cuando quieras.</p>
    <div class="mt-4 grid gap-2 sm:grid-cols-3">
      {#each ENGINES as e (e.id)}
        <button type="button" class={["eng-tile", ai.voiceEngine === e.id && "on"]} onclick={() => setEngine(e.id)}>
          <div class="flex items-center justify-between gap-2">
            <span class="font-display text-base font-bold text-fg">{e.name}</span>
            {#if e.tag}<span class="rounded-full bg-accent/20 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-accent-hi">{e.tag}</span>{/if}
          </div>
          <div class="mt-0.5 text-[11px] text-muted">{e.hint}</div>
        </button>
      {/each}
    </div>
  </div>

  {#if ai.voiceEngine === "qwen3"}
    <div class="eng-card">
      <VoiceShowroom />
    </div>
  {:else if ai.voiceEngine === "perf"}
    <div class="eng-card" data-setting-row>
      <div class="eng-head">
        <div>
          <h3 class="eng-title">Rendimiento</h3>
          <p class="eng-sub">Nuestra voz en castellano, generada en el procesador: no usa la tarjeta gráfica.</p>
        </div>
        <button type="button" class="btn px-3 py-1.5 text-xs" disabled={aiEngineer.busy || aiEngineer.speaking || !perf?.installed} onclick={() => aiEngineer.testVoice()}>
          {aiEngineer.speaking ? "Hablando…" : "▶ Probar voz"}
        </button>
      </div>

      {#if perf && !perf.installed}
        <div class="mt-4 rounded-xl border border-amber-400/25 bg-amber-500/[0.06] px-4 py-3 text-xs text-amber-200">
          La voz «Rendimiento» no está instalada en este equipo.
        </div>
      {/if}

      <div class="mt-4">
        <span class="eng-label">Elegir voz</span>
        <div class="mt-2 grid gap-2 sm:grid-cols-3">
          {#each perf?.voices ?? [] as v (v.name)}
            <div class={["eng-tile relative flex items-center gap-3", ai.perfVoice === v.name && "on"]}>
              <button type="button" class="flex min-w-0 flex-1 items-center gap-3 text-left cursor-pointer" onclick={() => pickPerfVoice(v.name)}>
                {#if v.photo}
                  <img src={v.photo} alt="" class="h-10 w-10 shrink-0 rounded-full object-cover" />
                {:else}
                  <div
                    class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full font-display text-sm font-black text-white"
                    style="background: linear-gradient(135deg, hsl({nameHue(v.name)} 70% 45%), hsl({(nameHue(v.name) + 40) % 360} 70% 22%))"
                  >
                    {initials(v.name)}
                  </div>
                {/if}
                <span class="min-w-0">
                  <span class="block truncate font-display text-base font-bold text-fg">{v.name}</span>
                  <span class="block text-[11px] text-muted">{v.kind === "kokoro" ? "Castellano · MDT" : "Castellano"}</span>
                </span>
              </button>
              {#if v.removable}
                <button type="button" class="shrink-0 rounded px-1.5 py-0.5 text-xs text-muted hover:bg-white/10 hover:text-red-300 cursor-pointer" title="Borrar personaje" onclick={() => deletePerfVoice(v.name)}>🗑</button>
              {/if}
            </div>
          {/each}
          <button type="button" class="eng-tile flex items-center gap-3 border-dashed text-left cursor-pointer" onclick={() => (perfWizard = true)}>
            <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent/20 text-xl text-accent-hi">＋</span>
            <span>
              <span class="block font-display text-base font-bold text-fg">Crear personaje</span>
              <span class="block text-[11px] text-muted">Con su modelo .onnx</span>
            </span>
          </button>
        </div>
      </div>

      <label class="mt-4 flex max-w-xs flex-col gap-1.5 text-xs">
        <span class="text-muted">Velocidad · {(ai.perfSpeed ?? 1).toFixed(2)}×</span>
        <input
          type="range"
          min="0.85"
          max="1.20"
          step="0.01"
          value={ai.perfSpeed ?? 1}
          oninput={(e) => ((ai.perfSpeed = Number(e.currentTarget.value)), saveConfig())}
          class="eng-range"
        />
      </label>
    </div>
  {:else if ai.voiceEngine === "elevenlabs"}
    <div class="eng-card"><ElevenLabsCard /></div>
  {/if}

  <!-- How it sounds -->
  <div class="eng-card" data-setting-row>
    <h3 class="eng-title">Sonido de la radio</h3>
    <p class="eng-sub">Volumen del ingeniero y el filtro de radio que se aplica a su voz.</p>
    <div class="mt-4 grid gap-5 lg:grid-cols-[1fr_2fr]">
      <label class="flex flex-col gap-2 text-xs">
        <span class="eng-label">Volumen · {Math.round(ai.volume * 100)} %</span>
        <input type="range" min="0.1" max="1" step="0.05" bind:value={ai.volume} oninput={saveConfig} class="eng-range" />
      </label>
      <div>
        <span class="eng-label">Efecto de radio</span>
        <div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {#each PRESETS as p (p.id)}
            <button
              type="button"
              class={["eng-tile py-2", preset === p.id && "on"]}
              onclick={() => {
                ai.radioPreset = p.id;
                ai.radioFilter = p.id !== "studio";
                saveConfig();
              }}
            >
              <div class="text-xs font-semibold text-fg">{p.name}</div>
              <div class="text-[10px] text-muted">{p.hint}</div>
            </button>
          {/each}
        </div>
      </div>
    </div>
  </div>

  <details class="eng-card eng-fold">
    <summary>
      <span class="eng-title">Packs de frases MDTLabs</span>
      <span class="eng-sub block">Avisos de pista ya grabados por otra persona con su voz, sin cuenta ni créditos.</span>
    </summary>
    <div class="mt-4"><ElevenPackCard /></div>
  </details>
</div>

<PerfVoiceWizard bind:open={perfWizard} />
