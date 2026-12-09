<script lang="ts">
  // Broadcast-style (WEC TV graphics) update animation, chosen from three prototypes (2026-12-08):
  // - while an update downloads: "EN DIRECTO" band, the percentage in big type, a timing tower whose
  //   sectors S1/S2/S3/META fill with the download, the MDT bull as the channel's corner bug and a
  //   ticker with the release notes. It can be hidden to keep using the app.
  // - on the first launch after an update: diagonal wipes, the bull's silhouette growing into the
  //   real logo, "NUEVA VERSIÓN vX" and a strap with the highlights; then the release notes dialog.
  // The installer itself runs with the app closed, so nothing can be shown in between.
  import { onMount } from "svelte";
  import { config } from "../../lib/config.svelte";
  import { endReveal, updater } from "../../lib/updater.svelte";
  import { appFx } from "../../lib/appFx.svelte";

  const LOGO = "/mdt-logo.png";
  const enabled = $derived(config.value.general.updateAnimation !== false);

  // ---------------- Download scene ----------------
  const showDownload = $derived(enabled && updater.phase === "downloading" && !updater.hideAnimation);
  const pct = $derived(Math.round(updater.progress * 100));
  const mb = (bytes: number) => (bytes / 1048576).toFixed(1);
  const eta = $derived(updater.speed > 0 && updater.total > 0 ? Math.max(0, Math.round((updater.total - updater.received) / updater.speed)) : null);

  /** Lines of the release notes for the ticker ("Novedades · a · b · c"). */
  const tickerText = $derived.by(() => {
    const lines = (updater.notes || "")
      .split(/\r?\n/)
      .filter((l) => !/^\s*#/.test(l))
      .map((l) => l.replace(/^[\s*#>-]+/, "").replace(/\*\*|__|`/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").trim())
      .filter((l) => l.length > 3 && !/^(see the assets|full changelog)/i.test(l));
    return lines.length ? `NOVEDADES · ${lines.slice(0, 8).join(" · ")}` : `NUEVA VERSIÓN DE MDT-HUD · ${updater.available} · `;
  });

  // Each sector is a quarter of the download; when it completes it shows the time it took.
  const SECTORS = ["S1", "S2", "S3", "META"];
  let sectorDone = $state<(string | null)[]>([null, null, null, null]);
  let started = 0;
  $effect(() => {
    if (!showDownload) return;
    if (!started) {
      started = performance.now();
      sectorDone = [null, null, null, null];
    }
    const p = updater.progress;
    SECTORS.forEach((_, i) => {
      if (sectorDone[i] == null && p >= (i + 1) / 4) {
        sectorDone[i] = i === 3 && updater.speed ? `${mb(updater.speed)} MB/s` : ((performance.now() - started) / 1000).toFixed(3);
      }
    });
  });
  $effect(() => {
    if (updater.phase !== "downloading") started = 0;
  });
  const sectorFill = (i: number) => Math.min(1, Math.max(0, updater.progress * 4 - i));

  // ---------------- First launch after an update ----------------
  let reveal = $state<null | "wipe" | "ident" | "logo" | "text" | "out">(null);
  const highlights = $derived(
    (updater.changelog[0]?.sections ?? [])
      .flatMap((s) => s.entries.map((e) => e.text))
      .map((t) => t.replace(/[:.].*$/, "").trim())
      .filter(Boolean)
      .slice(0, 3),
  );
  let timers: ReturnType<typeof setTimeout>[] = [];
  const at = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms));

  function playReveal() {
    reveal = "wipe";
    at(450, () => (reveal = "ident"));
    at(1500, () => (reveal = "logo"));
    at(1650, () => (reveal = "text"));
    at(4300, () => (reveal = "out"));
    at(4800, finish);
  }

  function finish() {
    timers.forEach(clearTimeout);
    timers = [];
    reveal = null;
    endReveal();
  }

  function onKey(e: KeyboardEvent) {
    if (reveal && (e.key === "Escape" || e.key === "Enter" || e.key === " ")) finish();
  }

  onMount(() => {
    // Dev preview only: ?updateDemo=download | reveal plays the scene with simulated data.
    const demo = import.meta.env.DEV ? new URLSearchParams(location.search).get("updateDemo") : null;
    let sim: ReturnType<typeof setInterval> | undefined;
    if (demo === "download") {
      Object.assign(updater, { phase: "downloading", available: "1.5.3", total: 437_000_000, received: 0, speed: 0, progress: 0, installing: false });
      updater.notes = "* Volante y teclado en una sola pestaña\n* Reconocimiento de voz de alta precisión\n* Voces importadas que suenan sin servidor";
      sim = setInterval(() => {
        updater.speed = 42e6 + Math.random() * 8e6;
        updater.received = Math.min(updater.total, updater.received + updater.speed / 10);
        updater.progress = updater.received / updater.total;
        if (updater.progress >= 1) {
          updater.installing = true;
          clearInterval(sim);
        }
      }, 100);
    } else if (demo === "reveal") {
      updater.version = "1.5.3";
      updater.changelog = [
        { version: "1.5.3", date: "", sections: [{ title: "Novedades", entries: ["Volante y teclado: …", "Reconocimiento de voz de alta precisión: …", "Voces importadas: …"].map((text) => ({ text, refs: [] })) }] },
      ];
      updater.revealFrom = "1.5.2";
    }
    return () => {
      timers.forEach(clearTimeout);
      clearInterval(sim);
    };
  });
  $effect(() => {
    // After the opening animation, never on top of it.
    if (updater.revealFrom && !reveal && !appFx.introPlaying) playReveal();
  });
</script>

<svelte:window onkeydown={onKey} />

{#if showDownload}
  <div class="ub-root" role="dialog" aria-label="Descargando actualización">
    <div class="ub-dim"></div>
    <div class="ub-bug"><img src={LOGO} alt="" class="ub-bull" /><span>MDT</span></div>
    <div class="ub-live">● EN DIRECTO</div>
    <div class="ub-band"></div>
    <div class="ub-head">{updater.installing ? "ENTRANDO A BOXES" : "ACTUALIZANDO"} <span>MDT-HUD {updater.available}</span></div>
    <div class="ub-pct">{pct}<small>%</small></div>
    <div class="ub-sub">
      {#if updater.installing}
        Descarga completa · MDT-HUD se cerrará para instalar y se volverá a abrir solo
      {:else if updater.total}
        {[`${mb(updater.received)} / ${mb(updater.total)} MB`, updater.speed ? `${mb(updater.speed)} MB/s` : "", eta != null ? `quedan ${eta} s` : ""].filter(Boolean).join(" · ")}
      {:else}
        Conectando con GitHub…
      {/if}
    </div>
    <div class="ub-tower">
      <div class="h">PROGRESO DE DESCARGA</div>
      {#each SECTORS as s, i (s)}
        <div class={["r", sectorDone[i] && (i % 2 ? "purple" : "green")]}>
          <span>{s}</span>
          <div class="sb"><i style:width="{sectorFill(i) * 100}%"></i></div>
          <span class="t">{sectorDone[i] ?? (Math.floor(updater.progress * 4) === i && eta != null ? `${eta}s` : "—")}</span>
        </div>
      {/each}
    </div>
    <div class="ub-ticker">
      <div class="tag"><img src={LOGO} alt="" />MDT-HUD {updater.available}</div>
      <div class="run">{tickerText}</div>
    </div>
    {#if !updater.installing}
      <button type="button" class="ub-hide" onclick={() => (updater.hideAnimation = true)}>
        Seguir usando la app (la descarga continúa)
      </button>
    {/if}
  </div>
{/if}

{#if reveal}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="ub-root ub-reveal" role="dialog" aria-label="Nueva versión" tabindex="-1" onclick={finish}>
    <div class={["ub-black", reveal !== "wipe" && "gone"]}></div>
    {#each ["#0d3c7a", "#2287ec", "var(--color-accent, #c8ff00)", "#ffffff"] as c, i (c)}
      <div class="ub-stripe" style:background={c} style:animation-delay="{i * 90}ms"></div>
    {/each}
    {#if reveal !== "wipe"}
      <div class={["ub-ident", reveal === "out" && "out"]}>
        <div class={["sil", (reveal === "logo" || reveal === "text" || reveal === "out") && "done"]}></div>
        <img src={LOGO} alt="" class={["ub-bull", (reveal === "logo" || reveal === "text" || reveal === "out") && "on"]} />
      </div>
    {/if}
    <div class={["ub-kin", reveal === "text" && "in", reveal === "out" && "out"]}>
      <div class="a">NUEVA VERSIÓN</div>
      <div class="b">v{updater.version}</div>
    </div>
    {#if highlights.length}
      <div class={["ub-chyron", reveal === "text" && "in"]}>
        <div class="k">NOVEDADES</div>
        <div class="v">
          {#each highlights as h, i (i)}{#if i}<span class="sep">{" · "}</span>{/if}<span class:first={i === 0}>{h}</span>{/each}
        </div>
      </div>
    {/if}
    <div class="ub-skip">Clic o Esc para saltar</div>
  </div>
{/if}

<style>
  .ub-root {
    position: fixed;
    inset: 0;
    z-index: 9000;
    overflow: hidden;
    font-family: "Bahnschrift", "Barlow Condensed", "Segoe UI", sans-serif;
    color: #fff;
    --ub-accent: var(--color-accent, #c8ff00);
  }
  .ub-root > * {
    position: absolute;
  }
  .ub-bull {
    filter: drop-shadow(0 0 1.5px #fff) drop-shadow(0 0 1px #fff) drop-shadow(0 0 22px rgba(34, 135, 236, 0.55));
    user-select: none;
  }

  /* ---------- download ---------- */
  .ub-dim {
    inset: 0;
    background: rgba(3, 5, 9, 0.78);
    backdrop-filter: blur(7px) saturate(0.6);
    animation: ub-fade 0.5s ease-out both;
  }
  .ub-bug {
    right: 2.5%;
    top: 3%;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px 6px 8px;
    background: rgba(5, 8, 14, 0.75);
    border-radius: 6px;
    overflow: hidden;
    animation: ub-fade 0.4s 0.8s both;
  }
  .ub-bug img {
    width: 64px;
  }
  .ub-bug span {
    font-size: 18px;
    font-weight: 900;
    font-style: italic;
    letter-spacing: 0.05em;
  }
  .ub-bug::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    width: 40%;
    left: -60%;
    background: linear-gradient(100deg, transparent, rgba(255, 255, 255, 0.35), transparent);
    animation: ub-shine 2.6s 1.4s infinite;
  }
  .ub-live {
    left: 6%;
    top: calc(16% - 30px);
    background: #ff2d3d;
    font-weight: 800;
    font-size: 13px;
    letter-spacing: 0.2em;
    padding: 5px 10px;
    animation:
      ub-fade 0.3s 0.6s both,
      ub-blink 1.2s 0.9s infinite;
  }
  .ub-band {
    left: -10%;
    top: 16%;
    height: 86px;
    width: 80%;
    background: linear-gradient(90deg, #0d3c7a, #2287ec);
    transform: skewX(-18deg);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
    animation: ub-grow 0.7s cubic-bezier(0.7, 0, 0.2, 1) both;
    transform-origin: left;
  }
  .ub-head {
    left: 6%;
    top: calc(16% + 14px);
    font-size: 44px;
    font-weight: 900;
    font-style: italic;
    white-space: nowrap;
    animation: ub-clip-in 0.7s 0.35s cubic-bezier(0.7, 0, 0.2, 1) both;
  }
  .ub-head span {
    color: var(--ub-accent);
  }
  .ub-pct {
    left: 6%;
    top: 32%;
    font-size: clamp(120px, 15vw, 190px);
    line-height: 1;
    font-weight: 900;
    font-style: italic;
    font-variant-numeric: tabular-nums;
    text-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
    animation: ub-slide 0.6s 0.5s cubic-bezier(0.2, 0.9, 0.2, 1) both;
  }
  .ub-pct small {
    font-size: 0.37em;
    color: var(--ub-accent);
  }
  .ub-sub {
    left: 6.4%;
    top: calc(32% + clamp(130px, 16vw, 200px));
    font-size: 17px;
    font-weight: 600;
    color: #c9d3e3;
    font-variant-numeric: tabular-nums;
    animation: ub-fade 0.4s 0.8s both;
  }
  .ub-tower {
    right: 6%;
    top: 18%;
    width: 340px;
    background: rgba(5, 8, 14, 0.92);
    border-left: 4px solid var(--ub-accent);
    animation: ub-from-right 0.7s 0.3s cubic-bezier(0.7, 0, 0.2, 1) both;
  }
  .ub-tower .h {
    padding: 10px 14px;
    font-weight: 800;
    letter-spacing: 0.2em;
    font-size: 12px;
    background: #0f1724;
  }
  .ub-tower .r {
    display: grid;
    grid-template-columns: 46px 1fr 80px;
    align-items: center;
    gap: 10px;
    padding: 11px 14px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    font-weight: 700;
  }
  .ub-tower .sb {
    height: 8px;
    background: #1b2230;
    border-radius: 4px;
    overflow: hidden;
  }
  .ub-tower .sb i {
    display: block;
    height: 100%;
    background: #ffd400;
    transition: width 0.25s linear;
  }
  .ub-tower .r.green .sb i {
    background: #2dff6a;
  }
  .ub-tower .r.purple .sb i {
    background: #a855f7;
  }
  .ub-tower .t {
    font-family: "Cascadia Mono", Consolas, monospace;
    font-size: 13px;
    text-align: right;
    color: #8a94a6;
  }
  .ub-tower .r.green .t {
    color: #2dff6a;
  }
  .ub-tower .r.purple .t {
    color: #a855f7;
  }
  .ub-ticker {
    left: 0;
    right: 0;
    bottom: 0;
    height: 46px;
    background: #0a0f18;
    border-top: 3px solid #2287ec;
    overflow: hidden;
    animation: ub-from-bottom 0.5s 0.2s both;
  }
  .ub-ticker .tag {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 220px;
    background: var(--ub-accent);
    color: #000;
    font-weight: 900;
    font-size: 15px;
    letter-spacing: 0.1em;
    z-index: 2;
    transform: skewX(-12deg) translateX(-8px);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
  }
  .ub-ticker .tag img {
    width: 46px;
    transform: skewX(12deg);
  }
  .ub-ticker .run {
    position: absolute;
    left: 240px;
    top: 0;
    white-space: nowrap;
    font-weight: 700;
    font-size: 17px;
    line-height: 46px;
    letter-spacing: 0.04em;
    animation: ub-tick 30s linear infinite;
  }
  .ub-hide {
    right: 6%;
    bottom: 70px;
    font-family: inherit;
    font-size: 13px;
    font-weight: 700;
    color: #c9d3e3;
    background: rgba(5, 8, 14, 0.85);
    border: 1px solid rgba(255, 255, 255, 0.15);
    border-radius: 8px;
    padding: 8px 14px;
    cursor: pointer;
  }
  .ub-hide:hover {
    border-color: var(--ub-accent);
    color: #fff;
  }

  /* ---------- first launch after the update ---------- */
  .ub-reveal {
    cursor: pointer;
  }
  .ub-black {
    inset: 0;
    background: #05070a;
    transition: opacity 0.6s;
  }
  .ub-black.gone {
    opacity: 0.86;
  }
  .ub-stripe {
    top: -10%;
    height: 120%;
    width: 34%;
    left: -60%;
    transform: skewX(-18deg);
    animation: ub-wipe 0.9s cubic-bezier(0.7, 0, 0.25, 1) both;
  }
  .ub-ident {
    left: 50%;
    top: 34%;
    width: min(520px, 44vw);
    aspect-ratio: 1024 / 572;
    transform: translate(-50%, -50%);
    animation: ub-pop 0.65s cubic-bezier(0.2, 0.9, 0.3, 1) both;
    transition:
      opacity 0.4s,
      transform 0.4s;
  }
  .ub-ident.out {
    opacity: 0;
    transform: translate(-50%, -50%) scale(1.15);
  }
  .ub-ident .sil {
    position: absolute;
    inset: 0;
    -webkit-mask: url("/mdt-logo.png") center / contain no-repeat;
    mask: url("/mdt-logo.png") center / contain no-repeat;
    background: linear-gradient(100deg, #fff 0 45%, #2287ec 45% 55%, #fff 55%);
    background-size: 300% 100%;
    animation: ub-band-pass 0.9s 0.3s cubic-bezier(0.6, 0, 0.3, 1) both;
    transition: opacity 0.3s;
  }
  .ub-ident .sil.done {
    opacity: 0;
  }
  .ub-ident img {
    position: absolute;
    inset: 0;
    width: 100%;
    opacity: 0;
    transition: opacity 0.3s;
  }
  .ub-ident img.on {
    opacity: 1;
  }
  .ub-kin {
    left: 50%;
    top: 70%;
    transform: translate(-50%, -50%);
    text-align: center;
    white-space: nowrap;
  }
  .ub-kin .a {
    font-size: 26px;
    font-weight: 900;
    letter-spacing: 0.5em;
    color: var(--ub-accent);
    clip-path: inset(0 0 100% 0);
    transition: clip-path 0.5s cubic-bezier(0.7, 0, 0.2, 1);
  }
  .ub-kin .b {
    font-size: clamp(90px, 11vw, 130px);
    line-height: 1;
    font-weight: 900;
    font-style: italic;
    clip-path: inset(100% 0 0 0);
    transition: clip-path 0.6s 0.15s cubic-bezier(0.7, 0, 0.2, 1);
  }
  .ub-kin.in .a,
  .ub-kin.in .b {
    clip-path: inset(0 0 0 0);
  }
  .ub-kin.out .a,
  .ub-kin.out .b {
    clip-path: inset(0 0 100% 0);
    transition-delay: 0s;
  }
  .ub-chyron {
    left: 8%;
    bottom: 7%;
    display: flex;
    max-width: 84%;
    transform: translateX(-130%);
    transition: transform 0.6s 0.3s cubic-bezier(0.7, 0, 0.2, 1);
  }
  .ub-chyron.in {
    transform: none;
  }
  .ub-chyron .k {
    background: #2287ec;
    padding: 14px 18px;
    font-weight: 900;
    font-size: 18px;
    letter-spacing: 0.1em;
    flex-shrink: 0;
  }
  .ub-chyron .v {
    background: rgba(5, 8, 14, 0.95);
    padding: 14px 22px;
    font-weight: 600;
    font-size: 18px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ub-chyron .first {
    color: var(--ub-accent);
    font-weight: 800;
  }
  .ub-skip {
    right: 2%;
    bottom: 2%;
    font-size: 12px;
    color: rgba(255, 255, 255, 0.4);
    letter-spacing: 0.08em;
  }

  @keyframes ub-fade {
    from {
      opacity: 0;
    }
  }
  @keyframes ub-blink {
    50% {
      opacity: 0.55;
    }
  }
  @keyframes ub-shine {
    0% {
      left: -60%;
    }
    40%,
    100% {
      left: 130%;
    }
  }
  @keyframes ub-grow {
    from {
      width: 0;
    }
  }
  @keyframes ub-clip-in {
    from {
      clip-path: inset(0 100% 0 0);
    }
    to {
      clip-path: inset(0 0 0 0);
    }
  }
  @keyframes ub-slide {
    from {
      opacity: 0;
      transform: translateX(-40px);
    }
  }
  @keyframes ub-from-right {
    from {
      transform: translateX(130%);
    }
  }
  @keyframes ub-from-bottom {
    from {
      transform: translateY(100%);
    }
  }
  @keyframes ub-tick {
    from {
      transform: translateX(40%);
    }
    to {
      transform: translateX(-100%);
    }
  }
  @keyframes ub-wipe {
    from {
      left: -60%;
    }
    to {
      left: 130%;
    }
  }
  @keyframes ub-pop {
    0% {
      transform: translate(-50%, -50%) scale(0.2);
      opacity: 0;
    }
    70% {
      transform: translate(-50%, -50%) scale(1.06);
      opacity: 1;
    }
    100% {
      transform: translate(-50%, -50%) scale(1);
    }
  }
  @keyframes ub-band-pass {
    from {
      background-position: 100% 0;
    }
    to {
      background-position: 0% 0;
    }
  }
</style>
