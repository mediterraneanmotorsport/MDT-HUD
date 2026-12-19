// Race flags and the start, read from MDT's snapshot the same way as the HUD's flags widget
// (src/overlay/widgets/Flags.svelte). Phases: 3 formation, 4 countdown, 5 green, 6 full course
// yellow, 7 stopped, 8 over. LMU's rolling starts go 3 → 5 with no countdown.

export const GREEN_AFTER_CAUTION_MS = 3500;
export const TRACK_LIMITS_MS = 6000;
/** The flag fills the keys column by column, this far apart. */
export const WAVE_STEP_MS = 90;
/** Blinking flags (yellow, blue) swap with the key's own face this often. */
export const BLINK_MS = 450;

const me = (snap) => snap?.vehicles?.find((v) => v.isPlayer) ?? null;

export class FlagTracker {
  prevPhase = -1;
  wasCaution = false;
  greenUntil = 0;
  lastSteps = -1;
  limitsUntil = 0;
  /** The flag lighting the keys now: { id, color, blink, name, sub }. */
  main = null;
  mainSince = 0;
  /** When the start (lights out or rolling) happened; the plugin plays the green burst. */
  startAt = 0;

  /**
   * Reads one snapshot. Returns
   *   main    the flag that lights the keys (null: none)
   *   notes   what the «Bandera» key also shows: penalty, damage, track limits
   *   lights  the start gantry { lit, total } during a standing start's countdown
   */
  update(snap, now = Date.now()) {
    const s = snap?.session;
    const p = snap?.player;
    const v = me(snap);
    if (!s) {
      this.setMain(null, now);
      this.prevPhase = -1;
      return { main: null, notes: [], lights: null };
    }

    const race = s.kind === "race";
    if (race && s.phase === 5 && (this.prevPhase === 3 || this.prevPhase === 4)) this.startAt = now;
    this.prevPhase = s.phase;

    const localYellow = !!(v && !v.inPits && s.sectorYellow?.[v.sector - 1]);
    const caution = s.phase === 6 || s.yellowFlagState > 0 || s.phase === 7 || localYellow;
    if (this.wasCaution && !caution && s.phase === 5) this.greenUntil = now + GREEN_AFTER_CAUTION_MS;
    this.wasCaution = caution;

    const steps = p?.trackLimitsSteps ?? -1;
    if (this.lastSteps >= 0 && steps > this.lastSteps) this.limitsUntil = now + TRACK_LIMITS_MS;
    this.lastSteps = steps;

    let main = null;
    if (s.phase === 7) main = { id: "red", color: "red", blink: false, name: "ROJA", sub: "sesión parada" };
    else if (s.phase === 8) main = { id: "chequered", color: "chequered", blink: false, name: "A CUADROS", sub: "fin" };
    else if (v?.finishStatus === 3) main = { id: "dq", color: "black", blink: false, name: "NEGRA", sub: "descalificado" };
    else if (s.phase === 6 || s.yellowFlagState > 0) main = { id: "fcy", color: "yellow", blink: true, name: "AMARILLA", sub: "toda la pista" };
    else if (localYellow) main = { id: `yellow-${v.sector}`, color: "yellow", blink: true, name: "AMARILLA", sub: `sector ${v.sector}` };
    else if (v?.flag === 6) main = { id: "blue", color: "blue", blink: true, name: "AZUL", sub: "deja pasar" };
    else if (now < this.greenUntil && s.phase === 5) main = { id: "green", color: "green", blink: false, name: "VERDE", sub: "pista libre" };
    this.setMain(main, now);

    const notes = [];
    if (v && v.numPenalties > 0) notes.push({ id: "penalty", color: "black", name: "SANCIÓN", sub: v.numPenalties > 1 ? `${v.numPenalties} pendientes` : "pendiente" });
    const damaged = p && (p.detached || p.overheating || (p.wheels ?? []).some((w) => w?.flat || w?.detached));
    if (damaged) notes.push({ id: "damage", color: "orange", name: "DAÑOS", sub: p.overheating ? "motor caliente" : "revisa el coche" });
    if (p && now < this.limitsUntil) {
      const per = Math.max(1, p.trackLimitsStepsPerPoint || 1);
      notes.push({ id: "limits", color: "orange", name: "LÍMITES", sub: `${p.trackLimitsSteps / per} / ${(p.trackLimitsStepsPerPenalty || 0) / per} pts` });
    }

    const lights = race && s.phase === 4 && s.numRedLights > 0 ? { lit: Math.min(s.startLight ?? 0, s.numRedLights), total: s.numRedLights } : null;
    return { main, notes, lights };
  }

  setMain(main, now) {
    if ((main?.id ?? null) !== (this.main?.id ?? null)) this.mainSince = now;
    this.main = main;
  }

  /**
   * The flag a key at `col` paints now, or null when it shows its own face: the flag reaches
   * the key in a wave from the left, and a blinking flag swaps with the face.
   */
  paint(col, now = Date.now()) {
    if (!this.main) return null;
    const t = now - this.mainSince - col * WAVE_STEP_MS;
    if (t < 0) return null;
    if (this.main.blink && Math.floor(t / BLINK_MS) % 2 === 1) return null;
    return this.main;
  }
}
