<script lang="ts">
  // Picks the picture of a voice: a ready-made one, a file of the driver's, or none.
  // `onpick` gets JPEG base64 (null = no picture). See lib/voicePhoto.ts.
  import { fileToPhoto, PRESET_AVATARS, presetPhoto } from "../../lib/voicePhoto";

  let {
    open = $bindable(false),
    title = "Foto de la voz",
    canRemove = false,
    onpick,
  }: {
    open: boolean;
    title?: string;
    canRemove?: boolean;
    onpick: (jpegBase64: string | null) => void | Promise<void>;
  } = $props();

  let error = $state("");
  let busy = $state(false);

  async function pick(b64: string | null) {
    busy = true;
    error = "";
    try {
      await onpick(b64);
      open = false;
    } catch (e) {
      error = String(e).replace(/^Error:\s*/, "");
    } finally {
      busy = false;
    }
  }

  async function upload(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    (e.currentTarget as HTMLInputElement).value = "";
    if (!file) return;
    try {
      await pick(await fileToPhoto(file));
    } catch (err) {
      error = String(err).replace(/^Error:\s*/, "");
    }
  }
</script>

{#if open}
  <div class="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
    <div class="w-full max-w-md overflow-hidden rounded-2xl border border-accent/45 bg-[#0b1320] shadow-2xl">
      <div class="flex items-center justify-between border-b border-white/10 bg-black/40 px-4 py-3">
        <div class="font-display text-sm font-black text-white">📷 {title}</div>
        <button type="button" class="rounded px-2 py-1 text-xs text-white/50 hover:bg-white/10 hover:text-white cursor-pointer" onclick={() => (open = false)}
          >Cerrar</button
        >
      </div>
      <div class="space-y-4 p-4">
        <div>
          <div class="mb-2 text-[11px] font-semibold uppercase text-white/55">Elige una</div>
          <div class="grid grid-cols-6 gap-2">
            {#each PRESET_AVATARS as p (p.icon)}
              <button
                type="button"
                disabled={busy}
                class="aspect-square rounded-full text-2xl ring-accent transition hover:scale-105 hover:ring-2 cursor-pointer"
                style="background: linear-gradient(135deg, {p.from}, {p.to})"
                onclick={() => pick(presetPhoto(p))}>{p.icon}</button
              >
            {/each}
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <label class="btn btn-primary px-3 py-1.5 text-xs font-bold cursor-pointer">
            📁 Subir foto
            <input type="file" accept="image/*" class="hidden" disabled={busy} onchange={upload} />
          </label>
          {#if canRemove}
            <button type="button" class="btn px-3 py-1.5 text-xs" disabled={busy} onclick={() => pick(null)}>Quitar foto</button>
          {/if}
          <span class="text-[11px] text-white/45">Se recorta en cuadrado automáticamente.</span>
        </div>
        {#if error}<div class="rounded-lg border border-red-400/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">{error}</div>{/if}
      </div>
    </div>
  </div>
{/if}
