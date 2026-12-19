<script lang="ts">
  // Try the engineer without going on track: type a question or hold the button and speak.
  import { aiEngineer } from "../../../lib/aiEngineer.svelte";
  import { live } from "../../../lib/live.svelte";

  let prompt = $state("");
  const SUGGESTIONS = ["¿Cómo voy de combustible?", "¿Cuántas vueltas quedan?", "¿Cómo están los neumáticos?", "¿A cuánto tengo al de delante?"];

  function ask(q = prompt) {
    if (!q.trim() || aiEngineer.busy) return;
    prompt = q;
    void aiEngineer.ask(q, live.snap);
  }
</script>

<div class="eng-card" data-setting-row>
  <h3 class="eng-title">Prueba al ingeniero</h3>
  <p class="eng-sub">Pregúntale algo escribiendo o mantén pulsado el micro y habla, como harías en pista.</p>

  <div class="mt-4 flex flex-wrap items-center gap-2">
    <input
      type="text"
      class="field min-w-0 flex-1 py-2 text-sm"
      placeholder="¿Cómo voy de combustible y neumáticos?"
      bind:value={prompt}
      onkeydown={(e) => e.key === "Enter" && ask()}
    />
    <button type="button" class="btn btn-primary px-4 py-2 text-xs font-bold" disabled={aiEngineer.busy || !prompt.trim()} onclick={() => ask()}>
      {aiEngineer.busy ? "Pensando…" : "Preguntar"}
    </button>
    <button
      type="button"
      class={["btn select-none px-4 py-2 text-xs font-bold", aiEngineer.listening && "animate-pulse bg-red-500! text-white"]}
      disabled={aiEngineer.busy && !aiEngineer.listening}
      onpointerdown={(e) => {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        void aiEngineer.beginPushToTalk(live.snap);
      }}
      onpointerup={() => void aiEngineer.endPushToTalk()}
      onpointercancel={() => void aiEngineer.endPushToTalk()}
      title="Mantén pulsado mientras hablas y suelta al terminar"
    >
      {aiEngineer.listening ? "● Escuchando… suelta para enviar" : "🎙 Mantén para hablar"}
    </button>
  </div>

  <div class="mt-2 flex flex-wrap gap-1.5">
    {#each SUGGESTIONS as s (s)}
      <button
        type="button"
        class="rounded-full border border-white/[0.08] bg-white/[0.03] px-3 py-1 text-[11px] text-muted hover:border-accent/50 hover:text-fg"
        onclick={() => ask(s)}>{s}</button
      >
    {/each}
  </div>

  {#if aiEngineer.lastQuestion || aiEngineer.lastAnswer || aiEngineer.lastError}
    <div class="mt-4 space-y-2">
      {#if aiEngineer.lastQuestion}
        <div class="flex justify-end">
          <div class="max-w-[80%] rounded-2xl rounded-br-md bg-accent/20 px-4 py-2 text-xs text-fg">{aiEngineer.lastQuestion}</div>
        </div>
      {/if}
      {#if aiEngineer.lastAnswer}
        <div class="flex">
          <div class="max-w-[80%] rounded-2xl rounded-bl-md border border-white/[0.08] bg-white/[0.04] px-4 py-2 text-xs text-fg">
            <div class="mb-0.5 text-[10px] font-bold uppercase tracking-wider text-accent-hi">Ingeniero</div>
            {aiEngineer.lastAnswer}
          </div>
        </div>
      {/if}
      {#if aiEngineer.lastError}
        <div class="rounded-xl border border-amber-500/30 bg-amber-950/25 px-3 py-2 text-[11px] text-amber-200">{aiEngineer.lastError}</div>
      {/if}
    </div>
  {/if}
</div>
