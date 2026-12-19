<script lang="ts">
  // Stream Deck: installs the MDT plugin (streamdeck/com.mdt.hud.sdPlugin, carried inside the app by
  // src-tauri/src/streamdeck.rs) and says what each of its actions does.
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { isNativeTauri } from "../../lib/api";

  interface Status {
    found: boolean;
    running: boolean;
    installed: string | null;
    bundled: string;
  }

  let status = $state<Status | null>(null);
  let busy = $state(false);
  let message = $state("");
  let failed = $state(false);

  const outdated = $derived(!!status?.installed && status.installed !== status.bundled);

  async function refresh() {
    if (!isNativeTauri()) return;
    status = await invoke<Status>("streamdeck_status").catch(() => null);
  }

  async function install() {
    busy = true;
    message = "";
    failed = false;
    try {
      message = await invoke<string>("streamdeck_install");
    } catch (e) {
      message = String(e);
      failed = true;
    } finally {
      busy = false;
      await refresh();
    }
  }

  onMount(() => {
    void refresh();
  });

  const ACTIONS: [string, string][] = [
    ["Dato en vivo", "combustible o energía en vueltas, distancias, delta, tiempos, temperaturas de gomas y frenos, desgaste… con colores"],
    ["Hablar con el ingeniero", "mantén pulsado para hablar por radio"],
    ["Pregunta al ingeniero", "una pregunta de un toque o la que escribas"],
    ["Cómo noto el coche", "subviraje, sobreviraje, rebotes… y te dice qué cambiar del setup"],
    ["Ajuste de parada", "cambia el menú de boxes (combustible, energía, neumáticos…) y muestra el valor"],
    ["Electrónica", "sube o baja TC, ABS, mapa o reparto, con el valor actual"],
    ["Control de MDT", "informe, repetir, callar, radio en silencio, HUD, perfiles, retransmisión, FX"],
  ];
</script>

<div class="space-y-3 rounded-xl border border-line bg-surface-2/40 p-4 text-xs">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="max-w-xl">
      <div class="text-sm font-bold text-fg">🎛️ Stream Deck</div>
      <div class="mt-0.5 text-[11px] leading-snug text-muted">
        Plugin de MDT para el Stream Deck: teclas con datos en vivo y botones para el ingeniero, el menú de boxes y la
        electrónica. Después de instalarlo, búscalo en la lista de acciones de Stream Deck, en la categoría
        <b class="text-fg">MDT HUD</b>.
      </div>
    </div>
    <div class="flex flex-col items-end gap-1">
      <button
        type="button"
        class="btn btn-primary cursor-pointer px-3 py-1.5 text-xs font-bold"
        disabled={busy || !status?.found}
        onclick={install}
      >
        {busy ? "Instalando…" : status?.installed ? (outdated ? "Actualizar plugin" : "Reinstalar plugin") : "Instalar plugin"}
      </button>
      {#if status?.running}
        <span class="text-[10px] text-muted">Stream Deck se cerrará y se abrirá solo.</span>
      {/if}
    </div>
  </div>

  <div class="text-[11px]">
    {#if !isNativeTauri()}
      <span class="text-muted">Solo desde la app de escritorio.</span>
    {:else if !status}
      <span class="text-muted">Comprobando…</span>
    {:else if !status.found}
      <span class="text-amber-300">No encuentro Stream Deck en este PC. Instala la aplicación de Stream Deck y vuelve aquí.</span>
    {:else if !status.installed}
      <span class="text-amber-300">○ Plugin sin instalar</span>
    {:else if outdated}
      <span class="text-amber-300">● Plugin {status.installed} instalado · hay una versión nueva ({status.bundled})</span>
    {:else}
      <span class="font-bold text-emerald-400">● Plugin {status.installed} instalado</span>
    {/if}
  </div>

  {#if message}
    <div
      class="rounded border px-2 py-1 text-[11px] {failed
        ? 'border-red-500/40 bg-red-500/10 text-red-300'
        : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'}"
    >
      {message}
    </div>
  {/if}

  <ul class="grid gap-x-4 gap-y-1 text-[11px] text-muted md:grid-cols-2">
    {#each ACTIONS as [name, what] (name)}
      <li><b class="text-fg">{name}</b>: {what}</li>
    {/each}
  </ul>
  <div class="text-[10px] text-muted">MDT tiene que estar abierto en este PC para que las teclas funcionen. No hay que activar nada más.</div>
</div>
