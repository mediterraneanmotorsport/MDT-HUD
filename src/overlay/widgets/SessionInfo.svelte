<script lang="ts">
  import { config, themeVariant, type Units } from "../../lib/config.svelte";
  import { classColor, clock, sessionLabel, timeOfDay } from "../../lib/format";
  import { useLive } from "../../lib/live.svelte";

  const live = useLive();

  let {}: { opts: Record<string, any>; units: Units; edit: boolean } = $props();

  const snap = $derived(live.snap);
  const s = $derived(snap?.session);
  const me = $derived(snap?.vehicles.find((v) => v.isPlayer));
  const lapLimited = $derived(!!s && s.maxLaps > 0 && s.maxLaps < 10000 && s.endEt <= 0);
  const classSize = $derived(me ? (snap?.vehicles.filter((v) => v.class === me.class).length ?? 0) : 0);
  const tv = $derived(themeVariant(config.value.general.theme));

  // Shared data for the themed layouts: the session clock is the hero, the rest are stats.
  const timerLabel = $derived(s ? sessionLabel(s.kind) : "Sesión");
  const timerValue = $derived(
    !s ? "–" : lapLimited ? `${Math.min((me?.totalLaps ?? 0) + 1, s.maxLaps)} / ${s.maxLaps}` : clock(s.timeRemaining),
  );
  const stats = $derived.by(() => {
    const out: { label: string; value: string; sub?: string; dot?: string }[] = [];
    if (me) {
      out.push({ label: me.class, value: `P${me.classPlace}`, sub: `/ ${classSize}`, dot: classColor(me.class) });
      out.push({ label: "General", value: `P${me.place}` });
    }
    out.push({ label: "Vueltas", value: String(me?.totalLaps ?? 0) });
    out.push({ label: "Hora", value: s ? timeOfDay(s.timeOfDay) : "–" });
    return out;
  });
</script>

{#snippet stat(label: string, value: string)}
  <div>
    <div class="hud-label">{label}</div>
    <div class="hud-value mt-1 text-[22px]">{value}</div>
  </div>
{/snippet}

{#if tv === "apex"}
  <!-- APEX: lime timer blade + slanted stat cells separated by lime slashes -->
  <div class="hud flex w-max items-stretch py-0 pr-3 pl-0">
    <div
      class="flex flex-col justify-center py-2 pr-6 pl-4"
      style="background:#c8ff00;color:#0a0c0d;clip-path:polygon(0 0,100% 0,calc(100% - 14px) 100%,0 100%)"
    >
      <div class="font-display text-[10px] font-bold tracking-[0.18em] uppercase italic">{timerLabel}</div>
      <div class="font-display text-[26px] leading-none font-black italic tabular-nums">{timerValue}</div>
    </div>
    {#each stats as st (st.label)}
      <div class="flex items-center">
        <span class="mx-2 h-7 w-[3px] skew-x-[-18deg]" style="background:rgb(200 255 0 / 0.55)"></span>
        <div class="flex flex-col justify-center py-2">
          <div class="hud-label flex items-center gap-1.5">
            {#if st.dot}<span class="h-2 w-3 skew-x-[-18deg]" style:background={st.dot}></span>{/if}{st.label}
          </div>
          <div class="font-display text-[22px] leading-tight font-black italic tabular-nums">
            {st.value}{#if st.sub}<span class="text-[13px] text-muted"> {st.sub}</span>{/if}
          </div>
        </div>
      </div>
    {/each}
  </div>
{:else if tv === "quantum"}
  <!-- QUANTUM: data grid, indexed cells with a violet->cyan phase line, glowing timer -->
  <div class="hud flex w-max items-stretch gap-1 p-1.5">
    <div class="relative flex flex-col justify-center rounded-[3px] px-3 py-1.5" style="background:linear-gradient(135deg,rgb(168 85 247 / 0.28),rgb(34 211 238 / 0.14));box-shadow:inset 0 0 0 1px rgb(34 211 238 / 0.45),0 0 16px rgb(168 85 247 / 0.35)">
      <div class="font-mono text-[9px] tracking-[0.24em] text-cyan-300/80 uppercase">{timerLabel}</div>
      <div class="font-mono text-[24px] leading-none font-bold tabular-nums" style="text-shadow:0 0 10px rgb(34 211 238 / 0.8)">{timerValue}</div>
    </div>
    {#each stats as st, i (st.label)}
      <div class="relative flex min-w-[64px] flex-col justify-center rounded-[3px] px-2.5 py-1.5" style="background:rgb(11 8 38 / 0.7);box-shadow:inset 0 0 0 1px rgb(168 85 247 / 0.25)">
        <span class="absolute inset-x-1 top-0 h-px" style="background:linear-gradient(90deg,#a855f7,#22d3ee)"></span>
        <div class="flex items-center justify-between gap-2 font-mono text-[9px] tracking-[0.2em] text-cyan-300/75 uppercase">
          <span class="flex items-center gap-1">
            {#if st.dot}<span class="h-1.5 w-1.5 rounded-full" style:background={st.dot} style:box-shadow="0 0 6px {st.dot}"></span>{/if}{st.label}
          </span>
          <span class="text-violet-300/50">{String(i + 1).padStart(2, "0")}</span>
        </div>
        <div class="font-mono text-[20px] leading-tight font-bold tabular-nums" style="text-shadow:0 0 8px rgb(168 85 247 / 0.6)">
          {st.value}{#if st.sub}<span class="text-[12px] text-muted"> {st.sub}</span>{/if}
        </div>
      </div>
    {/each}
  </div>
{:else if tv === "aura"}
  <!-- AURA: soft pill, timer inside a glowing gradient capsule, stats as bubbles -->
  <div class="hud flex w-max items-center gap-2 rounded-full py-1.5 pr-4 pl-1.5">
    <div class="flex flex-col justify-center rounded-full px-4 py-1.5" style="background:linear-gradient(120deg,rgb(52 211 153 / 0.35),rgb(56 189 248 / 0.25) 55%,rgb(167 139 250 / 0.3));box-shadow:0 0 18px rgb(52 211 153 / 0.3),inset 0 1px 0 rgb(255 255 255 / 0.25)">
      <div class="text-[9px] font-semibold tracking-[0.22em] text-emerald-100/80 uppercase">{timerLabel}</div>
      <div class="font-display text-[22px] leading-none font-semibold tabular-nums">{timerValue}</div>
    </div>
    {#each stats as st (st.label)}
      <div class="flex flex-col items-center px-2">
        <div class="hud-label flex items-center gap-1.5">
          {#if st.dot}<span class="h-2 w-2 rounded-full" style:background={st.dot} style:box-shadow="0 0 8px {st.dot}"></span>{/if}{st.label}
        </div>
        <div class="font-display text-[20px] leading-tight font-semibold tabular-nums" style="text-shadow:0 0 12px rgb(52 211 153 / 0.3)">
          {st.value}{#if st.sub}<span class="text-[12px] text-muted"> {st.sub}</span>{/if}
        </div>
      </div>
    {/each}
  </div>
{:else}
  <div class="hud flex w-max items-center gap-5 px-4 py-2.5">
    {@render stat(timerLabel, timerValue)}
    {#if me}
      <div>
        <div class="hud-label flex items-center gap-1.5">
          <span class="h-2 w-2 rounded-full" style:background={classColor(me.class)}></span>{me.class}
        </div>
        <div class="hud-value mt-1 text-[22px]">P{me.classPlace}<span class="text-[14px] text-muted"> / {classSize}</span></div>
      </div>
      {@render stat("General", `P${me.place}`)}
    {/if}
    {@render stat("Vueltas", String(me?.totalLaps ?? 0))}
    {@render stat("Hora", s ? timeOfDay(s.timeOfDay) : "–")}
  </div>
{/if}
