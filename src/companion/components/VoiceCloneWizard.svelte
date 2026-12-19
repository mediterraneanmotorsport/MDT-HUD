<script lang="ts">
  // Step-by-step assistant to make a new ApexPit voice from the driver's own voice (or a file),
  // without touching folders: it records (or decodes) the reference, checks it, writes
  // VocesMDTQwen/<name>/ref.wav + ref.txt, lets ApexPit prepare it and plays a few calls with it.
  // Logic and checks in lib/voiceClone.ts.
  import { invoke } from "@tauri-apps/api/core";
  import { aiEngineer } from "../../lib/aiEngineer.svelte";
  import { isNativeTauri } from "../../lib/api";
  import { applyOutputSink, audioDevices } from "../../lib/audioDevices.svelte";
  import { config, saveConfig } from "../../lib/config.svelte";
  import { toasts } from "../../lib/toasts.svelte";
  import { initials, nameHue } from "../../lib/voicePhoto";
  import VoicePhotoPicker from "./VoicePhotoPicker.svelte";
  import {
    analyzeTake,
    bytesToBase64,
    cleanProfileName,
    decodeAudioFile,
    encodeWav16,
    MAX_REF_S,
    normalizePeak,
    profileNameProblem,
    READING_SCRIPTS,
    readingMatch,
    REF_RATE,
    resample,
    startTakeRecording,
    takeSegment,
    takeUrl,
    trimSilence,
    type Take,
    type TakeAnalysis,
    type TakeRecorder,
  } from "../../lib/voiceClone";

  let { open = $bindable(false) }: { open: boolean } = $props();

  const STEPS = ["Nombre", "Tu voz", "Comprobar", "Crear", "Probar"];
  const MAX_RECORD_S = 30;
  const TEST_PHRASES = [
    "Coche a tu izquierda.",
    "Box esta vuelta, cambiamos las cuatro ruedas.",
    "¡Vamos! Vuelta rápida, estás a dos décimas del líder.",
    "Bandera amarilla en el sector dos, cuidado.",
  ];

  let step = $state(0);
  let name = $state("");
  let consent = $state(false);
  /** Picture chosen for the character (JPEG base64), saved with the voice. */
  let photo = $state("");
  let photoOpen = $state(false);
  /** Name of the voice this assistant already made (it may be made again with a new take). */
  let createdName = $state("");

  let source = $state<"mic" | "file">("mic");
  let micId = $state("");
  let scriptIdx = $state(0);
  let countdown = $state(0);
  let recorder = $state<TakeRecorder | null>(null);
  let level = $state(0);
  let elapsed = $state(0);
  let take = $state<Take | null>(null);
  let fileName = $state("");
  let segStart = $state(0);
  let analysis = $state<TakeAnalysis | null>(null);
  let transcript = $state("");
  let heardMatch = $state<number | null>(null);
  let checking = $state(false);
  let error = $state("");

  let creating = $state(false);
  let createSteps = $state<{ label: string; done: boolean }[]>([]);
  let created = $state(false);
  let playing = $state(-1);
  let audioEl: HTMLAudioElement | null = null;
  let playUrl = "";

  const installed = $derived(!!aiEngineer.qwen3Status?.venvFound);
  const whisper = $derived(!!aiEngineer.qwen3Status?.whisperFound);
  const existing = $derived((aiEngineer.qwen3Status?.profiles ?? []).map((p) => p.name).filter((n) => n !== createdName));
  const nameProblem = $derived(profileNameProblem(name, existing));
  const cleanName = $derived(cleanProfileName(name));
  const totalS = $derived(take ? take.samples.length / take.sampleRate : 0);
  const script = $derived(READING_SCRIPTS[scriptIdx]);

  $effect(() => {
    if (!open) return;
    step = 0;
    name = "";
    photo = "";
    consent = false;
    createdName = "";
    take = null;
    analysis = null;
    transcript = "";
    created = false;
    error = "";
    micId = config.value.general.audioInputId ?? "";
    void audioDevices.refresh(false);
    void aiEngineer.refreshQwen3Voices();
  });

  function close() {
    recorder?.cancel();
    recorder = null;
    stopPlayback();
    open = false;
  }

  // ----- step 2: the voice ---------------------------------------------------------------------
  async function record() {
    error = "";
    take = null;
    analysis = null;
    for (countdown = 3; countdown > 0; countdown--) await new Promise((r) => setTimeout(r, 1000));
    try {
      recorder = await startTakeRecording(micId, (l) => (level = l));
    } catch (e) {
      error = `No se pudo abrir el micrófono: ${String(e)}`;
      return;
    }
    elapsed = 0;
    const tick = setInterval(() => {
      if (!recorder) return clearInterval(tick);
      elapsed = recorder.elapsed();
      if (elapsed >= MAX_RECORD_S) void finishRecording();
    }, 200);
  }

  async function finishRecording() {
    const r = recorder;
    if (!r) return;
    recorder = null;
    const t = await r.stop();
    take = t;
    segStart = 0;
    transcript = script;
    heardMatch = null;
    step = 2;
    void check();
  }

  async function pickFile(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    (e.currentTarget as HTMLInputElement).value = "";
    if (!file) return;
    error = "";
    try {
      take = await decodeAudioFile(await file.arrayBuffer());
      fileName = file.name;
      segStart = 0;
      transcript = "";
      heardMatch = null;
      analysis = null;
    } catch {
      take = null;
      error = "No se pudo leer ese archivo. Prueba con un WAV o MP3.";
    }
  }

  /** The part of the take that becomes the voice (files: up to 25 s from the chosen second). */
  function chosen(): Take | null {
    if (!take) return null;
    const seg = source === "file" ? takeSegment(take.samples, take.sampleRate, segStart, MAX_REF_S) : take.samples;
    return { samples: seg, sampleRate: take.sampleRate };
  }

  // ----- step 3: check -------------------------------------------------------------------------
  /** What Whisper hears in the chosen part of the take ("" when it cannot). */
  async function hear(): Promise<string> {
    const t = chosen();
    if (!t || !whisper || !isNativeTauri()) return "";
    checking = true;
    try {
      const pcm16k = await resample(trimSilence(t.samples, t.sampleRate), t.sampleRate, 16000);
      const heard = await invoke<string>("listen_voice_command", {
        sttModel: config.value.general.sttModel ?? "base",
        timeoutSecs: 12,
        wavBase64: bytesToBase64(encodeWav16(pcm16k, 16000)),
      });
      return (heard || "").trim();
    } catch {
      return ""; // Whisper is a help, not a requirement: the text can be typed
    } finally {
      checking = false;
    }
  }

  async function check() {
    const t = chosen();
    if (!t) return;
    analysis = analyzeTake(t.samples, t.sampleRate);
    // A recording: the text is the one on screen, Whisper only checks it was read whole.
    // An own audio: the driver writes what it says (they know it best); Whisper only suggests.
    if (source === "mic" && analysis.blocking.length === 0) {
      const heard = await hear();
      if (heard) heardMatch = readingMatch(script, heard);
    }
  }

  async function suggestTranscript() {
    const heard = await hear();
    if (heard) transcript = heard;
    else error = "No se pudo sacar el texto automáticamente: escríbelo tú.";
  }

  // ----- step 4: create ------------------------------------------------------------------------
  async function create() {
    const t = chosen();
    if (!t || creating) return;
    creating = true;
    created = false;
    error = "";
    createSteps = [
      { label: "Limpiar la grabación", done: false },
      { label: "Guardar la voz", done: false },
      { label: "Preparar la voz en ApexPit", done: false },
    ];
    try {
      let s = trimSilence(t.samples, t.sampleRate);
      s = takeSegment(s, t.sampleRate, 0, MAX_REF_S);
      s = normalizePeak(s);
      s = await resample(s, t.sampleRate, REF_RATE);
      createSteps[0].done = true;
      await invoke("write_qwen3_voice_bundle", {
        profileName: cleanName,
        audioFile: "ref.wav",
        audioBase64: bytesToBase64(encodeWav16(s, REF_RATE)),
        refText: transcript.trim(),
        cachePack: null,
      });
      createdName = cleanName;
      if (photo) await invoke("set_qwen3_voice_photo", { profileName: cleanName, imageBase64: photo });
      createSteps[1].done = true;
      // Starting the server, or asking a running one to reload, prepares the new voice.
      await aiEngineer.startQwen3Server();
      const until = Date.now() + 120_000;
      for (;;) {
        const st = await aiEngineer.refreshQwen3Voices();
        if (st?.profiles.some((p) => p.name === cleanName && p.preloaded)) break;
        if (st?.error && !st.serverLoading && !st.serverRunning) throw new Error(st.error);
        if (Date.now() > until) throw new Error("ApexPit tarda demasiado en preparar la voz.");
        await new Promise((r) => setTimeout(r, 1500));
      }
      createSteps[2].done = true;
      created = true;
      step = 4;
    } catch (e) {
      error = String(e).replace(/^Error:\s*/, "");
    } finally {
      creating = false;
    }
  }

  // ----- step 5: try it ------------------------------------------------------------------------
  function stopPlayback() {
    audioEl?.pause();
    audioEl = null;
    if (playUrl) URL.revokeObjectURL(playUrl);
    playUrl = "";
    playing = -1;
  }

  function playTake() {
    const t = chosen();
    if (!t) return;
    stopPlayback();
    playUrl = takeUrl(t.samples, t.sampleRate);
    audioEl = new Audio(playUrl);
    applyOutputSink(audioEl);
    playing = 100;
    audioEl.onended = stopPlayback;
    void audioEl.play();
  }

  async function playPhrase(i: number) {
    stopPlayback();
    playing = i;
    try {
      const url = await invoke<string>("synthesize_qwen3_tts", {
        text: TEST_PHRASES[i],
        profile: createdName,
        endpoint: config.value.aiEngineer?.qwen3Endpoint?.trim() || "http://127.0.0.1:18421",
      });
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
    ai.voiceEngine = "qwen3";
    ai.qwen3Profile = createdName;
    saveConfig();
    toasts.push(`Voz «${createdName}» lista`, { desc: "El ingeniero ya habla con ella.", kind: "success" });
    close();
  }

  // ----- navigation ----------------------------------------------------------------------------
  const canNext = $derived(
    step === 0
      ? installed && consent && !nameProblem
      : step === 1
        ? !!take && !recorder && countdown === 0 && (source === "mic" || totalS > 0)
        : step === 2
          ? !!analysis && analysis.blocking.length === 0 && transcript.trim().length > 0 && !checking
          : step === 3
            ? created
            : false,
  );

  function next() {
    if (!canNext) return;
    stopPlayback();
    error = "";
    if (step === 1) {
      step = 2;
      void check();
    } else if (step === 2) {
      step = 3;
      void create();
    } else step += 1;
  }

  function back() {
    stopPlayback();
    error = "";
    if (step === 4 || step === 3) step = 1;
    else step = Math.max(0, step - 1);
  }

  const card = "rounded-xl border border-white/10 bg-black/35 p-4";
  const tab = (on: boolean) => [
    "flex-1 rounded-lg border px-3 py-2 text-xs font-bold transition-colors cursor-pointer",
    on ? "border-accent bg-accent/20 text-white" : "border-white/10 bg-white/5 text-white/60 hover:text-white",
  ];
</script>

{#if open}
  <div class="fixed inset-0 z-[86] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md">
    <div class="flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-accent/45 bg-[#0b1320] shadow-2xl">
      <div class="flex items-center justify-between border-b border-white/10 bg-black/40 px-5 py-4">
        <div>
          <div class="font-display text-base font-black text-white">🎙️ Crear personaje con tu voz</div>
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
            Con unos 15 segundos de voz, ApexPit crea un ingeniero que habla como esa persona. Solo necesitas un micrófono y un sitio
            tranquilo, o un audio que ya tengas.
          </p>
          {#if !installed}
            <div class="mt-4 rounded-xl border border-amber-400/40 bg-amber-500/10 p-4 text-xs">
              <div class="font-bold text-amber-200">Primero hay que instalar ApexPit, el motor de voz.</div>
              <button
                type="button"
                class="btn btn-primary mt-2 px-3 py-1.5 text-xs"
                disabled={aiEngineer.qwen3Installing}
                onclick={() => aiEngineer.installMdtQwen()}
              >
                {aiEngineer.qwen3Installing ? `Instalando (${aiEngineer.qwen3InstallPercent}%)...` : "⬇️ Instalar ApexPit"}
              </button>
              {#if aiEngineer.qwen3InstallMessage}<div class="mt-1 text-white/60">{aiEngineer.qwen3InstallMessage}</div>{/if}
            </div>
          {/if}
          <div class="mt-4 flex items-end gap-4">
            <button
              type="button"
              class="group relative shrink-0 cursor-pointer"
              title="Elegir foto (opcional)"
              onclick={() => (photoOpen = true)}
            >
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
              <input class="field py-2 text-sm" maxlength="40" placeholder="Por ejemplo: Ingeniero Pepe" bind:value={name} />
              <span class="text-[11px] normal-case text-white/45">Pulsa el círculo para ponerle una foto (opcional).</span>
            </label>
          </div>
          {#if name && nameProblem}<div class="mt-1 text-xs text-amber-300">{nameProblem}</div>{/if}
          <label class="mt-4 flex items-start gap-2 text-xs text-white/75 cursor-pointer">
            <input type="checkbox" class="mt-0.5" bind:checked={consent} />
            <span>La voz es mía, o la persona que habla me ha dado permiso para usarla.</span>
          </label>
        {:else if step === 1}
          <h3 class="font-display text-lg font-black text-white">La voz de «{cleanName}»</h3>
          <div class="mt-3 flex gap-2">
            <button type="button" class={tab(source === "mic")} disabled={!!recorder || countdown > 0} onclick={() => ((source = "mic"), (take = null))}
              >🎤 Grabarla ahora</button
            >
            <button type="button" class={tab(source === "file")} disabled={!!recorder || countdown > 0} onclick={() => ((source = "file"), (take = null))}
              >📁 Usar un audio que tengo</button
            >
          </div>

          {#if source === "mic"}
            <label class="mt-4 flex flex-col gap-1 text-xs">
              <span class="font-semibold text-white/60 uppercase">Micrófono</span>
              <select class="field py-1.5 text-xs" bind:value={micId} disabled={!!recorder || countdown > 0}>
                <option value="">Predeterminado de Windows</option>
                {#each audioDevices.inputs as dev (dev.deviceId)}
                  <option value={dev.deviceId}>{dev.label}</option>
                {/each}
              </select>
            </label>
            <div class={[card, "mt-3"]}>
              <div class="flex items-center justify-between text-[11px] text-white/50">
                <span>Lee este texto en voz alta, tranquilo y con tu tono de radio:</span>
                <button
                  type="button"
                  class="underline hover:text-white cursor-pointer"
                  disabled={!!recorder || countdown > 0}
                  onclick={() => (scriptIdx = (scriptIdx + 1) % READING_SCRIPTS.length)}>Otro texto</button
                >
              </div>
              <p class="mt-2 text-base leading-relaxed text-white">{script}</p>
            </div>
            <div class="mt-4 flex items-center gap-3">
              {#if countdown > 0}
                <div class="font-display text-3xl font-black text-accent">{countdown}</div>
                <div class="text-xs text-white/60">Prepárate…</div>
              {:else if recorder}
                <button type="button" class="btn bg-red-500 px-4 py-2 text-sm font-black text-white hover:bg-red-400 cursor-pointer" onclick={finishRecording}
                  >■ Terminar</button
                >
                <div class="flex-1">
                  <div class="h-2 overflow-hidden rounded-full bg-white/10">
                    <div class={["h-full transition-all", level > 0.95 ? "bg-red-500" : "bg-emerald-400"]} style="width: {Math.round(level * 100)}%"></div>
                  </div>
                  <div class="mt-1 text-[11px] text-white/55">🔴 Grabando {elapsed.toFixed(0)} s (máximo {MAX_RECORD_S})</div>
                </div>
              {:else}
                <button type="button" class="btn btn-primary px-4 py-2 text-sm font-black" onclick={record}
                  >{take ? "● Grabar otra vez" : "● Empezar a grabar"}</button
                >
                {#if take}<span class="text-xs text-emerald-300">✓ Grabación lista ({totalS.toFixed(0)} s). Pulsa «Siguiente».</span>{/if}
              {/if}
            </div>
          {:else}
            <div class={[card, "mt-4"]}>
              <p class="text-xs text-white/60">
                Un audio de una sola persona hablando, sin música ni otras voces. Sirven WAV, MP3, OGG, FLAC o M4A. Se usan como mucho
                {MAX_REF_S} segundos.
              </p>
              <label class="btn btn-primary mt-3 inline-block px-4 py-2 text-xs font-bold cursor-pointer">
                📁 Elegir archivo
                <input type="file" accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a" class="hidden" onchange={pickFile} />
              </label>
              {#if take}
                <div class="mt-3 text-xs text-emerald-300">✓ {fileName} ({totalS.toFixed(0)} s)</div>
                {#if totalS > MAX_REF_S}
                  <label class="mt-3 flex flex-col gap-1 text-xs">
                    <span class="text-white/60">Es largo: elige desde qué segundo usarlo ({segStart.toFixed(0)} s a {(segStart + MAX_REF_S).toFixed(0)} s)</span>
                    <input type="range" min="0" max={Math.max(0, totalS - MAX_REF_S)} step="1" bind:value={segStart} />
                  </label>
                {/if}
                <button type="button" class="btn mt-3 px-3 py-1.5 text-xs" onclick={() => (playing === 100 ? stopPlayback() : playTake())}
                  >{playing === 100 ? "⏹ Parar" : "▶ Escuchar"}</button
                >
              {/if}
            </div>
          {/if}
        {:else if step === 2}
          <h3 class="font-display text-lg font-black text-white">¿Ha quedado bien?</h3>
          {#if analysis}
            <div class={[card, "mt-3 space-y-1.5 text-xs"]}>
              {#each analysis.blocking as b (b)}<div class="text-red-300">✗ {b}</div>{/each}
              {#each analysis.warnings as w (w)}<div class="text-amber-300">⚠ {w}</div>{/each}
              {#if analysis.blocking.length === 0 && analysis.warnings.length === 0}
                <div class="text-emerald-300">✓ Se oye bien: buena duración ({analysis.speechS.toFixed(0)} s de voz), volumen correcto y poco ruido.</div>
              {/if}
              {#if source === "mic" && heardMatch !== null && analysis.blocking.length === 0}
                {#if heardMatch >= 0.6}
                  <div class="text-emerald-300">✓ Se entiende el texto leído.</div>
                {:else}
                  <div class="text-amber-300">⚠ Parece que no se leyó todo el texto. Mejor grabar otra vez leyéndolo entero.</div>
                {/if}
              {/if}
              <div class="flex gap-2 pt-2">
                <button type="button" class="btn px-3 py-1.5 text-xs" onclick={() => (playing === 100 ? stopPlayback() : playTake())}
                  >{playing === 100 ? "⏹ Parar" : "▶ Escuchar"}</button
                >
                <button type="button" class="btn px-3 py-1.5 text-xs" onclick={back}>↺ {source === "mic" ? "Grabar otra vez" : "Elegir otro audio"}</button>
              </div>
            </div>
          {/if}
          <label class="mt-4 flex flex-col gap-1 text-xs">
            <span class="font-semibold text-white/60 uppercase">Lo que se dice en el audio</span>
            {#if source === "file"}
              <span class="text-[11px] normal-case text-white/55">
                Escucha el audio y escribe <b>exactamente</b> lo que se dice, palabra por palabra. Cuanto más exacto, más se parece la voz.
              </span>
            {/if}
            <textarea class="field min-h-[84px] py-2 text-xs leading-relaxed" bind:value={transcript} placeholder="Escribe exactamente lo que se dice"></textarea>
          </label>
          {#if source === "file" && whisper}
            <div class="mt-2 flex flex-wrap items-center gap-2">
              {#if whisper}
                <button type="button" class="btn px-3 py-1.5 text-xs" disabled={checking} onclick={suggestTranscript}
                  >{checking ? "Escuchando…" : "✨ Sugerir texto"}</button
                >
              {/if}
            </div>
          {/if}
          <div class="mt-1 text-[11px] text-white/45">
            {#if checking && source === "mic"}
              Escuchando la grabación para comprobarla…
            {:else if source === "file" && whisper}
              «Sugerir texto» lo rellena solo, pero revísalo: puede equivocarse con nombres o palabras raras.
            {:else if source === "mic"}
              Es el texto que has leído. Si te has saltado o cambiado algo, corrígelo aquí.
            {/if}
          </div>
        {:else if step === 3}
          <h3 class="font-display text-lg font-black text-white">Creando a «{cleanName}»</h3>
          <div class={[card, "mt-3 space-y-2 text-xs"]}>
            {#each createSteps as s, i (s.label)}
              <div class={s.done ? "text-emerald-300" : creating && (i === 0 || createSteps[i - 1].done) ? "text-white" : "text-white/40"}>
                {s.done ? "✓" : creating && (i === 0 || createSteps[i - 1].done) ? "⏳" : "·"}
                {s.label}
              </div>
            {/each}
          </div>
          <p class="mt-2 text-[11px] text-white/45">La primera vez ApexPit tarda unos segundos en preparar una voz nueva.</p>
          {#if error && !creating}
            <button type="button" class="btn btn-primary mt-3 px-3 py-1.5 text-xs" onclick={create}>Reintentar</button>
          {/if}
        {:else}
          <div class="flex items-center gap-3">
            {#if photo}<img src={`data:image/jpeg;base64,${photo}`} alt="" class="h-12 w-12 rounded-full object-cover" />{/if}
            <h3 class="font-display text-lg font-black text-white">¡«{createdName}» ya habla!</h3>
          </div>
          <p class="mt-1 text-xs text-white/60">Escucha cómo suena. Si no te convence, vuelve atrás y graba otra vez.</p>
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
          disabled={step === 0 || creating || !!recorder || countdown > 0}
          class="rounded-lg border border-white/15 bg-white/10 px-4 py-1.5 text-xs font-bold text-white disabled:opacity-30 cursor-pointer"
          onclick={back}>← Anterior</button
        >
        {#if step < 4}
          <button
            type="button"
            disabled={!canNext}
            class="rounded-lg bg-accent px-5 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-30 cursor-pointer"
            onclick={next}>{step === 2 ? "Crear la voz →" : "Siguiente →"}</button
          >
        {:else}
          <button type="button" class="rounded-lg border border-white/15 px-5 py-1.5 text-xs font-bold text-white cursor-pointer" onclick={close}
            >Terminar</button
          >
        {/if}
      </div>
    </div>
  </div>
{/if}

<VoicePhotoPicker bind:open={photoOpen} title="Foto del personaje" canRemove={!!photo} onpick={(b64) => {
    photo = b64 ?? "";
  }} />
