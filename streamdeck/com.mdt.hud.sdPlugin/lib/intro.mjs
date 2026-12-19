// Start sequences (MDT comes online, or «Ver efecto» in the inspector), in MDT blue. The driver
// picks one (global setting «intro»). Each `frame(t, col, row, cols, rows, logo)` gives the SVG of
// one key `t` ms in, or null once that key shows its own face again. `logo(row, col)` is the PNG
// data URL of the bull tile for that key (imgs/logo, built by streamdeck/build_assets.py).

export const BLUE = "#2287ec";
const LIGHT = "#8fc8ff";
const FONT = "Segoe UI, Arial, sans-serif";

const svg = (inner) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="144" height="144" viewBox="0 0 144 144">${inner}</svg>`;
const black = `<rect width="144" height="144" fill="#05070a"/>`;
const img = (href) => (href ? `<image x="0" y="0" width="144" height="144" xlink:href="${href}"/>` : black);
const veil = (color, opacity) => (opacity > 0.005 ? `<rect width="144" height="144" fill="${color}" opacity="${Math.min(1, opacity).toFixed(2)}"/>` : "");
const ramp = (t, a, b) => Math.max(0, Math.min(1, (t - a) / (b - a)));
/** Same pseudo-random 0..1 for a key every time. */
const hash = (c, r) => {
  const x = Math.sin(c * 12.9898 + r * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

function checker(col, row, shade) {
  // Squares aligned across the deck (4 per key), so the flag reads as one cloth.
  let s = `<rect width="144" height="144" fill="#f4f6f8"/>`;
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) if ((col * 4 + c + row * 4 + r) % 2 === 0) s += `<rect x="${c * 36}" y="${r * 36}" width="36" height="36" fill="#0b0d10"/>`;
  return s + veil("#000", shade);
}

export const INTROS = {
  toro: {
    name: "Toro MDT (barrido azul y brillo)",
    ms: 2900,
    frame(t, col, row, cols, rows, logo) {
      const reveal = 2150 + col * 140;
      if (t >= reveal + 90) return null;
      if (t >= reveal) return svg(`${black}${veil(BLUE, 0.9)}`);
      // A blue scanner uncovers the bull from left to right…
      const s = (t / 1100) * (cols + 0.6) - 0.3;
      const d = s - col;
      if (d < -0.5) return svg(black);
      let out = img(logo(row, col));
      if (d < 0.5) out += veil(BLUE, 0.75 * (1 - Math.abs(d) * 2)) + `<rect x="${Math.round(72 + d * 144 - 3)}" y="0" width="6" height="144" fill="${LIGHT}"/>`;
      // …then a shine crosses it diagonally.
      const u = ((t - 1250) / 750) * (cols + rows + 1) - 1;
      const k = Math.max(0, 1 - Math.abs(u - (col + row * 0.7)) * 1.4);
      if (k > 0) out += veil("#ffffff", 0.32 * k);
      return svg(out);
    },
  },
  dash: {
    name: "Test de encendido (luces como un salpicadero)",
    ms: 2400,
    frame(t, col, row, cols, rows, logo) {
      const back = 1350 + hash(col, row) * 700;
      if (t >= back + 110) return null;
      if (t >= back) return svg(`${black}<rect x="5" y="5" width="134" height="134" rx="18" fill="none" stroke="${BLUE}" stroke-width="6"/>`);
      if (t < 950) {
        // The shift lights sweep up and back down, every row together.
        const level = t < 475 ? (t / 475) * cols : ((950 - t) / 475) * cols;
        const lit = col < level;
        const colors = ["#22c55e", "#22c55e", "#facc15", "#ef4444", BLUE];
        const c = colors[Math.min(colors.length - 1, Math.floor((col * colors.length) / cols))];
        return svg(
          black +
            (lit
              ? `<circle cx="72" cy="72" r="66" fill="${c}" opacity="0.25"/><circle cx="72" cy="72" r="40" fill="${c}"/><circle cx="60" cy="58" r="12" fill="#ffffff" opacity="0.35"/>`
              : `<circle cx="72" cy="72" r="40" fill="#11161c" stroke="#1d252e" stroke-width="3"/>`),
        );
      }
      // Self-test flash, then the bull in the middle key.
      const flash = 1 - ramp(t, 950, 1250);
      const mid = col === Math.floor(cols / 2) && row === Math.floor(rows / 2);
      return svg((mid ? img(logo("key")) : black) + veil(LIGHT, flash * 0.9));
    },
  },
  bandera: {
    name: "Bandera a cuadros ondeando",
    ms: 2700,
    frame(t, col, row, cols) {
      const reveal = 1900 + (cols - 1 - col) * 150;
      if (t >= reveal + 80) return null;
      if (t >= reveal) return svg(`${black}${veil(BLUE, 0.85)}`);
      const wave = 0.5 + 0.5 * Math.sin(2 * Math.PI * (col * 0.32 + row * 0.12 - t / 650));
      const fadeIn = ramp(t, 0, 350);
      return svg(checker(col, row, 0.55 * (1 - wave)) + veil(BLUE, 0.12) + veil("#000", 1 - fadeIn));
    },
  },
  letras: {
    name: "Letras MDT entre cuadros",
    ms: 2600,
    frame(t, col, row, cols, rows) {
      const reveal = 1900 + (col / Math.max(1, cols - 1)) * 500;
      if (t >= reveal + 100) return null;
      if (t >= reveal) return svg(`${black}${veil("#ffffff", 0.9)}`);
      if (t < 850) {
        const diag = (col + row) / Math.max(1, cols + rows - 2);
        const k = Math.max(0, 1 - Math.abs(t / 850 - diag) * 3.2);
        return svg(`${black}<defs><radialGradient id="s"><stop offset="0" stop-color="${LIGHT}" stop-opacity="${(0.95 * k).toFixed(2)}"/><stop offset="1" stop-color="${BLUE}" stop-opacity="0"/></radialGradient></defs><rect width="144" height="144" fill="url(#s)"/>`);
      }
      const mid = Math.floor(rows / 2);
      const fade = ramp(t, 850, 1200);
      if (row !== mid) {
        const show = ramp(t, 900 + col * 70, 1100 + col * 70);
        return svg(black + `<g opacity="${show.toFixed(2)}">${checker(col, row, 0.45)}</g>`);
      }
      const center = Math.floor(cols / 2);
      const letter = { [center - 1]: "M", [center]: "D", [center + 1]: "T" }[col];
      if (!letter) return svg(`${black}<rect x="0" y="66" width="144" height="12" fill="${BLUE}" opacity="${fade.toFixed(2)}"/>`);
      const ink = letter === "D" ? "#ffffff" : BLUE;
      return svg(
        `${black}<g opacity="${fade.toFixed(2)}"><rect x="0" y="128" width="144" height="16" fill="${BLUE}"/>` +
          `<text x="72" y="112" font-family="${FONT}" font-size="118" font-weight="900" fill="${ink}" text-anchor="middle">${letter}</text></g>`,
      );
    },
  },
  pulso: {
    name: "Pulso azul (corta y discreta)",
    ms: 1400,
    frame(t, col, row, cols, rows) {
      const cx = (cols - 1) / 2;
      const cy = (rows - 1) / 2;
      const d = Math.hypot(col - cx, (row - cy) * 1.2);
      const front = (t / 700) * (Math.hypot(cx, cy * 1.2) + 1);
      if (t > 750 + d * 120) return null;
      const k = Math.max(0, 1 - Math.abs(front - d) * 1.3);
      return svg(black + veil(BLUE, 0.95 * k) + (k > 0.6 ? `<rect x="5" y="5" width="134" height="134" rx="18" fill="none" stroke="${LIGHT}" stroke-width="5"/>` : ""));
    },
  },
  ninguna: {
    name: "Sin animación",
    ms: 0,
    frame: () => null,
  },
};

export const DEFAULT_INTRO = "toro";

/** Page change: the new page arrives column by column with a thin blue flash. */
export const PAGE_WIPE_MS = 380;
export function pageWipe(t, col) {
  const at = col * 55;
  if (t < at) return "old";
  if (t < at + 70) return svg(`${black}<rect x="0" y="0" width="8" height="144" fill="${BLUE}"/>${veil(BLUE, 0.35)}`);
  return null;
}
