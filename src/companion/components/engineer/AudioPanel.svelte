<script lang="ts">
  // Microphone and speakers for the radio, speech recognition, the push-to-talk button and the
  // guide of everything that can be asked by radio.
  import { VOICE_COMMANDS_GUIDE } from "../../../lib/aiEngineer.svelte";
  import { audioDevices } from "../../../lib/audioDevices.svelte";
  import { config, saveConfig } from "../../../lib/config.svelte";
  import { wheelControl } from "../../../lib/wheelControl.svelte";
  import { nav } from "../../nav.svelte";
  import VoiceRecognitionCard from "../VoiceRecognitionCard.svelte";

  const g = $derived(config.value.general);
</script>

<div class="space-y-4">
  <div class="grid gap-4 lg:grid-cols-2">
    <div class="eng-card" data-setting-row>
      <div class="eng-head">
        <div>
          <h3 class="eng-title">Dispositivos de audio</h3>
          <p class="eng-sub">Qué micrófono te escucha y por dónde suena el ingeniero, sin tocar Windows.</p>
        </div>
        <button type="button" class="btn px-3 py-1.5 text-xs" disabled={audioDevices.loading} onclick={() => audioDevices.refresh(true)}>
          {audioDevices.loading ? "Buscando…" : "Buscar"}
        </button>
      </div>
      <div class="mt-4 space-y-3">
        <label class="flex flex-col gap-1.5 text-xs">
          <span class="eng-label">Micrófono</span>
          <select
            class="field py-1.5 text-xs"
            value={g.audioInputId ?? ""}
            onchange={(e) => {
              g.audioInputId = e.currentTarget.value;
              saveConfig();
            }}
          >
            <option value="">El de Windows</option>
            {#each audioDevices.inputs as dev (dev.deviceId)}
              <option value={dev.deviceId}>{dev.label}</option>
            {/each}
          </select>
        </label>
        <label class="flex flex-col gap-1.5 text-xs">
          <span class="eng-label">Salida de sonido</span>
          <select
            class="field py-1.5 text-xs"
            value={g.audioOutputId ?? ""}
            onchange={(e) => {
              g.audioOutputId = e.currentTarget.value;
              saveConfig();
            }}
          >
            <option value="">La de Windows</option>
            {#each audioDevices.outputs as dev (dev.deviceId)}
              <option value={dev.deviceId}>{dev.label}</option>
            {/each}
          </select>
        </label>
        {#if audioDevices.error}<div class="text-[11px] text-amber-300">{audioDevices.error}</div>{/if}
      </div>
    </div>

    <div class="eng-card" data-setting-row>
      <h3 class="eng-title">Hablar por radio (PTT)</h3>
      <p class="eng-sub">Mantén pulsado el botón mientras hablas y suéltalo al acabar: oirás un pitido al abrir el micro.</p>
      <div class="mt-4 flex items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-black/20 px-4 py-3">
        <div class="text-xs">
          {#if wheelControl.actionBinds.aiEngineerPtt}
            <div class="text-muted">Botón asignado</div>
            <div class="font-display text-base font-bold text-fg">{wheelControl.formatBinding(wheelControl.actionBinds.aiEngineerPtt)}</div>
          {:else}
            <div class="font-semibold text-warn">Aún no tienes botón asignado</div>
          {/if}
        </div>
        <button type="button" class="btn px-3 py-1.5 text-xs" onclick={() => nav.openControls()}>Asignar botón</button>
      </div>
    </div>
  </div>

  <div class="eng-card">
    <VoiceRecognitionCard />
  </div>

  <details class="eng-card eng-fold" data-setting-row>
    <summary>
      <span class="eng-title">Guía de comandos de voz</span>
      <span class="eng-sub block">Todo lo que puedes pedir y preguntar por radio.</span>
    </summary>
    <div class="mt-4 grid gap-4 sm:grid-cols-2">
      <div class="space-y-1.5">
        <div class="eng-label">Órdenes</div>
        {#each VOICE_COMMANDS_GUIDE.actions as item (item.say)}
          <div class="rounded-lg bg-black/25 px-3 py-1.5">
            <div class="text-xs font-semibold text-fg">{item.say}</div>
            <div class="text-[10px] text-muted">{item.does}</div>
          </div>
        {/each}
      </div>
      <div class="space-y-1.5">
        <div class="eng-label">Preguntas</div>
        {#each VOICE_COMMANDS_GUIDE.questions as item (item.say)}
          <div class="rounded-lg bg-black/25 px-3 py-1.5">
            <div class="text-xs font-semibold text-fg">{item.say}</div>
            <div class="text-[10px] text-muted">{item.does}</div>
          </div>
        {/each}
      </div>
    </div>
  </details>
</div>
