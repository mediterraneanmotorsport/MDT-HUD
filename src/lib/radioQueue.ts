// One radio for everything the engineer says (track calls, its own messages and the answers to
// the driver): who speaks now, who waits, who interrupts and what is dropped. It only decides
// turns; the audio itself is played by aiEngineer.speakWithRadio.
//
// Priorities (lower = more important):
//   0 answer to the driver: interrupts anything but an urgent call (that one finishes first)
//   1 urgent (car alongside, yellow/red flag…): interrupts anything but an answer; a newer
//     urgent call replaces an older one (the situation changed)
//   2 important (energy, penalty, rival closing…): waits for the current message to end, or for
//     the end of its sentence when the one speaking is less important
//   3 secondary (coach, reports, encouragement): only when the radio is free
// A message waiting with the same key as a newer one is dropped (only the latest is true), and
// one that waited longer than it is worth is dropped too: a late message is worse than none.
// Messages waiting at the same time can go out together in one sentence ("Bandera azul. Y otra
// cosa: Pérez a tres décimas detrás"), see takeJoinable.
// Kept free of Svelte and the DOM so it can be tested on its own (tests/radioQueue.test.mjs).

export type RadioPriority = 0 | 1 | 2 | 3;

export interface RadioTurn {
  readonly id: number;
  readonly priority: RadioPriority;
  readonly key: string | null;
}

/** What a message says, for the log and for joining it to another one. */
export interface RadioInfo {
  text?: string;
  /** May go out joined to another message (not cars alongside, nor calls checked again at their turn). */
  joinable?: boolean;
}

/** Why a waiting message was not said. */
export type RadioDropReason = "replaced" | "expired" | "full" | "cleared" | "gave_up" | "joined";

export interface DroppedMessage extends RadioInfo {
  priority: RadioPriority;
  key: string | null;
}

interface Waiting extends RadioTurn {
  readonly info: RadioInfo;
  readonly since: number;
  readonly expiresAt: number;
  readonly grant: (turn: RadioTurn | null) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

/** How long each priority may wait for the radio before it is no longer worth saying (ms). */
export const RADIO_MAX_WAIT: Record<RadioPriority, number> = { 0: 15_000, 1: 2_500, 2: 7_000, 3: 6_000 };

/** At most this many messages wait at once (the least important go first). */
const MAX_WAITING = 4;

export interface RadioQueueOptions {
  /** Cuts the message on air (a short fade, then stop). Called when someone interrupts it. */
  interrupt?: (turn: RadioTurn) => void;
  /** Pause between one message and the next, like a person taking a breath (ms). */
  gapMs?: number;
  now?: () => number;
  /** A waiting message was not said (for the radio log). */
  onDrop?: (msg: DroppedMessage, reason: RadioDropReason) => void;
}

export class RadioQueue {
  private seq = 0;
  private onAir: RadioTurn | null = null;
  private waiting: Waiting[] = [];
  private readonly interruptFn: (turn: RadioTurn) => void;
  private readonly gapMs: number;
  private readonly now: () => number;
  private readonly onDrop: (msg: DroppedMessage, reason: RadioDropReason) => void;

  constructor(opts: RadioQueueOptions = {}) {
    this.onDrop = opts.onDrop ?? (() => {});
    this.interruptFn = opts.interrupt ?? (() => {});
    this.gapMs = opts.gapMs ?? 180;
    this.now = opts.now ?? (() => Date.now());
  }

  /** The message speaking now, if any. */
  get current(): RadioTurn | null {
    return this.onAir;
  }

  /** How many messages are waiting. */
  get pending(): number {
    return this.waiting.length;
  }

  /**
   * Asks for the radio. Resolves with the turn when it may speak (call `release` when done, also
   * if it ends up not speaking), or null if it was dropped: replaced, too late or cleared.
   */
  acquire(
    priority: RadioPriority,
    key: string | null = null,
    maxWaitMs: number = RADIO_MAX_WAIT[priority],
    info: RadioInfo = {},
  ): Promise<RadioTurn | null> {
    const turn: RadioTurn = { id: ++this.seq, priority, key };
    // An older message on the same subject still waiting is no longer true: the new one replaces it.
    if (key) {
      for (const w of this.waiting.filter((x) => x.key === key)) this.drop(w, "replaced");
    }
    const cur = this.onAir;
    if (!cur && this.waiting.length === 0) {
      this.onAir = turn;
      return Promise.resolve(turn);
    }
    if (cur && this.interrupts(priority, cur)) {
      this.onAir = turn;
      this.interruptFn(cur);
      return Promise.resolve(turn);
    }
    if (!cur && !this.waiting.some((w) => w.priority <= priority)) {
      // Free radio between two messages, and nobody more important waiting.
      this.onAir = turn;
      return Promise.resolve(turn);
    }
    return new Promise((resolve) => {
      const now = this.now();
      const w: Waiting = { ...turn, info, since: now, expiresAt: now + maxWaitMs, grant: resolve, timer: null };
      w.timer = setTimeout(() => this.drop(w, "expired"), Math.max(0, maxWaitMs));
      this.waiting.push(w);
      this.trim();
    });
  }

  /** The message ended (or was cut): the next one waiting gets the radio after a short pause. */
  release(turn: RadioTurn | null) {
    if (!turn) return;
    // Waiting messages that were never granted can also be released (they gave up).
    const w = this.waiting.find((x) => x.id === turn.id);
    if (w) {
      this.drop(w, "gave_up");
      return;
    }
    if (this.onAir?.id !== turn.id) return; // cut by someone else, who already has the radio
    this.onAir = null;
    if (this.waiting.length === 0) return;
    if (this.gapMs <= 0) {
      this.next();
      return;
    }
    setTimeout(() => {
      if (!this.onAir) this.next();
    }, this.gapMs);
  }

  /**
   * Should the message on air stop at the end of its current sentence? Yes when something more
   * important is waiting (an important call waits for a sentence, not for a whole report).
   */
  shouldYield(turn: RadioTurn | null): boolean {
    if (!turn || this.onAir?.id !== turn.id) return true;
    return this.waiting.some((w) => w.priority < turn.priority);
  }

  /** Drops everything waiting (the driver pressed the talk button, «silencio»). */
  clearWaiting() {
    for (const w of [...this.waiting]) this.drop(w, "cleared");
  }

  /**
   * The message that just got the radio takes with it the joinable messages waiting now (at most
   * `maxExtra`, while the whole stays under `maxChars`): they are said in the same sentence and
   * leave the queue. Not for answers to the driver, nor urgent calls joined to something else.
   */
  takeJoinable(turn: RadioTurn | null, text: string, maxExtra = 2, maxChars = 220): DroppedMessage[] {
    if (!turn || this.onAir?.id !== turn.id || turn.priority === 0) return [];
    const now = this.now();
    let length = text.length;
    const taken: DroppedMessage[] = [];
    const candidates = [...this.waiting]
      .filter((w) => w.info.joinable && w.info.text && w.priority > 0 && w.expiresAt > now)
      .sort((a, b) => a.priority - b.priority || a.since - b.since);
    for (const w of candidates) {
      if (taken.length >= maxExtra) break;
      const add = (w.info.text ?? "").length + 16;
      if (length + add > maxChars) continue;
      length += add;
      taken.push({ ...w.info, priority: w.priority, key: w.key });
      this.drop(w, "joined");
    }
    return taken;
  }

  private interrupts(priority: RadioPriority, cur: RadioTurn): boolean {
    if (cur.priority === 0) return false; // the driver's answer is never cut by a message
    if (priority === 0) return cur.priority !== 1; // an answer waits for an urgent call only
    // Urgent: cuts anything less urgent, and an older urgent call (the situation changed).
    return priority === 1;
  }

  private next() {
    const now = this.now();
    for (const w of this.waiting.filter((x) => x.expiresAt <= now)) this.drop(w, "expired");
    if (this.waiting.length === 0 || this.onAir) return;
    // Most important first; among equals, the oldest.
    const best = [...this.waiting].sort((a, b) => a.priority - b.priority || a.since - b.since)[0];
    this.waiting = this.waiting.filter((x) => x !== best);
    if (best.timer) clearTimeout(best.timer);
    const turn: RadioTurn = { id: best.id, priority: best.priority, key: best.key };
    this.onAir = turn;
    best.grant(turn);
  }

  private drop(w: Waiting, reason: RadioDropReason) {
    if (!this.waiting.includes(w)) return;
    this.waiting = this.waiting.filter((x) => x !== w);
    if (w.timer) clearTimeout(w.timer);
    w.grant(null);
    this.onDrop({ ...w.info, priority: w.priority, key: w.key }, reason);
  }

  /** Too many waiting: the least important (and, among equals, the oldest) is dropped. */
  private trim() {
    while (this.waiting.length > MAX_WAITING) {
      const worst = [...this.waiting].sort((a, b) => b.priority - a.priority || a.since - b.since)[0];
      this.drop(worst, "full");
    }
  }
}

/** A track call's place on the radio: its own priority 1–2 (traffic, flags) is urgent, 3 important, the rest secondary. */
export function radioPriorityOfCall(callPriority: number): RadioPriority {
  if (callPriority <= 2) return 1;
  return callPriority === 3 ? 2 : 3;
}

/** Ways to go on to the next subject in the same transmission, like a person on the radio. */
const JOINERS = ["Y otra cosa:", "Además,", "Y ojo,"];

/**
 * One transmission from several messages: "Bandera azul. Y otra cosa: Pérez a tres décimas
 * detrás." `pick` chooses the joiner (random by default; fixed in the tests).
 */
export function joinRadioTexts(first: string, rest: string[], pick: (n: number) => number = (n) => Math.floor(Math.random() * n)): string {
  let out = first.trim();
  for (const r of rest) {
    const t = r.trim();
    if (!t) continue;
    if (!/[.!?]$/.test(out)) out += ".";
    const joiner = JOINERS[pick(JOINERS.length)] ?? JOINERS[0];
    // After "Además," / "Y ojo," the sentence goes on in lower case (not names, P3, FCY…).
    const body = joiner.endsWith(",") && /^[A-ZÁÉÍÓÚÑ][a-záéíóúñ]/.test(t) && !/^[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+\s+(a|de|te|está|viene|va)\b/.test(t)
      ? t.charAt(0).toLowerCase() + t.slice(1)
      : t;
    out += ` ${joiner} ${body}`;
  }
  return out;
}
