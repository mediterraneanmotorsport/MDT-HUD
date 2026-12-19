// Replies cut into pieces the voice engine can say whole.

/**
 * Splits a reply into pieces of at most `maxWords` for the TTS, which has a fixed audio budget per
 * request. Short replies come back whole. Whole sentences are kept together while they fit (every
 * piece is a separate request, and the gap between two requests is heard on the radio); a sentence
 * longer than that is cut at its commas.
 */
export function splitForTts(text: string, maxWords = 18): string[] {
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
  if (words(text) <= maxWords) return [text];
  // Units: sentences, and the comma parts of the sentences too long to go whole.
  const units: string[] = [];
  const sentences = text.match(/[^.!?…:]+(?:[.!?…:]+|$)/g)?.map((x) => x.trim()).filter(Boolean) ?? [text];
  for (const sentence of sentences) {
    if (words(sentence) <= maxWords) {
      units.push(sentence);
      continue;
    }
    let cur = "";
    for (const part of sentence.split(/(?<=,)\s+/)) {
      const next = cur ? `${cur} ${part}` : part;
      if (cur && words(next) > maxWords) {
        units.push(cur);
        cur = part;
      } else {
        cur = next;
      }
    }
    if (cur) units.push(cur);
  }
  // Pack consecutive units into as few pieces as fit.
  const out: string[] = [];
  let cur = "";
  for (const unit of units) {
    const next = cur ? `${cur} ${unit}` : unit;
    if (cur && words(next) > maxWords) {
      out.push(cur);
      cur = unit;
    } else {
      cur = next;
    }
  }
  if (cur) out.push(cur);
  return out;
}
