// Radio answers for the intent model's labels (training/intents/catalog.py): the model only says
// WHAT the driver asked; every number here comes from the telemetry, the session log and the pit
// calculations, so nothing is invented. Short, radio length. Null = the caller answers it
// (repeat, thanks, corner coach, programmed stop) or there is nothing to say.

import { penaltyKindEs, penaltyReasonEs } from "./format";
import { personalityAck, styleReply } from "./personalityVoice";
import { FieldTracker, rejoinAfterStop, roadGapBehind } from "./raceStrategy";
import { lapClock, SessionLog } from "./sessionSheet";
import { evaluateRainTyreStrategy, isPrivateQualifying } from "./spotterFilters";
import { TYRE_COLD_BELOW, TYRE_HOT_FROM } from "./tyreWindow";
import type { Snapshot, Vehicle } from "./types";

/** Short-term conversational memory so follow-up questions ("¿y cuántas paradas lleva?", "¿y si aguanto una vuelta?") know the context. */
export interface ConversationMemory {
  lastRivalId?: number;
  lastRivalAt?: number;
  lastTopic?: "rival" | "pit" | "tyres" | "weather";
  lastTopicAt?: number;
  lastIntent?: string;
  /** Driver of `lastRivalId`, for the conversation card. */
  lastRivalName?: string;
}

export interface AnswerContext {
  snap: Snapshot | null;
  field: FieldTracker;
  log: SessionLog;
  /** Stop time as programmed in LMU's pit menu, s. */
  standing: number;
  /** The driver's words, for a rival name the model did not copy exactly. */
  question?: string;
  /** Penalties race control gave in this session (time penalties never show as pending). */
  given?: { kind: string; seconds: number; reason: string }[];
  /** Optional short-term conversational memory (mutated with last discussed rival/intent). */
  memory?: ConversationMemory;
  /** Active engineer personality id ("wec_pro", "motivator", "strategist", "streamer_hype", or custom). */
  personality?: string;
  /** Optional custom personality systemPrompt to infer tone for custom personalities. */
  customPrompt?: string;
}

const lastPicked = new Map<string, number>();

/** Picks a natural phrasing variant without repeating the exact same wording twice in a row. */
function pickReply(key: string, variants: string[]): string {
  if (variants.length <= 1) return variants[0] ?? "";
  const prev = lastPicked.get(key) ?? -1;
  const idx = (prev + 1 + Math.floor(Math.random() * (variants.length - 1))) % variants.length;
  lastPicked.set(key, idx);
  return variants[idx];
}

function rememberRival(ctx: AnswerContext, v: Vehicle | null | undefined) {
  if (!ctx.memory || !v || v.isPlayer) return;
  ctx.memory.lastRivalId = v.id;
  ctx.memory.lastRivalName = v.driver;
  ctx.memory.lastRivalAt = Date.now();
  ctx.memory.lastTopic = "rival";
  ctx.memory.lastTopicAt = Date.now();
}

function rememberTopic(ctx: AnswerContext, topic: "pit" | "tyres" | "weather") {
  if (!ctx.memory) return;
  ctx.memory.lastTopic = topic;
  ctx.memory.lastTopicAt = Date.now();
}

/** Natural varied radio acknowledgements matching the active personality. */
export function radioAck(kind: "thanks" | "repeat_ask" | "unknown", personality?: string, customPrompt?: string): string {
  return personalityAck(kind, personality, customPrompt);
}

/** Labels the caller handles with the existing radio code. */
export const CALLER_INTENTS = new Set(["repeat", "thanks", "corners", "pit_plan"]);

const raceTime = (v: Vehicle, lap: number) => v.lapsBehindLeader * lap + v.timeBehindLeader;
/** "2 coma 7" (what the voice says well). */
const one = (s: number) => {
  const a = Math.round(Math.abs(s) * 10) / 10;
  // A gap over a minute: "1 minuto y 1 coma 2", not "61 coma 2".
  if (a >= 60) {
    const m = Math.floor(a / 60);
    const rest = Math.round((a - m * 60) * 10) / 10;
    return `${m} ${m === 1 ? "minuto" : "minutos"}${rest > 0 ? ` y ${String(rest).replace(".", " coma ")}` : ""}`;
  }
  return String(a).replace(".", " coma ");
};
const pct = (x: number) => `${Math.round(x * 100)} por ciento`;
const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();
/** A lap time as said on the radio: "3 29 coma 8". */
const sayLap = (s: number) => {
  if (!(s > 0)) return "sin tiempo";
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  // "1 8 coma 5" sounds like a different time: say the minute when the seconds are below ten.
  return m > 0 ? (sec < 10 ? `${m} minuto ${one(sec)}` : `${m} ${one(sec)}`) : one(s);
};

interface Field {
  me: Vehicle;
  rivals: { v: Vehicle; gap: number }[];
  lap: number;
}

function classField(ctx: AnswerContext): Field | null {
  const snap = ctx.snap;
  const me = snap?.vehicles.find((v) => v.isPlayer);
  if (!snap || !me) return null;
  const lap = snap.strategy.avgLapTime > 0 ? snap.strategy.avgLapTime : ctx.field.pace(me) || 100;
  // Practice and qualifying are ranked by best lap: the race gaps LMU sends there are meaningless
  // (they said "3 minutes ahead" for a car a few tenths quicker). Gap = difference in best laps.
  if (snap.session?.kind !== "race") {
    const rivals =
      me.bestLap > 0
        ? snap.vehicles
            .filter((v) => !v.isPlayer && v.class === me.class && v.bestLap > 0)
            .map((v) => ({ v, gap: v.bestLap - me.bestLap }))
            .sort((a, b) => a.gap - b.gap)
        : [];
    return { me, rivals, lap };
  }
  const mine = raceTime(me, lap);
  const rivals = snap.vehicles
    .filter((v) => !v.isPlayer && v.class === me.class && v.finishStatus === 0)
    .map((v) => ({ v, gap: raceTime(v, lap) - mine }))
    .sort((a, b) => a.gap - b.gap);
  return { me, rivals, lap };
}

/** The car a rival label names: dorsal, brand/model or driver, best match. */
/** Edit distance, for names the speech recognition spells its own way ("Lesniak" / "lesniac"). */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}

/** Question words that are never part of a name. */
const NOT_NAMES = new Set(
  "el la los las coche numero del de que como cuanto cuantas cuantos esta va lleva donde ha a me mi tu y en por con quien rival ritmo paradas parado gomas posicion saca pillando anda rapido lento mas menos yo hueco".split(" "),
);

export function findRival(snap: Snapshot | null, said: string): Vehicle | null {
  if (!snap) return null;
  const words = norm(said)
    .replace(/[^a-z0-9ñ ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !NOT_NAMES.has(w));
  const numbers: Record<string, string> = { uno: "1", dos: "2", tres: "3", cuatro: "4", cinco: "5", seis: "6", siete: "7", ocho: "8", nueve: "9", diez: "10", once: "11", doce: "12" };
  let best: Vehicle | null = null;
  let bestScore = 0;
  for (const v of snap.vehicles) {
    if (v.isPlayer) continue;
    const num = String(Number(v.number || "") || "");
    const names = norm(`${v.driver} ${v.team}`).replace(/[^a-z0-9ñ ]+/g, " ").split(/\s+/).filter((n) => n.length >= 3);
    const text = norm(`${v.driver} ${v.team} ${v.model} ${v.vehicle}`);
    let score = 0;
    for (const w of words) {
      const n = numbers[w] ?? w;
      if (/^\d+$/.test(n)) {
        if (n === num) score += 3;
      } else if (w.length >= 3 && text.includes(w)) {
        score += 2;
      } else if (w.length >= 4 && names.some((name) => editDistance(w, name) <= (name.length >= 7 ? 2 : 1))) {
        score += 1.5; // close enough: speech recognition misspelt the surname
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best;
}

// ------------------------------------------------------------------ cars named by their position

const ORDINALS: Record<string, number> = {};
[
  ["primer", "primero", "primera"],
  ["segundo", "segunda"],
  ["tercer", "tercero", "tercera"],
  ["cuarto", "cuarta"],
  ["quinto", "quinta"],
  ["sexto", "sexta"],
  ["septimo", "septima", "setimo", "setima"],
  ["octavo", "octava"],
  ["noveno", "novena"],
  ["decimo", "decima"],
  ["undecimo", "undecima", "onceavo", "onceava", "decimoprimero", "decimoprimer"],
  ["duodecimo", "duodecima", "doceavo", "doceava", "decimosegundo"],
  ["decimotercero", "decimotercer", "treceavo", "treceava"],
  ["decimocuarto", "decimocuarta", "catorceavo", "catorceava"],
  ["decimoquinto", "decimoquinta", "quinceavo", "quinceava"],
  ["decimosexto", "dieciseisavo"],
  ["decimoseptimo", "diecisieteavo"],
  ["decimoctavo", "dieciochoavo"],
  ["decimonoveno", "diecinueveavo"],
  ["vigesimo", "vigesima", "veinteavo"],
].forEach((words, i) => words.forEach((w) => (ORDINALS[w] = i + 1)));

const CARDINALS: Record<string, number> = {
  uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
  once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18,
  diecinueve: 19, veinte: 20,
};

const asNumber = (w: string): number | null => (/^\d{1,2}$/.test(w) ? Number(w) : (CARDINALS[w] ?? ORDINALS[w] ?? null));

/**
 * The position a question asks about: "quién va en quinta posición", "en qué tiempos rueda el
 * décimo", "a cuánto está el P5", "el que va tercero", "puesto diez de la general".
 * Returns null when the question names no position (then it is about a car by name, or about me).
 */
export function placeAsked(question: string): { place: number; overall: boolean } | null {
  const q = norm(question).replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim();
  const overall = /\bgeneral\b|\babsolut/.test(q);
  const w = "([a-z]+|\\d{1,2})";
  const patterns = [
    // "me han puesto 20 segundos" is the verb, not a position.
    new RegExp(`(?<!\\b(?:han|ha|he|has|hemos|habeis|me|te|se|le|lo|les) )\\b(?:posicion|puesto|lugar|plaza)(?: numero)? ${w}\\b(?! segundo)`), // "posición cinco", "puesto 10"
    new RegExp(`\\b${w} (?:posicion|puesto|lugar|plaza)\\b`), // "quinta posición", "5 puesto"
    /\bp ?(\d{1,2})\b/, // "P5", "p 10"
    /\bpe (\w+)\b/, // "pe cinco" (speech recognition)
    // "el décimo", "va quinto", "la tercera"; "segundo" only like that ("a cuántos segundos" is time)
    // ...but not "la primera curva", "el segundo sector", "la segunda parada".
    /\b(?:el|la|al|del|va|esta|que va|quien va|anda|rueda) ([a-z]+)\b(?! (?:curva|frenada|vuelta|sector|parada|chicane|recta|stint|tanda|marcha|piloto))/,
  ];
  for (const re of patterns) {
    for (const m of q.matchAll(new RegExp(re, "g"))) {
      const word = m[1];
      const n = re === patterns[4] ? ORDINALS[word] ?? null : asNumber(word);
      if (n && n >= 1 && n <= 60) return { place: n, overall };
    }
  }
  return null;
}

/** Answers a question about the car in a given position, or null if it names no position. */
export function answerAtPlace(question: string, ctx: AnswerContext): string | null {
  const asked = placeAsked(question);
  if (!asked) return null;
  const snap = ctx.snap;
  const me = snap?.vehicles.find((v) => v.isPlayer);
  if (!snap || !me) return "No tengo datos: no estás en pista.";
  const { place, overall } = asked;
  const pick = (v: Vehicle) => (overall ? v.place : v.classPlace);
  const car = snap.vehicles.find((v) => pick(v) === place && (overall || v.class === me.class));
  const where = overall ? `P${place} de la general` : `P${place} de tu clase`;
  if (!car) return `No hay nadie en ${where}.`;
  if (car.isPlayer) return `En ${where} vas tú.`;
  rememberRival(ctx, car);
  const q = norm(question);
  const f = classField(ctx);
  const r = f?.rivals.find((x) => x.v === car);
  const gap = r ? (r.gap < 0 ? `a ${one(r.gap)} delante de ti` : `a ${one(r.gap)} detrás de ti`) : "";
  // "Su mejor vuelta / mejor tiempo": that first.
  if (/\bmejor (tiempo|vuelta|marca|crono)|\bvuelta rapida\b/.test(q) && car.bestLap > 0) {
    const diff = me.bestLap > 0 ? car.bestLap - me.bestLap : 0;
    const vs = Math.abs(diff) >= 0.05 ? (diff < 0 ? `, ${one(diff)} mejor que la tuya` : `, ${one(diff)} peor que la tuya`) : "";
    return styleReply(`${car.driver}, ${where}: mejor vuelta ${sayLap(car.bestLap)}${vs}.`, "place_car", ctx.personality, ctx.customPrompt);
  }
  // Lap times: "en qué tiempos rueda", "qué ritmo lleva".
  if (/tiempo|ritmo|rodando|rueda|vuelta|rapido|lento|marca|crono/.test(q)) {
    const pace = ctx.field.pace(car) || car.lastLap;
    const mine = ctx.field.pace(me) || me.lastLap;
    let vs = "";
    if (pace > 0 && mine > 0 && Math.abs(pace - mine) >= 0.05) {
      vs = pace < mine ? `, ${one(mine - pace)} más rápido que tú` : `, ${one(pace - mine)} más lento que tú`;
    }
    const best = car.bestLap > 0 ? `, mejor ${sayLap(car.bestLap)}` : "";
    return styleReply(`${car.driver}, ${where}: rueda en ${sayLap(pace)}${vs}${best}.`, "place_car", ctx.personality, ctx.customPrompt);
  }
  if (/parad|boxes|pit|gomas|neumatic/.test(q)) {
    return styleReply(`${car.driver}, ${where}: ${car.numPitstops} ${car.numPitstops === 1 ? "parada" : "paradas"}${car.inPits ? ", ahora en boxes" : ""}.`, "place_car", ctx.personality, ctx.customPrompt);
  }
  return styleReply(`En ${where} va ${car.driver}${car.class !== me.class ? ` (${car.class})` : ""}${gap ? `, ${gap}` : ""}.`, "place_car", ctx.personality, ctx.customPrompt);
}

/**
 * Resolves a conversational follow-up question referring to the rival, pit strategy, or tyres
 * we were just discussing (within 45 s):
 * - Rival: "¿y cuántas paradas lleva?", "¿en qué tiempos rueda?", "¿le estoy recortando?"
 * - Pit: "¿y si aguanto una vuelta más?", "¿cuánto cuesta?", "¿quién falta por parar?"
 * - Tyres: "¿y cuánto aguantan?", "¿y de temperatura?", "¿y de presiones?"
 */
export function answerFollowUp(question: string, ctx: AnswerContext): string | null {
  const raw = answerFollowUpRaw(question, ctx);
  return raw ? styleReply(raw, ctx.memory?.lastTopic ?? "follow_up", ctx.personality, ctx.customPrompt) : null;
}

function answerFollowUpRaw(question: string, ctx: AnswerContext): string | null {
  const mem = ctx.memory;
  if (!mem) return null;
  const now = Date.now();
  const snap = ctx.snap;
  if (!snap?.player) return null;
  // If the driver named a new position or a different rival explicitly, let the normal path handle it.
  if (placeAsked(question)) return null;
  const named = findRival(snap, question);
  if (named && named.id !== mem.lastRivalId) return null;

  const q = norm(question).replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim();

  // 1. Pit / strategy follow-up (e.g. "¿y si aguanto una vuelta más?", "¿y cuánto cuesta?")
  if (mem.lastTopic === "pit" && mem.lastTopicAt && now - mem.lastTopicAt <= 45_000) {
    if (/\b(aguant\w*|esper\w*|otra vuelta|una vuelta mas|dos vueltas|siguiente vuelta)\b/.test(q)) {
      const { lane, measured } = ctx.field.laneLoss(snap.session.track);
      const r = rejoinAfterStop(snap, lane, ctx.standing, measured, ctx.field);
      if (!r) return "Todavía necesito una vuelta lanzada para calcularlo.";
      rememberTopic(ctx, "pit");
      if (r.nextLap?.reaches === false) return "No te da para aguantar otra vuelta, tienes que entrar en esta.";
      if (r.nextLap && r.nextLap.classPlace !== r.classPlace) {
        return `Si aguantas una vuelta más saldrías P${r.nextLap.classPlace} de tu clase.`;
      }
      return `Aguantar una vuelta más te deja igual, en P${r.classPlace}.`;
    }
    if (/\b(cuanto cuesta|cuanto se pierde|cuanto dura|tiempo de parada)\b/.test(q)) {
      const { lane, measured } = ctx.field.laneLoss(snap.session.track);
      const r = rejoinAfterStop(snap, lane, ctx.standing, measured, ctx.field);
      if (!r) return null;
      rememberTopic(ctx, "pit");
      return `En total pierdes unos ${Math.round(r.loss)} segundos en la parada${measured ? "" : ", estimado"}.`;
    }
    if (/\b(han parado|falta por parar|faltan por parar|pendientes)\b/.test(q)) {
      rememberTopic(ctx, "pit");
      return one_intent("stops_pending", ctx);
    }
  }

  // 2. Tyre follow-up (e.g. "¿y cuánto aguantan?", "¿y de temperatura?", "¿y de presiones?")
  if (mem.lastTopic === "tyres" && mem.lastTopicAt && now - mem.lastTopicAt <= 45_000 && /^(y |pero |cuanto |como )/.test(q)) {
    if (/\b(aguant\w*|duran|vueltas|llegan)\b/.test(q)) {
      rememberTopic(ctx, "tyres");
      return one_intent("tyre_life", ctx);
    }
    if (/\b(temperatur\w*|calient\w*|fri\w*)\b/.test(q)) {
      rememberTopic(ctx, "tyres");
      return one_intent("tyre_temps", ctx);
    }
    if (/\b(presion\w*)\b/.test(q)) {
      rememberTopic(ctx, "tyres");
      return one_intent("tyre_pressures", ctx);
    }
  }

  // 2b. Weather / rain strategy follow-up (e.g. "¿y entro ya?", "¿aguanto con estas?", "¿cuánto llueve?")
  if (mem.lastTopic === "weather" && mem.lastTopicAt && now - mem.lastTopicAt <= 45_000) {
    if (/\b(entro|entramos|paro|paramos|cambio|cambiamos|aguant\w*|sigo|seguimos|lluvia|slick|seco|mojad\w*|lloviendo)\b/.test(q)) {
      rememberTopic(ctx, "weather");
      return evaluateRainTyreStrategy(snap).summaryEs;
    }
  }

  // 3. Rival follow-up
  if (!mem.lastRivalId || !mem.lastRivalAt || now - mem.lastRivalAt > 45_000) return null;
  const isFollowUpCue =
    /^(y |pero |ese |esa |el |ella )/.test(q) ||
    /\b(lleva|ha parado|paro ya|esta en boxes|en boxes|su mejor|sus tiempos|rueda|recorto|recortando|escapa|se acerca|a cuanto esta)\b/.test(q);
  // Don't hijack questions explicitly about the player ("cuántas paradas llevo yo", "mi mejor vuelta").
  if (!isFollowUpCue || /\b(yo|mi|mis|llevo|he parado|tengo)\b/.test(q)) return null;

  const f = classField(ctx);
  if (!f) return null;
  const { me, rivals } = f;
  const car = snap.vehicles.find((v) => v.id === mem.lastRivalId && !v.isPlayer);
  if (!car) return null;
  rememberRival(ctx, car);

  const r = rivals.find((x) => x.v === car);
  if (/\b(parad\w*|boxes|pit)\b/.test(q)) {
    const stops = `${car.numPitstops} ${car.numPitstops === 1 ? "parada" : "paradas"}`;
    return car.inPits
      ? `${car.driver} está ahora mismo en boxes, lleva ${stops}.`
      : `${car.driver} lleva ${stops}${car.numPitstops === 0 ? ", todavía no ha parado" : ""}.`;
  }
  if (/\bmejor (tiempo|vuelta|marca|crono)\b/.test(q) && car.bestLap > 0) {
    const diff = me.bestLap > 0 ? car.bestLap - me.bestLap : 0;
    const vs = Math.abs(diff) >= 0.05 ? (diff < 0 ? `, ${one(diff)} mejor que la tuya` : `, ${one(diff)} peor que la tuya`) : "";
    return `La mejor vuelta de ${car.driver} es ${sayLap(car.bestLap)}${vs}.`;
  }
  if (/\b(tiempo\w*|ritmo|rodando|rueda|rapido|lento)\b/.test(q)) {
    const pace = ctx.field.pace(car) || car.lastLap;
    const mine = ctx.field.pace(me) || me.lastLap;
    if (!(pace > 0)) return `Todavía no tengo referencia clara del ritmo de ${car.driver}.`;
    const vs =
      mine > 0 && Math.abs(pace - mine) >= 0.05
        ? pace < mine
          ? `, ${one(mine - pace)} más rápido que tú`
          : `, ${one(pace - mine)} más lento que tú`
        : ", prácticamente en tus mismos tiempos";
    return `${car.driver} está rodando en ${sayLap(pace)}${vs}.`;
  }
  if (/\b(recort\w*|escap\w*|acerc\w*|cuanto|distancia|gap)\b/.test(q) && r) {
    const ahead = r.gap < 0;
    return `${car.driver} está a ${one(r.gap)} ${ahead ? "delante" : "detrás"}, ${trendText(ctx, car, ahead)}.`;
  }
  return null;
}

/**
 * Direct conversational answers for high-value race questions that benefit from
 * immediate multi-signal telemetry reasoning (rain/slick crossover, Lap 1 start review,
 * direct pace comparison vs leader/ahead) with full personality styling.
 */
export function answerDirectQuestion(question: string, ctx: AnswerContext): string | null {
  const snap = ctx.snap;
  if (!snap?.player) return null;
  const q = norm(question).replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!q) return null;

  // 1. Rain / slick crossover & wetness advice ("¿pongo lluvia?", "¿cambio a slicks?", "¿está para lluvia?", "¿cómo está la pista de mojada?")
  const asksRainTyre =
    /\b(pong\w*|mont\w*|cambi\w*|pas\w*|met\w*|esta para|toca|conviene|recomend\w*)\b.*\b(lluvia|wet|wets|agua|inter|slick\w*|seco\w*)\b/.test(q) ||
    /\b(lluvia|wet|wets|slick\w*|seco\w*)\b.*\b(ya|ahora|entro|boxes|parar|poner|montar|cambiar)\b/.test(q) ||
    /\b(como esta la pista de mojad\w*|cuanta agua hay|cuanto de mojad\w*)\b/.test(q);
  if (asksRainTyre) {
    rememberTopic(ctx, "weather");
    return styleReply(evaluateRainTyreStrategy(snap).summaryEs, "weather", ctx.personality, ctx.customPrompt);
  }

  // 2. Opening lap / race start review ("¿qué tal ha ido la salida?", "¿cómo fue la salida?", "¿cuántos puestos gané en la salida?")
  const asksStartReview =
    /\b(que tal|como fue|como ha ido|como estuvo|cuantos puestos|balance)\b.*\b(salida|arranque|primera vuelta|vuelta uno)\b/.test(q) ||
    /\b(salida|primera vuelta)\b.*\b(que tal|como fue|como ha ido)\b/.test(q);
  if (asksStartReview) {
    const f = classField(ctx);
    if (!f) return null;
    const { me } = f;
    const pos = me.classPlace > 0 ? me.classPlace : me.place;
    const grid = me.qualification;
    if (!(grid > 0)) {
      return styleReply(`Estás en P${pos} de tu clase, ahora a asentar ritmo y mirar hacia delante.`, "position", ctx.personality, ctx.customPrompt);
    }
    const d = grid - pos;
    if (d > 0) {
      return styleReply(
        `Gran salida: ganaste ${d} ${d === 1 ? "puesto" : "puestos"} desde P${grid} hasta P${pos}. Enhorabuena, ahora consolida ese hueco.`,
        "positions_gained",
        ctx.personality,
        ctx.customPrompt,
      );
    }
    if (d === 0) {
      return styleReply(
        `Salida limpia manteniendo tu P${pos} de parrilla sin sustos. Buen trabajo, ahora a coger ritmo.`,
        "positions_gained",
        ctx.personality,
        ctx.customPrompt,
      );
    }
    const lost = Math.abs(d);
    return styleReply(
      `Salida complicada, has cedido ${lost} ${lost === 1 ? "puesto" : "puestos"} desde P${grid} hasta P${pos}. Ánimo, queda carrera de sobra para recuperarlo.`,
      "positions_gained",
      ctx.personality,
      ctx.customPrompt,
    );
  }

  // 3. Direct pace comparison vs class leader or car immediately ahead ("¿soy más rápido que el líder?", "¿cómo voy de ritmo contra el de delante?")
  const asksPaceVsLeader = /\b(mas rapido|mas lento|ritmo|tiempos|comparad\w*|respecto|contra)\b.*\b(lider|primero|punta|cabeza)\b/.test(q);
  const asksPaceVsAhead = /\b(mas rapido|mas lento|ritmo|tiempos|comparad\w*|respecto|contra)\b.*\b(de delante|delante|al de delante)\b/.test(q);
  if (asksPaceVsLeader || asksPaceVsAhead) {
    const f = classField(ctx);
    if (!f) return null;
    const { me, rivals } = f;
    const target = asksPaceVsLeader
      ? rivals.find((r) => (r.v.classPlace || r.v.place) === 1)?.v
      : rivals.filter((r) => r.gap < 0).sort((a, b) => b.gap - a.gap)[0]?.v;
    if (!target) {
      return styleReply(
        asksPaceVsLeader ? "Eres tú el líder de tu clase ahora mismo." : "No tienes a nadie delante en tu clase, vas líder.",
        "compare_pace",
        ctx.personality,
        ctx.customPrompt,
      );
    }
    rememberRival(ctx, target);
    const mine = ctx.field.pace(me) || me.lastLap || me.bestLap;
    const theirs = ctx.field.pace(target) || target.lastLap || target.bestLap;
    if (!(mine > 0) || !(theirs > 0)) {
      return styleReply(`Todavía necesito una vuelta completa para comparar tu ritmo con ${target.driver}.`, "compare_pace", ctx.personality, ctx.customPrompt);
    }
    const diff = theirs - mine; // positive = player is faster
    if (Math.abs(diff) < 0.08) {
      return styleReply(`Vas clavado en el mismo ritmo que ${target.driver}, en torno a ${sayLap(mine)}.`, "compare_pace", ctx.personality, ctx.customPrompt);
    }
    const text =
      diff > 0
        ? `Vas ${one(diff)} por vuelta más rápido que ${target.driver}, tú en ${sayLap(mine)} y él en ${sayLap(theirs)}.`
        : `${target.driver} va ${one(Math.abs(diff))} por vuelta más rápido que tú, él en ${sayLap(theirs)} y tú en ${sayLap(mine)}.`;
    return styleReply(text, "compare_pace", ctx.personality, ctx.customPrompt);
  }

  return null;
}

function trendText(ctx: AnswerContext, v: Vehicle, ahead: boolean): string {
  const t = ctx.log.trend(v);
  if (t == null || Math.abs(t) < 0.05) return "la distancia está estable";
  if (ahead) return t > 0 ? `le recortas ${one(t)} por vuelta` : `se te escapa ${one(t)} por vuelta`;
  return t > 0 ? `te recorta ${one(t)} por vuelta` : `le sacas ${one(t)} por vuelta`;
}

function one_intent(label: string, ctx: AnswerContext): string | null {
  const [intent, slot = ""] = label.split("|");
  const snap = ctx.snap;
  if (CALLER_INTENTS.has(intent)) return null;
  if (intent === "unknown") return radioAck("unknown", ctx.personality, ctx.customPrompt);
  if (!snap?.player) return "No tengo datos: no estás en pista.";
  const p = snap.player;
  const st = snap.strategy;
  const s = snap.session;
  const f = classField(ctx);
  if (!f) return "No tengo datos de la sesión.";
  const { me, rivals } = f;
  const ahead = rivals.filter((r) => r.gap < 0).at(-1);
  const behind = rivals.find((r) => r.gap >= 0);
  const leader = rivals.find((r) => r.v.classPlace === 1);
  const usage = [
    { laps: st.lapsOfFuel, what: "gasolina" },
    { laps: st.lapsOfVe, what: "energía" },
  ].filter((x) => x.laps > 0);
  const limit = usage.length ? usage.reduce((a, b) => (b.laps < a.laps ? b : a)) : null;

  // Practice and qualifying go by the best lap and the clock: race answers (gaps on the road,
  // stops, places since the start) say nonsense there. Gaps here are best-lap differences.
  if (s.kind !== "race") {
    const sessionName = s.kind === "qualifying" ? "clasificación" : "práctica";
    const best = me.bestLap > 0 ? sayLap(me.bestLap) : "";
    const minutes = s.timeRemaining > 0 ? Math.floor(s.timeRemaining / 60) : -1;
    switch (intent) {
      case "position":
        return pickReply("position:session", [
          `En ${sessionName} vas P${me.classPlace} de tu clase${best ? `, con ${best}` : ""}.`,
          `Ahora mismo estás P${me.classPlace} de clase en ${sessionName}${best ? `, con ${best}` : ""}.`,
        ]);
      case "gap_ahead":
        if (!best) return "Aún no tienes vuelta cronometrada para compararte.";
        if (!ahead) return `Nadie mejor que tú en tu clase: el mejor tiempo es tuyo, ${best}.`;
        rememberRival(ctx, ahead.v);
        return `Justo por delante en la tabla va ${ahead.v.driver}, ${one(ahead.gap)} mejor que tu vuelta.`;
      case "gap_behind":
        if (!best) return "Aún no tienes vuelta cronometrada para compararte.";
        if (!behind) return "Nadie de tu clase detrás de ti en la tabla.";
        rememberRival(ctx, behind.v);
        return `Justo detrás en la tabla va ${behind.v.driver}, a ${one(behind.gap)} de tu vuelta.`;
      case "gap_leader":
        if (!best) return "Aún no tienes vuelta cronometrada para compararte.";
        if (!leader || leader.v === me) return s.kind === "qualifying" ? "La pole es tuya." : "El mejor tiempo de tu clase es tuyo.";
        rememberRival(ctx, leader.v);
        return s.kind === "qualifying"
          ? `La pole la tiene ${leader.v.driver}, ${one(leader.gap)} mejor que tú.`
          : `El mejor tiempo es de ${leader.v.driver}, ${one(leader.gap)} mejor que tú.`;
      case "race_left":
        return minutes >= 0 ? `Quedan ${minutes} ${minutes === 1 ? "minuto" : "minutos"} de ${sessionName}.` : `No tengo el final de la ${sessionName}.`;
      case "positions_gained":
        return `En ${sessionName} no hay remontada que contar: vas P${me.classPlace} de clase.`;
      case "reach_end":
      case "stint_left":
      case "save_target":
        return limit
          ? `Te quedan unas ${one(limit.laps)} vueltas de ${limit.what}${minutes >= 0 ? `, y de ${sessionName} ${minutes} minutos` : ""}.`
          : "Aún no tengo consumo: dame una vuelta lanzada.";
      case "pit_when":
      case "pit_rejoin":
      case "stops_pending":
        return `En ${sessionName} no hay estrategia de parada: entra cuando acabes la tanda.`;
      case "summary": {
        const pole =
          leader && leader.v !== me
            ? `, a ${one(leader.gap)} de ${s.kind === "qualifying" ? "la pole" : "el mejor tiempo"}, que es de ${leader.v.driver}`
            : best
              ? ", el mejor de tu clase"
              : "";
        return `En ${sessionName} vas P${me.classPlace} de clase${best ? `, mejor vuelta ${best}${pole}` : ", sin vuelta cronometrada todavía"}.`;
      }
    }
  }

  switch (intent) {
    // "¿Me da tiempo a otra vuelta?": when the clock ends, the lap being driven still counts.
    case "lap_chance": {
      const pace = ctx.field.pace(me) || st.avgLapTime || me.bestLap || me.lastLap;
      if (!(s.timeRemaining > 0)) {
        return st.lapsRemaining > 0 ? `Quedan ${Math.ceil(st.lapsRemaining)} vueltas.` : "Se acabó el tiempo: esta es la última, termínala.";
      }
      if (!(pace > 0) || !(s.trackLength > 0)) return `Quedan ${Math.floor(s.timeRemaining / 60)} minutos; aún no tengo tu ritmo para contarlo en vueltas.`;
      const toLine = pace * Math.max(0, 1 - me.lapDist / s.trackLength);
      const after = s.timeRemaining - toLine;
      if (after <= 0) return "No: el tiempo se acaba antes de que cruces. Esta es tu última vuelta, aprovéchala.";
      const more = Math.ceil(after / pace);
      if (after < 15) return `Justo: cruzas con solo ${Math.round(after)} segundos de margen. No levantes y abres otra.`;
      return `Sí, te da para ${more} ${more === 1 ? "vuelta" : "vueltas"} más después de esta.`;
    }
    case "position": {
      if (isPrivateQualifying(snap)) {
        const best = me.bestLap > 0 ? `, con ${sayLap(me.bestLap)}` : "";
        return pickReply("position:qualy", [
          `En clasificación vas P${me.classPlace} de tu clase${best}.`,
          `Ahora mismo estás P${me.classPlace} de clase en qualy${best}.`,
        ]);
      }
      if (me.classPlace === 1) {
        const b = behind ? `, con ${behind.v.driver} a ${one(behind.gap)} detrás` : "";
        return pickReply("position:p1", [
          `Vas líder de tu clase, P${me.place} en la general${b}.`,
          `Estás P1 de clase${b}. Mantén el ritmo.`,
        ]);
      }
      return pickReply("position", [
        `Vas P${me.classPlace} de tu clase, P${me.place} en la general.`,
        `Ahora mismo estás P${me.classPlace} de clase, P${me.place} absoluto.`,
        `Marchas P${me.classPlace} en tu categoría, P${me.place} general.`,
      ]);
    }
    // Who, how far and the trend: "a cuánto está el de delante" and "le recorto" get the same answer.
    case "gap_ahead": {
      if (!ahead) {
        return pickReply("gap_ahead:p1", [
          "Nadie delante, vas líder de tu clase.",
          "Pista limpia delante, lideras tu clase.",
        ]);
      }
      rememberRival(ctx, ahead.v);
      const t = ctx.log.trend(ahead.v);
      const dist = Math.abs(ahead.gap);
      const eta = t != null && t >= 0.3 && dist > 0.6 ? Math.ceil(dist / t) : 0;
      const etaTxt = eta >= 1 && eta <= 12 ? ` A este ritmo en unas ${eta} ${eta === 1 ? "vuelta" : "vueltas"} lo tienes encima.` : "";
      if (dist < 1.0) {
        return pickReply("gap_ahead:close", [
          `Tienes a ${ahead.v.driver} a tiro, a ${one(ahead.gap)}, ${trendText(ctx, ahead.v, true)}.`,
          `${ahead.v.driver} está pegado delante, a ${one(ahead.gap)}, ${trendText(ctx, ahead.v, true)}. Prepara la salida.`,
        ]);
      }
      return pickReply("gap_ahead", [
        `${ahead.v.driver} está a ${one(ahead.gap)}, ${trendText(ctx, ahead.v, true)}.${etaTxt}`,
        `Delante tienes a ${ahead.v.driver} a ${one(ahead.gap)}, ${trendText(ctx, ahead.v, true)}.${etaTxt}`,
      ]);
    }
    case "gap_behind": {
      if (!behind) {
        return pickReply("gap_behind:none", [
          "No tienes a nadie de tu clase detrás.",
          "Sin rivales de tu clase por detrás ahora mismo.",
        ]);
      }
      rememberRival(ctx, behind.v);
      const t = ctx.log.trend(behind.v);
      const dist = Math.abs(behind.gap);
      const eta = t != null && t >= 0.3 && dist > 0.6 ? Math.ceil(dist / t) : 0;
      const etaTxt = eta >= 1 && eta <= 12 ? ` Si sigue así llega en unas ${eta} ${eta === 1 ? "vuelta" : "vueltas"}.` : "";
      if (dist < 0.9) {
        return pickReply("gap_behind:close", [
          `Ojo atrás, ${behind.v.driver} viene pegado a ${one(behind.gap)}, ${trendText(ctx, behind.v, false)}.`,
          `${behind.v.driver} te presiona a ${one(behind.gap)}, ${trendText(ctx, behind.v, false)}. Cuida las salidas.`,
        ]);
      }
      return pickReply("gap_behind", [
        `${behind.v.driver} viene detrás a ${one(behind.gap)}, ${trendText(ctx, behind.v, false)}.${etaTxt}`,
        `Por detrás ${behind.v.driver} a ${one(behind.gap)}, ${trendText(ctx, behind.v, false)}.${etaTxt}`,
      ]);
    }
    case "gap_leader":
      if (leader && leader.v !== me) {
        rememberRival(ctx, leader.v);
        return pickReply("gap_leader", [
          `${leader.v.driver} lidera tu clase, a ${one(leader.gap)} por delante.`,
          `La cabeza la lleva ${leader.v.driver}, está a ${one(leader.gap)}.`,
        ]);
      }
      return pickReply("gap_leader:me", ["El líder eres tú.", "Vas tú en cabeza."]);
    case "leader":
      if (me.classPlace === 1) return pickReply("leader:me", ["Lideras tú la clase.", "Vas primero tú."]);
      if (leader) {
        rememberRival(ctx, leader.v);
        return pickReply("leader", [
          `${leader.v.driver} lidera tu clase.`,
          `En cabeza de clase va ${leader.v.driver}.`,
        ]);
      }
      return "No tengo referencia del líder todavía.";
    case "rival": {
      const v = findRival(snap, slot) ?? (ctx.question ? findRival(snap, ctx.question) : null);
      if (!v) return "No encuentro a ese coche en pista.";
      rememberRival(ctx, v);
      if (v.class !== me.class) return `${v.driver} va P${v.classPlace} en ${v.class}, lleva ${v.numPitstops} ${v.numPitstops === 1 ? "parada" : "paradas"}.`;
      const r = rivals.find((x) => x.v === v);
      const where = r ? (r.gap < 0 ? `a ${one(r.gap)} delante` : `a ${one(r.gap)} detrás`) : "";
      const pace = ctx.field.pace(v);
      const paceTxt = pace > 0 ? `, rodando en ${sayLap(pace)}` : "";
      return `${v.driver} va P${v.classPlace}${where ? `, ${where}` : ""}${paceTxt}, con ${v.numPitstops} ${v.numPitstops === 1 ? "parada" : "paradas"}${v.inPits ? " y ahora mismo en boxes" : ""}.`;
    }
    case "standings": {
      const top = [me, ...rivals.map((r) => r.v)].sort((a, b) => a.classPlace - b.classPlace).slice(0, 3);
      return `El top tres de clase: ${top.map((v) => `P${v.classPlace} ${v.isPlayer ? "tú" : v.driver}`).join(", ")}. Tú vas P${me.classPlace}.`;
    }
    case "my_pace": {
      const pace = ctx.field.pace(me) || st.avgLapTime;
      return pickReply("my_pace", [
        `Última vuelta en ${sayLap(me.lastLap)}, tu ritmo medio está en ${sayLap(pace)}.`,
        `Vienes de un ${sayLap(me.lastLap)}, rodando en torno a ${sayLap(pace)}.`,
      ]);
    }
    case "best_lap":
      return pickReply("best_lap", [
        `Tu mejor vuelta hasta ahora es ${sayLap(me.bestLap)}.`,
        `Tu mejor registro es ${sayLap(me.bestLap)}.`,
      ]);
    case "fastest_lap": {
      const fastest = snap.vehicles.filter((v) => v.class === me.class && v.bestLap > 0).sort((a, b) => a.bestLap - b.bestLap)[0];
      if (!fastest) return "Aún no hay vuelta rápida en tu clase.";
      rememberRival(ctx, fastest);
      return fastest.isPlayer
        ? `La vuelta rápida de clase la tienes tú, ${sayLap(fastest.bestLap)}.`
        : `La vuelta rápida la tiene ${fastest.driver}, con ${sayLap(fastest.bestLap)}.`;
    }
    case "compare_pace": {
      const mine = ctx.field.pace(me) || st.avgLapTime;
      const others = rivals.filter((r) => Math.abs(r.gap) < 60).map((r) => ctx.field.pace(r.v)).filter((x) => x > 0);
      if (!others.length || !(mine > 0)) return "Aún no tengo ritmos suficientes para comparar.";
      const avg = others.reduce((a, b) => a + b, 0) / others.length;
      const d = mine - avg;
      if (Math.abs(d) < 0.15) return pickReply("cmp:even", ["Vas clavado en el ritmo de los que tienes cerca.", "Ritmo muy parejo con tu grupo."]);
      return d < 0
        ? pickReply("cmp:fast", [`Eres ${one(d)} por vuelta más rápido que tu zona. Muy buen ritmo.`, `Les sacas ${one(d)} por vuelta a los de alrededor.`])
        : pickReply("cmp:slow", [`Estás cediendo ${one(d)} por vuelta respecto a tu zona.`, `Ruedas ${one(d)} más lento que los que tienes cerca.`]);
    }
    case "sectors": {
      const best = snap.timing.personalBestSectors;
      const last = snap.timing.lastSectors;
      const d = last.map((x, i) => (x > 0 && best[i] > 0 ? x - best[i] : 0));
      const worst = d.indexOf(Math.max(...d));
      return d[worst] > 0.05
        ? `Donde más pierdes ahora es en el sector ${worst + 1}, ${one(d[worst])} sobre tu mejor.`
        : "Los tres sectores están en tu mejor nivel, muy bien.";
    }
    case "delta": {
      const dpb = snap.timing.deltaPb;
      if (dpb == null) return "Sin referencia de delta en esta vuelta.";
      return dpb < 0
        ? pickReply("delta:up", [`Vas ${one(dpb)} por debajo de tu mejor, buena vuelta.`, `Mejoras en ${one(dpb)} tu mejor tiempo.`])
        : pickReply("delta:down", [`Vas ${one(dpb)} por encima de tu mejor.`, `Cedes ${one(dpb)} respecto a tu mejor vuelta.`]);
    }
    case "fuel": {
      if (!(p.fuel > 0)) return "Este coche no marca gasolina, funciona por energía virtual.";
      // No consumption yet: say so, not just the litres ("¿cuántas vueltas me quedan?" got "26 litros").
      const lapsTxt = st.lapsOfFuel > 0 ? `, unas ${one(st.lapsOfFuel)} vueltas` : "; las vueltas te las digo cuando tenga el consumo de una vuelta lanzada";
      const verdict =
        st.lapsOfFuel > 0 && st.lapsRemaining > 0
          ? st.lapsOfFuel >= st.lapsRemaining + 0.5
            ? "; llegas con margen al final"
            : st.lapsOfFuel >= st.lapsRemaining
              ? "; llegas justo al final"
              : "; tendrás que parar"
          : "";
      return pickReply("fuel", [
        `Te quedan ${Math.round(p.fuel)} litros${lapsTxt}${verdict}.`,
        `Llevas ${Math.round(p.fuel)} litros${lapsTxt}${verdict}.`,
      ]);
    }
    case "energy": {
      if (!(p.virtualEnergy > 0)) return "Este coche no usa energía virtual.";
      const lapsTxt = st.lapsOfVe > 0 ? `, para unas ${one(st.lapsOfVe)} vueltas` : "; las vueltas te las digo cuando tenga el consumo de una vuelta lanzada";
      const verdict =
        st.lapsOfVe > 0 && st.lapsRemaining > 0
          ? st.lapsOfVe >= st.lapsRemaining + 0.5
            ? "; llegas con margen"
            : st.lapsOfVe >= st.lapsRemaining
              ? "; llegas justo"
              : "; toca parar"
          : "";
      return pickReply("energy", [
        `Tienes ${pct(p.virtualEnergy)} de energía${lapsTxt}${verdict}.`,
        `Energía al ${Math.round(p.virtualEnergy * 100)} por ciento${lapsTxt}${verdict}.`,
      ]);
    }
    case "consumption":
      return st.vePerLap > 0
        ? `Gastas ${one(st.vePerLap * 100)} por ciento de energía por vuelta.`
        : st.fuelPerLap > 0
          ? `Gastas ${one(st.fuelPerLap)} litros por vuelta.`
          : "Aún no tengo consumo: dame una vuelta lanzada.";
    case "reach_end":
      rememberTopic(ctx, "pit");
      if (!limit || !(st.lapsRemaining > 0)) return "Aún no tengo consumo suficiente para calcularlo.";
      return limit.laps >= st.lapsRemaining
        ? `Sí, llegas sin parar. Te sobran ${one(limit.laps - st.lapsRemaining)} vueltas de margen.`
        : `No llegas sin parar: te faltan ${one(st.lapsRemaining - limit.laps)} vueltas de ${limit.what}.`;
    case "save_target": {
      rememberTopic(ctx, "pit");
      if (!limit || !(st.lapsRemaining > 0)) return "Aún no tengo consumo suficiente para calcularlo.";
      const saving = 1 - limit.laps / st.lapsRemaining;
      if (saving <= 0) return "No hace falta ahorrar, llegas de sobra.";
      return saving <= 0.15 ? `Ahorrando un ${Math.round(saving * 100)} por ciento por vuelta llegas sin parar.` : "Ni ahorrando llegas: te toca hacer parada.";
    }
    case "stint_left":
      rememberTopic(ctx, "pit");
      return limit ? `Te quedan unas ${one(limit.laps)} vueltas de ${limit.what} antes de parar.` : "Aún no tengo consumo para calcularlo.";
    case "race_left":
      return s.timeRemaining > 0
        ? `Quedan ${Math.floor(s.timeRemaining / 60)} minutos${st.lapsRemaining > 0 ? `, unas ${Math.ceil(st.lapsRemaining)} vueltas` : ""}.`
        : st.lapsRemaining > 0
          ? `Quedan ${Math.ceil(st.lapsRemaining)} vueltas.`
          : "No tengo el final de la sesión.";
    case "pit_rejoin":
    case "pit_when":
    case "pit_cost":
    case "stops_pending": {
      rememberTopic(ctx, "pit");
      const { lane, measured } = ctx.field.laneLoss(s.track);
      const r = rejoinAfterStop(snap, lane, ctx.standing, measured, ctx.field);
      if (!r) return "Aún no tengo datos: dame una vuelta lanzada.";
      if (intent === "pit_cost") return `La parada cuesta unos ${Math.round(r.loss)} segundos${measured ? "" : ", estimado"}.`;
      if (intent === "stops_pending") {
        return r.owe.length ? `Les falta parar a ${r.owe.slice(0, 3).join(", ")}. Posición virtual P${r.virtualPlace}.` : "Los de delante ya han hecho sus paradas.";
      }
      const head = `Si paras ahora sales P${r.classPlace}${r.ahead ? `, a ${one(r.ahead.gap)} de ${r.ahead.driver}` : ""}.`;
      if (intent === "pit_rejoin") return r.threat ? `${head} Ojo, ${r.threat.driver} sale detrás y te atacará.` : head;
      if (r.nextLap?.reaches === false) return `${head} No te da para otra vuelta: para en esta.`;
      return r.nextLap && r.nextLap.classPlace !== r.classPlace
        ? `${head} Esperando una vuelta, P${r.nextLap.classPlace}.`
        : `${head} Esperar una vuelta no cambia la posición.`;
    }
    case "tyre_wear": {
      rememberTopic(ctx, "tyres");
      const w = p.wheels.map((x) => x.wear);
      const names = ["delantera izquierda", "delantera derecha", "trasera izquierda", "trasera derecha"];
      const worst = w.indexOf(Math.min(...w));
      const avgPct = Math.round((w.reduce((a, b) => a + b, 0) / 4) * 100);
      const worstPct = Math.round(w[worst] * 100);
      const state = worstPct >= 75 ? "Todavía tienen mucha vida." : worstPct >= 45 ? "Aguantan bien." : "Empiezan a sufrir, cuídalas.";
      return `Gomas al ${avgPct} por ciento de media; la más gastada es la ${names[worst]} al ${worstPct}. ${state}`;
    }
    case "tyre_temps": {
      rememberTopic(ctx, "tyres");
      const t = p.wheels.map((w) => (w.surfaceTemp[0] + w.surfaceTemp[1] + w.surfaceTemp[2]) / 3);
      const fAvg = Math.round((t[0] + t[1]) / 2);
      const rAvg = Math.round((t[2] + t[3]) / 2);
      const avg = (fAvg + rAvg) / 2;
      const verdict = avg < TYRE_COLD_BELOW ? ", todavía algo frías" : avg >= TYRE_HOT_FROM ? ", pasadas de temperatura" : ", en buena ventana";
      return `Gomas a ${fAvg} grados delante y ${rAvg} detrás${verdict}.`;
    }
    case "tyre_pressures":
      rememberTopic(ctx, "tyres");
      return `Presiones en ${Math.round((p.wheels[0].pressure + p.wheels[1].pressure) / 2)} delante y ${Math.round((p.wheels[2].pressure + p.wheels[3].pressure) / 2)} detrás, en kilopascales.`;
    case "tyre_life": {
      rememberTopic(ctx, "tyres");
      const perLap = st.tyreSamples > 0 ? Math.max(...st.tyreWearPerLap) : 0;
      if (!(perLap > 0)) return "Aún no tengo desgaste por vuelta suficiente.";
      const worst = Math.min(...p.wheels.map((w) => w.wear));
      return `Las gomas aguantan unas ${Math.floor(Math.max(0, worst - 0.3) / perLap)} vueltas más antes de bajar al 30 por ciento.`;
    }
    case "brakes": {
      const maxB = Math.round(Math.max(...p.wheels.map((w) => w.brakeTemp)));
      const verdict = maxB > 750 ? ", algo altos, deja respirar en recta" : maxB < 220 ? ", todavía fríos" : ", todo en orden";
      return `Frenos a ${maxB} grados de pico${verdict}.`;
    }
    case "damage": {
      const d = p.damage;
      if (!d || (d.aero < 0.02 && d.suspension.every((x) => x < 0.02))) {
        return pickReply("damage:clean", ["El coche está limpio, sin daños.", "Sin daños apreciables, todo en orden."]);
      }
      return `Daño aero al ${Math.round(d.aero * 100)} por ciento y suspensión hasta el ${Math.round(Math.max(...d.suspension) * 100)}.`;
    }
    case "electronics":
      return `Llevas TC ${p.tc}, ABS ${p.abs}, mapa ${p.motorMap} y reparto al ${one(p.brakeBiasFront * 100)} delante.`;
    case "engine":
      return `Agua a ${Math.round(p.waterTemp)} grados, aceite a ${Math.round(p.oilTemp)}${p.overheating ? ". Ojo, se está calentando" : ", todo en rango"}.`;
    case "weather": {
      rememberTopic(ctx, "weather");
      return evaluateRainTyreStrategy(snap).summaryEs;
    }
    case "flags": {
      if (isPrivateQualifying(snap)) {
        return "Estamos en clasificación privada, no hay coches físicos ni te afectan banderas.";
      }
      if (s.phase === 6 || s.yellowFlagState > 0) return "Atención, Full Course Yellow activo en todo el circuito.";
      const curSec = me.sector >= 1 && me.sector <= 3 ? me.sector : p.sector >= 1 && p.sector <= 3 ? p.sector : 1;
      const y = s.sectorYellow.map((on, i) => (on ? i + 1 : 0)).filter(Boolean);
      if (!y.length) return pickReply("flags:green", ["Pista limpia, bandera verde.", "Todo verde, sin banderas en pista."]);
      if (y.includes(curSec)) return `Amarilla justo en tu sector, el ${curSec}. Precaución.`;
      return `Hay amarilla en el sector ${y.join(" y ")}, pero tú estás en el ${curSec}, de momento no te afecta.`;
    }
    case "penalties": {
      // What each one is and why: "un drive-through por límites de pista".
      const say = (p: { kind: string; seconds: number; reason: string }) =>
        `${penaltyKindEs(p.kind, p.seconds)}${p.reason ? ` por ${penaltyReasonEs(p.reason)}` : ""}`;
      const pending = me.penalties.map(say);
      const unknown = me.numPenalties - pending.length;
      const parts: string[] = [];
      if (pending.length) parts.push(`Pendiente: ${pending.join(" y ")}.`);
      if (unknown > 0) parts.push(`${unknown === 1 ? "Una sanción pendiente" : `${unknown} sanciones pendientes`} sin detalle.`);
      const timed = (ctx.given ?? []).filter((p) => p.kind === "timePenalty");
      if (timed.length) parts.push(`Te han sumado ${timed.map(say).join(" y ")}.`);
      return parts.length ? parts.join(" ") : "No tienes sanciones.";
    }
    case "track_limits":
      return p.trackLimitsStepsPerPenalty > 0
        ? `Llevas ${p.trackLimitsSteps} de ${p.trackLimitsStepsPerPenalty} avisos de límites.`
        : "No tengo los avisos de límites.";
    // ---- round 3 questions
    case "place_car":
      return answerAtPlace(ctx.question ?? "", ctx) ?? "¿Qué posición? Dime por ejemplo «el quinto».";
    case "tyre_compound": {
      const es = (c: string) => {
        const x = (c || "").toLowerCase();
        if (/soft|blando/.test(x)) return "blandos";
        if (/med/.test(x)) return "medios";
        if (/hard|duro/.test(x)) return "duros";
        if (/wet|rain|lluv/.test(x)) return "de lluvia";
        if (/inter/.test(x)) return "intermedios";
        return c.trim();
      };
      const f = es(p.frontCompound);
      const r = es(p.rearCompound);
      if (!f && !r) return "No sé qué compuesto llevas.";
      return f === r || !r ? `Llevas ${f || r}.` : `Delante ${f}, detrás ${r}.`;
    }
    case "positions_gained": {
      const grid = me.qualification;
      if (!(grid > 0)) return `Vas P${me.place} en la general; no tengo tu posición de salida.`;
      const d = grid - me.place;
      if (d === 0) return `Sigues en tu posición de salida, P${me.place}.`;
      const n = Math.abs(d);
      return d > 0
        ? `Has ganado ${n} ${n === 1 ? "puesto" : "puestos"}: saliste P${grid}, vas P${me.place}.`
        : `Has perdido ${n} ${n === 1 ? "puesto" : "puestos"}: saliste P${grid}, vas P${me.place}.`;
    }
    case "fastest_now": {
      const laps = [me, ...rivals.map((r) => r.v)].filter((v) => v.lastLap > 0 && !v.inPits);
      if (!laps.length) return "Aún no hay vueltas completas.";
      const best = laps.reduce((a, b) => (b.lastLap < a.lastLap ? b : a));
      rememberRival(ctx, best);
      if (best.isPlayer) return `Ahora mismo el más rápido en pista eres tú, con ${sayLap(best.lastLap)} en la última.`;
      const diff = me.lastLap > 0 ? me.lastLap - best.lastLap : 0;
      return `El más rápido ahora es ${best.driver}, con ${sayLap(best.lastLap)}${diff > 0.05 ? `, ${one(diff)} mejor que tú` : ""}.`;
    }
    case "traffic": {
      if (isPrivateQualifying(snap)) {
        return "Estamos en clasificación privada, tienes pista libre sin coches físicos.";
      }
      // Cars of other classes close on the road: faster ones coming from behind, slower ones ahead.
      const L = s.trackLength;
      const myPace = ctx.field.pace(me) || st.avgLapTime || me.lastLap;
      if (!(L > 0 && myPace > 0)) return "No tengo el tráfico ahora.";
      let behindFast: { v: Vehicle; t: number } | null = null;
      let aheadSlow: { v: Vehicle; t: number } | null = null;
      for (const v of snap.vehicles) {
        if (v.isPlayer || v.class === me.class || v.inPits || v.finishStatus !== 0) continue;
        const pace = ctx.field.pace(v) || v.lastLap;
        if (!(pace > 0)) continue;
        const tBehind = roadGapBehind(me, v, L, myPace); // v behind me on the road
        const tAhead = roadGapBehind(v, me, L, myPace); // v ahead of me on the road
        if (pace < myPace * 0.985 && tBehind < 12 && (!behindFast || tBehind < behindFast.t)) behindFast = { v, t: tBehind };
        if (pace > myPace * 1.015 && tAhead < 12 && (!aheadSlow || tAhead < aheadSlow.t)) aheadSlow = { v, t: tAhead };
      }
      const parts: string[] = [];
      if (behindFast) parts.push(`Viene un ${behindFast.v.class} detrás, ${behindFast.v.driver}, a unos ${one(behindFast.t)}.`);
      if (aheadSlow) parts.push(`Delante tienes un ${aheadSlow.v.class} a ${one(aheadSlow.t)}.`);
      return parts.length ? parts.join(" ") : "Sin tráfico de otras clases cerca.";
    }
    case "pace_trend": {
      const clean = ctx.log.laps.filter((l) => !l.pit && l.time > 0).map((l) => l.time);
      if (clean.length < 4) return "Necesito unas cuantas vueltas limpias para verlo.";
      const last = clean.slice(-3);
      const before = clean.slice(-6, -3);
      const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
      const d = avg(last) - avg(before.length ? before : clean.slice(0, 3));
      if (Math.abs(d) < 0.15) return `Ritmo estable, en torno a ${sayLap(avg(last))}.`;
      return d > 0
        ? `Pierdes ${one(d)} por vuelta respecto a hace unas vueltas. Las gomas empiezan a caer.`
        : `Vas ${one(-d)} más rápido que hace unas vueltas. Sigue así.`;
    }
    case "summary": {
      if (isPrivateQualifying(snap)) {
        const best = me.bestLap > 0 ? `, mejor vuelta ${sayLap(me.bestLap)}` : "";
        return `En clasificación vas P${me.classPlace} de clase${best}. Gomas y coche en orden.`;
      }
      const parts = [`Vas P${me.classPlace} de clase`];
      if (ahead) parts.push(`${ahead.v.driver} a ${one(ahead.gap)} delante`);
      if (behind) parts.push(`${behind.v.driver} a ${one(behind.gap)} detrás`);
      if (limit) parts.push(`${one(limit.laps)} vueltas de ${limit.what}`);
      return `${parts.join(", ")}.`;
    }
    default:
      return null;
  }
}

/** The answer for a label ("tyre_wear", "rival|el ferrari 51", "tyre_wear+energy"). */
export function answerIntent(label: string, ctx: AnswerContext): string | null {
  const labels = label.split("+").slice(0, 2).map((l) => l.trim());
  const parts = labels
    .map((l) => one_intent(l, ctx))
    .filter((x): x is string => !!x);
  if (!parts.length) return null;
  const joined = parts.join(" ");
  const firstIntent = labels[0]?.split("|")[0] ?? "";
  // `place_car` and `unknown` are already personality-styled.
  if (firstIntent === "place_car" || firstIntent === "unknown") return joined;
  return styleReply(joined, firstIntent, ctx.personality, ctx.customPrompt);
}

export { lapClock };
