/**
 * Session card for Discord / download, in the style of the Live "En vivo" hero (2026-12-06):
 * dark studio, class-tinted spotlight and light rays, perspective floor, the circuit drawn in light
 * with a comet running the lap, glass panels.
 *
 * Drawn in three parts so it can also be animated: a static back layer (stage + circuit), the
 * moving elements (comet, light sweep, pulses), and a static front layer (texts and panels).
 * - renderSessionSummaryBlob: PNG still (2x).
 * - renderSessionSummaryGif: looping GIF (1x) for Discord, which autoplays GIFs in the chat.
 */
import { convertFileSrc } from "@tauri-apps/api/core";
import { brandOf } from "./brands";
import type { Units } from "./config.svelte";
import { classColor, dateTime, fuel, fuelUnit, lapTime, sectorTime, speed, speedUnit } from "./format";
import { encodeGif } from "./gifEncoder";
import { trackOutline } from "./tracks";
import type { LapRecord, SessionSummary } from "./types";

const W = 1200;
const PAD = 36;
const HERO_H = 300;
const KPI_Y = HERO_H + 20;
const KPI_H = 92;
const TABLE_Y = KPI_Y + KPI_H + 18;
const ROW_H = 32;
const MAX_ROWS = 14;

const COND = "'Barlow Condensed', 'Segoe UI', sans-serif";
const BODY = "'Barlow', 'Segoe UI', sans-serif";
const PURPLE = "#c084fc";
const GREEN = "#22c55e";
const AMBER = "#f59e0b";

// ---------------------------------------------------------------------------------------------
// helpers

function loadImage(src: string, timeoutMs = 5000): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const timer = setTimeout(() => resolve(null), timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

/** The game's render of the livery (same source as the Live hero), cropped to its visible pixels. */
async function loadCarRender(vehFile: string): Promise<HTMLCanvasElement | null> {
  if (!vehFile) return null;
  let src: string;
  try {
    src = convertFileSrc(`front.${vehFile}`, "car-render");
  } catch {
    return null;
  }
  const img = await loadImage(src);
  if (!img || !img.naturalWidth) return null;
  try {
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const x = c.getContext("2d", { willReadFrequently: true })!;
    x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data; // throws if the canvas got tainted
    let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) {
      for (let xx = 0; xx < c.width; xx++) {
        if (d[(y * c.width + xx) * 4 + 3] > 12) {
          if (xx < x0) x0 = xx;
          if (xx > x1) x1 = xx;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) return null;
    const out = document.createElement("canvas");
    out.width = x1 - x0 + 1;
    out.height = y1 - y0 + 1;
    out.getContext("2d")!.drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  } catch {
    // No CORS on the image: drawing it would make the card impossible to export.
    return null;
  }
}

function rgba(hex: string, a: number): string {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.replace(/./g, "$&$&") : h.slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number | number[]) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function spaced(ctx: CanvasRenderingContext2D, px: number) {
  (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${px}px`;
}

function layer(w: number, h: number, scale: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  const ctx = c.getContext("2d")!;
  ctx.scale(scale, scale);
  return [c, ctx];
}

/** Glass panel like .mdt-hero-stat / .mdt-hero-trackcard. */
function glass(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r = 10) {
  roundRect(ctx, x, y, w, h, r);
  const g = ctx.createLinearGradient(x, y, x + w * 0.4, y + h);
  g.addColorStop(0, "rgba(255,255,255,0.065)");
  g.addColorStop(1, "rgba(255,255,255,0.02)");
  ctx.fillStyle = "rgba(7,9,13,0.55)";
  ctx.fill();
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.09)";
  ctx.lineWidth = 1;
  ctx.stroke();
}

function themeAccent(): { accent: string; hi: string } {
  try {
    const cs = getComputedStyle(document.documentElement);
    const a = cs.getPropertyValue("--color-accent").trim();
    const hi = cs.getPropertyValue("--color-accent-hi").trim();
    if (/^#[0-9a-f]{6}$/i.test(a)) return { accent: a, hi: /^#[0-9a-f]{6}$/i.test(hi) ? hi : a };
  } catch {}
  return { accent: "#2287ec", hi: "#429df5" };
}

async function ensureFonts() {
  try {
    await Promise.all([
      document.fonts.load(`700 20px ${COND}`),
      document.fonts.load(`600 20px ${COND}`),
      document.fonts.load(`italic 800 20px ${COND}`),
      document.fonts.load(`600 20px ${BODY}`),
      document.fonts.load(`700 20px ${BODY}`),
    ]);
  } catch {}
}

// ---------------------------------------------------------------------------------------------
// scene preparation (everything that does not depend on the animation phase)

interface Scene {
  H: number;
  accent: string;
  hi: string;
  cls: string;
  logo: HTMLImageElement | null;
  car: HTMLCanvasElement | null;
  brandPaths: { path: Path2D; cutout: boolean; evenodd: boolean }[] | null;
  brandBox: [number, number, number, number] | null;
  brandMask: HTMLImageElement | null;
  track: { path: Path2D; box: [number, number, number, number]; pts: [number, number][] } | null;
  trackRect: [number, number, number];
  session: SessionSummary;
  laps: LapRecord[];
  shown: LapRecord[];
  units: Units;
  best: LapRecord | null;
  bestS: [number, number, number];
  opt: number | null;
  avg: number | null;
  stdev: number | null;
  avgFuel: number;
  topSpeed: number;
  clean: number;
  bestRowIdx: number;
}

/** Samples the outline into points (in its viewBox units) for the comet. */
function samplePath(d: string, n: number): [number, number][] {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("style", "position:absolute;width:0;height:0;visibility:hidden");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", d);
  svg.appendChild(p);
  document.body.appendChild(svg);
  const pts: [number, number][] = [];
  try {
    const len = p.getTotalLength();
    for (let i = 0; i < n; i++) {
      const q = p.getPointAtLength((i / n) * len);
      pts.push([q.x, q.y]);
    }
  } finally {
    svg.remove();
  }
  return pts;
}

async function prepare(session: SessionSummary, laps: LapRecord[], units: Units): Promise<Scene> {
  await ensureFonts();
  const { accent, hi } = themeAccent();
  const [logo, car] = await Promise.all([loadImage("/mdt-logo.png"), loadCarRender(session.vehFile || "")]);
  const brand = brandOf(session.car || "", session.vehicleName || "");
  let brandPaths: Scene["brandPaths"] = null;
  let brandBox: Scene["brandBox"] = null;
  let brandMask: HTMLImageElement | null = null;
  if (brand?.logo) {
    brandPaths = brand.logo.paths.map((p) => ({ path: new Path2D(p.d), cutout: Boolean(p.cutout), evenodd: Boolean(p.evenodd) }));
    brandBox = brand.logo.viewBox.split(/\s+/).map(Number) as [number, number, number, number];
  } else if (brand?.mask) {
    brandMask = await loadImage(brand.mask);
  }

  const outline = trackOutline(session.track || "");
  const track = outline
    ? {
        path: new Path2D(outline.d),
        box: outline.viewBox.split(/\s+/).map(Number) as [number, number, number, number],
        pts: samplePath(outline.d, 600),
      }
    : null;

  const cleanLaps = laps.filter((l) => l.valid && !l.outLap && !l.inLap && l.lapTime > 0);
  const best = cleanLaps.reduce<LapRecord | null>((b, l) => (!b || l.lapTime < b.lapTime ? l : b), null);
  const minS = (k: "s1" | "s2" | "s3") => cleanLaps.reduce((m, l) => ((l[k] ?? 0) > 0 && (l[k] as number) < m ? (l[k] as number) : m), Infinity);
  const bestS: [number, number, number] = [minS("s1"), minS("s2"), minS("s3")];
  const opt = bestS.every(isFinite) ? bestS[0] + bestS[1] + bestS[2] : null;
  const avg = cleanLaps.length ? cleanLaps.reduce((a, l) => a + l.lapTime, 0) / cleanLaps.length : null;
  const stdev =
    cleanLaps.length > 1 && avg
      ? Math.sqrt(cleanLaps.reduce((a, l) => a + (l.lapTime - avg) ** 2, 0) / (cleanLaps.length - 1))
      : null;
  const fuelLaps = cleanLaps.filter((l) => (l.fuelUsed ?? 0) > 0);
  const avgFuel = fuelLaps.length ? fuelLaps.reduce((a, l) => a + (l.fuelUsed ?? 0), 0) / fuelLaps.length : 0;
  const topSpeed = laps.reduce((m, l) => (l.maxSpeed > m ? l.maxSpeed : m), 0);
  const shown = laps.slice(0, MAX_ROWS);
  const rows = Math.max(1, shown.length);
  const H = TABLE_Y + 42 + rows * ROW_H + 70;

  return {
    H,
    accent,
    hi,
    cls: classColor(session.carClass || ""),
    logo,
    car,
    brandPaths,
    brandBox,
    brandMask,
    track,
    trackRect: [W * 0.45, HERO_H * 0.06, HERO_H * 0.88],
    session,
    laps,
    shown,
    units,
    best,
    bestS,
    opt,
    avg,
    stdev,
    avgFuel,
    topSpeed,
    clean: cleanLaps.length,
    bestRowIdx: best ? shown.findIndex((l) => l.id === best.id) : -1,
  };
}

/** Maps outline viewBox units to the card: square of side s at (x, y). */
function trackTransform(S: Scene): [number, number, number] {
  const [bx, by, bw, bh] = S.track!.box;
  const [x, y, s] = S.trackRect;
  const k = s / Math.max(bw, bh);
  return [x + (s - bw * k) / 2 - bx * k, y + (s - bh * k) / 2 - by * k, k];
}

// ---------------------------------------------------------------------------------------------
// back layer: stage

function drawBack(ctx: CanvasRenderingContext2D, S: Scene) {
  const H = S.H;
  ctx.fillStyle = "#07090d";
  ctx.fillRect(0, 0, W, H);

  // stage background (hero)
  const base = ctx.createLinearGradient(0, 0, 0, HERO_H);
  base.addColorStop(0, "#10141c");
  base.addColorStop(0.7, "#07090d");
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, HERO_H);
  const spot = (x: number, y: number, rx: number, ry: number, col: string, a: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(rx / ry, 1);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, ry);
    g.addColorStop(0, rgba(col, a));
    g.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = g;
    ctx.fillRect(-ry * 2, -ry * 2, ry * 4, ry * 4);
    ctx.restore();
  };
  spot(W * 0.49, HERO_H * 0.58, W * 0.42, HERO_H * 0.75, S.cls, 0.3);
  spot(W * 0.12, HERO_H * 0.2, W * 0.35, HERO_H * 0.6, S.accent, 0.16);
  spot(W * 0.92, HERO_H * 0.5, W * 0.3, HERO_H * 0.7, S.accent, 0.1);

  // light rays (repeating conic, faded with a radial mask)
  {
    const [rc, r] = layer(W, HERO_H, 1);
    const cx = W * 0.49, cy = HERO_H * 0.6;
    const cg = r.createConicGradient(0, cx, cy);
    for (let i = 0; i < 20; i++) {
      const a = i / 20, b = a + 4 / 360;
      cg.addColorStop(a, rgba(S.cls, 0.11));
      cg.addColorStop(b, rgba(S.cls, 0.11));
      cg.addColorStop(Math.min(1, b + 0.0001), rgba(S.cls, 0));
      cg.addColorStop(Math.min(1, a + 18 / 360 - 0.0001), rgba(S.cls, 0));
    }
    r.fillStyle = cg;
    r.fillRect(0, 0, W, HERO_H);
    r.globalCompositeOperation = "destination-in";
    const m = r.createRadialGradient(cx, cy, 0, cx, cy, 630);
    m.addColorStop(0, "rgba(0,0,0,1)");
    m.addColorStop(1, "rgba(0,0,0,0)");
    r.fillStyle = m;
    r.fillRect(0, 0, W, HERO_H);
    ctx.drawImage(rc, 0, 0);
  }

  // perspective floor grid
  {
    const [fc, f] = layer(W, HERO_H, 1);
    const horizon = HERO_H * 0.55, vx = W * 0.49;
    f.strokeStyle = rgba(S.accent, 0.3);
    f.lineWidth = 1;
    for (let k = -40; k <= 40; k++) {
      f.beginPath();
      f.moveTo(vx + k * 26, horizon);
      f.lineTo(vx + k * 150, HERO_H + 10);
      f.stroke();
    }
    for (let i = 1; i <= 9; i++) {
      const y = horizon + (HERO_H - horizon) * (i / 9) ** 1.7;
      f.beginPath();
      f.moveTo(0, y);
      f.lineTo(W, y);
      f.stroke();
    }
    f.globalCompositeOperation = "destination-in";
    const m = f.createLinearGradient(0, horizon, 0, HERO_H);
    m.addColorStop(0, "rgba(0,0,0,0)");
    m.addColorStop(0.45, "rgba(0,0,0,0.55)");
    m.addColorStop(1, "rgba(0,0,0,0.15)");
    f.fillStyle = m;
    f.fillRect(0, 0, W, HERO_H);
    ctx.drawImage(fc, 0, 0);
  }

  // manufacturer watermark
  drawBrand(ctx, S, W * 0.49 - 120, HERO_H / 2 - 120, 240, "rgba(255,255,255,0.05)");

  // giant circuit in light (base line)
  if (S.track) {
    const [tx, ty, k] = trackTransform(S);
    ctx.save();
    ctx.translate(tx, ty);
    ctx.scale(k, k);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = rgba(S.accent, 0.16);
    ctx.lineWidth = 9 / k;
    ctx.stroke(S.track.path);
    ctx.strokeStyle = rgba(S.accent, 0.45);
    ctx.lineWidth = 2.2 / k;
    ctx.stroke(S.track.path);
    ctx.restore();
  }

  // lower part of the card: dark panel area with a faint grid
  const low = ctx.createLinearGradient(0, HERO_H, 0, H);
  low.addColorStop(0, "#0a0d13");
  low.addColorStop(1, "#06080b");
  ctx.fillStyle = low;
  ctx.fillRect(0, HERO_H, W, H - HERO_H);
  ctx.strokeStyle = rgba(S.accent, 0.035);
  ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, HERO_H);
    ctx.lineTo(x + 0.5, H);
    ctx.stroke();
  }
  for (let y = HERO_H; y <= H; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(W, y + 0.5);
    ctx.stroke();
  }

  // hero vignette + bottom edge glow
  {
    ctx.save();
    ctx.translate(W / 2, HERO_H * 0.4);
    ctx.scale(1.3 * W / (1.2 * HERO_H), 1);
    const v = ctx.createRadialGradient(0, 0, 0, 0, 0, 1.2 * HERO_H);
    v.addColorStop(0.55, "rgba(0,0,0,0)");
    v.addColorStop(1, "rgba(0,0,0,0.55)");
    ctx.fillStyle = v;
    ctx.fillRect(-W, -HERO_H, W * 2, HERO_H * 2.2);
    ctx.restore();
  }
  const edge = ctx.createLinearGradient(0, 0, W, 0);
  edge.addColorStop(0, rgba(S.accent, 0));
  edge.addColorStop(0.5, rgba(S.cls, 0.55));
  edge.addColorStop(1, rgba(S.accent, 0));
  ctx.fillStyle = edge;
  ctx.fillRect(0, HERO_H - 1, W, 1);
}

function drawBrand(ctx: CanvasRenderingContext2D, S: Scene, x: number, y: number, size: number, color: string) {
  if (S.brandPaths && S.brandBox) {
    const [bx, by, bw, bh] = S.brandBox;
    const k = size / Math.max(bw, bh);
    ctx.save();
    ctx.translate(x + (size - bw * k) / 2 - bx * k, y + (size - bh * k) / 2 - by * k);
    ctx.scale(k, k);
    ctx.fillStyle = color;
    for (const p of S.brandPaths) if (!p.cutout) ctx.fill(p.path, p.evenodd ? "evenodd" : "nonzero");
    ctx.restore();
    return true;
  }
  if (S.brandMask) {
    const m = S.brandMask;
    const k = size / Math.max(m.width, m.height);
    const w = m.width * k, h = m.height * k;
    const [mc, mctx] = layer(Math.ceil(w), Math.ceil(h), 1);
    mctx.drawImage(m, 0, 0, w, h);
    mctx.globalCompositeOperation = "source-in";
    mctx.fillStyle = color;
    mctx.fillRect(0, 0, w, h);
    ctx.drawImage(mc, x + (size - w) / 2, y + (size - h) / 2);
    return true;
  }
  return false;
}

/** Where the car sits on the stage: between the identity block and the PB panel. */
const CAR_BOX = { cx: 706, floor: HERO_H - 30, maxW: 372, maxH: 196 };

/** The car on the studio floor, like .mdt-hero-backlight / .mdt-hero-car in the Live hero. */
function drawCar(ctx: CanvasRenderingContext2D, S: Scene) {
  const car = S.car;
  if (!car) return;
  const k = Math.min(CAR_BOX.maxW / car.width, CAR_BOX.maxH / car.height);
  const w = car.width * k, h = car.height * k;
  const x = CAR_BOX.cx - w / 2, y = CAR_BOX.floor - h;

  // class-coloured backlight behind the car
  ctx.save();
  ctx.filter = "blur(18px)";
  ctx.translate(CAR_BOX.cx, y + h * 0.55);
  ctx.scale(1, 0.62);
  const bl = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.6);
  bl.addColorStop(0, rgba(S.cls, 0.55));
  bl.addColorStop(1, rgba(S.cls, 0));
  ctx.fillStyle = bl;
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // contact shadow on the floor
  ctx.save();
  ctx.translate(CAR_BOX.cx, CAR_BOX.floor - 2);
  ctx.scale(1, 0.12);
  const sh = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.52);
  sh.addColorStop(0, "rgba(0,0,0,0.75)");
  sh.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = sh;
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.52, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // reflection on the floor (flipped, fading out)
  const rh = Math.min(h * 0.38, HERO_H - CAR_BOX.floor + 4);
  if (rh > 4) {
    const [rc, r] = layer(Math.ceil(w), Math.ceil(rh), 1);
    r.save();
    r.translate(0, h);
    r.scale(1, -1);
    r.drawImage(car, 0, 0, w, h);
    r.restore();
    r.globalCompositeOperation = "destination-in";
    const fade = r.createLinearGradient(0, 0, 0, rh);
    fade.addColorStop(0, "rgba(0,0,0,0.22)");
    fade.addColorStop(1, "rgba(0,0,0,0)");
    r.fillStyle = fade;
    r.fillRect(0, 0, w, rh);
    ctx.drawImage(rc, x, CAR_BOX.floor + 2);
  }

  // the car, with a dark drop shadow and a soft class glow
  ctx.save();
  ctx.shadowColor = rgba(S.cls, 0.3);
  ctx.shadowBlur = 30;
  ctx.drawImage(car, x, y, w, h);
  ctx.shadowColor = "rgba(0,0,0,0.7)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 14;
  ctx.drawImage(car, x, y, w, h);
  ctx.restore();
}

// ---------------------------------------------------------------------------------------------
// front layer: texts and panels

function drawFront(ctx: CanvasRenderingContext2D, S: Scene) {
  const s = S.session;
  const u = S.units;

  // top accent line that fades out
  const top = ctx.createLinearGradient(0, 0, W, 0);
  top.addColorStop(0, S.accent);
  top.addColorStop(0.45, S.cls);
  top.addColorStop(0.85, rgba(S.cls, 0));
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, W, 3);

  drawCar(ctx, S);

  // emblem
  const ex = PAD, ey = 38, es = 78;
  ctx.save();
  ctx.shadowColor = rgba(S.cls, 0.45);
  ctx.shadowBlur = 26;
  roundRect(ctx, ex, ey, es, es, 12);
  const eg = ctx.createLinearGradient(ex, ey, ex + es, ey + es);
  eg.addColorStop(0, "rgba(255,255,255,0.10)");
  eg.addColorStop(1, "rgba(255,255,255,0.02)");
  ctx.fillStyle = "rgba(10,13,19,0.85)";
  ctx.fill();
  ctx.restore();
  roundRect(ctx, ex, ey, es, es, 12);
  ctx.fillStyle = eg;
  ctx.fill();
  ctx.strokeStyle = rgba(S.cls, 0.65);
  ctx.lineWidth = 1.2;
  ctx.stroke();
  if (!drawBrand(ctx, S, ex + 14, ey + 14, es - 28, "#ffffff") && S.logo) {
    const lw = es - 18, lh = (S.logo.height / S.logo.width) * lw;
    ctx.drawImage(S.logo, ex + 9, ey + (es - lh) / 2, lw, lh);
  }

  // status pill + class chip + session type
  const tx = ex + es + 22;
  let cx = tx;
  ctx.font = `700 11px ${COND}`;
  spaced(ctx, 2);
  const status = "SESIÓN FINALIZADA";
  const sw = ctx.measureText(status).width + 34;
  roundRect(ctx, cx, ey, sw, 22, 11);
  ctx.fillStyle = rgba(GREEN, 0.16);
  ctx.fill();
  ctx.strokeStyle = rgba(GREEN, 0.7);
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = GREEN;
  ctx.beginPath();
  ctx.arc(cx + 13, ey + 11, 3.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.fillText(status, cx + 24, ey + 15.5);
  cx += sw + 8;
  if (s.carClass) {
    const cw = ctx.measureText(s.carClass.toUpperCase()).width + 22;
    roundRect(ctx, cx, ey, cw, 22, 11);
    ctx.fillStyle = rgba(S.cls, 0.14);
    ctx.fill();
    ctx.strokeStyle = rgba(S.cls, 0.65);
    ctx.stroke();
    ctx.fillStyle = S.cls;
    ctx.fillText(s.carClass.toUpperCase(), cx + 11, ey + 15.5);
    cx += cw + 10;
  }
  ctx.font = `600 11px ${BODY}`;
  spaced(ctx, 2.5);
  ctx.fillStyle = "#8b93a3";
  ctx.fillText((s.sessionType || "Sesión").toUpperCase(), cx, ey + 15.5);

  // title: the car
  const title = (s.car || s.vehicleName || "Mediterranean Motorsport").toUpperCase();
  spaced(ctx, 0.5);
  let fs = 46;
  ctx.font = `italic 800 ${fs}px ${COND}`;
  while (ctx.measureText(title).width > 560 && fs > 26) ctx.font = `italic 800 ${--fs}px ${COND}`;
  const tg = ctx.createLinearGradient(0, ey + 30, 0, ey + 30 + fs);
  tg.addColorStop(0, "#ffffff");
  tg.addColorStop(0.55, "#ffffff");
  tg.addColorStop(1, "#c4d3e8");
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.6)";
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = tg;
  ctx.fillText(title, tx, ey + 28 + fs * 0.86);
  ctx.restore();

  // track / driver line
  const ly = ey + 28 + fs + 22;
  ctx.strokeStyle = S.accent;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(tx + 2, ly + 2);
  ctx.lineTo(tx + 2, ly - 11);
  ctx.lineTo(tx + 11, ly - 11);
  ctx.lineTo(tx + 9, ly - 7.5);
  ctx.lineTo(tx + 11, ly - 4);
  ctx.lineTo(tx + 3, ly - 4);
  ctx.stroke();
  ctx.font = `700 13px ${BODY}`;
  spaced(ctx, 1.6);
  ctx.fillStyle = "#e6ebf2";
  const trackTxt = (s.track || "Circuito").toUpperCase();
  ctx.fillText(trackTxt, tx + 18, ly);
  const driver = (s.driver?.trim() || "Piloto MDT").toUpperCase();
  const dx = tx + 18 + ctx.measureText(trackTxt).width + 10;
  ctx.fillStyle = "rgba(255,255,255,0.25)";
  ctx.fillText("/", dx, ly);
  ctx.fillStyle = "#38bdf8";
  ctx.fillText(driver, dx + 16, ly);

  // stat chips
  const chips: [string, string, string?][] = [
    ["Vueltas", String(S.laps.length)],
    ["Válidas", String(S.clean)],
    ["Vel. punta", S.topSpeed > 0 ? `${Math.round(speed(S.topSpeed, u))} ${speedUnit(u)}` : "–"],
    ["Fecha", dateTime(s.startedAt)],
  ];
  let chx = tx;
  const chy = ly + 16;
  for (const [label, value] of chips) {
    ctx.font = `700 15px ${BODY}`;
    spaced(ctx, 0);
    const w = Math.max(78, ctx.measureText(value).width + 22);
    glass(ctx, chx, chy, w, 42, 8);
    ctx.font = `700 9px ${BODY}`;
    spaced(ctx, 1.8);
    ctx.fillStyle = "#8b93a3";
    ctx.fillText(label.toUpperCase(), chx + 11, chy + 15);
    ctx.font = `700 15px ${BODY}`;
    spaced(ctx, 0);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(value, chx + 11, chy + 34);
    chx += w + 6;
  }

  // PB panel (bottom right of the stage)
  const pw = 300, ph = 112, px = W - PAD - pw, py = HERO_H - 28 - ph;
  glass(ctx, px, py, pw, ph, 12);
  ctx.fillStyle = PURPLE;
  ctx.fillRect(px, py + 14, 3, ph - 28);
  ctx.font = `700 11px ${COND}`;
  spaced(ctx, 2.4);
  ctx.fillStyle = PURPLE;
  ctx.fillText("MEJOR VUELTA", px + 20, py + 26);
  ctx.font = `italic 800 46px ${COND}`;
  spaced(ctx, 0.5);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(lapTime(S.best?.lapTime ?? s.bestLap), px + 18, py + 72);
  ctx.font = `600 12px ${BODY}`;
  spaced(ctx, 0.4);
  ctx.fillStyle = "#a8b1c2";
  ctx.fillText(
    S.best ? `Vuelta #${S.best.lapNumber}${S.opt ? `  ·  Óptima ${lapTime(S.opt)}` : ""}` : `${s.lapCount} vueltas`,
    px + 20,
    py + 96,
  );

  // KPI row
  const kpis = [
    {
      label: "Vuelta óptima teórica",
      value: S.opt ? lapTime(S.opt) : "–",
      sub: S.opt && S.best ? `Margen: -${Math.max(0, S.best.lapTime - S.opt).toFixed(3)} s` : "Suma de mejores sectores",
      c: S.accent,
    },
    { label: "Ritmo medio (limpias)", value: S.avg ? lapTime(S.avg) : "–", sub: `${S.clean} de ${S.laps.length} vueltas válidas`, c: GREEN },
    {
      label: "Consistencia",
      value: S.stdev !== null ? `±${S.stdev.toFixed(3)} s` : "–",
      sub: "Desviación entre vueltas limpias",
      c: "#38bdf8",
    },
    {
      label: "Consumo medio",
      value: S.avgFuel > 0 ? `${fuel(S.avgFuel, u).toFixed(2)} ${fuelUnit(u)}` : "–",
      sub: "Por vuelta limpia",
      c: AMBER,
    },
  ];
  const gap = 14, kw = (W - PAD * 2 - gap * 3) / 4;
  kpis.forEach((k, i) => {
    const x = PAD + i * (kw + gap);
    glass(ctx, x, KPI_Y, kw, KPI_H, 10);
    const bar = ctx.createLinearGradient(x, 0, x + kw, 0);
    bar.addColorStop(0, k.c);
    bar.addColorStop(1, rgba(k.c, 0));
    ctx.fillStyle = bar;
    ctx.fillRect(x + 10, KPI_Y, kw - 20, 2);
    ctx.font = `700 10px ${BODY}`;
    spaced(ctx, 1.8);
    ctx.fillStyle = "#8b93a3";
    ctx.fillText(k.label.toUpperCase(), x + 16, KPI_Y + 24);
    ctx.font = `italic 800 32px ${COND}`;
    spaced(ctx, 0.3);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(k.value, x + 16, KPI_Y + 58);
    ctx.font = `600 11.5px ${BODY}`;
    spaced(ctx, 0.2);
    ctx.fillStyle = k.c;
    ctx.fillText(k.sub, x + 16, KPI_Y + 78);
  });

  // lap table
  const rows = Math.max(1, S.shown.length);
  const tw = W - PAD * 2, th = 42 + rows * ROW_H;
  glass(ctx, PAD, TABLE_Y, tw, th, 12);
  ctx.fillStyle = rgba(S.accent, 0.1);
  roundRect(ctx, PAD + 1, TABLE_Y + 1, tw - 2, 38, [11, 11, 0, 0]);
  ctx.fill();
  const cols = [
    { l: "Vuelta", x: PAD + 20, a: "left" as const },
    { l: "Tiempo", x: PAD + 110, a: "left" as const },
    { l: "Δ Mejor", x: PAD + 330, a: "right" as const },
    { l: "", x: PAD + 345, a: "left" as const },
    { l: "Sector 1", x: PAD + 590, a: "right" as const },
    { l: "Sector 2", x: PAD + 700, a: "right" as const },
    { l: "Sector 3", x: PAD + 810, a: "right" as const },
    { l: `Comb. (${fuelUnit(u)})`, x: PAD + 960, a: "right" as const },
    { l: `Vel. máx (${speedUnit(u)})`, x: PAD + tw - 20, a: "right" as const },
  ];
  ctx.font = `700 10px ${BODY}`;
  spaced(ctx, 1.8);
  ctx.fillStyle = "#93c5fd";
  for (const c of cols) {
    ctx.textAlign = c.a;
    ctx.fillText(c.l.toUpperCase(), c.x, TABLE_Y + 25);
  }
  spaced(ctx, 0);
  const bestT = S.best?.lapTime ?? 0;
  S.shown.forEach((l, i) => {
    const ry = TABLE_Y + 40 + i * ROW_H;
    const isBest = i === S.bestRowIdx;
    const bad = !l.valid || l.outLap || l.inLap;
    if (isBest) {
      ctx.fillStyle = rgba(PURPLE, 0.13);
      ctx.fillRect(PAD + 1, ry, tw - 2, ROW_H);
      ctx.fillStyle = PURPLE;
      ctx.fillRect(PAD + 1, ry + 5, 3, ROW_H - 10);
    } else if (i % 2 === 1) {
      ctx.fillStyle = "rgba(255,255,255,0.022)";
      ctx.fillRect(PAD + 1, ry, tw - 2, ROW_H);
    }
    const y = ry + 21;
    ctx.textAlign = "left";
    ctx.font = `700 13px ${BODY}`;
    ctx.fillStyle = isBest ? PURPLE : "#e2e8f0";
    const tag = l.outLap ? " SAL" : l.inLap ? " ENT" : !l.valid ? " INV" : "";
    ctx.fillText(`#${l.lapNumber}`, cols[0].x, y);
    if (tag) {
      ctx.font = `700 9px ${BODY}`;
      ctx.fillStyle = l.valid ? "#64748b" : "#f87171";
      ctx.fillText(tag, cols[0].x + ctx.measureText(`#${l.lapNumber}`).width + 30, y - 1);
    }
    ctx.font = isBest ? `italic 800 18px ${COND}` : `600 15px ${COND}`;
    ctx.fillStyle = isBest ? PURPLE : !l.valid ? "#f87171" : "#ffffff";
    ctx.fillText(lapTime(l.lapTime) + (isBest ? "  ★ PB" : ""), cols[1].x, y + 1);

    // delta to best + bar
    ctx.font = `600 12px ${BODY}`;
    ctx.textAlign = "right";
    if (bestT > 0 && l.lapTime > 0 && !isBest) {
      const d = l.lapTime - bestT;
      ctx.fillStyle = bad ? "#64748b" : d < 0.5 ? "#86efac" : d < 1.5 ? "#fcd34d" : "#fca5a5";
      ctx.fillText(`+${d.toFixed(3)}`, cols[2].x, y);
      if (!bad) {
        const bw = Math.min(1, d / 3) * 120;
        const bg = ctx.createLinearGradient(cols[3].x, 0, cols[3].x + 120, 0);
        bg.addColorStop(0, GREEN);
        bg.addColorStop(0.5, AMBER);
        bg.addColorStop(1, "#ef4444");
        ctx.fillStyle = "rgba(255,255,255,0.06)";
        ctx.fillRect(cols[3].x, ry + 13, 120, 5);
        ctx.fillStyle = bg;
        ctx.fillRect(cols[3].x, ry + 13, Math.max(2, bw), 5);
      }
    } else if (isBest) {
      ctx.fillStyle = PURPLE;
      ctx.fillText("PB", cols[2].x, y);
    }
    // sectors
    const secs = [l.s1, l.s2, l.s3];
    secs.forEach((v, k) => {
      const isB = v != null && v > 0 && Math.abs(v - S.bestS[k]) < 0.002;
      ctx.fillStyle = isB ? PURPLE : "#cbd5e1";
      ctx.font = isB ? `700 12.5px ${BODY}` : `600 12.5px ${BODY}`;
      ctx.fillText(v != null && v > 0 ? sectorTime(v) : "–", cols[4 + k].x, y);
    });
    ctx.font = `600 12.5px ${BODY}`;
    ctx.fillStyle = "#cbd5e1";
    ctx.fillText((l.fuelUsed ?? 0) > 0 ? fuel(l.fuelUsed as number, u).toFixed(2) : "–", cols[7].x, y);
    ctx.fillText(l.maxSpeed > 0 ? String(Math.round(speed(l.maxSpeed, u))) : "–", cols[8].x, y);
  });
  if (S.shown.length === 0) {
    ctx.textAlign = "left";
    ctx.font = `600 13px ${BODY}`;
    ctx.fillStyle = "#8b93a3";
    ctx.fillText("Sin vueltas registradas", PAD + 20, TABLE_Y + 61);
  }
  ctx.textAlign = "left";

  // footer
  const fy = S.H - 30;
  let fx = PAD;
  if (S.logo) {
    const fh = 24, fw = (S.logo.width / S.logo.height) * fh;
    ctx.drawImage(S.logo, PAD, fy - 17, fw, fh);
    fx += fw + 10;
  }
  ctx.font = `700 13px ${COND}`;
  spaced(ctx, 2.2);
  ctx.fillStyle = S.hi;
  ctx.fillText("MEDITERRANEAN MOTORSPORT  ·  MDT-HUD", fx, fy);
  ctx.textAlign = "right";
  ctx.font = `600 11px ${BODY}`;
  spaced(ctx, 1);
  ctx.fillStyle = "#64748b";
  ctx.fillText(`TELEMETRÍA OFICIAL  ·  ${S.laps.length > MAX_ROWS ? `${MAX_ROWS} de ${S.laps.length} vueltas` : "LE MANS ULTIMATE"}`, W - PAD, fy);
  ctx.textAlign = "left";
  spaced(ctx, 0);
}

// ---------------------------------------------------------------------------------------------
// animated elements, t in [0, 1): one loop

/** Behind the front layer: the comet running the circuit and the PB glow. */
function drawMotionBack(ctx: CanvasRenderingContext2D, S: Scene, t: number) {
  if (S.track) {
    const [tx, ty, k] = trackTransform(S);
    const pts = S.track.pts;
    const n = pts.length;
    const head = Math.floor(t * n);
    const tail = Math.floor(n * 0.16);
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.shadowColor = S.accent;
    ctx.shadowBlur = 12;
    for (let i = tail; i > 0; i -= 2) {
      const a = pts[(head - i + n) % n], b = pts[(head - i + 2 + n) % n];
      const f = 1 - i / tail;
      ctx.strokeStyle = rgba(S.hi, 0.15 + 0.85 * f * f);
      ctx.lineWidth = 1.5 + 3.5 * f;
      ctx.beginPath();
      ctx.moveTo(tx + a[0] * k, ty + a[1] * k);
      ctx.lineTo(tx + b[0] * k, ty + b[1] * k);
      ctx.stroke();
    }
    const h = pts[head % n];
    ctx.shadowBlur = 18;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(tx + h[0] * k, ty + h[1] * k, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // PB time glow, breathing
  const pw = 300, ph = 112, px = W - PAD - pw, py = HERO_H - 28 - ph;
  const glow = 0.5 + 0.5 * Math.sin(t * Math.PI * 2);
  ctx.save();
  ctx.font = `italic 800 46px ${COND}`;
  spaced(ctx, 0.5);
  ctx.shadowColor = rgba(PURPLE, 0.35 + 0.5 * glow);
  ctx.shadowBlur = 10 + 16 * glow;
  ctx.fillStyle = rgba(PURPLE, 0.9);
  ctx.fillText(lapTime(S.best?.lapTime ?? S.session.bestLap), px + 18, py + 72);
  ctx.restore();
  spaced(ctx, 0);
}

/** On top of everything: light sweep over the stage, status pulse and PB row shimmer. */
function drawMotionFront(ctx: CanvasRenderingContext2D, S: Scene, t: number) {
  // broadcast sweep (eased, crosses the stage once per loop)
  const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  const sw = W * 0.2;
  const sx = -sw * 1.5 + e * (W + sw * 3);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, HERO_H);
  ctx.clip();
  ctx.transform(1, 0, -0.32, 1, 0, 0);
  const g = ctx.createLinearGradient(sx, 0, sx + sw, 0);
  g.addColorStop(0, "rgba(255,255,255,0)");
  g.addColorStop(0.45, "rgba(255,255,255,0.05)");
  g.addColorStop(0.5, "rgba(255,255,255,0.09)");
  g.addColorStop(0.55, "rgba(255,255,255,0.05)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(sx, 0, sw, HERO_H);
  ctx.restore();

  // status dot pulse (two rings per loop)
  const ph = (t * 2) % 1;
  ctx.save();
  ctx.strokeStyle = rgba(GREEN, 0.9 * (1 - ph));
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(PAD + 78 + 22 + 13, 38 + 11, 3.5 + ph * 7, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // shimmer across the PB row
  if (S.bestRowIdx >= 0) {
    const ry = TABLE_Y + 40 + S.bestRowIdx * ROW_H;
    const tw = W - PAD * 2;
    const bx = PAD - 160 + ((t + 0.35) % 1) * (tw + 320);
    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD + 1, ry, tw - 2, ROW_H);
    ctx.clip();
    const sg = ctx.createLinearGradient(bx, 0, bx + 160, 0);
    sg.addColorStop(0, rgba(PURPLE, 0));
    sg.addColorStop(0.5, rgba(PURPLE, 0.22));
    sg.addColorStop(1, rgba(PURPLE, 0));
    ctx.fillStyle = sg;
    ctx.fillRect(bx, ry, 160, ROW_H);
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------------------------
// public API

interface Layers {
  S: Scene;
  back: HTMLCanvasElement;
  front: HTMLCanvasElement;
  scale: number;
}

async function buildLayers(session: SessionSummary, laps: LapRecord[], units: Units, scale: number): Promise<Layers> {
  const S = await prepare(session, laps, units);
  const [back, bctx] = layer(W, S.H, scale);
  drawBack(bctx, S);
  const [front, fctx] = layer(W, S.H, scale);
  drawFront(fctx, S);
  return { S, back, front, scale };
}

function composeFrame(ctx: CanvasRenderingContext2D, L: Layers, t: number) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(L.back, 0, 0);
  ctx.restore();
  drawMotionBack(ctx, L.S, t);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(L.front, 0, 0);
  ctx.restore();
  drawMotionFront(ctx, L.S, t);
}

/** Still PNG (2x), with the comet and the sweep caught mid-way. */
export async function renderSessionSummaryBlob(session: SessionSummary, laps: LapRecord[], units: Units): Promise<Blob> {
  const L = await buildLayers(session, laps, units, 2);
  const [canvas, ctx] = layer(W, L.S.H, 2);
  composeFrame(ctx, L, 0.42);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No se pudo generar la imagen PNG."))), "image/png");
  });
}

/** Number of frames and delay of the animated card (3 s loop). */
const GIF_FRAMES = 45;
const GIF_DELAY_MS = 70;

/** Looping animated GIF (1x) of the same card. */
export async function renderSessionSummaryGif(session: SessionSummary, laps: LapRecord[], units: Units): Promise<Blob> {
  const L = await buildLayers(session, laps, units, 1);
  const [, ctx] = layer(W, L.S.H, 1);
  const frames: Uint8ClampedArray[] = [];
  for (let i = 0; i < GIF_FRAMES; i++) {
    composeFrame(ctx, L, i / GIF_FRAMES);
    frames.push(ctx.getImageData(0, 0, W, L.S.H).data);
    // keep the UI responsive while encoding a few dozen frames
    if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
  }
  const bytes = encodeGif(frames, W, L.S.H, GIF_DELAY_MS);
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/gif" });
}
