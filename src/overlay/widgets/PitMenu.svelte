<script lang="ts">
  // LMU's "Parada en boxes" page, read and changed through the game's REST API. Navigated with the
  // wheel buttons assigned in Settings (up/down choose the row, left/right change the value).
  import { onMount } from "svelte";
  import type { Units } from "../../lib/config.svelte";
  import { isAdjustable, pitLabel, pitMenu, pitValue } from "../../lib/pitMenu.svelte";
  import { wheelControl } from "../../lib/wheelControl.svelte";

  let {}: { opts: Record<string, any>; units: Units; edit: boolean } = $props();

  const ROWS = 7;

  onMount(() => pitMenu.attach());

  // Rows shown: the menu without the fixed "N/D" damage line, scrolled to keep the cursor in view.
  const visible = $derived(
    pitMenu.entries
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => isAdjustable(e) || e["PMC Value"] === 5),
  );
  const cursorPos = $derived(Math.max(0, visible.findIndex((r) => r.i === pitMenu.cursor)));
  const start = $derived(Math.min(Math.max(0, cursorPos - Math.floor(ROWS / 2)), Math.max(0, visible.length - ROWS)));
  const rows = $derived(visible.slice(start, start + ROWS));
  const navBound = $derived(Boolean(wheelControl.actionBinds.mfdUp || wheelControl.actionBinds.mfdRight));
</script>

<div class="hud w-[300px] p-2 text-[13px]">
  <div class="mb-1 flex items-center justify-between border-b border-hud-line pb-1">
    <span class="hud-title">Parada en boxes</span>
    {#if pitMenu.stopSeconds != null && pitMenu.stopSeconds > 0}
      <span class="font-display text-xs font-bold text-accent tnum">⏱ {pitMenu.stopSeconds.toFixed(1)} s</span>
    {/if}
  </div>

  {#if pitMenu.entries.length === 0}
    <div class="py-3 text-center text-muted">
      {pitMenu.error ? "Menú de boxes no disponible (entra en pista en LMU)" : "Leyendo menú de boxes…"}
    </div>
  {:else}
    <div class="flex h-3 justify-center text-[9px] leading-3 text-muted">{start > 0 ? "▲" : ""}</div>
    {#each rows as { e, i } (e["PMC Value"])}
      {@const selected = i === pitMenu.cursor}
      {@const adjustable = isAdjustable(e)}
      <div
        class={[
          "flex items-center justify-between gap-2 rounded-sm px-2 py-[3px]",
          selected ? "bg-white text-[#e8173a]" : "border-b border-hud-line/60",
        ]}
      >
        <span class={["truncate", selected ? "font-bold" : adjustable ? "text-fg" : "text-muted"]}>{pitLabel(e)}</span>
        <span class="flex shrink-0 items-center gap-1 font-semibold tnum">
          {pitValue(e)}
          {#if selected && adjustable}<span class="text-[10px]">◂▸</span>{/if}
        </span>
      </div>
    {/each}
    <div class="flex h-3 justify-center text-[9px] leading-3 text-muted">{start + ROWS < visible.length ? "▼" : ""}</div>
  {/if}

  {#if pitMenu.error && pitMenu.entries.length > 0}
    <div class="mt-1 truncate text-[10px] text-warn">{pitMenu.error}</div>
  {:else if !navBound}
    <div class="mt-1 text-[10px] text-muted">Asigna los botones ▲▼◂▸ en Ajustes → Volante</div>
  {/if}
</div>
