// Expressive delivery for the ElevenLabs voice: each radio message gets a mood from its situation
// (a car alongside is urgent, a lost place is a let-down, a win is a celebration) and the mood
// becomes ElevenLabs audio tags ([excited], [sighs], [laughs]…). Tags only go to models that
// understand them (Eleven v3 / v4); everything else, the screen and the other voices, never see them.

export type VoiceMood =
  | "neutral"
  | "calm"
  | "urgent"
  | "serious"
  | "stern"
  | "concerned"
  | "excited"
  | "celebrate"
  | "proud"
  | "disappointed"
  | "determined"
  | "relieved"
  | "warm";

/** off: plain text. subtle: tone only. full: tone plus reactions (laughs, sighs, breaths). */
export type ExpressionLevel = "off" | "subtle" | "full";

/** Eleven v3 and v4 (v4 Turbo included) read audio tags; Flash and Multilingual v2 do not. */
export function modelSupportsTags(model: string | null | undefined): boolean {
  return /^eleven_v(3|4)/.test(model ?? "") && model !== "eleven_v3_conversational";
}

const BY_FOLDER: Record<string, VoiceMood> = {
  // traffic
  "Coche Izquierda": "urgent",
  "Coche Derecha": "urgent",
  "Tres en Paralelo": "urgent",
  Libre: "relieved",
  "Trafico Salida Boxes": "urgent",
  "Trafico Rapido Detras": "serious",
  "Trafico Lento Delante": "serious",
  "Trafico Delante": "serious",
  "Coche Delante Cerca": "determined",
  "Presion Detras": "determined",
  // flags
  "Bandera Amarilla": "serious",
  "Full Course Yellow": "serious",
  "Bandera Negra": "stern",
  "Vuelta Cancelada": "stern",
  "Aviso Limites Pista": "stern",
  "Bandera Azul": "serious",
  "Bandera Verde": "determined",
  "Salida Carrera": "determined",
  "Lluvia Inminente": "concerned",
  "Bandera a Cuadros Lider": "determined",
  // car
  "Abandono DNF": "disappointed",
  "Daños Coche": "concerned",
  "Motor Caliente": "concerned",
  "Frenos Calientes": "concerned",
  "Neumaticos Calientes": "concerned",
  "Desgaste Neumaticos": "concerned",
  "Neumaticos Frios": "calm",
  "Gomas en Ventana": "warm",
  "Bloqueo Repetido": "calm",
  "Degradacion Desequilibrada": "calm",
  // strategy
  "Box Esta Vuelta": "serious",
  "Combustible Bajo": "concerned",
  "Energia Virtual Baja": "concerned",
  "Cambiar a Lluvia": "serious",
  "Cambiar a Slicks": "serious",
  "Lift And Coast": "calm",
  "Parada Exitosa": "proud",
  "Rival Boxes": "determined",
  "Caza Rival": "determined",
  "Defensa Rival": "determined",
  "Ventana Parada": "calm",
  "Pista Secandose": "calm",
  // session
  "Posicion Ganada": "excited",
  "Ganadas Incidente": "excited",
  "Posicion Perdida": "disappointed",
  "Lider Carrera": "excited",
  "Mejor Vuelta": "excited",
  "Sector Purpura": "excited",
  "Sector Verde": "warm",
  "Ultima Vuelta": "determined",
  "Tiempo Restante": "determined",
  "Practica Tiempo Restante": "calm",
  "Practica Fin": "warm",
  "Qualy Salida": "determined",
  "Qualy Vuelta Lanzada": "determined",
  "Qualy Vuelta Buena": "excited",
  "Qualy Tiempo Restante": "determined",
  "Qualy Ultima Vuelta": "urgent",
  "Qualy Fin": "proud",
  Victoria: "celebrate",
  Podio: "celebrate",
  "Final Remontada": "celebrate",
  "Top 10": "proud",
  "Final Carrera": "warm",
  "Final Dificil": "disappointed",
  "Final Pesimista": "disappointed",
  "Salida a Pista": "warm",
  "Resumen Vuelta": "calm",
  "Mitad Carrera": "calm",
  // encouragement
  "Batalla Ganada": "celebrate",
  "Animo Defensa Exitosa": "proud",
  "Animo Remontada": "excited",
  "Animo Tramo Final": "determined",
  "Animo Metronomo": "proud",
  "Animo Stint Limpio": "proud",
  "Animo Tras Error": "warm",
  "Duelo Rueda a Rueda": "determined",
  "Perdidas Por Fallo": "disappointed",
  "Salida Caotica": "concerned",
  "Salida Limpia Ganando": "excited",
  "Salida Limpia Solida": "warm",
  "Posicion Recuperada": "excited",
  "Animo Buen Ritmo": "proud",
  "Animo Casi Mejor": "determined",
  "Animo Sigue Asi": "warm",
};

/** The mood of a spotter call (by its folder). */
export function moodOfSpotterCall(folder: string): VoiceMood {
  return BY_FOLDER[folder] ?? "neutral";
}

/** The mood of the engineer's own messages, by radio topic. */
export function moodOfTopic(topic: string): VoiceMood {
  switch (topic) {
    case "penalty":
      return "stern";
    case "damage":
      return "concerned";
    case "rivals":
    case "energyCoach":
      return "determined";
    case "coach":
    case "electronics":
    case "pitEntry":
    case "brief":
      return "calm";
    case "encouragement":
      return "warm";
    default:
      return "neutral";
  }
}

/** Tone tag for each mood (said before the words). */
const TONE: Record<VoiceMood, string | null> = {
  neutral: null,
  calm: "[calm]",
  urgent: "[urgent]",
  serious: "[serious]",
  stern: "[stern]",
  concerned: "[concerned]",
  excited: "[excited]",
  celebrate: "[excited]",
  proud: "[proud]",
  disappointed: "[disappointed]",
  determined: "[determined]",
  relieved: "[relieved]",
  warm: "[warm]",
};

/** Reactions in the "full" level: where and how often (1 = always). */
const REACTION: Partial<Record<VoiceMood, { tag: string; at: "start" | "end"; p: number }>> = {
  celebrate: { tag: "[laughs]", at: "end", p: 0.6 },
  excited: { tag: "[happy gasp]", at: "start", p: 0.25 },
  disappointed: { tag: "[sighs]", at: "start", p: 0.6 },
  relieved: { tag: "[exhales]", at: "start", p: 0.35 },
  concerned: { tag: "[inhales deeply]", at: "start", p: 0.2 },
};

/**
 * The text as it goes to a tag-reading model. Short urgent calls («Izquierda.») keep only the tone:
 * a breath or a laugh there would delay the warning.
 */
export function withExpression(
  text: string,
  mood: VoiceMood | undefined,
  level: ExpressionLevel,
  random: () => number = Math.random,
): string {
  const clean = stripTags(text);
  if (level === "off" || !mood || mood === "neutral" || !clean) return clean;
  const tone = TONE[mood];
  let out = tone ? `${tone} ${clean}` : clean;
  const reaction = REACTION[mood];
  if (level === "full" && reaction && mood !== "urgent" && random() < reaction.p) {
    out = reaction.at === "start" ? `${reaction.tag} ${out}` : `${out} ${reaction.tag}`;
  }
  return out;
}

/** Removes any [tag] (for models and places that must not see them). */
export function stripTags(text: string): string {
  return text.replace(/\[[^\]\n]{1,40}\]/g, "").replace(/\s{2,}/g, " ").trim();
}
