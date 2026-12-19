// Castilian Spanish text → phonemes for the «Rendimiento» voice (an own Kokoro-82M model trained on
// our voices, see TASK_LOG 2026-12-18). Notation: the IPA the model was trained with (espeak-ng
// style, stress mark before the stressed vowel). Own rules, no espeak-ng (GPL): Spanish spelling is
// regular enough, and this way every sound is ours (θ for z/ce/ci, diphthongs, racing words in
// English said as a Spanish engineer says them). Port of D:/MDT-cache/kokoro/g2p_es.py; the test
// tests/castilianG2p.test.mjs checks both give the same phonemes.

const UNITS = [
  "cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez",
  "once", "doce", "trece", "catorce", "quince", "dieciséis", "diecisiete", "dieciocho", "diecinueve",
  "veinte", "veintiuno", "veintidós", "veintitrés", "veinticuatro", "veinticinco", "veintiséis",
  "veintisiete", "veintiocho", "veintinueve",
];
const TENS: Record<number, string> = { 3: "treinta", 4: "cuarenta", 5: "cincuenta", 6: "sesenta", 7: "setenta", 8: "ochenta", 9: "noventa" };
const HUNDREDS: Record<number, string> = {
  1: "ciento", 2: "doscientos", 3: "trescientos", 4: "cuatrocientos", 5: "quinientos",
  6: "seiscientos", 7: "setecientos", 8: "ochocientos", 9: "novecientos",
};

/** 45 → «cuarenta y cinco»; up to 999 999, then digit by digit. */
export function numberWords(n: number): string {
  if (n < 30) return UNITS[n];
  if (n < 100) {
    const t = Math.floor(n / 10);
    const u = n % 10;
    return TENS[t] + (u === 0 ? "" : " y " + UNITS[u]);
  }
  if (n === 100) return "cien";
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const r = n % 100;
    return HUNDREDS[h] + (r === 0 ? "" : " " + numberWords(r));
  }
  if (n < 1_000_000) {
    const k = Math.floor(n / 1000);
    const r = n % 1000;
    const head = k === 1 ? "mil" : numberWords(k).replace("uno", "un") + " mil";
    return head + (r === 0 ? "" : " " + numberWords(r));
  }
  return [...String(n)].map((d) => UNITS[Number(d)]).join(" ");
}

/** Racing words in English (and abbreviations), spelled the Spanish way so the rules read them. */
const LEXICON: Record<string, string> = {
  box: "bóks", boxes: "bókses", pit: "pit", lane: "léin", stint: "estínt", safety: "séifti",
  car: "car", drs: "de erre ese", full: "ful", course: "cors", yellow: "iélou", slicks: "eslíks",
  slick: "eslík", push: "push", delta: "délta", chicane: "chicán", setup: "setáp", rpm: "erre pe eme",
  tc: "te ce", abs: "a be ese", kmh: "kilómetros por hora", "km/h": "kilómetros por hora",
  gt3: "ge te tres", lmgt3: "ele eme ge te tres", lmp2: "ele eme pe dos", hypercar: "jáipercar",
  ok: "oquéi", vale: "vale", ers: "e erre ese", mdt: "eme de te",
};

export function normalise(text: string): string {
  let t = text.replace(/%/g, " por ciento").replace(/º/g, " grados").replace(/°/g, " grados");
  t = t.replace(/(\d+)[,.](\d+)/g, (_, a: string, frac: string) => {
    const said = frac.startsWith("0") ? [...frac].map((d) => UNITS[Number(d)]).join(" ") : numberWords(Number(frac));
    return `${numberWords(Number(a))} coma ${said}`;
  });
  t = t.replace(/\d+/g, (m) => numberWords(Number(m)));
  // Words (Python's \w: letters, digits, underscore) through the lexicon, the rest untouched.
  return t.replace(/[\p{L}\p{N}_]+/gu, (w) => LEXICON[w.toLowerCase()] ?? w);
}

const STRONG = new Set([..."aeoáéó"]);
const ACCENTED: Record<string, string> = { á: "a", é: "e", í: "i", ó: "o", ú: "u" };
const VOWELS = new Set([..."aeiouáéíóúü"]);
const FRONT = new Set(["e", "i", "é", "í"]);

/** Short words said without stress (articles, prepositions, pronouns, conjunctions). */
const UNSTRESSED = new Set([
  "el", "la", "lo", "los", "las", "un", "de", "del", "a", "al", "en", "con", "por", "sin", "y", "e",
  "o", "u", "que", "me", "te", "se", "le", "les", "nos", "os", "mi", "mis", "tu", "tus", "su", "sus",
  "si", "ni", "pero", "para", "como", "cuando", "donde", "porque", "una", "unos", "unas", "tan",
]);

/** The word as sound units: digraphs joined, silent h and the u of gue/gui/que/qui dropped. */
function letters(word: string): string[] {
  const w = [...word.toLowerCase()];
  const units: string[] = [];
  let i = 0;
  while (i < w.length) {
    const c = w[i];
    const nxt = w[i + 1] ?? "";
    const nxt2 = w[i + 2] ?? "";
    if (c === "c" && nxt === "h") { units.push("ʧ"); i += 2; continue; }
    if (c === "l" && nxt === "l") { units.push("ʝ"); i += 2; continue; }
    if (c === "r" && nxt === "r") { units.push("R"); i += 2; continue; }
    if (c === "q" && nxt === "u") { units.push("k"); i += 2; continue; }
    if (c === "g" && nxt === "u" && FRONT.has(nxt2)) { units.push("g"); i += 2; continue; }
    i += 1;
    if (c === "h") continue;
    if (c === "c") units.push(FRONT.has(nxt) ? "θ" : "k");
    else if (c === "g") units.push(FRONT.has(nxt) ? "x" : "g");
    else if (c === "z") units.push("θ");
    else if (c === "j") units.push("x");
    else if (c === "v") units.push("b");
    else if (c === "ñ") units.push("ɲ");
    else if (c === "x") units.push("k", "s");
    else if (c === "y") units.push(!nxt || !VOWELS.has(nxt) ? "i" : "ʝ");
    else units.push(c);
  }
  return units;
}

/** Groups of vowel units [start, end): strong + strong splits (hiatus), as does an accented í/ú. */
function nuclei(units: string[]): [number, number][] {
  const groups: [number, number][] = [];
  let i = 0;
  while (i < units.length) {
    if (!VOWELS.has(units[i])) { i += 1; continue; }
    let j = i + 1;
    while (j < units.length && VOWELS.has(units[j])) {
      const a = units[j - 1];
      const b = units[j];
      if ((STRONG.has(a) && STRONG.has(b)) || a === "í" || a === "ú" || b === "í" || b === "ú") break;
      j += 1;
    }
    groups.push([i, j]);
    i = j;
  }
  return groups;
}

function stressedGroup(word: string, units: string[], groups: [number, number][]): number | null {
  if (!groups.length) return null;
  for (let g = 0; g < groups.length; g++) {
    const [s, e] = groups[g];
    if (units.slice(s, e).some((u) => u in ACCENTED)) return g;
  }
  if (groups.length === 1) return 0;
  const last = word.toLowerCase().slice(-1);
  return "aeiouns".includes(last) ? groups.length - 2 : groups.length - 1;
}

/** IPA of one word; `prevLast` the last sound before it in the phrase ("" after a pause). */
function wordPhonemes(word: string, prevLast: string, stressed: boolean): [string, string] {
  const units = letters(word);
  const groups = nuclei(units);
  const gStress = stressed ? stressedGroup(word, units, groups) : null;
  const vowelAt = new Map<number, string>();
  groups.forEach(([s, e], g) => {
    const seg = units.slice(s, e);
    // The vowel that carries the group: an accented one, else the strong one, else the last.
    let core = seg.findIndex((u) => u in ACCENTED);
    if (core < 0) core = seg.findIndex((u) => STRONG.has(u));
    if (core < 0) core = seg.length - 1;
    seg.forEach((u, k) => {
      const base = ACCENTED[u] ?? (u === "ü" ? "u" : u);
      if (k === core) vowelAt.set(s + k, (g === gStress ? "ˈ" : "") + base);
      else vowelAt.set(s + k, base === "i" ? "j" : base === "u" ? "w" : base);
    });
  });
  let out = "";
  let last = prevLast;
  units.forEach((u, i) => {
    let p: string;
    const v = vowelAt.get(i);
    if (v !== undefined) p = v;
    else if (u === "b") p = last === "" || last === "m" || last === "n" ? "b" : "β";
    else if (u === "d") p = last === "" || last === "n" || last === "l" ? "d" : "ð";
    else if (u === "g") p = last === "" || last === "n" ? "ɡ" : "ɣ";
    else if (u === "r") p = i === 0 || last === "n" || last === "l" || last === "s" ? "r" : "ɾ";
    else if (u === "R") p = "r";
    else if (u === "n") p = units[i + 1] === "b" || units[i + 1] === "p" ? "m" : "n";
    else p = u;
    out += p;
    last = p.slice(-1);
  });
  return [out, last];
}

const PUNCT = new Set([...",.;:!?…"]);

/** Castilian phonemes for a whole text, ready for the «Rendimiento» voice. */
export function phonemize(text: string): string {
  let t = normalise(text.normalize("NFC"));
  t = t.replace(/[¿¡]/g, "").replace(/\.\.\./g, "…");
  const tokens = t.match(/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+|[,.;:!?…]/g) ?? [];
  const out: string[] = [];
  let last = "";
  for (const tok of tokens) {
    if (PUNCT.has(tok)) {
      out.push(tok);
      last = "";
      continue;
    }
    const low = tok.toLowerCase();
    const stressed = !UNSTRESSED.has(low) || [...low].some((c) => c in ACCENTED);
    const [ph, l] = wordPhonemes(tok, last, stressed);
    last = l;
    out.push(out.length ? " " + ph : ph);
  }
  return out.join("").trim().replace(/\s+([,.;:!?…])/g, "$1");
}
