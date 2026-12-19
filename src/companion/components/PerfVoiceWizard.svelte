<script lang="ts">
  // «Crear personaje» for the «Rendimiento» voice: same steps and look as the ApexPit assistant
  // (VoiceCloneWizard), but the voice is a ready .onnx model (our Kokoro trained on that voice, with
  // the voice inside) or a Piper voice (.onnx + its .onnx.json, the old «Ligero» ones). The app checks
  // the model loads and speaks before keeping it
  // (src-tauri/src/perf_voice.rs add), saves it in VozRendimiento/voces/<name>/ and plays a few calls.
  import { invoke } from "@tauri-apps/api/core";
  import { aiEngineer } from "../../lib/aiEngineer.svelte";
  import { applyOutputSink } from "../../lib/audioDevices.svelte";
  import { phonemize } from "../../lib/castilianG2p";
  import { config, saveConfig } from "../../lib/config.svelte";
  import { toasts } from "../../lib/toasts.svelte";
  import { initials, nameHue } from "../../lib/voicePhoto";
  import VoicePhotoPicker from "./VoicePhotoPicker.svelte";

  let { open = $bindable(false) }: { open: boolean } = $props();

  const STEPS = ["Nombre", "Modelo", "Comprobar", "Probar"];
  const TEST_PHRASES = [
    "Coche a tu izquierda.",
    "Box esta vuelta, cambiamos las cuatro ruedas.",
    "¡Vamos! Vuelta rápida, estás a dos décimas del líder.",
    "Bandera amarilla en el sector dos, cuidado.",
  ];
  /** Same limits as perf_voice.rs plain_name. */
  const BAD_CHARS = /[/\\:*?"<>|]/;

  let step = $state(0);
  let name = $state("");
  let consent = $state(false);
  let photo = $state("");
  let photoOpen = $state(false);
  let file = $state<File | null>(null);
  /** The Piper voice's .onnx.json, picked together with its .onnx. */
  let configFile = $state<File | null>(null);
  let creating = $state(false);
  let createdName = $state("");
  let error = $state("");
  let playing = $state(-1);
  let audioEl: HTMLAudioElement | null = null;

  const cleanName = $derived(name.trim().replace(/\s+/g, " "));
  const existing = $derived((aiEngineer.perfStatus?.voices ?? []).map((v) => v.name.toLowerCase()).filter((n) => n !== createdName.toLowerCase()));
  const nameProblem = $derived(
    !cleanName
      ? "Escribe un nombre."
      : cleanName.length > 40
        ? "Máximo 40 letras."
        : BAD_CHARS.test(cleanName) || cleanName.startsWith(".") || cleanName.endsWith(".")
          ? "El nombre no puede llevar / \\ : * ? \" < > | ni empezar o acabar en punto."
          : existing.includes(cleanName.toLowerCase())
            ? "Ya hay un personaje con ese nombre."
            : "",
  );
  const runtime = $derived(aiEngineer.perfStatus?.runtime ?? true);

  $effect(() => {
    if (!open) return;
    step = 0;
    name = "";
    photo = "";
    consent = false;
    file = null;
    configFile = null;
    createdName = "";
    error = "";
    void aiEngineer.refreshPerfVoices();
  });

  function close() {
    stopPlayback();
    open = false;
  }

  function pickFile(e: Event & { currentTarget: HTMLInputElement }) {
    error = "";
    const files = [...(e.currentTarget.files ?? [])];
    e.currentTarget.value = "";
    if (!files.length) return;
    const model = files.find((f) => f.name.toLowerCase().endsWith(".onnx"));
    const json = files.find((f) => f.name.toLowerCase().endsWith(".json"));
    if (!model) {
      error = "Elige el archivo .onnx (y, si es una voz Piper, también su .onnx.json).";
      return;
    }
    file = model;
    configFile = json ?? null;
  }

  /** The body perf_voice_add reads: «MDTVOZ01», the .onnx.json length and text (Piper), then the model. */
  async function bundle(model: File, json: File | null): Promise<Uint8Array> {
    const m = new Uint8Array(await model.arrayBuffer());
    if (!json) return m;
    const j = new Uint8Array(await json.arrayBuffer());
    const out = new Uint8Array(12 + j.length + m.length);
    out.set(new TextEncoder().encode("MDTVOZ01"), 0);
    new DataView(out.buffer).setUint32(8, j.length, true);
    out.set(j, 12);
    out.set(m, 12 + j.length);
    return out;
  }

  async function create() {
    if (!file || creating) return;
    creating = true;
    error = "";
    try {
      const bytes = await bundle(file, configFile);
      createdName = await invoke<string>("perf_voice_add", bytes, {
        headers: { "x-voice-name": encodeURIComponent(cleanName), "x-voice-replace": createdName ? "1" : "0" },
      });
      if (photo) await invoke("perf_voice_set_photo", { name: createdName, imageBase64: photo });
      await aiEngineer.refreshPerfVoices();
      step = 3;
    } catch (e) {
      error = String(e).replace(/^Error:\s*/, "");
    } finally {
      creating = false;
    }
  }

  function stopPlayback() {
    audioEl?.pause();
    audioEl = null;
    playing = -1;
  }

  async function playPhrase(i: number) {
    stopPlayback();
    playing = i;
    try {
      const url = await invoke<string>("synthesize_perf_tts", { phonemes: phonemize(TEST_PHRASES[i]), voice: createdName, speed: 1 });
      if (playing !== i) return;
      audioEl = new Audio(url);
      applyOutputSink(audioEl);
      audioEl.onended = () => (playing = -1);
      await audioEl.play();
    } catch (e) {
      error = String(e);
      playing = -1;
    }
  }

  function useForEngineer() {
    const ai = config.value.aiEngineer;
    if (!ai) return;
    ai.voiceEngine = "perf";
    ai.perfVoice = createdName;
    saveConfig();
    toasts.push(`Voz «${createdName}» lista`, { desc: "El ingeniero ya habla con ella.", kind: "success" });
    close();
  }

  const canNext = $derived(step === 0 ? runtime && consent && !nameProblem : step === 1 ? !!file : false);

  function next() {
    if (!canNext) return;
    error = "";
    step += 1;
    if (step === 2) void create();
  }

  function back() {
    stopPlayback();
    error = "";
    step = step >= 2 ? 1 : Math.max(0, step - 1);
  }

  const card = "rounded-xl border border-white/10 bg-black/35 p-4";
</script>

{#if open}
  <div class="fixed inset-0 z-[86] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md">
    <div class="flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-accent/45 bg-[#0b1320] shadow-2xl">
      <div class="flex items-center justify-between border-b border-white/10 bg-black/40 px-5 py-4">
        <div>
          <div class="font-display text-base font-black text-white">🎙️ Crear personaje · Rendimiento</div>
          <div class="text-[11px] text-white/55">Paso {step + 1} de {STEPS.length} · {STEPS[step]}</div>
        </div>
        <button type="button" class="rounded-lg px-2 py-1 text-xs text-white/50 hover:bg-white/10 hover:text-white cursor-pointer" onclick={close}
          >Cerrar</button
        >
      </div>

      <div class="flex gap-1 px-5 pt-3">
        {#each STEPS as s, i (s)}
          <div title={s} class={["h-1.5 flex-1 rounded-full", i <= step ? "bg-accent" : "bg-white/10"]}></div>
        {/each}
      </div>

      <div class="min-h-0 overflow-y-auto p-6 text-sm text-white/85">
        {#if step === 0}
          <h3 class="font-display text-lg font-black text-white">¿Cómo se va a llamar?</h3>
          <p class="mt-1 text-xs text-white/60">
            Las voces de «Rendimiento» hablan en castellano usando solo el procesador. Cada personaje es un modelo .onnx: uno nuestro entrenado con su voz, o una voz Piper con su .onnx.json.
          </p>
          {#if !runtime}
            <div class="mt-4 rounded-xl border border-amber-400/40 bg-amber-500/10 p-4 text-xs text-amber-200">
              Falta el motor de la voz «Rendimiento» en esta instalación.
            </div>
          {/if}
          <div class="mt-4 flex items-end gap-4">
            <button type="button" class="group relative shrink-0 cursor-pointer" title="Elegir foto (opcional)" onclick={() => (photoOpen = true)}>
              {#if photo}
                <img src={`data:image/jpeg;base64,${photo}`} alt="Foto" class="h-20 w-20 rounded-full object-cover shadow-lg" />
              {:else}
                <div
                  class="flex h-20 w-20 items-center justify-center rounded-full font-display text-2xl font-black text-white shadow-lg"
                  style="background: linear-gradient(135deg, hsl({nameHue(cleanName || "?")} 70% 45%), hsl({(nameHue(cleanName || "?") + 40) % 360} 70% 22%))"
                >
                  {cleanName ? initials(cleanName) : "?"}
                </div>
              {/if}
              <span class="absolute -bottom-1 -right-1 rounded-full bg-accent px-1.5 py-0.5 text-[11px] shadow">📷</span>
            </button>
            <label class="flex min-w-0 flex-1 flex-col gap-1 text-xs">
              <span class="font-semibold text-white/60 uppercase">Nombre del personaje</span>
              <input class="field py-2 text-sm" maxlength="40" placeholder="Por ejemplo: Ingeniera Clara" bind:value={name} />
              <span class="text-[11px] normal-case text-white/45">Pulsa el círculo para ponerle una foto (opcional).</span>
            </label>
          </div>
          {#if name && nameProblem}<div class="mt-1 text-xs text-amber-300">{nameProblem}</div>{/if}
          <label class="mt-4 flex items-start gap-2 text-xs text-white/75 cursor-pointer">
            <input type="checkbox" class="mt-0.5" bind:checked={consent} />
            <span>La voz es mía, o la persona que habla me ha dado permiso para usarla.</span>
          </label>
        {:else if step === 1}
          <h3 class="font-display text-lg font-black text-white">El modelo de «{cleanName}»</h3>
          <p class="mt-1 text-xs text-white/60">Elige el archivo .onnx de la voz. Si es una voz Piper, selecciona a la vez su .onnx.json (Ctrl + clic).</p>
          <label class={[card, "mt-4 flex cursor-pointer flex-col items-center gap-2 border-dashed py-8 text-center hover:border-accent/60"]}>
            <span class="text-3xl">📦</span>
            {#if file}
              <span class="font-bold text-white">{file.name}</span>
              <span class="text-[11px] text-white/55">{(file.size / 2 ** 20).toFixed(0)} MB{configFile ? ` · con ${configFile.name}` : ""} · pulsa para elegir otro</span>
            {:else}
              <span class="font-bold text-white">Elegir archivo .onnx</span>
            {/if}
            <input type="file" accept=".onnx,.json" multiple class="hidden" onchange={pickFile} />
          </label>
        {:else if step === 2}
          <h3 class="font-display text-lg font-black text-white">Añadiendo a «{cleanName}»</h3>
          <div class={[card, "mt-3 space-y-2 text-xs"]}>
            <div class={creating ? "text-white" : error ? "text-red-300" : "text-emerald-300"}>
              {creating ? "⏳" : error ? "✗" : "✓"} Guardar el modelo y comprobar que habla
            </div>
          </div>
          <p class="mt-2 text-[11px] text-white/45">La app carga el modelo y le hace decir una frase antes de guardarlo. Tarda unos segundos.</p>
          {#if error && !creating}
            <button type="button" class="btn btn-primary mt-3 px-3 py-1.5 text-xs" onclick={create}>Reintentar</button>
          {/if}
        {:else}
          <div class="flex items-center gap-3">
            {#if photo}<img src={`data:image/jpeg;base64,${photo}`} alt="" class="h-12 w-12 rounded-full object-cover" />{/if}
            <h3 class="font-display text-lg font-black text-white">¡«{createdName}» ya habla!</h3>
          </div>
          <p class="mt-1 text-xs text-white/60">Escucha cómo suena. Si no te convence, vuelve atrás y elige otro modelo.</p>
          <div class="mt-3 grid gap-2">
            {#each TEST_PHRASES as p, i (p)}
              <button
                type="button"
                class="flex items-center gap-3 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-left text-xs hover:border-accent/60 cursor-pointer"
                onclick={() => (playing === i ? stopPlayback() : playPhrase(i))}
              >
                <span class="w-5 text-accent">{playing === i ? "⏹" : "▶"}</span>
                <span>{p}</span>
              </button>
            {/each}
          </div>
          <button type="button" class="btn mt-4 w-full bg-emerald-500 px-4 py-2 text-sm font-black text-black hover:bg-emerald-400 cursor-pointer" onclick={useForEngineer}
            >✓ Usar esta voz para el ingeniero</button
          >
        {/if}

        {#if error}<div class="mt-3 rounded-lg border border-red-400/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">{error}</div>{/if}
      </div>

      <div class="flex items-center justify-between gap-2 border-t border-white/10 bg-black/40 px-5 py-3">
        <button
          type="button"
          disabled={step === 0 || creating}
          class="rounded-lg border border-white/15 bg-white/10 px-4 py-1.5 text-xs font-bold text-white disabled:opacity-30 cursor-pointer"
          onclick={back}>← Anterior</button
        >
        {#if step < 2}
          <button
            type="button"
            disabled={!canNext}
            class="rounded-lg bg-accent px-5 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-30 cursor-pointer"
            onclick={next}>{step === 1 ? "Añadir la voz →" : "Siguiente →"}</button
          >
        {:else if step === 3}
          <button type="button" class="rounded-lg border border-white/15 px-5 py-1.5 text-xs font-bold text-white cursor-pointer" onclick={close}>Terminar</button>
        {/if}
      </div>
    </div>
  </div>
{/if}

<VoicePhotoPicker bind:open={photoOpen} title="Foto del personaje" canRemove={!!photo} onpick={(b64) => {
    photo = b64 ?? "";
  }} />
