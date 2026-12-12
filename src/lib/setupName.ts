/**
 * Builds a clean, standardized MDT filename for shared LMU setups so the
 * driver's original local `.svm` filename is never leaked on Discord.
 *
 * Format: `MDT-<CAR>-<TRACK>-<DRIVER>.svm`
 * Example: `MDT-499P-MON-VAL.svm`
 */

function normalizeAsciiUpper(input: string): string {
  return (input || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
}

const CAR_RULES: Array<[RegExp, string]> = [
  [/\b499P\b/, "499P"],
  [/\b963\b/, "963"],
  [/\bGR\s*010\b/, "GR010"],
  [/\b9X8\b/, "9X8"],
  [/\bA424\b/, "A424"],
  [/\bSC\s*63\b/, "SC63"],
  [/\bV[\s-]*SERIES(?:\.?R)?\b/, "VSR"],
  [/\bM\s*HYBRID\s*V8\b/, "MHV8"],
  [/\bTIPO\s*6\b/, "TIPO6"],
  [/\bVALKYRIE\b/, "VALK"],
  [/\b007\b/, "007"],
  [/\b680\b/, "680"],
  [/\bORECA\s*07\b/, "ORECA07"],
  [/\b296\b/, "296"],
  [/\b488\b/, "488"],
  [/\b911\b.*\bRSR\b/, "911RSR"],
  [/\b911\b/, "911GT3"],
  [/\bM4\b/, "M4"],
  [/\bZ06\b/, "Z06"],
  [/\bC8\.?R\b/, "C8R"],
  [/\b720S\b/, "720S"],
  [/\bRC\s*F\b/, "RCF"],
  [/\bVANTAGE\b/, "VANT"],
  [/\bMUSTANG\b/, "MUST"],
  [/\bHURACAN\b/, "HURA"],
  [/\bAMG\b/, "AMG"],
];

const CAR_NOISE_WORDS = new Set([
  "FERRARI",
  "PORSCHE",
  "TOYOTA",
  "PEUGEOT",
  "CADILLAC",
  "ALPINE",
  "BMW",
  "LAMBORGHINI",
  "ISOTTA",
  "FRASCHINI",
  "ASTON",
  "MARTIN",
  "GLICKENHAUS",
  "SCG",
  "VANWALL",
  "VANDERVELL",
  "MCLAREN",
  "FORD",
  "CHEVROLET",
  "CORVETTE",
  "LEXUS",
  "MERCEDES",
  "LMGT3",
  "GT3",
  "GTE",
  "HYPERCAR",
  "LMP2",
  "LMH",
  "LMDH",
  "EVO",
  "HYBRID",
  "TEAM",
  "RACING",
]);

const TRACK_RULES: Array<[RegExp, string]> = [
  [/MONZA/, "MON"],
  [/LE\s*MANS|SARTHE/, "LEM"],
  [/SPA/, "SPA"],
  [/IMOLA|ENZO\s+E\s+DINO/, "IMO"],
  [/PORTIMAO|ALGARVE/, "POR"],
  [/SEBRING/, "SEB"],
  [/BAHRAIN|SAKHIR/, "BAH"],
  [/FUJI/, "FUJ"],
  [/COTA|AMERICAS|AUSTIN/, "COT"],
  [/INTERLAGOS|SAO\s*PAULO|JOSE\s*CARLOS\s*PACE/, "INT"],
  [/LUSAIL|LOSAIL|QATAR/, "QAT"],
  [/PAUL\s*RICARD|CASTELLET/, "PRI"],
  [/SILVERSTONE/, "SIL"],
  [/BARCELONA|CATALUNYA/, "BAR"],
];

const TRACK_NOISE_WORDS = new Set([
  "AUTODROMO",
  "NAZIONALE",
  "INTERNAZIONALE",
  "CIRCUIT",
  "CIRCUITO",
  "INTERNATIONAL",
  "SPEEDWAY",
  "RACEWAY",
  "PARK",
  "DE",
  "LA",
  "DI",
  "DEL",
  "OF",
  "THE",
]);

export function abbreviateCarModel(carName: string): string {
  const upper = normalizeAsciiUpper(carName);
  for (const [re, code] of CAR_RULES) {
    if (re.test(upper)) return code;
  }
  const tokens = upper
    .replace(/#\d+/g, " ")
    .replace(/\b20\d{2}\b/g, " ")
    .split(/[^A-Z0-9]+/)
    .filter((t) => t.length >= 2 && !CAR_NOISE_WORDS.has(t));

  // Prefer an alphanumeric model token containing digits (e.g. "499P", "720S", "A424").
  const withDigits = tokens.find((t) => /\d/.test(t));
  if (withDigits) return withDigits.slice(0, 7);
  if (tokens.length > 0) return tokens[0].slice(0, 5);
  return "CAR";
}

export function abbreviateTrack(trackName: string): string {
  const upper = normalizeAsciiUpper(trackName);
  for (const [re, code] of TRACK_RULES) {
    if (re.test(upper)) return code;
  }
  const tokens = upper
    .split(/[^A-Z]+/)
    .filter((t) => t.length >= 2 && !TRACK_NOISE_WORDS.has(t));
  if (tokens.length > 0) return tokens[0].slice(0, 3);
  return "TRK";
}

export function abbreviateDriver(driverName: string): string {
  // Strip clan tags like [MDT], (MDT), {MDT} and trailing numbers.
  const cleaned = normalizeAsciiUpper(driverName)
    .replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, " ")
    .trim();
  const words = cleaned
    .split(/[^A-Z]+/)
    .filter((w) => w.length >= 2 && w !== "MDT" && w !== "JR" && w !== "SR");

  if (words.length === 0) return "DRV";
  // Motorsport TLA convention: use surname (last word) when full name is provided.
  const target = words[words.length - 1];
  return target.slice(0, 3);
}

export function formatMdtSetupFilename(
  carName: string,
  trackName: string,
  driverName: string,
): string {
  const car = abbreviateCarModel(carName);
  const track = abbreviateTrack(trackName);
  const driver = abbreviateDriver(driverName);
  return `MDT-${car}-${track}-${driver}.svm`;
}
