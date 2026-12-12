import type { Units } from "./config.svelte";
import type { Penalty, Vehicle } from "./types";

/** WebKitGTK can expose POSIX locales such as C.UTF-8, which Intl rejects. */
export function dateLocale(languages: readonly string[]): string {
  for (const language of languages) {
    try {
      const locale = Intl.getCanonicalLocales(language.split(".")[0].replaceAll("_", "-"))[0];
      if (locale && Intl.DateTimeFormat.supportedLocalesOf(locale).length) return locale;
    } catch {
      // Try the next browser preference before falling back to English.
    }
  }
  return "en-US";
}

export const locale = dateLocale(globalThis.navigator?.languages ?? []);

/** 83.456 -> "1:23.456". Non-positive values render as placeholder. */
export function lapTime(s: number | null | undefined, digits = 3): string {
  if (s == null || !isFinite(s) || s <= 0) return "-:--.---";
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const sec = rest.toFixed(digits).padStart(digits + 3, "0");
  return m > 0 ? `${m}:${sec}` : rest.toFixed(digits);
}

export function sectorTime(s: number | null | undefined): string {
  if (s == null || !isFinite(s) || s <= 0) return "--.---";
  return lapTime(s);
}

/** Signed delta, e.g. "+0.231" / "-1.04". */
export function delta(s: number | null | undefined, digits = 3): string {
  if (s == null || !isFinite(s)) return "--";
  const sign = s > 0 ? "+" : s < 0 ? "−" : "±";
  return sign + Math.abs(s).toFixed(digits);
}

/** Session clock: 3725 -> "1:02:05". */
export function clock(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

/** Seconds since midnight -> "14:05". */
export function timeOfDay(s: number): string {
  const t = ((s % 86400) + 86400) % 86400;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function gap(s: number, laps = 0): string {
  if (laps > 0) return `+${laps}L`;
  if (!isFinite(s) || s <= 0) return "--";
  return s >= 60 ? `+${lapTime(s, 1)}` : `+${s.toFixed(1)}`;
}

export function speed(ms: number, units: Units): number {
  return units === "imperial" ? ms * 2.236936 : ms * 3.6;
}
export const speedUnit = (u: Units) => (u === "imperial" ? "mph" : "km/h");

export function temp(c: number, units: Units): number {
  return units === "imperial" ? c * 1.8 + 32 : c;
}
export const tempUnit = (u: Units) => (u === "imperial" ? "°F" : "°C");

export function pressure(kpa: number, units: Units): number {
  return units === "imperial" ? kpa * 0.1450377 : kpa;
}
export const pressureUnit = (u: Units) => (u === "imperial" ? "psi" : "kPa");

export function fuel(l: number, units: Units): number {
  return units === "imperial" ? l * 0.264172 : l;
}
export const fuelUnit = (u: Units) => (u === "imperial" ? "gal" : "L");

/** Virtual energy arrives as a 0..1 fraction; show as percent. */
export function vePct(v: number): number {
  return v <= 1.0001 ? v * 100 : v;
}

export function sessionLabel(kind: string): string {
  return (
    {
      testDay: "Test",
      practice: "Práctica",
      qualifying: "Clasificación",
      warmup: "Warmup",
      race: "Carrera",
    } as Record<string, string>
  )[kind] ?? "Sesión";
}

/** Comprueba si un vehículo pertenece a un compañero de equipo según la lista separada por comas. */
export function isTeammate(v: Vehicle, list: string | undefined): boolean {
  if (!list || v.isPlayer) return false;
  const tokens = list
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return false;
  const haystack = `${v.driver} ${v.team} ${v.vehicle}`.toLowerCase();
  return tokens.some((t) => haystack.includes(t));
}

export function dateTime(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleString(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Short driver label: "Jan Kowalski" -> "J. Kowalski". */
export function shortName(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2 || parts[0].endsWith(".")) return name;
  return `${parts[0][0]}. ${parts.slice(1).join(" ")}`;
}

/** Stable colour per class (LMU names vary between "Hyper", "Hypercar", "LMGT3" ...). */
export function classColor(cls: string): string {
  const c = cls.toLowerCase();
  if (c.includes("hyper") || c.includes("lmh") || c.includes("lmdh")) return "#e5484d";
  if (c.includes("lmp2")) return "#3e8ef7";
  if (c.includes("lmp3")) return "#a15ef0";
  if (c.includes("gte")) return "#30a46c";
  if (c.includes("gt3")) return "#f2a33a";
  return "#8b8d98";
}

/** LMU's penalty reasons in Spanish ("Speeding In Pitlane" → "exceso de velocidad en el pit lane"). */
export function penaltyReasonEs(reason: string): string {
  const r = reason.trim().toLowerCase();
  const known: Record<string, string> = {
    "speeding in pitlane": "exceso de velocidad en el pit lane",
    speeding: "exceso de velocidad",
    "track limits": "límites de pista",
    "illegal pass": "adelantamiento ilegal",
    "exiting pits under red": "salir de boxes en rojo",
    "ignored blue flags": "ignorar banderas azules",
    "ignoring blue flags": "ignorar banderas azules",
    "passing under yellow": "adelantar con amarilla",
    "passing on formation lap": "adelantar en la vuelta de formación",
    "pit entry line crossing": "pisar la línea de entrada a boxes",
    "pit exit line crossing": "pisar la línea de salida de boxes",
    "crossing pit lane line": "pisar la línea del pit lane",
    "false start": "salida anticipada",
    "jump start": "salida anticipada",
    "avoidable contact": "contacto evitable",
    "unsafe release": "salida insegura de boxes",
    "speeding under full course yellow": "exceso de velocidad con full course yellow",
    "fcy speeding": "exceso de velocidad con full course yellow",
  };
  return known[r] ?? reason.trim();
}

/** "un drive-through", "un stop and go de 10 segundos", "20 segundos de penalización". */
export function penaltyKindEs(kind: string, seconds: number): string {
  if (kind === "driveThrough") return "un drive-through";
  if (kind === "stopGo") return `un stop and go${seconds > 0 ? ` de ${Math.round(seconds)} segundos` : ""}`;
  if (kind === "timePenalty") return `${Math.round(seconds)} segundos de penalización`;
  return "una sanción";
}

/** Short badge text for a car's next penalty: "S/G 10s", "DT", "PEN"; "+1" when more are waiting. */
export function penaltyBadge(v: Vehicle): string {
  const p = v.penalties[0];
  const head = !p
    ? "PEN"
    : p.kind === "stopGo"
      ? `S/G${p.seconds > 0 ? ` ${p.seconds}s` : ""}`
      : p.kind === "driveThrough"
        ? "DT"
        : p.kind === "timePenalty"
          ? `+${p.seconds}s`
          : "PEN";
  return v.numPenalties > 1 ? `${head} +${v.numPenalties - 1}` : head;
}

/** Full description of one penalty, e.g. "Stop/Go 10s: Speeding In Pitlane". */
export function penaltyText(p: Penalty): string {
  const kind =
    p.kind === "stopGo"
      ? `Stop & Go${p.seconds > 0 ? ` ${p.seconds}s` : ""}`
      : p.kind === "driveThrough"
        ? "Drive-through"
        : p.kind === "timePenalty"
          ? `+${p.seconds} s`
          : "Sanción";
  return p.reason ? `${kind}: ${penaltyReasonEs(p.reason)}` : kind;
}

/** Tooltip listing every unserved penalty, oldest first. */
export function penaltyTitle(v: Vehicle): string {
  const lines = v.penalties.map(penaltyText);
  const unknown = v.numPenalties - lines.length;
  if (unknown > 0) lines.push(`${unknown} unserved ${unknown === 1 ? "penalty" : "penalties"}${lines.length ? " (details unknown)" : ""}`);
  return lines.join("\n");
}
