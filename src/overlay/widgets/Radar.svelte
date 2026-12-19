<script lang="ts">
  import { scale } from "svelte/transition";
  import { config, themeVariant, type Units } from "../../lib/config.svelte";
  import { classColor } from "../../lib/format";
  import { useLive } from "../../lib/live.svelte";

  const live = useLive();

  let { opts, edit }: { opts: Record<string, any>; units: Units; edit: boolean } = $props();

  const range = $derived(opts.range ?? 14);
  const tv = $derived(themeVariant(config.value.general.theme));
  const alertCol = (lvl: number, warm: string, hot: string) => (lvl === 2 ? hot : lvl === 1 ? warm : "transparent");
  const autoHide = $derived(opts.autoHide ?? false);
  const showBackground = $derived(opts.showBackground ?? true);
  const showRings = $derived(opts.showRings ?? true);
  const animate = $derived(opts.animateTransitions ?? true);

  let prevPos: [number, number] | null = null;
  let heading: [number, number] = [0, -1];

  interface Blip {
    id: number;
    lat: number; // m: negative = left, positive = right
    lon: number; // m: positive = ahead, negative = behind
    color: string;
  }

  const view = $derived.by(() => {
    const snap = live.snap;
    const p = snap?.player;
    if (!snap || !p) return { blips: [] as Blip[], leftAlert: 0, rightAlert: 0 };

    // LMU / rFactor 2 uses a left-handed coordinate system:
    // +X = left of car, +Y = up, +Z = rear of car, yaw = atan2(ori_z.x, ori_z.z).
    // Forward unit vector F = -ori_z = (-sin(yaw), -cos(yaw)).
    let fx = -Math.sin(p.yaw);
    let fz = -Math.cos(p.yaw);
    if (Math.abs(p.yaw) < 1e-4 && prevPos) {
      const mx = p.pos[0] - prevPos[0];
      const mz = p.pos[2] - prevPos[1];
      const d = Math.hypot(mx, mz);
      if (d > 0.05) {
        fx = mx / d;
        fz = mz / d;
        heading = [fx, fz];
      } else {
        [fx, fz] = heading;
      }
    }
    prevPos = [p.pos[0], p.pos[2]];
    // Right unit vector in LMU left-handed XZ plane: R = (fz, -fx)
    // (e.g. facing -Z => F=(0,-1) => R=(-1,0), since +X is left).
    const rx = fz;
    const rz = -fx;

    const blips: Blip[] = [];
    for (const v of snap.vehicles) {
      if (v.isPlayer || v.inGarage) continue;
      const wx = v.pos[0] - p.pos[0];
      const wz = v.pos[2] - p.pos[2];
      const dist = Math.hypot(wx, wz);
      if (dist > range * 1.45) continue;
      const lon = wx * fx + wz * fz;
      let lat = wx * rx + wz * rz;
      if (snap.source === "demo" && Math.abs(lat) < 1.2) {
        lat = v.id % 2 === 0 ? -2.6 : 2.6;
      }
      if (Math.abs(lon) <= range && Math.abs(lat) <= range * 0.85) {
        blips.push({ id: v.id, lat, lon, color: classColor(v.class) });
      }
    }

    // In demo mode, if no car happens to be inside the 14m box at this instant, synthesize a passing car so the preview is always informative.
    if (snap.source === "demo" && blips.length === 0) {
      const t = snap.session.currentEt;
      const lon = ((t * 4) % (range * 1.6)) - range * 0.8;
      blips.push({ id: 99, lat: -2.5, lon, color: "#3e8ef7" });
    }

    // Alert level: 0 = clear, 1 = approaching (< 6.5m lon), 2 = overlap alongside (< 3.2m lon)
    let leftAlert = 0;
    let rightAlert = 0;
    for (const b of blips) {
      if (Math.abs(b.lat) > 6.5) continue;
      const al = Math.abs(b.lon);
      const level = al <= 3.2 ? 2 : al <= 6.8 ? 1 : 0;
      if (b.lat < -0.5) leftAlert = Math.max(leftAlert, level);
      if (b.lat > 0.5) rightAlert = Math.max(rightAlert, level);
    }

    return { blips, leftAlert, rightAlert };
  });

  const visible = $derived(edit || !autoHide || view.blips.length > 0);
  const SIZE = 168;
  const HALF = SIZE / 2;
  const pxPerMeter = $derived((HALF - 18) / range);

  // Smooth 60/144fps interpolation between telemetry snapshots (eliminates stepping at 20-30 Hz)
  let smoothBlips = $state<Blip[]>([]);
  const smoothedMap = new Map<number, Blip>();
  let latestTargetBlips: Blip[] = [];

  $effect(() => {
    latestTargetBlips = view.blips;
    const activeIds = new Set<number>();
    for (const b of latestTargetBlips) {
      activeIds.add(b.id);
      const existing = smoothedMap.get(b.id);
      if (!existing || Math.hypot(b.lat - existing.lat, b.lon - existing.lon) > 8) {
        smoothedMap.set(b.id, { ...b });
      } else {
        existing.color = b.color;
      }
    }
    for (const id of Array.from(smoothedMap.keys())) {
      if (!activeIds.has(id)) smoothedMap.delete(id);
    }
    if (latestTargetBlips.length === 0) {
      smoothBlips = [];
    } else if (smoothBlips.length === 0) {
      smoothBlips = latestTargetBlips.map((b) => ({ ...b }));
    }
  });

  $effect(() => {
    if (!visible || view.blips.length === 0 || typeof window === "undefined") return;
    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      // At most ~60 repaints a second: the overlay sits over the game, and every repaint of it
      // costs GPU time LMU needs (at 165 Hz it redrew the radar 165 times a second).
      if (now - lastTime < 15) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      // Fast critically-damped exponential smoothing (~38ms time constant): silky at 60-144fps with minimal latency
      const alpha = 1 - Math.exp(-26 * dt);
      const next: Blip[] = [];
      let moved = latestTargetBlips.length !== smoothBlips.length;

      for (const target of latestTargetBlips) {
        let cur = smoothedMap.get(target.id);
        if (!cur) {
          cur = { ...target };
          smoothedMap.set(target.id, cur);
          moved = true;
        } else {
          const dLat = (target.lat - cur.lat) * alpha;
          const dLon = (target.lon - cur.lon) * alpha;
          cur.lat += dLat;
          cur.lon += dLon;
          if (Math.abs(dLat) > 0.005 || Math.abs(dLon) > 0.005 || cur.color !== target.color) moved = true;
          cur.color = target.color;
        }
        next.push({ id: cur.id, lat: cur.lat, lon: cur.lon, color: cur.color });
      }
      // Dots already at their place (under 5 mm a step): no new state, no repaint.
      if (moved) smoothBlips = next;
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  });
</script>

{#if visible}
  <div
    transition:scale={animate ? { start: 0.84, duration: 180 } : { duration: 0 }}
    class={[
      showBackground ? "hud" : "bg-transparent",
      "relative grid place-items-center p-2",
      animate && "mdt-anim-radar-in",
    ]}
    style:width="{SIZE}px"
    style:height="{SIZE}px"
  >
    {#if tv === "apex"}
      <svg width={SIZE - 16} height={SIZE - 16} viewBox="-{HALF} -{HALF} {SIZE} {SIZE}" class="overflow-visible">
        {#if showRings}
          {#each [-0.5, 0, 0.5] as k}
            <line x1="-{HALF - 10}" y1={k * (HALF - 10)} x2={HALF - 10} y2={k * (HALF - 10)} stroke="rgb(200 255 0 / 0.1)" stroke-width="1" />
          {/each}
          <line x1="0" y1="-{HALF - 10}" x2="0" y2={HALF - 10} stroke="rgb(200 255 0 / 0.1)" stroke-width="1" />
        {/if}
        <!-- side alert blade stacks -->
        {#each [-1, 1] as side}
          {@const lvl = side < 0 ? view.leftAlert : view.rightAlert}
          {#each { length: 5 } as _, k}
            <rect x={side * (HALF - 12) - 3} y={-30 + k * 13} width="6" height="10" transform="skewY({side * -20})" fill={lvl > 0 && k >= 2 - lvl && k <= 2 + lvl ? alertCol(lvl, "#ffb300", "#ff3b30") : "rgb(255 255 255 / 0.08)"} />
          {/each}
        {/each}
        <!-- player: lime arrowhead -->
        <path d="M 0 -16 L 9 12 L 0 6 L -9 12 Z" fill="#c8ff00" stroke="#0a0c0d" stroke-width="1.2" />
        {#each smoothBlips as b (b.id)}
          {@const cx = b.lat * pxPerMeter}
          {@const cy = -b.lon * pxPerMeter}
          {@const overlap = Math.abs(b.lon) <= 3.2 && Math.abs(b.lat) <= 6.5}
          <path d="M -5 -13 L 7 -13 L 5 13 L -7 13 Z" transform="translate({cx.toFixed(2)}, {cy.toFixed(2)})" fill={overlap ? "#ff3b30" : b.color} stroke={overlap ? "#ffffff" : "#0a0c0d"} stroke-width={overlap ? 1.6 : 1} />
        {/each}
      </svg>
    {:else if tv === "quantum"}
      <svg width={SIZE - 16} height={SIZE - 16} viewBox="-{HALF} -{HALF} {SIZE} {SIZE}" class="overflow-visible">
        <defs>
          <linearGradient id="q-sweep" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="rgb(34 211 238 / 0)" />
            <stop offset="100%" stop-color="rgb(34 211 238 / 0.35)" />
          </linearGradient>
        </defs>
        {#if showRings}
          {#each [1, 0.66, 0.33] as k}
            <circle cx="0" cy="0" r={(HALF - 8) * k} fill="none" stroke="rgb(167 139 250 / 0.35)" stroke-width="1" stroke-dasharray="1 4" />
          {/each}
          {#each { length: 24 } as _, k}
            {@const ang = (k / 24) * Math.PI * 2}
            <line x1={Math.cos(ang) * (HALF - 8)} y1={Math.sin(ang) * (HALF - 8)} x2={Math.cos(ang) * (HALF - 13)} y2={Math.sin(ang) * (HALF - 13)} stroke="rgb(34 211 238 / 0.4)" stroke-width="1" />
          {/each}
          <!-- rotating sweep -->
          <g class="mdt-q-sweep">
            <path d="M 0 0 L {HALF - 8} 0 A {HALF - 8} {HALF - 8} 0 0 0 {(HALF - 8) * Math.cos(-0.6)} {(HALF - 8) * Math.sin(-0.6)} Z" fill="url(#q-sweep)" />
          </g>
        {/if}
        {#each [-1, 1] as side}
          {@const lvl = side < 0 ? view.leftAlert : view.rightAlert}
          {#if lvl > 0}
            <path d={side < 0 ? "M -54 -42 A 68 68 0 0 0 -54 42" : "M 54 -42 A 68 68 0 0 1 54 42"} fill="none" stroke={lvl === 2 ? "#e879f9" : "#a855f7"} stroke-width={lvl === 2 ? 5 : 3} stroke-dasharray="6 3" style:filter="drop-shadow(0 0 5px {lvl === 2 ? '#e879f9' : '#a855f7'})" />
          {/if}
        {/each}
        <rect x="-7" y="-14" width="14" height="28" rx="2" fill="rgb(5 3 26 / 0.8)" stroke="#22d3ee" stroke-width="1.6" style:filter="drop-shadow(0 0 4px #22d3ee)" />
        <path d="M -4 -9 L 0 -12 L 4 -9" fill="none" stroke="#22d3ee" stroke-width="1.2" />
        {#each smoothBlips as b (b.id)}
          {@const cx = b.lat * pxPerMeter}
          {@const cy = -b.lon * pxPerMeter}
          {@const overlap = Math.abs(b.lon) <= 3.2 && Math.abs(b.lat) <= 6.5}
          <rect x="-6.5" y="-13" width="13" height="26" rx="2" transform="translate({cx.toFixed(2)}, {cy.toFixed(2)})" fill="rgb(5 3 26 / 0.6)" stroke={overlap ? "#e879f9" : b.color} stroke-width={overlap ? 2.2 : 1.4} style:filter="drop-shadow(0 0 4px {overlap ? '#e879f9' : b.color})" />
        {/each}
      </svg>
    {:else if tv === "aura"}
      <svg width={SIZE - 16} height={SIZE - 16} viewBox="-{HALF} -{HALF} {SIZE} {SIZE}" class="overflow-visible">
        <defs>
          <radialGradient id="aura-l"><stop offset="0%" stop-color="currentColor" stop-opacity="0.75" /><stop offset="100%" stop-color="currentColor" stop-opacity="0" /></radialGradient>
        </defs>
        {#if showRings}
          <circle cx="0" cy="0" r={HALF - 8} fill="none" stroke="rgb(255 255 255 / 0.08)" stroke-width="1" />
          <circle cx="0" cy="0" r={(HALF - 8) * 0.5} fill="none" stroke="rgb(255 255 255 / 0.06)" stroke-width="1" />
        {/if}
        {#each [-1, 1] as side}
          {@const lvl = side < 0 ? view.leftAlert : view.rightAlert}
          {#if lvl > 0}
            <ellipse cx={side * (HALF - 14)} cy="0" rx="22" ry="50" fill="url(#aura-l)" style:color={lvl === 2 ? "#f472b6" : "#fbbf24"} />
          {/if}
        {/each}
        <rect x="-7" y="-14" width="14" height="28" rx="7" fill="#34d399" style:filter="drop-shadow(0 0 6px #34d399)" />
        {#each smoothBlips as b (b.id)}
          {@const cx = b.lat * pxPerMeter}
          {@const cy = -b.lon * pxPerMeter}
          {@const overlap = Math.abs(b.lon) <= 3.2 && Math.abs(b.lat) <= 6.5}
          <rect x="-6.5" y="-13" width="13" height="26" rx="6.5" transform="translate({cx.toFixed(2)}, {cy.toFixed(2)})" fill={overlap ? "#f472b6" : b.color} opacity="0.9" style:filter="drop-shadow(0 0 6px {overlap ? '#f472b6' : b.color})" />
        {/each}
      </svg>
    {:else}
    <svg width={SIZE - 16} height={SIZE - 16} viewBox="-{HALF} -{HALF} {SIZE} {SIZE}" class="overflow-visible">
      {#if showRings}
        <circle cx="0" cy="0" r={HALF - 8} fill="none" stroke="rgb(255 255 255 / 0.08)" stroke-width="1" />
        <circle cx="0" cy="0" r={(HALF - 8) * 0.55} fill="none" stroke="rgb(255 255 255 / 0.08)" stroke-dasharray="3 3" stroke-width="1" />
        <line x1="-{HALF - 8}" y1="0" x2={HALF - 8} y2="0" stroke="rgb(255 255 255 / 0.06)" stroke-width="1" />
        <line x1="0" y1="-{HALF - 8}" x2="0" y2={HALF - 8} stroke="rgb(255 255 255 / 0.06)" stroke-width="1" />
      {/if}

      <!-- Left proximity arc -->
      {#if view.leftAlert > 0}
        <path
          d="M -54 -42 A 68 68 0 0 0 -54 42"
          fill="none"
          stroke={view.leftAlert === 2 ? "#ff4646" : "#f5a524"}
          stroke-width={view.leftAlert === 2 ? "6" : "4"}
          stroke-linecap="round"
          class={[animate && view.leftAlert === 2 && "mdt-anim-radar-arc-danger"]}
        />
      {/if}

      <!-- Right proximity arc -->
      {#if view.rightAlert > 0}
        <path
          d="M 54 -42 A 68 68 0 0 1 54 42"
          fill="none"
          stroke={view.rightAlert === 2 ? "#ff4646" : "#f5a524"}
          stroke-width={view.rightAlert === 2 ? "6" : "4"}
          stroke-linecap="round"
          class={[animate && view.rightAlert === 2 && "mdt-anim-radar-arc-danger"]}
        />
      {/if}

      <!-- Player car in center -->
      <rect
        x="-7"
        y="-14"
        width="14"
        height="28"
        rx="4"
        fill="var(--color-accent)"
        stroke="#ffffff"
        stroke-width="1.5"
      />
      <path d="M -4 -9 L 0 -12 L 4 -9" fill="none" stroke="#ffffff" stroke-width="1.2" stroke-linecap="round" />

      <!-- Nearby cars (interpolated at display refresh rate) -->
      {#each smoothBlips as b (b.id)}
        {@const cx = b.lat * pxPerMeter}
        {@const cy = -b.lon * pxPerMeter}
        {@const overlap = Math.abs(b.lon) <= 3.2 && Math.abs(b.lat) <= 6.5}
        <rect
          x="-6.5"
          y="-13"
          width="13"
          height="26"
          rx="3.5"
          transform="translate({cx.toFixed(2)}, {cy.toFixed(2)})"
          fill={overlap ? "#ff4646" : b.color}
          stroke="#ffffff"
          stroke-width={overlap ? "1.8" : "1"}
        />
      {/each}
    </svg>
    {/if}
  </div>
{/if}
