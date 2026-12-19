<script lang="ts">
  // What the engineer says by itself (track calls included) and how much: level, topics and the gap between messages,
  // for every session or for one session type on its own.
  import { invoke } from "@tauri-apps/api/core";
  import { config, saveConfig } from "../../../lib/config.svelte";
  import { spotter } from "../../../lib/spotter.svelte";
  import Toggle from "../Toggle.svelte";
  import { radio, RADIO_LEVELS, RADIO_SCOPES, RADIO_TOPICS, type RadioScope } from "../../../lib/radioPolicy.svelte";

  let radioScope = $state<RadioScope>("all");
  const sp = $derived(config.value.spotter);
  const myName = $derived(config.value.general.myCard?.name?.trim().split(/\s+/)[0] ?? "");

  // How long a non-urgent message may wait (lib/aiEngineer maxWaitFor: 0.6×, 1×, 1.6× of 7 s / 6 s).
  const WAIT_MODES = [
    { id: "short", label: "Esperan poco", hint: "Hasta 4 s: si no cabe, se calla" },
    { id: "normal", label: "Normal", hint: "Hasta 7 s" },
    { id: "long", label: "Esperan más", hint: "Hasta 11 s: casi todo se dice" },
  ] as const;
  const waitMode = $derived(config.value.radio?.waitMode ?? "normal");

  function setRadio<K extends "waitMode" | "joinCalls" | "logAll">(key: K, value: NonNullable<typeof config.value.radio>[K]) {
    config.value.radio = { level: "normal", ...config.value.radio, [key]: value };
    saveConfig();
  }
</script>

<div class="eng-card" data-setting-row>
  <div class="eng-head">
    <div>
      <h3 class="eng-title">Radio: qué te dice y cuánto</h3>
      <p class="eng-sub">
        Todo lo que el ingeniero te dice por su cuenta, avisos de pista incluidos (coches al lado, banderas, límites…). Lo que
        le preguntas siempre te lo contesta. Por voz: «silencio», «ya puedes hablar», «habla menos», «habla más» y «repite».
      </p>
    </div>
    <label class="flex items-center gap-2 text-xs text-muted">
      Ajustes para
      <select class="field py-1 text-xs" bind:value={radioScope}>
        {#each RADIO_SCOPES as sc (sc.id)}
          <option value={sc.id}>{sc.label}{sc.id !== "all" && radio.hasOwn(sc.id) ? " · propios" : ""}</option>
        {/each}
      </select>
    </label>
  </div>

  {#if radio.session}
    <p class="mt-2 text-[11px] text-muted">
      Ahora: <b class="text-fg">{RADIO_SCOPES.find((s) => s.id === radio.session)?.label}</b>
      ({radio.activeScope === "all" ? "usa los generales" : "con los suyos"})
    </p>
  {/if}
  {#if radioScope !== "all"}
    <div class="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted">
      {#if radio.hasOwn(radioScope)}
        <span>{RADIO_SCOPES.find((s) => s.id === radioScope)?.label} tiene sus propios ajustes.</span>
        <button type="button" class="underline hover:text-fg" onclick={() => radioScope !== "all" && radio.clearSession(radioScope)}>
          Volver a los generales
        </button>
      {:else}
        <span>Usa los ajustes generales. Si cambias algo aquí, esta sesión tendrá los suyos.</span>
      {/if}
    </div>
  {/if}

  <div class="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
    {#each RADIO_LEVELS as lvl (lvl.id)}
      {@const on = radio.levelFor(radioScope) === lvl.id}
      <button type="button" class={["eng-tile", on && "on"]} onclick={() => radio.setLevel(lvl.id, radioScope)}>
        <div class="text-sm font-semibold text-fg">{lvl.label}</div>
        <div class="mt-0.5 text-[11px] text-muted">{lvl.hint}</div>
      </button>
    {/each}
  </div>

  <label class="mt-4 flex flex-wrap items-center gap-2 text-xs text-muted">
    Mínimo entre mensajes no urgentes
    <input
      type="number"
      min="0"
      max="120"
      step="5"
      class="input w-16 px-1.5 py-1 text-xs"
      value={config.value.radio?.minGapSec ?? 15}
      onchange={(e) => radio.setMinGap(Number((e.target as HTMLInputElement).value))}
    />
    segundos · lo que no puede decir a tiempo se descarta
  </label>

  <div class="mt-4 border-t border-white/[0.06] pt-3">
    <div class="eng-label">Cola de radio</div>
    <p class="mt-1 text-[11px] text-muted">
      Cuando la radio está ocupada, los avisos esperan su turno. Coches al lado y banderas nunca esperan.
    </p>
    <div class="mt-2 grid grid-cols-3 gap-2">
      {#each WAIT_MODES as m (m.id)}
        <button type="button" class={["eng-tile", waitMode === m.id && "on"]} onclick={() => setRadio("waitMode", m.id)}>
          <div class="text-sm font-semibold text-fg">{m.label}</div>
          <div class="mt-0.5 text-[11px] text-muted">{m.hint}</div>
        </button>
      {/each}
    </div>
    <div class="mt-3 grid gap-4 lg:grid-cols-2">
      <div class="flex items-start justify-between gap-3">
        <div>
          <div class="eng-label">Juntar avisos seguidos</div>
          <p class="mt-1 text-[11px] text-muted">
            Si esperan varios a la vez, van en una sola frase: «Bandera azul. Y otra cosa: Pérez a tres décimas detrás».
          </p>
        </div>
        <Toggle
          checked={config.value.radio?.joinCalls !== false}
          label="Juntar avisos seguidos"
          onchange={(v) => setRadio("joinCalls", v)}
        />
      </div>
      <div class="flex items-start justify-between gap-3">
        <div>
          <div class="eng-label">Guardar todo en el registro</div>
          <p class="mt-1 text-[11px] text-muted">
            Lo que dice la radio, lo que se cortó y lo que no llegó a decir, junto a tus preguntas. Sirve para revisar una
            carrera después.
            <button type="button" class="underline hover:text-fg" onclick={() => void invoke("open_radio_log_folder").catch(() => {})}>
              Abrir el registro
            </button>
          </p>
        </div>
        <Toggle
          checked={config.value.radio?.logAll !== false}
          label="Guardar todo en el registro"
          onchange={(v) => setRadio("logAll", v)}
        />
      </div>
    </div>
  </div>

  <div class="mt-4 border-t border-white/[0.06] pt-3">
    <div class="eng-label">Temas</div>
    <div class="mt-2 grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
      {#each RADIO_TOPICS as t (t.id)}
        {@const own = radio.ownTopics(radioScope)[t.id]}
        <label class="flex items-center gap-2 rounded-lg px-2 py-1 text-xs hover:bg-white/5">
          <input
            type="checkbox"
            checked={radio.topicOnFor(t.id, radioScope)}
            onchange={(e) => radio.setTopic(t.id, (e.target as HTMLInputElement).checked, radioScope)}
          />
          <span class={own == null ? "text-fg" : "font-semibold text-accent"}>{t.label}</span>
        </label>
      {/each}
    </div>
    {#if Object.keys(radio.ownTopics(radioScope)).length}
      <button
        type="button"
        class="mt-2 text-[11px] text-muted underline hover:text-fg"
        onclick={() => RADIO_TOPICS.forEach((t) => radio.setTopic(t.id, null, radioScope))}
      >
        Volver a lo que marca el nivel (los temas en color son cambios tuyos)
      </button>
    {/if}
  </div>
  <div class="mt-4 grid gap-4 border-t border-white/[0.06] pt-3 lg:grid-cols-2">
    <div class="flex items-start justify-between gap-3">
      <div>
        <div class="eng-label">No molestar en curva rápida o frenada fuerte</div>
        <p class="mt-1 text-[11px] text-muted">
          Guarda lo que no es urgente (energía, sectores, ritmo) hasta la recta. Coches al lado y banderas, al momento.
        </p>
      </div>
      <Toggle
        checked={Boolean(sp?.quietInFastCorners)}
        label="No molestar en curva"
        onchange={(v) => {
          if (!sp) return;
          sp.quietInFastCorners = v;
          saveConfig();
        }}
      />
    </div>

    <div>
      <div class="eng-label">Tu nombre en la radio</div>
      <div class="mt-2 flex flex-wrap items-center gap-2">
        <input
          type="text"
          class="input min-w-0 flex-1 px-3 py-1.5 text-sm"
          placeholder={myName ? `Vacío = ${myName} (de Mi tarjeta)` : "Nombre o apodo (vacío = tu nombre en LMU)"}
          value={sp?.driverName ?? ""}
          oninput={(e) => {
            if (!sp) return;
            sp.driverName = e.currentTarget.value;
            saveConfig();
          }}
        />
        <button type="button" class="btn px-3 py-1.5 text-xs" onclick={() => spotter.trigger("Bandera Azul", true)}>▶ Probar un aviso</button>
      </div>
      <label class="mt-2 flex flex-col gap-1 text-xs">
        <span class="text-muted">Cuántas veces dice tu nombre · {Math.round((sp?.driverNameFrequency ?? 0.15) * 100)} %</span>
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          class="eng-range"
          value={sp?.driverNameFrequency ?? 0.15}
          oninput={(e) => {
            if (!sp) return;
            sp.driverNameFrequency = Number(e.currentTarget.value);
            saveConfig();
          }}
        />
      </label>
    </div>
  </div>
</div>

