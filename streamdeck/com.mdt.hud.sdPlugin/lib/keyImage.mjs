// Key pictures for the Stream Deck, drawn as SVG (Stream Deck accepts an SVG data URL in setImage).
// 144×144 so they stay sharp on every model. Only plain SVG (gradients, shapes, text): no filters
// or patterns, which Stream Deck's SVG renderer does not draw.

import { glyph } from "./icons.mjs";

export const COLORS = {
  bg: "#101418",
  panel: "#1c232b",
  text: "#ffffff",
  dim: "#8a96a3",
  green: "#2ecc71",
  yellow: "#f1c40f",
  orange: "#e67e22",
  red: "#e74c3c",
  blue: "#3498db",
  purple: "#a55eea",
  accent: "#2287ec",
};

/** Race flags as the keys paint them: background, and a darker shade for the blink. */
export const FLAG_COLORS = {
  green: { bg: "#12b04a", dim: "#0a5e28" },
  yellow: { bg: "#ffd400", dim: "#8a7300" },
  blue: { bg: "#1d6cf2", dim: "#0d3784" },
  red: { bg: "#e3101f", dim: "#7a0810" },
  black: { bg: "#000000", dim: "#000000" },
  white: { bg: "#f2f2f2", dim: "#9a9a9a" },
  orange: { bg: "#ff7a00", dim: "#8a4200" },
  chequered: { bg: "#ffffff", dim: "#ffffff" },
};

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Font size so `text` fits in `width` px (bold sans, ~0.6 em per character). */
export function fitSize(text, width, max) {
  const n = Math.max(1, String(text ?? "").length);
  return Math.max(12, Math.min(max, Math.floor(width / (n * 0.6))));
}

const FONT = "Segoe UI, Arial, sans-serif";

/** Text in `color`. */
function txt(x, y, s, size, color, weight = "bold") {
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="middle">${esc(s)}</text>`;
}

/** Ink on a flag: black on the light flags, white on the dark ones. */
export const FLAG_INK = { green: "#ffffff", yellow: "#000000", blue: "#ffffff", red: "#ffffff", black: "#ffffff", white: "#000000", orange: "#000000", chequered: "#ffffff" };

/** State colours that would vanish on a flag of the same colour. */
const FLAG_CLASH = {
  red: [COLORS.red, COLORS.orange],
  yellow: [COLORS.yellow, COLORS.orange],
  orange: [COLORS.orange, COLORS.yellow, COLORS.red],
  green: [COLORS.green],
  blue: [COLORS.blue, COLORS.purple],
};

function chequered(x = 0, y = 0, size = 144, n = 6) {
  const q = size / n;
  let s = `<rect x="${x}" y="${y}" width="${size}" height="${size}" fill="#ffffff"/>`;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if ((r + c) % 2 === 0) s += `<rect x="${x + c * q}" y="${y + r * q}" width="${q}" height="${q}" fill="#111"/>`;
  return s;
}

const wrap = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">${inner}</svg>`;

/** The button: a rounded square with a neon frame in the key's colour (`accent`). */
function button(flag, frame, fill = null) {
  let s = `<rect width="144" height="144" fill="#07090b"/>`;
  if (!flag && fill) {
    // A lit key (the active tab): filled in its colour.
    s += `<rect x="6" y="6" width="132" height="132" rx="20" fill="${fill}"/>`;
  } else if (!flag) {
    s += `<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#232b35"/><stop offset="1" stop-color="#0c1015"/></linearGradient></defs>`;
    s += `<rect x="6" y="6" width="132" height="132" rx="20" fill="url(#bg)"/>`;
  } else if (flag.color === "chequered") {
    s += `<clipPath id="k"><rect x="6" y="6" width="132" height="132" rx="20"/></clipPath><g clip-path="url(#k)">${chequered(6, 6, 132, 6)}<rect x="6" y="6" width="132" height="132" fill="#000" opacity="0.62"/></g>`;
  } else {
    s += `<rect x="6" y="6" width="132" height="132" rx="20" fill="${(FLAG_COLORS[flag.color] ?? FLAG_COLORS.yellow).bg}"/>`;
  }
  // The neon frame: a soft wide stroke under a sharp one.
  s += `<rect x="6" y="6" width="132" height="132" rx="20" fill="none" stroke="${frame}" stroke-width="9" opacity="0.28"/>`;
  s += `<rect x="6" y="6" width="132" height="132" rx="20" fill="none" stroke="${frame}" stroke-width="4"/>`;
  return s;
}

/**
 * One key. `face`:
 *   accent  colour of the key's frame (its kind of action)
 *   label   small text at the top ("COMBUST.")
 *   value   the big text ("12,4"); `sub` small text under it ("vueltas")
 *   color   colour of the value (its state: red = not enough fuel)
 *   icon    a glyph (lib/icons.mjs) above `lines` (button keys)
 *   cells   instead of value: four wheel cells [{ text, color }] FL, FR, RL, RR
 *   lines   instead of value: up to three rows [{ text, color }]
 *   bigSub  draw `sub` short and large under the value (`subColor` its colour)
 *   border  frame colour that wins over `accent` (held button, active toggle, penalty)
 *   more    a «›» in the corner: the key opens a page (BOXES and COCHE menus)
 *   alert   a warning colour: the frame takes it and, while `alertOn`, the key glows in it (blink)
 * `flag` = { color }: the whole key lit in a race flag's colour. Nothing is lost: the text turns
 * black or white to read on it, and the state colour of the value moves to the frame.
 */
export function keySvg(face, flag = null) {
  const ink = flag ? FLAG_INK[flag.color] ?? "#000" : null;
  const accent = face.accent ?? COLORS.dim;
  const stateColor = face.color && face.color !== COLORS.text && face.color !== COLORS.dim ? face.color : null;
  // On a flag the value's state colour moves to the frame; if the flag is that colour, the frame
  // turns the flag's ink so the warning still shows.
  const clash = flag && stateColor && (FLAG_CLASH[flag.color] ?? []).includes(stateColor);
  const frame = face.alert ?? face.border ?? (flag && stateColor ? (clash ? FLAG_INK[flag.color] : stateColor) : accent);
  const dimInk = ink ?? COLORS.dim;
  let body = button(flag, frame, face.fill);
  if (face.alert && face.alertOn) {
    body += `<rect x="6" y="6" width="132" height="132" rx="20" fill="${face.alert}" opacity="0.38"/>`;
    body += `<rect x="6" y="6" width="132" height="132" rx="20" fill="none" stroke="${face.alert}" stroke-width="10"/>`;
  }
  if (face.more) body += `<path d="M118 14l9 9-9 9" fill="none" stroke="${ink ?? COLORS.text}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.85"/>`;
  const ink2 = face.fill ? "#ffffff" : null;
  if (face.label && face.badge) {
    // Small icon, then the label beside it.
    body += glyph(face.badge, 16, 15, 22, ink ?? ink2 ?? face.accent ?? COLORS.dim, 2.2);
    body += `<text x="42" y="32" font-family="${FONT}" font-size="${fitSize(face.label, face.more ? 70 : 88, 16)}" font-weight="bold" fill="${dimInk}">${esc(face.label)}</text>`;
  } else if (face.label) body += txt(face.more ? 64 : 72, 32, face.label, fitSize(face.label, face.more ? 92 : 112, 17), dimInk);

  if (Array.isArray(face.cells) && face.cells.length === 4) {
    const pos = [
      [14, 40],
      [74, 40],
      [14, 88],
      [74, 88],
    ];
    face.cells.forEach((c, i) => {
      const [x, y] = pos[i];
      body += `<rect x="${x}" y="${y}" width="56" height="44" rx="9" fill="${c.color ?? COLORS.panel}"${flag ? ` stroke="${ink}" stroke-width="3"` : ""}/>`;
      body += txt(x + 28, y + 31, c.text, fitSize(c.text, 52, 24), c.ink ?? "#0b0e11");
    });
  } else if (face.icon && face.value != null) {
    // Icon above a value (electronics, pit menu): the value reads first.
    body += glyph(face.icon, 50, 16, 44, ink ?? ink2 ?? "#ffffff", 2);
    const value = String(face.value);
    body += txt(72, 100, value, fitSize(value, 116, 40), ink ?? ink2 ?? face.color ?? COLORS.text);
    if (face.sub) body += txt(72, 124, face.sub, fitSize(face.sub, 112, 17), ink ?? (ink2 ? "#dbe9ff" : COLORS.dim));
  } else if (face.icon) {
    const rows = (face.lines ?? []).slice(0, 2);
    const iconSize = rows.length > 1 ? 46 : 54;
    const top = face.label ? 38 : rows.length > 1 ? 18 : 22;
    body += glyph(face.icon, 72 - iconSize / 2, top, iconSize, ink ?? "#ffffff", 1.9);
    const y0 = top + iconSize + (rows.length > 1 ? 21 : 27);
    rows.forEach((r, i) => {
      body += txt(72, y0 + i * 21, r.text, fitSize(r.text, 116, rows.length > 1 ? 19 : 23), ink ?? r.color ?? COLORS.text);
    });
  } else if (Array.isArray(face.lines) && !face.lines.length && face.value == null) {
    // An empty key: just the button.
  } else if (Array.isArray(face.lines) && face.lines.length) {
    const rows = face.lines.slice(0, 3);
    const top = face.label && rows.length === 2 ? 72 : rows.length === 3 ? 62 : 76;
    rows.forEach((r, i) => {
      body += txt(72, top + i * 32, r.text, fitSize(r.text, 116, 27), ink ?? r.color ?? COLORS.text);
    });
  } else if (face.bigSub && face.sub) {
    // Short second line drawn large (rivals' trend, refuel laps): readable at a glance.
    const value = String(face.value ?? "—");
    body += txt(72, 84, value, fitSize(value, 118, 42), ink ?? face.color ?? COLORS.text);
    body += txt(72, 124, face.sub, fitSize(face.sub, 116, 28), ink ?? face.subColor ?? COLORS.text);
  } else {
    const value = String(face.value ?? "—");
    const size = fitSize(value, 118, face.sub ? 44 : 50);
    const y = face.sub ? 88 : 96;
    body += txt(72, y, value, size, ink ?? face.color ?? COLORS.text);
    if (face.sub) body += txt(72, 118, face.sub, fitSize(face.sub, 112, 17), dimInk, "normal");
  }
  return wrap(body);
}

/** One light of the start gantry: "off", "red" or "green", with its glow. */
export function lightSvg(state) {
  const on = state === "red" ? ["#ff6a6a", "#e3101f", "#5a0006"] : state === "green" ? ["#8dffb0", "#16c454", "#04411a"] : null;
  let s = `<rect width="144" height="144" fill="#050607"/>`;
  if (on) {
    s += `<defs><radialGradient id="g" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="${on[1]}" stop-opacity="0.75"/><stop offset="1" stop-color="${on[1]}" stop-opacity="0"/></radialGradient>`;
    s += `<radialGradient id="l" cx="0.42" cy="0.38" r="0.62"><stop offset="0" stop-color="${on[0]}"/><stop offset="0.55" stop-color="${on[1]}"/><stop offset="1" stop-color="${on[2]}"/></radialGradient></defs>`;
    s += `<circle cx="72" cy="72" r="70" fill="url(#g)"/><circle cx="72" cy="72" r="44" fill="url(#l)"/>`;
  } else {
    s += `<circle cx="72" cy="72" r="44" fill="#14080a" stroke="#2b1316" stroke-width="3"/>`;
  }
  s += `<circle cx="72" cy="72" r="47" fill="none" stroke="#1d1f22" stroke-width="5"/>`;
  return wrap(s);
}

/** Linear 0..1 of `t` between `a` and `b`. */
const ramp = (t, a, b) => Math.max(0, Math.min(1, (t - a) / (b - a)));

export const GREEN_MS = 2600;

/**
 * Green flag: a green burst from the middle of the deck, «VERDE» across the middle row
 * (one letter a key when it fits), then back to the keys' faces. null once over.
 */
export function greenSvg(t, col, row, cols, rows, word = "VERDE") {
  if (t >= GREEN_MS) return null;
  const cx = (cols - 1) / 2;
  const cy = (rows - 1) / 2;
  const dist = Math.hypot(col - cx, row - cy) / Math.max(1, Math.hypot(cx, cy));
  const lit = t > dist * 450;
  if (!lit) return wrap(`<rect width="144" height="144" fill="#050607"/>`);
  const out = ramp(t, GREEN_MS - 500, GREEN_MS);
  const flash = t < dist * 450 + 160;
  let s = `<rect width="144" height="144" fill="${flash ? "#b8ffcf" : "#12b04a"}"/>`;
  if (row === Math.floor(rows / 2) && word.length <= cols) {
    const first = Math.floor((cols - word.length) / 2);
    const ch = word[col - first];
    if (ch) s += `<text x="72" y="104" font-family="${FONT}" font-size="96" font-weight="900" fill="#ffffff" stroke="#053d19" stroke-width="5" text-anchor="middle">${ch}</text>`;
  }
  if (out > 0) s += `<rect width="144" height="144" fill="#050607" opacity="${out.toFixed(2)}"/>`;
  return wrap(s);
}

export function svgDataUrl(svg) {
  return `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;
}

/** Background of a bar key: dark, or the flag lighting the deck. */
function barBg(flag) {
  if (!flag) return `<rect width="144" height="144" fill="#07090b"/>`;
  if (flag.color === "chequered") return `${chequered()}<rect width="144" height="144" fill="#000" opacity="0.62"/>`;
  return `<rect width="144" height="144" fill="${(FLAG_COLORS[flag.color] ?? FLAG_COLORS.yellow).bg}"/>`;
}

/**
 * One segment of the delta bar: `fraction` 0..1 filled in `color`, growing from the edge next to
 * the middle of the bar (`from` "left" or "right").
 */
export function segmentSvg(fraction, color, from, flag = null) {
  const f = Math.max(0, Math.min(1, fraction));
  let s = barBg(flag);
  s += `<rect x="10" y="44" width="124" height="56" rx="12" fill="#11161c" stroke="#1f2730" stroke-width="3"/>`;
  if (f > 0) {
    const w = Math.max(6, Math.round(118 * f));
    const x = from === "left" ? 13 : 131 - w;
    s += `<rect x="${x - 3}" y="40" width="${w + 6}" height="64" rx="14" fill="${color}" opacity="0.28"/>`;
    s += `<rect x="${x}" y="47" width="${w}" height="50" rx="9" fill="${color}"/>`;
    s += `<rect x="${x}" y="49" width="${w}" height="10" rx="5" fill="#ffffff" opacity="0.25"/>`;
  }
  return wrap(s);
}

/** One shift light: lit in `color` (or dark), with the gear on it when `gear` is given. */
export function shiftSvg(color, gear = null, flag = null) {
  let s = barBg(flag);
  if (color) {
    s += `<circle cx="72" cy="72" r="66" fill="${color}" opacity="0.22"/><circle cx="72" cy="72" r="48" fill="${color}"/><circle cx="58" cy="56" r="15" fill="#ffffff" opacity="0.3"/>`;
  } else {
    s += `<circle cx="72" cy="72" r="48" fill="#10151b" stroke="#1d252e" stroke-width="3"/>`;
  }
  if (gear != null) {
    s += `<text x="72" y="99" font-family="${FONT}" font-size="76" font-weight="900" fill="#000" stroke="#000" stroke-width="10" opacity="0.6" text-anchor="middle">${esc(gear)}</text>`;
    s += `<text x="72" y="99" font-family="${FONT}" font-size="76" font-weight="900" fill="#ffffff" text-anchor="middle">${esc(gear)}</text>`;
  }
  return wrap(s);
}

/**
 * A key of the race page's top row: the RPM light fills its background (`led`, null = off) and the
 * delta bar sits on top, on its own dark track; the middle key carries the delta number.
 */
export function raceBarSvg(piece, flag = null) {
  let s = barBg(flag);
  if (piece.led) s += `<rect x="4" y="4" width="136" height="136" rx="20" fill="${piece.led}"/><rect x="4" y="4" width="136" height="40" rx="20" fill="#ffffff" opacity="0.18"/>`;
  else s += `<rect x="4" y="4" width="136" height="136" rx="20" fill="#0d1116" stroke="#1b232c" stroke-width="3"/>`;
  if (piece.kind === "face") {
    const f = piece.face;
    s += `<rect x="16" y="16" width="112" height="112" rx="16" fill="#07090b" opacity="0.88"/>`;
    s += txt(72, 40, f.label ?? "DELTA", 17, COLORS.dim);
    const v = String(f.value ?? "—");
    s += txt(72, 86, v, fitSize(v, 104, 38), f.color ?? COLORS.text);
    if (f.sub) s += txt(72, 113, f.sub, fitSize(f.sub, 100, 16), COLORS.dim, "normal");
    return wrap(s);
  }
  s += `<rect x="12" y="46" width="120" height="52" rx="12" fill="#07090b" opacity="0.88"/>`;
  const fr = Math.max(0, Math.min(1, piece.fraction));
  if (fr > 0) {
    const w = Math.max(6, Math.round(112 * fr));
    const x = piece.from === "left" ? 16 : 128 - w;
    s += `<rect x="${x}" y="50" width="${w}" height="44" rx="9" fill="${piece.color}"/><rect x="${x}" y="52" width="${w}" height="9" rx="4" fill="#ffffff" opacity="0.25"/>`;
  }
  return wrap(s);
}
