<script lang="ts">
  // Seat haptics (Next Level Racing HF8 / HF8 Pro by USB): port, motor test, a gain per effect
  // and per body zone, and the eight motors drawn live on a seat.
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { isNativeTauri } from "../../lib/api";
  import { config, saveConfig, DEFAULT_HAPTICS, type HapticsConfig } from "../../lib/config.svelte";
  import { pushHaptics } from "../../lib/haptics";
  import Toggle from "./Toggle.svelte";

  interface Status {
    connected: boolean;
    port: string;
    error: string;
    motors: number[];
    testing: boolean;
  }
  interface PortInfo {
    port: string;
    name: string;
    hardwareId: string;
  }

  let status = $state<Status | null>(null);
  let ports = $state<PortInfo[]>([]);

  const h = $derived(config.value.general.haptics ?? DEFAULT_HAPTICS);

  function ensure(): HapticsConfig {
    const g = config.value.general;
    if (!g.haptics) g.haptics = { ...DEFAULT_HAPTICS, zones: [...DEFAULT_HAPTICS.zones] };
    return g.haptics;
  }

  function set<K extends keyof HapticsConfig>(key: K, value: HapticsConfig[K]) {
    ensure()[key] = value;
    saveConfig();
    pushHaptics();
  }

  function setZone(i: number, v: number) {
    const z = [...ensure().zones] as HapticsConfig["zones"];
    z[i] = v;
    set("zones", z);
  }

  /** Known devices that are surely not the pad, so they are not picked by mistake. */
  function portLabel(p: PortInfo): string {
    const id = p.hardwareId.toUpperCase();
    if (id.includes("VID_346E")) return `${p.port} · MOZA (volante/base, no es el HF8)`;
    if (id.startsWith("BTHENUM")) return `${p.port} · Bluetooth`;
    if (id.startsWith("ACPI")) return `${p.port} · puerto de la placa`;
    return `${p.port} · ${p.name.replace(/\s*\(COM\d+\)/, "")}${id.startsWith("USB") ? " (USB)" : ""}`;
  }

  /**
   * Only devices plugged in by USB right now. Bluetooth serial ports exist even with nothing paired
   * nearby, the motherboard's COM1 is always there, and MOZA ports are the wheel base: none is a pad.
   */
  function isCandidate(p: PortInfo): boolean {
    const id = p.hardwareId.toUpperCase();
    if (id.startsWith("BTHENUM") || id.startsWith("ACPI") || id.includes("VID_346E")) return false;
    return id.startsWith("USB") || id.startsWith("FTDIBUS") || id.includes("VID_");
  }

  async function refreshPorts() {
    try {
      ports = (await invoke<PortInfo[]>("haptics_ports")).filter(isCandidate);
    } catch {}
  }

  async function test() {
    pushHaptics();
    await invoke("haptics_test").catch(() => {});
  }

  onMount(() => {
    if (!isNativeTauri()) return;
    void refreshPorts();
    pushHaptics();
    const t = setInterval(async () => {
      try {
        status = await invoke<Status>("haptics_status");
      } catch {}
    }, 70);
    // Plugging or unplugging a device updates the list by itself.
    const p = setInterval(() => void refreshPorts(), 3000);
    return () => {
      clearInterval(t);
      clearInterval(p);
    };
  });

  const EFFECTS: { key: keyof HapticsConfig; label: string; hint: string }[] = [
    { key: "engine", label: "Motor", hint: "Zumbido que sube con las revoluciones y vibra en el corte" },
    { key: "shift", label: "Cambios de marcha", hint: "Golpe seco en cada cambio" },
    { key: "abs", label: "ABS", hint: "Pulsos en los muslos al frenar con ABS" },
    { key: "tc", label: "Control de tracción", hint: "Pulsos atrás cuando corta el TC" },
    { key: "kerbs", label: "Pianos", hint: "En el lado y el eje que pisa el piano" },
    { key: "road", label: "Baches", hint: "Golpes de la suspensión en cada rueda" },
    { key: "slip", label: "Bloqueos y patinamiento", hint: "Delante al bloquear, detrás al patinar" },
    { key: "slide", label: "Derrapes", hint: "Espalda si se va la trasera, muslos si subviras" },
    { key: "impact", label: "Golpes", hint: "Todos los motores en un impacto" },
    { key: "gForce", label: "Fuerza en curva", hint: "Presión suave en el lado de fuera" },
    { key: "limiter", label: "Limitador de boxes", hint: "Recordatorio lento en el pit lane" },
    { key: "spotter", label: "Spotter (coche al lado)", hint: "Toque en el hombro del lado del coche" },
  ];
  const ZONES = ["Muslos", "Glúteos", "Espalda", "Hombros"];
  // Seat layout (x, y in a 120×170 box), motor order: R/L thigh, R/L buttock, R/L back, R/L shoulder.
  const SPOTS: [number, number][] = [
    [78, 150], [42, 150], [80, 112], [40, 112], [80, 70], [40, 70], [82, 30], [38, 30],
  ];
  const level = (k: number) => (status?.motors?.[k] ?? 0) / 255;
</script>

{#if isNativeTauri()}
  <div class="space-y-3 rounded-xl border border-line bg-surface-2/40 p-4 text-xs">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="max-w-xl">
        <div class="text-sm font-bold text-fg">🪑 Vibración en el asiento · Next Level Racing HF8 / HF8 Pro</div>
        <div class="mt-0.5 text-[11px] leading-snug text-muted">
          MDT-HUD mueve los 8 motores del pad por USB con la telemetría de Le Mans Ultimate: motor, cambios, ABS, TC,
          pianos, baches, bloqueos, derrapes, golpes y el spotter. Cierra HFS o SimHub mientras: solo un programa puede
          usar el pad a la vez.
        </div>
      </div>
      <Toggle checked={h.enabled} label="Vibración activada" onchange={(v) => set("enabled", v)} />
    </div>

    <div class="grid gap-4 md:grid-cols-[150px_1fr]">
      <!-- Live seat -->
      <div class="flex flex-col items-center gap-1">
        <svg viewBox="0 0 120 170" class="h-44 w-auto">
          <path d="M30 8 Q60 0 90 8 L94 92 Q96 100 100 104 L104 160 Q60 172 16 160 L20 104 Q24 100 26 92 Z"
            fill="rgb(255 255 255 / 0.04)" stroke="rgb(255 255 255 / 0.15)" stroke-width="1.2" />
          {#each SPOTS as [x, y], k (k)}
            <circle cx={x} cy={y} r={8 + level(k) * 6} fill="rgb(255 120 30 / {0.15 + level(k) * 0.85})"
              stroke="rgb(255 160 80 / 0.6)" stroke-width="1" />
            <text x={x} y={y + 3} text-anchor="middle" font-size="8" fill="#fff" opacity="0.7">{k}</text>
          {/each}
        </svg>
        <div class="text-center text-[10px]">
          {#if status?.connected}
            <span class="font-bold text-emerald-400">● {status.port} conectado{status.testing ? " · probando" : ""}</span>
          {:else if h.port}
            <span class="text-amber-300">○ {h.port} sin conectar</span>
          {:else}
            <span class="text-muted">Elige el puerto del pad</span>
          {/if}
        </div>
      </div>

      <div class="space-y-3">
        <div class="flex flex-wrap items-end gap-2">
          <label class="flex min-w-[260px] flex-1 flex-col gap-1">
            <span class="text-muted">Puerto USB del HF8</span>
            <select class="field py-1.5 text-xs" value={h.port} onchange={(e) => set("port", (e.currentTarget as HTMLSelectElement).value)}>
              <option value="">— Ninguno —</option>
              {#each ports as p (p.port)}
                <option value={p.port}>{portLabel(p)}</option>
              {/each}
            </select>
            {#if !ports.length}
              <span class="text-[10px] text-amber-300">No hay ningún dispositivo USB conectado. Enchufa el pad y espera unos segundos.</span>
            {:else if h.port && !ports.some((p) => p.port === h.port)}
              <span class="text-[10px] text-amber-300">El pad elegido ({h.port}) no está conectado ahora.</span>
            {/if}
          </label>
          <button type="button" class="btn cursor-pointer px-2.5 py-1.5 text-xs" onclick={refreshPorts}>↻ Buscar</button>
          <button type="button" class="btn btn-primary cursor-pointer px-2.5 py-1.5 text-xs font-bold" disabled={!h.port} onclick={test}>
            ▶ Probar motores
          </button>
        </div>
        <div class="text-[10px] text-muted">
          «Probar motores» enciende uno a uno los 8 motores (0 → 7, medio segundo cada uno): si notas la vibración y el
          número que se ilumina coincide con el sitio, el puerto es el correcto. Si no sabes cuál es, desenchufa el pad y
          pulsa «Buscar»: el puerto que desaparece es el suyo.
        </div>
        {#if status?.error}
          <div class="rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px] text-red-300">{status.error}</div>
        {/if}

        <label class="flex items-center gap-3">
          <span class="w-36 font-semibold text-fg">Intensidad general</span>
          <input type="range" min="0" max="1" step="0.05" class="flex-1 accent-accent" value={h.master}
            oninput={(e) => set("master", Number((e.currentTarget as HTMLInputElement).value))} />
          <span class="w-9 text-right font-mono">{Math.round(h.master * 100)}%</span>
        </label>

        <div class="grid gap-x-5 gap-y-1.5 sm:grid-cols-2">
          {#each EFFECTS as fx (fx.key)}
            <label class="flex items-center gap-2" title={fx.hint}>
              <span class="w-36 truncate">{fx.label}</span>
              <input type="range" min="0" max="1" step="0.05" class="flex-1 accent-accent" value={h[fx.key] as number}
                oninput={(e) => set(fx.key, Number((e.currentTarget as HTMLInputElement).value) as never)} />
              <span class="w-9 text-right font-mono text-muted">{Math.round((h[fx.key] as number) * 100)}%</span>
            </label>
          {/each}
        </div>

        <div>
          <div class="mb-1 font-semibold text-muted uppercase">Zonas</div>
          <div class="grid gap-x-5 gap-y-1.5 sm:grid-cols-2">
            {#each ZONES as z, i (z)}
              <label class="flex items-center gap-2">
                <span class="w-36">{z}</span>
                <input type="range" min="0" max="1" step="0.05" class="flex-1 accent-accent" value={h.zones[i]}
                  oninput={(e) => setZone(i, Number((e.currentTarget as HTMLInputElement).value))} />
                <span class="w-9 text-right font-mono text-muted">{Math.round(h.zones[i] * 100)}%</span>
              </label>
            {/each}
          </div>
        </div>
      </div>
    </div>
  </div>
{/if}
