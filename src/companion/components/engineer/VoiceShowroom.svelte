<script lang="ts">
  // ApexPit voices as a floating showroom: the voices stand in a 3D carousel, the one in the
  // middle floats and its details and buttons sit below it. Click a side card (or the arrows,
  // the dots, ← →, or drag) to bring it to the middle; click the middle one to use it.
  // «Escuchar voz» plays the clip of a base voice (baseVoices.ts) with its own audio, and
  // ApexPit's sample phrase for the user's own voices. The last card creates a new voice.
  import { invoke } from "@tauri-apps/api/core";
  import { onMount } from "svelte";
  import { fade, fly } from "svelte/transition";
  import { cubicOut } from "svelte/easing";
  import { aiEngineer, type Qwen3VoiceProfile } from "../../../lib/aiEngineer.svelte";
  import { applyOutputSink } from "../../../lib/audioDevices.svelte";
  import { baseVoiceFor, displayName, showroomOrder } from "../../../lib/baseVoices";
  import { config, saveConfig } from "../../../lib/config.svelte";
  import { initials, nameHue } from "../../../lib/voicePhoto";
  import Toggle from "../Toggle.svelte";
  import VoiceCloneWizard from "../VoiceCloneWizard.svelte";
  import VoicePhotoPicker from "../VoicePhotoPicker.svelte";

  const SAMPLE = "Radio check, te recibo alto y claro. Vamos a por una buena carrera.";
  const CREATE = "__create__";

  let showWizard = $state(false);
  let photoOpen = $state(false);
  let photoFor = $state("");
  let confirmDelete = $state(false);
  let playing = $state("");
  let loadingVoice = $state("");
  let error = $state("");
  let packMsg = $state("");
  let packBusy = $state(false);
  let idx = $state(0);
  let audioEl: HTMLAudioElement | null = null;
  const videoEls: Record<string, HTMLVideoElement | undefined> = $state({});

  const ai = $derived(config.value.aiEngineer!);
  const st = $derived(aiEngineer.qwen3Status);
  const installed = $derived(!!st?.venvFound);
  const ready = $derived(!!st?.serverReady);
  const starting = $derived(aiEngineer.qwen3Busy || (!!st?.serverLoading && !ready));
  const running = $derived(!!st?.serverRunning);
  const selected = $derived(ai.qwen3Profile ?? "");
  const endpoint = $derived(ai.qwen3Endpoint?.trim() || "http://127.0.0.1:18421");

  interface Item {
    key: string;
    p?: Qwen3VoiceProfile;
    name: string;
    role: string;
    tagline: string;
    photo?: string | null;
    video?: string;
    accent: string;
    base: boolean;
  }

  const items = $derived.by<Item[]>(() => {
    const list = [...(st?.profiles ?? [])].sort((a, b) => showroomOrder(a.name, b.name));
    const out: Item[] = list.map((p) => {
      const b = baseVoiceFor(p.name);
      const hue = nameHue(p.name);
      return {
        key: p.name,
        p,
        name: displayName(p.name),
        role: b?.role ?? "Voz personalizada",
        tagline: b?.tagline ?? "Creada por ti con ApexPit.",
        photo: b?.photo ?? p.photo,
        video: b?.video,
        accent: b?.accent ?? `hsl(${hue} 85% 58%)`,
        base: !!b,
      };
    });
    out.push({
      key: CREATE,
      name: "Nuevo personaje",
      role: "Clona una voz",
      tagline: "Graba tu voz o usa un audio: te guiamos paso a paso en menos de un minuto.",
      accent: "var(--color-accent)",
      base: false,
    });
    return out;
  });

  const cur = $derived(items[Math.min(idx, items.length - 1)]);

  // Start on the voice in use; keep the focus on a sane card when the list changes.
  let placed = false;
  $effect(() => {
    const n = items.length;
    if (!placed && st?.profiles) {
      const i = items.findIndex((it) => it.key === selected);
      if (i >= 0) idx = i;
      placed = true;
    }
    if (idx > n - 1) idx = n - 1;
  });

  onMount(() => {
    void aiEngineer.refreshQwen3Voices();
    return stopPlayback;
  });

  function stopPlayback() {
    audioEl?.pause();
    audioEl = null;
    for (const v of Object.values(videoEls)) {
      if (v && !v.paused) {
        v.pause();
        v.currentTime = 0;
      }
    }
    playing = "";
    loadingVoice = "";
  }

  function go(i: number) {
    const n = items.length;
    const next = ((i % n) + n) % n;
    if (next === idx) return;
    stopPlayback();
    confirmDelete = false;
    idx = next;
  }

  async function use(it: Item) {
    if (!it.p?.hasAudio) return;
    ai.qwen3Profile = it.p.name;
    saveConfig();
    if (installed && !running && !aiEngineer.qwen3Busy) await aiEngineer.startQwen3Server();
  }

  function cardClick(i: number) {
    if (dragged) return;
    if (i !== idx) return go(i);
    const it = items[i];
    if (it.key === CREATE) showWizard = true;
    else void use(it);
  }

  async function listen(it: Item) {
    if (playing === it.key || loadingVoice === it.key) return stopPlayback();
    stopPlayback();
    error = "";
    const v = videoEls[it.key];
    if (it.video && v) {
      // The base voice's clip, with its own audio: no ApexPit needed.
      applyOutputSink(v as unknown as HTMLAudioElement);
      v.volume = Math.min(1, Math.max(0, ai.volume ?? 0.9));
      v.currentTime = 0;
      playing = it.key;
      try {
        await v.play();
      } catch (e) {
        playing = "";
        error = `No se pudo reproducir el vídeo: ${String(e)}`;
      }
      return;
    }
    if (!it.p) return;
    loadingVoice = it.key;
    try {
      const url = await invoke<string>("synthesize_qwen3_tts", { text: SAMPLE, profile: it.p.name, endpoint });
      if (loadingVoice !== it.key) return;
      loadingVoice = "";
      audioEl = new Audio(url);
      applyOutputSink(audioEl);
      audioEl.volume = Math.min(1, Math.max(0, ai.volume ?? 0.9));
      audioEl.onended = () => (playing = "");
      playing = it.key;
      await audioEl.play();
    } catch (e) {
      error = String(e);
      playing = "";
      loadingVoice = "";
    }
  }

  async function savePhoto(b64: string | null) {
    await invoke("set_qwen3_voice_photo", { profileName: photoFor, imageBase64: b64 });
    await aiEngineer.refreshQwen3Voices();
  }

  async function remove(it: Item) {
    if (!it.p || it.base) return;
    confirmDelete = false;
    error = "";
    try {
      await invoke("delete_qwen3_voice", { profileName: it.p.name });
      if (running) await aiEngineer.startQwen3Server();
      await aiEngineer.refreshQwen3Voices();
    } catch (e) {
      error = String(e);
    }
  }

  // ---- Drag / swipe on the stage ----
  let dragX: number | null = null;
  let dragged = $state(false);
  function onDown(e: PointerEvent) {
    dragX = e.clientX;
    dragged = false;
  }
  function onMove(e: PointerEvent) {
    if (dragX === null) return;
    const dx = e.clientX - dragX;
    if (Math.abs(dx) > 60) {
      dragged = true;
      go(idx + (dx < 0 ? 1 : -1));
      dragX = e.clientX;
    }
  }
  function onUp() {
    dragX = null;
    // Let the click that ends a drag be ignored, then accept clicks again.
    setTimeout(() => (dragged = false), 0);
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === "ArrowRight") (e.preventDefault(), go(idx + 1));
    else if (e.key === "ArrowLeft") (e.preventDefault(), go(idx - 1));
    else if (e.key === "Enter") cardClick(idx);
  }

  /** Place of card `i` around the middle one: slides sideways, turns and sinks back. */
  function pose(i: number) {
    const d = i - idx;
    const a = Math.abs(d);
    const s = Math.sign(d);
    const x = a === 0 ? 0 : s * (84 + (a - 1) * 58);
    const ry = -s * Math.min(a, 2) * 18;
    const z = -a * 150;
    const op = a === 0 ? 1 : a === 1 ? 0.9 : a === 2 ? 0.45 : 0;
    return `transform: translateX(${x}%) translateZ(${z}px) rotateY(${ry}deg); opacity:${op}; z-index:${20 - a}; pointer-events:${a > 2 ? "none" : "auto"}; --dim:${a === 0 ? 1 : 0.55};`;
  }

  async function exportPack() {
    packBusy = true;
    packMsg = "Empaquetando la voz y sus audios…";
    try {
      const { filename, json, cacheNote } = await aiEngineer.exportVoicePack();
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      packMsg = `✓ Exportado ${filename} (${(blob.size / 1048576).toFixed(1)} MB${cacheNote ? ` · ${cacheNote}` : ""})`;
    } catch (e) {
      packMsg = `⚠️ ${String(e)}`;
    } finally {
      packBusy = false;
    }
  }

  function importPack(ev: Event) {
    const input = ev.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    packMsg = "Importando la voz…";
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await aiEngineer.importPersonalityPack(String(reader.result || ""));
        packMsg = res.voiceImported
          ? `✓ Voz «${res.voiceImported}» importada y elegida` +
            (res.cachedPhrases > 0 ? ` · ${res.cachedPhrases} frases ya generadas` : "")
          : `✓ Importada la personalidad «${res.name}» (el archivo no traía voz)`;
        await aiEngineer.refreshQwen3Voices();
      } catch (e) {
        packMsg = `⚠️ ${String(e)}`;
      } finally {
        input.value = "";
      }
    };
    reader.readAsText(file);
  }

  function statusOf(it: Item): { text: string; tone: string } {
    const p = it.p;
    if (!p) return { text: "Asistente guiado", tone: "text-white/60" };
    if (!p.hasAudio) return { text: "Sin audio de referencia", tone: "text-red-300" };
    if (ready && p.preloaded) return { text: "Lista para hablar", tone: "text-emerald-300" };
    if (!p.hasTranscript) return { text: "Sin texto de referencia · se parece algo menos", tone: "text-amber-300" };
    if (ready) return { text: "Preparándose…", tone: "text-white/60" };
    return { text: "Lista (ApexPit apagado)", tone: "text-white/60" };
  }
</script>

<section class="showroom space-y-4" data-setting-row>
  <!-- Engine state: one action -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="flex items-center gap-3">
      <span
        class={[
          "relative flex h-2.5 w-2.5",
          ready ? "text-emerald-400" : starting ? "text-amber-400" : installed ? "text-white/30" : "text-amber-400",
        ]}
      >
        {#if ready || starting}<span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-current opacity-60"></span>{/if}
        <span class="relative inline-flex h-2.5 w-2.5 rounded-full bg-current"></span>
      </span>
      <div>
        <div class="font-display text-sm font-bold tracking-wide text-fg">ApexPit · Servidor de voz</div>
        <div class="text-[11px] text-muted">
          {#if !installed}
            Hace falta instalar el motor de voz (1,1 GB · cualquier tarjeta gráfica).
          {:else if starting}
            Encendiendo y preparando las voces…
          {:else if ready}
            Encendido{st?.gpu ? ` · ${st.gpu}` : ""}
          {:else}
            Apagado · se enciende solo al elegir una voz.
          {/if}
        </div>
      </div>
    </div>
    <div class="flex items-center gap-2">
      {#if !installed}
        <button type="button" class="sr-btn sr-btn-primary" disabled={aiEngineer.qwen3Installing} onclick={() => aiEngineer.installMdtQwen()}>
          {aiEngineer.qwen3Installing ? `Instalando ${aiEngineer.qwen3InstallPercent}%…` : "Instalar ApexPit"}
        </button>
      {:else if running || starting}
        <button type="button" class="sr-btn" disabled={starting} onclick={() => aiEngineer.stopQwen3Server()}>Apagar</button>
      {:else}
        <button type="button" class="sr-btn sr-btn-primary" onclick={() => aiEngineer.startQwen3Server()}>Encender</button>
      {/if}
    </div>
  </div>

  {#if aiEngineer.qwen3Installing || (aiEngineer.qwen3InstallMessage && !installed)}
    <div class="space-y-1.5 rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs" transition:fade>
      <div class="flex items-center justify-between text-white/80">
        <span>{aiEngineer.qwen3InstallMessage}</span>
        <span class="font-mono font-bold">{aiEngineer.qwen3InstallPercent}%</span>
      </div>
      <div class="h-1 w-full overflow-hidden rounded-full bg-white/10">
        <div class="h-full bg-accent transition-all duration-300" style:width="{aiEngineer.qwen3InstallPercent}%"></div>
      </div>
    </div>
  {/if}
  {#if st?.error && !starting}
    <div class="rounded-xl border border-red-500/30 bg-red-950/30 px-3 py-2 text-[11px] text-red-200" transition:fade>{st.error}</div>
  {/if}

  <!-- The stage -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    class="stage"
    style="--glow:{cur?.accent ?? 'var(--color-accent)'}"
    role="listbox"
    aria-label="Voces del ingeniero"
    tabindex="0"
    onkeydown={onKey}
    onpointerdown={onDown}
    onpointermove={onMove}
    onpointerup={onUp}
    onpointerleave={onUp}
  >
    <div class="halo"></div>
    <div class="floor"></div>

    <div class="track">
      {#each items as it, i (it.key)}
        {@const isCur = i === idx}
        {@const inUse = it.key === selected}
        <div class="slot" style={pose(i)}>
          <div
            class={["card3d", isCur && "is-cur", inUse && "in-use", it.key === CREATE && "is-create"]}
            style="--acc:{it.accent}"
            role="option"
            aria-selected={isCur}
            tabindex="-1"
            onclick={() => cardClick(i)}
            onkeydown={() => {}}
          >
            {#if it.key === CREATE}
              <div class="create-inner">
                <div class="plus">＋</div>
                <div class="font-display text-lg font-bold text-fg">Crear personaje</div>
                <div class="px-4 text-center text-[11px] text-white/55">con tu voz o con un audio</div>
              </div>
            {:else}
              {#if it.photo}
                <img src={it.photo} alt={it.name} class="media" draggable="false" />
              {:else}
                <div
                  class="media flex items-center justify-center font-display text-6xl font-black text-white/90"
                  style="background: radial-gradient(120% 90% at 30% 20%, hsl({nameHue(it.key)} 75% 50%), hsl({(nameHue(it.key) + 50) % 360} 70% 14%))"
                >
                  {initials(it.name)}
                </div>
              {/if}
              {#if it.video}
                <video
                  bind:this={videoEls[it.key]}
                  src={it.video}
                  class={["media video", playing === it.key && "on"]}
                  preload="metadata"
                  playsinline
                  onended={() => (playing = "")}
                ></video>
              {/if}
              <div class="shade"></div>
              {#if inUse}
                <div class="badge">EN USO</div>
              {/if}
              {#if playing === it.key || loadingVoice === it.key}
                <div class="eq" class:loading={loadingVoice === it.key} transition:fade={{ duration: 150 }}>
                  <span></span><span></span><span></span><span></span><span></span>
                </div>
              {/if}
              <div class="label">
                <div class="font-display text-xl font-bold leading-none text-white">{it.name}</div>
                <div class="mt-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-white/60">{it.role}</div>
              </div>
            {/if}
            <div class="sheen"></div>
          </div>
        </div>
      {/each}
    </div>

    <button type="button" class="nav-arrow left" aria-label="Anterior" onclick={() => go(idx - 1)}>‹</button>
    <button type="button" class="nav-arrow right" aria-label="Siguiente" onclick={() => go(idx + 1)}>›</button>
  </div>

  <!-- Dots -->
  <div class="flex flex-wrap items-center justify-center gap-1.5">
    {#each items as it, i (it.key)}
      <button
        type="button"
        class={["dot", i === idx && "on", it.key === selected && "sel"]}
        aria-label={it.name}
        title={it.name}
        onclick={() => go(i)}
      ></button>
    {/each}
  </div>

  <!-- Details and actions of the card in the middle -->
  {#if cur}
    {#key cur.key}
      <div class="info" in:fly={{ y: 14, duration: 380, easing: cubicOut }}>
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <h3 class="font-display text-2xl font-bold leading-none text-fg">{cur.name}</h3>
            {#if cur.key !== CREATE}
              <span class={["chip", cur.base ? "chip-base" : "chip-own"]}>{cur.base ? "Voz base" : "Tu voz"}</span>
            {/if}
          </div>
          <p class="mt-1.5 max-w-md text-xs text-muted">{cur.tagline}</p>
          {#if cur.p}
            {@const s = statusOf(cur)}
            <p class={["mt-1.5 text-[11px] font-semibold", s.tone]}>{s.text}</p>
          {/if}
        </div>

        <div class="flex flex-wrap items-center gap-2">
          {#if cur.key === CREATE}
            <button type="button" class="sr-btn sr-btn-primary" onclick={() => (showWizard = true)}>Empezar</button>
          {:else if confirmDelete}
            <span class="text-xs text-white/70">¿Borrar «{cur.name}» y sus frases?</span>
            <button type="button" class="sr-btn sr-btn-danger" onclick={() => remove(cur)}>Borrar</button>
            <button type="button" class="sr-btn" onclick={() => (confirmDelete = false)}>Cancelar</button>
          {:else}
            <button
              type="button"
              class="sr-btn"
              disabled={!cur.video && (!ready || !cur.p?.hasAudio)}
              title={!cur.video && !ready ? "Enciende ApexPit para escuchar esta voz" : "Escuchar voz"}
              onclick={() => listen(cur)}
            >
              {#if playing === cur.key}■ Parar{:else if loadingVoice === cur.key}Generando…{:else}▶ Escuchar voz{/if}
            </button>
            {#if cur.key === selected}
              <span class="sr-btn sr-btn-on">✓ En uso</span>
            {:else}
              <button type="button" class="sr-btn sr-btn-primary" disabled={!cur.p?.hasAudio} onclick={() => use(cur)}>Usar esta voz</button>
            {/if}
            {#if !cur.base}
              <button
                type="button"
                class="sr-icon"
                title="Cambiar foto"
                aria-label="Cambiar foto"
                onclick={() => ((photoFor = cur.key), (photoOpen = true))}
              >
                <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="1.8"
                  ><path d="M4 8h3l2-3h6l2 3h3v11H4z" stroke-linejoin="round" /><circle cx="12" cy="13" r="3.5" /></svg
                >
              </button>
              <button type="button" class="sr-icon danger" title="Borrar voz" aria-label="Borrar voz" onclick={() => (confirmDelete = true)}>
                <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="1.8"
                  ><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" stroke-linejoin="round" /></svg
                >
              </button>
            {/if}
          {/if}
        </div>
      </div>
    {/key}
  {/if}

  {#if error}<div class="rounded-xl border border-red-500/30 bg-red-950/30 px-3 py-2 text-[11px] text-red-200" transition:fade>{error}</div>{/if}

  <!-- Everything else -->
  <details class="adv">
    <summary>Opciones avanzadas de la voz</summary>
    <div class="mt-3 space-y-3">
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="sr-btn"
          disabled={!ready || aiEngineer.prewarming}
          onclick={() => aiEngineer.prewarmPersonalityCache()}
          title="Genera ya todas las frases fijas de la personalidad, para que en pista suenen al instante"
        >
          {aiEngineer.prewarming ? "Preparando frases…" : "Preparar frases de la personalidad"}
        </button>
        <button type="button" class="sr-btn" disabled={aiEngineer.prewarming} onclick={() => aiEngineer.clearVoiceCache()}>Borrar frases guardadas</button>
        <button type="button" class="sr-btn" disabled={packBusy || aiEngineer.prewarming} onclick={exportPack}>Exportar voz</button>
        <label class="sr-btn cursor-pointer">
          Importar voz
          <input type="file" accept=".json,.mdtvoice.json" class="hidden" onchange={importPack} />
        </label>
        <span class="ml-auto font-mono text-[11px] text-muted">
          {st?.cacheFiles ?? 0} frases guardadas · {((st?.cacheBytes ?? 0) / 1048576).toFixed(1)} MB
        </span>
      </div>
      {#if packMsg}<p class="text-xs font-semibold text-fg">{packMsg}</p>{/if}

      {#if aiEngineer.prewarming}
        {@const pct = aiEngineer.prewarmTotal > 0 ? Math.round((aiEngineer.prewarmDone / aiEngineer.prewarmTotal) * 100) : 0}
        <div class="space-y-1.5 rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-xs">
          <div class="flex items-center justify-between gap-2 text-white/80">
            <span>Preparando frases · {aiEngineer.prewarmDone}/{aiEngineer.prewarmTotal} ({pct}%)</span>
            <button type="button" class="sr-btn sr-btn-danger" onclick={() => aiEngineer.cancelPrewarm()}>Cancelar</button>
          </div>
          <div class="h-1 w-full overflow-hidden rounded-full bg-white/10">
            <div class="h-full bg-accent transition-all duration-300" style:width="{pct}%"></div>
          </div>
        </div>
      {/if}

      <div class="grid gap-2 sm:grid-cols-2">
        <div class="opt-row">
          <div>
            <div class="text-xs font-semibold text-fg">Hablar mientras genera</div>
            <div class="text-[11px] text-muted">Empieza a hablar enseguida en vez de esperar a la frase entera.</div>
          </div>
          <Toggle
            checked={ai.qwen3Streaming ?? true}
            label="Hablar mientras genera"
            onchange={(v) => {
              ai.qwen3Streaming = v;
              saveConfig();
            }}
          />
        </div>
        <div class="opt-row">
          <div>
            <div class="text-xs font-semibold text-fg">ApexPit se enciende solo</div>
            <div class="text-[11px] text-muted">
              Con el ingeniero activado, la voz arranca al abrir MDT-HUD y al encender el ingeniero.
            </div>
          </div>
        </div>
      </div>
    </div>
  </details>
</section>

<VoiceCloneWizard bind:open={showWizard} />
<VoicePhotoPicker bind:open={photoOpen} title={`Foto de «${displayName(photoFor)}»`} canRemove onpick={savePhoto} />

<style>
  .stage {
    position: relative;
    height: 380px;
    perspective: 1400px;
    outline: none;
    touch-action: pan-y;
    user-select: none;
    overflow: hidden;
    border-radius: 1.5rem;
    background:
      radial-gradient(60% 55% at 50% 38%, color-mix(in srgb, var(--glow) 16%, transparent), transparent 70%),
      linear-gradient(180deg, rgb(255 255 255 / 0.025), rgb(0 0 0 / 0.25));
    border: 1px solid rgb(255 255 255 / 0.06);
    transition: background 0.8s ease;
  }
  .stage:focus-visible {
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--glow) 60%, transparent);
  }
  .halo {
    position: absolute;
    left: 50%;
    top: 46%;
    width: 340px;
    height: 340px;
    translate: -50% -50%;
    border-radius: 9999px;
    background: var(--glow);
    filter: blur(90px);
    opacity: 0.22;
    transition: background 0.8s ease;
    pointer-events: none;
  }
  .floor {
    position: absolute;
    left: 50%;
    bottom: 26px;
    width: 230px;
    height: 26px;
    translate: -50% 0;
    border-radius: 50%;
    background: radial-gradient(closest-side, rgb(0 0 0 / 0.65), transparent);
    animation: shadow-breathe 6s ease-in-out infinite;
    pointer-events: none;
  }
  .track {
    position: absolute;
    inset: 0;
    transform-style: preserve-3d;
  }
  .slot {
    position: absolute;
    left: 50%;
    top: 26px;
    width: 236px;
    margin-left: -118px;
    aspect-ratio: 3 / 4;
    transform-style: preserve-3d;
    transition:
      transform 0.7s cubic-bezier(0.22, 1, 0.36, 1),
      opacity 0.6s ease;
  }
  .card3d {
    position: relative;
    width: 100%;
    height: 100%;
    border-radius: 1.4rem;
    overflow: hidden;
    cursor: pointer;
    background: #111;
    border: 1px solid rgb(255 255 255 / 0.1);
    box-shadow: 0 24px 50px -18px rgb(0 0 0 / 0.85);
    filter: brightness(var(--dim)) saturate(calc(0.6 + var(--dim) * 0.4));
    transition:
      filter 0.6s ease,
      box-shadow 0.6s ease,
      border-color 0.6s ease;
  }
  .card3d.is-cur {
    animation: float 6s ease-in-out infinite;
    border-color: color-mix(in srgb, var(--acc) 55%, transparent);
    box-shadow:
      0 30px 60px -20px rgb(0 0 0 / 0.9),
      0 0 0 1px color-mix(in srgb, var(--acc) 30%, transparent),
      0 0 48px -6px color-mix(in srgb, var(--acc) 55%, transparent);
  }
  .card3d.in-use::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 2px var(--acc);
    pointer-events: none;
  }
  .media {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center 18%;
    pointer-events: none;
  }
  .video {
    opacity: 0;
    transition: opacity 0.45s ease;
  }
  .video.on {
    opacity: 1;
  }
  .shade {
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, transparent 52%, rgb(0 0 0 / 0.82) 100%);
    pointer-events: none;
  }
  .label {
    position: absolute;
    left: 16px;
    right: 16px;
    bottom: 14px;
  }
  .badge {
    position: absolute;
    top: 12px;
    left: 12px;
    padding: 3px 9px;
    border-radius: 9999px;
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 0.12em;
    color: #000;
    background: var(--acc);
    box-shadow: 0 0 18px color-mix(in srgb, var(--acc) 70%, transparent);
  }
  .sheen {
    position: absolute;
    inset: 0;
    background: linear-gradient(115deg, transparent 35%, rgb(255 255 255 / 0.12) 48%, transparent 60%);
    translate: -120% 0;
    pointer-events: none;
  }
  .card3d.is-cur:hover .sheen {
    translate: 120% 0;
    transition: translate 0.9s ease;
  }
  .is-create {
    background:
      radial-gradient(80% 60% at 50% 30%, color-mix(in srgb, var(--color-accent) 22%, transparent), transparent),
      rgb(14 16 22 / 0.95);
    border: 1.5px dashed color-mix(in srgb, var(--color-accent) 55%, transparent);
  }
  .create-inner {
    display: flex;
    height: 100%;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
  }
  .plus {
    display: flex;
    width: 76px;
    height: 76px;
    align-items: center;
    justify-content: center;
    border-radius: 9999px;
    font-size: 38px;
    color: var(--color-fg);
    background: color-mix(in srgb, var(--color-accent) 22%, transparent);
    box-shadow: 0 0 40px -6px color-mix(in srgb, var(--color-accent) 70%, transparent);
  }
  .eq {
    position: absolute;
    top: 12px;
    right: 12px;
    display: flex;
    height: 22px;
    align-items: flex-end;
    gap: 3px;
    padding: 4px 7px;
    border-radius: 9999px;
    background: rgb(0 0 0 / 0.55);
    backdrop-filter: blur(6px);
  }
  .eq span {
    width: 3px;
    border-radius: 2px;
    background: var(--acc);
    animation: eq 0.9s ease-in-out infinite;
  }
  .eq span:nth-child(2) {
    animation-delay: -0.2s;
  }
  .eq span:nth-child(3) {
    animation-delay: -0.45s;
  }
  .eq span:nth-child(4) {
    animation-delay: -0.1s;
  }
  .eq span:nth-child(5) {
    animation-delay: -0.6s;
  }
  .eq.loading span {
    animation-duration: 1.6s;
    opacity: 0.6;
  }
  .nav-arrow {
    position: absolute;
    top: 50%;
    z-index: 40;
    display: flex;
    width: 40px;
    height: 40px;
    translate: 0 -50%;
    align-items: center;
    justify-content: center;
    border-radius: 9999px;
    font-size: 24px;
    line-height: 1;
    color: rgb(255 255 255 / 0.85);
    background: rgb(0 0 0 / 0.45);
    border: 1px solid rgb(255 255 255 / 0.1);
    backdrop-filter: blur(8px);
    cursor: pointer;
    transition:
      background 0.2s,
      transform 0.2s;
  }
  .nav-arrow:hover {
    background: rgb(255 255 255 / 0.14);
  }
  .nav-arrow.left {
    left: 14px;
  }
  .nav-arrow.right {
    right: 14px;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 9999px;
    background: rgb(255 255 255 / 0.2);
    cursor: pointer;
    transition:
      width 0.35s ease,
      background 0.35s ease;
  }
  .dot.sel {
    background: rgb(255 255 255 / 0.45);
  }
  .dot.on {
    width: 22px;
    background: var(--color-accent);
  }
  .info {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 16px 18px;
    border-radius: 1.1rem;
    background: rgb(255 255 255 / 0.035);
    border: 1px solid rgb(255 255 255 / 0.07);
  }
  .chip {
    padding: 2px 8px;
    border-radius: 9999px;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .chip-base {
    color: #ffd3ad;
    background: rgb(255 122 26 / 0.14);
    border: 1px solid rgb(255 122 26 / 0.35);
  }
  .chip-own {
    color: #bfe0ff;
    background: rgb(34 135 236 / 0.14);
    border: 1px solid rgb(34 135 236 / 0.35);
  }
  .sr-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 8px 14px;
    border-radius: 0.75rem;
    font-size: 12px;
    font-weight: 600;
    color: var(--color-fg);
    background: rgb(255 255 255 / 0.06);
    border: 1px solid rgb(255 255 255 / 0.1);
    cursor: pointer;
    transition:
      background 0.2s,
      border-color 0.2s,
      transform 0.15s;
  }
  .sr-btn:hover:not(:disabled) {
    background: rgb(255 255 255 / 0.11);
  }
  .sr-btn:active:not(:disabled) {
    transform: scale(0.97);
  }
  .sr-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .sr-btn-primary {
    color: #fff;
    background: var(--color-accent);
    border-color: transparent;
    box-shadow: 0 6px 20px -8px var(--color-accent);
  }
  .sr-btn-primary:hover:not(:disabled) {
    background: var(--color-accent-hi);
  }
  .sr-btn-on {
    cursor: default;
    color: #86efac;
    background: rgb(34 197 94 / 0.12);
    border-color: rgb(34 197 94 / 0.35);
  }
  .sr-btn-danger {
    color: #fff;
    background: rgb(239 68 68 / 0.8);
    border-color: transparent;
  }
  .sr-btn-danger:hover:not(:disabled) {
    background: rgb(239 68 68);
  }
  .sr-icon {
    display: inline-flex;
    width: 36px;
    height: 36px;
    align-items: center;
    justify-content: center;
    border-radius: 0.75rem;
    color: rgb(255 255 255 / 0.75);
    background: rgb(255 255 255 / 0.06);
    border: 1px solid rgb(255 255 255 / 0.1);
    cursor: pointer;
    transition: background 0.2s;
  }
  .sr-icon:hover {
    background: rgb(255 255 255 / 0.12);
    color: #fff;
  }
  .sr-icon.danger:hover {
    background: rgb(239 68 68 / 0.7);
  }
  .adv {
    border-radius: 1rem;
    border: 1px solid rgb(255 255 255 / 0.07);
    background: rgb(255 255 255 / 0.02);
    padding: 10px 14px;
  }
  .adv summary {
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    color: var(--color-muted);
    list-style: none;
  }
  .adv summary::before {
    content: "›";
    display: inline-block;
    margin-right: 8px;
    transition: transform 0.2s;
  }
  .adv[open] summary::before {
    transform: rotate(90deg);
  }
  .opt-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 0.85rem;
    background: rgb(0 0 0 / 0.2);
    border: 1px solid rgb(255 255 255 / 0.06);
  }

  @keyframes float {
    0%,
    100% {
      transform: translateY(0);
    }
    50% {
      transform: translateY(-10px);
    }
  }
  @keyframes shadow-breathe {
    0%,
    100% {
      transform: scaleX(1);
      opacity: 1;
    }
    50% {
      transform: scaleX(0.85);
      opacity: 0.7;
    }
  }
  @keyframes eq {
    0%,
    100% {
      height: 4px;
    }
    50% {
      height: 14px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .slot,
    .card3d {
      transition: none;
    }
    .card3d.is-cur,
    .floor {
      animation: none;
    }
  }
</style>
