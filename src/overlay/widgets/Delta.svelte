<script lang="ts">
  import { config, themeVariant, type Units } from "../../lib/config.svelte";
  import { delta, lapTime } from "../../lib/format";
  import { useLive } from "../../lib/live.svelte";

  const live = useLive();

  let { opts }: { opts: Record<string, any>; units: Units; edit: boolean } = $props();

  const snap = $derived(live.snap);
  const usePb = $derived(opts.reference !== "session");
  const value = $derived.by(() => {
    if (!snap?.player) return null;
    if (usePb) return snap.timing.deltaPb;
    return snap.timing.sessionBest > 0 ? snap.player.deltaBest : null;
  });
  const predicted = $derived.by(() => {
    if (!snap || value == null) return null;
    const base = usePb ? snap.timing.personalBest : snap.timing.sessionBest;
    return base > 0 ? base + value : null;
  });
  const range = $derived(opts.range ?? 2);
  const tv = $derived(themeVariant(config.value.general.theme));
  const BLADES = 21; // APEX delta blades, centre = 0
  const animateFlash = $derived((opts.animateSectorFlash ?? true) && (config.value.general.animations?.sectorSweepFlash ?? true));
  const invalidShakeEnabled = $derived(config.value.general.animations?.lapInvalidShake ?? true);
  let prevInvalid = false;
  let invalidShake = $state(false);
  let invalidShakeTimer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const inv = Boolean(snap?.player?.lapInvalidated);
    if (inv && !prevInvalid && invalidShakeEnabled) {
      invalidShake = true;
      clearTimeout(invalidShakeTimer);
      invalidShakeTimer = setTimeout(() => {
        invalidShake = false;
      }, 900);
    }
    prevInvalid = inv;
  });
  const frac = $derived(value == null ? 0 : Math.max(-1, Math.min(1, value / range)));
  const color = $derived(value == null ? "var(--color-muted)" : value <= 0 ? "var(--color-good)" : "var(--color-bad)");
  const borderClass = $derived(
    value == null ? "" : value < -0.005 ? "hud-delta-good" : value > 0.005 ? "hud-delta-bad" : "",
  );

  // Track sector / lap completions to trigger purple (session best) or green (personal best) flash
  let prevS1 = -1;
  let prevS2 = -1;
  let prevLap = -1;
  let flashState = $state<{ kind: "purple" | "green"; label: string } | null>(null);
  let flashTimer: ReturnType<typeof setTimeout> | undefined;

  function triggerFlash(kind: "purple" | "green", label: string) {
    if (!animateFlash) return;
    flashState = { kind, label };
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashState = null;
    }, 2400);
  }

  $effect(() => {
    if (!snap || !animateFlash) return;
    const me = snap.vehicles.find((v) =>
      snap.focusedSlot != null ? v.slotId === snap.focusedSlot || v.id === snap.focusedSlot : v.isPlayer,
    );
    if (!me) return;

    const classCars = snap.vehicles.filter((v) => v.class === me.class);
    if (me.curS1 > 0 && prevS1 >= 0 && Math.abs(me.curS1 - prevS1) > 0.001) {
      const bestClassS1 = Math.min(...classCars.map((c) => c.bestS1).filter((t) => t > 0), Infinity);
      if (me.curS1 <= bestClassS1 + 0.001) triggerFlash("purple", "S1 MORADO");
      else if (me.bestS1 > 0 && me.curS1 <= me.bestS1 + 0.001) triggerFlash("green", "S1 VERDE");
    }
    if (me.curS2 > 0 && prevS2 >= 0 && Math.abs(me.curS2 - prevS2) > 0.001) {
      const bestClassS2 = Math.min(...classCars.map((c) => c.bestS2).filter((t) => t > 0), Infinity);
      if (me.curS2 <= bestClassS2 + 0.001) triggerFlash("purple", "S2 MORADO");
      else if (me.bestS2 > 0 && me.curS2 <= me.bestS2 + 0.001) triggerFlash("green", "S2 VERDE");
    }
    if (me.lastLap > 0 && prevLap >= 0 && Math.abs(me.lastLap - prevLap) > 0.001) {
      const bestClassLap = Math.min(...classCars.map((c) => c.bestLap).filter((t) => t > 0), Infinity);
      if (me.lastLap <= bestClassLap + 0.001) triggerFlash("purple", "VUELTA RÁPIDA");
      else if (me.bestLap > 0 && me.lastLap <= me.bestLap + 0.001) triggerFlash("green", "MEJOR PERSONAL");
    }

    prevS1 = me.curS1;
    prevS2 = me.curS2;
    prevLap = me.lastLap;
  });
</script>

{#snippet flashTag()}
  {#if flashState}
    <span
      class={[
        "rounded px-1.5 py-0.5 font-display text-[10px] font-black tracking-wider uppercase text-white",
        flashState.kind === "purple" ? "bg-[#a855f7]" : "bg-[#16a34a]",
      ]}>{flashState.label}</span
    >
  {/if}
{/snippet}

{#if tv === "apex"}
  <div class={["hud relative w-[300px] px-3.5 pt-2.5 pb-3 transition-all duration-150",
    invalidShake && "mdt-anim-invalid-shake",
    !flashState && borderClass,
    flashState?.kind === "purple" && "mdt-anim-sector-purple mdt-shimmer-overlay",
    flashState?.kind === "green" && "mdt-anim-sector-green mdt-shimmer-overlay",
  ]}>
    <div class="flex items-center justify-between">
      {#if flashState}{@render flashTag()}{:else}<span class="hud-title">Δ {usePb ? "PB" : "Mejor"}</span>{/if}
      <span class="font-mono text-[12px] text-white/60 italic">{lapTime(predicted)}</span>
    </div>
    <div class="hud-value mt-1 font-display text-[48px] leading-none font-black italic" style:color>{delta(value)}</div>
    <div class="mt-2 flex h-[16px] items-center gap-[2px]">
      {#each { length: BLADES } as _, i}
        {@const pos = (i - (BLADES - 1) / 2) / ((BLADES - 1) / 2)}
        {@const lit = value != null && ((frac < 0 && pos < 0 && pos >= frac - 0.001) || (frac > 0 && pos > 0 && pos <= frac + 0.001))}
        <div
          class="h-full flex-1"
          style:transform="skewX(-22deg)"
          style:background={i === (BLADES - 1) / 2 ? "#ffffff" : lit ? color : "rgb(255 255 255 / 0.07)"}
          style:box-shadow={lit ? `0 0 6px ${color}` : "none"}
          style:opacity={i === (BLADES - 1) / 2 ? 0.8 : 1}
        ></div>
      {/each}
    </div>
  </div>
{:else if tv === "quantum"}
  <div class={["hud relative w-[290px] px-3 pt-2.5 pb-3 font-mono transition-all duration-150",
    invalidShake && "mdt-anim-invalid-shake",
    !flashState && borderClass,
    flashState?.kind === "purple" && "mdt-anim-sector-purple mdt-shimmer-overlay",
    flashState?.kind === "green" && "mdt-anim-sector-green mdt-shimmer-overlay",
  ]}>
    <div class="flex items-center justify-between text-[10px] tracking-[0.2em]">
      {#if flashState}{@render flashTag()}{:else}<span class="hud-title">Δ_{usePb ? "PB" : "BEST"}</span>{/if}
      <span class="text-fuchsia-300/80">PRED {lapTime(predicted)}</span>
    </div>
    <div class="mt-1 flex items-baseline gap-2">
      <span class="text-[11px] text-cyan-300/70">&gt;</span>
      <span class="hud-value text-[40px] leading-none font-bold" style:color style:text-shadow="0 0 14px {color}">{delta(value)}</span>
    </div>
    <!-- oscilloscope track -->
    <div class="relative mt-2 h-[18px] rounded-[2px]" style:background="repeating-linear-gradient(90deg, rgb(167 139 250 / 0.18) 0 1px, transparent 1px 14px), rgb(5 3 26 / 0.6)">
      <div class="absolute inset-y-0 left-1/2 w-px bg-cyan-300/60"></div>
      <div class="absolute top-1/2 h-px w-full -translate-y-1/2 bg-violet-300/25"></div>
      {#if value != null}
        <div class="absolute top-1/2 h-[2px] -translate-y-1/2 transition-all duration-100" style:left={frac < 0 ? `${50 + frac * 50}%` : "50%"} style:width="{Math.abs(frac) * 50}%" style:background="linear-gradient(90deg, transparent, {color})"></div>
        <div class="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full transition-all duration-100" style:left="{50 + frac * 50}%" style:background={color} style:box-shadow="0 0 10px {color}, 0 0 3px #fff"></div>
      {/if}
    </div>
  </div>
{:else if tv === "aura"}
  <div class={["hud relative w-[280px] px-4 pt-3 pb-3.5 transition-all duration-150",
    invalidShake && "mdt-anim-invalid-shake",
    !flashState && borderClass,
    flashState?.kind === "purple" && "mdt-anim-sector-purple mdt-shimmer-overlay",
    flashState?.kind === "green" && "mdt-anim-sector-green mdt-shimmer-overlay",
  ]}>
    <div class="pointer-events-none absolute inset-0 -z-10" style:background="radial-gradient(60% 70% at 50% 55%, {value == null ? 'transparent' : value <= 0 ? 'rgb(34 197 94 / 0.28)' : 'rgb(255 70 70 / 0.28)'}, transparent 75%)"></div>
    <div class="flex items-center justify-between">
      {#if flashState}{@render flashTag()}{:else}<span class="hud-title">{usePb ? "Delta · PB" : "Delta · Mejor"}</span>{/if}
      <span class="text-[12px] font-light text-white/60">{lapTime(predicted)}</span>
    </div>
    <div class="hud-value mt-1 text-center text-[46px] leading-none font-light" style:color style:text-shadow="0 0 18px {color}">{delta(value)}</div>
    <div class="relative mx-auto mt-3 h-[3px] w-[88%] rounded-full" style:background="rgb(255 255 255 / 0.08)">
      <div class="absolute top-0 h-full rounded-full transition-all duration-100" style:background={color} style:box-shadow="0 0 10px {color}" style:left={frac < 0 ? `${50 + frac * 50}%` : "50%"} style:width="{Math.abs(frac) * 50}%"></div>
      <div class="absolute -top-[3px] left-1/2 h-[9px] w-[9px] -translate-x-1/2 rounded-full bg-white/80"></div>
    </div>
  </div>
{:else}
<div
  class={[
    "hud relative w-[280px] px-3.5 py-3 transition-all duration-150",
    invalidShake && "mdt-anim-invalid-shake",
    !flashState && borderClass,
    flashState?.kind === "purple" && "mdt-anim-sector-purple mdt-shimmer-overlay",
    flashState?.kind === "green" && "mdt-anim-sector-green mdt-shimmer-overlay",
  ]}
>
  <div class="flex items-center justify-between">
    {#if flashState}
      <span
        class={[
          "rounded px-1.5 py-0.5 font-display text-[10px] font-black tracking-wider uppercase text-white",
          flashState.kind === "purple" ? "bg-[#a855f7]" : "bg-[#16a34a]",
        ]}
      >
        {flashState.label}
      </span>
    {:else}
      <span class="hud-title">{usePb ? "Delta vs PB" : "Delta vs Mejor"}</span>
    {/if}
    <span class="text-[13px] text-muted">{lapTime(predicted)}</span>
  </div>
  <div class="hud-value mt-1.5 text-center text-[40px]" style:color>{delta(value)}</div>
  <div class="relative mt-2.5 h-2 rounded-full bg-hud-2">
    <div class="absolute -top-1 left-1/2 h-4 w-0.5 -translate-x-1/2 rounded bg-white/60"></div>
    <div
      class="absolute top-0 h-full rounded-full transition-all duration-100"
      style:background={color}
      style:box-shadow={value != null ? `0 0 10px ${color}` : "none"}
      style:left={frac < 0 ? `${50 + frac * 50}%` : "50%"}
      style:width="{Math.abs(frac) * 50}%"
    ></div>
  </div>
</div>
{/if}
