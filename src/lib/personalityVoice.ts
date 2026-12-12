// Personality-aware phrasing layer for MDT IA answers (all 4 built-in personalities + custom).
// Never alters or invents a single telemetry number: it only adapts the tone, acknowledgements,
// and short radio openers/closers so the engineer sounds consistent in BOTH spontaneous spotter
// calls AND answers to the driver's voice questions.

export type BuiltInTone = "wec_pro" | "motivator" | "strategist" | "streamer_hype";
export type ReplyMood = "good" | "warn" | "neutral";

const lastUsed = new Map<string, number>();

function pick(key: string, items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  const prev = lastUsed.get(key) ?? -1;
  const idx = (prev + 1 + Math.floor(Math.random() * (items.length - 1))) % items.length;
  lastUsed.set(key, idx);
  return items[idx];
}

/** Resolves built-in or custom personality id (+ optional custom prompt) to a base tone. */
export function resolveTone(personality?: string, customPrompt?: string): BuiltInTone {
  const p = (personality || "wec_pro").toLowerCase();
  if (p === "motivator" || p === "strategist" || p === "streamer_hype" || p === "wec_pro") {
    return p;
  }
  const hint = (customPrompt || "").toLowerCase();
  if (/xokas|streamer|caotic|vacilon|hermano|gallego|macarra|colega/.test(hint)) return "streamer_hype";
  if (/motivad|energic|anim|entusias|cercan/.test(hint)) return "motivator";
  if (/estrateg|analitic|frio|tecnic|resistencia/.test(hint)) return "strategist";
  return "wec_pro";
}

const ACK_LINES: Record<BuiltInTone, Record<"thanks" | "repeat_ask" | "unknown", string[]>> = {
  wec_pro: {
    thanks: ["Recibido, a seguir así.", "Copiado, mantén el foco.", "Entendido, buen trabajo."],
    repeat_ask: ["No te he copiado bien, repítemelo.", "Se cortó la radio, dime otra vez.", "No te entendí, repite cuando puedas."],
    unknown: ["Ese dato no lo tengo ahora mismo.", "Eso no me llega por telemetría.", "De eso no tengo información en el muro."],
  },
  motivator: {
    thanks: ["¡Para eso estamos, sigue empujando!", "¡Vamos, tú a lo tuyo que vas genial!", "Nada crack, cabeza fría y a por ellos."],
    repeat_ask: ["Se cortó un poco la radio, ¡repítemelo!", "No te pillé bien esa, dímelo otra vez.", "Repite cuando puedas, ¡que te escucho!"],
    unknown: ["Ese dato no me llega, pero tú sigue apretando.", "Eso no lo veo en pantalla, céntrate en tu ritmo."],
  },
  strategist: {
    thanks: ["Copiado, seguimos con el plan.", "Recibido, ejecución limpia.", "Entendido, mantenemos la estrategia."],
    repeat_ask: ["Radio entrecortada, repite para confirmar datos.", "No te he copiado, repite la consulta."],
    unknown: ["No dispongo de ese parámetro en telemetría.", "Ese dato queda fuera de la hoja de sesión."],
  },
  streamer_hype: {
    thanks: ["Nada hermano, a reventar la pista.", "De nada crack, tú dale caña.", "Venga tío, sigue así que estás on fire."],
    repeat_ask: ["Qué dices hermano, no te he entendido nada, repite.", "Se ha cortado tío, dilo otra vez.", "Habla claro crack que con el motor no te oigo."],
    unknown: ["Ni idea hermano, eso no sale aquí.", "Eso no me lo da el juego tío, pregunta otra cosa."],
  },
};

/** Varied radio acknowledgement matching the active engineer personality. */
export function personalityAck(
  kind: "thanks" | "repeat_ask" | "unknown",
  personality?: string,
  customPrompt?: string,
): string {
  const tone = resolveTone(personality, customPrompt);
  return pick(`ack:${tone}:${kind}`, ACK_LINES[tone][kind]);
}

/** Infers whether an answer is good news, a warning, or neutral telemetry. */
export function inferMood(intent: string, text: string): ReplyMood {
  const t = text.toLowerCase();
  if (
    /no llegas|toca parar|tendrás que parar|empiezan a sufrir|pasadas de temperatura|algo altos|calentando|ojo|pendiente|sanción|sanciones|drive-through|stop and go|amarilla justo en tu sector|full course yellow|cediendo|más lento|has perdido/.test(
      t,
    )
  ) {
    return "warn";
  }
  if (
    /lideras|líder eres tú|vas líder|en cabeza|más rápido|por debajo de tu mejor|llegas con margen|llegas sin parar|mucha vida|buena ventana|sin daños|pista limpia|has ganado|mejor nivel/.test(
      t,
    ) ||
    intent === "best_lap"
  ) {
    return "good";
  }
  return "neutral";
}

function lowerFirst(s: string): string {
  if (!s || /^P\d|^TC\b|^ABS\b/.test(s)) return s;
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/**
 * Wraps a factual telemetry reply with the active personality's natural radio voice.
 * Leaves `wec_pro` crisp and untouched; enriches `motivator`, `strategist`, and `streamer_hype`
 * without ever altering any number or fact.
 */
export function styleReply(
  text: string,
  intent: string,
  personality?: string,
  customPrompt?: string,
): string {
  const clean = text.trim();
  if (!clean) return clean;
  const tone = resolveTone(personality, customPrompt);
  if (tone === "wec_pro") return clean;

  const mood = inferMood(intent, clean);

  if (tone === "motivator") {
    if (mood === "good") {
      return pick("sty:mot:good", [
        `¡Vamos! ${clean}`,
        `${clean} ¡Sigue apretando así!`,
        `¡Qué grande! ${clean}`,
        `${clean} ¡Estás volando!`,
      ]);
    }
    if (mood === "warn") {
      return pick("sty:mot:warn", [
        `Cabeza fría. ${clean} Tú lo controlas.`,
        `Tranquilo, ${lowerFirst(clean)} A gestionarlo bien.`,
        `${clean} Confía en tu ritmo.`,
      ]);
    }
    return pick("sty:mot:neu", [
      `${clean} ¡A por ellos!`,
      `Ahí lo tienes: ${lowerFirst(clean)}`,
      `${clean} Sigue empujando.`,
    ]);
  }

  if (tone === "strategist") {
    if (mood === "good") {
      return pick("sty:str:good", [
        `Según el plan: ${lowerFirst(clean)}`,
        `${clean} Escenario óptimo.`,
        `Todo en ventana: ${lowerFirst(clean)}`,
      ]);
    }
    if (mood === "warn") {
      return pick("sty:str:warn", [
        `Atento a la gestión: ${lowerFirst(clean)}`,
        `${clean} Prioriza conservar ahora.`,
        `Dato clave de estrategia: ${lowerFirst(clean)}`,
      ]);
    }
    return pick("sty:str:neu", [
      `Dato de muro: ${lowerFirst(clean)}`,
      `${clean}`,
      `${clean} Seguimos el plan.`,
    ]);
  }

  // streamer_hype
  if (mood === "good") {
    return pick("sty:hyp:good", [
      `¡Vamooos hermano! ${clean}`,
      `${clean} ¡A reventar el crono!`,
      `Pero qué barbaridad crack: ${lowerFirst(clean)}`,
      `¡Brutal tío! ${clean}`,
    ]);
  }
  if (mood === "warn") {
    return pick("sty:hyp:warn", [
      `Espabila hermano: ${lowerFirst(clean)}`,
      `No me la líes tío: ${lowerFirst(clean)}`,
      `Ojo eh, ${lowerFirst(clean)} Céntrate.`,
    ]);
  }
  return pick("sty:hyp:neu", [
    `A ver hermano: ${lowerFirst(clean)}`,
    `Escucha crack, ${lowerFirst(clean)}`,
    `${clean} Dale caña.`,
  ]);
}
