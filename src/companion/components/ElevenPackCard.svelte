<script lang="ts">
  // ElevenLabs phrase packs for everyone: import a `.mdtvoz11.json` someone generated with their
  // voice, and its fixed spotter calls play with that voice (with their expressions) without a key
  // or credits. Every other message keeps the engine chosen above.
  import { invoke } from "@tauri-apps/api/core";
  import { onMount } from "svelte";
  import { aiEngineer } from "../../lib/aiEngineer.svelte";
  import { isNativeTauri } from "../../lib/api";
  import { config, saveConfig } from "../../lib/config.svelte";

  interface PackInfo {
    id: string;
    name: string;
    voiceName: string;
    model: string;
    phrases: number;
    audios: number;
  }

  const ai = $derived(config.value.aiEngineer!);
  let packs = $state<PackInfo[]>([]);
  let msg = $state("");
  let busy = $state(false);

  async function refresh() {
    if (!isNativeTauri()) return;
    packs = await invoke<PackInfo[]>("list_elevenlabs_packs").catch(() => []);
    if (ai.elevenPack && !packs.some((p) => p.id === ai.elevenPack)) choose("");
  }
  onMount(() => void refresh());

  function choose(id: string) {
    ai.elevenPack = id || undefined;
    aiEngineer.resetPackIndex();
    saveConfig();
  }

  function importFile(ev: Event) {
    const input = ev.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    busy = true;
    msg = "Importando paquete…";
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const info = await invoke<PackInfo>("import_elevenlabs_pack", { json: String(reader.result || "") });
        await refresh();
        choose(info.id);
        msg = `✓ «${info.name}» importado y activado: ${info.phrases} frases (${info.audios} audios).`;
      } catch (e) {
        msg = `⚠️ ${String(e)}`;
      } finally {
        busy = false;
        input.value = "";
      }
    };
    reader.readAsText(file);
  }

  async function remove(p: PackInfo) {
    try {
      await invoke("delete_elevenlabs_pack", { id: p.id });
      if (ai.elevenPack === p.id) choose("");
      await refresh();
      msg = `Paquete «${p.name}» borrado.`;
    } catch (e) {
      msg = `⚠️ ${String(e)}`;
    }
  }

  async function test() {
    msg = "";
    await aiEngineer.speakWithRadio("Coche a tu izquierda.", { answer: true });
  }

  const active = $derived(packs.find((p) => p.id === ai.elevenPack));
</script>

<div class="space-y-2 rounded-lg border border-violet-500/25 bg-violet-950/10 p-3">
  <div class="space-y-0.5">
    <div class="text-xs font-bold text-violet-300">🎁 Paquete de frases con voz MDTLabs</div>
    <div class="text-[11px] text-muted">
      Avisos de pista fijos («Coche a tu izquierda», banderas, «Libre»…) ya grabados con una voz de MDTLabs y su
      emoción. No necesitas cuenta ni gastas nada. Lo que lleva datos (tiempos, nombres, posiciones) y las respuestas
      siguen saliendo con el motor de voz de arriba.
    </div>
  </div>

  <div class="flex flex-wrap items-center gap-2">
    <select class="field flex-1 py-1.5 text-xs" value={ai.elevenPack ?? ""} onchange={(e) => choose(e.currentTarget.value)}>
      <option value="">Sin paquete</option>
      {#each packs as p (p.id)}
        <option value={p.id}>{p.name}{p.voiceName ? ` · ${p.voiceName}` : ""} · {p.phrases} frases</option>
      {/each}
    </select>
    <label class="btn cursor-pointer px-3 text-xs" class:opacity-50={busy}>
      Importar paquete…
      <input type="file" accept=".json,.mdtvoz11.json" class="hidden" disabled={busy} onchange={importFile} />
    </label>
    {#if active}
      <button type="button" class="btn px-2.5 text-xs" disabled={aiEngineer.speaking} onclick={() => void test()}>Probar</button>
      <button type="button" class="btn px-2.5 text-xs" onclick={() => void remove(active)}>Borrar</button>
    {/if}
  </div>
  {#if msg}
    <div class="text-[11px] text-muted">{msg}</div>
  {/if}
</div>
