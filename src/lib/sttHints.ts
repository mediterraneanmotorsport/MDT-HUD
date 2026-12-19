// Helps the speech recognizer (Whisper) hear racing words: the prompt it gets with each phrase
// (the words it should expect now: names, rivals near you, the answers the pit assistant waits
// for), and a fix for the tyre compounds it mishears ("mi dios" → "medios").
// Kept free of Svelte and the DOM so it can be tested on its own (tests/sttHints.test.mjs).

/** Windows hands the prompt to whisper-cli in the ANSI code page: accents arrive broken, so none. */
export function asciiFold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ñ/g, "n")
    .replace(/Ñ/g, "N")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const BASE_WORDS =
  "neumaticos, gomas, blandos, medios, duros, lluvia, gasolina, combustible, energia virtual, boxes, parada, " +
  "llena el deposito, hasta el final, presiones, frenos, aleron, danos, reparar, vuelta rapida, posicion, " +
  "lider, ritmo, sanciones, limites de pista, ponme, pon, monta, cambia";

/** What the pit assistant is waiting to hear at each step. */
const STEP_WORDS: Record<string, string> = {
  tyres: "si, no, blandos, medios, duros, lluvia, cuatro ruedas, pon medios, monta blandos",
  pressures: "no, sube, baja, un clic, dos clics, presiones igual",
  damage: "si, no, reparamos los danos, no repares",
  fuel: "llena el deposito, hasta el final, para cinco vueltas, sin anadir",
  extras: "no, nada mas, cambiar frenos, aleron, conductos, listo",
};

export interface SttContext {
  /** The engineer's name (the driver may call them by it). */
  engineer?: string;
  /** How the radio calls the driver. */
  driver?: string;
  /** Surnames of the cars around (the driver may ask about them). */
  rivals?: string[];
  /** Step of the pit assistant waiting for an answer, if one is. */
  pitStep?: string | null;
}

/** The prompt for Whisper: short (it reads ~200 tokens), ASCII, most useful words first. */
export function buildSttPrompt(ctx: SttContext): string {
  const parts: string[] = ["Radio de simracing con el ingeniero de pista."];
  const names = [ctx.engineer, ctx.driver, ...(ctx.rivals ?? [])]
    .map((n) => asciiFold(n ?? ""))
    .filter((n, i, all) => n.length >= 2 && all.indexOf(n) === i)
    .slice(0, 8);
  if (ctx.pitStep && STEP_WORDS[ctx.pitStep]) parts.push(`Respuestas: ${STEP_WORDS[ctx.pitStep]}.`);
  if (names.length) parts.push(`Nombres: ${names.join(", ")}.`);
  parts.push(`Palabras: ${BASE_WORDS}.`);
  return asciiFold(parts.join(" ")).slice(0, 600);
}

function distance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

const COMPOUNDS = ["blandos", "medios", "duros", "lluvia", "mojados", "intermedios"];

/**
 * When a compound is expected, a word (or two joined: "mi dios") one letter away from one is that
 * compound: "amor a mi dios" → "amor a medios", "blancos" → "blandos". Text in lower case, no accents.
 */
export function fixCompoundWords(q: string): string {
  const words = q.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const one = words[i];
    const two = i + 1 < words.length ? one + words[i + 1] : "";
    const near = (w: string) => w.length >= 5 && COMPOUNDS.find((c) => distance(w, c) <= 1);
    if (COMPOUNDS.includes(one)) {
      out.push(one);
    } else if (two && near(two)) {
      out.push(near(two) as string);
      i++;
    } else if (near(one)) {
      out.push(near(one) as string);
    } else {
      out.push(one);
    }
  }
  return out.join(" ");
}

/**
 * Whisper sometimes gets stuck and repeats the phrase ("Cuántas vueltas. Cuántas vueltas. …"):
 * the same sentence said again and again counts once.
 */
export function collapseRepeats(text: string): string {
  const parts = text.split(/(?<=[.!?¿¡,])\s+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return text.trim();
  const key = (s: string) => asciiFold(s.toLowerCase()).replace(/[^a-z0-9 ]+/g, "").trim();
  const out: string[] = [];
  for (const p of parts) {
    if (out.length && key(out.at(-1) as string) === key(p)) continue;
    out.push(p);
  }
  return out.join(" ");
}
