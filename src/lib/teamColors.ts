// Broadcast colours for driver cards: a gradient per manufacturer, and per team where the car runs
// a livery of its own (a yellow Ferrari, a pink Iron Dames car). Colours only, no team artwork.

export interface TeamTheme {
  /** Gradient start (left) and end (right). */
  from: string;
  to: string;
  /** Thin stripe / highlight colour. */
  accent: string;
}

/** Livery-specific teams first: matched on "team car-name #number". */
const TEAMS: { match: RegExp; theme: TeamTheme }[] = [
  { match: /iron dames|iron lynx.*#?85/i, theme: { from: "#ff4fa3", to: "#9c1460", accent: "#ffd1e8" } },
  { match: /af corse.*#?83\b|#?83\b.*af corse/i, theme: { from: "#f5c400", to: "#b38600", accent: "#d40000" } },
  { match: /jota/i, theme: { from: "#f2c200", to: "#1a1a1a", accent: "#f2c200" } },
  { match: /manthey/i, theme: { from: "#7b2cbf", to: "#2b0b4f", accent: "#c6ff00" } },
  { match: /heart of racing/i, theme: { from: "#0a6b4f", to: "#0b2b23", accent: "#cedc00" } },
  { match: /united autosports/i, theme: { from: "#ff7a00", to: "#0c2340", accent: "#ff7a00" } },
  { match: /\bwrt\b/i, theme: { from: "#1c69d4", to: "#0b1f3f", accent: "#e22718" } },
  { match: /tf sport/i, theme: { from: "#f2c300", to: "#1c1c1c", accent: "#f2c300" } },
];

/** Manufacturer colours (matched on car model / entry). */
const BRANDS: { match: RegExp; theme: TeamTheme }[] = [
  { match: /ferrari/i, theme: { from: "#e10600", to: "#7d0000", accent: "#ffcf00" } },
  { match: /toyota|gr010|tr010/i, theme: { from: "#e60012", to: "#1b1b1b", accent: "#ffffff" } },
  { match: /porsche/i, theme: { from: "#d5001c", to: "#151515", accent: "#ffffff" } },
  { match: /peugeot|9x8/i, theme: { from: "#3a4048", to: "#121417", accent: "#c6ff00" } },
  { match: /cadillac/i, theme: { from: "#1d2a44", to: "#0a0f1a", accent: "#c9a227" } },
  { match: /bmw/i, theme: { from: "#1c69d4", to: "#0a1e3d", accent: "#e22718" } },
  { match: /alpine|a424/i, theme: { from: "#0a6cff", to: "#d6137a", accent: "#ffffff" } },
  { match: /aston/i, theme: { from: "#00665e", to: "#00241f", accent: "#cedc00" } },
  { match: /lamborghini|huracan|sc63/i, theme: { from: "#d8a800", to: "#2a2a2a", accent: "#ffffff" } },
  { match: /corvette|chevrolet/i, theme: { from: "#e3b400", to: "#5c4400", accent: "#ffffff" } },
  { match: /mustang|ford/i, theme: { from: "#1f4ea8", to: "#0a1b3a", accent: "#ffffff" } },
  { match: /mclaren/i, theme: { from: "#ff8000", to: "#8a3a00", accent: "#47c7fc" } },
  { match: /mercedes|amg/i, theme: { from: "#00a19b", to: "#0d1615", accent: "#ffffff" } },
  { match: /lexus|rc ?f/i, theme: { from: "#4a4a4a", to: "#0f0f0f", accent: "#e8e8e8" } },
  { match: /genesis|gmr/i, theme: { from: "#2b2b2b", to: "#0d0d0d", accent: "#c3a36b" } },
  { match: /isotta/i, theme: { from: "#8a0f24", to: "#2a050c", accent: "#e8c07a" } },
  { match: /glickenhaus|scg/i, theme: { from: "#c8102e", to: "#2a0a0f", accent: "#ffffff" } },
  { match: /vanwall/i, theme: { from: "#0b6b3a", to: "#062a17", accent: "#f2f2f2" } },
  { match: /audi/i, theme: { from: "#bb0a30", to: "#1a1a1a", accent: "#ffffff" } },
  { match: /honda|acura|nsx/i, theme: { from: "#cc0000", to: "#1a1a1a", accent: "#ffffff" } },
  { match: /nissan/i, theme: { from: "#c3002f", to: "#1a1a1a", accent: "#ffffff" } },
];

const darken = (hex: string, f: number) => {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => Math.round(x * f));
  return `#${c.map((x) => x.toString(16).padStart(2, "0")).join("")}`;
};

/** Card colours for a car: its team's livery, else its make, else its class colour. */
export function teamTheme(car: { team?: string; vehicle?: string; model?: string; number?: string }, classHex: string): TeamTheme {
  const id = `${car.team ?? ""} ${car.vehicle ?? ""} #${car.number ?? ""}`;
  const team = TEAMS.find((t) => t.match.test(id));
  if (team) return team.theme;
  const make = BRANDS.find((b) => b.match.test(car.model ?? "")) ?? BRANDS.find((b) => b.match.test(car.vehicle ?? ""));
  if (make) return make.theme;
  return { from: classHex, to: darken(classHex, 0.3), accent: "#ffffff" };
}
