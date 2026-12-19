// Following a situation instead of firing loose calls: how a car alongside ended (it stayed
// behind, you passed it, it passed you) and the duel with the car ahead or behind (said once,
// and again only if the rival really closes in). Like a person on the radio: "libre, se queda
// detrás" instead of a bare "libre", and no "lo tienes detrás" every 25 seconds.
// Kept free of Svelte and the DOM so it can be tested on its own (tests/raceSituation.test.mjs).

/** Metres a car is ahead of you on track (+) or behind (−), across the line and with lapped cars. */
export function trackGap(carDist: number, myDist: number, trackLength: number): number {
  if (!(trackLength > 0)) return carDist - myDist;
  let d = (carDist - myDist) % trackLength;
  if (d > trackLength / 2) d -= trackLength;
  if (d < -trackLength / 2) d += trackLength;
  return d;
}

/** How a car alongside ended: it stayed behind, you passed it, it passed you, or it is unclear. */
export type ClearOutcome = "held" | "passed" | "lost" | "plain";

/**
 * `startGap`: where the car was when it came alongside (m, + ahead); `endGap`: where it is when
 * the side clears. Within `margin` metres it is still level: a plain "libre".
 */
export function clearOutcome(startGap: number, endGap: number, margin = 3): ClearOutcome {
  if (endGap < -margin) return startGap > 0 ? "passed" : "held";
  if (endGap > margin) return startGap < 0 ? "lost" : "plain";
  return "plain";
}

/** The track call for each way a side clears. */
export const CLEAR_CALL: Record<ClearOutcome, string> = {
  held: "Libre Detras",
  passed: "Libre Adelantado",
  lost: "Libre Te Pasa",
  plain: "Libre",
};

export type DuelSide = "ahead" | "behind";

interface Duel {
  rivalId: number;
  driver: string;
  gap: number;
  /** The gap when it was last said. */
  saidGap: number;
  saidAt: number;
}

/** Said again only if the rival closes this much more (s)… */
const CLOSES_BY = 0.3;
/** …or after this long in the same duel (ms). */
const REMIND_AFTER_MS = 90_000;

export class DuelMemory {
  private duels: Partial<Record<DuelSide, Duel>> = {};

  /**
   * The rival `rivalId` is close on `side` at `gap` s. True when it is worth saying: a new duel,
   * the rival closing in clearly since the last call, or a long while since.
   */
  shouldCall(side: DuelSide, rivalId: number, driver: string, gap: number, now: number): boolean {
    const d = this.duels[side];
    if (!d || d.rivalId !== rivalId || now - d.saidAt > REMIND_AFTER_MS || gap <= d.saidGap - CLOSES_BY) {
      this.duels[side] = { rivalId, driver, gap, saidGap: gap, saidAt: now };
      return true;
    }
    d.gap = gap;
    return false;
  }

  /** Keeps the latest gap of an ongoing duel (for the situation the engineer knows). */
  update(side: DuelSide, rivalId: number, gap: number) {
    const d = this.duels[side];
    if (d && d.rivalId === rivalId) d.gap = gap;
  }

  /** The rival dropped out of range on `side` (or another car took its place). */
  end(side: DuelSide) {
    delete this.duels[side];
  }

  /** The duels going on now, in words for the engineer ("defiendes de García, a 0,4 s"). */
  describe(): string[] {
    const out: string[] = [];
    const s = (g: number) => `${g.toFixed(1).replace(".", ",")} s`;
    if (this.duels.ahead) out.push(`atacas a ${this.duels.ahead.driver}, a ${s(this.duels.ahead.gap)} delante`);
    if (this.duels.behind) out.push(`defiendes de ${this.duels.behind.driver}, a ${s(this.duels.behind.gap)} detrás`);
    return out;
  }
}

/** How far off a time is, as the radio says it: "una décima", "tres décimas", "menos de una décima". */
export function tenthsText(seconds: number): string {
  const t = Math.round(seconds * 10);
  if (t < 1) return "menos de una décima";
  if (t === 1) return "una décima";
  const words = ["", "", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve"];
  return t < 10 ? `${words[t]} décimas` : `${(seconds).toFixed(1).replace(".", ",")} segundos`;
}
