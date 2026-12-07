<script lang="ts">
  // Which engine turns the driver's voice into text (Whisper or Windows' old recognizer), a
  // button to install Whisper if it is missing, and a 3-second microphone test that shows what
  // was understood and by which engine.
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { isNativeTauri } from "../../lib/api";
  import { config } from "../../lib/config.svelte";
  import { startHoldMicRecording } from "../../lib/audioDevices.svelte";

  interface Status {
    whisperOk: boolean;
    whisperPath: string | null;
    bundled: boolean;
    problem: string | null;
    lastEngine: string;
    lastWhisperError: string;
  }

  const VC_REDIST_URL = "https://aka.ms/vs/17/release/vc_redist.x64.exe";
  const TEST_MS = 3000;

  let status = $state<Status | null>(null);
  let installing = $state(false);
  let testing = $state<"" | "recording" | "processing">("");
  let level = $state(0);
  let result = $state<{ text: string; engine: string } | null>(null);
  let error = $state("");

  async function refresh() {
    try {
      status = await invoke<Status>("voice_recognition_status");
    } catch (e) {
      error = String(e);
    }
  }

  async function install() {
    installing = true;
    error = "";
    try {
      status = await invoke<Status>("install_whisper");
      if (!status.whisperOk) error = status.problem ?? "Whisper no arranca después de instalarlo.";
    } catch (e) {
      error = String(e).replace(/^Error: /, "");
    } finally {
      installing = false;
    }
  }

  async function test() {
    error = "";
    result = null;
    testing = "recording";
    try {
      const session = await startHoldMicRecording(config.value.general.audioInputId?.trim() || "", (l) => (level = l));
      await new Promise((r) => setTimeout(r, TEST_MS));
      const { wavBase64, peak } = await session.stop();
      level = 0;
      if (peak < 0.0025) {
        error = "El micrófono no captó sonido. Revisa cuál está elegido arriba o si está silenciado.";
        return;
      }
      testing = "processing";
      const text = await invoke<string>("listen_voice_command", { timeoutSecs: 6, wavBase64 });
      await refresh();
      result = { text: (text || "").trim(), engine: status?.lastEngine ?? "" };
    } catch (e) {
      error = String(e).replace(/^Error: /, "");
    } finally {
      testing = "";
      level = 0;
    }
  }

  onMount(() => {
    if (isNativeTauri()) void refresh();
  });

  const needsVcRuntime = $derived(/Visual C\+\+/.test(`${status?.problem ?? ""} ${error}`));
</script>

{#if isNativeTauri()}
  <div class="space-y-2 rounded-lg border border-white/10 bg-black/20 p-3 text-xs">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <div class="font-semibold uppercase text-muted">🗣️ Reconocimiento de voz (Radio PTT)</div>
        {#if !status}
          <div class="text-muted">Comprobando…</div>
        {:else if status.whisperOk}
          <div class="font-bold text-emerald-400">
            ✓ Whisper{status.bundled ? " (incluido con MDT-HUD)" : ""}: transcripción offline en español
          </div>
        {:else}
          <div class="font-bold text-amber-300">
            ⚠️ Usando el reconocedor de Windows (mucho menos preciso)
          </div>
          <div class="text-[11px] text-muted">{status.problem}</div>
        {/if}
      </div>
      <div class="flex flex-wrap gap-1.5">
        {#if status && !status.whisperOk}
          <button type="button" class="btn btn-primary cursor-pointer px-2.5 py-1 text-xs font-bold" disabled={installing} onclick={install}>
            {installing ? "Instalando Whisper (68 MB)…" : "⬇️ Instalar reconocimiento de voz"}
          </button>
        {/if}
        <button type="button" class="btn cursor-pointer px-2.5 py-1 text-xs" disabled={testing !== "" || installing} onclick={test}>
          {testing === "recording" ? "🔴 Habla ahora (3 s)…" : testing === "processing" ? "Transcribiendo…" : "🎙️ Probar micrófono"}
        </button>
      </div>
    </div>

    {#if testing === "recording"}
      <div class="h-1.5 overflow-hidden rounded bg-white/10">
        <div class="h-full bg-sky-400 transition-[width] duration-75" style="width: {Math.min(100, level * 140)}%"></div>
      </div>
      <div class="text-[11px] text-muted">Di por ejemplo: «cambia los neumáticos delanteros y pon medios».</div>
    {/if}

    {#if result}
      <div class="rounded bg-white/5 p-2">
        {#if result.text}
          <div class="text-fg">«{result.text}»</div>
        {:else}
          <div class="text-amber-300">No se entendió ninguna frase.</div>
        {/if}
        <div class="mt-0.5 text-[11px] text-muted">
          Motor: {result.engine === "whisper" ? "Whisper ✓" : result.engine === "windows" ? "reconocedor de Windows ⚠️" : "desconocido"}
          {#if result.engine === "windows" && status?.lastWhisperError}· Whisper falló: {status.lastWhisperError}{/if}
        </div>
      </div>
    {/if}

    {#if error}<div class="text-[11px] text-amber-300">⚠️ {error}</div>{/if}

    {#if needsVcRuntime}
      <div class="text-[11px] text-muted">
        Falta el runtime de Visual C++ de Microsoft.
        <button type="button" class="cursor-pointer text-sky-400 underline" onclick={() => void openUrl(VC_REDIST_URL)}>Descárgalo e instálalo</button>
        y vuelve a pulsar «Probar micrófono».
      </div>
    {/if}
  </div>
{/if}
