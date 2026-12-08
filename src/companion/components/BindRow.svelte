<script lang="ts" module>
  import type { WheelGlobalAction } from "../../lib/wheelControl.svelte";
  export type BindId = WheelGlobalAction | "next" | "prev";
</script>

<script lang="ts">
  // One wheel-button / key assignment: what it does, the current binding, "Asignar" and ✕.
  // Used by Settings → "Volante y teclado" and by the first-run assistant.
  import { wheelControl } from "../../lib/wheelControl.svelte";

  let { id, title, desc }: { id: BindId; title: string; desc: string } = $props();

  const bound = $derived(
    id === "next" ? wheelControl.nextBind : id === "prev" ? wheelControl.prevBind : wheelControl.actionBinds[id],
  );
  const learning = $derived(wheelControl.learning === id);

  function clear() {
    if (id === "next" || id === "prev") wheelControl.clearPageBind(id);
    else wheelControl.clearActionBind(id);
  }
</script>

<div class="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface-2/50 p-2.5">
  <div class="min-w-0">
    <div class="text-xs font-bold text-fg">{title}</div>
    <div class="mt-0.5 text-[11px] leading-snug text-muted">{desc}</div>
  </div>
  <div class="flex shrink-0 items-center gap-1">
    <button
      type="button"
      class={[
        "max-w-[170px] truncate rounded-md border px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer",
        learning
          ? "animate-pulse border-amber-400 bg-amber-500 text-black"
          : bound
            ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
            : "border-white/15 bg-black/40 text-white hover:border-accent",
      ]}
      title={bound ? "Pulsa para cambiarlo" : "Pulsa y luego el botón del volante o la tecla"}
      onclick={() => (learning ? wheelControl.cancelLearning() : wheelControl.startLearning(id))}
    >
      {learning ? "Pulsa botón… (cancelar)" : bound ? wheelControl.formatBinding(bound) : "Asignar"}
    </button>
    {#if bound && !learning}
      <button
        type="button"
        class="rounded bg-white/10 px-1.5 py-1 text-[10px] text-muted hover:bg-red-500 hover:text-white cursor-pointer"
        title="Quitar asignación"
        onclick={clear}>✕</button
      >
    {/if}
  </div>
</div>
