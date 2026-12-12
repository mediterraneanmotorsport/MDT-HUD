<script lang="ts">
  // MDT IA: our own small model that understands any way of asking; the app answers with the
  // real numbers. Download, status, remove, and what it understood last.
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import { isNativeTauri } from "../../lib/api";
  import { aiEngineer } from "../../lib/aiEngineer.svelte";
  import { config, saveConfig } from "../../lib/config.svelte";

  interface Status {
    installed: boolean;
    installing: boolean;
    running: boolean;
    gpuReady: boolean;
    activeDevice: string;
    endpoint: string;
    error: string;
  }

  let status = $state<Status | null>(null);
  let progress = $state<{ stage: string; percent: number } | null>(null);
  let error = $state("");
  let busy = $state(false);
  let device = $derived<"cpu" | "gpu">(config.value.aiEngineer?.llmDevice ?? "cpu");

  async function refresh() {
    try {
      status = await invoke<Status>("llm_local_status");
    } catch (e) {
      error = String(e);
    }
  }

  async function install() {
    error = "";
    progress = { stage: "motor", percent: 0 };
    const off = await listen<{ stage: string; percent: number }>("llm-install-progress", (e) => (progress = e.payload));
    try {
      status = await invoke<Status>("llm_local_install");
    } catch (e) {
      error = String(e).replace(/^Error: /, "");
    } finally {
      off();
      progress = null;
    }
  }

  async function remove() {
    error = "";
    try {
      status = await invoke<Status>("llm_local_remove");
    } catch (e) {
      error = String(e).replace(/^Error: /, "");
    }
  }

  async function start(targetDevice: "cpu" | "gpu" = device) {
    error = "";
    busy = true;
    try {
      await invoke("llm_local_ensure", { device: targetDevice });
    } catch (e) {
      error = String(e).replace(/^Error: /, "");
    } finally {
      busy = false;
      await refresh();
    }
  }

  async function setDevice(next: "cpu" | "gpu") {
    if (!config.value.aiEngineer) return;
    config.value.aiEngineer.llmDevice = next;
    saveConfig();
    if (!status?.installed) return;
    // If the user already had the old CPU-only engine and chooses GPU, download only the 38 MB engine.
    if (next === "gpu" && !status.gpuReady) {
      await install();
    }
    if (status?.running || next === "gpu") {
      await start(next);
    }
  }

  onMount(() => {
    if (!isNativeTauri()) return;
    void refresh();
    const t = setInterval(refresh, 4000);
    return () => clearInterval(t);
  });
</script>

{#if isNativeTauri()}
  <div class="space-y-2 rounded-lg border border-accent/40 bg-accent/5 p-3 text-xs">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="max-w-xl">
        <div class="font-bold text-fg">🧠 MDT IA · el ingeniero entiende cualquier forma de preguntar</div>
        <div class="mt-0.5 text-[11px] leading-snug text-muted">
          Pregunta como te salga («¿el de atrás me está pillando?», «¿dónde salgo si paro ahora?», «¿llego sin parar?»).
          Un modelo pequeño entrenado por MDT entiende qué quieres saber y la app te contesta con los datos reales: nunca
          inventa cifras. Si no te entiende, te pide que repitas. Funciona sin internet y puedes elegir si ejecutarlo en
          CPU o en tu GPU (AMD, NVIDIA o Intel). Las órdenes (menú de boxes, electrónica) siguen igual.
        </div>
      </div>
      {#if status}
        {#if !status.installed}
          {#if progress}
            <span class="font-bold text-accent">
              Descargando {progress.stage === "modelo" ? "modelo" : "motor"}… {progress.percent}%
            </span>
          {:else}
            <button type="button" class="btn btn-primary cursor-pointer px-2.5 py-1 text-xs font-bold" onclick={install}>
              ⬇️ Descargar MDT IA (485 MB)
            </button>
          {/if}
        {:else if progress}
          <span class="font-bold text-accent">
            Actualizando {progress.stage === "modelo" ? "modelo" : "motor GPU"}… {progress.percent}%
          </span>
        {:else if status.running}
          <span class="font-bold text-emerald-400">
            ● Activa ({status.activeDevice === "gpu" ? "GPU" : "CPU"})
          </span>
        {:else}
          <button type="button" class="btn cursor-pointer px-2.5 py-1 text-xs" disabled={busy} onclick={() => start()}>
            {busy ? "Arrancando…" : "▶ Arrancar ahora"}
          </button>
        {/if}
      {/if}
    </div>

    {#if status?.installed}
      <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/10 bg-black/20 px-2.5 py-1.5">
        <div class="text-[11px] text-muted">
          <span class="font-semibold text-fg">Aceleración MDT IA:</span>
          {device === "gpu"
            ? "GPU (AMD / NVIDIA / Intel) · ~0% CPU, ~450 MB VRAM"
            : "CPU (prioridad baja) · 0 MB VRAM"}
        </div>
        <div class="flex items-center gap-1">
          <button
            type="button"
            disabled={busy || Boolean(progress)}
            onclick={() => setDevice("cpu")}
            class={[
              "rounded border px-2 py-0.5 text-[11px] font-bold transition-colors cursor-pointer",
              device === "cpu"
                ? "border-accent/80 bg-accent/25 text-white"
                : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
            ]}
          >
            CPU
          </button>
          <button
            type="button"
            disabled={busy || Boolean(progress)}
            onclick={() => setDevice("gpu")}
            class={[
              "rounded border px-2 py-0.5 text-[11px] font-bold transition-colors cursor-pointer",
              device === "gpu"
                ? "border-emerald-400/80 bg-emerald-500/25 text-white"
                : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
            ]}
          >
            GPU (AMD/NVIDIA/Intel)
          </button>
        </div>
      </div>
    {/if}

    {#if progress}
      <div class="h-1.5 overflow-hidden rounded bg-white/10">
        <div class="h-full bg-accent transition-[width]" style="width: {progress.percent}%"></div>
      </div>
    {/if}

    {#if status?.installed}
      {#if aiEngineer.lastIntent}
        <div class="text-[11px] text-muted">
          Última pregunta entendida como: <span class="font-mono text-fg">{aiEngineer.lastIntent}</span>
        </div>
      {/if}
      <div class="flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted">
        <span>Modelo propio basado en Qwen3 0.6B (Apache 2.0) con llama.cpp (MIT), unos 470 MB. Se arranca solo al salir a pista.</span>
        <button type="button" class="cursor-pointer underline hover:text-fg" onclick={remove}>Borrar</button>
      </div>
    {/if}

    {#if error || status?.error}
      <div class="rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px] text-red-300">{error || status?.error}</div>
    {/if}
  </div>
{/if}
