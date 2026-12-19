<script lang="ts">
  // ElevenLabs voice for the engineer: the driver's own API key and voice, the model, how the
  // voice sounds and the expressions by situation (laughs, sighs, excitement…).
  import { invoke } from "@tauri-apps/api/core";
  import { aiEngineer } from "../../lib/aiEngineer.svelte";
  import { config, saveConfig } from "../../lib/config.svelte";
  import { modelSupportsTags, type VoiceMood } from "../../lib/voiceExpressions";

  interface Voice {
    voiceId: string;
    name: string;
    category: string;
  }

  const MODELS = [
    { id: "eleven_v4_turbo", label: "v4 Turbo · rápido y con expresiones (recomendado)" },
    { id: "eleven_v4", label: "v4 · máxima calidad y expresiones (más lento)" },
    { id: "eleven_flash_v2_5", label: "Flash v2.5 · el más barato, sin expresiones" },
    { id: "eleven_multilingual_v2", label: "Multilingual v2 · sin expresiones" },
  ];

  const ai = $derived(config.value.aiEngineer!);
  let voices = $state<Voice[]>([]);
  let busy = $state(false);
  let msg = $state("");
  let showKey = $state(false);
  const model = $derived(ai.elevenModel || "eleven_v4_turbo");
  const tags = $derived(modelSupportsTags(model));

  async function loadVoices() {
    busy = true;
    msg = "";
    try {
      voices = await invoke<Voice[]>("list_elevenlabs_voices", { apiKey: ai.elevenApiKey ?? "" });
      msg = voices.length ? `${voices.length} voces en tu cuenta.` : "Tu cuenta no tiene voces.";
      if (!ai.elevenVoiceId && voices[0]) pick(voices[0].voiceId);
    } catch (e) {
      msg = String(e);
    } finally {
      busy = false;
    }
  }

  function pick(id: string) {
    const v = voices.find((x) => x.voiceId === id);
    ai.elevenVoiceId = id;
    if (v) ai.elevenVoiceName = v.name;
    saveConfig();
  }

  const SAMPLES: { label: string; text: string; mood: VoiceMood }[] = [
    { label: "Normal", text: "Radio check, te recibo alto y claro. Gomas en ventana, empuja.", mood: "calm" },
    { label: "Coche al lado", text: "Coche a la izquierda.", mood: "urgent" },
    { label: "Posición ganada", text: "¡Bien hecho! Posición ganada, ahora a por el siguiente.", mood: "excited" },
    { label: "Posición perdida", text: "Nos ha pasado. Tranquilo, quedan muchas vueltas.", mood: "disappointed" },
    { label: "Victoria", text: "¡Victoria! ¡Lo has hecho, campeón! Enhorabuena a todo el equipo.", mood: "celebrate" },
  ];

  async function test(s: (typeof SAMPLES)[number]) {
    msg = "";
    await aiEngineer.speakWithRadio(s.text, { answer: true, mood: s.mood });
    if (aiEngineer.lastError?.includes("MDTLabs")) msg = aiEngineer.lastError;
  }

  async function clearCache() {
    const n = await invoke<number>("clear_elevenlabs_cache").catch(() => 0);
    aiEngineer.releaseAudioCache();
    msg = n ? `Borradas ${n} frases guardadas: se generarán otra vez con los ajustes nuevos.` : "No había frases guardadas.";
  }

  // ---- Pack to share: every fixed spotter call with this voice and its expressions.
  let packName = $state("");
  let packMsg = $state("");
  const estimate = $derived.by(() => {
    void ai.personality;
    void ai.elevenExpressions;
    void ai.elevenModel;
    const { plan, characters } = aiEngineer.packPlan();
    return { phrases: plan.length, takes: plan.reduce((n, p) => n + p.variants.length, 0), characters };
  });

  async function generatePack() {
    packMsg = "";
    try {
      const { filename, json, phrases, failed } = await aiEngineer.buildElevenPack(packName || ai.elevenVoiceName || "");
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      const mb = (blob.size / 1024 / 1024).toFixed(1);
      packMsg = `✓ ${filename} guardado (${phrases} frases, ${mb} MB)` + (failed ? ` · ${failed} audios fallaron: vuelve a generarlo para completarlos.` : ".");
    } catch (e) {
      packMsg = `⚠️ ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  function setNum(key: "elevenStability" | "elevenSimilarity" | "elevenSpeed", v: number) {
    ai[key] = v;
    saveConfig();
  }
</script>

<div class="space-y-3 rounded-lg border border-violet-500/35 bg-violet-950/15 p-3">
  <div class="space-y-0.5">
    <div class="text-xs font-bold text-violet-300">🎙️ MDTLabs · voz en la nube con tu cuenta</div>
    <div class="text-[11px] text-muted">
      Necesita internet y gasta créditos de tu plan. Cada frase se guarda en el disco: las que se repiten (avisos del
      spotter) suenan al instante, sin conexión y sin volver a gastar. Tu clave solo se guarda en tu configuración y solo se
      envía a MDTLabs.
    </div>
  </div>

  <label class="flex flex-col gap-1 text-xs">
    <span class="font-semibold text-muted uppercase">Clave de la API (xi-api-key)</span>
    <div class="flex gap-2">
      <input
        class="field flex-1 py-1.5 font-mono text-xs"
        type={showKey ? "text" : "password"}
        autocomplete="off"
        spellcheck="false"
        placeholder="sk_…"
        value={ai.elevenApiKey ?? ""}
        onchange={(e) => {
          ai.elevenApiKey = e.currentTarget.value.trim();
          saveConfig();
        }}
      />
      <button type="button" class="btn px-2 text-xs" onclick={() => (showKey = !showKey)}>{showKey ? "Ocultar" : "Ver"}</button>
      <button type="button" class="btn px-3 text-xs" disabled={busy || !ai.elevenApiKey} onclick={loadVoices}>
        {busy ? "Cargando…" : "Cargar mis voces"}
      </button>
    </div>
  </label>

  <div class="grid gap-3 sm:grid-cols-2">
    <label class="flex flex-col gap-1 text-xs">
      <span class="font-semibold text-muted uppercase">Voz</span>
      <select class="field py-1.5 text-xs" value={ai.elevenVoiceId ?? ""} onchange={(e) => pick(e.currentTarget.value)}>
        {#if voices.length === 0}
          <option value={ai.elevenVoiceId ?? ""}>{ai.elevenVoiceName || "(pulsa «Cargar mis voces»)"}</option>
        {/if}
        {#each voices as v (v.voiceId)}
          <option value={v.voiceId}>{v.name}{v.category && v.category !== "premade" ? " · tuya" : ""}</option>
        {/each}
      </select>
    </label>
    <label class="flex flex-col gap-1 text-xs">
      <span class="font-semibold text-muted uppercase">Modelo</span>
      <select
        class="field py-1.5 text-xs"
        value={model}
        onchange={(e) => {
          ai.elevenModel = e.currentTarget.value;
          saveConfig();
        }}
      >
        {#each MODELS as m (m.id)}
          <option value={m.id}>{m.label}</option>
        {/each}
      </select>
    </label>
  </div>

  <label class="flex flex-col gap-1 text-xs">
    <span class="font-semibold text-muted uppercase">Expresiones según la situación</span>
    <select
      class="field py-1.5 text-xs"
      disabled={!tags}
      value={tags ? (ai.elevenExpressions ?? "full") : "off"}
      onchange={(e) => {
        ai.elevenExpressions = e.currentTarget.value as "off" | "subtle" | "full";
        saveConfig();
      }}
    >
      <option value="full">Completas · tono, risas, suspiros y respiraciones</option>
      <option value="subtle">Sutiles · solo el tono (urgente, serio, emocionado…)</option>
      <option value="off">Apagadas · voz neutra</option>
    </select>
    <span class="text-[11px] text-muted">
      {#if tags}
        Coche al lado: urgente. Banderas: serio. Sanción: firme. Posición ganada o récord: emocionado. Posición perdida o
        abandono: decepcionado y un suspiro. Victoria o podio: celebración con risa. Lo que preguntas: tranquilo.
      {:else}
        Este modelo no entiende las etiquetas de expresión: usa v4 Turbo o v4 para tenerlas.
      {/if}
    </span>
  </label>

  <div class="grid gap-3 sm:grid-cols-3">
    {#each [
      { key: "elevenStability", label: "Estabilidad", hint: "Baja = más expresiva", min: 0, max: 1, step: 0.05, def: 0.45 },
      { key: "elevenSimilarity", label: "Parecido a la voz", hint: "Alta = más fiel", min: 0, max: 1, step: 0.05, def: 0.8 },
      { key: "elevenSpeed", label: "Velocidad", hint: "1 = normal", min: 0.7, max: 1.2, step: 0.05, def: 1.05 },
    ] as const as s (s.key)}
      <label class="flex flex-col gap-1 text-xs">
        <span class="font-semibold text-muted uppercase">{s.label} · {(ai[s.key] ?? s.def).toFixed(2)}</span>
        <input
          type="range"
          min={s.min}
          max={s.max}
          step={s.step}
          value={ai[s.key] ?? s.def}
          onchange={(e) => setNum(s.key, Number(e.currentTarget.value))}
        />
        <span class="text-[10px] text-muted">{s.hint}</span>
      </label>
    {/each}
  </div>

  <div class="flex flex-wrap items-center gap-2">
    <span class="text-[11px] font-semibold text-muted">Probar:</span>
    {#each SAMPLES as s (s.label)}
      <button
        type="button"
        class="btn px-2.5 py-1 text-[11px]"
        disabled={aiEngineer.speaking || !ai.elevenApiKey || !ai.elevenVoiceId}
        onclick={() => void test(s)}>{s.label}</button
      >
    {/each}
    <button type="button" class="btn ml-auto px-2.5 py-1 text-[11px]" onclick={() => void clearCache()}>
      Borrar frases guardadas
    </button>
  </div>
  {#if msg}
    <div class="text-[11px] text-muted">{msg}</div>
  {/if}

  <div class="space-y-2 border-t border-violet-500/20 pt-3">
    <div class="space-y-0.5">
      <div class="text-xs font-bold text-violet-300">🎁 Paquete para compartir</div>
      <div class="text-[11px] text-muted">
        Graba con tu voz todos los avisos de pista fijos de tu personalidad, cada uno con la emoción de su situación. Los
        que llevan risa o suspiro se graban dos veces (con y sin) para que no suenen siempre igual. Quien importe el archivo
        los oirá con tu voz sin cuenta ni créditos. Lo que ya está generado no se vuelve a cobrar.
      </div>
      <div class="text-[11px] text-amber-300/90">
        Antes de repartirlo: comprueba que tu plan de MDTLabs permite usar el audio fuera de tu cuenta, y si la voz es
        clonada de una persona, que esté de acuerdo.
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <input
        class="field flex-1 py-1.5 text-xs"
        placeholder={ai.elevenVoiceName || "Nombre del paquete"}
        bind:value={packName}
        disabled={!!aiEngineer.packJob}
      />
      {#if aiEngineer.packJob}
        <button type="button" class="btn px-3 text-xs" onclick={() => aiEngineer.stopPackJob()}>Detener</button>
      {:else}
        <button
          type="button"
          class="btn px-3 text-xs"
          disabled={!ai.elevenApiKey || !ai.elevenVoiceId || estimate.phrases === 0}
          onclick={() => void generatePack()}>Generar paquete</button
        >
      {/if}
    </div>
    <div class="text-[11px] text-muted">
      {estimate.phrases} frases · {estimate.takes} audios · hasta {estimate.characters.toLocaleString("es-ES")} caracteres de tu plan
      (menos si ya habías oído algunas).
    </div>
    {#if aiEngineer.packJob}
      {@const j = aiEngineer.packJob}
      <div class="h-1.5 overflow-hidden rounded bg-violet-950/60">
        <div class="h-full bg-violet-400 transition-all" style="width: {Math.round((j.done / Math.max(1, j.total)) * 100)}%"></div>
      </div>
      <div class="text-[11px] text-muted">Generando {j.done} / {j.total}{j.failed ? ` · ${j.failed} fallidos` : ""}…</div>
    {/if}
    {#if packMsg}
      <div class="text-[11px] text-muted">{packMsg}</div>
    {/if}
  </div>
</div>
