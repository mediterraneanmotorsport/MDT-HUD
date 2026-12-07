<script lang="ts">
  // LMU's "Electrónica" page, changed from the wheel: up/down choose the row, left/right press the
  // key LMU has bound to that adjustment (see lib/electronics.svelte.ts). Values come back from the
  // telemetry, so what is shown is what the car has.
  import { onMount } from "svelte";
  import type { Units } from "../../lib/config.svelte";
  import { electronics } from "../../lib/electronics.svelte";
  import { useLive } from "../../lib/live.svelte";
  import { wheelControl } from "../../lib/wheelControl.svelte";

  let {}: { opts: Record<string, any>; units: Units; edit: boolean } = $props();

  const live = useLive();
  onMount(() => electronics.attach());

  const p = $derived(live.snap?.player);
  const rows = $derived(electronics.rows(p));
  const missing = $derived(electronics.missing().length);
  const navBound = $derived(Boolean(wheelControl.actionBinds.mfdUp || wheelControl.actionBinds.mfdRight));
</script>

<div class="hud w-[260px] p-2 text-[13px]">
  <div class="mb-1 flex items-center justify-between border-b border-hud-line pb-1">
    <span class="hud-title">Electrónica</span>
    {#if p}
      <span class="font-display text-xs font-bold text-accent">MARCHA {p.gear < 0 ? "R" : p.gear === 0 ? "N" : p.gear}</span>
    {/if}
  </div>

  {#if !p}
    <div class="py-3 text-center text-muted">Sin coche</div>
  {:else}
    {#each rows as d (d.id)}
      {@const selected = d.id === electronics.cursor}
      {@const keyed = Boolean(electronics.keys[d.up] && electronics.keys[d.down])}
      <div
        class={[
          "flex items-center justify-between gap-2 rounded-sm px-2 py-[3px]",
          selected ? "bg-white text-[#e8173a]" : "border-b border-hud-line/60",
        ]}
      >
        <span class={["truncate", selected ? "font-bold" : keyed ? "text-fg" : "text-muted"]}>{d.label}</span>
        <span class="flex shrink-0 items-center gap-1 font-semibold tnum">
          {d.show(p)}
          {#if selected}<span class="text-[10px]">{keyed ? "◂▸" : "⌨?"}</span>{/if}
        </span>
      </div>
    {/each}
  {/if}

  {#if electronics.error}
    <div class="mt-1 text-[10px] text-warn">{electronics.error}</div>
  {:else if missing > 0}
    <div class="mt-1 text-[10px] text-muted">{missing} ajustes sin tecla en LMU: Ajustes → Volante → Preparar teclas</div>
  {:else if !navBound}
    <div class="mt-1 text-[10px] text-muted">Asigna los botones ▲▼◂▸ en Ajustes → Volante</div>
  {/if}
</div>
