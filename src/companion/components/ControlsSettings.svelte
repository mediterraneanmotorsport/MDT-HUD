<script lang="ts">
  // Settings → "Volante y teclado": every wheel button and key MDT uses, grouped by what it is for,
  // each with a line on what it does. Wheel buttons and the keys learned with "Asignar" work at all
  // times through Raw Input (wheel_input.rs reports only the bound keys), even with LMU in front.
  // Combinations (Ctrl+Shift+…) are Windows global shortcuts.
  import { invoke } from "@tauri-apps/api/core";
  import { config, saveConfig, DEFAULT_SHORTCUTS, DEFAULT_ONBOARD_FX } from "../../lib/config.svelte";
  import { electronics } from "../../lib/electronics.svelte";
  import { wheelControl } from "../../lib/wheelControl.svelte";
  import Toggle from "./Toggle.svelte";
  import BindRow, { type BindId } from "./BindRow.svelte";

  interface BindDef {
    id: BindId;
    title: string;
    desc: string;
  }

  const RADIO: BindDef[] = [
    {
      id: "aiEngineerPtt",
      title: "🎙️ Hablar por radio (PTT)",
      desc: "Mantén pulsado mientras hablas y suelta al terminar: el ingeniero te responde o ejecuta la orden («cambia las cuatro ruedas a medios», «pon el TC en 5»…).",
    },
    {
      id: "aiEngineerReport",
      title: "📊 Informe rápido",
      desc: "El ingeniero te dice por radio posición, gap, combustible/energía y estado de gomas, sin usar el micro.",
    },
  ];

  const MFD: BindDef[] = [
    { id: "next", title: "▶ Pantalla siguiente", desc: "Pasa a la siguiente página del panel MFD (Parada, Electrónica, Carburante, Gomas…) y del móvil." },
    { id: "prev", title: "◀ Pantalla anterior", desc: "Vuelve a la página anterior del panel MFD y del móvil." },
    { id: "mfdUp", title: "▲ Arriba", desc: "Sube a la opción anterior dentro de la página (p. ej. de «Ruedas» a «Combustible»)." },
    { id: "mfdDown", title: "▼ Abajo", desc: "Baja a la opción siguiente dentro de la página." },
    { id: "mfdLeft", title: "◂ Bajar valor", desc: "Reduce el valor de la opción elegida (menos litros, TC más bajo…). Mantén pulsado para repetir." },
    { id: "mfdRight", title: "▸ Subir valor", desc: "Aumenta el valor de la opción elegida. Mantén pulsado para repetir." },
  ];

  const HUD: BindDef[] = [
    { id: "toggleOverlay", title: "👁️ Mostrar / ocultar el HUD", desc: "Quita o recupera todo el overlay de golpe (p. ej. para una repetición o una foto)." },
    { id: "nextProfile", title: "🔁 Cambiar perfil de HUD", desc: "Pasa al siguiente perfil guardado (Competición, Broadcast, Lluvia…)." },
    { id: "toggleSpotter", title: "🔇 Silenciar / activar los avisos de pista", desc: "Corta o vuelve a activar los avisos de pista del ingeniero." },
    { id: "toggleFx", title: "🎥 FX onboard ON / OFF", desc: "Enciende o apaga el filtro visual del motor FX para comparar al instante." },
    { id: "markLapNote", title: "📌 Marcar momento", desc: "Guarda la hora exacta (un incidente, una curva rara) para buscarlo luego en la telemetría." },
  ];

  const SHORTCUTS: { key: keyof typeof DEFAULT_SHORTCUTS; title: string; desc: string }[] = [
    { key: "toggleOverlay", title: "Mostrar / ocultar el HUD", desc: "Lo mismo que el botón del volante de arriba." },
    { key: "editMode", title: "Modo edición del HUD", desc: "Permite arrastrar y redimensionar los widgets sobre el juego. Vuelve a pulsar para fijarlos." },
    { key: "toggleSpotter", title: "Silenciar / activar los avisos de pista", desc: "Corta o recupera los avisos de pista del ingeniero." },
    { key: "nextProfile", title: "Cambiar perfil de HUD", desc: "Pasa al siguiente perfil guardado." },
    { key: "toggleBroadcast", title: "Modo broadcast", desc: "Cambia al perfil de broadcast y mantiene el HUD para OBS / streaming." },
    { key: "resetFocus", title: "Volver a mi coche", desc: "Devuelve el HUD a tu coche si estabas mirando los datos de un rival." },
    { key: "fxEditor", title: "Editor FX en el juego", desc: "Abre el panel lateral izquierdo (estilo NVIDIA) o flotante para ajustar el filtro visual viendo la pista en directo." },
    { key: "quickMenu", title: "Menú rápido en el juego", desc: "Abre el panel lateral izquierdo (o centrado) con los ajustes clave: HUD, widgets en vivo, radio, sonidos, vibración, FX y retransmisión." },
  ];

  const sc = $derived(config.value.general.shortcuts ?? DEFAULT_SHORTCUTS);
  const fxKey = $derived(config.value.general.onboardFx?.toggleKey || "F9");

  function setShortcut(key: keyof typeof DEFAULT_SHORTCUTS, value: string) {
    const g = config.value.general;
    g.shortcuts = { ...(g.shortcuts ?? DEFAULT_SHORTCUTS), [key]: value };
    saveConfig();
  }

  function setFxKey(value: string) {
    const g = config.value.general;
    if (!g.onboardFx) g.onboardFx = { ...DEFAULT_ONBOARD_FX };
    g.onboardFx.toggleKey = value || "F9";
    saveConfig();
  }

  function resetShortcuts() {
    config.value.general.shortcuts = { ...DEFAULT_SHORTCUTS };
    setFxKey("F9");
  }

  /** "Ctrl+Shift+F9" from a key press, in the format the global shortcut registration reads. */
  function comboFrom(e: KeyboardEvent): string | null {
    if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
    const code = e.code || e.key;
    const key = code.startsWith("Key") ? code.slice(3) : code.startsWith("Digit") ? code.slice(5) : code;
    const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super"].filter(Boolean);
    return [...mods, key].join("+");
  }

  /** Captures a combination into a shortcut field: Esc keeps it, Supr/Retroceso clears it. */
  function capture(e: KeyboardEvent, set: (v: string) => void, clearTo = "") {
    if (e.key === "Tab") return;
    e.preventDefault();
    if (e.key === "Escape") return (e.currentTarget as HTMLInputElement).blur();
    if (e.key === "Backspace" || e.key === "Delete") return set(clearTo);
    const combo = comboFrom(e);
    if (combo) set(combo);
  }

  // LMU's keyboard keys for the electronics (MDT presses them to change TC, bias…).
  let elecKeysMsg = $state("");
  let elecKeysBusy = $state(false);
  const elecMissing = $derived(electronics.missing());
  $effect(() => {
    void electronics.loadKeys(true);
  });

  async function prepareElecKeys() {
    elecKeysBusy = true;
    elecKeysMsg = "";
    try {
      const added = await invoke<[string, string][]>("lmu_add_electronics_keys");
      elecKeysMsg = added.length
        ? `✓ Añadidas ${added.length} teclas en LMU (${added.map(([a, k]) => `${a}: ${k}`).join(", ")}). Copia de seguridad guardada junto a keyboard.json. Abre LMU y listo.`
        : "✓ Ya estaban todas asignadas.";
    } catch (e) {
      elecKeysMsg = `⚠ ${String(e)}`;
    } finally {
      elecKeysBusy = false;
    }
  }

  // Flag LMU pit menu buttons that MDT also uses (re-checked when the binds change).
  $effect(() => {
    void JSON.stringify(wheelControl.actionBinds);
    void wheelControl.checkLmuPitBinds();
  });
</script>

{#snippet group(title: string, intro: string, defs: BindDef[])}
  <div class="space-y-2 p-4">
    <div>
      <div class="text-xs font-bold uppercase tracking-wider text-accent-hi">{title}</div>
      <div class="text-[11px] text-muted">{intro}</div>
    </div>
    <div class="grid gap-2 md:grid-cols-2">
      {#each defs as d (d.id)}<BindRow id={d.id} title={d.title} desc={d.desc} />{/each}
    </div>
  </div>
{/snippet}

<div class="mb-6 card overflow-hidden text-sm">
  <div class="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface-2 px-4 py-3">
    <div>
      <div class="font-semibold text-fg">🎮 Volante y teclado</div>
      <div class="text-xs text-muted">
        Todo lo que puedes manejar sin soltar el volante. Pulsa <b>Asignar</b> y después el botón (o la tecla) que quieras.
      </div>
    </div>
    <span
      class={[
        "rounded-full px-2 py-0.5 font-mono text-[10px] font-bold",
        wheelControl.connectedGamepads.length > 0 ? "bg-emerald-500/20 text-emerald-300" : "bg-white/10 text-muted",
      ]}
    >
      {wheelControl.connectedGamepads.length > 0 ? "✓ Volante detectado" : "Pulsa un botón del volante para detectarlo"}
    </span>
  </div>

  <div class="border-b border-line bg-accent/5 px-4 py-2.5 text-[11px] leading-relaxed text-muted">
    <b class="text-fg">Botones del volante:</b> funcionan siempre, también con Le Mans Ultimate a pantalla completa. Puedes usar los
    mismos botones que ya tienes en LMU: MDT lo detecta y no duplica los cambios.
    <br />
    <b class="text-fg">Teclas:</b> también funcionan con el juego delante. Elige teclas que LMU no use, o el juego también reaccionará
    a ellas (F13–F24 y el teclado numérico suelen estar libres).
  </div>

  <div class="divide-y divide-line">
    {@render group(
      "Radio e ingeniero",
      "Habla con tu ingeniero de pista: preguntas («¿cuánta energía me queda?») u órdenes («pon energía al 66 %»).",
      RADIO,
    )}

    <div>
      {@render group(
        "Panel MFD de MDT (parada en boxes, electrónica, carburante…)",
        "El panel MFD es el widget del HUD con páginas. Con estos botones cambias de página, eliges una opción y cambias su valor, como en el menú de boxes de LMU.",
        MFD,
      )}
      <div class="mx-4 mb-4 flex items-center justify-between gap-3 rounded-lg border border-accent/30 bg-accent/5 p-2.5 text-xs">
        <div>
          <div class="font-semibold text-fg">Ocultar el MFD original de Le Mans Ultimate</div>
          <div class="text-[11px] text-muted">
            Mientras el panel MFD de MDT esté en pantalla, el menú de LMU se oculta y lo manejas todo desde el HUD. Al quitar el panel o
            desactivar esto, vuelve a aparecer.
          </div>
          {#if wheelControl.lmuPitBinds.some((b) => b.clash)}
            <div class="mt-1.5 text-[11px] text-fg">
              ✓ LMU usa estos mismos botones para su menú: MDT detecta cuándo el juego ya ha aplicado el cambio y no lo repite.
            </div>
          {/if}
        </div>
        <Toggle checked={wheelControl.hideLmuMfd} label="Ocultar MFD de LMU" onchange={(v) => wheelControl.setHideLmuMfd(v)} />
      </div>
    </div>

    {@render group("HUD y overlay", "Atajos para el propio HUD mientras conduces.", HUD)}

    {#if wheelControl.telemetryMarks.length > 0}
      <div class="px-4 py-2 text-[11px]">
        <span class="font-bold text-accent-hi">📌 Últimas marcas:</span>
        <span class="ml-2 font-mono text-muted">{wheelControl.telemetryMarks.slice(0, 5).map((m) => m.time).join(" · ")}</span>
      </div>
    {/if}

    <!-- Global keyboard shortcuts -->
    <div class="space-y-2 p-4">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div class="text-xs font-bold uppercase tracking-wider text-accent-hi">Atajos de teclado globales</div>
          <div class="text-[11px] text-muted">
            Combinaciones de teclas que Windows reserva para MDT: el juego no las recibe. Haz clic en la casilla y pulsa la combinación;
            <b>Supr</b> la borra. Mejor con Ctrl/Shift/Alt para no chocar con las teclas del juego.
          </div>
        </div>
        <button type="button" class="btn bg-surface-3 px-2.5 py-1 text-xs text-fg hover:bg-line" onclick={resetShortcuts}>
          ↺ Restablecer
        </button>
      </div>
      <div class="grid gap-2 md:grid-cols-2">
        {#each SHORTCUTS as s (s.key)}
          <div class="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface-2/50 p-2.5">
            <div class="min-w-0">
              <div class="text-xs font-bold text-fg">{s.title}</div>
              <div class="mt-0.5 text-[11px] leading-snug text-muted">{s.desc}</div>
            </div>
            <input
              type="text"
              readonly
              class="field w-36 shrink-0 cursor-pointer text-center font-mono text-xs font-bold text-accent"
              placeholder="Sin atajo"
              value={sc[s.key] ?? DEFAULT_SHORTCUTS[s.key] ?? ""}
              onkeydown={(e) => capture(e, (v) => setShortcut(s.key, v))}
            />
          </div>
        {/each}
        <div class="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface-2/50 p-2.5">
          <div class="min-w-0">
            <div class="text-xs font-bold text-fg">FX onboard ON / OFF</div>
            <div class="mt-0.5 text-[11px] leading-snug text-muted">Enciende o apaga el filtro visual del motor FX.</div>
          </div>
          <input
            type="text"
            readonly
            class="field w-36 shrink-0 cursor-pointer text-center font-mono text-xs font-bold text-accent"
            value={fxKey}
            onkeydown={(e) => capture(e, setFxKey, "F9")}
          />
        </div>
        <div class="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface-2/50 p-2.5">
          <div class="min-w-0">
            <div class="text-xs font-bold text-fg">🛡️ Modo HUD limpio</div>
            <div class="mt-0.5 text-[11px] leading-snug text-muted">
              Deja solo lo esencial (radar, marcha, banderas y radio); vuelve a pulsar para recuperarlo todo. Funciona también con LMU
              delante.
            </div>
          </div>
          <input
            type="text"
            readonly
            class="field w-36 shrink-0 cursor-pointer text-center font-mono text-xs font-bold text-accent"
            value={config.value.general.panicModeKey || "F10"}
            onkeydown={(e) => {
              if (e.key === "Tab") return;
              e.preventDefault();
              if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
              config.value.general.panicModeKey = e.key === "Escape" || e.key === "Backspace" || e.key === "Delete" ? "F10" : e.key;
              saveConfig();
              wheelControl.syncWatchedKeys();
            }}
          />
        </div>
      </div>
    </div>

    <!-- Vista de paneles in-game (Panel lateral tipo NVIDIA vs Centrado/Flotante) -->
    <div class="space-y-2.5 p-4">
      <div>
        <div class="text-xs font-bold uppercase tracking-wider text-accent-hi">Vista de paneles in-game</div>
        <div class="text-[11px] text-muted">
          Elige cómo se despliegan el Menú Rápido y el Editor FX sobre Le Mans Ultimate. En modo lateral quedan acoplados a la
          izquierda sin oscurecer la pista.
        </div>
      </div>
      <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div class="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2/50 p-2.5">
          <div class="min-w-0">
            <div class="text-xs font-bold text-fg">Menú rápido ({sc.quickMenu || "Ctrl+Shift+F3"})</div>
            <div class="mt-0.5 text-[11px] text-muted">También alternable dentro del menú con la tecla V.</div>
          </div>
          <div class="flex shrink-0 gap-1">
            <button
              type="button"
              class={[
                "rounded-md border px-2 py-1 text-[11px] font-bold cursor-pointer",
                (config.value.general.quickMenuLayout ?? "sidebar") === "sidebar"
                  ? "border-accent bg-accent/25 text-fg"
                  : "border-line bg-surface text-muted hover:text-fg",
              ]}
              onclick={() => {
                config.value.general.quickMenuLayout = "sidebar";
                saveConfig();
              }}
            >
              ◧ Lateral
            </button>
            <button
              type="button"
              class={[
                "rounded-md border px-2 py-1 text-[11px] font-bold cursor-pointer",
                config.value.general.quickMenuLayout === "center"
                  ? "border-accent bg-accent/25 text-fg"
                  : "border-line bg-surface text-muted hover:text-fg",
              ]}
              onclick={() => {
                config.value.general.quickMenuLayout = "center";
                saveConfig();
              }}
            >
              ▣ Centro
            </button>
          </div>
        </div>

        <div class="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2/50 p-2.5">
          <div class="min-w-0">
            <div class="text-xs font-bold text-fg">Editor FX ({sc.fxEditor || "Ctrl+Shift+F4"})</div>
            <div class="mt-0.5 text-[11px] text-muted">Acoplado a la izquierda o ventana flotante arrastrable.</div>
          </div>
          <div class="flex shrink-0 gap-1">
            <button
              type="button"
              class={[
                "rounded-md border px-2 py-1 text-[11px] font-bold cursor-pointer",
                (config.value.general.onboardFx?.editorDocked ?? true)
                  ? "border-accent bg-accent/25 text-fg"
                  : "border-line bg-surface text-muted hover:text-fg",
              ]}
              onclick={() => {
                if (!config.value.general.onboardFx) config.value.general.onboardFx = { ...DEFAULT_ONBOARD_FX };
                config.value.general.onboardFx.editorDocked = true;
                saveConfig();
              }}
            >
              ◧ Lateral
            </button>
            <button
              type="button"
              class={[
                "rounded-md border px-2 py-1 text-[11px] font-bold cursor-pointer",
                config.value.general.onboardFx?.editorDocked === false
                  ? "border-accent bg-accent/25 text-fg"
                  : "border-line bg-surface text-muted hover:text-fg",
              ]}
              onclick={() => {
                if (!config.value.general.onboardFx) config.value.general.onboardFx = { ...DEFAULT_ONBOARD_FX };
                config.value.general.onboardFx.editorDocked = false;
                saveConfig();
              }}
            >
              ❐ Flotante
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- LMU keys for the car's electronics -->
    <div class="space-y-1.5 p-4">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div class="text-xs font-bold uppercase tracking-wider text-accent-hi">Electrónica del coche (teclas de LMU)</div>
          <div class="text-[11px] text-muted">
            Para cambiar TC, ABS, mapa motor, reparto, migración, regeneración o barras desde el panel MFD o por voz, MDT pulsa la
            tecla que LMU tiene asignada a cada ajuste (solo con LMU en primer plano). Tus botones del volante en LMU no se tocan: se
            añade una tecla libre (F13–F15, teclado numérico…) a cada ajuste que no tenga. Hazlo con LMU cerrado.
          </div>
        </div>
        <button type="button" class="btn btn-primary shrink-0 px-2.5 py-1 text-xs" disabled={elecKeysBusy} onclick={prepareElecKeys}>
          {elecKeysBusy ? "Preparando…" : "⌨ Preparar teclas"}
        </button>
      </div>
      {#if !electronics.keysKnown}
        <div class="text-[11px] text-muted">Abre LMU para ver qué ajustes tienen ya tecla.</div>
      {:else}
        <div class="text-[11px] {elecMissing.length ? 'text-warn' : 'text-good'}">
          {elecMissing.length ? `Sin tecla en LMU: ${elecMissing.join(", ")}` : "✓ Todos los ajustes de electrónica tienen tecla en LMU"}
        </div>
      {/if}
      {#if elecKeysMsg}<div class="text-[11px] text-fg">{elecKeysMsg}</div>{/if}
    </div>
  </div>
</div>
