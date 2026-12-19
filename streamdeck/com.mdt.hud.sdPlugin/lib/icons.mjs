// MDT's own line icons, drawn on a 24×24 grid (stroke, round ends). Used for the Stream Deck actions
// list and on the keys, so both look the same.

export const GLYPHS = {
  // gauge with needle
  gauge: `<path d="M3.5 17a8.5 8.5 0 1 1 17 0"/><path d="M12 17l4.2-5.6"/><circle cx="12" cy="17" r="1.4"/><path d="M6 13.2l1.2.7M12 8.5v1.4M18 13.2l-1.2.7"/>`,
  // studio microphone
  mic: `<rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21M8.5 21h7"/>`,
  // speech bubble with question mark
  ask: `<path d="M4 4.5h16a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-8l-5 4v-4H4A1.5 1.5 0 0 1 2.5 15V6A1.5 1.5 0 0 1 4 4.5z"/><path d="M10 8.6a2.1 2.1 0 1 1 2.9 1.9c-.6.3-.9.7-.9 1.3"/><path d="M12 14h.01"/>`,
  // racing steering wheel (flat bottom)
  wheel: `<path d="M5 6.5C6.8 4.4 9.2 3.5 12 3.5s5.2.9 7 3c1.6 2 2 5.5 1 8.5-.6 1.9-1.6 3.6-3 4.5H7c-1.4-.9-2.4-2.6-3-4.5-1-3-.6-6.5 1-8.5z"/><path d="M4.4 11h5l1.6 2.5h2l1.6-2.5h5"/><path d="M12 13.5v6"/><path d="M12 3.5v2"/>`,
  // fuel pump
  pump: `<path d="M5 20.5V5a1.5 1.5 0 0 1 1.5-1.5h6A1.5 1.5 0 0 1 14 5v15.5"/><path d="M3.5 20.5h12"/><path d="M7 8h5"/><path d="M14 11h2a1.5 1.5 0 0 1 1.5 1.5v4a1.2 1.2 0 0 0 2.4 0V8.5l-2.4-2.4"/>`,
  // three sliders
  sliders: `<path d="M6 3.5v17M12 3.5v17M18 3.5v17"/><rect x="4" y="13" width="4" height="3.4" rx="1"/><rect x="10" y="6" width="4" height="3.4" rx="1"/><rect x="16" y="10.5" width="4" height="3.4" rx="1"/>`,
  // screen with HUD lines
  hud: `<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8.5 21h7M12 17v4"/><path d="M5.5 13.5l3-3 2.5 2 4-4.5 3.5 3"/>`,
  // clipboard
  report: `<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2.8h6V4"/><path d="M8.5 10h7M8.5 13.5h7M8.5 17h4"/>`,
  // circular arrows
  repeat: `<path d="M4.5 12a7.5 7.5 0 0 1 12.8-5.3L19.5 9"/><path d="M19.5 4.5V9H15"/><path d="M19.5 12a7.5 7.5 0 0 1-12.8 5.3L4.5 15"/><path d="M4.5 19.5V15H9"/>`,
  // speaker crossed out
  mute: `<path d="M3.5 9.5h3.5l5-4v13l-5-4H3.5z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>`,
  // radio waves from a dot
  radio: `<circle cx="12" cy="12" r="1.8"/><path d="M8.3 8.3a5.2 5.2 0 0 0 0 7.4M15.7 8.3a5.2 5.2 0 0 1 0 7.4"/><path d="M5.3 5.3a9.5 9.5 0 0 0 0 13.4M18.7 5.3a9.5 9.5 0 0 1 0 13.4"/>`,
  // stacked layers
  layers: `<path d="M12 3l9 4.8-9 4.8-9-4.8z"/><path d="M3 12.2l9 4.8 9-4.8"/><path d="M3 16.4l9 4.8 9-4.8"/>`,
  // tv broadcast
  tv: `<rect x="2.5" y="6.5" width="19" height="13" rx="2"/><path d="M8 2.5l4 4 4-4"/><circle cx="17.5" cy="10" r=".6"/>`,
  // camera
  camera: `<path d="M3 8a1.5 1.5 0 0 1 1.5-1.5h2.8l1.7-2.5h6l1.7 2.5h2.8A1.5 1.5 0 0 1 21 8v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z"/><circle cx="12" cy="12.8" r="3.8"/>`,
  // battery with bolt
  battery: `<rect x="2.5" y="7" width="17" height="10" rx="2"/><path d="M21.5 10.5v3"/><path d="M11.5 8.8l-2.5 3.6h3.2l-2.3 3.4"/>`,
  // flag on a pole
  flag: `<path d="M5 21V3.5"/><path d="M5 4h13l-2.5 4.5L18 13H5"/>`,
  // tyre
  tyre: `<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>`,
  // spanner
  wrench: `<path d="M14.5 3.8a5 5 0 0 0-6 6.6l-5.4 5.4a2 2 0 0 0 2.8 2.8l5.4-5.4a5 5 0 0 0 6.6-6l-3 3-2.6-.8-.8-2.6z"/>`,
  // brake disc and caliper
  brake: `<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.2"/><path d="M12 5.6v.01M18.4 12h.01M12 18.4v.01M5.6 12h.01"/><path d="M15.5 4.2a9 9 0 0 1 4.3 4.3l-2.6 1.3a6 6 0 0 0-3-3z"/>`,
  // person
  driver: `<circle cx="12" cy="7.5" r="4"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0"/>`,
  // back arrow
  back: `<path d="M10 5l-6 7 6 7"/><path d="M4.5 12H15a5 5 0 0 1 0 10h-3"/>`,
  // traction control: car with skid lines (dashboard lamp)
  tc: `<path d="M5 12.5l1.6-4.2A2 2 0 0 1 8.5 7h7a2 2 0 0 1 1.9 1.3l1.6 4.2"/><rect x="3.5" y="12.5" width="17" height="4.5" rx="1.5"/><path d="M6 17v1.5M18 17v1.5"/><path d="M4 21.5c1.3-1 2.7-1 4 0M10 21.5c1.3-1 2.7-1 4 0M16 21.5c1.3-1 2.7-1 4 0"/>`,
  // ABS lamp: circle with brackets and the letters
  abs: `<circle cx="12" cy="12" r="6.8"/><path d="M4.2 6.5a9.5 9.5 0 0 0 0 11M19.8 6.5a9.5 9.5 0 0 1 0 11"/><path d="M9.2 14.2l1.1-4.4 1.1 4.4M9.5 13h1.6M13 9.8h1.6a1.1 1.1 0 0 1 0 2.2H13zm0 2.2h1.8a1.1 1.1 0 0 1 0 2.2H13z"/>`,
  // engine block
  engine: `<path d="M3 10v5M3 12.5h2.5"/><path d="M5.5 9h2l1-2h5l1 2h2.5v2.2H19v-1.7h2v6h-2v-1.7h-1.5v3.2h-3l-1.6 1.7H8.5L5.5 16z"/><path d="M10 4.5h4M12 4.5V7"/>`,
  // balance (brake bias / migration)
  balance: `<path d="M12 4v16M7.5 20h9"/><path d="M5 7.5h14"/><path d="M5 7.5l-2.5 6h5zM19 7.5l-2.5 6h5z"/><circle cx="12" cy="4" r="1"/>`,
  // anti-roll bar
  bar: `<path d="M3.5 8.5h3l3 7h5l3-7h3"/><circle cx="3.5" cy="8.5" r="1.3"/><circle cx="20.5" cy="8.5" r="1.3"/>`,
  // stopwatch
  stopwatch: `<circle cx="12" cy="13.5" r="7.5"/><path d="M12 13.5V9.5M10 2.5h4M12 2.5V6M18.2 6.8l1.5-1.5"/>`,
  // clock
  clock: `<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>`,
  // thermometer
  thermo: `<path d="M10 14.5V5a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0z"/><path d="M12 9v7"/>`,
  // car (front view)
  car: `<path d="M4.5 13l1.8-5a2 2 0 0 1 1.9-1.4h7.6a2 2 0 0 1 1.9 1.4l1.8 5"/><rect x="3" y="13" width="18" height="5" rx="1.6"/><path d="M5.5 18v2M18.5 18v2"/><circle cx="7.3" cy="15.5" r=".9"/><circle cx="16.7" cy="15.5" r=".9"/>`,
  // up and down arrows
  updown: `<path d="M8 20V4M4 8l4-4 4 4"/><path d="M16 4v16M12 16l4 4 4-4"/>`,
  // a cloud with rain
  rain: `<path d="M7 15.5a4.5 4.5 0 0 1-.4-9 6 6 0 0 1 11.3 1.6A3.7 3.7 0 0 1 17.5 15.5z"/><path d="M8 18.5l-1 2.5M12.5 18.5l-1 2.5M17 18.5l-1 2.5"/>`,
};

/** The glyph `name` at (x, y), `size` px wide, in `color`. */
export function glyph(name, x, y, size, color, width = 1.8) {
  const g = GLYPHS[name];
  if (!g) return "";
  const s = size / 24;
  return `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${g}</g>`;
}
