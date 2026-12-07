<script lang="ts">
  import { config, themeVariant, type Units } from "../../lib/config.svelte";
  import { fuel, fuelUnit, vePct } from "../../lib/format";
  import { useLive } from "../../lib/live.svelte";

  const live = useLive();

  let { opts, units }: { opts: Record<string, any>; units: Units; edit: boolean } = $props();

  const snap = $derived(live.snap);
  const p = $derived(snap?.player);
  const st = $derived(snap?.strategy);
  const hasVe = $derived((p?.virtualEnergy ?? 0) > 0);
  const n = (v: number, digits = 1) => (v > 0 && isFinite(v) ? v.toFixed(digits) : "–");
  const f = (v: number, digits = 1) => (v > 0 ? fuel(v, units).toFixed(digits) : "–");

  const fuelToAdd = $derived(st && p ? Math.max(0, st.fuelToFinish - p.fuel) : 0);
  const veToAdd = $derived(st && p ? Math.max(0, st.veToFinish - p.virtualEnergy) : 0);
  const limitingLaps = $derived.by(() => {
    if (!st) return 0;
    const vals = [st.lapsOfFuel, hasVe ? st.lapsOfVe : 0].filter((v) => v > 0);
    return vals.length ? Math.min(...vals) : 0;
  });
  const short = $derived(!!st && limitingLaps > 0 && st.lapsRemaining > limitingLaps);
  const fuelFrac = $derived(p && p.fuelCapacity > 0 ? p.fuel / p.fuelCapacity : 0);

  /** Resource the saver plans with: the chosen one, or whichever runs out first. */
  const saverEnergy = $derived.by(() => {
    if (!hasVe || !st) return false;
    if (opts.saverResource === "energy") return true;
    if (opts.saverResource === "fuel") return false;
    return st.lapsOfVe > 0 && (st.lapsOfFuel <= 0 || st.lapsOfVe <= st.lapsOfFuel);
  });

  /**
   * Per-lap usage that makes the stint last 0, 1 or 2 more laps than the current average allows.
   * Laps count line crossings from here, so the lap in progress counts as its remaining fraction.
   */
  const saver = $derived.by(() => {
    if (!st || !p) return null;
    const perLap = saverEnergy ? st.vePerLap : st.fuelPerLap;
    const left = saverEnergy ? p.virtualEnergy : p.fuel;
    if (perLap <= 0 || left <= 0) return null;
    const len = snap?.session.trackLength ?? 0;
    const frac = len > 0 ? Math.min(0.999, Math.max(0, p.lapDist / len)) : 0;
    const base = Math.max(1, Math.floor(left / perLap + frac));
    const finish = snap?.session.kind === "race" && st.lapsRemaining > 0 ? Math.round(st.lapsRemaining + frac) : null;
    const cols = [0, 1, 2].map((extra) => {
      const laps = base + extra;
      const target = left / (laps - frac);
      return { laps, target, save: perLap - target, finish: laps === finish };
    });
    return {
      cols,
      last: saverEnergy ? st.veLastLap : st.fuelLastLap,
      done: snap?.timing.stintLaps ?? 0,
      fullTank: saverEnergy ? 100 / vePct(perLap) : p.fuelCapacity / perLap,
    };
  });
  const tv = $derived(themeVariant(config.value.general.theme));
  const veFrac = $derived(p ? Math.max(0, Math.min(1, p.virtualEnergy)) : 0);
  // Rows shared by the APEX / QUANTUM / AURA layouts.
  const statRows = $derived([
    { label: "Por vuelta", f: f(st?.fuelPerLap ?? 0, 2), v: n(vePct(st?.vePerLap ?? 0), 2), wf: false, wv: false },
    ...(opts.showLast ? [{ label: "Última", f: f(st?.fuelLastLap ?? 0, 2), v: n(vePct(st?.veLastLap ?? 0), 2), wf: false, wv: false }] : []),
    { label: "Vueltas", f: n(st?.lapsOfFuel ?? 0), v: n(st?.lapsOfVe ?? 0), wf: false, wv: false },
    {
      label: "Para acabar",
      f: st?.fuelPerLap ? (fuelToAdd > 0 ? `+${f(fuelToAdd)}` : "OK") : "–",
      v: st?.vePerLap ? (veToAdd > 0 ? `+${n(vePct(veToAdd))}` : "OK") : "–",
      wf: fuelToAdd > 0,
      wv: veToAdd > 0,
    },
  ]);
  const Q_C = 2 * Math.PI * 30; // QUANTUM ring circumference (r = 30)
  const amount = (v: number, digits = 2) => (saverEnergy ? vePct(v).toFixed(digits) : fuel(v, units).toFixed(digits));
</script>

{#snippet meter(label: string, value: string, unit: string, frac: number)}
  <div>
    <div class="flex items-baseline justify-between">
      <span class="hud-label">{label}</span>
      <span><span class="hud-value text-[22px]">{value}</span> <span class="text-[11px] text-muted">{unit}</span></span>
    </div>
    <div class="mt-1 h-1 overflow-hidden rounded-full bg-hud-2">
      <div class="h-full rounded-full bg-white/80" style:width="{Math.min(1, frac) * 100}%"></div>
    </div>
  </div>
{/snippet}

{#snippet boxAlert()}
  {#if (opts.showPitAlert ?? true) && limitingLaps > 0 && limitingLaps < 2.2 && !p?.inPits}
    <span
      class={[
        "rounded px-1.5 py-0.5 font-display text-[11px] font-black tracking-wider uppercase",
        limitingLaps < 1.25 ? "animate-pulse bg-bad text-white shadow-[0_0_12px_var(--color-bad)]" : "bg-warn text-black",
      ]}
    >
      {limitingLaps < 1.25 ? "¡BOX ESTA VUELTA!" : "BOX PRONTO"}
    </span>
  {/if}
{/snippet}
{#snippet saverBlock()}
  {#if opts.showSaver && saver}
    <div class="mt-3 hud-tile px-2.5 py-2">
      <div class="flex items-baseline justify-between">
        <span class="hud-label">Ahorro · {saverEnergy ? "energía" : "comb."}</span>
        <span class="text-[11px] text-faint">{saverEnergy ? "%" : fuelUnit(units)} / vuelta</span>
      </div>
      <div class="mt-1 grid grid-cols-[auto_1fr_1fr_1fr] gap-x-3 gap-y-0.5 text-right">
        <span class="text-left text-muted" title="Vueltas que dura un depósito/batería lleno a tu media actual">Depósito lleno</span>
        <span class="col-span-3 font-semibold">{n(saver.fullTank)}<span class="ml-0.5 text-[11px] font-normal text-muted">vueltas</span></span>
        <span class="text-left text-muted" title="Vueltas en este stint, completadas / total en cada objetivo">Vueltas</span>
        {#each saver.cols as c, i}
          <span class={["font-semibold", c.finish ? "text-good" : "text-muted"]} title={c.finish ? "Llega hasta el final" : undefined}
            >{i === 0 ? `${saver.done}/` : ""}{saver.done + c.laps}{c.finish ? " fin" : ""}</span
          >
        {/each}
        <span class="text-left text-muted">Objetivo</span>
        {#each saver.cols as c}
          <span class="font-semibold">{amount(c.target)}</span>
        {/each}
        <span class="text-left text-muted" title="Ahorro por vuelta respecto a tu media">Ahorrar</span>
        {#each saver.cols as c}
          <span class={["font-semibold", c.save > 0 ? "text-warn" : "text-good"]}>{c.save > 0 ? "+" : "−"}{amount(Math.abs(c.save))}</span>
        {/each}
      </div>
    </div>
  {/if}

{/snippet}
{#snippet raceLaps()}
  <div class="mt-3 flex items-center justify-between rounded-md hud-tile px-2.5 py-1.5">
    <span class="text-muted">Vueltas rest. ({snap?.session.kind === "race" ? "carrera" : "sesión"})</span>
    <span class={["font-semibold", short && "text-bad"]}>{n(st?.lapsRemaining ?? 0)}</span>
  </div>
  {#if st && st.samples === 0}
    <div class="mt-1.5 text-[11px] text-faint">Las medias aparecen tras completar una vuelta limpia.</div>
  {/if}
{/snippet}

{#if tv === "apex"}
  <div class="hud w-[300px] px-3.5 pt-2.5 pb-3 text-[14px]">
    <div class="flex items-center justify-between">
      <div class="hud-title">Combustible{hasVe ? " · Energía" : ""}</div>
      {@render boxAlert()}
    </div>
    <div class="mt-1 flex items-end justify-between">
      <div>
        <div class="font-display text-[10px] font-bold tracking-[0.16em] text-[#c8ff00]/80 uppercase italic">Vueltas</div>
        <div class={["hud-value font-display text-[52px] leading-none font-black italic", short && "text-bad"]}>{n(limitingLaps)}</div>
      </div>
      <div class="flex flex-col items-end gap-1 pb-1">
        {#each [{ l: "COMB", v: p ? fuel(p.fuel, units).toFixed(1) : "–", u: fuelUnit(units), fr: fuelFrac, c: "#c8ff00" }, ...(hasVe ? [{ l: "ENERGÍA", v: vePct(p!.virtualEnergy).toFixed(1), u: "%", fr: veFrac, c: "#38bdf8" }] : [])] as m (m.l)}
          <div class="flex items-center gap-2">
            <span class="font-display text-[10px] font-bold text-white/50 italic">{m.l}</span>
            <div class="flex h-3 gap-[2px]">
              {#each { length: 12 } as _, k}
                <div class="w-[6px]" style:transform="skewX(-20deg)" style:background={(k + 1) / 12 <= m.fr + 0.04 ? (m.fr < 0.15 ? "#ff3b30" : m.c) : "rgb(255 255 255 / 0.08)"}></div>
              {/each}
            </div>
            <span class="w-[52px] text-right font-display text-[15px] font-bold italic tabular-nums">{m.v}<span class="text-[9px] text-white/50">{m.u}</span></span>
          </div>
        {/each}
      </div>
    </div>
    <div class="mt-2 flex flex-col gap-[3px]">
      <div class="grid grid-cols-[1fr_64px_64px] px-2 font-display text-[9px] font-bold tracking-[0.14em] text-white/40 uppercase italic">
        <span></span><span class="text-right">Comb.</span>{#if hasVe}<span class="text-right">Energía</span>{/if}
      </div>
      {#each statRows as r (r.label)}
        <div class="grid grid-cols-[1fr_64px_64px] items-center px-2 py-[3px]" style:clip-path="polygon(6px 0, 100% 0, calc(100% - 6px) 100%, 0 100%)" style:background="linear-gradient(90deg, rgb(200 255 0 / 0.08), rgb(255 255 255 / 0.02))">
          <span class="font-display text-[11px] font-bold tracking-[0.12em] text-[#c8ff00]/80 uppercase italic">{r.label}</span>
          <span class={["text-right font-display font-bold italic tabular-nums", r.wf && "text-warn"]}>{r.f}</span>
          {#if hasVe}<span class={["text-right font-display font-bold italic tabular-nums", r.wv && "text-warn"]}>{r.v}</span>{/if}
        </div>
      {/each}
    </div>
    {@render saverBlock()}
    {@render raceLaps()}
  </div>
{:else if tv === "quantum"}
  <div class="hud w-[300px] px-3 pt-2.5 pb-3 font-mono text-[13px]">
    <div class="flex items-center justify-between">
      <div class="hud-title">FUEL{hasVe ? "_ENERGY" : ""}</div>
      {@render boxAlert()}
    </div>
    <div class={["mt-2 grid items-center gap-2", hasVe ? "grid-cols-[auto_auto_1fr]" : "grid-cols-[auto_1fr]"]}>
      {#each [{ l: "FUEL", v: p ? fuel(p.fuel, units).toFixed(1) : "–", u: fuelUnit(units), fr: fuelFrac, c: "#22d3ee" }, ...(hasVe ? [{ l: "VE", v: vePct(p!.virtualEnergy).toFixed(0), u: "%", fr: veFrac, c: "#e879f9" }] : [])] as m (m.l)}
        <div class="relative h-[78px] w-[78px]">
          <svg viewBox="0 0 80 80" class="absolute inset-0 -rotate-90">
            <circle cx="40" cy="40" r="30" fill="none" stroke="rgb(167 139 250 / 0.15)" stroke-width="6" stroke-dasharray="3 1.7" />
            <circle cx="40" cy="40" r="30" fill="none" stroke={m.fr < 0.15 ? "#ff4646" : m.c} stroke-width="6" stroke-dasharray="{Q_C * Math.min(1, m.fr)} {Q_C}" style:filter="drop-shadow(0 0 4px {m.c})" />
          </svg>
          <div class="absolute inset-0 flex flex-col items-center justify-center">
            <span class="text-[8px] tracking-[0.2em] text-white/50">{m.l}</span>
            <span class="text-[17px] leading-none font-bold tabular-nums">{m.v}</span>
            <span class="text-[8px] text-white/50">{m.u}</span>
          </div>
        </div>
      {/each}
      <div class="flex flex-col items-end">
        <span class="text-[9px] tracking-[0.2em] text-cyan-300/80">LAPS_LEFT</span>
        <span class={["hud-value text-[34px] leading-none font-bold", short && "text-bad"]} style:text-shadow="0 0 12px rgb(168 85 247 / 0.7)">{n(limitingLaps)}</span>
      </div>
    </div>
    <div class="mt-2 flex flex-col gap-0.5 text-[12px]">
      {#each statRows as r (r.label)}
        <div class="flex items-baseline gap-1">
          <span class="text-cyan-300/80 uppercase">{r.label}</span>
          <span class="flex-1 overflow-hidden whitespace-nowrap text-violet-300/25">································</span>
          <span class={["font-bold tabular-nums", r.wf ? "text-warn" : "text-white"]}>{r.f}</span>
          {#if hasVe}<span class={["w-[52px] text-right font-bold tabular-nums", r.wv ? "text-warn" : "text-fuchsia-200"]}>{r.v}</span>{/if}
        </div>
      {/each}
    </div>
    {@render saverBlock()}
    {@render raceLaps()}
  </div>
{:else if tv === "aura"}
  <div class="hud w-[290px] px-4 pt-3 pb-3.5 text-[14px]">
    <div class="flex items-center justify-between">
      <div class="hud-title">Combustible{hasVe ? " · Energía" : ""}</div>
      {@render boxAlert()}
    </div>
    <div class="mt-2 text-center">
      <div class={["hud-value text-[46px] leading-none font-light", short && "text-bad"]} style:text-shadow="0 0 16px rgb(52 211 153 / 0.5)">{n(limitingLaps)}</div>
      <div class="mt-0.5 text-[9px] font-semibold tracking-[0.3em] text-emerald-200/60 uppercase">vueltas restantes</div>
    </div>
    <div class="mt-3 flex flex-col gap-2">
      {#each [{ l: "Combustible", v: p ? `${fuel(p.fuel, units).toFixed(1)} ${fuelUnit(units)}` : "–", fr: fuelFrac, g: "linear-gradient(90deg, #10b981, #34d399)" }, ...(hasVe ? [{ l: "Energía virtual", v: `${vePct(p!.virtualEnergy).toFixed(1)} %`, fr: veFrac, g: "linear-gradient(90deg, #38bdf8, #a78bfa)" }] : [])] as m (m.l)}
        <div>
          <div class="flex items-baseline justify-between text-[11px]">
            <span class="font-semibold tracking-[0.18em] text-white/55 uppercase">{m.l}</span>
            <span class="font-light tabular-nums">{m.v}</span>
          </div>
          <div class="mt-1 h-[10px] overflow-hidden rounded-full" style:background="rgb(255 255 255 / 0.06)" style:box-shadow="inset 0 0 0 1px rgb(255 255 255 / 0.08)">
            <div class="h-full rounded-full transition-[width] duration-300" style:width="{Math.min(1, m.fr) * 100}%" style:background={m.fr < 0.15 ? "#ff4646" : m.g} style:box-shadow="0 0 12px rgb(52 211 153 / 0.55), inset 0 1px 0 rgb(255 255 255 / 0.35)"></div>
          </div>
        </div>
      {/each}
    </div>
    <div class="mt-3 grid grid-cols-2 gap-1.5">
      {#each statRows as r (r.label)}
        <div class="flex flex-col rounded-2xl px-2.5 py-1" style:background="rgb(255 255 255 / 0.045)">
          <span class="text-[9px] font-semibold tracking-[0.2em] text-emerald-200/60 uppercase">{r.label}</span>
          <span class="tabular-nums"><span class={[r.wf && "text-warn"]}>{r.f}</span>{#if hasVe}<span class="text-white/30"> · </span><span class={["text-violet-200", r.wv && "text-warn"]}>{r.v}</span>{/if}</span>
        </div>
      {/each}
    </div>
    {@render saverBlock()}
    {@render raceLaps()}
  </div>
{:else}
<div class="hud w-[280px] p-3 text-[14px]">
  <div class="flex items-center justify-between">
    <div class="hud-title">Combustible{hasVe ? " y energía" : ""}</div>
    {#if (opts.showPitAlert ?? true) && limitingLaps > 0 && limitingLaps < 2.2 && !p?.inPits}
      <span
        class={[
          "rounded px-1.5 py-0.5 font-display text-[11px] font-black tracking-wider uppercase",
          limitingLaps < 1.25 ? "animate-pulse bg-bad text-white shadow-[0_0_12px_var(--color-bad)]" : "bg-warn text-black",
        ]}
      >
        {limitingLaps < 1.25 ? "¡BOX ESTA VUELTA!" : "BOX PRONTO"}
      </span>
    {/if}
  </div>

  <div class={["mt-2 grid gap-3", hasVe ? "grid-cols-2" : "grid-cols-1"]}>
    {@render meter("Comb.", p ? fuel(p.fuel, units).toFixed(1) : "–", fuelUnit(units), fuelFrac)}
    {#if hasVe}{@render meter("Energía", vePct(p!.virtualEnergy).toFixed(1), "%", p!.virtualEnergy)}{/if}
  </div>

  <div class="mt-3 grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-1">
    <span></span>
    <span class="hud-label text-right">Comb.</span>
    {#if hasVe}<span class="hud-label text-right">Energía</span>{:else}<span></span>{/if}

    <span class="text-muted">Por vuelta</span>
    <span class="text-right font-semibold">{f(st?.fuelPerLap ?? 0, 2)}</span>
    {#if hasVe}<span class="text-right font-semibold">{n(vePct(st?.vePerLap ?? 0), 2)}</span>{:else}<span></span>{/if}

    {#if opts.showLast}
      <span class="text-muted">Última vuelta</span>
      <span class="text-right font-semibold">{f(st?.fuelLastLap ?? 0, 2)}</span>
      {#if hasVe}<span class="text-right font-semibold">{n(vePct(st?.veLastLap ?? 0), 2)}</span>{:else}<span></span>{/if}
    {/if}

    <span class="text-muted">Vueltas rest.</span>
    <span class="text-right font-semibold">{n(st?.lapsOfFuel ?? 0)}</span>
    {#if hasVe}<span class="text-right font-semibold">{n(st?.lapsOfVe ?? 0)}</span>{:else}<span></span>{/if}

    <span class="text-muted">Para acabar</span>
    <span class={["text-right font-semibold", fuelToAdd > 0 && "text-warn"]}>{st?.fuelPerLap ? (fuelToAdd > 0 ? `+${f(fuelToAdd)}` : "OK") : "–"}</span>
    {#if hasVe}<span class={["text-right font-semibold", veToAdd > 0 && "text-warn"]}
        >{st?.vePerLap ? (veToAdd > 0 ? `+${n(vePct(veToAdd))}` : "OK") : "–"}</span
      >{:else}<span></span>{/if}
  </div>

  {#if opts.showSaver && saver}
    <div class="mt-3 hud-tile px-2.5 py-2">
      <div class="flex items-baseline justify-between">
        <span class="hud-label">Ahorro · {saverEnergy ? "energía" : "comb."}</span>
        <span class="text-[11px] text-faint">{saverEnergy ? "%" : fuelUnit(units)} / vuelta</span>
      </div>
      <div class="mt-1 grid grid-cols-[auto_1fr_1fr_1fr] gap-x-3 gap-y-0.5 text-right">
        <span class="text-left text-muted" title="Vueltas que dura un depósito/batería lleno a tu media actual">Depósito lleno</span>
        <span class="col-span-3 font-semibold">{n(saver.fullTank)}<span class="ml-0.5 text-[11px] font-normal text-muted">vueltas</span></span>
        <span class="text-left text-muted" title="Vueltas en este stint, completadas / total en cada objetivo">Vueltas</span>
        {#each saver.cols as c, i}
          <span class={["font-semibold", c.finish ? "text-good" : "text-muted"]} title={c.finish ? "Llega hasta el final" : undefined}
            >{i === 0 ? `${saver.done}/` : ""}{saver.done + c.laps}{c.finish ? " fin" : ""}</span
          >
        {/each}
        <span class="text-left text-muted">Objetivo</span>
        {#each saver.cols as c}
          <span class="font-semibold">{amount(c.target)}</span>
        {/each}
        <span class="text-left text-muted" title="Ahorro por vuelta respecto a tu media">Ahorrar</span>
        {#each saver.cols as c}
          <span class={["font-semibold", c.save > 0 ? "text-warn" : "text-good"]}>{c.save > 0 ? "+" : "−"}{amount(Math.abs(c.save))}</span>
        {/each}
      </div>
    </div>
  {/if}

  <div class="mt-3 flex items-center justify-between rounded-md hud-tile px-2.5 py-1.5">
    <span class="text-muted">Vueltas rest. ({snap?.session.kind === "race" ? "carrera" : "sesión"})</span>
    <span class={["font-semibold", short && "text-bad"]}>{n(st?.lapsRemaining ?? 0)}</span>
  </div>
  {#if st && st.samples === 0}
    <div class="mt-1.5 text-[11px] text-faint">Las medias aparecen tras completar una vuelta limpia.</div>
  {/if}
</div>
{/if}
