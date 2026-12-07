// Spoken orders for the car's electronics: "pon el TC en 5", "sube el mapa de motor",
// "reparto de frenos a 54", "baja dos la regeneración". Pure parsing; electronics.svelte.ts acts.

import { normalizePitText } from "./pitVoice";

export type ElecId = "tc" | "tcCut" | "tcSlip" | "abs" | "motorMap" | "regen" | "bias" | "migration" | "arbF" | "arbR" | "engineBrake";

export interface ElecOrder {
  id: ElecId;
  /** Absolute value wanted (TC 5, bias 54.5 % front), or… */
  target?: number;
  /** …presses up (+) or down (−). */
  delta?: number;
}

/** Spoken names, most specific first ("freno motor" before "frenos", "tc slip" before "tc"). */
const NAMES: [ElecId, RegExp][] = [
  ["engineBrake", /\b(freno motor|freno de motor|engine brake)\b/],
  ["migration", /\bmigracion\b/],
  ["bias", /\b(reparto|bias|balance)\b/],
  ["tcSlip", /\b(tc slip|slip|deslizamiento)\b/],
  ["tcCut", /\b(tc2|tc cut|corte|power cut)\b/],
  ["tc", /\b(tc|control de traccion|traccion)\b/],
  ["abs", /\b(abs|antibloqueo)\b/],
  ["motorMap", /\b(mapa|map|mapping)\b/],
  ["regen", /\b(regen\w*)\b/],
  ["arbF", /\b(barra|estabilizadora|arb)\b.*\bdelanter|\bdelanter\w*\b.*\b(barra|estabilizadora|arb)\b/],
  ["arbR", /\b(barra|estabilizadora|arb)\b.*\btraser|\btraser\w*\b.*\b(barra|estabilizadora|arb)\b/],
];

const QUESTION = /^(cuant[oa]s?|cuando|como|que|quien|donde|por que|cual)\b/;
const UP = /\b(sub\w*|aument\w*|increment\w*|mas|pon\w* mas|adelante|delante)\b/;
const DOWN = /\b(baj\w*|reduc\w*|disminu\w*|menos|quita\w*|atras|detras)\b/;

/** Words a phrase must have to be an electronics order (so remarks and questions pass by). */
export function looksLikeElecCommand(raw: string): boolean {
  const t = prepare(raw);
  return !!t && !QUESTION.test(t) && NAMES.some(([, re]) => re.test(t));
}

function prepare(raw: string): string {
  return normalizePitText(raw)
    .replace(/\btc 2\b(?=\s+(a|al|en|sube|baja|mas|menos)\b)/g, "tc2")
    .replace(/\bt c\b/g, "tc");
}

/** Parses an electronics order, or returns null when the phrase is not one. */
export function parseElecCommand(raw: string): ElecOrder | null {
  if (!looksLikeElecCommand(raw)) return null;
  const t = prepare(raw);
  const id = NAMES.find(([, re]) => re.test(t))![0];
  // The number that goes with the order, ignoring the "2" of "tc2".
  const nums = [...t.replace(/\btc2\b/g, "tc").matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  const n = nums.length ? nums[nums.length - 1] : null;

  if (/\b(maximo|tope|al max)\b/.test(t)) return { id, delta: 40 };
  if (/\b(minimo|apaga\w*|desactiva\w*|off)\b/.test(t) || (/\bquita\w*\b/.test(t) && n == null)) return { id, target: 0 };
  const up = UP.test(t);
  const down = DOWN.test(t);
  if (up !== down) {
    // "sube el TC" / "baja dos el mapa" / "reparto más adelante"; "sube el TC a 6" is absolute.
    if (n != null && /\b(a|al|en|hasta)\s+(el\s+)?\d/.test(t)) return { id, target: n };
    return { id, delta: (up ? 1 : -1) * (n != null && n <= 10 ? n : 1) };
  }
  if (n != null) return { id, target: n };
  return null;
}

export const ELEC_LABELS: Record<ElecId, string> = {
  tc: "TC",
  tcCut: "TC corte",
  tcSlip: "TC slip",
  abs: "ABS",
  motorMap: "mapa de motor",
  regen: "regeneración",
  bias: "reparto de frenada",
  migration: "migración de frenada",
  arbF: "barra delantera",
  arbR: "barra trasera",
  engineBrake: "freno motor",
};
