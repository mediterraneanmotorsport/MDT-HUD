<script lang="ts">
  // Pit stop and electronics: the energy margin the engineer keeps to finish, and the saved
  // electronics sets ("Seco", "Lluvia"…) to load here or by voice.
  import { api } from "../../../lib/api";
  import { config } from "../../../lib/config.svelte";
  import { electronics } from "../../../lib/electronics.svelte";
  import { fuelPage } from "../../../lib/fuelPage.svelte";

  let newProfileName = $state("");
  let elecProfileMsg = $state("");
  const elecProfileNames = $derived(Object.keys(config.value.aiEngineer?.elecProfiles ?? {}));

  async function saveElecProfile() {
    const snap = await api.getSnapshot().catch(() => null);
    const name = newProfileName.trim();
    const values = electronics.saveProfile(name, snap?.player);
    elecProfileMsg = values ? `✓ Guardado «${name}» (${Object.keys(values).length} ajustes)` : "⚠ Sal a pista con el coche para guardar su electrónica";
    if (values) newProfileName = "";
  }
  async function loadElecProfile(name: string) {
    elecProfileMsg = "Cargando… (LMU tiene que estar en primer plano)";
    elecProfileMsg = await electronics.loadProfile(name);
  }
</script>

<div class="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
  <div class="eng-card" data-setting-row>
    <h3 class="eng-title">Parada y electrónica</h3>
    <p class="eng-sub">Cuánto margen deja el ingeniero al calcular la energía para acabar la carrera.</p>
    <label class="mt-4 flex items-center gap-3 text-xs text-muted">
      <span class="eng-label">Margen de energía</span>
      <input
        type="number"
        min="0"
        max="5"
        step="0.5"
        class="input w-20 px-2 py-1.5 text-sm"
        value={config.value.aiEngineer?.fuelMarginLaps ?? 0.5}
        onchange={(e) => fuelPage.setMargin(Number((e.target as HTMLInputElement).value))}
      />
      vueltas
    </label>
    <p class="mt-3 text-[11px] text-muted">Los botones para manejar la electrónica se asignan en «Volante y teclado».</p>
  </div>

  <div class="eng-card" data-setting-row>
    <h3 class="eng-title">Perfiles de electrónica</h3>
    <p class="eng-sub">
      Guarda la electrónica que llevas ahora (con el coche en pista) y cárgala aquí o por voz: «carga la electrónica de lluvia». Para
      cargar, LMU tiene que estar en primer plano.
    </p>
    <div class="mt-3 flex items-center gap-2">
      <input class="input flex-1 px-3 py-1.5 text-xs" placeholder="Nombre (Seco, Lluvia, Ahorro…)" bind:value={newProfileName} />
      <button type="button" class="btn btn-primary px-3 py-1.5 text-xs" disabled={!newProfileName.trim()} onclick={saveElecProfile}>
        Guardar la actual
      </button>
    </div>
    <div class="mt-2 space-y-1.5">
      {#each elecProfileNames as name (name)}
        {@const vals = config.value.aiEngineer?.elecProfiles?.[name] ?? {}}
        <div class="flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-black/20 px-3 py-2">
          <div class="min-w-0">
            <div class="text-xs font-semibold text-fg">{name}</div>
            <div class="truncate text-[10px] text-muted">{Object.entries(vals).map(([k, v]) => `${k} ${v}`).join(" · ")}</div>
          </div>
          <div class="flex shrink-0 gap-1.5">
            <button type="button" class="btn px-2.5 py-1 text-[11px]" onclick={() => loadElecProfile(name)}>Cargar</button>
            <button
              type="button"
              class="rounded-lg bg-white/[0.06] px-2 py-1 text-[11px] text-muted hover:bg-red-500/70 hover:text-white"
              aria-label="Borrar perfil"
              onclick={() => electronics.deleteProfile(name)}>✕</button
            >
          </div>
        </div>
      {:else}
        <p class="text-[11px] text-faint">Aún no has guardado ningún perfil.</p>
      {/each}
    </div>
    {#if elecProfileMsg}<div class="mt-2 text-[11px] text-fg">{elecProfileMsg}</div>{/if}
  </div>
</div>
