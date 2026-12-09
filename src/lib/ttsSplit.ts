// Replies cut into pieces the voice engine can say whole.

/**
 * Splits a reply into sentences of at most `maxWords` (longer ones at commas) for the TTS, which
 * has a fixed audio budget per request. Short replies come back whole.
 */
export function splitForTts(text: string, maxWords = 18): string[] {
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
  if (words(text) <= maxWords) return [text];
  const out: string[] = [];
  const sentences = text.match(/[^.!?…:]+(?:[.!?…:]+|$)/g)?.map((x) => x.trim()).filter(Boolean) ?? [text];
  for (const sentence of sentences) {
    if (words(sentence) <= maxWords) {
      out.push(sentence);
      continue;
    }
    let cur = "";
    for (const part of sentence.split(/(?<=,)\s+/)) {
      const next = cur ? `${cur} ${part}` : part;
      if (cur && words(next) > maxWords) {
        out.push(cur);
        cur = part;
      } else {
        cur = next;
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}
