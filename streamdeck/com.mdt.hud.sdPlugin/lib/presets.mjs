// Ready-made texts and choices for the keys. The property inspector (pi.html) gets these lists
// from the plugin, so they live only here.

/** Questions for the engineer ([name, key text, words said, icon]): the same words the radio understands (training/intents/catalog.py). */
export const QUESTIONS = {
  summary: ["¿Cómo voy?", "Cómo voy", "cómo voy", "report"],
  fuel: ["¿Combustible?", "Combustible", "cómo voy de combustible", "pump"],
  energy: ["¿Energía?", "Energía", "cuánta energía me queda", "battery"],
  gap_ahead: ["¿Al de delante?", "Delante", "a cuánto tengo al de delante", "updown"],
  gap_behind: ["¿Al de detrás?", "Detrás", "a cuánto tengo al de detrás", "updown"],
  position: ["¿Posición?", "Posición", "en qué posición voy", "flag"],
  race_left: ["¿Cuánto queda?", "Queda", "cuánto queda de carrera", "gauge"],
  pit_when: ["¿Cuándo paro?", "Parada", "cuándo me conviene parar", "pump"],
  tyre_wear: ["¿Desgaste?", "Desgaste", "cómo van las gomas de desgaste", "tyre"],
  tyre_temps: ["¿Temperaturas de gomas?", "Temp. gomas", "cómo van las temperaturas de los neumáticos", "tyre"],
  setup: ["¿Qué cambio del setup?", "Setup", "qué cambiarías del setup", "wrench"],
  setup_compare: ["¿Ha mejorado el cambio de setup?", "Cambio setup", "ha mejorado el coche con el cambio de setup", "wrench"],
};

/** What the driver feels in the car: phrases the setup advisor reads (src/lib/setupAdvisor.ts readFeeling). */
export const FEELINGS = {
  under_entry_slow: ["Subvira al entrar (curvas lentas)", "SUBVIRA|ENTRADA LENTA", "el coche subvira a la entrada de las curvas lentas"],
  under_entry_fast: ["Subvira al entrar (curvas rápidas)", "SUBVIRA|ENTRADA RÁPIDA", "el coche subvira a la entrada de las curvas rápidas"],
  under_mid_slow: ["Subvira en el medio (lentas)", "SUBVIRA|MEDIO LENTA", "el coche subvira en el medio de las curvas lentas"],
  under_mid_fast: ["Subvira en el medio (rápidas)", "SUBVIRA|MEDIO RÁPIDA", "el coche subvira en el medio de las curvas rápidas"],
  under_exit: ["Subvira al salir", "SUBVIRA|SALIDA", "el coche subvira a la salida de las curvas"],
  over_entry: ["Sobrevira al entrar", "SOBREVIRA|ENTRADA", "el coche sobrevira a la entrada de las curvas"],
  over_mid_fast: ["Sobrevira en el medio (rápidas)", "SOBREVIRA|MEDIO RÁPIDA", "el coche sobrevira en el medio de las curvas rápidas"],
  over_exit_slow: ["Patina al acelerar (curvas lentas)", "PATINA|SALIDA LENTA", "patina al acelerar a la salida de las curvas lentas"],
  over_exit_fast: ["Sobrevira al salir (rápidas)", "SOBREVIRA|SALIDA RÁPIDA", "el coche sobrevira a la salida de las curvas rápidas"],
  braking: ["Inestable en la frenada", "FRENADA|INESTABLE", "el coche está inestable al frenar"],
  bumps: ["Rebota en pianos y baches", "REBOTA|PIANOS", "el coche rebota en los pianos y en los baches"],
  topspeed: ["Me falta punta", "FALTA|PUNTA", "me falta velocidad punta en la recta"],
};

/** App actions: id → [name in the list, key text, icon, frame colour]. */
export const APP_ACTIONS = {
  report: ["Informe del ingeniero", "INFORME", "report", "#ffffff"],
  repeat: ["Repetir el último mensaje", "REPITE", "repeat", "#19d3ff"],
  stop_talking: ["Callar al ingeniero ahora", "CALLA", "mute", "#ff4d4d"],
  radio_silence: ["Radio en silencio / activa", "RADIO", "radio", "#ff8c1a"],
  energy_finish: ["Energía justa para acabar (parada)", "ENERGÍA|ACABAR", "battery", "#2ecc71"],
  toggle_overlay: ["Mostrar / ocultar el HUD", "HUD", "hud", "#ffffff"],
  next_profile: ["Siguiente perfil del HUD", "PERFIL", "layers", "#b06bff"],
  toggle_broadcast: ["Modo retransmisión", "TV", "tv", "#ff3df2"],
  toggle_fx: ["FX de cámara", "FX", "camera", "#ffd400"],
};

/** Pit menu rows a key can change (PMC ids, src/lib/pitVoice.ts). */
export const PIT_ROWS = {
  1: ["Combustible", "COMBUST."],
  6: ["Energía virtual", "ENERGÍA"],
  8: ["Neumáticos", "NEUMÁT."],
  2: ["Reparar daños", "DAÑOS"],
  35: ["Cambiar frenos", "FRENOS"],
  7: ["Relación de carburante", "RATIO"],
  5: ["Piloto", "PILOTO"],
};

/** Steps of a pit key: how many options it moves per press. */
export const PIT_STEPS = { "1": "+1", "5": "+5", "10": "+10", "-1": "−1", "-5": "−5", "-10": "−10" };
