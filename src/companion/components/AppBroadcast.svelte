<script lang="ts">
  // Opening and closing animations of the app window, in the Broadcast WEC style of the update
  // animation (chosen from three prototypes, 2026-12-08).
  // Opening: "EN DIRECTO", diagonal wipes, the MDT bull filling in, a "SISTEMAS" tower with the real
  // state of telemetry, overlay, wheel, radio and spotter, "MDT-HUD" and the version; then the bull
  // flies into the header logo while the header, menu and page assemble.
  // Closing: the app squashes into a line of light, the bull charges through it, "FIN DE LA
  // TRANSMISIÓN" and a chequered flag. To the tray: the window shrinks towards the tray corner.
  // Rust holds the close (app-close-requested) until app_close_finish, or 4 s at most.
  import { onMount } from "svelte";
  import { getVersion } from "@tauri-apps/api/app";
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import { isNativeTauri } from "../../lib/api";
  import { appFx } from "../../lib/appFx.svelte";
  import { config } from "../../lib/config.svelte";
  import { radio } from "../../lib/radioPolicy.svelte";
  import { live } from "../../lib/live.svelte";
  import { wheelControl } from "../../lib/wheelControl.svelte";

  const LOGO = "/mdt-logo.png";
  let root = $state<HTMLDivElement | null>(null);
  let version = $state("");
  let run = 0;

  const enabled = () => {
    if (config.value.general.appAnimations === false) return false;
    return !(typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const A = (node: Element, frames: Keyframe[], opts: KeyframeAnimationOptions) =>
    node.animate(frames, { fill: "forwards", easing: "cubic-bezier(.7,0,.2,1)", ...opts });
  function add(html: string): HTMLElement {
    const t = document.createElement("template");
    t.innerHTML = html.trim();
    return root!.appendChild(t.content.firstElementChild as HTMLElement);
  }
  const W = () => root?.clientWidth ?? innerWidth;
  const H = () => root?.clientHeight ?? innerHeight;
  /** The app's own pieces the animations move: header, side menu and the page's blocks. */
  function appParts(): HTMLElement[] {
    const page = document.querySelector("main")?.firstElementChild;
    return [
      document.querySelector<HTMLElement>("header"),
      document.querySelector<HTMLElement>("nav"),
      ...((page ? [...page.children] : []) as HTMLElement[]).slice(0, 12),
    ].filter((x): x is HTMLElement => !!x);
  }
  function cleanup(parts: HTMLElement[]) {
    parts.forEach((p) => p.getAnimations().forEach((a) => a.cancel()));
    if (root) root.innerHTML = "";
  }

  /** What the "SISTEMAS" tower shows for each system, from the live state. */
  function systems(): { k: string; v: string; ok: boolean }[] {
    const pads = wheelControl.connectedGamepads.length;
    const ai = config.value.aiEngineer;
    const lmu = !!live.snap?.connected && live.snap.source === "lmu";
    return [
      { k: "Telemetría LMU", v: lmu ? "conectada" : live.status.demo ? "modo demo" : "esperando juego", ok: lmu || live.status.demo },
      { k: "Overlay", v: live.status.overlayVisible ? "visible" : "oculto", ok: live.status.overlayVisible },
      { k: "Volante", v: pads ? `${pads} USB` : "no detectado", ok: pads > 0 },
      { k: "Radio e ingeniero", v: ai?.enabled ? "en línea" : "desactivado", ok: !!ai?.enabled },
      { k: "Radio", v: ai?.enabled && !radio.muted ? "activa" : "en silencio", ok: !!ai?.enabled && !radio.muted },
    ];
  }

  // ---------------- opening ----------------
  async function playIntro() {
    const id = ++run;
    appFx.introPlaying = true;
    const parts = appParts();
    parts.forEach((p) => A(p, [{ opacity: 0 }, { opacity: 0 }], { duration: 1 }));
    const black = add(`<div class="black"></div>`);
    const liveTag = add(`<div class="live" style="left:5%;top:7%;opacity:0">● EN DIRECTO</div>`);
    A(liveTag, [{ opacity: 0, transform: "translateX(-20px)" }, { opacity: 1, transform: "none" }], { duration: 300, delay: 100 });
    ["#0d3c7a", "#2287ec", "var(--color-accent, #c8ff00)", "#fff"].forEach((c, i) => {
      const s = add(`<div class="stripe" style="background:${c};left:-60%"></div>`);
      A(s, [{ left: "-60%" }, { left: "130%" }], { duration: 850, delay: 120 + i * 80 });
    });
    await sleep(500);
    if (id !== run) return;
    const ident = add(`<div class="ident" style="left:50%;top:36%;transform:translate(-50%,-50%)"><div class="sil"></div><img src="${LOGO}" class="bull" alt=""></div>`);
    A(ident, [{ transform: "translate(-50%,-50%) scale(.2)", opacity: 0 }, { transform: "translate(-50%,-50%) scale(1.07)", opacity: 1, offset: 0.7 }, { transform: "translate(-50%,-50%) scale(1)", opacity: 1 }], { duration: 600, easing: "cubic-bezier(.2,.9,.3,1)" });
    A(ident.querySelector(".sil")!, [{ backgroundPosition: "100% 0" }, { backgroundPosition: "0% 0" }], { duration: 800, delay: 250 });
    const sys = systems();
    const tower = add(`<div class="tower" style="right:4%;top:20%;transform:translateX(130%)"><div class="h">SISTEMAS</div>${sys.map((s) => `<div class="r"><span class="dot"></span><span>${s.k}</span><span class="t">—</span></div>`).join("")}</div>`);
    A(tower, [{ transform: "translateX(130%)" }, { transform: "none" }], { duration: 600, delay: 150 });
    const rows = [...tower.querySelectorAll<HTMLElement>(".r")];
    sys.forEach((_, i) =>
      setTimeout(() => {
        if (id !== run) return;
        const now = systems()[i];
        rows[i].classList.add(now.ok ? "ok" : "off");
        rows[i].querySelector(".t")!.textContent = now.v;
      }, 600 + i * 190),
    );
    await sleep(1050);
    if (id !== run) return;
    ident.querySelector("img")!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, fill: "forwards" });
    ident.querySelector(".sil")!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250, fill: "forwards" });
    const flash = add(`<div class="flash"></div>`);
    A(flash, [{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }], { duration: 600 });
    const brand = add(`<div class="brand" style="left:50%;top:70%;transform:translate(-50%,-50%)"><div class="a">MDT<span>-</span>HUD</div><div class="b">MEDITERRANEAN MOTORSPORT${version ? ` · v${version}` : ""}</div></div>`);
    A(brand.querySelector(".a")!, [{ clipPath: "inset(100% 0 0 0)", transform: "translateY(20px)" }, { clipPath: "inset(0 0 0 0)", transform: "none" }], { duration: 500 });
    A(brand.querySelector(".b")!, [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: 600, delay: 200 });
    const sweep = add(`<div class="sweep" style="left:-30%"></div>`);
    A(sweep, [{ left: "-30%" }, { left: "120%" }], { duration: 900, delay: 300, easing: "ease-in-out" });
    await sleep(1350);
    if (id !== run) return;
    await handOver(ident, brand, tower, liveTag, black, parts, id);
  }

  /** The bull flies into the header logo; the overlay fades and the app assembles. */
  async function handOver(ident: HTMLElement, brand: HTMLElement, tower: HTMLElement, liveTag: HTMLElement, black: HTMLElement, parts: HTMLElement[], id: number) {
    const img = ident.querySelector("img")!;
    const target = document.querySelector<HTMLElement>("header [data-app-logo]");
    const from = img.getBoundingClientRect(), f = root!.getBoundingClientRect();
    let fly: HTMLElement | null = null;
    if (target) {
      const to = target.getBoundingClientRect();
      target.style.opacity = "0";
      fly = add(`<img src="${LOGO}" class="bull" style="left:0;top:0;transform-origin:0 0;width:${from.width}px" alt="">`);
      A(fly, [{ transform: `translate(${from.left - f.left}px,${from.top - f.top}px)` }, { transform: `translate(${to.left - f.left}px,${to.top - f.top}px) scale(${to.width / from.width})` }], { duration: 750 });
    }
    ident.remove();
    A(brand, [{ opacity: 1 }, { opacity: 0, transform: "translate(-50%,-50%) scale(1.1)" }], { duration: 350 });
    A(tower, [{ transform: "none" }, { transform: "translateX(130%)" }], { duration: 450 });
    A(liveTag, [{ opacity: 1 }, { opacity: 0 }], { duration: 250 });
    A(black, [{ opacity: 1 }, { opacity: 0 }], { duration: 500, delay: 200 });
    const [header, nav, ...blocks] = parts;
    if (header) A(header, [{ opacity: 0, transform: "translateY(-48px)" }, { opacity: 1, transform: "none" }], { duration: 500, delay: 250 });
    if (nav) A(nav, [{ opacity: 0, transform: "translateX(-60px)" }, { opacity: 1, transform: "none" }], { duration: 500, delay: 330 });
    blocks.forEach((c, i) =>
      A(c, [{ opacity: 0, transform: "translateY(30px) scale(.96)", filter: "blur(6px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: 550, delay: 380 + i * 55, easing: "cubic-bezier(.2,.9,.25,1.15)" }),
    );
    const line = add(`<div class="trail" style="left:0;top:${(target?.getBoundingClientRect().bottom ?? 60) - f.top + 4}px;width:0;height:3px"></div>`);
    A(line, [{ width: "0px", opacity: 1 }, { width: W() + "px", opacity: 1, offset: 0.7 }, { width: W() + "px", opacity: 0 }], { duration: 900, delay: 300 });
    await sleep(800);
    if (target) target.style.opacity = "";
    fly?.remove();
    await sleep(800);
    if (id !== run) return;
    cleanup(parts);
    appFx.introPlaying = false;
  }

  function skipIntro() {
    if (!appFx.introPlaying) return;
    run++;
    const target = document.querySelector<HTMLElement>("header [data-app-logo]");
    if (target) target.style.opacity = "";
    cleanup(appParts());
    appFx.introPlaying = false;
  }

  // ---------------- closing ----------------
  let closing = false;
  async function playClose(toTray: boolean) {
    if (closing) return;
    closing = true;
    skipIntro();
    const id = ++run;
    const parts = appParts();
    try {
      if (toTray) await trayAnim(parts);
      else await closeAnim(parts, id);
    } finally {
      await invoke("app_close_finish", { toTray }).catch(() => {});
      // Hidden in the tray: put the window back as it was for when it is shown again.
      if (toTray) {
        await sleep(150);
        cleanup(parts);
        document.body.getAnimations().forEach((a) => a.cancel());
      }
      closing = false;
    }
  }

  async function closeAnim(parts: HTMLElement[], id: number) {
    const cy = H() / 2;
    parts.forEach((p, i) => {
      const r = p.getBoundingClientRect();
      A(p, [{ transform: "none", opacity: 1 }, { transform: `translateY(${cy - (r.top + r.height / 2)}px) scaleY(.02)`, opacity: 0.9 }], { duration: 420, delay: Math.min(i, 10) * 18 });
    });
    await sleep(450);
    const black = add(`<div class="black" style="opacity:0"></div>`);
    A(black, [{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
    const line = add(`<div class="trail" style="left:0;top:${cy - 3}px;width:100%"></div>`);
    parts.forEach((p) => A(p, [{ opacity: 0.9 }, { opacity: 0 }], { duration: 150 }));
    const charge = add(`<div class="charge" style="left:-380px;top:${cy - 96}px">${Array.from({ length: 6 }, (_, i) => `<i class="speed" style="top:${28 + i * 22}px;width:${130 + Math.random() * 170}px"></i>`).join("")}<img src="${LOGO}" class="bull" alt=""></div>`);
    A(charge, [{ left: "-380px" }, { left: W() + 60 + "px" }], { duration: 950, easing: "cubic-bezier(.45,0,.65,1)" });
    A(line, [{ clipPath: "inset(0 0 0 0)" }, { clipPath: "inset(0 0 0 100%)" }], { duration: 950, easing: "cubic-bezier(.45,0,.65,1)" });
    await sleep(450);
    const msg = add(`<div class="msg" style="left:50%;top:50%;transform:translate(-50%,-50%)"><div class="a">FIN DE LA TRANSMISIÓN</div><div class="b">¡NOS VEMOS EN PISTA!</div></div>`);
    A(msg.querySelector(".a")!, [{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: 400 });
    A(msg.querySelector(".b")!, [{ clipPath: "inset(100% 0 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: 450, delay: 100 });
    await sleep(700);
    if (id !== run) return;
    const chk = add(`<div class="checker" style="clip-path:inset(0 100% 0 0)"></div>`);
    A(chk, [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: 380 });
    await sleep(380);
    A(msg, [{ opacity: 1 }, { opacity: 0 }], { duration: 150 });
    A(root!, [{ opacity: 1 }, { opacity: 0 }], { duration: 300 });
    await sleep(320);
  }

  async function trayAnim(parts: HTMLElement[]) {
    const band = add(`<div class="stripe" style="background:#2287ec;left:-60%;opacity:.85"></div>`);
    A(band, [{ left: "-60%" }, { left: "130%" }], { duration: 450 });
    await sleep(250);
    // The tray sits at the bottom-right corner of the screen: shrink the whole page towards it.
    const app = document.body;
    app.style.transformOrigin = "100% 100%";
    A(app, [{ transform: "scale(1)", opacity: 1, filter: "blur(0)" }, { transform: "scale(.04)", opacity: 0, filter: "blur(4px)" }], { duration: 480, easing: "cubic-bezier(.6,0,.4,1)" });
    void parts;
    await sleep(500);
  }

  onMount(() => {
    let off: (() => void) | undefined;
    if (isNativeTauri()) {
      void getVersion().then((v) => (version = v)).catch(() => {});
      void listen<boolean>("app-close-requested", (e) => void playClose(Boolean(e.payload))).then((u) => (off = u));
    }
    const skip = (e: Event) => {
      if (e instanceof KeyboardEvent && !["Escape", "Enter", " "].includes(e.key)) return;
      skipIntro();
    };
    window.addEventListener("keydown", skip);
    if (enabled()) requestAnimationFrame(() => void playIntro());
    // Dev preview only: ?appFx=close | tray plays the closing animation a few seconds after opening.
    const demo = import.meta.env.DEV ? new URLSearchParams(location.search).get("appFx") : null;
    if (demo === "close" || demo === "tray") setTimeout(() => void playClose(demo === "tray"), 5000);
    return () => {
      off?.();
      window.removeEventListener("keydown", skip);
    };
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div bind:this={root} class="mdtfx" class:active={appFx.introPlaying} onclick={skipIntro}></div>

<style>
  .mdtfx {
    position: fixed;
    inset: 0;
    z-index: 8990;
    overflow: hidden;
    pointer-events: none;
    font-family: "Bahnschrift", "Barlow Condensed", "Segoe UI", sans-serif;
    color: #fff;
    --fx-accent: var(--color-accent, #c8ff00);
  }
  .mdtfx.active {
    pointer-events: auto;
    cursor: pointer;
  }
  .mdtfx > :global(*) {
    position: absolute;
  }
  .mdtfx :global(.bull) {
    filter: drop-shadow(0 0 1.5px #fff) drop-shadow(0 0 1px #fff) drop-shadow(0 0 22px rgba(34, 135, 236, 0.55));
    user-select: none;
  }
  .mdtfx :global(.black) {
    inset: 0;
    background: #05070a;
  }
  .mdtfx :global(.stripe) {
    top: -10%;
    height: 120%;
    width: 34%;
    transform: skewX(-18deg);
  }
  .mdtfx :global(.live) {
    background: #ff2d3d;
    font-weight: 800;
    font-size: 13px;
    letter-spacing: 0.2em;
    padding: 5px 10px;
  }
  .mdtfx :global(.ident) {
    width: min(480px, 40vw);
    aspect-ratio: 1024 / 572;
  }
  .mdtfx :global(.ident .sil) {
    position: absolute;
    inset: 0;
    -webkit-mask: url("/mdt-logo.png") center / contain no-repeat;
    mask: url("/mdt-logo.png") center / contain no-repeat;
    background: linear-gradient(100deg, #fff 0 45%, #2287ec 45% 55%, #fff 55%);
    background-size: 300% 100%;
  }
  .mdtfx :global(.ident img) {
    position: absolute;
    inset: 0;
    width: 100%;
    opacity: 0;
  }
  .mdtfx :global(.flash) {
    inset: 0;
    background: radial-gradient(circle at 50% 36%, rgba(255, 255, 255, 0.5), transparent 45%);
    opacity: 0;
  }
  .mdtfx :global(.sweep) {
    top: 0;
    bottom: 0;
    width: 18%;
    background: linear-gradient(100deg, transparent, rgba(255, 255, 255, 0.55), transparent);
    transform: skewX(-18deg);
    mix-blend-mode: overlay;
  }
  .mdtfx :global(.brand) {
    text-align: center;
    white-space: nowrap;
  }
  .mdtfx :global(.brand .a) {
    font-size: clamp(72px, 9vw, 112px);
    line-height: 1;
    font-weight: 900;
    font-style: italic;
  }
  .mdtfx :global(.brand .a span) {
    color: var(--fx-accent);
  }
  .mdtfx :global(.brand .b) {
    margin-top: 10px;
    font-weight: 800;
    font-size: 16px;
    letter-spacing: 0.55em;
    color: #c9d3e3;
  }
  .mdtfx :global(.tower) {
    width: 300px;
    background: rgba(5, 8, 14, 0.94);
    border-left: 4px solid var(--fx-accent);
  }
  .mdtfx :global(.tower .h) {
    padding: 9px 14px;
    font-weight: 800;
    font-size: 12px;
    letter-spacing: 0.2em;
    background: #0f1724;
  }
  .mdtfx :global(.tower .r) {
    display: grid;
    grid-template-columns: 22px 1fr auto;
    gap: 10px;
    align-items: center;
    padding: 9px 14px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    font-weight: 700;
    font-size: 14px;
  }
  .mdtfx :global(.tower .dot) {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #2a3242;
    transition:
      background 0.2s,
      box-shadow 0.2s;
  }
  .mdtfx :global(.tower .r.ok .dot) {
    background: #2dff6a;
    box-shadow: 0 0 10px #2dff6a;
  }
  .mdtfx :global(.tower .r.off .dot) {
    background: #ffb020;
    box-shadow: 0 0 10px #ffb020;
  }
  .mdtfx :global(.tower .t) {
    font: 13px "Cascadia Mono", Consolas, monospace;
    color: #8a94a6;
  }
  .mdtfx :global(.tower .r.ok .t) {
    color: #2dff6a;
  }
  .mdtfx :global(.tower .r.off .t) {
    color: #ffb020;
  }
  .mdtfx :global(.trail) {
    height: 6px;
    background: linear-gradient(90deg, transparent, #2287ec 30%, var(--fx-accent) 70%, #fff);
    box-shadow:
      0 0 30px var(--fx-accent),
      0 0 80px rgba(200, 255, 0, 0.4);
  }
  .mdtfx :global(.charge) {
    width: 340px;
  }
  .mdtfx :global(.charge img) {
    width: 100%;
    display: block;
    animation: mdtfx-gallop 0.18s ease-in-out infinite alternate;
  }
  .mdtfx :global(.charge .speed) {
    position: absolute;
    right: 72%;
    height: 3px;
    border-radius: 2px;
    background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.85));
  }
  .mdtfx :global(.msg) {
    text-align: center;
    white-space: nowrap;
  }
  .mdtfx :global(.msg .a) {
    font-weight: 900;
    font-size: 26px;
    letter-spacing: 0.5em;
    color: var(--fx-accent);
  }
  .mdtfx :global(.msg .b) {
    font-size: clamp(60px, 8vw, 96px);
    line-height: 1;
    font-weight: 900;
    font-style: italic;
  }
  .mdtfx :global(.checker) {
    inset: 0;
    background: conic-gradient(#fff 0 25%, #0a0a0a 0 50%, #fff 0 75%, #0a0a0a 0) 0 0 / 80px 80px;
  }
  @keyframes -global-mdtfx-gallop {
    from {
      transform: translateY(0) rotate(-1deg);
    }
    to {
      transform: translateY(-8px) rotate(1deg);
    }
  }
</style>
