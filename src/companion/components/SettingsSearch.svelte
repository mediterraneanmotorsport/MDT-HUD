<script lang="ts">
  // Search box of the Settings page: type "micro", "pantalla siguiente", "tema"… and jump there.
  import { goToSetting, searchSettings, type SettingEntry } from "../settingsSearch";

  let q = $state("");
  let focused = $state(false);
  let active = $state(0);
  let input = $state<HTMLInputElement | null>(null);

  const results = $derived(searchSettings(q));
  const open = $derived(focused && q.trim().length > 0);

  function pick(e: SettingEntry) {
    q = "";
    input?.blur();
    void goToSetting(e);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      active = Math.min(results.length - 1, active + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      active = Math.max(0, active - 1);
    } else if (e.key === "Enter" && results[active]) {
      e.preventDefault();
      pick(results[active]);
    } else if (e.key === "Escape") {
      q = "";
      input?.blur();
    }
  }

  $effect(() => {
    void q;
    active = 0;
  });
</script>

<div class="relative w-full" data-search-ui>
  <div class="flex items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 py-1.5 focus-within:border-accent">
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" class="shrink-0 text-muted" aria-hidden="true"
      ><circle cx="7" cy="7" r="5" stroke="currentColor" stroke-width="1.5" /><path d="m11 11 3.5 3.5" stroke="currentColor" stroke-width="1.5" /></svg
    >
    <input
      bind:this={input}
      bind:value={q}
      type="search"
      class="w-full bg-transparent text-sm text-fg outline-none placeholder:text-muted"
      placeholder="Buscar: micro, botón, tema…"
      aria-label="Buscar en ajustes"
      onfocus={() => (focused = true)}
      onblur={() => setTimeout(() => (focused = false), 150)}
      onkeydown={onKey}
    />
  </div>
  {#if open}
    <div class="absolute right-0 left-0 z-40 mt-1.5 overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
      {#each results as r, i (r.title + r.where)}
        <button
          type="button"
          class={["block w-full px-3 py-2 text-left cursor-pointer", i === active ? "bg-accent/15" : "hover:bg-white/5"]}
          onmouseenter={() => (active = i)}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => pick(r)}
        >
          <div class="text-sm font-semibold text-fg">{r.title}</div>
          <div class="text-[11px] text-muted">{r.where}</div>
        </button>
      {:else}
        <div class="px-3 py-2.5 text-xs text-muted">Nada con «{q}». Prueba con otra palabra (p. ej. «botón», «voz», «tema»).</div>
      {/each}
    </div>
  {/if}
</div>
