<script lang="ts">
  import { config, themeVariant, type Units } from "../../lib/config.svelte";
  import { lapTime, sectorTime } from "../../lib/format";
  import { useLive } from "../../lib/live.svelte";

  const live = useLive();

  let { opts }: { opts: Record<string, any>; units: Units; edit: boolean } = $props();

  const snap = $derived(live.snap);
  const t = $derived(snap?.timing);
  const p = $derived(snap?.player);
  const tv = $derived(themeVariant(config.value.general.theme));
  const sweepEnabled = $derived(config.value.general.animations?.sectorSweepFlash ?? true);
  const invalidShakeEnabled = $derived(config.value.general.animations?.lapInvalidShake ?? true);

  let prevInvalid = false;
  let invalidShake = $state(false);
  let invalidShakeTimer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const inv = Boolean(p?.lapInvalidated);
    if (inv && !prevInvalid && invalidShakeEnabled) {
      invalidShake = true;
      clearTimeout(invalidShakeTimer);
      invalidShakeTimer = setTimeout(() => {
        invalidShake = false;
      }, 900);
    }
    prevInvalid = inv;
  });

  let prevS = [-1, -1, -1];
  let sectorFlash = $state<Record<number, "purple" | "green">>({});
  const sectorTimers: Record<number, ReturnType<typeof setTimeout>> = {};

  $effect(() => {
    if (!sweepEnabled || !t) return;
    const cur = t.currentSectors[0] > 0 ? t.currentSectors : t.lastSectors;
    for (let i = 0; i < 3; i++) {
      const val = cur[i];
      if (val > 0 && prevS[i] >= 0 && Math.abs(val - prevS[i]) > 0.001) {
        const pb = t.personalBestSectors[i];
        const sb = t.sessionBestSectors[i];
        let kind: "purple" | "green" | null = null;
        if (pb > 0 && val <= pb + 1e-3) kind = "purple";
        else if (sb > 0 && val <= sb + 1e-3) kind = "green";
        if (kind) {
          sectorFlash = { ...sectorFlash, [i]: kind };
          if (sectorTimers[i]) clearTimeout(sectorTimers[i]);
          sectorTimers[i] = setTimeout(() => {
            const next = { ...sectorFlash };
            delete next[i];
            sectorFlash = next;
          }, 2200);
        }
      }
      prevS[i] = val;
    }
  });

  /** Sector colour: purple = PB, green = session best, amber = slower. */
  function sectorColor(value: number, i: number): string {
    if (!t || value <= 0) return "var(--color-muted)";
    const pb = t.personalBestSectors[i];
    const sb = t.sessionBestSectors[i];
    if (pb > 0 && value <= pb + 1e-3) return "var(--color-best)";
    if (sb > 0 && value <= sb + 1e-3) return "var(--color-good)";
    return "var(--color-warn)";
  }

  // Sectors of the lap in progress, falling back to the last lap.
  const sectors = $derived.by(() => {
    if (!t) return [0, 0, 0];
    return t.currentSectors[0] > 0 ? t.currentSectors : t.lastSectors;
  });

  const tlPoints = $derived(
    p && p.trackLimitsStepsPerPoint > 0 && p.trackLimitsStepsPerPenalty > 0
      ? { have: p.trackLimitsSteps / p.trackLimitsStepsPerPoint, max: p.trackLimitsStepsPerPenalty / p.trackLimitsStepsPerPoint }
      : null,
  );

  const rows = $derived([
    { label: "Última", value: lapTime(t?.lastLapTime), color: t && !t.lastLapValid ? "var(--color-bad)" : undefined },
    { label: "Mejor", value: lapTime(t?.sessionBest), color: "var(--color-good)" },
    { label: "PB", value: lapTime(t?.personalBest), color: "var(--color-best)" },
    { label: "Predicción", value: lapTime(t?.predictedLap), color: undefined },
  ]);
</script>

{#snippet badges()}
  {#if tlPoints && tlPoints.have > 0}
    <span class="rounded-md bg-warn/20 px-1.5 text-[11px] leading-5 font-semibold text-warn" title="Puntos de límites de pista">TL {tlPoints.have}/{tlPoints.max}</span>
  {/if}
  {#if p?.lapInvalidated}
    <span class="rounded-md bg-bad px-1.5 text-[11px] leading-5 font-bold text-white">Inválida</span>
  {/if}
{/snippet}

{#if tv === "apex"}
  <div class={["hud w-[300px] px-3.5 pt-2.5 pb-3", invalidShake && "mdt-anim-invalid-shake"]}>
    <div class="flex items-center justify-between">
      <span class="hud-title">Vuelta {p ? p.lapNumber + 1 : "–"}</span>
      <div class="flex items-center gap-1.5">{@render badges()}</div>
    </div>
    <div class={["hud-value mt-0.5 font-display text-[46px] leading-none font-black italic", p?.lapInvalidated && "text-bad"]}>{lapTime(t?.currentLapTime, 1)}</div>
    <div class="mt-2 flex flex-col gap-[3px]">
      {#each rows as r}
        <div class="flex items-center justify-between px-2 py-[3px]" style:clip-path="polygon(6px 0, 100% 0, calc(100% - 6px) 100%, 0 100%)" style:background="linear-gradient(90deg, rgb(200 255 0 / 0.09), rgb(255 255 255 / 0.025))">
          <span class="font-display text-[11px] font-bold tracking-[0.14em] text-[#c8ff00]/80 uppercase italic">{r.label}</span>
          <span class="font-display text-[16px] font-bold italic tabular-nums" style:color={r.color}>{r.value}</span>
        </div>
      {/each}
    </div>
    {#if opts.showSectors}
      <div class="mt-2 grid grid-cols-3 gap-1.5">
        {#each [0, 1, 2] as i}
          <div
            class={["relative overflow-hidden px-2 py-1 text-center", sectorFlash[i] === "purple" && "mdt-anim-sector-purple mdt-shimmer-overlay", sectorFlash[i] === "green" && "mdt-anim-sector-green mdt-shimmer-overlay"]}
            style:clip-path="polygon(8px 0, 100% 0, calc(100% - 8px) 100%, 0 100%)"
            style:background="rgb(255 255 255 / 0.05)"
            style:border-bottom="3px solid {sectorColor(sectors[i], i)}"
          >
            <div class="font-display text-[10px] font-bold tracking-widest text-white/50 italic">S{i + 1}</div>
            <div class="font-display text-[15px] font-bold italic tabular-nums" style:color={sectorColor(sectors[i], i)}>{sectorTime(sectors[i])}</div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
{:else if tv === "quantum"}
  <div class={["hud w-[290px] px-3 pt-2.5 pb-3 font-mono", invalidShake && "mdt-anim-invalid-shake"]}>
    <div class="flex items-center justify-between">
      <span class="hud-title">LAP_{p ? String(p.lapNumber + 1).padStart(2, "0") : "--"}</span>
      <div class="flex items-center gap-1.5">{@render badges()}</div>
    </div>
    <div class={["hud-value mt-1 text-[36px] leading-none font-bold", p?.lapInvalidated ? "text-bad" : "text-white"]} style:text-shadow="0 0 14px rgb(168 85 247 / 0.7)">{lapTime(t?.currentLapTime, 1)}</div>
    {#if opts.showSectors}
      <!-- sector progress line -->
      <div class="mt-2 grid grid-cols-3 gap-[3px]">
        {#each [0, 1, 2] as i}
          <div class={["relative h-[4px] overflow-hidden", sectorFlash[i] && "mdt-shimmer-overlay"]} style:background={sectors[i] > 0 ? sectorColor(sectors[i], i) : "rgb(167 139 250 / 0.15)"} style:box-shadow={sectors[i] > 0 ? `0 0 6px ${sectorColor(sectors[i], i)}` : "none"}></div>
        {/each}
      </div>
      <div class="mt-1 grid grid-cols-3 text-[11px] tabular-nums">
        {#each [0, 1, 2] as i}
          <span class={[i === 1 && "text-center", i === 2 && "text-right"]} style:color={sectorColor(sectors[i], i)}>S{i + 1} {sectorTime(sectors[i])}</span>
        {/each}
      </div>
    {/if}
    <div class="mt-2 flex flex-col gap-0.5 text-[12px]">
      {#each rows as r}
        <div class="flex items-baseline gap-1">
          <span class="text-cyan-300/80 uppercase">{r.label}</span>
          <span class="flex-1 overflow-hidden text-violet-300/25 whitespace-nowrap">··································</span>
          <span class="font-bold tabular-nums" style:color={r.color ?? "#ffffff"}>{r.value}</span>
        </div>
      {/each}
    </div>
  </div>
{:else if tv === "aura"}
  <div class={["hud w-[280px] px-4 pt-3 pb-3.5", invalidShake && "mdt-anim-invalid-shake"]}>
    <div class="flex items-center justify-between">
      <span class="hud-title">Vuelta {p ? p.lapNumber + 1 : "–"}</span>
      <div class="flex items-center gap-1.5">{@render badges()}</div>
    </div>
    <div class={["hud-value mt-1 text-center text-[40px] leading-none font-light", p?.lapInvalidated && "text-bad"]}>{lapTime(t?.currentLapTime, 1)}</div>
    {#if opts.showSectors}
      <div class="mt-3 grid grid-cols-3 gap-2 text-center">
        {#each [0, 1, 2] as i}
          <div class={["flex flex-col items-center gap-1", sectorFlash[i] && "mdt-shimmer-overlay"]}>
            <span class="h-2.5 w-2.5 rounded-full" style:background={sectors[i] > 0 ? sectorColor(sectors[i], i) : "rgb(255 255 255 / 0.12)"} style:box-shadow={sectors[i] > 0 ? `0 0 10px ${sectorColor(sectors[i], i)}` : "none"}></span>
            <span class="text-[13px] font-light tabular-nums" style:color={sectorColor(sectors[i], i)}>{sectorTime(sectors[i])}</span>
          </div>
        {/each}
      </div>
    {/if}
    <div class="mt-3 grid grid-cols-2 gap-1.5">
      {#each rows as r}
        <div class="flex flex-col rounded-2xl px-2.5 py-1" style:background="rgb(255 255 255 / 0.045)">
          <span class="text-[9px] font-semibold tracking-[0.22em] text-emerald-200/60 uppercase">{r.label}</span>
          <span class="text-[15px] font-normal tabular-nums" style:color={r.color}>{r.value}</span>
        </div>
      {/each}
    </div>
  </div>
{:else}
<div class={["hud w-[280px] p-3", invalidShake && "mdt-anim-invalid-shake"]}>
  <div class="flex items-center justify-between">
    <span class="hud-title">Vuelta {p ? p.lapNumber + 1 : "–"}</span>
    <div class="flex items-center gap-1.5">
      {#if tlPoints && tlPoints.have > 0}
        <span class="rounded-md bg-warn/20 px-1.5 text-[11px] leading-5 font-semibold text-warn" title="Puntos de límites de pista">
          TL {tlPoints.have}/{tlPoints.max}
        </span>
      {/if}
      {#if p?.lapInvalidated}
        <span class="rounded-md bg-bad px-1.5 text-[11px] leading-5 font-bold text-white">Inválida</span>
      {/if}
    </div>
  </div>
  <div class={["hud-value mt-1.5 text-[38px]", p?.lapInvalidated && "text-bad"]}>{lapTime(t?.currentLapTime, 1)}</div>

  <div class="mt-2.5 flex flex-col gap-1 text-[14px]">
    {#each rows as r}
      <div class="flex justify-between">
        <span class="text-muted">{r.label}</span>
        <span class="font-semibold" style:color={r.color}>{r.value}</span>
      </div>
    {/each}
  </div>

  {#if opts.showSectors}
    <div class="mt-3 grid grid-cols-3 gap-1.5 text-center">
      {#each [0, 1, 2] as i}
        <div
          class={[
            "hud-tile py-1.5 relative overflow-hidden",
            sectorFlash[i] === "purple" && "mdt-anim-sector-purple mdt-shimmer-overlay",
            sectorFlash[i] === "green" && "mdt-anim-sector-green mdt-shimmer-overlay",
          ]}
        >
          <div class="hud-label">S{i + 1}</div>
          <div class="mt-0.5 text-[14px] font-semibold" style:color={sectorColor(sectors[i], i)}>{sectorTime(sectors[i])}</div>
        </div>
      {/each}
    </div>
  {/if}
</div>
{/if}
