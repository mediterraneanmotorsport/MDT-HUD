<script lang="ts">
  // First-run assistant. Besides units, monitor, layout and the phone, it walks through what a
  // driver needs in the car: wheel buttons (radio, MFD pages and arrows), microphone and voice
  // recognition, how much the radio talks, and LMU's keys for the electronics.
  // Users of the older 4-step assistant get only the new steps once (startStep).
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { api, isNativeTauri } from "../../lib/api";
  import { audioDevices } from "../../lib/audioDevices.svelte";
  import { config, createMdtTemplateProfile, saveConfig, type Units } from "../../lib/config.svelte";
  import { electronics } from "../../lib/electronics.svelte";
  import { generateQrMatrix } from "../../lib/qr";
  import { radio, RADIO_LEVELS } from "../../lib/radioPolicy.svelte";
  import { toasts } from "../../lib/toasts.svelte";
  import type { MonitorInfo } from "../../lib/types";
  import { wheelControl } from "../../lib/wheelControl.svelte";
  import { nav } from "../nav.svelte";
  import BindRow from "./BindRow.svelte";
  import VoiceRecognitionCard from "./VoiceRecognitionCard.svelte";

  let {
    open = $bindable(false),
    startStep = 0,
  }: {
    open: boolean;
    /** First step to show (the new steps only, for users who did the older assistant). */
    startStep?: number;
  } = $props();

  const STEPS = ["Unidades", "Monitor", "Plantilla", "Volante", "Micrófono y voz", "Radio", "Electrónica", "Móvil"];
  const LAST = STEPS.length - 1;
  const ONBOARDING_KEY = "mdt_onboarding_done_v2";

  let step = $state(0);
  let monitors = $state<MonitorInfo[]>([]);
  let chosenTemplate = $state<"competicion" | "broadcast" | "minimalista" | "keep">("keep");
  let elecMsg = $state("");
  let elecBusy = $state(false);

  const qrMatrix = $derived(generateQrMatrix(wheelControl.mobileUrl));
  const onlyNew = $derived(startStep > 0);
  const elecMissing = $derived(electronics.missing());

  $effect(() => {
    if (open) step = startStep;
  });
  $effect(() => {
    if (open && step === 4) void audioDevices.refresh(false);
    if (open && step === 6) void electronics.loadKeys(true);
  });

  onMount(async () => {
    if (isNativeTauri()) {
      monitors = await api.listMonitors().catch(() => []);
    }
  });

  function setUnits(u: Units) {
    config.value.general.units = u;
    saveConfig();
  }

  function setMonitor(name: string) {
    config.value.general.monitor = name;
    // Saving moves the overlay (set_config places it on the chosen monitor).
    saveConfig();
  }

  function setMic(id: string) {
    config.value.general.audioInputId = id;
    saveConfig();
  }

  async function prepareElecKeys() {
    elecBusy = true;
    elecMsg = "";
    try {
      const added = await invoke<[string, string][]>("lmu_add_electronics_keys");
      elecMsg = added.length ? `✓ Añadidas ${added.length} teclas en LMU. Copia de seguridad guardada junto a keyboard.json.` : "✓ Ya estaban todas asignadas.";
      void electronics.loadKeys(true);
    } catch (e) {
      elecMsg = `⚠ ${String(e).replace(/^Error: /, "")}`;
    } finally {
      elecBusy = false;
    }
  }

  function finish() {
    wheelControl.cancelLearning();
    if (chosenTemplate !== "keep") {
      createMdtTemplateProfile(chosenTemplate);
    }
    try {
      localStorage.setItem("mdt_onboarding_done_v1", "true");
      localStorage.setItem(ONBOARDING_KEY, "true");
    } catch {}
    open = false;
    toasts.push("¡MDT-HUD configurado y listo para pista!", { kind: "success" });
  }

  function goControls() {
    finish();
    nav.openControls();
  }

  const choice = (on: boolean) =>
    [
      "rounded-xl border p-3 text-left transition cursor-pointer",
      on ? "border-accent bg-accent/20 text-white" : "border-white/10 bg-black/35 text-white/75 hover:bg-white/5",
    ];
</script>

{#if open}
  <div class="fixed inset-0 z-[85] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md">
    <div class="flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-accent/45 bg-[#0b1320] shadow-2xl">
      <!-- Header -->
      <div class="flex items-center justify-between border-b border-white/10 bg-black/40 px-5 py-4">
        <div class="flex items-center gap-3">
          <img src="/mdt-logo.png" alt="MDT" class="h-8 w-12 object-contain" />
          <div>
            <div class="font-display text-base font-black text-white">
              {onlyNew ? "Novedades · Configura el volante y la voz" : "Asistente de Inicio · MDT-HUD"}
            </div>
            <div class="text-[11px] text-white/55">
              Paso {step - startStep + 1} de {STEPS.length - startStep} · {STEPS[step]}
            </div>
          </div>
        </div>
        <button
          type="button"
          class="rounded-lg px-2 py-1 text-xs text-white/50 hover:bg-white/10 hover:text-white cursor-pointer"
          onclick={finish}
        >Omitir</button>
      </div>

      <!-- Progress -->
      <div class="flex gap-1 px-5 pt-3">
        {#each STEPS.slice(startStep) as s, i (s)}
          <button
            type="button"
            title={s}
            class={["h-1.5 flex-1 rounded-full transition-colors cursor-pointer", i + startStep <= step ? "bg-accent" : "bg-white/10"]}
            onclick={() => (step = i + startStep)}
          ></button>
        {/each}
      </div>

      <!-- Body -->
      <div class="min-h-0 overflow-y-auto p-6 text-sm">
        {#if step === 0}
          <h3 class="font-display text-lg font-black text-white">Elige tus unidades de telemetría</h3>
          <p class="mt-1 text-xs text-white/60">Puedes cambiarlas en cualquier momento desde Ajustes.</p>
          <div class="mt-4 grid grid-cols-2 gap-3">
            <button type="button" class={choice(config.value.general.units === "metric")} onclick={() => setUnits("metric")}>
              <div class="font-display text-base font-black">🇪🇺 Métrico (WEC)</div>
              <div class="mt-1 text-xs opacity-70">km/h · °C · kPa · Litros</div>
            </button>
            <button type="button" class={choice(config.value.general.units === "imperial")} onclick={() => setUnits("imperial")}>
              <div class="font-display text-base font-black">🇺🇸 Imperial</div>
              <div class="mt-1 text-xs opacity-70">mph · °F · PSI · Galones</div>
            </button>
          </div>
        {:else if step === 1}
          <h3 class="font-display text-lg font-black text-white">¿En qué monitor juegas?</h3>
          <p class="mt-1 text-xs text-white/60">El HUD sale en esa pantalla. Ejecuta Le Mans Ultimate en modo Ventana sin bordes (Borderless).</p>
          <div class="mt-4 space-y-2">
            <button type="button" class={[...choice(config.value.general.monitor === ""), "flex w-full items-center justify-between"]} onclick={() => setMonitor("")}>
              <span class="font-bold">Monitor principal (recomendado)</span>
              <span class="text-xs text-accent">Por defecto</span>
            </button>
            {#each monitors as m (m.name)}
              <button type="button" class={[...choice(config.value.general.monitor === m.name), "flex w-full items-center justify-between"]} onclick={() => setMonitor(m.name)}>
                <span class="font-bold">{m.name} {m.primary ? "(Principal)" : ""}</span>
                <span class="font-mono text-xs text-white/60">{m.width}×{m.height}</span>
              </button>
            {/each}
            <button type="button" class={[...choice(config.value.general.monitor === "__all__"), "flex w-full items-center justify-between"]} onclick={() => setMonitor("__all__")}>
              <span class="font-bold">Todos los monitores (Triple Screen)</span>
              <span class="text-xs text-white/60">Multimonitor</span>
            </button>
          </div>
        {:else if step === 2}
          <h3 class="font-display text-lg font-black text-white">¿Con qué HUD empiezas?</h3>
          <p class="mt-1 text-xs text-white/60">Después lo personalizas con Ctrl+Shift+F9 (modo edición).</p>
          <div class="mt-4 grid grid-cols-2 gap-2.5">
            {#each [
              { id: "keep", icon: "✓", title: "Mantener actual", desc: "Conserva tu distribución actual" },
              { id: "competicion", icon: "🏎️", title: "Competición Pro", desc: "Dashboard, Radar, Relativo, Fuel, Delta y Mapa" },
              { id: "minimalista", icon: "⚡", title: "Minimalista", desc: "Limpio y despejado para VR / inmersión" },
              { id: "broadcast", icon: "📺", title: "Broadcast TV", desc: "Torre de tiempos, ticker y duelos de retransmisión" },
            ] as tpl (tpl.id)}
              <button type="button" class={choice(chosenTemplate === tpl.id)} onclick={() => (chosenTemplate = tpl.id as typeof chosenTemplate)}>
                <div class="font-bold">{tpl.icon} {tpl.title}</div>
                <div class="mt-0.5 text-[11px] opacity-70">{tpl.desc}</div>
              </button>
            {/each}
          </div>
        {:else if step === 3}
          <div class="flex items-start justify-between gap-3">
            <div>
              <h3 class="font-display text-lg font-black text-white">Botones del volante</h3>
              <p class="mt-1 text-xs text-white/60">
                Pulsa <b>Asignar</b> y después el botón del volante. Puedes usar los mismos que ya tienes en LMU: MDT lo detecta y no
                duplica los cambios. Lo que no asignes ahora, lo tienes en Ajustes → Volante y teclado.
              </p>
            </div>
            <span
              class={[
                "shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold",
                wheelControl.connectedGamepads.length > 0 ? "bg-emerald-500/20 text-emerald-300" : "bg-white/10 text-white/50",
              ]}>{wheelControl.connectedGamepads.length > 0 ? "✓ Volante detectado" : "Pulsa un botón del volante"}</span
            >
          </div>
          <div class="mt-4 space-y-2">
            <div class="text-[11px] font-bold tracking-wider text-accent-hi uppercase">Radio</div>
            <BindRow id="aiEngineerPtt" title="🎙️ Hablar por radio (PTT)" desc="Mantén pulsado mientras hablas: preguntas y órdenes al ingeniero." />
            <div class="pt-2 text-[11px] font-bold tracking-wider text-accent-hi uppercase">Panel MFD (parada en boxes, electrónica…)</div>
            <div class="grid gap-2 sm:grid-cols-2">
              <BindRow id="next" title="▶ Pantalla siguiente" desc="Pasa de página del panel." />
              <BindRow id="prev" title="◀ Pantalla anterior" desc="Vuelve a la página anterior." />
              <BindRow id="mfdUp" title="▲ Arriba" desc="Opción anterior de la página." />
              <BindRow id="mfdDown" title="▼ Abajo" desc="Opción siguiente de la página." />
              <BindRow id="mfdLeft" title="◂ Bajar valor" desc="Menos litros, TC más bajo…" />
              <BindRow id="mfdRight" title="▸ Subir valor" desc="Más litros, TC más alto…" />
            </div>
          </div>
        {:else if step === 4}
          <h3 class="font-display text-lg font-black text-white">Micrófono y voz</h3>
          <p class="mt-1 text-xs text-white/60">Elige el micrófono con el que hablas por radio y pruébalo: verás lo que entiende.</p>
          <label class="mt-4 flex flex-col gap-1 text-xs">
            <span class="font-semibold text-white/60 uppercase">🎙️ Micrófono</span>
            <select class="field py-1.5 text-xs" value={config.value.general.audioInputId ?? ""} onchange={(e) => setMic(e.currentTarget.value)}>
              <option value="">Predeterminado de Windows</option>
              {#each audioDevices.inputs as dev (dev.deviceId)}
                <option value={dev.deviceId}>{dev.label}</option>
              {/each}
            </select>
          </label>
          <div class="mt-3">
            {#if isNativeTauri()}
              <VoiceRecognitionCard />
            {:else}
              <div class="text-xs text-white/50">La prueba de micrófono está en la app de escritorio.</div>
            {/if}
          </div>
        {:else if step === 5}
          <h3 class="font-display text-lg font-black text-white">¿Cuánto quieres que hable la radio?</h3>
          <p class="mt-1 text-xs text-white/60">
            Vale para todo lo que dice el ingeniero, avisos de pista incluidos. Lo que le preguntas siempre te lo contesta. También por voz: «silencio», «habla
            menos», «habla más».
          </p>
          <div class="mt-4 grid grid-cols-2 gap-2.5">
            {#each RADIO_LEVELS as lvl (lvl.id)}
              <button type="button" class={choice(radio.level === lvl.id)} onclick={() => radio.setLevel(lvl.id)}>
                <div class="font-bold">{lvl.label}</div>
                <div class="mt-0.5 text-[11px] opacity-70">{lvl.hint}</div>
              </button>
            {/each}
          </div>
        {:else if step === 6}
          <h3 class="font-display text-lg font-black text-white">Electrónica del coche</h3>
          <p class="mt-1 text-xs text-white/60">
            Para cambiar TC, ABS, mapa motor, reparto o barras desde el panel MFD o por voz, MDT pulsa la tecla que LMU tiene en cada
            ajuste. Si a alguno le falta, «Preparar teclas» añade una libre (F13–F15, teclado numérico…) sin tocar tus botones del
            volante. <b>Hazlo con LMU cerrado.</b>
          </p>
          <div class="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-black/35 p-4">
            <button type="button" class="btn btn-primary px-3 py-1.5 text-xs" disabled={elecBusy || !isNativeTauri()} onclick={prepareElecKeys}>
              {elecBusy ? "Preparando…" : "⌨ Preparar teclas"}
            </button>
            <div class="min-w-0 flex-1 text-xs">
              {#if !electronics.keysKnown}
                <span class="text-white/50">Con LMU abierto se ve qué ajustes tienen ya tecla. Puedes hacerlo luego en Ajustes.</span>
              {:else if elecMissing.length}
                <span class="text-amber-300">Sin tecla en LMU: {elecMissing.join(", ")}</span>
              {:else}
                <span class="font-bold text-emerald-400">✓ Todos los ajustes de electrónica tienen tecla en LMU</span>
              {/if}
            </div>
          </div>
          {#if elecMsg}<div class="mt-2 text-xs text-white/80">{elecMsg}</div>{/if}
        {:else}
          <h3 class="font-display text-lg font-black text-white">Conecta tu móvil o tablet (opcional)</h3>
          <p class="mt-1 text-xs text-white/60">Escanea el QR con el móvil en el mismo Wi-Fi para usar el DDU o el Pit Wall en tiempo real.</p>
          <div class="mt-4 flex items-center gap-4 rounded-xl border border-white/10 bg-black/40 p-4">
            <div class="shrink-0 rounded-lg bg-white p-2">
              <svg width="96" height="96" viewBox="0 0 {qrMatrix.length} {qrMatrix.length}">
                {#each qrMatrix as row, y}
                  {#each row as cell, x}
                    {#if cell}
                      <rect {x} {y} width="1" height="1" fill="#000" />
                    {/if}
                  {/each}
                {/each}
              </svg>
            </div>
            <div class="min-w-0 flex-1 space-y-2">
              <div class="truncate rounded bg-black/60 px-2.5 py-1.5 font-mono text-xs text-accent-hi">{wheelControl.mobileUrl}</div>
              {#if !wheelControl.firewallOpen}
                <button type="button" class="btn btn-primary text-xs" onclick={() => wheelControl.openFirewall()}>🛡️ Abrir puerto 1420 en Firewall</button>
              {:else}
                <div class="text-xs font-bold text-emerald-400">✓ Puerto LAN 1420 abierto y listo</div>
              {/if}
            </div>
          </div>
        {/if}
      </div>

      <!-- Footer -->
      <div class="flex items-center justify-between gap-2 border-t border-white/10 bg-black/40 px-5 py-3">
        <button
          type="button"
          disabled={step === startStep}
          class="rounded-lg border border-white/15 bg-white/10 px-4 py-1.5 text-xs font-bold text-white disabled:opacity-30 cursor-pointer"
          onclick={() => (step = Math.max(startStep, step - 1))}
        >← Anterior</button>
        {#if step === 3}
          <button type="button" class="text-[11px] text-white/50 underline hover:text-white cursor-pointer" onclick={goControls}
            >Ver todos los botones y teclas</button
          >
        {/if}
        {#if step < LAST}
          <button
            type="button"
            class="rounded-lg bg-accent px-5 py-1.5 text-xs font-bold text-white hover:opacity-90 cursor-pointer"
            onclick={() => {
              wheelControl.cancelLearning();
              step += 1;
            }}>Siguiente →</button
          >
        {:else}
          <button
            type="button"
            class="rounded-lg bg-emerald-500 px-5 py-1.5 text-xs font-black text-black hover:bg-emerald-400 cursor-pointer"
            onclick={finish}>✓ Empezar a correr</button
          >
        {/if}
      </div>
    </div>
  </div>
{/if}
