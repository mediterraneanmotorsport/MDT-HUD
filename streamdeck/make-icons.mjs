// Writes the plugin's icons (com.mdt.hud.sdPlugin/imgs/*.svg): the small white icons of the actions
// list (from lib/icons.mjs) and the default face of each key, drawn like the plugin draws them.
// Run again after changing them: node streamdeck/make-icons.mjs
// (src-tauri/src/streamdeck.rs carries these files inside the app: list a new one there too.)

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { glyph } from "./com.mdt.hud.sdPlugin/lib/icons.mjs";
import { COLORS, keySvg } from "./com.mdt.hud.sdPlugin/lib/keyImage.mjs";

const out = join(dirname(fileURLToPath(import.meta.url)), "com.mdt.hud.sdPlugin", "imgs");
mkdirSync(out, { recursive: true });
const write = (name, svg) => writeFileSync(join(out, `${name}.svg`), svg);

/** Actions list icon: the glyph in white on transparent, 40×40 (Stream Deck shows it at 20). */
const small = (name) => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">${glyph(name, 2, 2, 36, "#ffffff", 2)}</svg>`;

const ACTIONS = { abrir: "car", auto: "layers", dato: "gauge", hablar: "mic", pregunta: "ask", sensacion: "wheel", parada: "pump", electronica: "sliders", app: "hud" };
for (const [name, g] of Object.entries(ACTIONS)) write(`act-${name}`, small(g));
write("category", small("flag"));

// The plugin's own icon is the bull (imgs/logo/key.png, streamdeck/build_assets.py).

// Default key faces, shown before the plugin draws.
write("key-dato", keySvg({ accent: "#19d3ff", label: "COMBUST. 30 L", value: "12,4", sub: "vueltas", color: COLORS.green }));
write("key-hablar", keySvg({ accent: "#2ecc71", icon: "mic", lines: [{ text: "HABLAR" }] }));
write("key-pregunta", keySvg({ accent: "#2287ec", icon: "ask", lines: [{ text: "Cómo voy" }] }));
write("key-sensacion", keySvg({ accent: "#ff8c1a", icon: "wheel", lines: [{ text: "SUBVIRA" }, { text: "ENTRADA LENTA" }] }));
write("key-parada", keySvg({ accent: "#ffd400", label: "COMBUST. +5", value: "45 L", sub: "subir" }));
write("key-electronica", keySvg({ accent: "#b06bff", label: "TC ▲", value: "4", sub: "subir" }));
write("key-app", keySvg({ accent: "#ffffff", icon: "report", lines: [{ text: "INFORME" }] }));

console.log(`Iconos escritos en ${out}`);
