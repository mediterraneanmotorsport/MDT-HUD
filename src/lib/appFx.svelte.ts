// State shared by the app's own animations (opening, closing, update), so they never overlap:
// the update reveal and the first-run assistant wait for the opening to end.

export const appFx = $state({
  /** The opening animation is on screen. */
  introPlaying: false,
});
