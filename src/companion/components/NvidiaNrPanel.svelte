<script lang="ts">
  // DLSS 5 on NVIDIA RTX: choose the user's nvngx_dlssnr.dll, the model and the style, and show the
  // cost and errors of our host (src-tauri/src/nr_nvidia.rs, cpp/nvnr_host.cpp).
  import { invoke } from "@tauri-apps/api/core";
  import { isNativeTauri } from "../../lib/api";

  let {
    tier,
    gpuNames,
    nv,
    detectedDll,
    dllPath,
    preset,
    style,
    enabled,
    onDll,
    onPreset,
    onStyle,
    interval = 1,
    onInterval = () => {},
  }: {
    tier: string;
    gpuNames: string[];
    nv?: { running: boolean; gpuMs: number; networkMs: number; lastError: string };
    detectedDll: string | null;
    dllPath: string;
    preset: number;
    style: number;
    enabled: boolean;
    onDll: (path: string) => void;
    onPreset: (preset: number) => void;
    onStyle: (style: number) => void;
    interval?: number;
    onInterval?: (n: number) => void;
  } = $props();

  const series = $derived(
    tier === "nvidia50" ? "RTX 50" : tier === "nvidia40" ? "RTX 40" : tier === "nvidia30" ? "RTX 30" : "RTX 20",
  );
  const official = $derived(tier === "nvidia50");
  let picking = $state(false);

  const PRESETS = [
    { value: -1, label: "Auto", hint: "Original en RTX 50/40, rendimiento en RTX 20/30" },
    { value: 0, label: "Original NVIDIA", hint: "Modelo único (DLL original o Lecram)" },
    { value: 1, label: "Comunidad · Calidad", hint: "DLL de la comunidad con dos modelos" },
    { value: 2, label: "Comunidad · Rendimiento", hint: "El modelo ligero de esa DLL" },
  ];
  const INTERVALS = [
    { value: 1, label: "Cada frame", hint: "Máxima calidad, máximo coste" },
    { value: 2, label: "Media velocidad", hint: "La red trabaja 1 frame de cada 2: la mitad de coste" },
    { value: 3, label: "Un tercio", hint: "La red trabaja 1 frame de cada 3: un tercio del coste" },
  ];
  const STYLES = [
    { value: 0, label: "Standard" },
    { value: 1, label: "Natural" },
    { value: 2, label: "Cinematic" },
  ];

  async function pick() {
    if (!isNativeTauri() || picking) return;
    picking = true;
    try {
      const p = await invoke<string | null>("pick_nvngx_dll");
      if (p) onDll(p);
    } finally {
      picking = false;
    }
  }
</script>

<div class="mt-4 rounded-xl border border-emerald-400/30 bg-emerald-950/15 p-4 space-y-3">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div>
      <h3 class="text-xs font-bold uppercase tracking-wider text-emerald-300">
        DLSS 5 en NVIDIA {series}
      </h3>
      <p class="text-[11px] text-muted mt-0.5">
        {gpuNames.join(", ")} · MDT-HUD ejecuta tu <code>nvngx_dlssnr.dll</code> sobre la imagen de MDT-FX, sin tocar
        Le Mans Ultimate.
      </p>
    </div>
    {#if nv?.running}
      <span
        class="rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-200"
      >
        ● Activo · {nv.gpuMs.toFixed(2)} ms/frame (red {nv.networkMs.toFixed(2)} ms)
      </span>
    {:else if enabled && dllPath}
      <span class="rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
        Esperando a MDT-FX…
      </span>
    {/if}
  </div>

  <div class="rounded-lg border border-white/10 bg-black/30 p-2.5 text-[11px] leading-relaxed text-zinc-200">
    {#if official}
      Tu RTX 50 usa el <strong>nvngx_dlssnr.dll original de NVIDIA</strong>: cópialo de la carpeta de cualquier juego que
      traiga DLSS 5.
    {:else}
      NVIDIA solo publica DLSS 5 para RTX 50. En tu {series} hace falta una <strong>versión de la comunidad</strong> de
      <code>nvngx_dlssnr.dll</code> con soporte para tu tarjeta. MDT-HUD no la incluye ni la modifica: es un archivo de
      NVIDIA modificado por terceros y lo usas bajo tu responsabilidad.
      {#if tier === "nvidia30" || tier === "nvidia20"}
        <br /><strong class="text-amber-200">Experimental en {series}:</strong> no tiene FP8 y la red va en FP16, mucho
        más pesada. Empieza con la escala al 50 % y el modelo de rendimiento y mira los ms por frame.
      {/if}
    {/if}
  </div>

  <div class="space-y-1.5">
    <div class="text-[11px] font-bold uppercase tracking-wider text-muted">Tu nvngx_dlssnr.dll</div>
    <div class="flex flex-wrap items-center gap-2">
      <code class="min-w-0 flex-1 truncate rounded-md border border-white/10 bg-black/40 px-2 py-1.5 text-[11px] text-zinc-300">
        {dllPath || "Sin elegir"}
      </code>
      <button
        type="button"
        class="btn border border-emerald-400/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-100 hover:bg-emerald-500/25 cursor-pointer"
        onclick={pick}
        disabled={picking}
      >
        {picking ? "Abriendo…" : "Elegir archivo…"}
      </button>
      {#if detectedDll && detectedDll !== dllPath}
        <button
          type="button"
          class="btn border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-muted hover:text-fg cursor-pointer"
          title={detectedDll}
          onclick={() => onDll(detectedDll)}
        >
          Usar la encontrada en Descargas
        </button>
      {/if}
    </div>
  </div>

  <div class="grid gap-3 md:grid-cols-2">
    <div>
      <div class="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-muted">Modelo</div>
      <div class="grid grid-cols-2 gap-1.5">
        {#each PRESETS as p}
          <button
            type="button"
            title={p.hint}
            onclick={() => onPreset(p.value)}
            class={[
              "rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer",
              preset === p.value
                ? "border-emerald-400/60 bg-emerald-500/25 text-emerald-100"
                : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
            ]}
          >
            {p.label}
          </button>
        {/each}
      </div>
    </div>
    <div>
      <div class="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-muted">Estilo</div>
      <div class="grid grid-cols-3 gap-1.5">
        {#each STYLES as s}
          <button
            type="button"
            onclick={() => onStyle(s.value)}
            class={[
              "rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer",
              style === s.value
                ? "border-emerald-400/60 bg-emerald-500/25 text-emerald-100"
                : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
            ]}
          >
            {s.label}
          </button>
        {/each}
      </div>
    </div>
  </div>

  <div>
    <div class="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-muted">Frecuencia de la red</div>
    <div class="grid grid-cols-3 gap-1.5">
      {#each INTERVALS as it}
        <button
          type="button"
          title={it.hint}
          onclick={() => onInterval(it.value)}
          class={[
            "rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer",
            interval === it.value
              ? "border-emerald-400/60 bg-emerald-500/25 text-emerald-100"
              : "border-white/10 bg-white/[0.03] text-muted hover:text-fg",
          ]}
        >
          {it.label}
        </button>
      {/each}
    </div>
    <p class="mt-1 text-[11px] text-muted">
      Entre medias se reutiliza la última mejora de la red sobre la imagen nueva. Baja mucho el coste; en giros muy
      rápidos puede notarse un ligero retraso en la luz.
    </p>
  </div>

  <div class="rounded-lg border border-sky-400/30 bg-sky-500/10 px-3 py-2 text-[11px] leading-relaxed text-sky-100">
    💡 <strong>Limita los FPS de LMU</strong> (en las opciones gráficas del juego o en el Panel de control de NVIDIA →
    Velocidad de fotogramas máxima). Si LMU dibuja 144 FPS pero DLSS 5 solo puede mostrar 40, la GPU gasta en imágenes que
    no se ven y le quita tiempo a DLSS 5. Empieza limitando a 60.
  </div>

  {#if nv?.lastError}
    <div class="rounded-lg border border-rose-400/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
      ⚠️ {nv.lastError}
    </div>
  {/if}
  <p class="text-[11px] text-muted">
    Intensidad, tono, estructura y escala están en los controles de abajo. Registro para soporte:
    <code>%APPDATA%\MDT-HUD\NvNr\mdt-dlss5-nvidia.log</code>
  </p>
</div>
