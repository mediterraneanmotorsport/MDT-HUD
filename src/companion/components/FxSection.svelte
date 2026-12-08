<script lang="ts">
  // Collapsible MDT-FX section with an optional ON/OFF switch and live FPS next to it, so each
  // block can be switched while watching what it costs (FxStudio.svelte, 2026-12-06).
  import { untrack, type Snippet } from "svelte";
  import Toggle from "./Toggle.svelte";

  let {
    id,
    title,
    subtitle = "",
    enabled = undefined,
    onToggle = undefined,
    active = undefined,
    fps = undefined,
    defaultOpen = false,
    lockWhenOff = true,
    children,
  }: {
    id: string;
    title: string;
    subtitle?: string;
    /** undefined = section without ON/OFF (tools, presets). */
    enabled?: boolean;
    onToggle?: (v: boolean) => void;
    /** Number of effects of the section currently doing something (shown as a badge). */
    active?: number;
    /** Live FX engine FPS, shown next to the switch while the engine runs. */
    fps?: number;
    defaultOpen?: boolean;
    /** Grey out and block the content while OFF (false when part of it works without the switch). */
    lockWhenOff?: boolean;
    children: Snippet;
  } = $props();

  const storeKey = () => `mdt-fx-section-open:${id}`;
  // Open / closed is remembered per section; the initial read is deliberately one-off.
  let open = $state(
    untrack(() => {
      try {
        const v = localStorage.getItem(storeKey());
        return v === null ? defaultOpen : v === "1";
      } catch {
        return defaultOpen;
      }
    }),
  );

  function toggleOpen() {
    open = !open;
    try {
      localStorage.setItem(storeKey(), open ? "1" : "0");
    } catch {}
  }

  const off = $derived(enabled === false);

  // The settings search opens the group it points into.
  $effect(() => {
    const onOpen = (e: Event) => {
      if ((e as CustomEvent<string>).detail === id && !open) toggleOpen();
    };
    window.addEventListener("mdt-open-section", onOpen);
    return () => window.removeEventListener("mdt-open-section", onOpen);
  });
</script>

<div class={["card flex flex-col", off && "border-white/[0.06]"]}>
  <div class="flex items-center gap-3 px-4 py-3">
    <button
      type="button"
      class="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer"
      aria-expanded={open}
      onclick={toggleOpen}
    >
      <span
        class="shrink-0 text-xs text-muted transition-transform duration-150"
        style:transform={open ? "rotate(90deg)" : "rotate(0deg)"}>▶</span
      >
      <span class="min-w-0">
        <span class={["block text-sm font-bold", off ? "text-muted" : "text-fg"]}>{title}</span>
        {#if subtitle}
          <span class="block truncate text-[11px] text-muted">{subtitle}</span>
        {/if}
      </span>
    </button>
    {#if active !== undefined}
      <span
        class={[
          "shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold",
          off
            ? "border-white/[0.1] text-faint"
            : active > 0
              ? "border-accent/40 bg-accent/10 text-accent"
              : "border-white/[0.1] text-muted",
        ]}
        title="Efectos de este apartado que están haciendo algo"
      >
        {off ? "OFF" : active > 0 ? `${active} activo${active === 1 ? "" : "s"}` : "sin efectos"}
      </span>
    {/if}
    {#if enabled !== undefined && onToggle}
      {#if fps !== undefined && fps > 0}
        <span
          class="shrink-0 font-mono text-[11px] font-bold text-muted"
          title="FPS del motor FX ahora mismo: apaga y enciende el apartado para ver lo que cuesta"
          >{fps.toFixed(0)} FPS</span
        >
      {/if}
      <Toggle checked={enabled} label={`${title}: ON/OFF`} onchange={onToggle} />
    {/if}
  </div>
  {#if open}
    <div
      class={["flex flex-col gap-3.5 border-t border-line px-4 pt-3 pb-4", off && lockWhenOff && "pointer-events-none opacity-40"]}
      inert={off && lockWhenOff}
    >
      {@render children()}
    </div>
  {/if}
</div>
