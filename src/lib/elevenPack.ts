// ElevenLabs phrase packs (pure functions, tested in tests/elevenPack.test.mjs).
//
// Whoever owns an ElevenLabs voice generates once every fixed spotter call, each one with the
// expression of its situation (urgent, serious, excited…). Calls with a reaction (a laugh, a sigh)
// are recorded twice, with and without it, so they do not sound the same every time. The pack
// travels as a `.mdtvoz11.json` file; whoever imports it hears those calls with that voice
// without a key or credits, and everything else with their own engine.

import { moodOfSpotterCall, withExpression, type ExpressionLevel, type VoiceMood } from "./voiceExpressions";

export const ELEVEN_PACK_FORMAT = "mdt-eleven-pack-v1";

/** How a phrase is looked up in a pack: no markdown, single spaces, lower case. */
export function packKey(text: string): string {
  return text
    .replace(/[*_`#]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export interface PackPlanItem {
  key: string;
  folder: string;
  mood: VoiceMood;
  /** The text sent to ElevenLabs for each variant (with its expression tags). */
  variants: string[];
}

/**
 * What to generate for these lines. `spoken` turns a line into what the voice reads (the app's
 * radio phonetics); the key stays the line as written, which is what the spotter later says.
 */
export function buildPackPlan(
  lines: { folder: string; text: string }[],
  level: ExpressionLevel,
  spoken: (text: string) => string = (t) => t,
): PackPlanItem[] {
  const out: PackPlanItem[] = [];
  const seen = new Set<string>();
  for (const { folder, text } of lines) {
    const key = packKey(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const mood = moodOfSpotterCall(folder);
    const say = spoken(text);
    // random() = 1 never adds the reaction, 0 always does (when the mood has one).
    const plain = withExpression(say, mood, level, () => 1);
    const reacting = withExpression(say, mood, level, () => 0);
    out.push({ key, folder, mood, variants: reacting === plain ? [plain] : [reacting, plain] });
  }
  return out;
}

/** Characters ElevenLabs bills for a plan (tags included). */
export function planCharacters(plan: PackPlanItem[]): number {
  return plan.reduce((n, item) => n + item.variants.reduce((m, v) => m + v.length, 0), 0);
}
