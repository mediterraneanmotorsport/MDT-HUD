<script lang="ts">
  // Setup advice from what the telemetry measures (src/lib/setupAdvisor.ts): the same answer the
  // engineer gives by radio to "¿qué cambiarías del setup?", here in full and with the why.
  import { aiEngineer } from "../../../lib/aiEngineer.svelte";

  let busy = $state(false);
  let reply = $state("");
  const report = $derived(aiEngineer.setupReport);
  const compare = $derived(aiEngineer.setupCompare);
  const feel = $derived(aiEngineer.setupFeel);
  let compareReply = $state("");

  async function analyse() {
    busy = true;
    try {
      reply = (await aiEngineer.refreshSetupReport()).reply;
    } finally {
      busy = false;
    }
  }
  async function compareNow() {
    compareReply = await aiEngineer.compareSetupChange();
  }

  const ago = (at: number) => {
    const s = Math.round((Date.now() - at) / 1000);
    return s < 60 ? "hace un momento" : `hace ${Math.round(s / 60)} min`;
  };
</script>

<div class="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
  <div class="eng-card" data-setting-row>
    <h3 class="eng-title">Consejos de setup</h3>
    <p class="eng-sub">
      El ingeniero mide mientras ruedas: dónde toca el fondo, cómo se calientan las gomas por dentro, centro y fuera, la
      temperatura de frenos y agua, los bloqueos y las patinadas. Con eso y tu setup actual te dice qué cambiaría.
    </p>
    <p class="mt-3 text-xs text-muted">
      Pregúntale por radio: «¿qué cambiarías del setup?» o «¿cómo mejoro el coche?». Necesita un par de vueltas limpias. Al entrar en
      el garaje empieza a medir de nuevo, por si cambias el setup.
    </p>
    <button type="button" class="btn btn-primary mt-4 px-3 py-1.5 text-xs" disabled={busy} onclick={analyse}>
      {busy ? "Analizando…" : "Analizar ahora"}
    </button>
    {#if reply}
      <p class="mt-3 text-xs">{reply}</p>
    {/if}
  </div>

  <div class="eng-card" data-setting-row>
    <h3 class="eng-title">Último informe</h3>
    {#if !report}
      <p class="eng-sub">Todavía no hay informe. Rueda un par de vueltas y pulsa «Analizar ahora» o pregúntale por radio.</p>
    {:else}
      <p class="eng-sub">
        {ago(report.at)} · {report.laps}
        {report.laps === 1 ? "vuelta medida" : "vueltas medidas"} · {report.setupName ? `setup «${report.setupName}»` : "sin archivo de setup"}
      </p>
      {#if !report.items.length}
        <p class="mt-3 text-xs">{report.laps < 2 ? "Faltan vueltas limpias para opinar." : "Nada que cambiar con lo que se mide: todo en su sitio."}</p>
      {/if}
      <ol class="mt-3 space-y-3">
        {#each report.items as a (a.id)}
          <li class="text-xs">
            <p class="font-semibold">{a.radio}</p>
            <p class="mt-1 text-muted">{a.detail}</p>
          </li>
        {/each}
      </ol>
      <p class="mt-4 text-[11px] text-muted">Cambia una cosa cada vez y vuelve a medir: así sabes qué ha funcionado.</p>
    {/if}
  </div>

  <div class="eng-card" data-setting-row>
    <h3 class="eng-title">Lo que sientes</h3>
    <p class="eng-sub">
      Cuéntale al ingeniero cómo va el coche: «subviro en las lentas al salir», «se me va de atrás en las rápidas», «rebota en los
      pianos», «inestable al frenar», «me falta punta». Si no dices en qué parte de la curva, te lo pregunta.
    </p>
    {#if feel}
      <p class="mt-3 text-xs text-muted">«{feel.said}» · {ago(feel.at)}</p>
      <p class="mt-1 text-xs font-semibold">{feel.radio}</p>
      <p class="mt-1 text-xs text-muted">{feel.detail}</p>
    {/if}
  </div>

  <div class="eng-card" data-setting-row>
    <h3 class="eng-title">Antes y después del cambio</h3>
    <p class="eng-sub">
      Al entrar al garaje guarda lo que llevabas rodado. Con tres vueltas limpias antes y tres después compara el ritmo, los sectores
      y lo que mide (rozar, bloqueos, patinadas). Por radio: «¿ha mejorado con el cambio?».
    </p>
    <button type="button" class="btn mt-3 px-3 py-1.5 text-xs" onclick={compareNow}>Comparar ahora</button>
    {#if compareReply && !compare}
      <p class="mt-3 text-xs">{compareReply}</p>
    {/if}
    {#if compare}
      <p class="mt-3 text-xs font-semibold">{compare.radio}</p>
      {#if compare.changes.length}
        <ul class="mt-2 space-y-1 text-xs">
          {#each compare.changes as c (c.key)}
            <li>{c.label}: {c.before} → {c.after}</li>
          {/each}
        </ul>
      {/if}
      <ul class="mt-2 space-y-1 text-xs text-muted">
        {#each compare.lines as l, i (i)}
          <li>{l}</li>
        {/each}
      </ul>
    {/if}
  </div>
</div>
