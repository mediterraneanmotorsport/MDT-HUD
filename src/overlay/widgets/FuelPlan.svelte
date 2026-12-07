<script lang="ts">
  // "Carburante": energy use and what the next stop needs to reach the end. The last row sets it in
  // LMU's pit menu (▸ on the wheel); the margin row adds laps on top (◂▸).
  import { onMount } from "svelte";
  import type { Units } from "../../lib/config.svelte";
  import { fuelPage } from "../../lib/fuelPage.svelte";
  import { useLive } from "../../lib/live.svelte";
  import { energyToFinish } from "../../lib/pitAdvisor";

  let {}: { opts: Record<string, any>; units: Units; edit: boolean } = $props();

  const live = useLive();
  onMount(() => fuelPage.attach());

  const p = $derived(live.snap?.player);
  const st = $derived(live.snap?.strategy);
  const need = $derived(energyToFinish(live.snap ?? null, fuelPage.margin));
  const isVe = $derived((p?.virtualEnergy ?? 0) > 0);
  const now = $derived(p ? (isVe ? `${(p.virtualEnergy * 100).toFixed(1)} %` : `${p.fuel.toFixed(1)} L`) : "–");
  const perLap = $derived(st ? (isVe ? (st.vePerLap > 0 ? `${(st.vePerLap * 100).toFixed(2)} %` : "–") : st.fuelPerLap > 0 ? `${st.fuelPerLap.toFixed(2)} L` : "–") : "–");
  const lapsLeft = $derived(st ? (isVe ? st.lapsOfVe : st.lapsOfFuel) : 0);
  const fmtLaps = (n: number) => (n > 0 ? n.toFixed(1) : "–");
</script>

<div class="hud w-[270px] p-2 text-[13px]">
  <div class="mb-1 flex items-center justify-between border-b border-hud-line pb-1">
    <span class="hud-title">Carburante</span>
    <span class="font-display text-xs font-bold text-accent">{isVe ? "ENERGÍA VIRTUAL" : "COMBUSTIBLE"}</span>
  </div>

  {#if !p || !st}
    <div class="py-3 text-center text-muted">Sin coche</div>
  {:else}
    <div class="grid grid-cols-[1fr_auto] gap-y-0.5 px-2 tnum">
      <span class="text-muted">Ahora</span><span class="font-semibold">{now}</span>
      <span class="text-muted">Por vuelta</span><span class="font-semibold">{perLap}</span>
      <span class="text-muted">Te da para</span><span class="font-semibold">{fmtLaps(lapsLeft)} vueltas</span>
      <span class="text-muted">Quedan</span><span class="font-semibold">{fmtLaps(st.lapsRemaining)} vueltas</span>
      <span class="text-muted">Para acabar, en la parada</span>
      <span class="font-semibold text-accent">{need ? `${need.value} ${need.unit}` : "–"}</span>
    </div>

    <div class="mt-1.5 border-t border-hud-line pt-1">
      {#each [{ id: "margin", label: "Margen", value: `${String(fuelPage.margin).replace(".", ",")} vueltas` }, { id: "apply", label: "Poner en la parada", value: need ? `${need.value} ${need.unit}` : "–" }] as row (row.id)}
        {@const selected = fuelPage.cursor === row.id}
        <div
          class={[
            "flex items-center justify-between gap-2 rounded-sm px-2 py-[3px]",
            selected ? "bg-white text-[#e8173a]" : "border-b border-hud-line/60",
          ]}
        >
          <span class={selected ? "font-bold" : "text-fg"}>{row.label}</span>
          <span class="flex items-center gap-1 font-semibold tnum">
            {row.value}
            {#if selected}<span class="text-[10px]">{row.id === "apply" ? "▸" : "◂▸"}</span>{/if}
          </span>
        </div>
      {/each}
    </div>
    {#if !need}
      <div class="mt-1 text-[10px] text-muted">Necesito una vuelta lanzada y que la sesión tenga final.</div>
    {:else if fuelPage.message}
      <div class="mt-1 text-[10px] text-fg">{fuelPage.message}</div>
    {/if}
  {/if}
</div>
