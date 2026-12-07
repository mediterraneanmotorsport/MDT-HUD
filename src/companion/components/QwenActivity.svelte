<script lang="ts">
  // Header indicator for MDT-QWEN background work (model loading, phrase pre-generation), so its
  // progress is visible from every page: the detailed panel lives in Settings, which the user is
  // usually not looking at when the auto-start kicks this off.
  import { aiEngineer } from "../../lib/aiEngineer.svelte";
  import { nav } from "../nav.svelte";

  const loading = $derived(aiEngineer.qwen3Busy || Boolean(aiEngineer.qwen3Status?.serverLoading));
  const pct = $derived(
    aiEngineer.prewarmTotal > 0 ? Math.round((aiEngineer.prewarmDone / aiEngineer.prewarmTotal) * 100) : 0,
  );
  const eta = $derived.by(() => {
    const s = aiEngineer.prewarmEtaSecs;
    if (s <= 0) return "";
    const m = Math.floor(s / 60);
    return m > 0 ? `~${m}m ${String(s % 60).padStart(2, "0")}s` : `~${s}s`;
  });
</script>

{#if aiEngineer.prewarming}
  <button
    type="button"
    class="ml-2 flex shrink-0 items-center gap-2 rounded border border-cyan-400/40 bg-cyan-950/40 px-2.5 py-0.5 text-[11px] text-cyan-200 hover:bg-cyan-900/50 cursor-pointer"
    onclick={() => (nav.page = "settings")}
    title={aiEngineer.prewarmCurrentPhrase
      ? `Pre-generando voz MDT-QWEN: "${aiEngineer.prewarmCurrentPhrase}"`
      : "Pre-generando voz MDT-QWEN"}
  >
    <span class="font-bold">⚡ Voz</span>
    <span class="relative h-1.5 w-16 overflow-hidden rounded-full bg-black/50">
      <span class="absolute inset-y-0 left-0 bg-cyan-400 transition-all duration-300" style:width="{pct}%"></span>
    </span>
    <span class="font-mono tnum">{aiEngineer.prewarmDone}/{aiEngineer.prewarmTotal} · {pct}%</span>
    <span class="hidden font-mono tnum text-amber-300 lg:inline">{eta || "calculando…"}</span>
  </button>
{:else if loading}
  <button
    type="button"
    class="ml-2 flex shrink-0 items-center gap-2 rounded border border-orange-400/40 bg-orange-950/40 px-2.5 py-0.5 text-[11px] text-orange-200 hover:bg-orange-900/50 cursor-pointer"
    onclick={() => (nav.page = "settings")}
    title="MDT-QWEN está cargando el modelo de voz en la GPU"
  >
    <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-orange-300"></span>
    <span class="font-bold">Cargando MDT-QWEN…</span>
  </button>
{/if}
