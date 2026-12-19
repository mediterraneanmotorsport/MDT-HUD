<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import Toggle from "./Toggle.svelte";
  import {
    featureUsage,
    inProfile,
    levelOf,
    PERF_FEATURES,
    perfMonitor,
    setFeature,
    setInProfile,
    type Impact,
    type PerfFeature,
  } from "../../lib/perfMode.svelte";
  import { config } from "../../lib/config.svelte";

  let { onClose }: { onClose: () => void } = $props();

  onMount(() => perfMonitor.start());
  onDestroy(() => perfMonitor.stop());

  const s = $derived(perfMonitor.last);
  const hist = $derived(perfMonitor.history);
  const now = $derived(perfMonitor.recent(5));
  const base = $derived(perfMonitor.baseline);
  // Re-read features whenever the config changes (isOn reads it).
  const features = $derived.by(() => {
    void config.revision;
    return PERF_FEATURES.filter((f) => f.available());
  });
  let switching = $state<string | null>(null);

  const fmt = (v: number | null | undefined, d = 1) => (v == null ? "—" : v.toFixed(d));
  const mb = (v: number | null | undefined) =>
    v == null ? "—" : v >= 1024 ? `${(v / 1024).toFixed(2)} GB` : `${Math.round(v)} MB`;

  const LEVEL_CLASS: Record<Impact, string> = {
    alto: "bg-bad/15 text-bad border-bad/40",
    medio: "bg-warn/15 text-warn border-warn/40",
    bajo: "bg-good/15 text-good border-good/40",
  };

  /** Sparkline path (0..max) for the last samples. */
  function spark(values: (number | null)[], max: number, w = 220, h = 44): string {
    const pts = values.map((v, i) => [i, v] as const).filter(([, v]) => v != null) as [number, number][];
    if (pts.length < 2) return "";
    const n = Math.max(values.length - 1, 1);
    return pts
      .map(([i, v], k) => `${k === 0 ? "M" : "L"}${((i / n) * w).toFixed(1)},${(h - (Math.min(v, max) / max) * h).toFixed(1)}`)
      .join(" ");
  }
  const ramMax = $derived(Math.max(256, ...hist.map((x) => x.ram)) * 1.15);

  async function toggleFeature(f: PerfFeature, on: boolean) {
    switching = f.id;
    try {
      await setFeature(f, on);
    } finally {
      switching = null;
    }
  }

  function delta(before: number | null | undefined, after: number | null | undefined, unit: string, d = 1) {
    if (before == null || after == null) return "";
    const diff = after - before;
    const sign = diff > 0 ? "+" : "";
    return `${sign}${diff.toFixed(d)} ${unit}`;
  }
</script>

<svelte:window onkeydown={(e) => e.key === "Escape" && onClose()} />

<div class="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/70 p-6" role="presentation" onclick={onClose}>
  <div
    class="card w-full max-w-5xl space-y-4 p-5"
    role="dialog"
    aria-modal="true"
    aria-label="Máximo rendimiento"
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => e.stopPropagation()}
  >
    <!-- Header + master switch -->
    <div class="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h2 class="page-title text-xl font-bold">⚡ Máximo rendimiento</h2>
        <p class="mt-1 text-xs text-muted">
          Consumo real de MDT-HUD y de los procesos que lanza, medido una vez por segundo solo mientras esta ventana
          está abierta.
        </p>
      </div>
      <button type="button" class="btn px-3 py-1.5 text-xs" onclick={onClose}>Cerrar</button>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line bg-surface-2 px-4 py-3">
      <div class="min-w-0">
        <div class="text-sm font-semibold text-fg">Activar Máximo rendimiento</div>
        <div class="text-xs text-muted">
          Apaga las funciones marcadas en «Incluir» de la lista de abajo y libera la memoria temporal de la voz. Al
          desactivarlo vuelve todo a como estaba. Spotter, ingeniero, telemetría y HUD siguen funcionando.
        </div>
      </div>
      <div class="flex items-center gap-3">
        <span class={["rounded border px-2 py-0.5 text-[11px] font-bold", perfMonitor.active ? "border-good/40 bg-good/15 text-good" : "border-line text-muted"]}>
          {perfMonitor.busy ? "APLICANDO…" : perfMonitor.active ? "ACTIVO" : "INACTIVO"}
        </span>
        <Toggle checked={perfMonitor.active} label="Activar Máximo rendimiento" onchange={(v) => void perfMonitor.setActive(v)} />
      </div>
    </div>

    {#if perfMonitor.error}
      <div class="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-bad">{perfMonitor.error}</div>
    {/if}

    <!-- CPU / RAM / GPU -->
    <div class="grid gap-3 md:grid-cols-3">
      <!-- CPU -->
      <div class="rounded-lg border border-line bg-surface-2 p-3">
        <div class="flex items-baseline justify-between">
          <span class="section-title text-xs">CPU</span>
          {#if s && !s.warmingUp}
            <span class={["rounded border px-1.5 text-[10px] font-bold", LEVEL_CLASS[levelOf({ cpuPct: s.app.cpuPct, ramMb: 0, gpuPct: null })]]}>
              {levelOf({ cpuPct: s.app.cpuPct, ramMb: 0, gpuPct: null }).toUpperCase()}
            </span>
          {/if}
        </div>
        <div class="mt-1 font-mono text-2xl font-bold text-fg">{s && !s.warmingUp ? fmt(s.app.cpuPct) : "…"}<span class="text-sm text-muted"> %</span></div>
        <div class="text-[11px] text-muted">de toda la CPU · sistema {s && !s.warmingUp ? fmt(s.systemCpuPct, 0) : "…"} %</div>
        <svg viewBox="0 0 220 44" class="mt-2 h-11 w-full" preserveAspectRatio="none" aria-hidden="true">
          <path d={spark(hist.map((x) => x.sysCpu), 100)} fill="none" stroke="currentColor" class="text-white/25" stroke-width="1.2" />
          <path d={spark(hist.map((x) => x.cpu), Math.max(10, ...hist.map((x) => x.cpu)) * 1.2)} fill="none" stroke="var(--color-accent)" stroke-width="1.8" />
        </svg>
        <div class="text-[11px] text-muted">{s ? `${s.app.threads} hilos · ${s.app.processes} procesos · ${s.cores} núcleos` : ""}</div>
      </div>

      <!-- RAM -->
      <div class="rounded-lg border border-line bg-surface-2 p-3">
        <div class="flex items-baseline justify-between">
          <span class="section-title text-xs">RAM</span>
          {#if s}
            <span class={["rounded border px-1.5 text-[10px] font-bold", LEVEL_CLASS[levelOf({ cpuPct: 0, ramMb: s.app.ramMb, gpuPct: null })]]}>
              {levelOf({ cpuPct: 0, ramMb: s.app.ramMb, gpuPct: null }).toUpperCase()}
            </span>
          {/if}
        </div>
        <div class="mt-1 font-mono text-2xl font-bold text-fg">{s ? mb(s.app.ramMb) : "…"}</div>
        <div class="text-[11px] text-muted">
          {s ? `${((s.app.ramMb / Math.max(1, s.systemRamTotalMb)) * 100).toFixed(1)} % de ${mb(s.systemRamTotalMb)} · sistema usa ${mb(s.systemRamUsedMb)}` : ""}
        </div>
        <svg viewBox="0 0 220 44" class="mt-2 h-11 w-full" preserveAspectRatio="none" aria-hidden="true">
          <path d={spark(hist.map((x) => x.ram), ramMax)} fill="none" stroke="var(--color-accent)" stroke-width="1.8" />
        </svg>
        <div class="text-[11px] text-muted">Memoria en uso de todos los procesos de MDT-HUD</div>
      </div>

      <!-- GPU -->
      <div class="rounded-lg border border-line bg-surface-2 p-3">
        <div class="flex items-baseline justify-between">
          <span class="section-title text-xs">GPU</span>
          {#if s?.gpuAvailable && !s.warmingUp}
            <span class={["rounded border px-1.5 text-[10px] font-bold", LEVEL_CLASS[levelOf({ cpuPct: 0, ramMb: 0, gpuPct: s.app.gpuPct })]]}>
              {levelOf({ cpuPct: 0, ramMb: 0, gpuPct: s.app.gpuPct }).toUpperCase()}
            </span>
          {/if}
        </div>
        {#if s && !s.gpuAvailable}
          <div class="mt-1 text-sm font-semibold text-muted">No disponible</div>
          <div class="text-[11px] text-muted">Windows no expone los contadores de GPU por proceso en este equipo.</div>
        {:else}
          <div class="mt-1 font-mono text-2xl font-bold text-fg">{s && !s.warmingUp ? fmt(s.app.gpuPct) : "…"}<span class="text-sm text-muted"> %</span></div>
          <div class="text-[11px] text-muted">
            VRAM {s ? mb(s.app.vramMb) : "…"} · GPU total {s && !s.warmingUp ? fmt(s.systemGpuPct, 0) : "…"} %
          </div>
          <svg viewBox="0 0 220 44" class="mt-2 h-11 w-full" preserveAspectRatio="none" aria-hidden="true">
            <path d={spark(hist.map((x) => x.sysGpu), 100)} fill="none" stroke="currentColor" class="text-white/25" stroke-width="1.2" />
            <path d={spark(hist.map((x) => x.gpu), 100)} fill="none" stroke="var(--color-accent)" stroke-width="1.8" />
          </svg>
          <div class="text-[11px] text-muted">Motores 3D y de cálculo · línea gris: toda la GPU</div>
        {/if}
      </div>
    </div>

    <!-- Before / after -->
    <div class="rounded-lg border border-line bg-surface-2 px-4 py-3">
      <div class="section-title mb-2 text-xs">Comparación normal / Máximo rendimiento</div>
      {#if base && now && perfMonitor.active}
        <div class="grid grid-cols-3 gap-3 text-xs">
          {#each [
            { l: "CPU", b: base.cpu, a: now.cpu, u: "%", d: 1 },
            { l: "RAM", b: base.ram, a: now.ram, u: "MB", d: 0 },
            { l: "GPU", b: base.gpu, a: now.gpu, u: "%", d: 1 },
          ] as c (c.l)}
            <div>
              <div class="text-muted">{c.l}</div>
              <div class="font-mono text-fg">
                {fmt(c.b, c.d)} → {fmt(c.a, c.d)} {c.u}
                <span class={["ml-1", (c.a ?? 0) <= (c.b ?? 0) ? "text-good" : "text-bad"]}>{delta(c.b, c.a, c.u, c.d)}</span>
              </div>
            </div>
          {/each}
        </div>
        <div class="mt-1 text-[11px] text-muted">Antes: media de los 10 s previos a activarlo. Ahora: media de los últimos 5 s.</div>
      {:else}
        <div class="text-xs text-muted">
          Activa Máximo rendimiento con esta ventana abierta: se guarda la media de los 10 s anteriores y se compara con
          el consumo actual.
        </div>
      {/if}
    </div>

    <!-- Per process group -->
    {#if s}
      <div class="rounded-lg border border-line bg-surface-2 px-4 py-3">
        <div class="section-title mb-2 text-xs">Consumo por parte de MDT-HUD</div>
        <div class="grid grid-cols-[1fr_repeat(4,5.5rem)] gap-x-3 gap-y-1.5 text-xs">
          <span class="text-muted">Parte</span>
          <span class="text-right text-muted">CPU</span>
          <span class="text-right text-muted">RAM</span>
          <span class="text-right text-muted">GPU</span>
          <span class="text-right text-muted">VRAM</span>
          {#each s.groups as gr (gr.id)}
            <span class="truncate text-fg">{gr.label} <span class="text-faint">· {gr.processes} proc.</span></span>
            <span class="text-right font-mono">{s.warmingUp ? "…" : `${fmt(gr.cpuPct)} %`}</span>
            <span class="text-right font-mono">{mb(gr.ramMb)}</span>
            <span class="text-right font-mono">{gr.gpuPct == null ? "n/d" : s.warmingUp ? "…" : `${fmt(gr.gpuPct)} %`}</span>
            <span class="text-right font-mono">{gr.vramMb == null ? "n/d" : mb(gr.vramMb)}</span>
          {/each}
        </div>
        <div class="mt-2 text-[11px] text-muted">
          La ventana principal y el overlay comparten procesos de interfaz y no se pueden separar. El núcleo incluye
          telemetría, MDT-FX, DLSS, Audio 3D y vibración.
        </div>
      </div>
    {/if}

    <!-- Features -->
    <div class="rounded-lg border border-line bg-surface-2 px-4 py-3">
      <div class="section-title mb-1 text-xs">Funciones que consumen recursos</div>
      <div class="mb-3 text-[11px] text-muted">
        El interruptor apaga o enciende la función ahora mismo. «Incluir» decide si Máximo rendimiento la apaga.
        Las cifras son las de su proceso; si lo comparte con otras funciones, es un máximo estimado.
      </div>
      <div class="divide-y divide-line">
        {#each features as f (f.id)}
          {@const u = featureUsage(f, s)}
          {@const on = (void config.revision, f.isOn())}
          {@const lvl = u && s && !s.warmingUp && !f.shared ? levelOf(u) : f.impact}
          {@const shares = f.groups.map((id) => s?.groups.find((x) => x.id === id)?.label ?? id).join(" + ")}
          <div class="flex flex-wrap items-center gap-3 py-2.5">
            <div class="min-w-[14rem] flex-1">
              <div class="flex items-center gap-2 text-sm font-medium text-fg">
                {f.name}
                <span class={["rounded border px-1.5 text-[10px] font-bold", LEVEL_CLASS[lvl]]}>IMPACTO {lvl.toUpperCase()}</span>
              </div>
              <div class="text-xs text-muted">{f.description}</div>
              <div class="mt-0.5 font-mono text-[11px] text-faint">
                {#if u && s && !s.warmingUp}
                  {f.shared ? "≤ " : ""}CPU {fmt(u.cpuPct)} % · RAM {mb(u.ramMb)} · GPU {u.gpuPct == null ? "n/d" : `${fmt(u.gpuPct)} %`}
                  {f.shared ? ` · compartido con: ${shares}` : ""}
                {:else}
                  Consumo no medible por separado
                {/if}
              </div>
            </div>
            <label class="flex items-center gap-1.5 text-[11px] text-muted" title="Máximo rendimiento la apaga">
              <input type="checkbox" checked={inProfile(f)} onchange={(e) => setInProfile(f, e.currentTarget.checked)} />
              Incluir
            </label>
            <span class={["w-20 text-right text-[11px] font-semibold", on ? "text-good" : "text-muted"]}>
              {switching === f.id ? "Cambiando…" : on ? "Encendida" : "Apagada"}
            </span>
            <Toggle checked={on} label={f.name} onchange={(v) => void toggleFeature(f, v)} />
          </div>
        {/each}
      </div>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="text-[11px] text-muted">
        No se cambia la prioridad de los procesos ni nada de Windows: bajar la prioridad de la voz ya la dejó sin
        responder a tiempo. Spotter, ingeniero, telemetría y comandos de voz nunca se apagan aquí.
      </div>
      <div class="flex items-center gap-2">
        {#if perfMonitor.lastRelease}<span class="text-[11px] text-muted">{perfMonitor.lastRelease}</span>{/if}
        <button type="button" class="btn px-3 py-1.5 text-xs" onclick={() => perfMonitor.releaseMemory()}>Liberar memoria temporal</button>
      </div>
    </div>
  </div>
</div>
