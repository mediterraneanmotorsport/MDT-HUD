// Tyre temperature window (°C), as the driver works with it in LMU:
// below 60 cold · 60-95 in temperature (best around 75-80) · 95 and up overheated.

export const TYRE_COLD_BELOW = 60;
export const TYRE_HOT_FROM = 95;

export type TyreState = "cold" | "ok" | "hot";

export function tyreState(celsius: number): TyreState {
  if (celsius < TYRE_COLD_BELOW) return "cold";
  if (celsius >= TYRE_HOT_FROM) return "hot";
  return "ok";
}

/** Hue by temperature: blue cold → green from 60, deepest at 75-80 → yellow near 90 → orange at 95 → red. */
const HUE_STOPS: [number, number][] = [
  [30, 215],
  [55, 195],
  [60, 150],
  [77, 135],
  [90, 95],
  [95, 35],
  [110, 0],
];

export function tyreHue(celsius: number): number {
  if (celsius <= HUE_STOPS[0][0]) return HUE_STOPS[0][1];
  for (let k = 1; k < HUE_STOPS.length; k++) {
    const [t0, h0] = HUE_STOPS[k - 1];
    const [t1, h1] = HUE_STOPS[k];
    if (celsius <= t1) return h0 + ((celsius - t0) / (t1 - t0)) * (h1 - h0);
  }
  return HUE_STOPS[HUE_STOPS.length - 1][1];
}
