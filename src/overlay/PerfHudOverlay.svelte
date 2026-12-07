<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { onDestroy } from "svelte";
  import { isNativeTauri } from "../lib/api";
  import { config } from "../lib/config.svelte";

  interface NativeFxPerf {
    running: boolean;
    fps: number;
    realFps: number;
    genFps: number;
    fps1Low: number;
    frameMs: number;
    frameMsMax: number;
    turboBypass: boolean;
    fgMultiplier: number;
    latencyBoost: boolean;
  }

  interface DlssNrPerf {
    enabled: boolean;
    loaded: boolean;
    gpuMs: number;
  }

  let fx = $state<NativeFxPerf>({
    running: false,
    fps: 0,
    realFps: 0,
    genFps: 0,
    fps1Low: 0,
    frameMs: 0,
    frameMsMax: 0,
    turboBypass: false,
    fgMultiplier: 1,
    latencyBoost: false,
  });

  let nr = $state<DlssNrPerf>({
    enabled: false,
    loaded: false,
    gpuMs: 0,
  });

  const visible = $derived(Boolean(config.value.general.dlssNr?.showPerfHud));
  const nrCfg = $derived(config.value.general.dlssNr);

  let fastTimer: number | null = null;
  let slowTimer: number | null = null;

  function stopTimers() {
    if (fastTimer) {
      clearInterval(fastTimer);
      fastTimer = null;
    }
    if (slowTimer) {
      clearInterval(slowTimer);
      slowTimer = null;
    }
  }

  $effect(() => {
    stopTimers();
    if (!visible || !isNativeTauri()) return;

    const pollFx = () => {
      void invoke<NativeFxPerf>("get_native_fx_status")
        .then((s) => {
          fx = s;
        })
        .catch(() => {});
    };
    const pollNr = () => {
      void invoke<DlssNrPerf>("get_dlssnr_status")
        .then((s) => {
          nr = s;
        })
        .catch(() => {});
    };

    pollFx();
    pollNr();
    fastTimer = window.setInterval(pollFx, 500);
    slowTimer = window.setInterval(pollNr, 2000);

    return () => stopTimers();
  });

  onDestroy(stopTimers);

  const fpsColor = $derived(
    fx.fps >= 75
      ? "text-emerald-400"
      : fx.fps >= 50
        ? "text-amber-300"
        : "text-rose-400",
  );

  const modelShort = $derived(
    nrCfg?.model === "CC_SMALL_FP8_EXPERIMENTAL"
      ? "SMALL-EXP"
      : nrCfg?.model === "CC_SILVER_AARDWOLD_OPTIMIZED"
        ? "AARD-OPT"
        : nrCfg?.model === "CC_SILVER_AARDWOLD"
          ? "AARDWOLD"
          : "SMALL-FP8",
  );
</script>

{#if visible}
  <div
    class="pointer-events-none fixed top-3 right-3 z-[9999] flex items-center gap-3 rounded-xl border border-white/15 bg-[#090b10]/88 px-3.5 py-2 font-mono shadow-[0_8px_28px_rgba(0,0,0,0.65)]"
  >
    <!-- Real Output FPS (and Base -> MFG breakdown when MFG is active) -->
    <div class="flex flex-col leading-none">
      <span class="text-[9px] font-bold tracking-wider text-zinc-400 uppercase">
        {fx.fgMultiplier >= 2 ? `FPS MFG ${fx.fgMultiplier}x` : "FPS REALES"}
      </span>
      <div class="mt-0.5 flex items-baseline gap-1.5">
        <span class={["text-xl font-black tabular-nums", fpsColor]}>
          {fx.running ? Math.round(fx.fps) : "--"}
        </span>
        {#if fx.running && fx.fgMultiplier >= 2}
          <span class="text-[10px] font-semibold tabular-nums text-cyan-300">
            ({Math.round(fx.realFps)} base + {Math.round(fx.genFps)} gen)
          </span>
        {/if}
      </div>
    </div>

    <div class="h-7 w-px bg-white/12"></div>

    <!-- 1% Low -->
    <div class="flex flex-col leading-none">
      <span class="text-[9px] font-bold tracking-wider text-zinc-400 uppercase">
        1% LOW
      </span>
      <span class="mt-0.5 text-sm font-bold tabular-nums text-zinc-100">
        {fx.running ? Math.round(fx.fps1Low) : "--"}
      </span>
    </div>

    <!-- Frame-Time avg / max -->
    <div class="flex flex-col leading-none">
      <span class="text-[9px] font-bold tracking-wider text-zinc-400 uppercase">
        FRAME-TIME
      </span>
      <span class="mt-0.5 text-sm font-bold tabular-nums text-sky-300">
        {fx.running ? fx.frameMs.toFixed(1) : "--"}<span class="text-[10px] text-zinc-400">ms</span>
        {#if fx.running && fx.frameMsMax > 0}
          <span class="ml-1 text-[10px] text-zinc-400">
            (max {fx.frameMsMax.toFixed(0)})
          </span>
        {/if}
      </span>
    </div>

    <div class="h-7 w-px bg-white/12"></div>

    <!-- DLSS 5 NR Status -->
    <div class="flex flex-col leading-none">
      <div class="flex items-center gap-1.5">
        <span
          class={[
            "inline-block h-1.5 w-1.5 rounded-full",
            nr.enabled ? "bg-violet-400" : "bg-zinc-500",
          ]}
        ></span>
        <span class="text-[9px] font-bold tracking-wider text-violet-300 uppercase">
          {nr.enabled ? `DLSS5 · ${modelShort}` : "DLSS5 OFF"}
        </span>
      </div>
      <span class="mt-0.5 text-xs font-bold tabular-nums text-zinc-200">
        {#if nr.enabled}
          {nr.gpuMs > 0 ? `${nr.gpuMs.toFixed(2)} ms` : "ACO"} · {Math.round((nrCfg?.resolutionScale ?? 0.58) * 100)}%
          {#if fx.turboBypass}
            <span class="ml-1 rounded bg-emerald-500/25 px-1 py-0.5 text-[9px] text-emerald-300">
              TURBO
            </span>
          {/if}
        {:else}
          {fx.running ? "MDT-FX" : "En espera"}
        {/if}
        {#if fx.fgMultiplier >= 2}
          <span class="ml-1 rounded bg-cyan-500/25 px-1 py-0.5 text-[9px] text-cyan-200">
            MDT-FG {fx.fgMultiplier}x
          </span>
        {/if}
        {#if fx.latencyBoost}
          <span class="ml-1 rounded bg-amber-500/25 px-1 py-0.5 text-[9px] text-amber-200">
            LOW-LAT
          </span>
        {/if}
      </span>
    </div>
  </div>
{/if}
