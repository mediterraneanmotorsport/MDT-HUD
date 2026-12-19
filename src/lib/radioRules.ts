// The radio's rules as plain functions of the saved settings, so they can be tested without the
// app (radioPolicy.svelte.ts holds the live state and calls these).

export type RadioLevel = "silent" | "essential" | "normal" | "full";

export type RadioTopic =
  // spotter categories ("traffic" is only cars alongside; the rest of the traffic calls are
  // "trafficInfo", so «Silencio» really leaves just the cars alongside)
  | "traffic"
  | "trafficInfo"
  | "flags"
  | "strategy"
  | "car"
  | "session"
  | "encouragement"
  // engineer
  | "brief"
  | "electronics"
  | "pitEntry"
  | "offers"
  | "rivals"
  | "energyCoach"
  | "coach"
  | "damage"
  | "penalty";

export type RadioSession = "practice" | "qualifying" | "race";
export type RadioScope = "all" | RadioSession;

export interface RadioSettings {
  level?: RadioLevel;
  topics?: Partial<Record<string, boolean>>;
  bySession?: Partial<Record<RadioSession, { level?: RadioLevel; topics?: Partial<Record<string, boolean>> }>>;
}

export const RADIO_ORDER: RadioLevel[] = ["silent", "essential", "normal", "full"];

export const RADIO_TOPICS: { id: RadioTopic; label: string; from: RadioLevel }[] = [
  { id: "traffic", label: "Coches al lado", from: "silent" },
  { id: "trafficInfo", label: "Tráfico: otras categorías y rivales cerca", from: "essential" },
  { id: "flags", label: "Banderas y lluvia", from: "essential" },
  { id: "penalty", label: "Sanciones y recordatorio para cumplirlas", from: "essential" },
  { id: "damage", label: "Daños (propone repararlos en la parada)", from: "essential" },
  { id: "car", label: "Estado del coche (gomas frías, motor…)", from: "essential" },
  { id: "offers", label: "Propuestas (subir el TC si llueve…)", from: "essential" },
  { id: "strategy", label: "Avisos de box y energía", from: "normal" },
  { id: "pitEntry", label: "Leer la parada al entrar a boxes", from: "normal" },
  { id: "rivals", label: "Paradas de rivales (undercut / overcut)", from: "normal" },
  { id: "energyCoach", label: "Ahorro de energía para llegar", from: "normal" },
  { id: "electronics", label: "Confirmar cambios de electrónica (TC 6…)", from: "normal" },
  { id: "coach", label: "Coach de vuelta (dónde pierdes tiempo)", from: "normal" },
  { id: "session", label: "Sesión (salida, inicio de tanda…)", from: "normal" },
  { id: "encouragement", label: "Ánimos", from: "normal" },
  { id: "brief", label: "Informes periódicos del ingeniero", from: "full" },
];

const FROM = new Map(RADIO_TOPICS.map((t) => [t.id, t.from]));

/** Spotter calls of the "traffic" category that are about cars alongside. */
const ALONGSIDE = new Set(["Coche Izquierda", "Coche Derecha", "Tres en Paralelo", "Libre", "Libre Detras", "Libre Adelantado", "Libre Te Pasa"]);

/** The radio topic a spotter call belongs to. */
export function topicOfSpotterCall(folder: string, category: string): RadioTopic {
  if (category === "traffic") return ALONGSIDE.has(folder) ? "traffic" : "trafficInfo";
  return category as RadioTopic;
}

/** LMU session kind → the session whose radio settings apply (test day and warm-up count as practice). */
export function radioSessionOf(kind: string | null | undefined): RadioSession | null {
  if (kind === "race") return "race";
  if (kind === "qualifying") return "qualifying";
  if (kind === "practice" || kind === "testDay" || kind === "warmup") return "practice";
  return null;
}

function own(cfg: RadioSettings | undefined, scope: RadioScope) {
  return scope === "all" ? undefined : cfg?.bySession?.[scope];
}

/** The settings in use: the session's own ones if it has them, otherwise the general ones. */
export function activeScopeOf(cfg: RadioSettings | undefined, session: RadioSession | null): RadioScope {
  return session && own(cfg, session) != null ? session : "all";
}

export function levelIn(cfg: RadioSettings | undefined, scope: RadioScope): RadioLevel {
  return own(cfg, scope)?.level ?? cfg?.level ?? "normal";
}

/** In `scope`: the topic's own switch if set, otherwise whether that scope's level includes it. */
export function topicOnIn(cfg: RadioSettings | undefined, topic: RadioTopic, scope: RadioScope): boolean {
  const topics = scope === "all" ? cfg?.topics : (own(cfg, scope)?.topics ?? cfg?.topics);
  const set = topics?.[topic];
  if (set != null) return set;
  return RADIO_ORDER.indexOf(levelIn(cfg, scope)) >= RADIO_ORDER.indexOf(FROM.get(topic) ?? "normal");
}
