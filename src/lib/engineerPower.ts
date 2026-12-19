// What the engineer's main switch starts or closes (Companion.svelte runs it, aiEngineer does it).

/**
 * The switch read again: "up" when it turns on, or when MDT-HUD opens with it on (`was` null);
 * "down" when it turns off (never at opening: nothing of it is running yet); null if unchanged.
 */
export function powerStep(was: boolean | null, on: boolean): "up" | "down" | null {
  if (on === was) return null;
  if (on) return "up";
  return was === null ? null : "down";
}

/** What powering up starts: MDT IA when it is the brain, ApexPit when it is the voice. */
export function powerPlan(cfg: { enabled?: boolean; brainMode?: string; voiceEngine?: string } | null | undefined): {
  llm: boolean;
  voice: boolean;
} {
  if (!cfg?.enabled) return { llm: false, voice: false };
  return { llm: cfg.brainMode === "mdt_ia", voice: cfg.voiceEngine === "qwen3" };
}
