// What the engineer already told the driver, so it does not say the same data again when nothing
// changed ("energía al 3 coma 1 por ciento" twice in a row). Each message has a subject (`key`:
// a radio topic or a track call); what counts as its data are the figures and the names in it,
// so the same figures said with other words are still a repeat, and any change is news.
// Only what was really heard is remembered: a message cut before it ended can be said again.
// Kept free of Svelte and the DOM so it can be tested on its own (tests/radioSaid.test.mjs).

/** For how long unchanged data is not repeated (ms). After that a reminder is fine. */
export const SAID_FOR_MS = 180_000;

/**
 * The data of a message: its figures ("3 coma 1" = 3.1, "P5" = 5) and the names in it (words with
 * a capital letter that do not start a sentence). Null when it carries no figures: then it is not
 * a data message, and its own cooldowns decide when it is said again.
 */
export function dataOf(text: string): string | null {
  const nums = [...text.matchAll(/\d+(?:\s+coma\s+\d+|[.,]\d+)?/g)].map((m) => m[0].replace(/\s+coma\s+/, ".").replace(",", "."));
  if (nums.length === 0) return null;
  const names = [...text.matchAll(/(?<![.!?¿¡:]\s)(?<!^)\b\p{Lu}[\p{L}'-]+/gu)].map((m) => m[0]);
  return `${nums.join("|")}#${names.join("|")}`;
}

/** One message the driver heard to the end. */
export interface HeardMessage {
  key: string | null;
  text: string;
  at: number;
}

/** How many heard messages are kept for the engineer to know what it said. */
const HISTORY = 12;

/** Lowercase without accents, for matching what the driver says with what was said. */
function fold(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** What the driver may call a subject → words the messages about it use. */
const SYNONYMS: [RegExp, string[]][] = [
  [/^(gasolina|combustible|fuel|consumo)/, ["combustible", "gasolina", "energia", "consumo"]],
  [/^(energia|bateria|hibrido)/, ["energia", "bateria", "consumo"]],
  [/^(gomas?|neumaticos?|ruedas?|compuesto)/, ["gomas", "neumaticos", "ruedas", "compuesto", "desgaste"]],
  [/^(boxes|box|parada|pit)/, ["boxes", "parada", "para", "entra"]],
  [/^(trafico|coches?|tráfico)/, ["trafico", "coche", "clase", "doblar"]],
  [/^(bandera|banderas|amarilla|azul)/, ["bandera", "amarilla", "azul"]],
  [/^(sancion|sanciones|penalizacion|limites?)/, ["sancion", "penalizacion", "limites", "drive"]],
  [/^(ritmo|tiempos?|vuelta)/, ["ritmo", "vuelta", "decimas", "segundos"]],
  [/^(rival|delante|detras)/, ["rival", "delante", "detras"]],
];

/** The words of what the driver asks about, with the ones the messages use for it. */
export function aboutWords(phrase: string): string[] {
  const words = fold(phrase).replace(/[^a-z0-9ñ\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !/^(las?|los?|del?|que|sobre|acerca|antes|eso)$/.test(w));
  const out = new Set(words);
  for (const w of words) for (const [re, syn] of SYNONYMS) if (re.test(w)) syn.forEach((x) => out.add(x));
  return [...out];
}

/** "Hace 40 segundos", "hace 2 minutos": how long ago, as said on the radio. */
export function agoText(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `hace ${s} segundos`;
  const m = Math.round(s / 60);
  return m === 1 ? "hace un minuto" : `hace ${m} minutos`;
}

export class SaidMemory {
  private said = new Map<string, { data: string; at: number }>();
  private history: HeardMessage[] = [];
  private readonly forMs: number;
  private readonly now: () => number;

  constructor(opts: { forMs?: number; now?: () => number } = {}) {
    this.forMs = opts.forMs ?? SAID_FOR_MS;
    this.now = opts.now ?? (() => Date.now());
  }

  /** True when `text` on `key` would repeat data already heard recently, unchanged. */
  isRepeat(key: string | null | undefined, text: string): boolean {
    if (!key) return false;
    const data = dataOf(text);
    if (data == null) return false;
    const last = this.said.get(key);
    return last != null && last.data === data && this.now() - last.at < this.forMs;
  }

  /**
   * The driver heard `text` on `key` to the end. `data` false: kept only in the history (urgent
   * calls and answers are said again whatever was said before).
   */
  heard(key: string | null | undefined, text: string, data = true) {
    const clean = text.trim();
    if (clean) {
      this.history.push({ key: key ?? null, text: clean, at: this.now() });
      if (this.history.length > HISTORY) this.history.shift();
    }
    if (!key || !data) return;
    this.record(key, text);
  }

  private record(key: string, text: string) {
    const data = dataOf(text);
    if (data == null) return;
    this.said.set(key, { data, at: this.now() });
  }

  /** What the driver heard in the last `withinMs`, oldest first. */
  recent(withinMs = 300_000): HeardMessage[] {
    const from = this.now() - withinMs;
    return this.history.filter((m) => m.at >= from);
  }

  /**
   * The last thing said about something the driver names ("la energía", "Pérez", "los boxes"):
   * the most recent message containing one of the words (accents and case ignored). Null if none.
   */
  lastAbout(words: string[], withinMs = 600_000): HeardMessage | null {
    const stems = words.map((w) => fold(w).replace(/[^a-z0-9]/g, "")).filter((w) => w.length >= 3).map((w) => (w.length > 5 ? w.slice(0, 5) : w));
    if (stems.length === 0) return null;
    const from = this.now() - withinMs;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const m = this.history[i];
      if (m.at < from) break;
      const t = fold(m.text);
      if (stems.some((st) => new RegExp(`\\b${st}`).test(t))) return m;
    }
    return null;
  }

  /** A new session: everything can be said again. */
  clear() {
    this.said.clear();
    this.history = [];
  }
}
