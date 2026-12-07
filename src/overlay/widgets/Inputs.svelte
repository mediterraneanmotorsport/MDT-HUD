<script lang="ts">
  import { config, themeVariant, type Units } from "../../lib/config.svelte";
  import { useLive } from "../../lib/live.svelte";

  const live = useLive();

  let { opts }: { opts: Record<string, any>; units: Units; edit: boolean } = $props();

  const HEIGHT = 90;
  const tv = $derived(themeVariant(config.value.general.theme));
  /** Trace colours / stroke per theme (APEX lime+red, QUANTUM cyan+magenta glow, AURA soft fills). */
  const STYLE = {
    apex: { thr: "#c8ff00", brk: "#ff3b30", w: 3, glow: 0, fill: false, grid: "rgb(200 255 0 / 0.08)" },
    quantum: { thr: "#22d3ee", brk: "#e879f9", w: 2, glow: 8, fill: false, grid: "rgb(167 139 250 / 0.14)" },
    aura: { thr: "#34d399", brk: "#f472b6", w: 2, glow: 0, fill: true, grid: "rgb(255 255 255 / 0.05)" },
  } as const;
  const width = $derived(Math.round(opts.width ?? 320));

  let canvas: HTMLCanvasElement | undefined = $state();
  // Ring buffer of [time, throttle, brake, steering].
  const samples: [number, number, number, number][] = [];
  let lastTime = NaN;

  $effect(() => {
    void tv;
    if (canvas && width) {
      draw(live.snap?.player?.elapsedTime ?? 0);
    }
  });

  $effect(() => {
    const snap = live.snap;
    const p = snap?.player;
    if (!snap || !p || p.elapsedTime === lastTime) return;
    lastTime = p.elapsedTime;
    const last = samples.at(-1);
    if (last && p.elapsedTime < last[0]) samples.length = 0; // session restart
    samples.push([p.elapsedTime, p.throttle, p.brake, p.steering]);
    const horizon = p.elapsedTime - (opts.seconds ?? 6);
    while (samples.length && samples[0][0] < horizon) samples.shift();
    draw(p.elapsedTime);
  });

  function draw(now: number) {
    const ctx = canvas?.getContext("2d");
    if (!ctx || !canvas) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== width * dpr) {
      canvas.width = width * dpr;
      canvas.height = HEIGHT * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, HEIGHT);

    const span = opts.seconds ?? 6;
    const xOf = (t: number) => width - ((now - t) / span) * width;
    const pad = 4;
    const yOf = (v: number) => HEIGHT - pad - v * (HEIGHT - pad * 2);

    const th = tv ? STYLE[tv] : null;
    ctx.strokeStyle = th ? th.grid : "rgb(255 255 255 / 0.07)";
    ctx.lineWidth = 1;
    for (const v of [0.25, 0.5, 0.75]) {
      ctx.beginPath();
      ctx.moveTo(0, yOf(v));
      ctx.lineTo(width, yOf(v));
      ctx.stroke();
    }

    const line = (idx: 1 | 2 | 3, color: string, map: (v: number) => number, w = 2, fill = false, glow = 0) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.lineJoin = "round";
      ctx.shadowColor = color;
      ctx.shadowBlur = glow;
      ctx.beginPath();
      samples.forEach((s, i) => {
        const x = xOf(s[0]);
        const y = yOf(map(s[idx]));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.shadowBlur = 0;
      if (fill && samples.length > 1) {
        ctx.lineTo(xOf(samples[samples.length - 1][0]), HEIGHT);
        ctx.lineTo(xOf(samples[0][0]), HEIGHT);
        ctx.closePath();
        const g = ctx.createLinearGradient(0, 0, 0, HEIGHT);
        g.addColorStop(0, color + "55");
        g.addColorStop(1, color + "00");
        ctx.fillStyle = g;
        ctx.fill();
      }
    };
    const css = getComputedStyle(document.documentElement);
    if (opts.showGhostTrace) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      line(2, "rgba(255, 255, 255, 0.35)", (v) => Math.min(1, v * 0.9), 1.5);
      ctx.restore();
    }
    if (opts.showSteering) line(3, "rgb(245 245 245 / 0.65)", (v) => (v + 1) / 2, 1.5);
    if (th) {
      line(1, th.thr, (v) => v, th.w, th.fill, th.glow);
      line(2, th.brk, (v) => v, th.w, th.fill, th.glow);
    } else {
      line(1, css.getPropertyValue("--color-throttle"), (v) => v);
      line(2, css.getPropertyValue("--color-brake"), (v) => v);
    }
  }
</script>

{#snippet bar(label: string, value: number, color: string)}
  {@const c = tv ? (label === "T" ? STYLE[tv].thr : label === "B" && color !== "var(--color-warn)" ? STYLE[tv].brk : color) : color}
  <div class="flex flex-col items-center gap-1">
    {#if tv === "apex"}
      <div class="relative w-3 flex-1 overflow-hidden" style:transform="skewX(-12deg)" style:background="rgb(255 255 255 / 0.07)">
        <div class="absolute inset-x-0 bottom-0" style:background={c} style:height="{value * 100}%"></div>
      </div>
    {:else if tv === "quantum"}
      <div class="relative w-2 flex-1 overflow-hidden rounded-[1px]" style:background="radial-gradient(circle, rgb(167 139 250 / 0.35) 0.8px, transparent 1.1px) 0 0 / 4px 4px">
        <div class="absolute inset-x-0 bottom-0" style:background={c} style:height="{value * 100}%" style:box-shadow="0 0 8px {c}"></div>
      </div>
    {:else if tv === "aura"}
      <div class="relative w-[5px] flex-1 overflow-hidden rounded-full" style:background="rgb(255 255 255 / 0.07)">
        <div class="absolute inset-x-0 bottom-0 rounded-full" style:background={c} style:height="{value * 100}%" style:box-shadow="0 0 10px {c}"></div>
      </div>
    {:else}
      <div class="relative w-2.5 flex-1 overflow-hidden rounded-full bg-hud-2">
        <div class="absolute inset-x-0 bottom-0 rounded-full" style:background={color} style:height="{value * 100}%"></div>
      </div>
    {/if}
    <span class="text-[10px] leading-none font-semibold text-muted">{label}</span>
  </div>
{/snippet}

<div class="hud flex gap-2 p-1.5">
  <canvas bind:this={canvas} style:width="{width}px" style:height="{HEIGHT}px" class="block"></canvas>
  {#if opts.showPedals ?? true}
    {@const p = live.snap?.player}
    <div class="flex gap-1.5 pr-1 pt-0.5" style:height="{HEIGHT}px">
      {#if opts.showClutch ?? true}
        {@render bar("C", p?.clutch ?? 0, "var(--color-clutch)")}
      {/if}
      {@render bar("B", p?.brake ?? 0, p?.absActive ? "var(--color-warn)" : "var(--color-brake)")}
      {@render bar("T", p?.throttle ?? 0, "var(--color-throttle)")}
    </div>
  {/if}
</div>
