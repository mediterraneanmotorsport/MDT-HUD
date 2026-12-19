<script lang="ts">
  import { compoundStyle } from "../../lib/brands";
  import { config, themeVariant, type Units } from "../../lib/config.svelte";
  import { stintLapsLeft, wearAtStintEnd } from "../../lib/estimates";
  import { pressure, pressureUnit, temp } from "../../lib/format";
  import { useLive } from "../../lib/live.svelte";
  import type { Wheel } from "../../lib/types";
  import { tyreHue, tyreState } from "../../lib/tyreWindow";

  const live = useLive();

  let { opts, units }: { opts: Record<string, any>; units: Units; edit: boolean } = $props();

  const p = $derived(live.snap?.player);
  const st = $derived(live.snap?.strategy);
  const me = $derived(live.snap?.vehicles.find((v) => v.isPlayer));
  const layer = $derived<"surface" | "core" | "carcass" | "both">(opts.tempLayer ?? "surface");
  /** Left / centre / right temperatures of the chosen layer (the carcass is one value for the whole tyre). */
  function zonesOf(w: Wheel): number[] {
    if (layer === "core") return w.innerTemp;
    if (layer === "carcass") return [w.carcassTemp, w.carcassTemp, w.carcassTemp];
    return w.surfaceTemp;
  }

  /** Blue below 60 °C, green in temperature (60-95, best at 75-80), red from 95 (lib/tyreWindow.ts). */
  function tempColor(t: number, _optimal?: number) {
    return `hsl(${tyreHue(t)} 65% 42%)`;
  }

  /** Cold blue → green in the working range → orange → red when overheating. */
  function brakeColor(t: number) {
    const stops: [number, number][] = [
      [150, 215],
      [350, 140],
      [700, 140],
      [850, 35],
      [1000, 0],
    ];
    let hue = t <= stops[0][0] ? stops[0][1] : stops[stops.length - 1][1];
    for (let k = 1; k < stops.length; k++) {
      const [t0, h0] = stops[k - 1];
      const [t1, h1] = stops[k];
      if (t > t0 && t <= t1) hue = h0 + ((t - t0) / (t1 - t0)) * (h1 - h0);
    }
    return `hsl(${hue} 65% 42%)`;
  }

  /** Tread left when the stint ends at the average rate, null without data. */
  function stintEndWear(w: Wheel, i: number) {
    const rate = st?.tyreWearPerLap?.[i] ?? 0;
    const laps = st ? stintLapsLeft(st) : null;
    if (!st?.tyreSamples || rate <= 0 || laps == null) return null;
    return wearAtStintEnd(w.wear, rate, laps);
  }

  const compounds = $derived(p?.wheels.map((w) => w.compound) ?? []);
  const mixed = $derived(new Set(compounds).size > 1);
  const compound = $derived(compoundStyle(compounds[0] ?? ""));

  function windowBadge(w: Wheel): { label: string; cls: string } {
    const zones = zonesOf(w);
    const state = tyreState((zones[0] + zones[1] + zones[2]) / 3);
    if (state === "cold") return { label: "FRÍO", cls: "bg-sky-500/25 text-sky-300 border-sky-400/50" };
    if (state === "hot") return { label: "CAL", cls: "bg-bad/25 text-bad border-bad/50" };
    return { label: "ÓPT", cls: "bg-good/25 text-good border-good/50" };
  }

  const frontWearPct = $derived(
    p ? Math.round(((p.wheels[0].wear + p.wheels[1].wear) / 2) * 100) : 100,
  );
  const rearWearPct = $derived(
    p ? Math.round(((p.wheels[2].wear + p.wheels[3].wear) / 2) * 100) : 100,
  );
  const wearDiff = $derived(frontWearPct - rearWearPct); // negative = front more worn (understeer), positive = rear more worn (oversteer)
  const tv = $derived(themeVariant(config.value.general.theme));
  const CORNERS = ["DI", "DD", "TI", "TD"];
  /** Everything the APEX / QUANTUM / AURA layouts show for one corner. */
  function corner(w: Wheel, i: number) {
    const zones = zonesOf(w);
    const avg = (zones[0] + zones[1] + zones[2]) / 3;
    const rate = st?.tyreSamples ? st.tyreWearPerLap[i] : 0;
    const limitFrac = (opts.wearLimit ?? 30) / 100;
    const lapsToLimit = rate > 0 ? Math.max(0, (w.wear - limitFrac) / rate) : null;
    return {
      zones,
      avg,
      avgText: Math.round(temp(avg, units)),
      color: tempColor(avg, w.optimalTemp),
      wear: w.wear,
      wearPct: Math.round(w.wear * 100),
      low: w.wear <= limitFrac,
      press: w.flat ? "PINCHADO" : `${pressure(w.pressure, units).toFixed(units === "imperial" ? 1 : 0)}${pressureUnit(units)}`,
      win: windowBadge(w),
      brakeText: Math.round(temp(w.brakeTemp, units)),
      brakeCol: brakeColor(w.brakeTemp),
      laps: lapsToLimit,
    };
  }
  const corners = $derived(p ? p.wheels.map((w, i) => corner(w, i)) : []);
  const lockupPulseEnabled = $derived(config.value.general.animations?.absTcLockupPulse ?? true);
  function wheelPulseClass(idx: number): string {
    if (!lockupPulseEnabled || !p) return "";
    if (idx < 2 && p.absActive) return "mdt-anim-lockup-pulse ring-2 ring-sky-400 shadow-[0_0_12px_#38bdf8]";
    if (idx >= 2 && p.tcActive) return "mdt-anim-lockup-pulse ring-2 ring-amber-400 shadow-[0_0_12px_#f59e0b]";
    return "";
  }
</script>

{#snippet pressureLabel(w: Wheel)}
  {@const win = windowBadge(w)}
  <div class={["flex items-center justify-center gap-1 text-center text-[11px] leading-none", w.flat ? "font-bold text-bad" : "text-muted"]} title="Presión y ventana térmica">
    {#if w.flat}
      PINCHADO
    {:else}
      <span>{pressure(w.pressure, units).toFixed(units === "imperial" ? 1 : 0)}<span class="ml-px text-[9px]">{pressureUnit(units)}</span></span>
      <span class={["rounded border px-1 py-px text-[8px] font-extrabold", win.cls]}>{win.label}</span>
    {/if}
  </div>
{/snippet}

<!-- Tyre seen from above: stripes coloured by the left / centre / right temperature, with their average on top. -->
{#snippet tyre(w: Wheel, idx: number)}
  {@const zones = zonesOf(w)}
  {@const avg = (zones[0] + zones[1] + zones[2]) / 3}
  {@const core = (w.innerTemp[0] + w.innerTemp[1] + w.innerTemp[2]) / 3}
  <div class={["relative flex h-[58px] w-[42px] overflow-hidden rounded-[8px] bg-black transition-shadow", wheelPulseClass(idx)]} class:opacity-40={w.detached}>
    {#each zones as t}
      <div class="flex-1" style:background={tempColor(t, w.optimalTemp)}></div>
    {/each}
    <div class="absolute inset-0 flex flex-col items-center justify-center leading-none text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]">
      <span class="relative text-[15px] font-semibold">{Math.round(temp(avg, units))}<span class="absolute left-full">°</span></span>
      {#if layer === "both"}
        <span class="relative mt-1 text-[11px] opacity-80" title="Core">{Math.round(temp(core, units))}<span class="absolute left-full">°</span></span>
      {/if}
    </div>
  </div>
{/snippet}

<!-- Brake on the inboard side: a short bar coloured by its temperature, with the value right above it. -->
{#snippet brake(w: Wheel)}
  <div class="flex h-[58px] flex-col items-center justify-center gap-1 px-1" title="Temperatura de frenos">
    <!-- The degree sign hangs outside so the digits stay centred over the bar. -->
    <span class="relative text-[10px] leading-none font-semibold text-muted">{Math.round(temp(w.brakeTemp, units))}<span class="absolute left-full text-[8px]">°</span></span>
    <div class="h-[24px] w-[7px] rounded-[2px]" style:background={brakeColor(w.brakeTemp)}></div>
  </div>
{/snippet}

{#snippet info(w: Wheel, i: number)}
  {@const rate = st?.tyreSamples ? st.tyreWearPerLap[i] : 0}
  {@const end = stintEndWear(w, i)}
  {@const limitFrac = (opts.wearLimit ?? 30) / 100}
  {@const lapsToLimit = rate > 0 ? Math.max(0, (w.wear - limitFrac) / rate) : null}
  {@const worn = (end != null && end <= limitFrac) || w.wear <= limitFrac}
  <div class={["flex h-full flex-col justify-center leading-tight whitespace-nowrap", i % 2 === 0 ? "items-end text-right" : "items-start"]}>
    <span class={["text-[17px] font-semibold", w.wear <= limitFrac && "text-bad"]} title="Vida restante">{Math.round(w.wear * 100)}<span class="text-[11px] font-normal text-muted">%</span></span>
    {#if opts.showWearRate}
      <span class="text-[12px] text-muted" title="Desgaste medio por vuelta">{rate > 0 ? `−${(rate * 100).toFixed(2)}` : "–"}<span class="text-[9px]">/vta</span></span>
      <span class={["text-[12px]", worn ? "text-warn" : "text-muted"]} title="Vida estimada al final del stint"
        >{end == null ? "–" : Math.round(end * 100)}<span class="text-[9px]">% fin</span></span
      >
    {/if}
    {#if (opts.showLapsLeft ?? true) && lapsToLimit != null}
      <span class={["text-[11px] font-semibold", lapsToLimit < 3 ? "text-bad" : "text-accent"]} title="Vueltas estimadas hasta el límite de desgaste">
        ~{lapsToLimit > 99 ? "99+" : lapsToLimit.toFixed(1)}<span class="text-[9px] font-normal">v</span>
      </span>
    {/if}
  </div>
{/snippet}

{#snippet axle(a: number, b: number)}
  <div class="grid grid-cols-[1fr_auto_auto_1fr] items-end gap-x-2.5">
    <div class="h-[58px]">{@render info(p!.wheels[a], a)}</div>
    {#each [a, b] as i}
      {@const w = p!.wheels[i]}
      <!-- Pressure above the tyre, brake on the inboard side with its temperature above it. -->
      <div class={["flex items-end gap-1.5", i === b && "flex-row-reverse"]}>
        <div class="flex flex-col items-center gap-1">
          {@render pressureLabel(w)}
          {@render tyre(w, i)}
        </div>
        {#if opts.showBrakes}{@render brake(w)}{/if}
      </div>
    {/each}
    <div class="h-[58px]">{@render info(p!.wheels[b], b)}</div>
  </div>
{/snippet}

{#snippet balanceRow()}
    <!-- Equilibrio de Desgaste Delantero vs Trasero -->
    <div class="mt-2.5 flex items-center justify-between rounded-md bg-black/30 px-2 py-1 text-[10px]">
      <span class="font-semibold text-muted">BAL D/T: <b class="text-fg">{frontWearPct}%</b> / <b class="text-fg">{rearWearPct}%</b></span>
      {#if wearDiff <= -4}
        <span class="font-bold text-warn">Subviraje (Del. {wearDiff}%)</span>
      {:else if wearDiff >= 4}
        <span class="font-bold text-bad">Sobreviraje (Tras. −{wearDiff}%)</span>
      {:else}
        <span class="font-bold text-good">Equilibrado ({wearDiff >= 0 ? `+${wearDiff}` : wearDiff}%)</span>
      {/if}
    </div>
    {#if opts.showWearRate && st && !st.tyreSamples}
      <div class="mt-1.5 text-[10px] text-faint">El desgaste aparece tras una vuelta con bandera verde.</div>
    {/if}
{/snippet}

{#snippet compoundTag()}
    {#if compounds.some(Boolean)}
      <span class="flex items-center gap-1.5 text-[12px] text-muted">
        {#if mixed}
          <!-- One dot per corner, laid out like the car seen from above. -->
          <span class="grid grid-cols-2 gap-px">
            {#each compounds as c}
              <span class="h-1.5 w-1.5 rounded-full" style:background={compoundStyle(c).color}></span>
            {/each}
          </span>
          {[...new Set(compounds)].join("/")}{me ? ` · ${me.tyreLaps} vtas` : ""}
        {:else}
          <span class="h-2 w-2 rounded-full" style:background={compound.color}></span>
          {compounds[0]}{me ? ` · ${me.tyreLaps} vtas` : ""}
        {/if}
      </span>
    {/if}
{/snippet}

{#if tv === "apex"}
  <div class="hud w-[330px] px-3 pt-2.5 pb-3">
    <div class="mb-2 flex items-center justify-between">
      <span class="hud-title">Neumáticos{layer === "core" ? " · int." : ""}</span>
      {@render compoundTag()}
    </div>
    {#if p}
      <div class="grid grid-cols-2 gap-2">
        {#each corners as c, i}
          <div
            class={["relative flex gap-2 px-2 py-1.5", wheelPulseClass(i)]}
            style:clip-path="polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px)"
            style:background="linear-gradient(160deg, rgb(255 255 255 / 0.07), rgb(0 0 0 / 0.35))"
            class:opacity-40={p.wheels[i].detached}
          >
            <div class="flex h-[54px] gap-[2px]">
              {#each c.zones as z}
                <div class="w-[7px]" style:transform="skewX(-14deg)" style:background={tempColor(z, p.wheels[i].optimalTemp)}></div>
              {/each}
            </div>
            <div class="flex min-w-0 flex-1 flex-col justify-between leading-none">
              <div class="flex items-baseline justify-between">
                <span class="font-display text-[10px] font-bold text-[#c8ff00]/80 italic">{CORNERS[i]}</span>
                <span class={["rounded border px-1 text-[8px] font-extrabold", c.win.cls]}>{c.win.label}</span>
              </div>
              <span class={["font-display text-[26px] font-black italic tabular-nums", c.low && "text-bad"]}>{c.wearPct}<span class="text-[11px] text-white/50">%</span></span>
              <div class="flex justify-between font-display text-[11px] font-bold italic tabular-nums">
                <span>{c.avgText}°</span>
                <span class="text-white/60">{c.press}</span>
                {#if opts.showBrakes}<span style:color={c.brakeCol}>{c.brakeText}°</span>{/if}
              </div>
            </div>
          </div>
        {/each}
      </div>
      {@render balanceRow()}
    {:else}
      <div class="py-6 text-center text-sm text-muted">Sin coche</div>
    {/if}
  </div>
{:else if tv === "quantum"}
  <div class="hud w-[330px] px-3 pt-2.5 pb-3 font-mono">
    <div class="mb-1 flex items-center justify-between">
      <span class="hud-title">TYRE_SCAN{layer === "core" ? "·CORE" : ""}</span>
      {@render compoundTag()}
    </div>
    {#if p}
      <!-- Full 330 px width (cancelling the panel's padding): the tyres and callouts are placed in
           the SVG's 330×176 coordinates, so the box must match it or the car shrinks under them. -->
      <div class="relative -mx-3 h-[176px] w-[330px]">
        <!-- wireframe car -->
        <svg viewBox="0 0 330 176" class="absolute inset-0">
          <path d="M140 18 Q165 6 190 18 L196 70 L200 120 Q200 160 165 168 Q130 160 130 120 L134 70 Z" fill="rgb(168 85 247 / 0.07)" stroke="rgb(34 211 238 / 0.55)" stroke-width="1.2" />
          <line x1="165" y1="10" x2="165" y2="168" stroke="rgb(167 139 250 / 0.2)" stroke-dasharray="2 3" />
          {#each [[118, 38, 96, 38], [212, 38, 234, 38], [118, 128, 96, 128], [212, 128, 234, 128]] as l}
            <line x1={l[0]} y1={l[1]} x2={l[2]} y2={l[3]} stroke="rgb(34 211 238 / 0.5)" stroke-width="1" />
          {/each}
        </svg>
        {#each corners as c, i}
          {@const left = i % 2 === 0}
          {@const top = i < 2}
          <!-- tyre on the car -->
          <div
            class={["absolute flex h-[46px] w-[18px] overflow-hidden rounded-[3px]", wheelPulseClass(i)]}
            style:left="{left ? 118 : 194}px"
            style:top="{top ? 15 : 105}px"
            style:box-shadow="0 0 8px {c.color}"
          >
            {#each c.zones as z}<div class="flex-1" style:background={tempColor(z, p.wheels[i].optimalTemp)}></div>{/each}
          </div>
          <!-- callout -->
          <div class={["absolute flex w-[92px] flex-col leading-tight", left ? "items-end text-right" : "items-start"]} style:left="{left ? 0 : 238}px" style:top="{top ? 12 : 102}px">
            <span class="text-[9px] tracking-[0.2em] text-cyan-300/80">{CORNERS[i]} · <span class={["rounded border px-0.5 text-[8px]", c.win.cls]}>{c.win.label}</span></span>
            <span class={["text-[20px] font-bold tabular-nums", c.low ? "text-bad" : "text-white"]}>{c.wearPct}<span class="text-[10px] text-white/50">%</span></span>
            <span class="text-[11px] tabular-nums" style:color={c.color}>{c.avgText}° <span class="text-white/55">{c.press}</span></span>
            {#if opts.showBrakes}<span class="text-[10px] tabular-nums" style:color={c.brakeCol}>BRK {c.brakeText}°</span>{/if}
          </div>
        {/each}
      </div>
      {@render balanceRow()}
    {:else}
      <div class="py-6 text-center text-sm text-muted">NO_CAR</div>
    {/if}
  </div>
{:else if tv === "aura"}
  <div class="hud w-[300px] px-4 pt-3 pb-3.5">
    <div class="mb-2 flex items-center justify-between">
      <span class="hud-title">Neumáticos{layer === "core" ? " · int." : ""}</span>
      {@render compoundTag()}
    </div>
    {#if p}
      <div class="grid grid-cols-2 gap-x-6 gap-y-3">
        {#each corners as c, i}
          <div class="flex items-center gap-3" class:opacity-40={p.wheels[i].detached}>
            <div
              class={["relative grid h-[62px] w-[62px] shrink-0 place-items-center rounded-full", wheelPulseClass(i)]}
              style:background="conic-gradient({c.low ? '#ff4646' : '#a7f3d0'} {c.wear * 360}deg, rgb(255 255 255 / 0.08) 0)"
            >
              <div class="grid h-[52px] w-[52px] place-items-center rounded-full" style:background="radial-gradient(circle at 50% 35%, {c.color}, rgb(4 13 14 / 0.9) 78%)" style:box-shadow="0 0 14px {c.color}">
                <span class="text-[15px] font-semibold text-white tabular-nums" style:text-shadow="0 1px 3px rgb(0 0 0 / 0.6)">{c.avgText}°</span>
              </div>
            </div>
            <div class="flex flex-col leading-tight">
              <span class="text-[9px] font-semibold tracking-[0.25em] text-emerald-200/60">{CORNERS[i]}</span>
              <span class={["text-[18px] font-light tabular-nums", c.low && "text-bad"]}>{c.wearPct}<span class="text-[10px] text-white/50">%</span></span>
              <span class="text-[10px] text-white/55 tabular-nums">{c.press}</span>
              {#if opts.showBrakes}<span class="text-[10px] tabular-nums" style:color={c.brakeCol}>● {c.brakeText}°</span>{/if}
            </div>
          </div>
        {/each}
      </div>
      {@render balanceRow()}
    {:else}
      <div class="py-6 text-center text-sm text-muted">Sin coche</div>
    {/if}
  </div>
{:else}
<div class={["hud p-3 transition-all duration-150", opts.showBrakes ? "w-[344px]" : "w-[290px]"]}>
  <div class="mb-2 flex items-center justify-between">
    <span class="hud-title">Neumáticos{layer === "core" ? " · int." : ""}</span>
    {#if compounds.some(Boolean)}
      <span class="flex items-center gap-1.5 text-[12px] text-muted">
        {#if mixed}
          <!-- One dot per corner, laid out like the car seen from above. -->
          <span class="grid grid-cols-2 gap-px">
            {#each compounds as c}
              <span class="h-1.5 w-1.5 rounded-full" style:background={compoundStyle(c).color}></span>
            {/each}
          </span>
          {[...new Set(compounds)].join("/")}{me ? ` · ${me.tyreLaps} vtas` : ""}
        {:else}
          <span class="h-2 w-2 rounded-full" style:background={compound.color}></span>
          {compounds[0]}{me ? ` · ${me.tyreLaps} vtas` : ""}
        {/if}
      </span>
    {/if}
  </div>
  {#if p}
    <div class="flex flex-col gap-3">
      {@render axle(0, 1)}
      {@render axle(2, 3)}
    </div>
    <!-- Equilibrio de Desgaste Delantero vs Trasero -->
    <div class="mt-2.5 flex items-center justify-between rounded-md bg-black/30 px-2 py-1 text-[10px]">
      <span class="font-semibold text-muted">BAL D/T: <b class="text-fg">{frontWearPct}%</b> / <b class="text-fg">{rearWearPct}%</b></span>
      {#if wearDiff <= -4}
        <span class="font-bold text-warn">Subviraje (Del. {wearDiff}%)</span>
      {:else if wearDiff >= 4}
        <span class="font-bold text-bad">Sobreviraje (Tras. −{wearDiff}%)</span>
      {:else}
        <span class="font-bold text-good">Equilibrado ({wearDiff >= 0 ? `+${wearDiff}` : wearDiff}%)</span>
      {/if}
    </div>
    {#if opts.showWearRate && st && !st.tyreSamples}
      <div class="mt-1.5 text-[10px] text-faint">El desgaste aparece tras una vuelta con bandera verde.</div>
    {/if}
  {:else}
    <div class="py-6 text-center text-sm text-muted">Sin coche</div>
  {/if}
</div>
{/if}
