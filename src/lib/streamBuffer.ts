// How much streamed audio to hold before playing (pure functions, tests/qwenStream.test.mjs).

/** Folds one measured phrase into the learnt speed (slow phrases weigh more: better a bit early than cut). */
export function updateGenRate(prev: number, measured: number): number {
  if (!Number.isFinite(measured) || measured <= 0) return prev;
  const m = Math.min(3, measured);
  const alpha = m < prev ? 0.5 : 0.25;
  return prev + (m - prev) * alpha;
}

/**
 * Seconds of audio to hold before starting, so the phrase plays without a gap: what generation
 * will lag behind playback over the phrase, plus a small margin. Zero when it is faster than real time.
 */
export function startLeadSeconds(phraseSeconds: number, rate: number): number {
  if (!(phraseSeconds > 0) || rate >= 1.08) return 0;
  const lag = phraseSeconds * (1 - Math.min(1, rate)) + 0.25;
  return Math.min(phraseSeconds, lag);
}
