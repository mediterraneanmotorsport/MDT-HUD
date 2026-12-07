<script lang="ts">
  import { config, themeVariant, type Units } from "../../lib/config.svelte";
  import { temp, tempUnit } from "../../lib/format";
  import { useLive } from "../../lib/live.svelte";

  const live = useLive();

  let { units }: { opts: Record<string, any>; units: Units; edit: boolean } = $props();

  const snap = $derived(live.snap);
  const w = $derived(snap?.session.weather);
  // Arrow points where the wind blows, relative to the car's heading (up = tailwind).
  const windAngle = $derived(w ? ((w.windDirection - (snap?.player?.yaw ?? 0)) * 180) / Math.PI : 0);

  const tv = $derived(themeVariant(config.value.general.theme));
  const BLADES = 20; // APEX wetness blades
  const speed = $derived(w ? (w.windSpeed * (units === "imperial" ? 2.237 : 3.6)).toFixed(0) : "0");
  const speedUnit = $derived(units === "imperial" ? "mph" : "km/h");
  // AURA orb: hue from clear (amber/teal) to rain (blue-violet).
  const orb = $derived.by(() => {
    if (!w) return "#34d399";
    const wet = Math.min(1, w.raining * 1.6 + w.darkCloud * 0.5);
    return `hsl(${160 + wet * 80} 80% ${62 - wet * 14}%)`;
  });

  function condition(rain: number, cloud: number) {
    if (rain > 0.6) return "Lluvia intensa";
    if (rain > 0.25) return "Lluvia";
    if (rain > 0.02) return "Lluvia ligera";
    if (cloud > 0.6) return "Cubierto";
    if (cloud > 0.25) return "Nublado";
    return "Despejado";
  }
</script>

{#if w && tv === "apex"}
  <!-- APEX: lime condition blade, slanted tiles, wetness as blades (min..max range dim, avg lit) -->
  <div class="hud w-[310px] p-2.5 text-sm">
    <div class="flex items-center justify-between">
      <span class="font-display px-2 py-0.5 text-[13px] font-black tracking-[0.12em] uppercase italic" style="background:#c8ff00;color:#0a0c0d;clip-path:polygon(6px 0,100% 0,calc(100% - 6px) 100%,0 100%)">{condition(w.raining, w.darkCloud)}</span>
      <span class="font-display text-[12px] font-bold italic">LLUVIA <span style="color:#c8ff00">{Math.round(w.raining * 100)}%</span></span>
    </div>
    <div class="mt-2 grid grid-cols-3 gap-1.5">
      {#each [{ l: "Aire", v: `${temp(w.ambientTemp, units).toFixed(1)}${tempUnit(units)}` }, { l: "Pista", v: `${temp(w.trackTemp, units).toFixed(1)}${tempUnit(units)}` }] as t (t.l)}
        <div class="hud-tile px-2 py-1">
          <div class="hud-label">{t.l}</div>
          <div class="font-display text-[17px] font-black italic tabular-nums">{t.v}</div>
        </div>
      {/each}
      <div class="hud-tile px-2 py-1">
        <div class="hud-label">Viento</div>
        <div class="font-display flex items-center gap-1 text-[17px] font-black italic tabular-nums">
          <svg width="13" height="13" viewBox="-6 -6 12 12" style:transform="rotate({windAngle}deg)"><path d="M0,-5 L3.5,3 L0,1.2 L-3.5,3Z" fill="#c8ff00" /></svg>
          {speed}<span class="text-[10px] text-muted">{speedUnit}</span>
        </div>
      </div>
    </div>
    <div class="mt-2">
      <div class="flex justify-between text-[11px]">
        <span class="hud-label">Humedad pista</span>
        <span class="font-display font-bold italic">{Math.round(w.avgWetness * 100)}% <span class="text-muted">{Math.round(w.minWetness * 100)}–{Math.round(w.maxWetness * 100)}</span></span>
      </div>
      <div class="mt-1 flex h-2.5 gap-[2px]">
        {#each Array(BLADES) as _, i}
          {@const f = (i + 0.5) / BLADES}
          <div class="flex-1 skew-x-[-18deg]" style:background={f <= w.avgWetness ? "#c8ff00" : f >= w.minWetness && f <= w.maxWetness ? "rgb(200 255 0 / 0.35)" : "rgb(255 255 255 / 0.08)"}></div>
        {/each}
      </div>
    </div>
  </div>
{:else if w && tv === "quantum"}
  <!-- QUANTUM: glowing wind compass + data cells + dotted wetness scan -->
  <div class="hud w-[310px] p-2.5 text-sm">
    <div class="flex items-center gap-3">
      <svg width="58" height="58" viewBox="-30 -30 60 60" class="shrink-0">
        <circle r="26" fill="none" stroke="rgb(168 85 247 / 0.35)" stroke-width="1" />
        <circle r="18" fill="none" stroke="rgb(34 211 238 / 0.2)" stroke-width="1" stroke-dasharray="2 3" />
        {#each Array(12) as _, i}<line x1="0" y1="-26" x2="0" y2={i % 3 === 0 ? -21 : -24} stroke="rgb(167 139 250 / 0.6)" stroke-width="1" transform="rotate({i * 30})" />{/each}
        <g style:transform="rotate({windAngle}deg)" style="filter:drop-shadow(0 0 4px #22d3ee)">
          <path d="M0,-20 L6,6 L0,2 L-6,6Z" fill="#22d3ee" />
        </g>
        <text y="2" text-anchor="middle" class="font-mono" font-size="7" fill="#eef0ff" dy="16">{speed}</text>
      </svg>
      <div class="min-w-0 flex-1">
        <div class="flex items-baseline justify-between">
          <span class="font-mono text-[12px] font-bold tracking-[0.14em] uppercase" style="color:#22d3ee;text-shadow:0 0 8px rgb(34 211 238 / 0.7)">{condition(w.raining, w.darkCloud)}</span>
          <span class="font-mono text-[10px] text-violet-300/80">RAIN {Math.round(w.raining * 100)}%</span>
        </div>
        <div class="mt-1.5 grid grid-cols-2 gap-1">
          {#each [{ l: "AIR", v: temp(w.ambientTemp, units).toFixed(1) }, { l: "TRK", v: temp(w.trackTemp, units).toFixed(1) }] as t (t.l)}
            <div class="rounded-[3px] px-2 py-0.5" style="background:rgb(11 8 38 / 0.7);box-shadow:inset 0 0 0 1px rgb(168 85 247 / 0.3)">
              <span class="font-mono text-[9px] tracking-[0.2em] text-cyan-300/75">{t.l}</span>
              <span class="ml-1 font-mono text-[16px] font-bold tabular-nums" style="text-shadow:0 0 8px rgb(168 85 247 / 0.6)">{t.v}{tempUnit(units)}</span>
            </div>
          {/each}
        </div>
        <div class="mt-0.5 text-right font-mono text-[9px] tracking-[0.2em] text-cyan-300/60">WIND {speedUnit.toUpperCase()}</div>
      </div>
    </div>
    <div class="mt-2">
      <div class="flex justify-between font-mono text-[10px] tracking-[0.16em] text-cyan-300/75">
        <span>WETNESS</span><span class="text-fg">{Math.round(w.avgWetness * 100)}% · {Math.round(w.minWetness * 100)}–{Math.round(w.maxWetness * 100)}</span>
      </div>
      <div class="relative mt-1 h-2 overflow-hidden rounded-full">
        <div class="absolute h-full" style:left="{w.minWetness * 100}%" style:width="{(w.maxWetness - w.minWetness) * 100}%" style="background:rgb(168 85 247 / 0.35)"></div>
        <div class="absolute h-full" style:width="{w.avgWetness * 100}%" style="background:linear-gradient(90deg,#a855f7,#22d3ee);box-shadow:0 0 8px #22d3ee"></div>
      </div>
    </div>
  </div>
{:else if w && tv === "aura"}
  <!-- AURA: condition orb whose colour follows the weather, soft pills, gradient wetness -->
  <div class="hud w-[310px] p-3 text-sm">
    <div class="flex items-center gap-3">
      <div class="relative h-12 w-12 shrink-0 rounded-full" style:background="radial-gradient(circle at 35% 30%, #ffffffcc, {orb} 45%, transparent 75%)" style:box-shadow="0 0 22px {orb}"></div>
      <div class="min-w-0 flex-1">
        <div class="font-display text-[15px] font-semibold">{condition(w.raining, w.darkCloud)}</div>
        <div class="text-[11px] tracking-[0.18em] text-emerald-100/70 uppercase">Lluvia {Math.round(w.raining * 100)}%</div>
      </div>
    </div>
    <div class="mt-2.5 flex gap-1.5">
      {#each [{ l: "Aire", v: `${temp(w.ambientTemp, units).toFixed(1)}${tempUnit(units)}` }, { l: "Pista", v: `${temp(w.trackTemp, units).toFixed(1)}${tempUnit(units)}` }] as t (t.l)}
        <div class="flex flex-1 items-baseline justify-between rounded-full px-3 py-1" style="background:rgb(255 255 255 / 0.06)">
          <span class="hud-label">{t.l}</span><span class="font-display font-semibold tabular-nums">{t.v}</span>
        </div>
      {/each}
      <div class="flex items-center gap-1 rounded-full px-3 py-1" style="background:rgb(255 255 255 / 0.06)">
        <svg width="12" height="12" viewBox="-6 -6 12 12" style:transform="rotate({windAngle}deg)"><path d="M0,-5 L3.5,3 L0,1.2 L-3.5,3Z" fill="#6ee7b7" /></svg>
        <span class="font-display font-semibold tabular-nums">{speed}</span><span class="text-[10px] text-muted">{speedUnit}</span>
      </div>
    </div>
    <div class="mt-2.5">
      <div class="flex justify-between text-[11px]">
        <span class="hud-label">Humedad pista</span>
        <span class="font-semibold">{Math.round(w.avgWetness * 100)}% <span class="text-muted">({Math.round(w.minWetness * 100)}–{Math.round(w.maxWetness * 100)})</span></span>
      </div>
      <div class="relative mt-1 h-2 rounded-full" style="background:rgb(255 255 255 / 0.07)">
        <div class="absolute h-full rounded-full" style:left="{w.minWetness * 100}%" style:width="{(w.maxWetness - w.minWetness) * 100}%" style="background:rgb(56 189 248 / 0.25)"></div>
        <div class="absolute h-full rounded-full" style:width="{Math.max(2, w.avgWetness * 100)}%" style="background:linear-gradient(90deg,#34d399,#38bdf8,#a78bfa);box-shadow:0 0 10px rgb(56 189 248 / 0.5)"></div>
      </div>
    </div>
  </div>
{:else}
<div class="hud w-[310px] p-2.5 text-sm">
  {#if w}
    <div class="flex items-baseline justify-between">
      <span class="hud-title">{condition(w.raining, w.darkCloud)}</span>
      <span class="text-muted">Lluvia {Math.round(w.raining * 100)}%</span>
    </div>
    <div class="mt-2 grid grid-cols-3 gap-1.5 text-center">
      <div class="hud-tile py-1">
        <div class="hud-label">Aire</div>
        <div class="font-semibold">{temp(w.ambientTemp, units).toFixed(1)}{tempUnit(units)}</div>
      </div>
      <div class="hud-tile py-1">
        <div class="hud-label">Pista</div>
        <div class="font-semibold">{temp(w.trackTemp, units).toFixed(1)}{tempUnit(units)}</div>
      </div>
      <div class="flex flex-col items-center hud-tile py-1">
        <div class="hud-label">Viento</div>
        <div class="flex items-center gap-1 font-semibold">
          <svg width="12" height="12" viewBox="-6 -6 12 12" style:transform="rotate({windAngle}deg)">
            <path d="M0,-5 L3.5,3 L0,1.2 L-3.5,3Z" fill="currentColor" />
          </svg>
          {(w.windSpeed * (units === "imperial" ? 2.237 : 3.6)).toFixed(0)}
          <span class="text-[10px] text-muted">{units === "imperial" ? "mph" : "km/h"}</span>
        </div>
      </div>
    </div>
    <div class="mt-2">
      <div class="flex justify-between text-[12px]">
        <span class="text-muted">Humedad en pista</span>
        <span>{Math.round(w.avgWetness * 100)}% <span class="text-muted">({Math.round(w.minWetness * 100)}–{Math.round(w.maxWetness * 100)})</span></span>
      </div>
      <div class="relative mt-1 h-1.5 rounded-full bg-hud-2">
        <div class="absolute h-full rounded-full bg-accent/40" style:left="{w.minWetness * 100}%" style:width="{(w.maxWetness - w.minWetness) * 100}%"></div>
        <div class="absolute h-full w-1 rounded-full bg-accent" style:left="{w.avgWetness * 100}%"></div>
      </div>
    </div>
  {:else}
    <div class="py-3 text-center text-muted">Sin sesión</div>
  {/if}
</div>
{/if}
