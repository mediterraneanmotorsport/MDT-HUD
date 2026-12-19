<script lang="ts">
  // The engineer's brain and character: how it understands questions (fixed phrases, MDT IA or
  // a local LLM), its personality, the automatic reports, and the user's own personalities
  // (phrases per event, export/import with the linked voice).
  import { aiEngineer } from "../../../lib/aiEngineer.svelte";
  import { config, saveConfig } from "../../../lib/config.svelte";
  import { spotter } from "../../../lib/spotter.svelte";
  import { EDITABLE_SPOTTER_EVENTS } from "../../../lib/spotterPhrases";
  import MdtIaCard from "../MdtIaCard.svelte";
  import Toggle from "../Toggle.svelte";

  const ai = $derived(config.value.aiEngineer!);

  const BRAINS = [
    { id: "mdt_ia", name: "MDT IA", hint: "Entiende cualquier pregunta" },
    { id: "local_rules", name: "Frases programadas", hint: "Incluido, sin descargas" },
    { id: "ollama", name: "Ollama", hint: "Tu propio modelo local" },
    { id: "lmstudio", name: "LM Studio", hint: "Servidor compatible OpenAI" },
  ] as const;

  const PERSONALITIES = [
    { id: "wec_pro", name: "Profesional WEC", hint: "Serio y preciso" },
    { id: "motivator", name: "Motivador", hint: "Enérgico y cercano" },
    { id: "strategist", name: "Estratega", hint: "Ritmo y datos" },
    { id: "streamer_hype", name: "Showman", hint: "Vacilón e intenso" },
  ] as const;

  let editingEventKey = $state("Salida a Pista");
  let packMsg = $state("");

  const customList = $derived(Object.values(ai.customPersonalities ?? {}));
  const activeCustom = $derived(ai.customPersonalities?.[ai.personality] ?? null);

  function setBrain(id: (typeof BRAINS)[number]["id"]) {
    ai.brainMode = id;
    if (id === "ollama" && !ai.endpoint.includes("11434")) ai.endpoint = "http://127.0.0.1:11434";
    if (id === "lmstudio" && !ai.endpoint.includes("1234")) ai.endpoint = "http://127.0.0.1:1234";
    saveConfig();
  }

  function setPersonality(id: string) {
    ai.personality = id;
    saveConfig();
  }

  function createCustomPersonality() {
    const id = `custom_${Date.now().toString(36)}`;
    const next = { ...(ai.customPersonalities ?? {}) };
    next[id] = {
      id,
      name: `Mi Ingeniero ${Object.keys(next).length + 1}`,
      description: "Personalidad personalizada de radio",
      llmPrompt:
        "Eres mi ingeniero de pista personal en Le Mans Ultimate. Habla en español natural, directo y conciso (máximo 20 palabras).",
      linkedVoiceProfile: ai.qwen3Profile || "",
      phrases: {
        "Salida a Pista": ["Radio activa, vamos a pista a darlo todo."],
        "Bandera Amarilla": ["Ojo, bandera amarilla delante, precaución."],
        "Bandera Azul": ["Bandera azul, coche rápido detrás."],
        Victoria: ["Victoria, P1, carrerón increíble."],
        "Final Remontada": ["Gran remontada de {gained} posiciones hasta P{place}, enhorabuena."],
        "Final Pesimista": ["Día duro, hemos perdido {lost} posiciones hasta P{place}."],
      },
    };
    ai.customPersonalities = next;
    ai.personality = id;
    saveConfig();
    packMsg = "✓ Personalidad creada";
  }

  function deleteActiveCustom() {
    if (!activeCustom) return;
    const next = { ...(ai.customPersonalities ?? {}) };
    delete next[activeCustom.id];
    ai.customPersonalities = next;
    ai.personality = "wec_pro";
    saveConfig();
    packMsg = "Personalidad eliminada";
  }

  async function exportPersonality(includeWav: boolean) {
    if (!activeCustom) return;
    packMsg = includeWav ? "Empaquetando la voz y los audios generados…" : "";
    try {
      const { filename, json, cacheNote } = await aiEngineer.exportPersonalityPack(activeCustom.id, includeWav);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      const mb = (blob.size / 1048576).toFixed(1);
      packMsg = includeWav ? `✓ Exportado ${filename} (${mb} MB · con la voz${cacheNote ? ` · ${cacheNote}` : ""})` : `✓ Exportado ${filename}`;
    } catch (e) {
      packMsg = `⚠️ ${String(e)}`;
    }
  }

  function importPersonality(ev: Event) {
    const input = ev.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await aiEngineer.importPersonalityPack(String(reader.result || ""));
        packMsg = res.voiceImported
          ? `✓ Importada «${res.name}» con la voz «${res.voiceImported}»` +
            (res.cachedPhrases > 0 ? ` y ${res.cachedPhrases} frases ya generadas` : "")
          : `✓ Importada la personalidad «${res.name}»`;
      } catch (e) {
        packMsg = `⚠️ ${String(e)}`;
      } finally {
        input.value = "";
      }
    };
    reader.readAsText(file);
  }
</script>

<div class="space-y-4">
  <div class="eng-card" data-setting-row>
    <h3 class="eng-title">Cerebro IA</h3>
    <p class="eng-sub">Cómo entiende lo que le preguntas por radio. Todo funciona en tu PC.</p>
    <div class="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
      {#each BRAINS as b (b.id)}
        <button type="button" class={["eng-tile", ai.brainMode === b.id && "on"]} onclick={() => setBrain(b.id)}>
          <div class="font-display text-base font-bold text-fg">{b.name}</div>
          <div class="mt-0.5 text-[11px] text-muted">{b.hint}</div>
        </button>
      {/each}
    </div>

    {#if ai.brainMode === "mdt_ia"}
      <div class="mt-4"><MdtIaCard /></div>
    {:else if ai.brainMode !== "local_rules"}
      <div class="mt-4 grid gap-3 sm:grid-cols-2">
        <label class="flex flex-col gap-1.5 text-xs">
          <span class="eng-label">Dirección del servidor</span>
          <input type="url" class="field py-1.5 font-mono text-xs" bind:value={ai.endpoint} oninput={saveConfig} />
        </label>
        <label class="flex flex-col gap-1.5 text-xs">
          <span class="eng-label">Modelo (ej. gemma3:4b, qwen2.5:3b)</span>
          <input type="text" class="field py-1.5 font-mono text-xs" bind:value={ai.model} oninput={saveConfig} />
        </label>
      </div>
    {/if}
  </div>

  <div class="eng-card" data-setting-row>
    <div class="eng-head">
      <div>
        <h3 class="eng-title">Personalidad</h3>
        <p class="eng-sub">Su forma de hablarte en pista.</p>
      </div>
      <div class="flex items-center gap-3 rounded-xl border border-white/[0.07] bg-black/20 px-3 py-2">
        <div>
          <div class="text-xs font-semibold text-fg">Informe cada {ai.proactiveEveryLaps} vueltas</div>
          <div class="text-[10px] text-muted">Te cuenta cómo vas sin preguntarle</div>
        </div>
        <Toggle
          checked={ai.proactiveEnabled}
          label="Informe automático"
          onchange={(v) => {
            ai.proactiveEnabled = v;
            saveConfig();
          }}
        />
      </div>
    </div>

    <div class="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
      {#each PERSONALITIES as p (p.id)}
        <button type="button" class={["eng-tile", ai.personality === p.id && "on"]} onclick={() => setPersonality(p.id)}>
          <div class="text-sm font-semibold text-fg">{p.name}</div>
          <div class="mt-0.5 text-[11px] text-muted">{p.hint}</div>
        </button>
      {/each}
      {#each customList as cp (cp.id)}
        <button type="button" class={["eng-tile", ai.personality === cp.id && "on"]} onclick={() => setPersonality(cp.id)}>
          <div class="truncate text-sm font-semibold text-fg">{cp.name}</div>
          <div class="mt-0.5 text-[11px] text-accent-hi">Tuya</div>
        </button>
      {/each}
      <button type="button" class="eng-tile eng-tile-add" onclick={createCustomPersonality}>
        <div class="text-sm font-semibold text-fg">＋ Crear la tuya</div>
        <div class="mt-0.5 text-[11px] text-muted">Con tus propias frases</div>
      </button>
    </div>

    <div class="mt-3 flex flex-wrap items-center gap-2">
      <label class="btn cursor-pointer px-3 py-1.5 text-xs">
        Importar personalidad
        <input type="file" accept=".json,.mdtvoice.json" class="hidden" onchange={importPersonality} />
      </label>
      {#if packMsg}<span class="text-[11px] font-semibold text-emerald-300">{packMsg}</span>{/if}
    </div>

    {#if activeCustom}
      <div class="mt-4 space-y-3 rounded-2xl border border-accent/25 bg-accent/[0.04] p-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="eng-label">Editando «{activeCustom.name}»</div>
          <div class="flex flex-wrap gap-1.5">
            <button type="button" class="btn px-2.5 py-1 text-[11px]" onclick={() => exportPersonality(false)} title="Solo las frases y la configuración"
              >Exportar</button
            >
            <button
              type="button"
              class="btn px-2.5 py-1 text-[11px]"
              onclick={() => exportPersonality(true)}
              title="Con la voz vinculada y las frases ya generadas, para que a quien la importe le suene al instante">Exportar con voz</button
            >
            <button
              type="button"
              class="rounded-lg bg-white/[0.06] px-2.5 py-1 text-[11px] text-red-300 hover:bg-red-500 hover:text-white"
              onclick={deleteActiveCustom}>Borrar</button
            >
          </div>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <label class="flex flex-col gap-1.5 text-xs">
            <span class="text-muted">Nombre</span>
            <input
              type="text"
              class="field py-1.5 text-xs"
              value={activeCustom.name}
              oninput={(e) => {
                activeCustom.name = e.currentTarget.value;
                saveConfig();
              }}
            />
          </label>
          <label class="flex flex-col gap-1.5 text-xs">
            <span class="text-muted">Voz ApexPit vinculada (se exporta con ella)</span>
            <select
              class="field py-1.5 text-xs"
              value={activeCustom.linkedVoiceProfile ?? ""}
              onchange={(e) => {
                activeCustom.linkedVoiceProfile = e.currentTarget.value;
                if (e.currentTarget.value) ai.qwen3Profile = e.currentTarget.value;
                saveConfig();
              }}
            >
              <option value="">(La voz en uso)</option>
              {#each aiEngineer.qwen3Status?.profiles ?? [] as prof (prof.name)}
                <option value={prof.name}>{prof.name}</option>
              {/each}
            </select>
          </label>
        </div>
        <div class="space-y-1.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <label class="flex items-center gap-2 text-xs">
              <span class="text-muted">Momento</span>
              <select class="field py-1 text-xs" bind:value={editingEventKey}>
                {#each EDITABLE_SPOTTER_EVENTS as ev (ev.key)}
                  <option value={ev.key}>{ev.label}</option>
                {/each}
              </select>
            </label>
            <button
              type="button"
              class="btn px-2.5 py-1 text-[11px]"
              onclick={() => spotter.trigger(editingEventKey, true, { place: 2, classPlace: 2, sector: 1, gained: 4, lost: 3 })}
            >
              ▶ Probar frase
            </button>
          </div>
          <textarea
            rows="3"
            class="field w-full font-sans text-xs"
            placeholder="Una frase por línea (se eligen al azar sin repetir)…"
            value={(activeCustom.phrases[editingEventKey] ?? []).join("\n")}
            oninput={(e) => {
              activeCustom.phrases[editingEventKey] = e.currentTarget.value
                .split("\n")
                .map((l) => l.trim())
                .filter(Boolean);
              saveConfig();
            }}
          ></textarea>
        </div>
      </div>
    {/if}
  </div>
</div>
