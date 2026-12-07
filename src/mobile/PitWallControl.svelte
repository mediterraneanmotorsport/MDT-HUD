<script lang="ts">
  // Pit wall control: the person on the phone or tablet changes LMU's pit menu and the car's
  // electronics for the driver. Needs "Permitir cambiar la parada…" on in MDT and the code that the
  // pit wall link from MDT carries (#pitwall?t=…). The driver hears every change on the radio.
  import { onMount } from "svelte";
  import { ELEC } from "../lib/electronics.svelte";
  import { useLive } from "../lib/live.svelte";
  import { isAdjustable, pitLabel, pitValue, type PitMenuEntry } from "../lib/pitMenu.svelte";
  import { MOBILE_SERVER_BASE } from "../lib/wheelControl.svelte";

  let { cardClass = "" }: { cardClass?: string } = $props();

  const live = useLive();
  const p = $derived(live.snap?.player);

  const TOKEN_KEY = "mdt_remote_token";
  let token = $state("");
  let enabled = $state<boolean | null>(null);
  let menu = $state<PitMenuEntry[]>([]);
  let estimate = $state<number | null>(null);
  let profiles = $state<string[]>([]);
  let message = $state("");
  let busy = $state(false);
  let tab = $state<"pit" | "elec">("pit");

  async function call(path: string, body?: unknown): Promise<any> {
    const res = await fetch(`${MOBILE_SERVER_BASE}/__remote/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", "X-MDT-Token": token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 403 || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  async function refresh() {
    try {
      const st = await fetch(`${MOBILE_SERVER_BASE}/__remote/status`).then((r) => r.json());
      enabled = Boolean(st.enabled);
      if (!enabled) return;
      const data = await call("pit");
      menu = Array.isArray(data.menu) ? data.menu : [];
      estimate = typeof data.estimate?.total === "number" ? data.estimate.total : null;
      if (message.startsWith("⚠")) message = "";
    } catch (e) {
      message = `⚠ ${String(e).replace(/^Error: /, "")}`;
    }
  }

  async function step(entry: PitMenuEntry, d: -1 | 1) {
    busy = true;
    try {
      const data = await call("pit_set", { pmc: entry["PMC Value"], step: d });
      if (Array.isArray(data.menu)) menu = data.menu;
      message = "";
    } catch (e) {
      message = `⚠ ${String(e).replace(/^Error: /, "")}`;
    } finally {
      busy = false;
    }
  }

  async function engineer(body: Record<string, unknown>, done: string) {
    try {
      await call("engineer", body);
      message = done;
    } catch (e) {
      message = `⚠ ${String(e).replace(/^Error: /, "")}`;
    }
  }

  onMount(() => {
    const fromLink = location.hash.match(/[?&]t=([0-9a-f]+)/i)?.[1];
    if (fromLink) localStorage.setItem(TOKEN_KEY, fromLink);
    token = fromLink ?? localStorage.getItem(TOKEN_KEY) ?? "";
    void refresh();
    void call("profiles").then((d) => (profiles = d.profiles ?? [])).catch(() => {});
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  });

  const rows = $derived(menu.filter(isAdjustable));
  const elecRows = $derived(p ? ELEC.filter((d) => d.has(p) && d.read(p) != null) : []);
</script>

<div class={`flex flex-col rounded-lg border p-3 shadow ${cardClass}`}>
  <div class="mb-2 flex items-center justify-between border-b border-white/10 pb-1">
    <span class="text-[10px] font-black text-white/50 uppercase">Control del muro</span>
    <div class="flex gap-1">
      {#each [["pit", "Parada"], ["elec", "Electrónica"]] as [id, label] (id)}
        <button
          type="button"
          class={["rounded px-2 py-0.5 text-[10px] font-bold uppercase", tab === id ? "bg-accent text-white" : "bg-white/10 text-white/60"]}
          onclick={() => (tab = id as "pit" | "elec")}
        >{label}</button>
      {/each}
    </div>
  </div>

  {#if enabled === false}
    <div class="py-2 text-[11px] text-white/60">
      El piloto no ha activado el control desde el pit wall (MDT → En vivo → QR «PitWall» → «Permitir cambiar la parada…»).
    </div>
  {:else if !token}
    <div class="py-2 text-[11px] text-white/60">Abre este pit wall con el enlace o QR que muestra MDT (lleva el código de acceso).</div>
  {:else if tab === "pit"}
    {#if estimate != null && estimate > 0}
      <div class="mb-1 text-right text-[11px] font-bold text-[#00ff66]">⏱ Parada {estimate.toFixed(1)} s</div>
    {/if}
    {#each rows as e (e["PMC Value"])}
      <div class="flex items-center justify-between gap-2 border-b border-white/5 py-1 text-[12px]">
        <span class="truncate text-white/80">{pitLabel(e)}</span>
        <div class="flex shrink-0 items-center gap-1.5">
          <button type="button" class="h-7 w-7 rounded bg-white/10 font-bold text-white disabled:opacity-40" disabled={busy} onclick={() => step(e, -1)}>−</button>
          <span class="min-w-[96px] text-center font-bold text-white tabular-nums">{pitValue(e)}</span>
          <button type="button" class="h-7 w-7 rounded bg-white/10 font-bold text-white disabled:opacity-40" disabled={busy} onclick={() => step(e, 1)}>+</button>
        </div>
      </div>
    {:else}
      <div class="py-2 text-[11px] text-white/60">Esperando el menú de boxes de LMU (el piloto tiene que estar en pista)…</div>
    {/each}
    <button
      type="button"
      class="mt-2 rounded bg-accent px-2 py-1.5 text-[11px] font-bold text-white"
      onclick={() => engineer({ action: "energyFinish" }, "✓ Pedida la energía justa para acabar")}
    >⛽ Energía justa para acabar</button>
  {:else}
    {#each elecRows as d (d.id)}
      <div class="flex items-center justify-between gap-2 border-b border-white/5 py-1 text-[12px]">
        <span class="text-white/80">{d.label}</span>
        <div class="flex items-center gap-1.5">
          <button type="button" class="h-7 w-7 rounded bg-white/10 font-bold text-white" onclick={() => engineer({ action: "elec", id: d.id, delta: -1 }, `✓ ${d.label} −1`)}>−</button>
          <span class="min-w-[72px] text-center font-bold text-white tabular-nums">{p ? d.show(p) : "–"}</span>
          <button type="button" class="h-7 w-7 rounded bg-white/10 font-bold text-white" onclick={() => engineer({ action: "elec", id: d.id, delta: 1 }, `✓ ${d.label} +1`)}>+</button>
        </div>
      </div>
    {:else}
      <div class="py-2 text-[11px] text-white/60">Sin coche en pista.</div>
    {/each}
    {#if profiles.length}
      <div class="mt-2 flex flex-wrap gap-1">
        {#each profiles as name (name)}
          <button
            type="button"
            class="rounded bg-white/10 px-2 py-1 text-[11px] font-bold text-white"
            onclick={() => engineer({ action: "profile", name }, `✓ Cargando electrónica «${name}»`)}
          >{name}</button>
        {/each}
      </div>
    {/if}
    <div class="mt-1 text-[10px] text-white/40">La electrónica solo cambia con Le Mans Ultimate en primer plano en el PC del piloto.</div>
  {/if}

  {#if message}<div class="mt-1.5 text-[11px] {message.startsWith('⚠') ? 'text-[#ff9500]' : 'text-[#00ff66]'}">{message}</div>{/if}
</div>
