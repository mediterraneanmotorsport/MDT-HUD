// The conversation card MDT IA reads before each question (round 6): what kind of session it is,
// what was talked about in the last two minutes (asked by the driver or said by the radio) and the
// last car named. With it, "¿y de qué?" after a penalty call, "¿y su mejor vuelta?" after "¿quién
// va quinto?" or "¿cuánto queda?" in qualifying mean the right thing.
// The card belongs to one session: a new session (or the same one restarted) starts an empty one.
// The text format must match training/intents/ficha.py exactly (the model was trained on it).
// Kept free of Svelte and the DOM so it can be tested on its own (tests/convContext.test.mjs).

export type FichaSession = "carrera" | "clasificacion" | "practica";
export type TopicSource = "piloto" | "radio";

interface Topic {
  intent: string;
  source: TopicSource;
  at: number;
}

/** A topic older than this is no longer what "we are talking about". */
export const TOPIC_TTL_MS = 120_000;
/** Up to this age a topic is "ahora" (just said), after it "antes". */
export const TOPIC_NOW_MS = 30_000;
const MAX_TOPICS = 3;

export function fichaSessionOf(kind: string | null | undefined): FichaSession {
  if (kind === "race") return "carrera";
  if (kind === "qualifying") return "clasificacion";
  return "practica";
}

/** Lower case, no accents, letters and digits only: how the model sees every word. */
export function plainWords(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9ñ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The card as the model reads it, question included (same text as training/intents/ficha.py). */
export function fichaText(
  session: FichaSession,
  topics: { intent: string; source: TopicSource; ageMs: number }[],
  rival: string | null,
  question: string,
): string {
  const t = topics.length
    ? topics.map((x) => `${x.intent} ${x.source} ${x.ageMs <= TOPIC_NOW_MS ? "ahora" : "antes"}`).join(", ")
    : "-";
  return `sesion: ${session}\ntemas: ${t}\nrival: ${rival || "-"}\npregunta: ${question}`;
}

/** Track calls (spotter folders, in plain words) and engineer keys → what they were about. */
const RADIO_TOPICS: Record<string, string | null> = {
  // cars alongside, words of support, the end: nothing to ask about after them
  "coche derecha": null, "coche izquierda": null, "tres en paralelo": null, libre: null, "libre detras": null,
  "libre adelantado": null, "libre te pasa": null, "limitador pit": null, "abandono dnf": null, offer: null,
  "final dificil": null, "final pesimista": null, "final remontada": null, "salida a pista": null,
  // position
  "posicion ganada": "position", "posicion perdida": "position", "posicion recuperada": "position",
  "ganadas incidente": "position", "perdidas por fallo": "position", "batalla ganada": "position",
  "duelo rueda a rueda": "gap_ahead", podio: "position", victoria: "position", "lider carrera": "position", "top 10": "position",
  "salida carrera": "positions_gained", "salida caotica": "positions_gained", "salida limpia ganando": "positions_gained",
  "salida limpia solida": "positions_gained",
  "caza rival": "gap_ahead", "coche delante cerca": "gap_ahead", "defensa rival": "gap_behind", "presion detras": "gap_behind",
  // pace
  "mejor vuelta": "best_lap", "sector purpura": "delta", "sector verde": "delta", "resumen vuelta": "my_pace",
  "bloqueo repetido": "corners", coach: "corners", brief: "summary",
  // session
  "tiempo restante": "race_left", "mitad carrera": "race_left", "final carrera": "race_left", "ultima vuelta": "race_left",
  "bandera a cuadros lider": "race_left",
  "practica tiempo restante": "race_left", "qualy tiempo restante": "race_left", "practica fin": null,
  "qualy ultima vuelta": "lap_chance", "qualy salida": null, "qualy vuelta lanzada": null,
  "qualy vuelta buena": "delta", "qualy fin": "position",
  // flags and rules
  "bandera amarilla": "flags", "bandera verde": "flags", "bandera negra": "penalties", "full course yellow": "flags",
  "bandera azul": "traffic", "aviso limites pista": "track_limits", "vuelta cancelada": "track_limits", penalty: "penalties",
  // traffic
  "trafico delante": "traffic", "trafico lento delante": "traffic", "trafico rapido detras": "traffic",
  // car
  "combustible bajo": "fuel", "energia virtual baja": "energy", "lift and coast": "save_target",
  "desgaste neumaticos": "tyre_wear", "degradacion desequilibrada": "tyre_wear", "gomas en ventana": "tyre_temps",
  "neumaticos frios": "tyre_temps", "neumaticos calientes": "tyre_temps", "frenos calientes": "brakes",
  "motor caliente": "engine", "danos coche": "damage", electronics: "electronics",
  // weather
  "cambiar a lluvia": "weather", "cambiar a slicks": "weather", "lluvia inminente": "weather", "pista secandose": "weather",
  // pit
  "box esta vuelta": "pit_when", "ventana parada": "pit_when", "entrada boxes": "pit_plan", "salida boxes": "pit_rejoin",
  "salida pit lane": "pit_rejoin", "trafico salida boxes": "pit_rejoin", "parada exitosa": "pit_rejoin",
  "rival boxes": "stops_pending",
};

/**
 * What a radio message was about, as an intent id (null: nothing to ask about, like a word of
 * support or a car alongside). From its key (spotter folder or engineer topic) and its words.
 */
export function topicOfRadio(key: string | null | undefined, text: string): string | null {
  const k = plainWords(`${key ?? ""}`);
  if (Object.hasOwn(RADIO_TOPICS, k)) return RADIO_TOPICS[k];
  if (/^animo/.test(k)) return null;
  const t = plainWords(text);
  const both = `${k} ${t}`;
  if (/sancion|penaliz|drive ?through|stop ?(and )?go|stop go/.test(both)) return "penalties";
  if (/limites? de pista|track ?limits|aviso de limites/.test(both)) return "track_limits";
  if (/bandera|amarilla|full course|safety|neutraliz/.test(both)) return "flags";
  if (/\bcoach\b|frenada|curva/.test(both)) return "corners";
  if (/electroni|\btc\b|\babs\b|mapa|reparto/.test(k)) return "electronics";
  if (/lluvia|llover|mojad|seca(ndo)?\b|clima|weather|slicks/.test(both)) return "weather";
  if (/dano|danos|aero|suspension|reparar|damage/.test(both)) return "damage";
  if (/temperatura de (las )?(gomas|ruedas|neumaticos)|gomas (frias|calientes)|neumaticos (frios|calientes)/.test(both)) return "tyre_temps";
  if (/desgaste|gomas|neumaticos|ruedas|tyre/.test(both)) return "tyre_wear";
  if (/frenos?\b|discos/.test(both)) return "brakes";
  if (/motor|agua|aceite|sobrecalent/.test(both)) return "engine";
  if (/energia|virtual|bateria/.test(both)) return "energy";
  if (/combustible|gasolina|fuel|litros/.test(both)) return "fuel";
  if (/ahorr|lift|levanta/.test(both)) return "save_target";
  if (/ventana|parada|boxes|\bpit\b|entra(r)? (a|en) box/.test(both)) return "pit_when";
  if (/hypercar|prototipo|doblad|trafico|azul|\bgt\b|lmp/.test(both)) return "traffic";
  if (/ultima vuelta|tramo final|quedan? \w+ (minutos|vueltas)|final de (la )?(carrera|sesion)/.test(both)) return "race_left";
  if (/record|mejor vuelta|vuelta rapida/.test(both)) return "best_lap";
  if (/ritmo|metronomo|constante/.test(both)) return "my_pace";
  if (/detras|te ataca|defiende|defensa|presion/.test(both)) return "gap_behind";
  if (/delante|le recortas|a tiro|ataca/.test(both)) return "gap_ahead";
  if (/posicion|\bp\d+\b|puesto|lider|ganad|perdid|adelant/.test(both)) return "position";
  return null;
}

/**
 * What the driver asked, as an intent id, from what answered it: the model's label ("fuel · 98% ·
 * 60 ms", "rival|garcia"), a rule ("compuesto (regla)") or the pit assistant.
 */
export function topicOfAnswer(lastIntent: string): string | null {
  const s = lastIntent.trim();
  if (!s) return null;
  if (s.startsWith("compuesto")) return "tyre_compound";
  if (s.startsWith("posición") || s.startsWith("posicion")) return "place_car";
  if (s.startsWith("asistente parada") || s.startsWith("orden boxes")) return "pit_plan";
  if (s.startsWith("electrónica") || s.startsWith("electronica")) return "electronics";
  if (s.startsWith("setup sensación") || s.startsWith("setup sensacion")) return "setup_feel";
  if (s.startsWith("setup antes")) return "setup_compare";
  if (s.startsWith("setup (")) return "setup_advice";
  const label = s.split(" ·")[0].split("+")[0].split("|")[0].trim();
  if (!/^[a-z_]+$/.test(label) || label === "unknown" || label === "thanks" || label === "repeat") return null;
  return label;
}

/**
 * Short questions that mean one thing when nothing was talked about before: "¿cuántas vueltas?" is
 * the laps left. With topics on the card the model decides ("¿cuántas vueltas?" after the fuel is
 * fuel laps). Null when the question is not one of them. `q` in plain words.
 */
/**
 * "¿Hay alguien ahí?", "¿me oyes?" (a radio check) and a bare "hola": a fixed answer before the
 * model, which read "¿hay alguien ahí?" as a traffic question. Whole phrases only, so "¿hay alguien
 * detrás?" still goes to the model. `q` is normalised (lower case, no accents or punctuation).
 */
export function smallTalkReply(q: string): string | null {
  const t = q.replace(/\s+/g, " ").trim().replace(/ (?:ingeniero|tio|por favor)$/, "");
  if (/^(?:oye |eh |a ver )?(?:hay alguien(?: ahi)?|alguien me (?:oye|escucha)|me (?:oyes|escuchas|recibes|copias)|radio check|prueba de radio|probando(?: radio)?|estas ahi|sigues ahi|hay radio)$/.test(t)) {
    return "Aquí estoy, te recibo alto y claro.";
  }
  if (/^(?:hola|buenas|buenas (?:tardes|noches|dias)|hey|hola que tal|que tal|hola buenas)$/.test(t)) {
    return "Hola, te escucho. Dime.";
  }
  return null;
}

export function bareQuestionIntent(q: string, hasTopics: boolean): string | null {
  if (hasTopics) return null;
  const s = plainWords(q);
  if (/^(?:y |oye |a ver |venga )?cuantas vueltas(?: (?:quedan|faltan|nos quedan|me quedan|quedan de carrera|faltan para el final))?(?: tio| ingeniero| por favor)?$/.test(s)) {
    return "race_left";
  }
  return null;
}

export class ConversationContext {
  private topics: Topic[] = [];
  private rival: { name: string; at: number } | null = null;
  private sessionKey = "";
  private lastEt = 0;

  /** Every snapshot: a different session, or the same one restarted, starts an empty card. */
  updateSession(track: string, kind: string, currentEt: number) {
    const key = `${track}|${kind}`;
    if (key !== this.sessionKey || currentEt + 30 < this.lastEt) {
      this.sessionKey = key;
      this.reset();
    }
    this.lastEt = currentEt;
  }

  reset() {
    this.topics = [];
    this.rival = null;
  }

  note(intent: string | null, source: TopicSource, now = Date.now()) {
    if (!intent) return;
    this.topics = this.topics.filter((t) => t.intent !== intent);
    this.topics.push({ intent, source, at: now });
    if (this.topics.length > 8) this.topics.shift();
  }

  /** The last car talked about: its driver's surname. */
  noteRival(driver: string | null | undefined, now = Date.now()) {
    const name = plainWords(driver ?? "").split(" ").at(-1) ?? "";
    if (name) this.rival = { name, at: now };
  }

  /** Is anything on the card now (a topic of the last two minutes)? */
  hasTopics(now = Date.now()): boolean {
    return this.topics.some((t) => now - t.at <= TOPIC_TTL_MS);
  }

  text(kind: string | null | undefined, question: string, now = Date.now()): string {
    const live = this.topics
      .filter((t) => now - t.at <= TOPIC_TTL_MS)
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_TOPICS)
      .map((t) => ({ intent: t.intent, source: t.source, ageMs: now - t.at }));
    const rival = this.rival && now - this.rival.at <= TOPIC_TTL_MS ? this.rival.name : null;
    return fichaText(fichaSessionOf(kind), live, rival, plainWords(question));
  }
}
