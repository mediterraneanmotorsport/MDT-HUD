import { baseVoiceFor, displayName } from "./baseVoices";
import { powerPlan } from "./engineerPower";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { api, isNativeTauri } from "./api";
import { applyOutputSink, startHoldMicRecording, type HoldMicSession } from "./audioDevices.svelte";
import {
  config,
  cycleNextProfile,
  saveConfig,
  switchProfile,
  toggleBroadcastMode,
} from "./config.svelte";
import { lapTime, penaltyKindEs, penaltyReasonEs } from "./format";
import { StartCountdown } from "./startCountdown";
import { ELEC_LABELS, parseElecCommand, type ElecId } from "./elecVoice";
import { ELEC, electronics } from "./electronics.svelte";
import { fuelPage } from "./fuelPage.svelte";
import { adviseStop } from "./pitAdvisor";
import { pitMenu } from "./pitMenu.svelte";
import { createPitPrepSession, isPitPrepActive, isPitPrepRestart, isPitPrepStart, startPitPrep, stepPitPrep } from "./pitPrepWizard";
import { describePitMenu, isPitReadback, looksLikePitCommand, parsePitCommand } from "./pitVoice";
import { PcmStreamPlayer, QwenAudioStream } from "./qwenStream";
import { radio, type RadioTopic } from "./radioPolicy.svelte";
import { joinRadioTexts, RADIO_MAX_WAIT, RadioQueue, type RadioDropReason, type RadioInfo, type RadioPriority, type RadioTurn } from "./radioQueue";
import { aboutWords, agoText, SaidMemory } from "./radioSaid";
import { energyCoach, FieldTracker, rejoinAfterStop } from "./raceStrategy";
import { splitForTts } from "./ttsSplit";
import { phonemize as castilianPhonemes } from "./castilianG2p";
import { buildSttPrompt, collapseRepeats } from "./sttHints";
import { bareQuestionIntent, smallTalkReply, ConversationContext, topicOfAnswer, topicOfRadio } from "./convContext";
import {
  adviseSetup,
  compareStints,
  feelAdvice,
  parseSvm,
  readFeeling,
  bottomingSaid,
  setupClassOf,
  setupReply,
  SetupSampler,
  type Feeling,
  type SetupAdvice,
  type SetupChange,
  type Stint,
  type SvmSetup,
} from "./setupAdvisor";
import { buildSessionSheet, SessionLog } from "./sessionSheet";
import { answerDirectQuestion, answerFollowUp, answerIntent, answerAtPlace, radioAck, type ConversationMemory } from "./intentAnswers";

/**
 * Below this, MDT IA asks the driver to repeat instead of guessing. Model mdt-ia-intents-1 on the
 * held-out phrases: right answers all above 0.61, two of its three mistakes at 0.55-0.60.
 */
const INTENT_MIN_CONFIDENCE = 0.6;
import { driverCallName, getStaticPhrasesForPersonality, getStaticSpotterLines, singularOne } from "./spotterPhrases";
import { buildPackPlan, ELEVEN_PACK_FORMAT, packKey, planCharacters, type PackPlanItem } from "./elevenPack";
import type { Snapshot, Vehicle } from "./types";
import { modelSupportsTags, moodOfTopic, withExpression, type VoiceMood } from "./voiceExpressions";
import { isLastTrackLimitsWarning, trackLimitsMargin, trackLimitsWarningPhrase } from "./spotterFilters";

export const VOICE_COMMANDS_GUIDE = {
  actions: [
    { say: "«Cambia de perfil» / «Pon perfil [nombre]»", does: "Alterna al siguiente perfil de HUD o busca uno por nombre" },
    { say: "«Pon modo clasificación» / «Quita modo qualy»", does: "Activa o desactiva el modo Qualy/Hotlap limpio" },
    { say: "«Oculta el radar» / «Muestra el radar»", does: "Muestra u oculta cualquier widget (radar, mapa, delta, gomas, combustible, clasificación, daños)" },
    { say: "«Oculta el overlay» / «Muestra el overlay»", does: "Oculta o vuelve a mostrar todo el HUD en pista" },
    { say: "«Silencia los avisos» / «Activa los avisos»", does: "Silencia o reactiva los avisos de pista" },
    { say: "«Activa modo broadcast» / «Quita modo broadcast»", does: "Cambia entre conducción normal y Modo Broadcast" },
    { say: "«Pon modo showman» / «profesional» / «motivador» / «estratega»", does: "Cambia la personalidad del Ingeniero IA en directo" },
    { say: "«Marca esta vuelta» / «Guarda clip»", does: "Guarda una marca con hora/vuelta en la telemetría" },
    { say: "«Prepara la parada: 60 de energía, cuatro ruedas de medio y no cambies frenos»", does: "Configura el menú de boxes de LMU (energía, ruedas, frenos, presiones, alerón, rejilla, conductos, reparación) y te dice cuánto durará la parada" },
    { say: "«Ruedas delanteras de blando» / «Sube las presiones traseras 2» / «Alerón en P12»", does: "Cambios sueltos de la parada, por eje o por rueda" },
    { say: "«¿Qué tengo en la parada?»", does: "Te lee cómo está configurada la parada y cuánto va a durar" },
    { say: "«¿Dónde salgo si paro?»", does: "Posición en tu clase al salir de boxes y a cuánto quedas de los coches de delante y detrás" },
    { say: "«¿Llego sin parar?» / «¿Cuánto tengo que ahorrar?»", does: "Energía por vuelta para llegar al final sin otra parada" },
    { say: "«Silencio» / «Ya puedes hablar» / «Habla menos» / «Habla más»", does: "Cambia cuánto habla el ingeniero por radio" },
    { say: "«¿Dónde pierdo tiempo?»", does: "Compara tu última vuelta con tu mejor: la frenada donde más pierdes y por qué (frenas antes, vértice lento, aceleras tarde)" },
    { say: "«Repite»", does: "Vuelve a decir el último mensaje del ingeniero" },
    { say: "«Pon la energía para acabar»", does: "Pone en la parada la energía justa para terminar la carrera, más el margen elegido" },
    { say: "«¿Qué pongo en la parada?» / «Recomiéndame la parada»", does: "El ingeniero propone energía y ruedas según consumo, desgaste y lluvia; respóndele «sí» para aplicarlo" },
    { say: "«Guarda la electrónica como lluvia» / «Carga la electrónica de lluvia»", does: "Guarda o carga un perfil de electrónica (TC, ABS, mapa, reparto, barras…)" },
    { say: "«Pon el TC en 5» / «Sube el mapa de motor» / «Baja dos la regeneración»", does: "Cambia la electrónica del coche en directo (TC, corte, slip, ABS, mapa motor, regeneración, barras, freno motor)" },
    { say: "«Reparto de frenos a 54» / «Migración en 2»", does: "Ajusta el reparto y la migración de frenada al valor pedido" },
  ],
  questions: [
    { say: "«¿Quién va en 5ª posición / líder / último?»", does: "Piloto, coche, categoría, neumáticos y diferencia en cualquier posición" },
    { say: "«¿Quién ha hecho el récord de pista / vuelta rápida?»", does: "Piloto y tiempo exacto del récord absoluto y de tu categoría" },
    { say: "«¿Qué neumáticos lleva [piloto o P5]?»", does: "Compuesto, vueltas de neumático y desgaste de cualquier piloto o posición" },
    { say: "«¿Cuánta energía virtual o combustible le queda a [piloto o P3]?»", does: "Porcentaje de VE y combustible de cualquier rival o posición" },
    { say: "«¿Cuántas paradas / qué coche / qué ritmo lleva [piloto o P4]?»", does: "Paradas, sanciones, última/mejor vuelta, coche y gap de cualquier piloto" },
    { say: "«¿Quién está en boxes?» / «¿Cómo va el top 5?»", does: "Pilotos actualmente en pit lane o resumen de clasificación en directo" },
    { say: "«¿Cómo voy de ritmo / última vuelta / delta?»", does: "Última vuelta, mejor personal y delta actual" },
    { say: "«¿Cuánta gasolina / energía virtual me queda?»", does: "Vueltas restantes de combustible, VE y si llegas sin parar" },
    { say: "«¿Cómo van mis gomas / frenos / daños?»", does: "Compuesto, desgaste, temperatura de gomas/frenos y estado del coche" },
    { say: "«¿Cuánto queda de carrera / va a llover?»", does: "Tiempo/vueltas restantes, sanciones, lluvia y temperatura de pista" },
  ],
};

export interface OnnxVoiceInfo {
  name: string;
  fileName: string;
  path: string;
  hasConfig: boolean;
}

/** perf_voice_status: the «Rendimiento» voice and its characters. */
export interface PerfVoiceStatus {
  installed: boolean;
  runtime: boolean;
  /** kind: "kokoro" (our model) or "piper" (the old «Ligero» voices); removable: added with «Crear personaje». */
  voices: { name: string; photo: string | null; kind: "kokoro" | "piper"; removable: boolean }[];
  dir: string;
}

export interface OnnxVoicesStatus {
  dir: string;
  piperFound: boolean;
  piperPath: string;
  voices: OnnxVoiceInfo[];
}

export interface Qwen3VoiceProfile {
  name: string;
  dir: string;
  audioFile: string;
  hasAudio: boolean;
  hasTranscript: boolean;
  preloaded: boolean;
  /** Picture of the voice (data URL), if it has one. */
  photo?: string | null;
}

export interface Qwen3VoicesStatus {
  dir: string;
  endpoint: string;
  venvFound: boolean;
  whisperFound: boolean;
  serverRunning: boolean;
  serverReady: boolean;
  serverLoading: boolean;
  backend: string;
  gpu: string;
  dtype: string;
  model: string;
  error: string;
  cacheFiles: number;
  cacheBytes: number;
  profiles: Qwen3VoiceProfile[];
}

/**
 * Seconds between me and the car just ahead or behind. In a race: LMU's gaps. In practice and
 * qualifying, cars are ranked by best lap and those gaps mean nothing (they said "3 minutes" for a
 * car a few tenths quicker): the difference in best laps, or 0 when either has none.
 */
export function gapToNeighbour(snap: Snapshot, me: Vehicle, other: Vehicle, ahead: boolean): number {
  if (snap.session?.kind === "race") {
    return ahead ? me.timeBehindNext : Math.max(0, other.timeBehindLeader - me.timeBehindLeader);
  }
  return me.bestLap > 0 && other.bestLap > 0 ? Math.abs(me.bestLap - other.bestLap) : 0;
}

export function friendlyOnnxVoiceName(rawName: string): string {
  const n = rawName.toLowerCase();
  if (n === "carlos_mdt" || n.includes("davefx")) return "Carlos (Castellano Nativo · Masculina)";
  if (n === "elena_mdt" || n.includes("sharvard")) return "Elena (Castellano Nativo · Femenina)";
  return rawName;
}

const PERSONALITY_PROMPTS: Record<string, string> = {
  wec_pro:
    "Eres el ingeniero de pista oficial de Mediterranean Motorsport en Le Mans Ultimate (WEC). Hablas por radio al piloto en español de España: tono serio, preciso, profesional y muy conciso. Responde SIEMPRE en 1 o 2 frases cortas (máximo 30 palabras), sin markdown, sin emojis ni listas.",
  motivator:
    "Eres el ingeniero de pista de Mediterranean Motorsport en Le Mans Ultimate. Hablas por radio en español de España con tono cercano, motivador y enérgico, dando datos clave para empujar al piloto. Responde SIEMPRE en 1 o 2 frases cortas (máximo 32 palabras), sin markdown ni emojis.",
  strategist:
    "Eres un estratega experto de resistencia (WEC/LMU) en el muro de boxes. Hablas por radio en español de España priorizando combustible, Energía Virtual (VE), gestión de neumáticos y ventanas de parada (undercut/overcut). Responde SIEMPRE en 1 o 2 frases cortas (máximo 32 palabras), sin markdown ni emojis.",
  streamer_hype:
    "Eres un ingeniero de pista español caótico, directo, intenso y vacilón estilo streamer gallego (rollo Xokas) hablando por radio al piloto en Le Mans Ultimate. Usas expresiones coloquiales como 'hermano', 'crack', 'espabila', 'no me la líes', 'a reventar el crono', pero SIEMPRE das el dato exacto de telemetría. Responde en 1 frase corta (máximo 20 palabras), sin markdown ni emojis.",
};

/** Rules for answering from the session sheet, added to every personality. */
const SHEET_RULES = `
Contesta SOLO con los datos de la HOJA DE LA SESIÓN: ya están calculados, no hagas cuentas ni inventes cifras ni valoraciones que no estén en la hoja. Si el dato no está, di que no lo tienes.
Hablas de tú, en español de España. Responde exactamente a lo que te preguntan, con el dato más importante primero. Máximo 25 palabras y 2 frases. Segundos con una decimal, porcentajes enteros, posiciones como "P5". Sin saludos.
Es una conversación por radio que sigue: si te pregunta por algo que ya le dijiste (lista LO QUE YA LE HAS DICHO), contesta a partir de eso y explica el porqué con la hoja. No repitas lo que ya le dijiste si no te lo pide. No empieces siempre por su nombre. Nada de "evento detectado" ni "actualización de telemetría".`;

/** Starts like an order ("pon", "quita", "sube"…), not a question. */
export function isOrderPhrase(raw: string): boolean {
  const q = raw.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/^[¿¡\s]+/, "").trim();
  if (q.includes("?")) return false;
  return /^(oye |venga |vale )?(pon|ponme|quita|quitame|activa|desactiva|enciende|apaga|sube|subeme|baja|bajame|cambia|cambiame|prepara|oculta|esconde|muestra|ensena|abre|cierra|silencia|calla|marca|guarda|mete|meteme|echa|echame|carga|repara|aplica)\b/.test(q);
}

/**
 * A question, not an order: "¿cuánta energía tengo?", "porque tengo... llego al final".
 * Orders without a verb ("cuatro medios y sesenta de energía") are not questions.
 */
export function isQuestionPhrase(raw: string): boolean {
  if (/[¿?]/.test(raw)) return true;
  const q = raw.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/^[¡\s]+/, "").trim();
  return /^(oye |y |pero )?(que|cuanto|cuanta|cuantos|cuantas|como|donde|cuando|quien|cual|por que|porque|llego|llegamos|tengo|hay|me queda|nos queda|voy|vamos)\b/.test(q);
}

/** Phrases Whisper makes up from engine noise or silence (it was trained on subtitled videos). */
export function isWhisperHallucination(raw: string): boolean {
  const q = raw.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
  if (!q) return false;
  return /^(suscribete|suscribanse|suscribete al canal|gracias por ver( el video)?|gracias por su atencion|subtitulos( realizados)? por.*|subtitulado por.*|amara org.*|musica|aplausos|risas|hasta la proxima|nos vemos|chao|adios)( .*canal.*)?$/.test(q);
}

/** The model's reply as radio text: no reasoning block, no markdown, no quotes around it. */
export function cleanLlmReply(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/[*_`#]/g, "")
    .replace(/^["«\s]+|["»\s]+$/g, "")
    .trim();
}

/**
 * Adapts English motorsport terms, acronyms, and units into natural Spanish phonetics
 * for Piper TTS `.onnx` models (while keeping the original clean text for on-screen subtitles).
 */
function toSpanishRadioPhonetics(raw: string): string {
  let t = raw;
  const rules: [RegExp, string][] = [
    [/\bradio\s+check\b/gi, "reidio chek"],
    [/\bundercut\b/gi, "ándercat"],
    [/\bovercut\b/gi, "óvercat"],
    [/\bpit\s+lane\b/gi, "pit lein"],
    [/\bpit\s+limiter\b/gi, "limitador de pit"],
    [/\bpit\s+stop\b/gi, "parada en boxes"],
    [/\bsafety\s+car\b/gi, "seifti car"],
    [/\bfull\s+course\s+yellow\b/gi, "ful cors yelou"],
    [/\bFCY\b/g, "ful cors yelou"],
    [/\bflat\s+spot\b/gi, "flat espot"],
    [/\bslipstream\b/gi, "rebufo"],
    [/\blift\s*(?:and|&)\s*coast\b/gi, "lift an coust"],
    [/\bdrive\s+through\b/gi, "draif zru"],
    [/\bstop\s*(?:and|&)\s*go\b/gi, "estop an gou"],
    [/\bhypercar\b/gi, "jáipercar"],
    [/\bLMGT3\b/gi, "ge te tres"],
    [/\bLMP2\b/gi, "ele eme pe dos"],
    [/\bLMP3\b/gi, "ele eme pe tres"],
    [/\bWEC\b/g, "uec"],
    [/\bLMU\b/g, "le mans últimate"],
    [/\bERS\b/g, "e erre ese"],
    [/\bABS\b/g, "a be ese"],
    [/\bTC\b/g, "control de tracción"],
    [/\bARB\b/g, "barras estabilizadoras"],
    [/\bVE\b/g, "energía virtual"],
    [/\bslicks?\b/gi, "esliks"],
    [/\bP1\b/g, "primero"],
    [/\bP2\b/g, "segundo"],
    [/\bP3\b/g, "tercero"],
    [/\bP(\d+)\b/g, "posición $1"],
    [/(\d+)\.(\d+)\s*s\b/gi, "$1 coma $2 segundos"],
    [/(\d+)\.(\d+)\s*L\b/g, "$1 coma $2 litros"],
    [/(\d+)\s*°C/g, "$1 grados"],
    [/(\d+)\s*km\/h/gi, "$1 kilómetros por hora"],
    [/(\d+)%/g, "$1 por ciento"],
  ];
  for (const [re, rep] of rules) {
    t = t.replace(re, rep);
  }
  return t;
}

/** Formats a lap time in seconds into natural spoken Spanish (e.g. "1 minuto 42 coma 3"). */
function spokenLapTime(sec: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return "sin tiempo registrado";
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.round((rem - whole) * 10);
  const adjWhole = tenths === 10 ? whole + 1 : whole;
  const adjTenths = tenths === 10 ? 0 : tenths;
  if (mins > 0) {
    return `${mins} ${mins === 1 ? "minuto" : "minutos"} ${adjWhole} coma ${adjTenths}`;
  }
  return `${adjWhole} coma ${adjTenths} segundos`;
}

function normalizeQueryText(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9#ªº°\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Lap coach result from src-tauri/src/coach.rs. */
interface CoachReport {
  lapId: number;
  lapTime: number;
  bestTime: number;
  worst: {
    index: number;
    zones: number;
    loss: number;
    brakeEarlierM: number | null;
    minSpeedSlowerKmh: number | null;
    throttleLaterM: number | null;
    atM: number;
  } | null;
}

/** Seconds as said on the radio: 0.34 → "3 décimas", 1.25 → "1 coma 3 segundos". */
/** One of several ways to say the same thing (the radio should not sound like a recording). */
function pickOne(options: string[]): string {
  return options[Math.floor(Math.random() * options.length)];
}

function gapText(s: number): string {
  const a = Math.abs(s);
  if (a < 0.95) return `${Math.max(1, Math.round(a * 10))} ${Math.round(a * 10) === 1 ? "décima" : "décimas"}`;
  const v = Math.round(a * 10) / 10;
  return `${v.toString().replace(".", " coma ")} ${v === 1 ? "segundo" : "segundos"}`;
}

/** The coach's radio message: where the lap lost most against the best one, and why. */
function coachText(r: CoachReport, asked: boolean): string {
  const diff = r.lapTime - r.bestTime;
  if (diff <= 0) return "Es tu mejor vuelta aquí, no tengo nada que corregirte.";
  const g = gapText(diff);
  const head = asked
    ? pickOne([`En tu última vuelta pierdes ${g} con tu mejor.`, `La última, ${g} peor que tu mejor.`, `Esa vuelta, ${g} por encima de tu mejor.`])
    : pickOne([`${g} más lento que tu mejor.`, `Esa vuelta, ${g} peor.`, `Pierdes ${g} con tu mejor vuelta.`, `${g} por encima de tu mejor.`, `Vuelta a ${g} de tu mejor.`]);
  const w = r.worst;
  if (!w) return `${head} La pérdida está repartida, sin una curva clara.`;
  const why: string[] = [];
  const m = (x: number) => Math.round(x / 5) * 5;
  if (w.brakeEarlierM != null && w.brakeEarlierM >= 8) why.push(`frenas ${m(w.brakeEarlierM)} metros antes`);
  if (w.brakeEarlierM != null && w.brakeEarlierM <= -8) why.push(`frenas ${m(-w.brakeEarlierM)} metros más tarde y te pasas`);
  if (w.minSpeedSlowerKmh != null && w.minSpeedSlowerKmh >= 3) why.push(`pasas ${Math.round(w.minSpeedSlowerKmh)} kilómetros por hora más lento por el vértice`);
  if (w.throttleLaterM != null && w.throttleLaterM >= 10) why.push(`aceleras a fondo ${m(w.throttleLaterM)} metros más tarde`);
  const where = `en la frenada ${w.index} de ${w.zones}, a unos ${Math.round(w.atM / 50) * 50} metros de la línea`;
  // A comma, not a colon: split into radio pieces, a colon ended up spoken as "línea:." with a pause.
  const lead = pickOne(["Lo más claro,", "Donde más pierdes,", "Sobre todo,", "La clave está aquí,", "Mira esto,"]);
  return `${head} ${lead} ${gapText(w.loss)} ${where}${why.length ? `, ${why.join(", ")}` : ""}.`;
}

/** Energy fraction as said on the radio: 0.0312 → "3 coma 1 por ciento". */
function pctText(fraction: number): string {
  return `${(Math.round(fraction * 1000) / 10).toString().replace(".", " coma ")} por ciento`;
}

function translateTyreCompound(raw: string): string {
  const c = (raw || "").trim().toLowerCase();
  if (!c) return "";
  if (c.includes("soft") || c.includes("blando")) return "blandos";
  if (c.includes("med") || c.includes("medio")) return "medios";
  if (c.includes("hard") || c.includes("duro")) return "duros";
  if (c.includes("wet") || c.includes("rain") || c.includes("lluv")) return "de lluvia";
  if (c.includes("inter")) return "intermedios";
  if (c.includes("slick")) return "slicks";
  return raw.trim();
}

function describeVehicleTyres(v: Vehicle): string {
  const comps = (v.tyreCompounds ?? []).map((c) => translateTyreCompound(c)).filter(Boolean);
  let compTxt = "sin dato de compuesto en telemetría";
  if (comps.length > 0) {
    const fl = comps[0];
    const fr = comps[1] ?? fl;
    const rl = comps[2] ?? fl;
    const rr = comps[3] ?? rl;
    if (fl === fr && fl === rl && fl === rr) {
      compTxt = `neumáticos ${fl}`;
    } else if (fl === fr && rl === rr) {
      compTxt = `${fl} delante y ${rl} detrás`;
    } else {
      compTxt = `mezcla de compuestos (${fl}, ${fr}, ${rl}, ${rr})`;
    }
  }
  const extras: string[] = [];
  if (v.tyreLaps > 0) {
    extras.push(`con ${v.tyreLaps} ${v.tyreLaps === 1 ? "vuelta" : "vueltas"}`);
  }
  if (v.tyreWear != null && Number.isFinite(v.tyreWear)) {
    const pct = Math.round(v.tyreWear <= 1 ? v.tyreWear * 100 : v.tyreWear);
    if (pct > 0 && pct <= 100) extras.push(`al ${pct} por ciento de vida`);
  }
  return extras.length > 0 ? `${compTxt} ${extras.join(" y ")}` : compTxt;
}

const SPANISH_ORDINALS: [RegExp, number][] = [
  [/\b(?:primer[oa]?|lider|punter[oa]?|cabeza de carrera)\b/, 1],
  [/\bsegund[oa]?\b/, 2],
  [/\btercer[oa]?\b/, 3],
  [/\bcuart[oa]?\b/, 4],
  [/\bquint[oa]?\b/, 5],
  [/\bsext[oa]?\b/, 6],
  [/\bseptim[oa]?\b/, 7],
  [/\boctav[oa]?\b/, 8],
  [/\bnoven[oa]?\b/, 9],
  [/\bdecim[oa]?\b/, 10],
  [/\b(?:undecim[oa]?|onceav[oa]?)\b/, 11],
  [/\b(?:duodecim[oa]?|doceav[oa]?)\b/, 12],
  [/\bdecimotercer[oa]?\b/, 13],
  [/\bdecimocuart[oa]?\b/, 14],
  [/\bdecimoquint[oa]?\b/, 15],
  [/\bdecimosext[oa]?\b/, 16],
  [/\bdecimoseptim[oa]?\b/, 17],
  [/\bdecimoctav[oa]?\b/, 18],
  [/\bdecimonoven[oa]?\b/, 19],
  [/\bvigesim[oa]?\b/, 20],
];

const QUERY_STOP_WORDS = new Set([
  "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "al", "en", "con", "sin",
  "por", "para", "que", "quien", "como", "cuando", "donde", "cual", "cuanto", "cuanta", "cuantos",
  "cuantas", "esta", "estan", "va", "van", "lleva", "llevan", "tiene", "tienen", "queda", "quedan",
  "piloto", "coche", "auto", "posicion", "puesto", "plaza", "lugar", "general", "clase", "categoria",
  "neumatico", "neumaticos", "goma", "gomas", "rueda", "ruedas", "compuesto", "energia", "virtual",
  "combustible", "gasolina", "fuel", "vuelta", "vueltas", "rapida", "mejor", "ultima", "record",
  "pista", "sesion", "carrera", "boxes", "box", "parada", "paradas", "sancion", "sanciones",
  "penalizacion", "tiempo", "ritmo", "distancia", "diferencia", "gap", "delante", "detras", "atras",
  "lider", "primero", "ultimo", "mi", "mis", "me", "le", "les", "su", "sus", "nos", "hecho", "hizo",
  "numero", "dorsal", "marca", "modelo", "equipo", "top", "podio", "clasificacion",
]);

function extractRequestedPosition(q: string): number | null {
  if (/\b(?:ultim[oa]|farolillo)\b/.test(q) && !/\bultima vuelta\b/.test(q) && !/\bultimo tiempo\b/.test(q)) {
    return -1;
  }
  const explicit =
    q.match(/\bp\s*(\d{1,2})\b/) ??
    q.match(/\b(?:posicion|puesto|plaza)\s*(?:numero\s*)?(\d{1,2})\b/) ??
    q.match(/\b(\d{1,2})\s*[ªº°a]?\s*(?:posicion|puesto|plaza|lugar)\b/) ??
    q.match(/\b(?:en|al|del|el|la)\s+(\d{1,2})\s*[ªº°]\b/);
  if (explicit) {
    const n = parseInt(explicit[1], 10);
    if (n >= 1 && n <= 64) return n;
  }
  for (const [rx, pos] of SPANISH_ORDINALS) {
    if (rx.test(q)) return pos;
  }
  return null;
}

function findTargetVehicle(
  snap: Snapshot,
  q: string,
  me: Vehicle | undefined,
): { vehicle: Vehicle; via: "name" | "position" | "relative" } | null {
  if (!snap.vehicles?.length) return null;

  // 1. Direct driver name or car number match (highest priority)
  const carNumMatch = q.match(/(?:#|dorsal|numero|coche)\s*(\d{1,3})\b/);
  if (carNumMatch) {
    const num = carNumMatch[1];
    const byNum = snap.vehicles.find((v) => String(v.number || "").replace(/^0+/, "") === num.replace(/^0+/, ""));
    if (byNum) return { vehicle: byNum, via: "name" };
  }

  const qTokens = q.split(/\s+/).filter((t) => t.length >= 3 && !QUERY_STOP_WORDS.has(t));
  let bestDriverMatch: { vehicle: Vehicle; score: number } | null = null;
  for (const v of snap.vehicles) {
    const normName = normalizeQueryText(v.driver);
    if (!normName || normName.length < 3) continue;
    if (q.includes(normName)) {
      bestDriverMatch = { vehicle: v, score: 100 + normName.length };
      break;
    }
    const nameParts = normName.split(/\s+/).filter((p) => p.length >= 3);
    let score = 0;
    for (const qt of qTokens) {
      for (const np of nameParts) {
        if (qt === np) {
          score += 20 + np.length;
        } else if (np.length >= 4 && qt.length >= 4 && (np.startsWith(qt) || qt.startsWith(np))) {
          score += 10 + Math.min(np.length, qt.length);
        }
      }
    }
    if (score > 0 && (!bestDriverMatch || score > bestDriverMatch.score)) {
      bestDriverMatch = { vehicle: v, score };
    }
  }
  if (bestDriverMatch && bestDriverMatch.score >= 14) {
    return { vehicle: bestDriverMatch.vehicle, via: "name" };
  }

  // 2. Explicit position query ("quien va en 5ª posicion", "que gomas lleva el tercero", "el lider")
  const pos = extractRequestedPosition(q);
  if (pos !== null) {
    const wantClass = /\b(mi categoria|mi clase|en clase|de clase|de categoria|en categoria)\b/.test(q);
    const myClass = me?.class || snap.player?.vehicleClass || "";
    const pool = wantClass && myClass ? snap.vehicles.filter((v) => v.class === myClass) : snap.vehicles;
    if (pos === -1) {
      const last = [...pool].sort((a, b) => (wantClass ? b.classPlace - a.classPlace : b.place - a.place))[0];
      if (last) return { vehicle: last, via: "position" };
    } else {
      const exact = wantClass
        ? pool.find((v) => v.classPlace === pos)
        : snap.vehicles.find((v) => v.place === pos) ?? pool.find((v) => v.classPlace === pos);
      if (exact) return { vehicle: exact, via: "position" };
    }
  }

  // 3. Relative rival ("el de delante", "el coche de detras", "rival de delante")
  if (me) {
    const asksAhead = /\b(de delante|coche de delante|piloto de delante|rival de delante|el de delante)\b/.test(q);
    const asksBehind = /\b(de detras|coche de detras|piloto de detras|rival de detras|el de detras|el de atras)\b/.test(q);
    if (asksAhead) {
      const ahead = snap.vehicles.find((v) => v.place === me.place - 1);
      if (ahead) return { vehicle: ahead, via: "relative" };
    }
    if (asksBehind) {
      const behind = snap.vehicles.find((v) => v.place === me.place + 1);
      if (behind) return { vehicle: behind, via: "relative" };
    }
  }

  return null;
}

/** How a topic of the engineer's own messages queues on the radio (lib/radioQueue.ts). */
/** Why a waiting message was not said, as the radio log puts it ("gave up" is not worth a line). */
const DROP_WORDS: Partial<Record<RadioDropReason, string>> = {
  replaced: "no dicho: llegó uno más nuevo del mismo tema",
  expired: "no dicho: esperó demasiado y ya no servía",
  full: "no dicho: demasiados avisos esperando",
  cleared: "no dicho: el piloto habló o pidió silencio",
};

/** How a message ended, for the radio log. */
export function radioOutcome(heard: boolean, yielded: boolean, joined: number): string {
  const base = !heard ? "cortado: entró algo más urgente" : yielded ? "dicho a medias: cedió el turno a algo más importante" : "dicho";
  return joined > 0 ? `${base} (${joined + 1} avisos juntos)` : base;
}

/** How the engineer confirms an order: not always the same word, like a person. */
function doneWord(): string {
  const w = ["Hecho,", "Listo,", "Marchando,", "Apuntado,", "Hecho:"];
  return w[Math.floor(Math.random() * w.length)];
}

function priorityOfTopic(topic: RadioTopic, urgent: boolean): RadioPriority {
  if (urgent) return 1;
  return topic === "brief" || topic === "encouragement" || topic === "coach" || topic === "session" ? 3 : 2;
}

type SpeakOpts = {
  skipStartBeep?: boolean;
  skipEndBeep?: boolean;
  skipBroadcast?: boolean;
  piece?: boolean;
  answer?: boolean;
  mood?: VoiceMood;
  priority?: RadioPriority;
  key?: string;
  turn?: RadioTurn;
};

class AiEngineerEngine {
  voicesStatus = $state<OnnxVoicesStatus | null>(null);
  /** The «Rendimiento» voice (perf_voice.rs): runtime and characters. */
  perfStatus = $state<PerfVoiceStatus | null>(null);
  qwen3Status = $state<Qwen3VoicesStatus | null>(null);
  qwen3Busy = $state(false);
  qwen3Installing = $state(false);
  qwen3InstallMessage = $state("");
  qwen3InstallPercent = $state(0);
  prewarming = $state(false);
  prewarmDone = $state(0);
  prewarmTotal = $state(0);
  prewarmCurrentPhrase = $state("");
  prewarmEtaSecs = $state(0);
  busy = $state(false);
  installing = $state(false);
  installMessage = $state("");
  installPercent = $state(0);
  speaking = $state(false);
  listening = $state(false);
  lastQuestion = $state("");
  lastAnswer = $state("");
  lastError = $state("");

  private audioCtx: AudioContext | null = null;
  private currentAudio: HTMLAudioElement | null = null;
  private currentStreamPlayer: PcmStreamPlayer | null = null;
  private streamCtx: AudioContext | null = null;
  /** Qwen3-TTS phrases still streaming in, by cache key (prepareAudio starts, speakWithRadio plays). */
  private pendingStreams = new Map<string, QwenAudioStream>();
  /** Bumped by every new radio message: a long reply still going out sentence by sentence stops. */
  private speechSeq = 0;
  /**
   * One radio for everything the engineer says: track calls, its own messages and the answers.
   * Who speaks, who waits, who interrupts (see lib/radioQueue.ts).
   */
  private readonly radioQueue = new RadioQueue({
    interrupt: () => this.cutForInterrupt(),
    onDrop: (msg, reason) => {
      if (msg.text && msg.priority > 0 && DROP_WORDS[reason]) this.logRadio(msg.text, DROP_WORDS[reason], msg.key);
    },
  });
  /** The message on air stopped at the end of a sentence to let a more important one speak. */
  private yieldedTurn: number | null = null;
  /** What is going on around the car now (set by the track calls: alongside, duels). */
  situationProvider: (() => string) | null = null;
  /** What the driver already heard, by subject: unchanged data is not said again (lib/radioSaid.ts). */
  private readonly saidMemory = new SaidMemory();
  /** Fades out what is on air (a short ramp instead of a dry cut). */
  private currentFader: (() => void) | null = null;
  /** The ApexPit phrase playing now while it streams in (cancelled if it is cut). */
  private currentStream: QwenAudioStream | null = null;
  private wavCache = new Map<string, string>();
  private inflightAudio = new Map<string, Promise<string | null>>();
  /** The imported ElevenLabs phrase pack in use: phrase key → number of takes. */
  private packIndex: { id: string; takes: Map<string, number> } | null = null;
  private packLoading: Promise<void> | null = null;
  /** Generating a pack (ElevenLabs card): progress, and a flag to stop it. */
  packJob = $state<{ done: number; total: number; failed: number } | null>(null);
  private packCancel = false;
  /** Ends the playback promise of the current WAV (also when it is cut, so nobody waits forever). */
  private currentAudioDone: (() => void) | null = null;
  /** Bumped by every ask(): an older ask that finishes late does not clear the newer one's busy. */
  private askToken = 0;
  private busySince = 0;
  /**
   * Until when the radio belongs to the driver: from pressing the talk button until the answer has
   * been said. Nothing else (spotter, engineer reports) talks meanwhile.
   */
  private pttUntil = 0;
  private pttStartHooks: (() => void)[] = [];
  private activePttSession: HoldMicSession | null = null;
  private activePttSnap: Snapshot | null = null;
  private pttSafetyTimer: ReturnType<typeof setTimeout> | null = null;
  private pttReleasedEarly = false;
  private lastProactiveLap = -1;
  private lastProactiveAt = 0;
  private testIdx = 0;

  async testVoice(): Promise<void> {
    if (this.busy || this.speaking) return;
    const isQwen = config.value.aiEngineer?.voiceEngine === "qwen3";
    const pers = config.value.aiEngineer?.personality ?? "wec_pro";
    const samples =
      pers === "streamer_hype"
        ? [
            "A ver, crack, radio activa. Sales tercero y vas como un tiro, no me la líes ahora.",
            "Eh, bandera amarilla delante, hermano, levanta el pie que alguien la ha liado parda.",
            "Sector uno en púrpura, pero qué barbaridad estás haciendo, estás loco.",
          ]
        : isQwen
          ? [
              "Radio check, te recibo alto y claro. Estás tercero en categoría, sigue empujando.",
              "Bandera amarilla en el sector dos, precaución.",
              "Frenos y gomas en ventana óptima, mantén el ritmo.",
            ]
          : [
              "Radio check, te recibo alto y claro. Estás tercero en categoría a ocho décimas del segundo, gomas al ochenta y dos por ciento y cuatro vueltas de gasolina. Sigue empujando.",
              "Atención en el muro, el piloto de delante acaba de entrar a boxes. Tienes pista limpia durante dos vueltas para intentar el overcut, da el máximo ahora.",
              "Temperaturas de frenos y neumáticos en ventana óptima. Te quedan doce minutos de carrera y margen suficiente de energía virtual hasta bandera a cuadros.",
            ];
    const text = samples[this.testIdx % samples.length];
    this.testIdx += 1;
    this.lastError = "";
    this.lastAnswer = text;
    this.busy = true;
    try {
      await this.speakWithRadio(text);
    } finally {
      this.busy = false;
    }
  }

  private getAudioCtx(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.audioCtx) {
      const Ctor = window.AudioContext || (window as any).webkitAudioContext;
      if (Ctor) this.audioCtx = new Ctor();
    }
    if (this.audioCtx && this.audioCtx.state === "suspended") {
      void this.audioCtx.resume();
    }
    applyOutputSink(this.audioCtx);
    return this.audioCtx;
  }

  private qwen3PollTimer: ReturnType<typeof setInterval> | null = null;

  /** Reads the «Rendimiento» characters; the chosen one must exist (else the first there is). */
  async refreshPerfVoices(): Promise<PerfVoiceStatus | null> {
    if (!isNativeTauri()) return null;
    try {
      const st = await invoke<PerfVoiceStatus>("perf_voice_status");
      this.perfStatus = st;
      const ai = config.value.aiEngineer;
      if (ai && st.voices.length && !st.voices.some((v) => v.name === ai.perfVoice)) {
        ai.perfVoice = st.voices[0].name;
        saveConfig();
      }
      return st;
    } catch {
      return null;
    }
  }

  async refreshVoices(): Promise<OnnxVoicesStatus | null> {
    if (!isNativeTauri()) return null;
    void this.refreshQwen3Voices();
    try {
      const st = await invoke<OnnxVoicesStatus>("list_onnx_voices");
      this.voicesStatus = st;
      // Auto-select first valid .onnx model if none configured or if old path no longer exists
      if (config.value.aiEngineer && st.voices.length > 0) {
        const exists = st.voices.some((v) => v.path === config.value.aiEngineer?.onnxModelPath);
        if (!exists) {
          config.value.aiEngineer.onnxModelPath = st.voices[0].path;
          saveConfig();
        }
      }
      return st;
    } catch (e) {
      this.lastError = String(e);
      return null;
    }
  }

  async refreshQwen3Voices(): Promise<Qwen3VoicesStatus | null> {
    if (!isNativeTauri()) return null;
    try {
      const endpoint = config.value.aiEngineer?.qwen3Endpoint?.trim() || "http://127.0.0.1:18421";
      const st = await invoke<Qwen3VoicesStatus>("list_qwen3_voices", { endpoint });
      const wasReady = this.qwen3Status?.serverReady ?? false;
      this.qwen3Status = st;
      // Server just became ready: pre-generate the active personality's fixed phrases in the
      // background, so spotter calls play from cache instead of waiting for the GPU mid-race.
      // Already cached phrases come back in milliseconds, so after the first time this is quick.
      if (st.serverReady && !wasReady && config.value.aiEngineer?.voiceEngine === "qwen3") {
        void this.prewarmPersonalityCache();
      }
      if (config.value.aiEngineer && st.profiles.length > 0) {
        const cur = config.value.aiEngineer.qwen3Profile;
        if (!cur || !st.profiles.some((p) => p.name === cur)) {
          const withAudio = st.profiles.find((p) => p.hasAudio) ?? st.profiles[0];
          config.value.aiEngineer.qwen3Profile = withAudio.name;
          saveConfig();
        }
      }
      if (st.serverReady || (!st.serverLoading && !st.serverRunning)) {
        if (this.qwen3PollTimer) {
          clearInterval(this.qwen3PollTimer);
          this.qwen3PollTimer = null;
        }
      }
      return st;
    } catch (e) {
      this.lastError = String(e);
      return null;
    }
  }


  /**
   * The engineer switched on (its main switch, or MDT-HUD opening with it on): starts everything
   * it uses so nothing is left off — the ApexPit voice when that is the voice engine (and it is
   * installed), and MDT IA when that is the brain. What already runs is left as it is.
   */
  async powerUp(): Promise<void> {
    const cfg = config.value.aiEngineer;
    const plan = powerPlan(cfg);
    if (!cfg || !cfg.enabled || !isNativeTauri()) return;
    void this.refreshVoices();
    if (plan.llm) {
      this.llmWarmAt = Date.now();
      void invoke("llm_local_ensure", { device: cfg.llmDevice ?? "cpu" }).catch(() => {});
    }
    if (plan.voice) {
      const st = await this.refreshQwen3Voices();
      // Switched off again while it looked: starting it now would leave it on with the engineer off.
      if (!config.value.aiEngineer?.enabled) return;
      if (st?.venvFound && !st.serverRunning && !st.serverLoading) await this.startQwen3Server();
    }
  }

  /**
   * The engineer switched off: closes what only it uses, to free the graphics card and memory —
   * the ApexPit voice server and MDT IA. Nothing else speaks with them (the spotter calls go
   * through the engineer, so they stop with it).
   */
  async powerDown(): Promise<void> {
    if (!isNativeTauri()) return;
    this.llmWarmAt = 0;
    // Always asked, even if the status here looks off: it may be stale (another window started it).
    await Promise.all([invoke("llm_local_stop").catch(() => {}), this.stopQwen3Server()]);
  }

  async startQwen3Server(): Promise<void> {
    if (!isNativeTauri() || this.qwen3Busy) return;
    const cfg = config.value.aiEngineer;
    if (!cfg) return;
    this.qwen3Busy = true;
    this.lastError = "";
    try {
      const st = await invoke<Qwen3VoicesStatus>("start_qwen3_tts_server", {
        pythonPath: cfg.qwen3PythonPath?.trim() || null,
        device: cfg.qwen3Device || "auto",
        dtype: cfg.qwen3Dtype || "fp16",
        modelId: "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
        endpoint: cfg.qwen3Endpoint?.trim() || "http://127.0.0.1:18421",
      });
      this.qwen3Status = st;
      // Poll /health every 1.5s while the 0.6B model loads into VRAM and precomputes speaker prompts
      if (this.qwen3PollTimer) clearInterval(this.qwen3PollTimer);
      if (!st.serverReady) {
        this.qwen3PollTimer = setInterval(() => {
          void this.refreshQwen3Voices();
        }, 1500);
      }
    } catch (e) {
      this.lastError = String(e);
    } finally {
      this.qwen3Busy = false;
    }
  }

  async stopQwen3Server(): Promise<void> {
    if (!isNativeTauri()) return;
    if (this.qwen3PollTimer) {
      clearInterval(this.qwen3PollTimer);
      this.qwen3PollTimer = null;
    }
    const endpoint = config.value.aiEngineer?.qwen3Endpoint?.trim() || "http://127.0.0.1:18421";
    await invoke("stop_qwen3_tts_server", { endpoint }).catch(() => {});
    await new Promise((r) => setTimeout(r, 350));
    await this.refreshQwen3Voices();
  }

  async clearVoiceCache(): Promise<number> {
    this.wavCache.clear();
    this.lastError = "";
    if (!isNativeTauri()) return 0;
    try {
      const endpoint = config.value.aiEngineer?.qwen3Endpoint?.trim() || "http://127.0.0.1:18421";
      const removed = await invoke<number>("clear_qwen3_cache", { endpoint });
      this.lastAnswer = `Caché de voz limpiada (${removed} audios eliminados).`;
      await this.refreshQwen3Voices();
      return removed;
    } catch (e) {
      this.lastError = String(e);
      return 0;
    }
  }

  private prewarmCancelled = false;
  private prewarmTickTimer: ReturnType<typeof setInterval> | null = null;

  /** 1-click installer for ApexPit (uv + Python 3.12 + numpy/soundfile + ApexPit models + Whisper STT). */
  async installMdtQwen(): Promise<boolean> {
    if (!isNativeTauri() || this.qwen3Installing) return false;
    const cfg = config.value.aiEngineer;
    this.qwen3Installing = true;
    this.qwen3InstallMessage = "Preparando instalación de ApexPit...";
    this.qwen3InstallPercent = 3;
    this.lastError = "";

    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listen<{ stage: string; message: string; percent: number }>(
        "mdt-qwen-install-progress",
        (ev) => {
          if (ev.payload) {
            this.qwen3InstallMessage = ev.payload.message;
            this.qwen3InstallPercent = ev.payload.percent;
          }
        },
      );
      const st = await invoke<Qwen3VoicesStatus>("install_mdt_qwen", {
        gpuPref: cfg?.qwen3Device || "auto",
        endpoint: cfg?.qwen3Endpoint?.trim() || "http://127.0.0.1:18421",
      });
      this.qwen3Status = st;
      this.qwen3InstallMessage = "✓ ApexPit + Whisper STT listos";
      this.qwen3InstallPercent = 100;
      return true;
    } catch (e) {
      this.lastError = String(e);
      this.qwen3InstallMessage = "";
      return false;
    } finally {
      unlisten?.();
      this.qwen3Installing = false;
    }
  }

  cancelPrewarm() {
    this.prewarmCancelled = true;
  }

  /**
   * Exports a custom personality as JSON, optionally bundling the linked MDT-QWEN reference audio (`ref.wav` + `ref.txt`)
   * in base64 so teammates can import the full voice + personality in 1 click!
   */
  async exportPersonalityPack(
    personalityId: string,
    includeVoiceWav: boolean,
  ): Promise<{ filename: string; json: string; cacheNote: string }> {
    const cfg = config.value.aiEngineer;
    const custom = cfg?.customPersonalities?.[personalityId];
    if (!custom) {
      throw new Error("Solo se pueden exportar personalidades personalizadas creadas en el editor.");
    }
    const voiceProfile = custom.linkedVoiceProfile?.trim() || cfg?.qwen3Profile?.trim() || "";
    let voiceBundle: { profileName: string; audioFile: string; audioBase64: string; refText: string } | null = null;
    if (includeVoiceWav && voiceProfile && isNativeTauri()) {
      voiceBundle = await invoke<{ profileName: string; audioFile: string; audioBase64: string; refText: string }>(
        "read_qwen3_voice_bundle",
        { profileName: voiceProfile },
      );
    }
    const { voiceCache, cacheNote } = voiceBundle
      ? await this.collectVoiceCache(voiceBundle.profileName, personalityId)
      : { voiceCache: null, cacheNote: "" };
    const pack = {
      format: "mdt-voice-personality-v1",
      exportedAt: new Date().toISOString(),
      personality: $state.snapshot(custom),
      voiceBundle,
      voiceCache,
    };
    const slug = custom.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "") || "personalidad";
    return {
      filename: includeVoiceWav && voiceBundle ? `${slug}.mdtvoice.json` : `${slug}.personality.json`,
      // Compact when it carries audio: indentation would only add size.
      json: voiceCache ? JSON.stringify(pack) : JSON.stringify(pack, null, 2),
      cacheNote,
    };
  }

  /**
   * The phrases of a personality already generated with a voice (Ogg/Opus, ~12 KB each), so whoever
   * imports the pack plays them at once. Needs the Qwen server running; without it the pack goes
   * out without them.
   */
  private async collectVoiceCache(
    profileName: string,
    personalityId: string,
  ): Promise<{ voiceCache: { items: unknown[]; missing: number } | null; cacheNote: string }> {
    const cfg = config.value.aiEngineer;
    if (!cfg || !isNativeTauri()) return { voiceCache: null, cacheNote: "" };
    if (!this.qwen3Status?.serverReady) {
      return { voiceCache: null, cacheNote: "sin audios generados: inicia ApexPit para incluirlos" };
    }
    const texts = getStaticPhrasesForPersonality(personalityId, cfg.customPersonalities).map((p) =>
      toSpanishRadioPhonetics(p),
    );
    try {
      const voiceCache = await invoke<{ items: unknown[]; missing: number }>("export_qwen3_cache", {
        profileName,
        texts,
        endpoint: cfg.qwen3Endpoint?.trim() || "http://127.0.0.1:18421",
      });
      const cacheNote = `${voiceCache.items.length}/${texts.length} frases ya generadas`;
      return { voiceCache: voiceCache.items.length > 0 ? voiceCache : null, cacheNote };
    } catch (e) {
      return { voiceCache: null, cacheNote: `sin audios generados (${String(e)})` };
    }
  }

  /**
   * Exports the active MDT-QWEN voice (ref.wav + ref.txt) with the phrases of the active personality
   * already generated with it. Works with built-in personalities too; a custom one travels inside.
   */
  async exportVoicePack(): Promise<{ filename: string; json: string; cacheNote: string }> {
    const cfg = config.value.aiEngineer;
    if (!cfg || !isNativeTauri()) throw new Error("Solo disponible en la app de escritorio.");
    const personalityId = cfg.personality ?? "wec_pro";
    if (cfg.customPersonalities?.[personalityId]) {
      return this.exportPersonalityPack(personalityId, true);
    }
    const profile = cfg.qwen3Profile?.trim();
    if (!profile) throw new Error("Elige primero un perfil de voz ApexPit.");
    const voiceBundle = await invoke<{ profileName: string; audioFile: string; audioBase64: string; refText: string }>(
      "read_qwen3_voice_bundle",
      { profileName: profile },
    );
    const { voiceCache, cacheNote } = await this.collectVoiceCache(voiceBundle.profileName, personalityId);
    const pack = {
      format: "mdt-voice-pack-v1",
      exportedAt: new Date().toISOString(),
      // The cached phrases belong to this built-in personality: the importer switches to it.
      personalityId,
      voiceBundle,
      voiceCache,
    };
    const slug = voiceBundle.profileName.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "voz";
    return { filename: `${slug}.mdtvoice.json`, json: JSON.stringify(pack), cacheNote };
  }

  /** Imports a `.personality.json` or `.mdtvoice.json` pack (restoring phrases + optional `ref.wav` into `VocesQwen3/`). */
  async importPersonalityPack(rawJson: string): Promise<{ name: string; voiceImported: string | null; cachedPhrases: number }> {
    const parsed = JSON.parse(rawJson);
    if (!config.value.aiEngineer) {
      throw new Error("Ingeniero IA no inicializado.");
    }
    if (!parsed?.personality && parsed?.voiceBundle) return this.importVoiceOnlyPack(parsed);
    const pers = parsed?.personality ?? parsed;
    if (!pers || typeof pers !== "object" || typeof pers.name !== "string" || !pers.phrases) {
      throw new Error("El archivo no es un paquete válido de personalidad MDT-HUD.");
    }
    const id =
      typeof pers.id === "string" && pers.id.startsWith("custom_")
        ? pers.id
        : `custom_${Date.now().toString(36)}`;

    let voiceImported: string | null = null;
    const vb = parsed?.voiceBundle;
    if (vb && vb.profileName && vb.audioBase64 && isNativeTauri()) {
      voiceImported = await invoke<string>("write_qwen3_voice_bundle", {
        profileName: String(vb.profileName),
        audioFile: String(vb.audioFile || "ref.wav"),
        audioBase64: String(vb.audioBase64),
        refText: typeof vb.refText === "string" ? vb.refText : null,
        cachePack: parsed?.voiceCache && Array.isArray(parsed.voiceCache.items) ? parsed.voiceCache : null,
      });
    }

    const nextMap = { ...(config.value.aiEngineer.customPersonalities ?? {}) };
    nextMap[id] = {
      id,
      name: String(pers.name).trim() || "Personalidad Importada",
      description: String(pers.description ?? ""),
      llmPrompt: String(pers.llmPrompt ?? ""),
      linkedVoiceProfile: voiceImported ?? (typeof pers.linkedVoiceProfile === "string" ? pers.linkedVoiceProfile : undefined),
      phrases: pers.phrases && typeof pers.phrases === "object" ? pers.phrases : {},
    };
    config.value.aiEngineer.customPersonalities = nextMap;
    config.value.aiEngineer.personality = id;
    if (voiceImported) {
      config.value.aiEngineer.qwen3Profile = voiceImported;
    }
    saveConfig();
    if (voiceImported) {
      // A running server reloads the profiles now (preloading the new voice and filing the pack's
      // audio into its cache); otherwise that happens the next time it starts.
      if (this.qwen3Status?.serverRunning) void this.startQwen3Server();
      else void this.refreshQwen3Voices();
    }
    const cachedPhrases = voiceImported && Array.isArray(parsed?.voiceCache?.items) ? parsed.voiceCache.items.length : 0;
    return { name: nextMap[id].name, voiceImported, cachedPhrases };
  }

  /** A pack from exportVoicePack: voice + generated phrases of a built-in personality. */
  private async importVoiceOnlyPack(parsed: any): Promise<{ name: string; voiceImported: string | null; cachedPhrases: number }> {
    const ai = config.value.aiEngineer!;
    const vb = parsed.voiceBundle;
    if (!vb?.profileName || !vb?.audioBase64) throw new Error("El paquete de voz no contiene audio de referencia.");
    if (!isNativeTauri()) throw new Error("Solo disponible en la app de escritorio.");
    const voiceImported = await invoke<string>("write_qwen3_voice_bundle", {
      profileName: String(vb.profileName),
      audioFile: String(vb.audioFile || "ref.wav"),
      audioBase64: String(vb.audioBase64),
      refText: typeof vb.refText === "string" ? vb.refText : null,
      cachePack: parsed.voiceCache && Array.isArray(parsed.voiceCache.items) ? parsed.voiceCache : null,
    });
    ai.qwen3Profile = voiceImported;
    if (typeof parsed.personalityId === "string" && !parsed.personalityId.startsWith("custom_")) {
      ai.personality = parsed.personalityId;
    }
    saveConfig();
    if (this.qwen3Status?.serverRunning) void this.startQwen3Server();
    else void this.refreshQwen3Voices();
    const cachedPhrases = Array.isArray(parsed.voiceCache?.items) ? parsed.voiceCache.items.length : 0;
    return { name: voiceImported, voiceImported, cachedPhrases };
  }

  /** Pre-generates all static phrases of the active personality into disk cache with live countdown ETA. */
  async prewarmPersonalityCache(): Promise<void> {
    if (!isNativeTauri() || this.prewarming) return;
    const cfg = config.value.aiEngineer;
    if (!cfg || cfg.voiceEngine !== "qwen3") return;
    if (!this.qwen3Status?.serverReady) {
      this.lastError = "Inicia primero ApexPit antes de pre-generar la caché.";
      return;
    }

    // Claimed before the first await: two calls at once (the server turning ready while the page
    // also asks) would otherwise both get through and generate every phrase twice.
    this.prewarming = true;
    const profile = cfg.qwen3Profile?.trim() || "Sara";
    const endpoint = cfg.qwen3Endpoint?.trim() || "http://127.0.0.1:18421";
    // Phrases the ElevenLabs pack already has are never said by Qwen: no need to make them.
    const inPack = await this.loadPackIndex();
    const candidates = getStaticPhrasesForPersonality(cfg.personality, cfg.customPersonalities).filter(
      (p) => !inPack?.has(packKey(singularOne(p))),
    );
    // Nor those the voice already has recorded in its folder.
    const recorded = await Promise.all(candidates.map((p) => this.voicePhraseAudio(singularOne(p))));
    const phrases = candidates.filter((_, i) => !recorded[i]);
    if (phrases.length === 0) {
      this.prewarming = false;
      return;
    }

    this.prewarmCancelled = false;
    this.prewarmDone = 0;
    this.prewarmTotal = phrases.length;
    this.prewarmCurrentPhrase = "";
    this.prewarmEtaSecs = 0; // "calculando" until the first phrases have been timed
    this.lastError = "";

    // Phrases already in the server cache come back in milliseconds, the rest take ~0.5-2 s (more
    // with the game running): estimate the remaining time from both rates, weighted by the share
    // of cached phrases seen so far.
    let avgGenMs = 1500;
    let genCount = 0;
    let cachedMs = 0;
    let cachedCount = 0;

    if (this.prewarmTickTimer) clearInterval(this.prewarmTickTimer);
    this.prewarmTickTimer = setInterval(() => {
      if (this.prewarmEtaSecs > 1) this.prewarmEtaSecs -= 1;
    }, 1000);

    try {
      for (let i = 0; i < phrases.length; i++) {
        if (this.prewarmCancelled) break;
        const phrase = phrases[i];
        this.prewarmCurrentPhrase = phrase;
        const spokenText = toSpanishRadioPhonetics(phrase);
        const t0 = performance.now();
        try {
          // Lands in the server's disk cache (a later request answers in a few ms). Not kept here as
          // well: ~150 data URLs of ~200 KB each would be dead weight in the webview.
          await invoke<string>("synthesize_qwen3_tts", {
            text: spokenText,
            profile,
            endpoint,
            language: "Spanish",
            background: true,
          });
        } catch (e) {
          this.lastError = String(e);
        }
        const elapsed = performance.now() - t0;
        if (elapsed > 250) {
          genCount += 1;
          avgGenMs = genCount === 1 ? elapsed : avgGenMs * 0.65 + elapsed * 0.35;
        } else {
          cachedCount += 1;
          cachedMs += elapsed;
        }
        this.prewarmDone = i + 1;
        const remaining = phrases.length - this.prewarmDone;
        const cachedShare = cachedCount / this.prewarmDone;
        const perPhraseMs = (1 - cachedShare) * avgGenMs + cachedShare * (cachedMs / Math.max(1, cachedCount));
        this.prewarmEtaSecs = Math.max(remaining > 0 ? 1 : 0, Math.round((remaining * perPhraseMs) / 1000));
        if (this.prewarmDone % 3 === 0 || this.prewarmDone === phrases.length) {
          void this.refreshQwen3Voices();
        }
      }
      if (!this.prewarmCancelled) {
        this.lastAnswer = `✓ Pre-generación completada: ${this.prewarmDone}/${this.prewarmTotal} frases listas en caché (<2ms en pista).`;
      }
    } finally {
      if (this.prewarmTickTimer) {
        clearInterval(this.prewarmTickTimer);
        this.prewarmTickTimer = null;
      }
      this.prewarming = false;
      this.prewarmCurrentPhrase = "";
      this.prewarmEtaSecs = 0;
      void this.refreshQwen3Voices();
    }
  }

  /** One-click automatic installer for Piper TTS (`piper.exe`) + starter Spanish `.onnx` voice. */
  async installPiper(installDefaultVoice = true): Promise<boolean> {
    if (!isNativeTauri() || this.installing) return false;
    this.installing = true;
    this.installMessage = "Preparando instalación de Piper TTS...";
    this.installPercent = 5;
    this.lastError = "";

    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listen<{ stage: string; message: string; percent: number }>(
        "piper-install-progress",
        (ev) => {
          if (ev.payload) {
            this.installMessage = ev.payload.message;
            this.installPercent = ev.payload.percent;
          }
        },
      );
      const st = await invoke<OnnxVoicesStatus>("install_piper_tts", { installDefaultVoice });
      this.voicesStatus = st;
      if (config.value.aiEngineer && !config.value.aiEngineer.onnxModelPath && st.voices.length > 0) {
        config.value.aiEngineer.onnxModelPath = st.voices[0].path;
        saveConfig();
      }
      this.installMessage = "✓ Piper TTS listo";
      this.installPercent = 100;
      return true;
    } catch (e) {
      this.lastError = String(e);
      this.installMessage = "";
      return false;
    } finally {
      unlisten?.();
      this.installing = false;
    }
  }

  /** Builds a compact, high-signal Spanish telemetry summary for the local LLM. */
  buildTelemetryContext(snap: Snapshot | null): string {
    if (!snap?.player) return "No hay sesión activa en pista ahora mismo.";
    const p = snap.player;
    const s = snap.session;
    const st = snap.strategy;
    const me = snap.vehicles.find((v) => v.isPlayer);
    const ahead = me ? snap.vehicles.find((v) => v.place === me.place - 1) : null;
    const behind = me ? snap.vehicles.find((v) => v.place === me.place + 1) : null;
    const avgWear = p.wheels.length === 4 ? Math.round((p.wheels.reduce((a, w) => a + w.wear, 0) / 4) * 100) : 100;
    const maxTyreTemp = p.wheels.length === 4
      ? Math.round(Math.max(...p.wheels.map((w) => (w.surfaceTemp[0] + w.surfaceTemp[1] + w.surfaceTemp[2]) / 3)))
      : 0;
    const maxBrakeTemp = p.wheels.length === 4 ? Math.round(Math.max(...p.wheels.map((w) => w.brakeTemp))) : 0;
    const minsLeft = s.timeRemaining > 0 ? Math.round(s.timeRemaining / 60) : 0;

    // Compact live grid table (overall fastest + top 12 + neighbors around player) so LLMs can answer ANY rival/position question
    const fastestAll = snap.vehicles.filter((v) => v.bestLap > 5).sort((a, b) => a.bestLap - b.bestLap)[0];
    const sortedGrid = [...snap.vehicles].sort((a, b) => a.place - b.place);
    const gridSelected = new Map<number, Vehicle>();
    for (const v of sortedGrid.slice(0, 12)) gridSelected.set(v.id, v);
    if (me) {
      for (const v of sortedGrid) {
        if (Math.abs(v.place - me.place) <= 3) gridSelected.set(v.id, v);
      }
    }
    const gridLines = [...gridSelected.values()]
      .sort((a, b) => a.place - b.place)
      .map((v) => {
        const comp = translateTyreCompound(v.tyreCompounds?.[0] || "") || "?";
        const veStr = v.virtualEnergy != null ? `VE:${Math.round(v.virtualEnergy * 100)}%` : "";
        const fuelStr = v.fuelFraction > 0 ? `Fuel:${Math.round(v.fuelFraction * 100)}%` : "";
        const bestStr = v.bestLap > 5 ? `Mejor:${lapTime(v.bestLap)}` : "";
        const pitStr = v.inPits ? "EN_BOXES" : `Pits:${v.numPitstops}`;
        return `P${v.place}(C${v.classPlace} ${v.class}) ${v.driver} [${v.model || v.vehicle}] Gomas:${comp}(${v.tyreLaps}v) ${veStr} ${fuelStr} ${bestStr} ${pitStr}`.replace(/\s+/g, " ").trim();
      })
      .join(" | ");

    return [
      `Circuito: ${s.track || "Desconocido"} (${s.kind}), vuelta ${p.lapNumber + 1}.`,
      minsLeft > 0 ? `Tiempo restante: ${minsLeft} min.` : "",
      me ? `Posición: P${me.place} general (P${me.classPlace} en ${me.class}).` : "",
      ahead && me ? `Delante: ${ahead.driver} a ${gapToNeighbour(snap, me, ahead, true).toFixed(1)}s.` : "",
      behind && me ? `Detrás: ${behind.driver} a ${gapToNeighbour(snap, me, behind, false).toFixed(1)}s.` : "",
      fastestAll ? `Récord de pista/sesión: ${fastestAll.driver} con ${lapTime(fastestAll.bestLap)}.` : "",
      snap.timing.lastLapTime > 0 ? `Última vuelta: ${lapTime(snap.timing.lastLapTime)}, mejor: ${lapTime(snap.timing.sessionBest)}.` : "",
      st.lapsOfFuel > 0 ? `Combustible: ${p.fuel.toFixed(1)}L (${st.lapsOfFuel.toFixed(1)} vueltas).` : `Combustible: ${p.fuel.toFixed(1)}L.`,
      p.virtualEnergy > 0 ? `Energía Virtual (VE): ${Math.round(p.virtualEnergy * 100)}% (${st.lapsOfVe.toFixed(1)} vueltas).` : "",
      `Neumáticos (${p.frontCompound}): vida media ${avgWear}%, temp máx ${maxTyreTemp}°C. Frenos máx: ${maxBrakeTemp}°C.`,
      s.weather?.raining > 0.05 ? `Lluvia activa (${Math.round(s.weather.raining * 100)}%).` : `Pista seca (${Math.round(s.weather?.trackTemp ?? 25)}°C).`,
      me?.numPenalties ? `Penalizaciones pendientes: ${me.numPenalties}.` : "",
      gridLines ? `Parrilla en directo: ${gridLines}` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }

  /** Smart context-aware local engineer brain (understands Spanish motorsport intents without needing Ollama). */
  generateLocalBrief(snap: Snapshot | null, question = ""): string {
    const fast = config.value.aiEngineer?.voiceEngine === "qwen3";
    if (!snap?.player) {
      return fast
        ? "Radio check, ingeniero listo en el muro."
        : "Radio check, ingeniero local listo en el muro. Cuando salgas a pista te paso telemetría en directo.";
    }
    const q = normalizeQueryText(question);

    const p = snap.player;
    const s = snap.session;
    const st = snap.strategy;
    const me = snap.vehicles.find((v) => v.isPlayer);
    const myClass = me?.class || p.vehicleClass || "";
    const sameClass = snap.vehicles.filter((v) => (!myClass || v.class === myClass));
    const ahead = me ? snap.vehicles.find((v) => v.place === me.place - 1) : null;
    const behind = me ? snap.vehicles.find((v) => v.place === me.place + 1) : null;
    const leaderOverall = snap.vehicles.reduce((best, v) => (!best || v.place < best.place ? v : best), snap.vehicles[0]);
    const classLeader = sameClass.reduce((best, v) => (!best || v.classPlace < best.classPlace ? v : best), sameClass[0]);

    const avgWear = p.wheels.length === 4 ? Math.round((p.wheels.reduce((a, w) => a + w.wear, 0) / 4) * 100) : 100;
    const minWheelIdx = p.wheels.length === 4
      ? p.wheels.reduce((mi, w, i, arr) => (w.wear < arr[mi].wear ? i : mi), 0)
      : 0;
    const wheelNames = ["delantera izquierda", "delantera derecha", "trasera izquierda", "trasera derecha"];
    const maxTyreTemp = p.wheels.length === 4
      ? Math.round(Math.max(...p.wheels.map((w) => (w.surfaceTemp[0] + w.surfaceTemp[1] + w.surfaceTemp[2]) / 3)))
      : 0;
    const maxBrakeTemp = p.wheels.length === 4 ? Math.round(Math.max(...p.wheels.map((w) => w.brakeTemp))) : 0;

    // 0A. Grid-wide: who is currently in pits?
    if (/(quien|alguien|cuantos|pilotos|coches).*(en boxes|en pit|entrando a boxes|parando)/.test(q)) {
      const inPits = snap.vehicles.filter((v) => v.inPits && !v.inGarage);
      if (inPits.length === 0) {
        return "No hay ningún coche en boxes ahora mismo.";
      }
      const names = inPits.slice(0, 4).map((v) => `${v.driver} (P${v.place})`).join(", ");
      return inPits.length === 1
        ? `Ahora mismo solo está en boxes ${names}.`
        : `Hay ${inPits.length} coches en boxes: ${names}${inPits.length > 4 ? " y otros más" : ""}.`;
    }

    // 0B. Grid-wide: Top 3 / Top 5 / Standings summary
    if (/(top\s*3|top\s*5|podio actual|como va la clasificacion|clasificacion general|quienes van arriba)/.test(q)) {
      const wantClass = /\b(mi categoria|mi clase|clase|categoria)\b/.test(q);
      const count = /top\s*5/.test(q) ? 5 : 3;
      const pool = (wantClass && myClass ? sameClass : snap.vehicles)
        .slice()
        .sort((a, b) => (wantClass ? a.classPlace - b.classPlace : a.place - b.place))
        .slice(0, count);
      if (pool.length === 0) return "Sin datos de clasificación todavía.";
      const list = pool.map((v, i) => `P${i + 1} ${v.driver}`).join(", ");
      return `${wantClass && myClass ? `En ${myClass}` : "En la general"} van: ${list}.`;
    }

    // 0C. Grid-wide: how many cars on track
    if (/(cuantos coches|cuantos pilotos|cuantos somos|parrilla)/.test(q)) {
      const total = snap.vehicles.length;
      const inCls = sameClass.length;
      if (myClass && inCls !== total) {
        return `Hay ${total} coches en sesión, ${inCls} en tu categoría ${myClass}.`;
      }
      return `Hay ${total} coches en pista ahora mismo.`;
    }

    // 0D. Track / Session Record / Fastest Lap (overall + class)
    if (
      /(mas rapid|vuelta rapid|record|pole|mejor vuelta|mejor tiempo|tiempo de referencia|tiempo del lider|tiempo mas)/.test(q) &&
      !/(mi mejor|mi ultima|he hecho|hice)/.test(q) &&
      !findTargetVehicle(snap, q, me)
    ) {
      const fastestAll = snap.vehicles
        .filter((v) => v.bestLap > 5)
        .sort((a, b) => a.bestLap - b.bestLap)[0];
      const fastestClass = sameClass
        .filter((v) => v.bestLap > 5)
        .sort((a, b) => a.bestLap - b.bestLap)[0];
      const wantOverall = /(pista|absolut|general|todos|sesion)/.test(q) || !fastestClass;
      const primary = wantOverall ? (fastestAll ?? fastestClass) : (fastestClass ?? fastestAll);
      if (primary) {
        if (fast) return `Récord de ${primary.driver}: ${spokenLapTime(primary.bestLap)}.`;
        const extraClass =
          wantOverall && fastestClass && fastestAll && fastestClass.id !== fastestAll.id && myClass
            ? ` En tu categoría ${myClass} el más rápido es ${fastestClass.driver} con ${spokenLapTime(fastestClass.bestLap)}.`
            : "";
        const myBest =
          snap.timing.sessionBest > 5 && !primary.isPlayer
            ? ` Tu mejor es ${spokenLapTime(snap.timing.sessionBest)}.`
            : "";
        return `El récord de ${wantOverall ? "pista" : `tu categoría ${myClass}`} lo tiene ${primary.driver} (${primary.class || primary.model || "P" + primary.place}) con ${spokenLapTime(primary.bestLap)}.${extraClass}${myBest}`;
      }
      if (snap.timing.sessionBest > 5) {
        return fast ? `Tienes la vuelta rápida: ${spokenLapTime(snap.timing.sessionBest)}.` : `De momento tienes el mejor tiempo registrado con ${spokenLapTime(snap.timing.sessionBest)}.`;
      }
      return "Sin vueltas rápidas registradas todavía.";
    }

    // 0E. Omniscient Rival / Position Q&A (any driver by name, car #, P#, ordinal, or relative position)
    const asksExplicitlyAboutSelf = /\b(me queda|me quedan|mi coche|mis gomas|mis neumaticos|mi combustible|mi gasolina|mi energia|mi posicion|mi puesto|mi ritmo|mi mejor|mi vuelta|voy yo|tengo yo)\b/.test(q);
    const targetHit = !asksExplicitlyAboutSelf ? findTargetVehicle(snap, q, me) : null;
    if (targetHit) {
      const v = targetHit.vehicle;
      const posLabel =
        v.class && v.classPlace > 0 && v.classPlace !== v.place
          ? `P${v.place} general y P${v.classPlace} en ${v.class}`
          : `P${v.place}`;
      const gapToMeTxt = (() => {
        if (!me || v.isPlayer) return "";
        if (v.lapsBehindLeader !== me.lapsBehindLeader) {
          const lapDiff = Math.abs(v.lapsBehindLeader - me.lapsBehindLeader);
          return v.place < me.place
            ? `a ${lapDiff} ${lapDiff === 1 ? "vuelta" : "vueltas"} por delante`
            : `a ${lapDiff} ${lapDiff === 1 ? "vuelta" : "vueltas"} por detrás`;
        }
        const diff = v.timeBehindLeader - me.timeBehindLeader;
        if (Math.abs(diff) > 0.05) {
          return diff < 0
            ? `a ${Math.abs(diff).toFixed(1)} segundos por delante`
            : `a ${Math.abs(diff).toFixed(1)} segundos por detrás`;
        }
        return "";
      })();

      // E1. Tyres of target driver/position
      if (/(goma|neumat|rueda|compuesto|blando|medio|duro|lluvia|slick|desgaste)/.test(q)) {
        const tyreDesc = describeVehicleTyres(v);
        return fast
          ? `${v.driver} (${posLabel}) lleva ${tyreDesc}.`
          : `${v.driver}, en ${posLabel}, lleva ${tyreDesc}.`;
      }

      // E2. Virtual Energy / Fuel of target driver/position
      if (/(energ|virtual|\bve\b|combust|gasolina|fuel|deposito)/.test(q)) {
        const parts: string[] = [];
        if (v.virtualEnergy != null && Number.isFinite(v.virtualEnergy) && v.virtualEnergy >= 0) {
          parts.push(`${Math.round(v.virtualEnergy * 100)} por ciento de energía virtual`);
        }
        if (v.fuelFraction > 0 && Number.isFinite(v.fuelFraction)) {
          parts.push(`${Math.round(v.fuelFraction * 100)} por ciento de combustible`);
        }
        if (parts.length === 0) {
          return `La telemetría del simulador no publica la energía ni el combustible de ${v.driver} (${posLabel}).`;
        }
        return `A ${v.driver} (${posLabel}) le queda ${parts.join(" y ")}.`;
      }

      // E3. Pit stops of target
      if (/(parada|boxes|pit|ha parado|entradas)/.test(q)) {
        const pitNow = v.inPits ? " y está en boxes ahora mismo" : "";
        return `${v.driver} (${posLabel}) lleva ${v.numPitstops} ${v.numPitstops === 1 ? "parada" : "paradas"} en boxes${pitNow}.`;
      }

      // E4. Penalties of target
      if (/(sancion|penaliz)/.test(q)) {
        return v.numPenalties > 0
          ? `${v.driver} (${posLabel}) tiene ${v.numPenalties} ${v.numPenalties === 1 ? "penalización pendiente" : "penalizaciones pendientes"}.`
          : `${v.driver} (${posLabel}) no tiene sanciones pendientes.`;
      }

      // E5. Lap times / Pace of target
      if (/(vuelta|tiempo|ritmo|rapida|ultima|mejor|record)/.test(q)) {
        const last = v.lastLap > 5 ? `última vuelta en ${spokenLapTime(v.lastLap)}` : "";
        const best = v.bestLap > 5 ? `mejor vuelta en ${spokenLapTime(v.bestLap)}` : "";
        const combined = [last, best].filter(Boolean).join(" y ");
        if (!combined) return `${v.driver} (${posLabel}) aún no tiene vueltas cronometradas.`;
        return `${v.driver} (${posLabel}): ${combined}.`;
      }

      // E6. Car / Model / Team / Class of target
      if (/(que coche|modelo|marca|equipo|categoria|clase|dorsal)/.test(q)) {
        const car = v.model || v.vehicle || "coche desconocido";
        const cls = v.class ? ` en categoría ${v.class}` : "";
        const num = v.number ? ` con dorsal ${v.number}` : "";
        return `${v.driver} (${posLabel}) pilota un ${car}${cls}${num}.`;
      }

      // E7. Gap / Distance to target
      if (/(a cuanto|distancia|gap|diferencia|lejos|cerca)/.test(q)) {
        if (v.isPlayer) return `Eres tú mismo, vas en ${posLabel}.`;
        const leadGap = v.place === 1 ? "es el líder" : v.lapsBehindLeader > 0 ? `a ${v.lapsBehindLeader} vueltas del líder` : `a ${v.timeBehindLeader.toFixed(1)} segundos del líder`;
        return gapToMeTxt
          ? `${v.driver} (${posLabel}) está ${gapToMeTxt}, y ${leadGap}.`
          : `${v.driver} va en ${posLabel}, ${leadGap}.`;
      }

      // E8. Default: "Quién va en 5ª posición / líder / último" or general status of target
      const carTxt = v.model || v.vehicle ? ` con ${v.model || v.vehicle}` : "";
      const pitTxt = v.inPits ? ", actualmente en boxes" : "";
      const gapPart = gapToMeTxt ? `, ${gapToMeTxt}` : v.place === 1 ? ", líder de carrera" : v.timeBehindLeader > 0.05 ? `, a ${v.timeBehindLeader.toFixed(1)} segundos del líder` : "";
      const tyrePart = !fast && v.tyreCompounds?.[0] ? ` Lleva ${describeVehicleTyres(v)}.` : "";
      return `En ${posLabel} va ${v.driver}${carTxt}${pitTxt}${gapPart}.${tyrePart}`;
    }

    // 1. Fallback if user asked about a position that doesn't exist in the current grid
    const missingPos = !asksExplicitlyAboutSelf ? extractRequestedPosition(q) : null;
    if (missingPos !== null && missingPos > 0 && /(quien|posicion|puesto|goma|neumat|energ|combust|gasolina|coche)/.test(q)) {
      return `No hay ningún piloto en posición ${missingPos}; ahora mismo hay ${snap.vehicles.length} coches en pista.`;
    }

    // 2. Player's own best / last lap / pace / delta
    if (/(mi mejor|mi vuelta|ultima vuelta|ultimo tiempo|mi ritmo|mi tiempo|delta|cuanto pierdo|cuanto gano)/.test(q)) {
      if (fast) {
        if (snap.timing.lastLapTime > 5) return `Última ${spokenLapTime(snap.timing.lastLapTime)}, mejor ${spokenLapTime(snap.timing.sessionBest)}.`;
        return "Aún sin vuelta completada.";
      }
      const last = snap.timing.lastLapTime > 5 ? `Tu última vuelta fue ${spokenLapTime(snap.timing.lastLapTime)}` : "Aún no has completado vuelta";
      const best = snap.timing.sessionBest > 5 ? ` y tu mejor de sesión es ${spokenLapTime(snap.timing.sessionBest)}` : "";
      const deltaStr =
        snap.timing.deltaPb != null
          ? `. Ahora vas ${snap.timing.deltaPb <= 0 ? "ganando" : "perdiendo"} ${Math.abs(snap.timing.deltaPb).toFixed(1)} segundos.`
          : ".";
      return `${last}${best}${deltaStr}`;
    }

    // 3. Remaining race time / laps left
    if (/(cuanto queda|cuanto falta|tiempo restante|vueltas quedan|vueltas faltan|cuando acaba|final de carrera)/.test(q)) {
      const mins = s.timeRemaining > 0 ? Math.floor(s.timeRemaining / 60) : 0;
      const secs = s.timeRemaining > 0 ? Math.round(s.timeRemaining % 60) : 0;
      const lapsRem = st.lapsRemaining > 0 ? ` aproximadamente ${st.lapsRemaining.toFixed(1)} vueltas` : "";
      if (fast) {
        if (mins > 0) return `Quedan ${mins} minutos${st.lapsRemaining > 0 ? `, unas ${Math.round(st.lapsRemaining)} vueltas` : ""}.`;
        if (st.lapsRemaining > 0) return `Quedan ${st.lapsRemaining.toFixed(1)} vueltas.`;
        return `Vuelta ${p.lapNumber + 1}.`;
      }
      if (mins > 0) {
        return `Quedan ${mins} minutos${secs > 10 ? ` y ${secs} segundos` : ""} de sesión,${lapsRem}.`;
      }
      if (st.lapsRemaining > 0) {
        return `Quedan aproximadamente ${st.lapsRemaining.toFixed(1)} vueltas para bandera a cuadros.`;
      }
      return `Estás en la vuelta ${p.lapNumber + 1} de la sesión.`;
    }

    // 4. Penalties, track limits, flags
    if (/(sancion|penaliz|limite|track limit|bandera|amarilla|azul|fcy|safety)/.test(q)) {
      const pen = me?.numPenalties ?? 0;
      const inQualy = s.kind === "qualifying";
      const curSec = me?.sector && me.sector >= 1 && me.sector <= 3 ? me.sector : p.sector >= 1 && p.sector <= 3 ? p.sector : 1;
      const yellowSecs = (s.sectorYellow ?? []).map((on, i) => (on ? i + 1 : 0)).filter(Boolean);
      if (fast) {
        const flagShort = inQualy
          ? "Clasificación privada, sin banderas."
          : s.phase === 6 || s.yellowFlagState > 0
            ? "Full Course Yellow."
            : yellowSecs.includes(curSec)
              ? `Bandera amarilla en el sector ${curSec}.`
              : "Bandera verde en tu sector.";
        return pen > 0 ? `Tienes ${pen} sanciones. ${flagShort}` : `Sin sanciones. ${flagShort}`;
      }
      const penTxt = pen > 0 ? `Tienes ${pen} ${pen === 1 ? "penalización pendiente" : "penalizaciones pendientes"}.` : "No tienes penalizaciones pendientes.";
      const tlWarn =
        p.trackLimitsStepsPerPenalty > 0
          ? ` Límites de pista en ${Math.round((p.trackLimitsSteps / p.trackLimitsStepsPerPenalty) * 100)} por ciento.`
          : "";
      const flagTxt = inQualy
        ? " Clasificación privada, no te afectan banderas."
        : s.phase === 6 || s.yellowFlagState > 0
          ? " Atención, Full Course Yellow activo."
          : yellowSecs.includes(curSec)
            ? ` Hay bandera amarilla en tu sector, el ${curSec}.`
            : yellowSecs.length
              ? ` Amarilla en el sector ${yellowSecs.join(" y ")}, pero tú estás en el ${curSec}.`
              : " Pista con bandera verde.";
      return `${penTxt}${tlWarn}${flagTxt}`;
    }

    // 5. Fuel / Virtual Energy / Pit strategy
    if (/(fuel|gasolina|combust|energ|ve\b|box|parar|parada|estrateg|lleg|alcanz|stint)/.test(q)) {
      const lapsF = st.lapsOfFuel > 0 ? `${st.lapsOfFuel.toFixed(1)} vueltas de gasolina` : `${p.fuel.toFixed(1)} litros`;
      const vePart = p.virtualEnergy > 0 && st.lapsOfVe > 0 ? ` y ${st.lapsOfVe.toFixed(1)} vueltas de energía virtual` : "";
      const minRem = p.virtualEnergy > 0 && st.lapsOfVe > 0 ? Math.min(st.lapsOfFuel, st.lapsOfVe) : st.lapsOfFuel;
      if (fast) {
        const shortAdv = minRem > 0 && minRem < 2.2 ? "Box pronto." : st.lapsRemaining > 0 && minRem >= st.lapsRemaining + 0.3 ? "Llegas sin parar." : "Buen margen.";
        return `${lapsF}. ${shortAdv}`;
      }
      let advice = "Vamos bien de margen, mantén el ritmo.";
      if (minRem > 0 && minRem < 2.2) {
        advice = "Prepara parada en boxes pronto.";
      } else if (st.lapsRemaining > 0 && minRem > 0) {
        advice = minRem >= st.lapsRemaining + 0.3 ? "Te llega hasta bandera a cuadros sin parar." : `Necesitarás parar, faltan ${st.lapsRemaining.toFixed(1)} vueltas.`;
      }
      return `Tienes ${lapsF}${vePart}. ${advice}`;
    }

    // 6. Tyres / wear / temps
    if (/(goma|neumat|rueda|desgaste|compuesto|blando|medio|duro)/.test(q)) {
      const worstWear = p.wheels.length === 4 ? Math.round(p.wheels[minWheelIdx].wear * 100) : avgWear;
      const stateTxt = maxTyreTemp > 105 ? "calientes" : maxTyreTemp < 58 ? "frías" : "en ventana";
      if (fast) return `Gomas al ${avgWear} por ciento, ${maxTyreTemp} grados, ${stateTxt}.`;
      return `Llevas compuesto ${p.frontCompound || "actual"} al ${avgWear} por ciento de media. La más gastada es la ${wheelNames[minWheelIdx]} al ${worstWear} por ciento, temperatura máxima ${maxTyreTemp} grados, ${stateTxt}.`;
    }

    // 7. Brakes / bias / lockups
    if (/(freno|disco|reparto|bias|bloque)/.test(q)) {
      const bb = (p.brakeBiasFront > 1 ? p.brakeBiasFront : p.brakeBiasFront * 100).toFixed(1);
      const bTxt = maxBrakeTemp > 760 ? "muy calientes, cuida la frenada" : "en temperatura correcta";
      if (fast) return `Frenos a ${maxBrakeTemp} grados, reparto ${bb} delante.`;
      return `Discos de freno a ${maxBrakeTemp} grados de máxima, ${bTxt}. Reparto de frenada al ${bb} por ciento delante.`;
    }

    // 8. Damage / car status
    if (/(dano|daño|coche|motor|roto|golpe|aero|suspension)/.test(q)) {
      const maxDent = Math.max(0, ...p.dents);
      if (p.detached || maxDent > 0.35) {
        return fast
          ? "Sí, hay daños serios. Si notas el coche raro, entra y lo arreglamos."
          : "Sí, el coche tiene daños importantes en la carrocería. Si lo notas raro, entra a boxes y lo dejamos como nuevo.";
      }
      if (p.overheating) {
        return fast ? "Motor caliente, sal del rebufo." : "Atención, el motor está sobrecalentado, abre hueco del rebufo para refrigerar.";
      }
      return fast ? "Tranquilo, el coche está bien, sin daños." : "Tranquilo, el coche está limpio: sin daños y con el motor a buena temperatura.";
    }

    // 9. Position, leader, rivals, gaps
    if (/(posicion|puesto|primero|lider|delante|detras|atras|gap|distancia|diferencia|rival|quien)/.test(q)) {
      if (!me) return "Sin referencia de posición todavía.";
      if (fast) {
        const aheadGap = ahead ? gapToNeighbour(snap, me, ahead, true) : 0;
        const aheadShort = ahead && aheadGap > 0.05 ? `, a ${aheadGap.toFixed(1)} segundos de ${ahead.driver}` : "";
        return `Vas P${me.classPlace || me.place}${aheadShort}.`;
      }
      const posTxt = `Vas P${me.classPlace || me.place}${myClass ? ` en ${myClass}` : ""}`;
      const aheadGap = ahead ? gapToNeighbour(snap, me, ahead, true) : 0;
      const aheadTxt = ahead && aheadGap > 0.05 ? `, a ${aheadGap.toFixed(1)} segundos de ${ahead.driver}` : "";
      const behindGap = behind ? gapToNeighbour(snap, me, behind, false) : 0;
      const behindTxt = behind && behindGap > 0.05 ? `. Detrás viene ${behind.driver} a ${behindGap.toFixed(1)} segundos` : "";
      const leadTxt = classLeader && !classLeader.isPlayer ? `. El líder es ${classLeader.driver}` : leaderOverall?.isPlayer ? ". Eres el líder de carrera" : "";
      return `${posTxt}${aheadTxt}${behindTxt}${leadTxt}.`;
    }

    // 10. Weather / rain / track temperature (explicit weather keywords only — NOT generic "tiempo"!)
    if (/(lluv|llover|agua|clima|humedad|mojad|seca|temperatura|grados|que tiempo hace)/.test(q)) {
      if ((s.weather?.raining ?? 0) > 0.05) {
        return fast
          ? `Lluvia al ${Math.round(s.weather.raining * 100)} por ciento, pista a ${Math.round(s.weather?.trackTemp ?? 22)} grados.`
          : `Está lloviendo al ${Math.round(s.weather.raining * 100)} por ciento, humedad de pista en ${Math.round((s.weather.avgWetness ?? 0) * 100)} por ciento y asfalto a ${Math.round(s.weather?.trackTemp ?? 22)} grados.`;
      }
      return fast
        ? `Pista seca a ${Math.round(s.weather?.trackTemp ?? 25)} grados, sin lluvia.`
        : `Pista seca a ${Math.round(s.weather?.trackTemp ?? 25)} grados, ambiente a ${Math.round(s.weather?.ambientTemp ?? 20)} grados, sin lluvia en el radar.`;
    }

    // Default complete tactical race brief
    const posStr = me ? `Estás P${me.classPlace || me.place}` : "En pista";
    if (fast) {
      const fStr = st.lapsOfFuel > 0 ? `, ${st.lapsOfFuel.toFixed(1)} vueltas de fuel` : "";
      return `${posStr}${fStr}, gomas al ${avgWear} por ciento.`;
    }
    const aheadCar = me ? snap.vehicles.find((v) => v.place === me.place - 1) : undefined;
    const aheadSec = me && aheadCar ? gapToNeighbour(snap, me, aheadCar, true) : 0;
    const gapStr = aheadSec > 0.05 ? ` a ${aheadSec.toFixed(1)} segundos del de delante` : "";
    const fuelStr = st.lapsOfFuel > 0 ? `, te quedan ${st.lapsOfFuel.toFixed(1)} vueltas de combustible` : "";
    const bestStr = snap.timing.sessionBest > 5 ? ` y tu mejor vuelta es ${spokenLapTime(snap.timing.sessionBest)}` : "";
    return `${posStr}${gapStr}${fuelStr}, gomas al ${avgWear} por ciento${bestStr}. Sigue empujando.`;
  }

  /** Immediately stops any ongoing radio playback (e.g., when interrupted by a P1 traffic call). */
  stopSpeaking() {
    this.speechSeq++;
    this.stopCurrentPlayback();
    // Phrases still being generated will not be played: free the voice server for the next ones.
    for (const s of this.pendingStreams.values()) s.cancel();
    this.pendingStreams.clear();
    this.radioQueue.clearWaiting();
    this.speaking = false;
  }

  /**
   * Someone more important takes the radio (an urgent call, the driver's answer): what is on air
   * fades out in a moment instead of a dry cut, and its following sentences are not said.
   */
  private cutForInterrupt() {
    this.speechSeq++;
    const audio = this.currentAudio;
    const player = this.currentStreamPlayer;
    const done = this.currentAudioDone;
    const fade = this.currentFader;
    const stream = this.currentStream;
    // Detach now: the new message must not stop itself when it starts.
    this.currentAudio = null;
    this.currentStreamPlayer = null;
    this.currentAudioDone = null;
    this.currentFader = null;
    this.currentStream = null;
    try {
      fade?.();
    } catch {}
    setTimeout(
      () => {
        if (audio) {
          audio.pause();
          audio.onended = null;
          audio.onerror = null;
        }
        player?.stop();
        stream?.cancel();
        done?.();
      },
      fade ? 140 : 0,
    );
  }

  /**
   * Asks for the radio (track calls use it to open the channel only when it is their turn).
   * Null if the message was dropped: replaced by a newer one, too late or cleared. Always pair
   * with releaseRadio.
   */
  acquireRadio(priority: RadioPriority, key: string | null = null, info: RadioInfo = {}): Promise<RadioTurn | null> {
    return this.radioQueue.acquire(priority, key, this.maxWaitFor(priority), info);
  }

  /** How long a message may wait for the radio (Radio → «Cuánto espera un aviso»). */
  private maxWaitFor(priority: RadioPriority): number {
    const mode = config.value.radio?.waitMode ?? "normal";
    const scale = priority < 2 ? 1 : mode === "short" ? 0.6 : mode === "long" ? 1.6 : 1;
    return Math.round(RADIO_MAX_WAIT[priority] * scale);
  }

  /**
   * The message that just got the radio takes with it the others waiting now (Radio → «Juntar
   * avisos seguidos»): one transmission instead of several. Returns the text to say and what it took.
   */
  joinWaiting(turn: RadioTurn | null, text: string): { text: string; taken: { key: string | null; text: string }[] } {
    if (config.value.radio?.joinCalls === false) return { text, taken: [] };
    const taken = this.radioQueue.takeJoinable(turn, text).map((m) => ({ key: m.key, text: m.text ?? "" }));
    return taken.length ? { text: joinRadioTexts(text, taken.map((m) => m.text)), taken } : { text, taken };
  }

  /** Did the message stop early to let a more important one speak? (for the log) */
  yielded(turn: RadioTurn | null): boolean {
    return turn != null && this.yieldedTurn === turn.id;
  }

  /**
   * Everything the radio says, and what it cut or dropped, to RadioLog next to the driver's
   * questions (Radio → «Guardar todo en el registro»): to review a race afterwards.
   */
  logRadio(text: string, status: string, key: string | null = null) {
    if (!isNativeTauri() || !text.trim() || config.value.radio?.logAll === false) return;
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    void invoke("radio_log_append", { day, line: `${time} | radio: ${text.trim()} | ${status} | tema: ${key ?? "-"}` }).catch(() => {});
  }

  releaseRadio(turn: RadioTurn | null) {
    if (turn) this.lastOnAirAt = Date.now();
    this.radioQueue.release(turn);
  }

  /** When the radio last finished a message (Date.now()), 0 if never: a long silence invites a word of support. */
  lastOnAirAt = 0;

  /** "Quién va quinto", "en qué tiempos rueda el décimo": a car named by its position. */
  private async placeReply(question: string, snap: Snapshot | null): Promise<string | null> {
    if (!question.trim()) return null;
    const live = (await api.getSnapshot().catch(() => null)) ?? snap;
    // "¿Qué neumáticos llevo?": the compound (MDT IA has no such question yet).
    const q = normalizeQueryText(question);
    if (/\b(que|cuales|que tipo de)\b.*\b(neumaticos|gomas|ruedas|compuesto|cubiertas)\b.*\b(llevo|tengo|monto|llevamos|tenemos|puestas|puestos|montadas)\b/.test(q)) {
      const p = live?.player;
      if (!p) return "No te veo en pista.";
      const f = translateTyreCompound(p.frontCompound);
      const r = translateTyreCompound(p.rearCompound);
      this.lastIntent = "compuesto (regla)";
      if (!f && !r) return "No sé qué compuesto llevas.";
      return f === r || !r ? `Llevas ${f || r}.` : `Delante ${f}, detrás ${r}.`;
    }
    const cfg = config.value.aiEngineer;
    const personality = cfg?.personality ?? "wec_pro";
    const customPrompt = cfg?.customPersonalities?.[personality]?.llmPrompt;
    const a = answerAtPlace(question, { snap: live, field: this.field, log: this.log, standing: 0, question, memory: this.convMemory, personality, customPrompt });
    if (a) {
      this.lastIntent = "posición (regla)";
      return a;
    }
    const direct = answerDirectQuestion(question, { snap: live, field: this.field, log: this.log, standing: 0, question, memory: this.convMemory, personality, customPrompt });
    if (direct) {
      this.lastIntent = "consulta directa (regla)";
      return direct;
    }
    const follow = answerFollowUp(question, { snap: live, field: this.field, log: this.log, standing: 0, question, memory: this.convMemory, personality, customPrompt });
    if (follow) {
      this.lastIntent = "seguimiento (regla)";
      return follow;
    }
    return null;
  }

  /** Words the recognizer should expect now: names, the cars around, the pit assistant's answers. */
  private sttPrompt(snap: Snapshot | null): string {
    const me = snap?.vehicles.find((v) => v.isPlayer);
    const surname = (d: string) => d.trim().split(/\s+/).at(-1) ?? "";
    const rivals = me
      ? (snap?.vehicles ?? [])
          .filter((v) => !v.isPlayer && Math.abs(v.place - me.place) <= 3)
          .sort((a, b) => Math.abs(a.place - me.place) - Math.abs(b.place - me.place))
          .map((v) => surname(v.driver))
      : [];
    return buildSttPrompt({
      engineer: this.getActiveEngineerName(),
      driver: driverCallName(config.value.spotter?.driverName, config.value.general.myCard?.name, this.gameDriverName),
      rivals,
      pitStep: isPitPrepActive(this.pitPrep) ? this.pitPrep.step : null,
    });
  }

  /** Writes the exchange to RadioLog (local file) to see later what was not understood. */
  private logExchange(question: string, answer: string, brain: string) {
    if (!isNativeTauri() || !question.trim()) return;
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const intent = brain === "mdt_ia" ? this.lastIntent || "-" : brain;
    void invoke("radio_log_append", { day, line: `${time} | dicho: ${question.trim()} | entendido: ${intent} | respuesta: ${answer.trim()}` }).catch(() => {});
  }

  /** The driver is talking or waiting for the answer to what they asked. */
  get radioHeld(): boolean {
    return this.listening || Date.now() < this.pttUntil;
  }

  /** Called when the driver presses the talk button (the spotter drops what it was saying). */
  onPttStart(fn: () => void) {
    this.pttStartHooks.push(fn);
  }

  private stopCurrentPlayback() {
    this.currentFader = null;
    this.currentStream = null;
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.onended = null;
      this.currentAudio.onerror = null;
      this.currentAudio = null;
    }
    const done = this.currentAudioDone;
    this.currentAudioDone = null;
    done?.();
    if (this.currentStreamPlayer) {
      this.currentStreamPlayer.stop();
      this.currentStreamPlayer = null;
    }
  }

  /** Starts streaming a phrase from the Qwen3-TTS server; once complete it joins the replay cache. */
  private startQwenStream(text: string, profile: string, endpoint: string, cacheKey: string): QwenAudioStream {
    const stream = new QwenAudioStream({ text, profile, endpoint, language: "Spanish" });
    this.pendingStreams.set(cacheKey, stream);
    stream.done
      .then(() => {
        // A cut phrase is never kept: it would play cut the next time.
        if (stream.pieces.length > 0 && !stream.cancelled) this.rememberWav(cacheKey, stream.toWavDataUrl());
      })
      .catch(() => {})
      .finally(() => {
        if (this.pendingStreams.get(cacheKey) === stream) this.pendingStreams.delete(cacheKey);
      });
    return stream;
  }

  /**
   * Frees the in-memory audio cache (up to 64 recent phrases as WAV data URLs, a few MB each in
   * the main window). The phrases are generated again, or read from the server's disk cache,
   * the next time they are said. Returns how many were dropped.
   */
  releaseAudioCache(): number {
    const n = this.wavCache.size;
    this.wavCache.clear();
    return n;
  }

  private rememberWav(cacheKey: string, wavDataUrl: string) {
    if (this.wavCache.size > 64) {
      const firstKey = this.wavCache.keys().next().value;
      if (firstKey) this.wavCache.delete(firstKey);
    }
    this.wavCache.set(cacheKey, wavDataUrl);
  }

  /** AudioContext at the stream's own rate, so the pieces join without per-piece resampling seams. */
  private getStreamCtx(sampleRate: number): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.streamCtx || this.streamCtx.sampleRate !== sampleRate) {
      void this.streamCtx?.close().catch(() => {});
      const Ctor = window.AudioContext || (window as any).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.streamCtx = new Ctor({ sampleRate });
      } catch {
        this.streamCtx = new Ctor();
      }
    }
    const ctx = this.streamCtx!;
    if (ctx.state === "suspended") void ctx.resume();
    applyOutputSink(ctx);
    return ctx;
  }

  /**
   * One ElevenLabs phrase as an audio data URL. The mood becomes expression tags when the model
   * reads them (Ajustes › Voz › Expresiones); the native side keeps every phrase on disk, so a
   * repeated one costs no credits and plays at once.
   */
  private async elevenAudio(spokenText: string, mood?: VoiceMood): Promise<string | null> {
    const cfg = config.value.aiEngineer;
    if (!cfg?.elevenApiKey?.trim() || !cfg.elevenVoiceId?.trim()) {
      this.lastError = "MDTLabs: falta la clave o la voz en Ajustes.";
      return null;
    }
    const model = cfg.elevenModel?.trim() || "eleven_v4_turbo";
    const level = modelSupportsTags(model) ? (cfg.elevenExpressions ?? "full") : "off";
    const text = withExpression(spokenText, mood, level);
    const cacheKey = `eleven|${cfg.elevenVoiceId}|${model}|${text}`;
    const cached = this.wavCache.get(cacheKey);
    if (cached) return cached;
    const existing = this.inflightAudio.get(cacheKey);
    if (existing) return existing;
    const promise = invoke<string>("synthesize_elevenlabs_tts", {
      text,
      apiKey: cfg.elevenApiKey,
      voiceId: cfg.elevenVoiceId,
      modelId: model,
      stability: cfg.elevenStability ?? 0.45,
      similarity: cfg.elevenSimilarity ?? 0.8,
      speed: cfg.elevenSpeed ?? 1.05,
    })
      .then((url) => {
        if (this.wavCache.size > 64) {
          const first = this.wavCache.keys().next().value;
          if (first) this.wavCache.delete(first);
        }
        this.wavCache.set(cacheKey, url);
        return url;
      })
      .catch((e) => {
        this.lastError = String(e);
        throw e;
      })
      .finally(() => this.inflightAudio.delete(cacheKey));
    this.inflightAudio.set(cacheKey, promise);
    return promise;
  }

  /** Forgets the loaded pack index (after importing, deleting or choosing another pack). */
  resetPackIndex() {
    this.packIndex = null;
    this.packLoading = null;
  }

  /**
   * The audio of this phrase from the imported ElevenLabs pack (a random take), or null when there
   * is no pack or it does not have the phrase. Works with any engine: the pack is free to play.
   */
  async packAudio(text: string): Promise<string | null> {
    const takes = (await this.loadPackIndex())?.get(packKey(text)) ?? 0;
    const id = this.packIndex?.id;
    if (!id || takes <= 0) return null;
    return invoke<string | null>("elevenlabs_pack_phrase", { id, key: packKey(text), variant: Math.floor(Math.random() * takes) }).catch(() => null);
  }

  /**
   * A phrase recorded for the ApexPit voice in use (its `frases/` folder: imported packs, or the
   * ElevenLabs takes of a base voice), or null. Plays without generating, streaming or not.
   */
  async voicePhraseAudio(text: string): Promise<string | null> {
    const cfg = config.value.aiEngineer;
    if (!cfg || cfg.voiceEngine !== "qwen3" || !isNativeTauri()) return null;
    const profile = cfg.qwen3Profile?.trim() || "Sara";
    return invoke<string | null>("qwen3_voice_phrase", { profile, texts: [text, toSpanishRadioPhonetics(text)] }).catch(() => null);
  }

  /**
   * The phrases of the active pack (key → takes), loaded once; null without a pack. Not with
   * ApexPit: a pack is one voice, and there each voice plays only its own recorded phrases
   * (`voicePhraseAudio`), so choosing Carlos never sounds like Sara.
   */
  private async loadPackIndex(): Promise<Map<string, number> | null> {
    const id = config.value.aiEngineer?.elevenPack?.trim();
    if (!id || !isNativeTauri() || config.value.aiEngineer?.voiceEngine === "qwen3") return null;
    if (this.packIndex?.id !== id) {
      this.packLoading ??= invoke<Record<string, number>>("elevenlabs_pack_index", { id })
        .then((m) => {
          this.packIndex = { id, takes: new Map(Object.entries(m)) };
        })
        .catch((e) => {
          this.packIndex = { id, takes: new Map() };
          this.lastError = String(e);
        });
      await this.packLoading;
      this.packLoading = null;
    }
    return this.packIndex?.id === id ? this.packIndex.takes : null;
  }

  /** What a pack of the active personality's fixed calls would cost (characters ≈ credits). */
  packPlan(): { plan: PackPlanItem[]; characters: number } {
    const cfg = config.value.aiEngineer;
    if (!cfg) return { plan: [], characters: 0 };
    const model = cfg.elevenModel?.trim() || "eleven_v4_turbo";
    const level = modelSupportsTags(model) ? (cfg.elevenExpressions ?? "full") : "off";
    const lines = getStaticSpotterLines(cfg.personality ?? "wec_pro", cfg.customPersonalities);
    const plan = buildPackPlan(lines, level, toSpanishRadioPhonetics);
    return { plan, characters: planCharacters(plan) };
  }

  stopPackJob() {
    this.packCancel = true;
  }

  /**
   * Generates every fixed call of the active personality with the driver's ElevenLabs voice (each
   * with the expression of its situation; ones with a laugh or a sigh twice, with and without it)
   * and returns the `.mdtvoz11.json` pack to share. Phrases already generated cost nothing.
   */
  async buildElevenPack(name: string): Promise<{ filename: string; json: string; phrases: number; failed: number }> {
    const cfg = config.value.aiEngineer;
    if (!cfg || !isNativeTauri()) throw new Error("Solo disponible en la app de escritorio.");
    if (!cfg.elevenApiKey?.trim() || !cfg.elevenVoiceId?.trim()) throw new Error("Pon primero tu clave y elige la voz.");
    const model = cfg.elevenModel?.trim() || "eleven_v4_turbo";
    const { plan } = this.packPlan();
    const jobs = plan.flatMap((item, i) => item.variants.map((text, v) => ({ i, v, text })));
    const audio: string[][] = plan.map((item) => new Array(item.variants.length).fill(""));
    this.packCancel = false;
    this.packJob = { done: 0, total: jobs.length, failed: 0 };
    let fatal: string | null = null;
    const synth = async (text: string): Promise<string> => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await invoke<string>("synthesize_elevenlabs_tts", {
            text,
            apiKey: cfg.elevenApiKey,
            voiceId: cfg.elevenVoiceId,
            modelId: model,
            stability: cfg.elevenStability ?? 0.45,
            similarity: cfg.elevenSimilarity ?? 0.8,
            speed: cfg.elevenSpeed ?? 1.05,
          });
        } catch (e) {
          const msg = String(e);
          if (/clave|créditos|encuentra esa voz/.test(msg)) throw Object.assign(new Error(msg), { fatal: true });
          if (attempt >= 3) throw e;
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
      }
    };
    let next = 0;
    const worker = async () => {
      while (!fatal && !this.packCancel && next < jobs.length) {
        const job = jobs[next++];
        try {
          const url = await synth(job.text);
          audio[job.i][job.v] = url.slice(url.indexOf(",") + 1);
        } catch (e) {
          if ((e as { fatal?: boolean }).fatal) fatal = String((e as Error).message);
          if (this.packJob) this.packJob.failed++;
        }
        if (this.packJob) this.packJob.done++;
      }
    };
    try {
      // Two at a time: the cheaper plans refuse more parallel requests.
      await Promise.all([worker(), worker()]);
    } finally {
      this.packJob = null;
    }
    if (fatal) throw new Error(fatal);
    if (this.packCancel) throw new Error("Generación detenida. Lo ya generado está guardado: si vuelves a empezar, no se cobra otra vez.");
    const items = plan
      .map((item, i) => ({ key: item.key, mood: item.mood, audio: audio[i].filter(Boolean) }))
      .filter((item) => item.audio.length > 0);
    if (items.length === 0) throw new Error("No se generó ninguna frase.");
    const pack = {
      format: ELEVEN_PACK_FORMAT,
      exportedAt: new Date().toISOString(),
      name: name.trim() || cfg.elevenVoiceName || "Voz MDTLabs",
      voiceName: cfg.elevenVoiceName ?? "",
      model,
      personalityId: cfg.personality ?? "wec_pro",
      items,
    };
    const slug = pack.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "voz";
    return { filename: `${slug}.mdtvoz11.json`, json: JSON.stringify(pack), phrases: items.length, failed: jobs.length - items.reduce((n, it) => n + it.audio.length, 0) };
  }

  /** The «Rendimiento» voice (own model on the CPU, perf_voice.rs): WAV data URL, cached and deduplicated. */
  private perfAudio(spokenText: string): Promise<string | null> {
    const cfg = config.value.aiEngineer;
    const voice = cfg?.perfVoice?.trim() || "Clara";
    const speed = cfg?.perfSpeed ?? 1;
    const key = `perf|${voice}|${speed}|${spokenText}`;
    const cached = this.wavCache.get(key);
    if (cached) return Promise.resolve(cached);
    const existing = this.inflightAudio.get(key);
    if (existing) return existing;
    const job = invoke<string>("synthesize_perf_tts", { phonemes: castilianPhonemes(spokenText), voice, speed })
      .then((url) => {
        if (this.wavCache.size > 48) {
          const first = this.wavCache.keys().next().value;
          if (first) this.wavCache.delete(first);
        }
        this.wavCache.set(key, url);
        return url;
      })
      .finally(() => this.inflightAudio.delete(key));
    this.inflightAudio.set(key, job);
    return job;
  }

  /** Pre-synthesizes a WAV data URL without opening the Team Radio UI yet (deduplicates concurrent calls). */
  async prepareAudio(text: string, mood?: VoiceMood): Promise<string | null> {
    const cfg = config.value.aiEngineer;
    const cleanText = text.replace(/[*_`#]/g, "").trim();
    if (!cfg || !cleanText || !isNativeTauri()) return null;
    if (cfg.elevenPack && (this.packIndex?.id !== cfg.elevenPack || this.packIndex.takes.has(packKey(cleanText)))) {
      const fromPack = await this.packAudio(cleanText);
      if (fromPack) return fromPack;
    }
    const spokenText = toSpanishRadioPhonetics(cleanText);
    if (cfg.voiceEngine === "elevenlabs") return this.elevenAudio(spokenText, mood);
    if (cfg.voiceEngine === "perf") return this.perfAudio(spokenText).catch(() => null);
    if (cfg.voiceEngine === "qwen3") {
      const recorded = await this.voicePhraseAudio(cleanText);
      if (recorded) return recorded;
      const profile = cfg.qwen3Profile?.trim() || "Sara";
      const endpoint = cfg.qwen3Endpoint?.trim() || "http://127.0.0.1:18421";
      const cacheKey = `qwen3|${profile}|${spokenText}`;
      const cached = this.wavCache.get(cacheKey);
      if (cached) return cached;
      const existing = this.inflightAudio.get(cacheKey);
      if (existing) return existing;
      if (cfg.qwen3Streaming ?? true) {
        // Ready as soon as the first piece of audio exists; speakWithRadio picks up the same stream.
        const stream = this.pendingStreams.get(cacheKey) ?? this.startQwenStream(spokenText, profile, endpoint, cacheKey);
        try {
          await stream.firstAudio;
          return "stream";
        } catch {
          // No streaming endpoint (older server) or it failed: whole-phrase request below.
        }
      }
      const promise = invoke<string>("synthesize_qwen3_tts", {
        text: spokenText,
        profile,
        endpoint,
        language: "Spanish",
      })
        .then((wavDataUrl) => {
          this.wavCache.set(cacheKey, wavDataUrl);
          return wavDataUrl;
        })
        .finally(() => {
          this.inflightAudio.delete(cacheKey);
        });
      this.inflightAudio.set(cacheKey, promise);
      return promise;
    }
    if (cfg.voiceEngine === "onnx") {
      if (!cfg.onnxModelPath) await this.refreshVoices();
      if (!cfg.onnxModelPath) return null;
      const lowerPath = cfg.onnxModelPath.toLowerCase();
      const speakerId = lowerPath.includes("elena_mdt") || lowerPath.includes("sharvard") ? 1 : null;
      const cacheKey = `${cfg.onnxModelPath}|${speakerId ?? ""}|${cfg.onnxSpeed ?? 0.96}|${cfg.onnxNoiseScale ?? 0.62}|${cfg.onnxNoiseW ?? 0.78}|${spokenText}`;
      const cached = this.wavCache.get(cacheKey);
      if (cached) return cached;
      const wavDataUrl = await invoke<string>("synthesize_onnx_tts", {
        text: spokenText,
        modelPath: cfg.onnxModelPath,
        lengthScale: cfg.onnxSpeed ?? 0.96,
        noiseScale: cfg.onnxNoiseScale ?? 0.62,
        noiseW: cfg.onnxNoiseW ?? 0.78,
        speakerId,
      });
      this.wavCache.set(cacheKey, wavDataUrl);
      return wavDataUrl;
    }
    return null;
  }

  /** Plays a WAV data URL (from Piper .onnx or Qwen3-TTS) through the WEC walkie-talkie radio filter + Team Radio card. */
  /**
   * Says `text` on the radio when it is its turn (lib/radioQueue.ts): `answer` = the driver's
   * answer, otherwise `priority` 1 urgent, 2 important (default), 3 secondary. `key` = its
   * subject: a newer message on the same subject replaces it while it waits.
   */
  async speakWithRadio(text: string, opts?: SpeakOpts): Promise<void> {
    const cfg = config.value.aiEngineer;
    if (!cfg || !text.trim()) return;
    if (opts?.piece || opts?.turn) return this.speakNow(text, opts);
    if (this.radioHeld && !opts?.answer) return;
    const priority: RadioPriority = opts?.answer ? 0 : (opts?.priority ?? 2);
    // The same data on the same subject, unchanged since the driver heard it: nothing new to say.
    // Urgent calls (a car alongside, flags) and answers are always said.
    const remember = priority >= 2;
    const key = opts?.key ?? null;
    if (remember && this.saidMemory.isRepeat(opts?.key, text)) {
      this.logRadio(text, "no dicho: mismo dato que ya oíste", key);
      return;
    }
    const turn = await this.radioQueue.acquire(priority, key, this.maxWaitFor(priority), { text, joinable: priority > 0 });
    if (!turn) return;
    try {
      const joined = priority > 0 ? this.joinWaiting(turn, text) : { text, taken: [] };
      await this.speakNow(joined.text, { ...opts, turn });
      // Heard to the end only if nobody cut it (then it can be said again).
      const heard = this.radioQueue.current?.id === turn.id;
      if (heard) {
        this.saidMemory.heard(opts?.key, text, remember);
        for (const m of joined.taken) this.saidMemory.heard(m.key ?? undefined, m.text, true);
        // Answers are already in the card as the driver's question.
        if (!opts?.answer) this.conv.note(topicOfRadio(opts?.key, text), "radio");
        for (const m of joined.taken) this.conv.note(topicOfRadio(m.key, m.text), "radio");
      }
      if (priority > 0) this.logRadio(joined.text, radioOutcome(heard, this.yielded(turn), joined.taken.length), key);
    } finally {
      this.lastOnAirAt = Date.now();
      this.radioQueue.release(turn);
    }
  }

  /** Track calls: would `text` repeat unchanged data the driver already heard on `key`? */
  alreadySaid(key: string, text: string): boolean {
    return this.saidMemory.isRepeat(key, text);
  }

  /** Track calls: the driver heard `text` on `key` to the end (`data`: remember its figures too). */
  noteHeard(key: string, text: string, data = true) {
    this.saidMemory.heard(key, text, data);
    this.conv.note(topicOfRadio(key, text), "radio");
  }

  /** What the radio said in the last minutes, for the language model (one line each, oldest first). */
  private radioHistoryText(): string {
    const now = Date.now();
    return this.saidMemory
      .recent(300_000)
      .slice(-8)
      .map((m) => `- ${agoText(now - m.at)}: «${m.text}»`)
      .join("\n");
  }

  /** Whether `turn` still has the radio (false once someone more important cut it). */
  stillOnAir(turn: RadioTurn): boolean {
    return this.radioQueue.current?.id === turn.id;
  }

  private async speakNow(
    text: string,
    opts?: {
      skipStartBeep?: boolean;
      skipEndBeep?: boolean;
      skipBroadcast?: boolean;
      piece?: boolean;
      answer?: boolean;
      /** How it should sound (ElevenLabs expression tags); see lib/voiceExpressions.ts. */
      mood?: VoiceMood;
      priority?: RadioPriority;
      key?: string;
      /** The radio turn already held (track calls ask for it before opening the channel). */
      turn?: RadioTurn;
    },
  ): Promise<void> {
    const cfg = config.value.aiEngineer;
    if (!cfg || !text.trim()) return;
    // While the driver talks or waits for an answer, only that answer goes on the radio.
    if (this.radioHeld && !opts?.answer) return;

    const cleanText = singularOne(text.replace(/[*_`#]/g, "").trim());
    this.lastSpoken = cleanText;
    this.speaking = true;
    // A fixed call in the imported ElevenLabs pack plays from it, whatever the engine.
    let packUrl = !opts?.piece && cfg.elevenPack && isNativeTauri() ? await this.packAudio(cleanText) : null;
    // …and a phrase recorded for the ApexPit voice plays from its own folder.
    if (!packUrl && !opts?.piece) packUrl = await this.voicePhraseAudio(cleanText);

    // Qwen3-TTS gives each request a fixed audio budget (~11 s) and cuts what does not fit: long
    // replies go out sentence by sentence, the next one generating while the current one plays.
    if (!opts?.piece) this.speechSeq++;
    // Cut by someone more important: this message stops quietly (no end beep, no "not speaking").
    const mySeq = this.speechSeq;
    if (!opts?.piece && !packUrl && cfg.voiceEngine === "qwen3" && isNativeTauri()) {
      const pieces = splitForTts(cleanText);
      if (pieces.length > 1) {
        const seq = this.speechSeq;
        const profile = cfg.qwen3Profile?.trim() || "Sara";
        const endpoint = cfg.qwen3Endpoint?.trim() || "http://127.0.0.1:18421";
        const prefetch = (piece: string | undefined) => {
          if (!piece || !(cfg.qwen3Streaming ?? true)) return;
          const spoken = toSpanishRadioPhonetics(piece);
          const key = `qwen3|${profile}|${spoken}`;
          if (!this.wavCache.has(key) && !this.pendingStreams.has(key)) this.startQwenStream(spoken, profile, endpoint, key);
        };
        if (!opts?.skipBroadcast) this.broadcastTeamRadio(cleanText, true);
        prefetch(pieces[0]);
        for (let i = 0; i < pieces.length && this.speechSeq === seq; i++) {
          // Something more important is waiting: stop here, at the end of a sentence.
          if (i > 0 && opts?.turn && this.radioQueue.shouldYield(opts.turn)) {
            this.yieldedTurn = opts.turn.id;
            break;
          }
          prefetch(pieces[i + 1]);
          await this.speakWithRadio(pieces[i], {
            piece: true,
            answer: opts?.answer,
            skipBroadcast: true,
            skipStartBeep: i > 0 || opts?.skipStartBeep,
            skipEndBeep: i < pieces.length - 1 || opts?.skipEndBeep,
          });
        }
        this.lastSpoken = cleanText;
        if (!opts?.skipBroadcast) {
          setTimeout(() => {
            if (!this.speaking) this.broadcastTeamRadio(null, false);
          }, 1400);
        }
        return;
      }
    }

    const vol = Math.max(0, Math.min(1, cfg.volume ?? 0.9));
    const useRadio = cfg.radioFilter ?? true;
    const wSpotter = config.value.widgets?.spotter?.options;
    const spCfg = config.value.spotter;
    const beepsVol = Math.max(0, Math.min(1, wSpotter?.beepsVolume ?? spCfg?.beepsVolume ?? vol));

    const playMicClick = (opening: boolean) => {
      const ctx = this.getAudioCtx();
      if (!ctx || !useRadio) return;
      try {
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(opening ? 1950 : 1350, now);
        osc.frequency.exponentialRampToValueAtTime(opening ? 2450 : 900, now + 0.04);
        g.gain.setValueAtTime(0.001, now);
        g.gain.linearRampToValueAtTime(beepsVol * 0.14, now + 0.008);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.05);
      } catch {}
    };

    const playStartBeep = (): Promise<void> => {
      if (opts?.skipStartBeep) return Promise.resolve();
      const s = wSpotter?.startSound ?? spCfg?.startSound ?? "1.mp3";
      if (!s || s === "none") return Promise.resolve();
      if (s === "mic_click") {
        playMicClick(true);
        return new Promise((r) => setTimeout(r, 65));
      }
      return new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const beep = new Audio(`/Sound/Spotter%20alert/${encodeURIComponent(s)}?t=${Date.now()}`);
        applyOutputSink(beep);
        beep.volume = beepsVol;
        const timer = setTimeout(done, 1800);
        beep.onended = done;
        beep.onerror = done;
        beep.play().catch(done);
      });
    };

    const playEndBeep = () => {
      if (opts?.skipEndBeep) return;
      const s = wSpotter?.endSound ?? spCfg?.endSound ?? "f1-radio-end.mp3";
      if (!s || s === "none") return;
      if (s === "mic_click") {
        playMicClick(false);
        return;
      }
      const audio = new Audio(`/Sound/Spotter%20alert/${encodeURIComponent(s)}?t=${Date.now()}`);
      applyOutputSink(audio);
      audio.volume = beepsVol;
      audio.play().catch(() => {});
    };

    const finish = () => {
      if (mySeq !== this.speechSeq) return;
      playEndBeep();
      this.speaking = false;
      if (!opts?.skipBroadcast) {
        setTimeout(() => {
          if (!this.speaking) this.broadcastTeamRadio(null, false);
        }, 1400);
      }
    };

    // Helper to play a WAV/MP3 data URL through the selected radio DSP preset (studio / wec / f1_vintage / walkie)
    const radioPreset = cfg.radioPreset ?? (useRadio ? "wec" : "studio");
    // Connects `src` through the selected radio DSP preset to the speakers. Returns the function
    // that stops the walkie-talkie static bed (no-op for the other presets).
    const connectRadioChain = (ctx: AudioContext, src: AudioNode): (() => void) => {
      let noiseSrc: AudioBufferSourceNode | null = null;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      const mid = ctx.createBiquadFilter();
      mid.type = "peaking";
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      const gain = ctx.createGain();

      if (radioPreset === "f1_vintage") {
        hp.frequency.value = 480;
        mid.frequency.value = 1900;
        mid.Q.value = 1.6;
        mid.gain.value = 8.5;
        lp.frequency.value = 2650;
        gain.gain.value = vol * 1.15;
        // Subtle warm radio saturation via WaveShaper
        const shaper = ctx.createWaveShaper();
        const curve = new Float32Array(256);
        for (let i = 0; i < 256; i++) {
          const x = (i * 2) / 256 - 1;
          curve[i] = Math.tanh(x * 2.1);
        }
        shaper.curve = curve;
        src.connect(hp);
        hp.connect(mid);
        mid.connect(shaper);
        shaper.connect(lp);
        lp.connect(gain);
        gain.connect(ctx.destination);
      } else if (radioPreset === "walkie") {
        hp.frequency.value = 540;
        mid.frequency.value = 1850;
        mid.Q.value = 1.8;
        mid.gain.value = 7.5;
        lp.frequency.value = 2400;
        gain.gain.value = vol * 1.18;
        src.connect(hp);
        hp.connect(mid);
        mid.connect(lp);
        lp.connect(gain);
        gain.connect(ctx.destination);

        // Subtle filtered white-noise static bed while radio channel is active
        const bufSize = ctx.sampleRate * 2;
        const noiseBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
        const data = noiseBuf.getChannelData(0);
        for (let i = 0; i < bufSize; i++) data[i] = (Math.random() * 2 - 1) * 0.5;
        noiseSrc = ctx.createBufferSource();
        noiseSrc.buffer = noiseBuf;
        noiseSrc.loop = true;
        const nFilter = ctx.createBiquadFilter();
        nFilter.type = "bandpass";
        nFilter.frequency.value = 1600;
        nFilter.Q.value = 0.9;
        const nGain = ctx.createGain();
        nGain.gain.value = vol * 0.022;
        noiseSrc.connect(nFilter);
        nFilter.connect(nGain);
        nGain.connect(ctx.destination);
        noiseSrc.start();
      } else {
        // Default WEC Pro Radio
        hp.frequency.value = 380;
        mid.frequency.value = 1650;
        mid.Q.value = 1.3;
        mid.gain.value = 6.0;
        lp.frequency.value = 3300;
        gain.gain.value = vol * 1.15;
        src.connect(hp);
        hp.connect(mid);
        mid.connect(lp);
        lp.connect(gain);
        gain.connect(ctx.destination);
      }
      return () => {
        if (noiseSrc) {
          try {
            noiseSrc.stop();
            noiseSrc.disconnect();
          } catch {}
          noiseSrc = null;
        }
      };
    };

    const playDataUrlWithRadio = async (audioDataUrl: string) => {
      await playStartBeep();
      await new Promise<void>((settle) => {
        this.stopCurrentPlayback();
        let settled = false;
        const resolve = () => {
          if (settled) return;
          settled = true;
          if (this.currentAudioDone === resolve) this.currentAudioDone = null;
          settle();
        };
        this.currentAudioDone = resolve;
        const audio = new Audio(audioDataUrl);
        applyOutputSink(audio);
        this.currentAudio = audio;

        const ctx = this.getAudioCtx();
        let stopNoise = () => {};
        let fade = () => {
          const v0 = audio.volume;
          let k = 0;
          const t = setInterval(() => {
            k++;
            audio.volume = Math.max(0, v0 * (1 - k / 5));
            if (k >= 5) clearInterval(t);
          }, 25);
        };
        if (radioPreset !== "studio" && ctx) {
          try {
            const fader = ctx.createGain();
            ctx.createMediaElementSource(audio).connect(fader);
            stopNoise = connectRadioChain(ctx, fader);
            fade = () => fader.gain.setTargetAtTime(0, ctx.currentTime, 0.035);
          } catch {
            audio.volume = vol;
          }
        } else {
          audio.volume = vol;
        }
        this.currentFader = fade;

        audio.onended = () => {
          stopNoise();
          this.currentAudio = null;
          resolve();
        };
        audio.onerror = () => {
          stopNoise();
          this.currentAudio = null;
          resolve();
        };
        audio.play().catch(() => {
          stopNoise();
          resolve();
        });
        // Cut (another message, the talk button): the walkie static bed must stop too.
        const cut = resolve;
        this.currentAudioDone = () => {
          stopNoise();
          cut();
        };
      });
    };

    // Same radio chain, fed piece by piece while Qwen3-TTS is still generating. The start beep
    // plays first; pieces that arrive meanwhile are buffered and scheduled right after it.
    const playStreamWithRadio = async (stream: QwenAudioStream) => {
      await playStartBeep();
      this.stopCurrentPlayback();
      const ctx = this.getStreamCtx(stream.sampleRate);
      if (!ctx) return;
      const input = ctx.createGain();
      let stopNoise = () => {};
      if (radioPreset !== "studio") {
        stopNoise = connectRadioChain(ctx, input);
      } else {
        input.gain.value = vol;
        input.connect(ctx.destination);
      }
      const player = new PcmStreamPlayer(ctx, input);
      this.currentStreamPlayer = player;
      this.currentStream = stream;
      this.currentFader = () => input.gain.setTargetAtTime(0, ctx.currentTime, 0.035);
      await player.play(stream);
      stopNoise();
      input.disconnect();
      if (this.currentStreamPlayer === player) this.currentStreamPlayer = null;
    };

    if (packUrl) {
      if (!opts?.skipBroadcast) this.broadcastTeamRadio(cleanText, true);
      await playDataUrlWithRadio(packUrl);
      finish();
      return;
    }

    // 1A. Local Qwen3-TTS 0.6B GPU Server (CUDA / ROCm · FP16/BF16 · Preloaded Reference Prompts)
    if (cfg.voiceEngine === "qwen3" && isNativeTauri()) {
      const profile = cfg.qwen3Profile?.trim() || "Sara";
      const endpoint = cfg.qwen3Endpoint?.trim() || "http://127.0.0.1:18421";
      const spokenText = toSpanishRadioPhonetics(cleanText);
      const cacheKey = `qwen3|${profile}|${spokenText}`;
      try {
        let wavDataUrl = this.wavCache.get(cacheKey);
        if (!wavDataUrl && (cfg.qwen3Streaming ?? true)) {
          const stream = this.pendingStreams.get(cacheKey) ?? this.startQwenStream(spokenText, profile, endpoint, cacheKey);
          let streamed = true;
          const waitFrom = performance.now();
          const seq = this.speechSeq;
          try {
            await stream.firstAudio;
          } catch {
            streamed = false; // server without the streaming endpoint, or it failed: whole-phrase request below
          }
          // Cut while waiting, or the voice took so long that the message is stale: drop it
          // (late messages piling up one after another is worse than a missed one).
          const stale = !opts?.answer && performance.now() - waitFrom > 8000;
          if (seq !== this.speechSeq || stale || (this.radioHeld && !opts?.answer)) {
            stream.cancel();
            if (mySeq === this.speechSeq) this.speaking = false;
            return;
          }
          if (streamed) {
            // Open the Team Radio card only once audio exists (never dead silence on the radio).
            if (!opts?.skipBroadcast) {
              this.broadcastTeamRadio(cleanText, true);
            }
            await playStreamWithRadio(stream);
            finish();
            return;
          }
        }
        if (!wavDataUrl) {
          wavDataUrl = await invoke<string>("synthesize_qwen3_tts", {
            text: spokenText,
            profile,
            endpoint,
            language: "Spanish",
          });
          if (this.wavCache.size > 64) {
            const firstKey = this.wavCache.keys().next().value;
            if (firstKey) this.wavCache.delete(firstKey);
          }
          this.wavCache.set(cacheKey, wavDataUrl);
        }
        // Only open Team Radio card + play audio once the WAV is ready (never show dead silence!)
        if (!opts?.skipBroadcast) {
          this.broadcastTeamRadio(cleanText, true);
        }
        await playDataUrlWithRadio(wavDataUrl);
        finish();
        return;
      } catch (e) {
        // Server off and the phrase not in an imported pack: silence, never another voice.
        this.lastError = `Error de ApexPit: ${String(e)}`;
        if (mySeq === this.speechSeq) this.speaking = false;
        return;
      }
    }

    // 1C. ElevenLabs (cloud, the driver's own key): phrases cached on disk, expression tags by mood.
    if (cfg.voiceEngine === "elevenlabs" && isNativeTauri()) {
      try {
        const audioUrl = await this.elevenAudio(toSpanishRadioPhonetics(cleanText), opts?.mood ?? (opts?.answer ? "calm" : undefined));
        if (!audioUrl) {
          if (mySeq === this.speechSeq) this.speaking = false;
          return;
        }
        if (!opts?.skipBroadcast) this.broadcastTeamRadio(cleanText, true);
        await playDataUrlWithRadio(audioUrl);
        finish();
        return;
      } catch (e) {
        this.lastError = String(e);
        if (mySeq === this.speechSeq) this.speaking = false;
        return;
      }
    }

    // 1B. Local Piper .onnx voice synthesis (instant CPU inference + in-memory WAV cache)
    if (cfg.voiceEngine === "onnx" && isNativeTauri()) {
      if (!cfg.onnxModelPath) {
        await this.refreshVoices();
      }
      if (cfg.onnxModelPath) {
        try {
          const spokenText = toSpanishRadioPhonetics(cleanText);
          // Elena_MDT (sharvard multi-speaker model) uses speaker 1 = female Castilian Spanish
          const lowerPath = cfg.onnxModelPath.toLowerCase();
          const speakerId = lowerPath.includes("elena_mdt") || lowerPath.includes("sharvard") ? 1 : null;
          const cacheKey = `${cfg.onnxModelPath}|${speakerId ?? ""}|${cfg.onnxSpeed ?? 0.96}|${cfg.onnxNoiseScale ?? 0.62}|${cfg.onnxNoiseW ?? 0.78}|${spokenText}`;
          let wavDataUrl = this.wavCache.get(cacheKey);
          if (!wavDataUrl) {
            wavDataUrl = await invoke<string>("synthesize_onnx_tts", {
              text: spokenText,
              modelPath: cfg.onnxModelPath,
              lengthScale: cfg.onnxSpeed ?? 0.96,
              noiseScale: cfg.onnxNoiseScale ?? 0.62,
              noiseW: cfg.onnxNoiseW ?? 0.78,
              speakerId,
            });
            if (this.wavCache.size > 48) {
              const firstKey = this.wavCache.keys().next().value;
              if (firstKey) this.wavCache.delete(firstKey);
            }
            this.wavCache.set(cacheKey, wavDataUrl);
          }

          if (!opts?.skipBroadcast) {
            this.broadcastTeamRadio(cleanText, true);
          }
          await playDataUrlWithRadio(wavDataUrl);
          finish();
          return;
        } catch (e) {
          this.lastError = `Error voz ONNX: ${String(e)}`;
          if (mySeq === this.speechSeq) this.speaking = false;
          return;
        }
      } else {
        this.lastError = "No hay ninguna voz .onnx seleccionada o instalada en VocesONNX.";
        if (mySeq === this.speechSeq) this.speaking = false;
        return;
      }
    }

    // 1C. The «Rendimiento» voice: own model on the CPU (no graphics card), cached like the rest.
    if (cfg.voiceEngine === "perf" && isNativeTauri()) {
      try {
        const wavDataUrl = await this.perfAudio(toSpanishRadioPhonetics(cleanText));
        if (!wavDataUrl) throw new Error("sin audio");
        if (!opts?.skipBroadcast) {
          this.broadcastTeamRadio(cleanText, true);
        }
        await playDataUrlWithRadio(wavDataUrl);
        finish();
        return;
      } catch (e) {
        this.lastError = `Error voz Rendimiento: ${String(e)}`;
        if (mySeq === this.speechSeq) this.speaking = false;
        return;
      }
    }

    // 2. Browser speech: only outside the desktop app (dev preview), where neither engine exists.
    if (!opts?.skipBroadcast) {
      this.broadcastTeamRadio(cleanText, true);
    }
    await playStartBeep();
    await new Promise<void>((resolve) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        resolve();
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(cleanText);
        u.lang = "es-ES";
        u.volume = vol;
        u.rate = 1.08;
        const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.startsWith("es"));
        if (voices.length > 0) u.voice = voices[0];
        u.onend = () => resolve();
        u.onerror = () => resolve();
        window.speechSynthesis.speak(u);
      } catch {
        resolve();
      }
    });
    finish();
  }

  private getActiveEngineerName(): string {
    if (config.value.aiEngineer?.voiceEngine === "qwen3") {
      return displayName(config.value.aiEngineer.qwen3Profile?.trim() || "Sara");
    }
    const p = config.value.aiEngineer?.onnxModelPath?.trim();
    if (p) {
      const base = p.split(/[\\/]/).pop()?.replace(/\.onnx$/i, "") || "";
      if (base) {
        const clean = base.replace(/_mdt$/i, "").replace(/[_-]+/g, " ").trim();
        if (clean) return clean.charAt(0).toUpperCase() + clean.slice(1);
      }
    }
    return "Ingeniero IA";
  }

  private getDriverDisplayName(snap: Snapshot | null): string {
    const me = snap?.vehicles?.find((v) => v.isPlayer);
    const raw =
      me?.driver?.trim() ||
      config.value.broadcast?.driverName?.trim() ||
      config.value.general?.teammates?.split(",")[0]?.trim() ||
      "PILOTO";
    return raw;
  }

  private broadcastTeamRadio(
    text: string | null,
    playing: boolean,
    opts?: {
      speaker?: "driver" | "engineer";
      folder?: string;
      label?: string;
      profile?: string;
    },
  ) {
    const speaker = opts?.speaker ?? "engineer";
    const payload = {
      playing,
      transmission: text
        ? {
            folder: opts?.folder ?? (speaker === "driver" ? "PILOTO · PTT" : "Ingeniero IA"),
            label: opts?.label ?? (speaker === "driver" ? "Piloto hablando" : "Ingeniero de Pista"),
            priority: 3 as const,
            text,
            profile: opts?.profile ?? (speaker === "driver" ? "PILOTO" : this.getActiveEngineerName()),
            category: "strategy" as const,
            startedAt: performance.now(),
            speaker,
          }
        : null,
    };
    if (isNativeTauri()) {
      void emit("spotter-transmission-change", payload);
    }
    if (typeof BroadcastChannel !== "undefined") {
      try {
        const ch = new BroadcastChannel("mdt-spotter-sync");
        ch.postMessage(payload);
        ch.close();
      } catch {}
    }
  }

  /**
   * Hands-free actionable voice commands (#3): executes real HUD/app actions from spoken Spanish phrases
   * and returns a short confirmation reply if matched (or null if it's a normal telemetry question).
   */
  private executeVoiceCommand(question: string, snap: Snapshot | null): string | null {
    const q = question
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();
    if (!q) return null;

    // 1. Toggle Qualy / Hotlap mode
    if (/(pon|activa|enciende).*(qualy|clasificacion|hotlap)/.test(q)) {
      config.value.general.autoQualyMode = true;
      saveConfig();
      return "Modo clasificación activado.";
    }
    if (/(quita|desactiva|apaga).*(qualy|clasificacion|hotlap)/.test(q)) {
      config.value.general.autoQualyMode = false;
      saveConfig();
      return "Modo clasificación desactivado.";
    }

    // 2. Toggle Broadcast mode
    if (/(pon|activa|enciende).*(broadcast|retransmision)/.test(q)) {
      toggleBroadcastMode(true);
      return "Modo broadcast activado.";
    }
    if (/(quita|desactiva|apaga).*(broadcast|retransmision)/.test(q)) {
      toggleBroadcastMode(false);
      return "Modo broadcast desactivado.";
    }

    // 3. Switch HUD profile by name or next profile
    if (/(siguiente perfil|cambia de perfil|cambiar perfil|otro perfil)/.test(q)) {
      cycleNextProfile();
      const activeName = config.value.profiles[config.value.activeProfile]?.name ?? "siguiente";
      return `Perfil cambiado a ${activeName}.`;
    }
    const profMatch = q.match(/(?:pon|cambia al?|activa)\s+(?:el\s+)?perfil\s+(?:de\s+)?(.+)/);
    if (profMatch) {
      const wanted = profMatch[1].trim();
      const entry = Object.entries(config.value.profiles).find(([, p]) =>
        p.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").includes(wanted),
      );
      if (entry) {
        switchProfile(entry[0]);
        return `Perfil cambiado a ${entry[1].name}.`;
      }
    }

    // 4. Hide / Show entire Overlay
    if (/(oculta|esconde|quita|apaga).*(overlay|hud|pantalla)/.test(q)) {
      if (isNativeTauri()) void api.setOverlayVisible(false).catch(() => {});
      return "Overlay ocultado.";
    }
    if (/(muestra|ensena|pon|activa).*(overlay|hud)/.test(q)) {
      if (isNativeTauri()) void api.setOverlayVisible(true).catch(() => {});
      return "Overlay visible.";
    }

    // 5. Mute / Unmute Spotter
    // Only the whole order ("apaga el spotter", "silencia los avisos"): "desactiva los avisos de
    // límites" used to switch every track call off for good.
    const bare = q.replace(/[.,;:!?¡¿"]/g, "").replace(/\s+/g, " ").trim();
    // They act on the radio level, like «silencio» / «ya puedes hablar»: what is said is chosen per
    // session in Ajustes → Radio, there is no separate switch any more.
    if (/^(silencia|calla|apaga|desactiva) (el |al |los |todos los )?(spotter|avisos)$/.test(bare)) {
      radio.setLevel("silent");
      return "Entendido, silencio. Solo te aviso de coches al lado. Dime «activa los avisos» cuando quieras.";
    }
    if (/^(activa|enciende|reactiva) (el |al |los |todos los )?(spotter|avisos)$/.test(bare)) {
      const back = config.value.radio?.beforeSilence ?? "normal";
      radio.setLevel(back === "silent" ? "normal" : back);
      return "Avisos activados.";
    }

    // 6. Switch AI Engineer personality live on track
    if (/(pon|cambia a|activa).*(showman|xokas|caotico)/.test(q)) {
      if (config.value.aiEngineer) {
        config.value.aiEngineer.personality = "streamer_hype";
        saveConfig();
      }
      return "Modo showman activado, hermano, a dar espectáculo.";
    }
    if (/(pon|cambia a|activa).*(profesional|wec|serio)/.test(q)) {
      if (config.value.aiEngineer) {
        config.value.aiEngineer.personality = "wec_pro";
        saveConfig();
      }
      return "Modo ingeniero profesional activado.";
    }
    if (/(pon|cambia a|activa).*(motivador)/.test(q)) {
      if (config.value.aiEngineer) {
        config.value.aiEngineer.personality = "motivator";
        saveConfig();
      }
      return "Modo motivador activado, vamos campeón.";
    }
    if (/(pon|cambia a|activa).*(estratega)/.test(q)) {
      if (config.value.aiEngineer) {
        config.value.aiEngineer.personality = "strategist";
        saveConfig();
      }
      return "Modo estratega activado.";
    }

    // 7. Show / Hide individual widgets by Spanish name
    const wantsHide = /^(oculta|esconde|quita|apaga)\b/.test(q);
    const wantsShow = /^(muestra|ensena|pon|activa|abre)\b/.test(q);
    if (wantsHide || wantsShow) {
      const widgetAliases: [RegExp, string, string][] = [
        [/\bradar\b/, "radar", "Radar"],
        [/\b(mapa|circuito|minimapa)\b/, "trackmap", "Mapa"],
        [/\b(clasificacion|tabla|standings)\b/, "standings", "Clasificación"],
        [/\b(relativo|relative)\b/, "relative", "Relativo"],
        [/\b(delta)\b/, "delta", "Delta"],
        [/\b(combustible|gasolina|fuel)\b/, "fuel", "Combustible"],
        [/\b(neumaticos|gomas|ruedas)\b/, "tyres", "Neumáticos"],
        [/\b(danos|coche)\b/, "damage", "Daños"],
        [/\b(clima|tiempo|lluvia)\b/, "weather", "Clima"],
        [/\b(electronica|tc|abs)\b/, "electronics", "Electrónica"],
        [/\b(inputs|pedales)\b/, "inputs", "Pedales"],
      ];
      for (const [re, id, label] of widgetAliases) {
        if (re.test(q) && config.value.widgets[id]) {
          config.value.widgets[id].enabled = wantsShow;
          saveConfig();
          return wantsShow ? `${label} activado en pantalla.` : `${label} ocultado.`;
        }
      }
    }

    // 8. Save a telemetry/lap mark
    if (/(marca esta vuelta|guarda marca|guarda clip|marca incidente|marcar vuelta)/.test(q)) {
      const lap = (snap?.player?.lapNumber ?? 0) + 1;
      const stamp = new Date().toTimeString().slice(0, 8);
      if (isNativeTauri()) {
        void emit("voice-telemetry-mark", { time: stamp, label: `Marca de voz · V${lap} (${stamp})` });
      }
      return `Marca guardada en la vuelta ${lap}.`;
    }

    // 9. Toggle FX Onboard post-processing by voice
    if (/\b(fx|efectos|camara onboard|onboard)\b/.test(q) && /\b(activa|enciende|pon|desactiva|apaga|quita|oculta)\b/.test(q)) {
      const enable = /\b(activa|enciende|pon)\b/.test(q) && !/\b(desactiva|apaga|quita|oculta)\b/.test(q);
      if (config.value.general.onboardFx) {
        config.value.general.onboardFx.enabled = enable;
        saveConfig();
        if (isNativeTauri()) void invoke("fx_set_enabled", { enabled: enable }).catch(() => {});
      }
      return enable ? "Efectos FX Onboard activados." : "Efectos FX Onboard desactivados.";
    }

    return null;
  }

  /**
   * Orders for LMU's pit menu ("prepara la parada: 60 de energía y cuatro ruedas de medio"), and
   * "¿qué tengo en la parada?". Returns the radio reply, or null if the phrase is not about the stop.
   */
  private async executePitVoiceCommand(question: string, snap: Snapshot | null): Promise<string | null> {
    const q = normalizeQueryText(question);
    if (isNativeTauri() && /\b(acabar|terminar|final|llegar)\b/.test(q) && /\b(energia|combustible|gasolina|bateria|carga\w*|echa\w*|pon\w*|mete\w*)\b/.test(q)) {
      return fuelPage.applyEnergy(await api.getSnapshot().catch(() => snap));
    }
    const recentPitTopic =
      this.convMemory.lastTopic === "pit" &&
      this.convMemory.lastTopicAt != null &&
      Date.now() - this.convMemory.lastTopicAt <= 45_000;
    if (
      isNativeTauri() &&
      (/\b(que|como)\b.*\b(pongo|meto|hago|recomiendas|aconsejas|propones|harias)\b.*\b(parada|boxes)\b/.test(q) ||
        /\b(recomienda\w*|aconseja\w*|propon\w*)\b.*\b(parada|boxes)\b/.test(q) ||
        /\b(prepara\w*|organiza\w*)\b.*\btu\b/.test(q) ||
        (recentPitTopic && /\b(preparamela|preparala|organizala|ponmela|prepara la parada)\b/.test(q)))
    ) {
      return this.offerStop(await api.getSnapshot().catch(() => snap));
    }
    const readback = isPitReadback(question);
    if ((!readback && !looksLikePitCommand(question)) || !isNativeTauri()) return null;
    let menu;
    try {
      menu = await pitMenu.read();
    } catch {
      return "No puedo acceder al menú de boxes de Le Mans Ultimate ahora mismo.";
    }
    const time = async () => {
      const secs = await pitMenu.estimate();
      return secs != null && secs > 0.5 ? ` Parada estimada de ${Math.round(secs)} segundos.` : "";
    };
    if (readback) {
      const parts = describePitMenu(menu);
      return parts.length ? `En la parada tienes ${parts.join(", ")}.${await time()}` : "El menú de boxes está vacío.";
    }
    const plan = parsePitCommand(question, menu, snap?.player?.frontCompound ?? "");
    if (!plan) return null;
    const problems = [...new Set(plan.problems)].join(" y ");
    if (plan.changes.length === 0) return `No he cambiado nada: ${problems}.`;
    try {
      await pitMenu.applyChanges(plan.changes);
    } catch (e) {
      return `No he podido cambiar la parada: ${String(e)}`;
    }
    return `${doneWord()} ${plan.said.join(", ")}.${problems ? ` Pero ${problems}.` : ""}${await time()}`;
  }

  /** Last thing the engineer said, for "repite". */
  private lastSpoken = "";

  /** "silencio", "habla menos"… and "repite". */
  private radioAndRepeat(question: string): string | null {
    const q = normalizeQueryText(question);
    // "¿Qué me has dicho de la energía?": the last thing the radio said about it.
    const about = q.match(/^(?:y )?(?:que|lo que) (?:me )?(?:has|habias) dicho (?:antes |hace un momento )?(?:de|del|sobre|acerca de)\s+(.+)$/);
    if (about) {
      const m = this.saidMemory.lastAbout(aboutWords(about[1]));
      return m ? `Te dije ${agoText(Date.now() - m.at)}: ${m.text}` : "De eso no te he dicho nada en los últimos minutos.";
    }
    if (/^(?:y )?(?:que|cual) (?:es |fue )?(?:lo )?ultimo que (?:me )?has dicho\b/.test(q)) {
      const last = this.saidMemory.recent(600_000).at(-1);
      return last ? `Te dije ${agoText(Date.now() - last.at)}: ${last.text}` : "Todavía no te he dicho nada.";
    }
    const small = smallTalkReply(q);
    if (small) {
      this.lastIntent = "radio check (regla)";
      return small;
    }
    if (/^(?:y )?(?:quien eres|quien me habla|con quien hablo|como te llamas|tu quien eres)\b/.test(q)) {
      const profile = config.value.aiEngineer?.voiceEngine === "qwen3" ? config.value.aiEngineer.qwen3Profile?.trim() || "Sara" : "";
      const role = profile ? baseVoiceFor(profile)?.role : undefined;
      const name = this.getActiveEngineerName();
      return `Soy ${name}, tu ${role ? role.charAt(0).toLowerCase() + role.slice(1) : "ingeniero de pista"}. Estoy contigo toda la carrera, pregúntame lo que quieras.`;
    }
    if (/^(repite\w*|que has dicho|no te he oido|no te oigo|como dices)\b/.test(q) || q === "otra vez") {
      return this.lastSpoken || "Todavía no te he dicho nada.";
    }
    return radio.voice(q);
  }

  // ---- Setup advice from what the telemetry measures (setupAdvisor.ts) ----
  private setupSampler = new SetupSampler();
  private setupKey = "";
  private wasInGarage = true;
  /** The setup file of the stint being driven (read when leaving the garage). */
  private stintSetup: SvmSetup | null = null;
  /** The stint before the last visit to the garage, to compare a setup change with. */
  private previousStint: Stint | null = null;
  /** "Subviro" without saying where: waits a moment for "al salir". */
  private pendingFeel: { f: Feeling; at: number } | null = null;
  /** The last setup report, for the panel (Ingeniero IA → Setup). */
  setupReport = $state<{ at: number; laps: number; setupName: string | null; items: SetupAdvice[] } | null>(null);
  /** The last before/after comparison, for the panel. */
  setupCompare = $state<{ at: number; radio: string; lines: string[]; changes: SetupChange[] } | null>(null);
  /** The last answer to what the driver felt, for the panel. */
  setupFeel = $state<{ at: number; said: string; radio: string; detail: string } | null>(null);

  private async readSetupFile(snap: Snapshot | null): Promise<{ setup: SvmSetup; name: string } | null> {
    const p = snap?.player;
    if (!isNativeTauri() || !snap || !p) return null;
    const file = await invoke<[string, string] | null>("read_active_lmu_setup", { track: snap.session.track, car: p.vehicleName }).catch(() => null);
    return file?.[1] ? { setup: parseSvm(file[1]), name: file[0] } : null;
  }

  /**
   * Every update on track: the measurements. In the garage the setup may change: the stint so far
   * is kept to compare with, and the measuring starts again. Another car or track: nothing to compare.
   */
  private feedSetup(snap: Snapshot) {
    const p = snap.player;
    const me = snap.vehicles.find((v) => v.isPlayer);
    if (!p || !me) return;
    const key = `${snap.session.track}|${p.vehicleName}`;
    if (key !== this.setupKey) {
      this.setupKey = key;
      this.setupSampler.reset();
      this.previousStint = null;
      this.stintSetup = null;
    } else if (me.inGarage && !this.wasInGarage) {
      const st = this.setupSampler.stats();
      if (st.lapTimes.length >= 1) this.previousStint = { setup: this.stintSetup, stats: st };
      this.setupSampler.reset();
    }
    if (!me.inGarage && this.wasInGarage) {
      // Out of the garage: the setup this stint runs with (LMU saves it as the active file).
      void this.readSetupFile(snap).then((f) => (this.stintSetup = f?.setup ?? null));
    }
    this.wasInGarage = me.inGarage;
    this.setupSampler.add({
      t: Date.now(),
      lap: me.totalLaps,
      lapDist: me.lapDist,
      speed: p.speed,
      brake: p.brake,
      throttle: p.throttle,
      inPits: p.inPits,
      waterTemp: p.waterTemp,
      lastLapTime: snap.timing.lastLapTime,
      lastLapValid: snap.timing.lastLapValid,
      lastSectors: snap.timing.lastSectors,
      wheels: p.wheels,
    });
  }

  /** Reads the setup in use and works out the advice; keeps it for the panel. */
  async refreshSetupReport(): Promise<{ reply: string; items: SetupAdvice[] }> {
    const snap = await api.getSnapshot().catch(() => null);
    const file = await this.readSetupFile(snap);
    if (file && !this.stintSetup) this.stintSetup = file.setup;
    const st = this.setupSampler.stats();
    const items = adviseSetup(st, file?.setup ?? null, setupClassOf(snap?.player?.vehicleClass));
    this.setupReport = { at: Date.now(), laps: st.laps, setupName: file?.name ?? null, items };
    return { reply: setupReply(items, st.laps, file != null), items };
  }

  /** Before and after the last visit to the garage. */
  async compareSetupChange(): Promise<string> {
    if (!this.previousStint) {
      return "No tengo con qué comparar: rueda unas vueltas, entra al garaje a cambiar el setup y sal a rodar otras tres.";
    }
    if (!this.stintSetup) this.stintSetup = (await this.readSetupFile(await api.getSnapshot().catch(() => null)))?.setup ?? null;
    const r = compareStints(this.previousStint, { setup: this.stintSetup, stats: this.setupSampler.stats() });
    this.setupCompare = { at: Date.now(), ...r };
    return r.radio;
  }

  /** What the driver feels ("subviro en las lentas al salir"): the classic change for it. */
  async adviseFeeling(question: string): Promise<string | null> {
    let f = readFeeling(question);
    // "Al salir" answering "¿dónde lo notas?".
    if (!f.symptom && this.pendingFeel && Date.now() - this.pendingFeel.at < 45_000 && (f.phase || f.speed)) {
      f = { symptom: this.pendingFeel.f.symptom, phase: f.phase ?? this.pendingFeel.f.phase, speed: f.speed ?? this.pendingFeel.f.speed };
    }
    if (!f.symptom) return null;
    // Touching the ground: what the telemetry measured (where and which axle) beats a rule.
    if (f.symptom === "bottoming") {
      const measured = (await this.refreshSetupReport()).items.filter((i) => i.id.startsWith("bottoming-"));
      if (measured.length) {
        const radio = measured.map((i) => i.radio).join(" ");
        this.setupFeel = { at: Date.now(), said: question.trim(), radio, detail: measured.map((i) => i.detail).join(" ") };
        return radio;
      }
      // "¿Está rozando?": what was measured, before any rule.
      const said = bottomingSaid(this.setupSampler.stats());
      if (said) {
        this.setupFeel = { at: Date.now(), said: question.trim(), radio: said, detail: said };
        return said;
      }
    }
    const file = await this.readSetupFile(await api.getSnapshot().catch(() => null));
    const a = feelAdvice(f, file?.setup ?? null);
    if (!a) return null;
    this.pendingFeel = a.needsPhase ? { f, at: Date.now() } : null;
    if (!a.needsPhase) this.setupFeel = { at: Date.now(), said: question.trim(), radio: a.radio, detail: a.detail };
    return a.radio;
  }

  /** "¿Qué cambiarías del setup?", "subviro al salir", "¿ha mejorado con el cambio?". */
  private async setupQuestion(question: string): Promise<string | null> {
    const q = normalizeQueryText(question);
    if (isOrderPhrase(question)) return null;
    const asksCompare =
      /\b(el|los|este|estos|ese) (cambios?|ajustes?|setup nuevo|nuevo setup)\b.*\b(ha|han|funciona\w*|mejor\w*|peor|empeor\w*|que tal|como va|sirve|sirvio|notas)\b/.test(q) ||
      /\b(ha|han) (mejorado|funcionado|empeorado|servido)\b.*\b(cambio|cambios|setup|ajuste|coche)\b/.test(q) ||
      /\b(compara|comparame)\b.*\b(setup|antes|cambio)\b/.test(q);
    if (asksCompare) {
      this.lastIntent = "setup antes/después (regla)";
      return this.compareSetupChange();
    }
    const feel = await this.adviseFeeling(question);
    if (feel) {
      this.lastIntent = "setup sensación (regla)";
      return feel;
    }
    const asksSetup =
      /\b(setup|set up|setap|reglaje|reglajes|puesta a punto)\b/.test(q) ||
      /\b(que|como)\b.*\b(cambio|cambiarias|cambiamos|toco|tocarias|tocamos|mejoro|mejorarias|mejoramos|ajusto|ajustarias|ajustamos)\b.*\b(coche|setup|reglaje)\b/.test(q);
    if (!asksSetup) return null;
    this.lastIntent = "setup (regla)";
    return (await this.refreshSetupReport()).reply;
  }

  /** "¿Dónde salgo si paro?", "¿llego sin parar?". */
  /** `coachOnly`: the language model answers the rest from the session sheet. */
  private async strategyQuestion(question: string, coachOnly = false): Promise<string | null> {
    const q = normalizeQueryText(question);
    if (/(donde|en que curva|en que frenada|que).*(pierdo|perdido|pierdes)/.test(q)) {
      if (!isNativeTauri()) return null;
      const report = await invoke<CoachReport | null>("lap_coach", { freshOnly: false }).catch(() => null);
      return report ? coachText(report, true) : "Aún no tengo dos vueltas limpias aquí con este coche para comparar.";
    }
    if (coachOnly) return null;
    const rejoinQ =
      /\b(donde|en que posicion|que posicion|como)\b.*\b(salgo|saldria|saldriamos|salimos|quedo|quedaria|quedariamos)\b|\bsi (paro|paramos|entro|entramos)\b|\b(parar|entrar) (ahora|esta vuelta|ya)\b/.test(q);
    const saveQ = /\b(llego|llegamos|llegaria)\b.*\b(sin parar|al final|sin entrar)\b|\b(cuanto|que)\b.*\b(ahorrar|ahorro)\b/.test(q);
    if (!rejoinQ && !saveQ) return null;
    const snap = await api.getSnapshot().catch(() => null);
    if (rejoinQ) return this.rejoinText(snap);
    const c = energyCoach(snap);
    if (c) {
      return `Para llegar sin parar gasta ${pctText(c.target)} por vuelta, un ${Math.round(c.saving * 100)} por ciento menos que ahora. Levanta antes en las frenadas largas.`;
    }
    const st = snap?.strategy;
    const p = snap?.player;
    if (st && p && p.virtualEnergy > 0 && st.vePerLap > 0 && st.lapsRemaining > 0) {
      return st.lapsOfVe >= st.lapsRemaining
        ? "Sí, llegas con la energía que llevas. Puedes atacar."
        : `No llegas ahorrando: te faltan unas ${Math.ceil(st.lapsRemaining - st.lapsOfVe)} vueltas de energía, toca parar.`;
    }
    return "Aún no tengo consumo suficiente: dame una vuelta lanzada en carrera.";
  }

  private async rejoinText(snap: Snapshot | null): Promise<string> {
    const standing = (await pitMenu.estimate()) ?? 0;
    const { lane, measured } = this.field.laneLoss(snap?.session.track ?? "");
    const r = rejoinAfterStop(snap, lane, standing, measured, this.field);
    if (!r) return "Aún no tengo datos para calcularlo: dame una vuelta lanzada.";
    // Radio length: where you rejoin, then the one thing that matters most.
    const one = (s: number) => String(Math.round(s * 10) / 10).replace(".", " coma ");
    const head = r.ahead
      ? `Sales P${r.classPlace}, a ${one(r.ahead.gap)} de ${r.ahead.driver}.`
      : `Sales P${r.classPlace}${r.behind ? `, ${one(r.behind.gap)} por delante de ${r.behind.driver}` : ""}.`;
    let extra = "";
    if (r.nextLap?.reaches === false) extra = "No te da para otra vuelta.";
    else if (r.threat) extra = `Ojo, ${r.threat.driver} sale detrás y te atacará.`;
    else if (r.virtualPlace != null) extra = `P${r.virtualPlace} cuando paren los de delante.`;
    else if (r.nextLap && r.nextLap.classPlace < r.classPlace) extra = `Esperando una vuelta, P${r.nextLap.classPlace}.`;
    else if (r.traffic && r.traffic.count > 1) extra = "Sales con tráfico.";
    else if (r.traffic) extra = `Sales con ${r.traffic.sameClass ? r.traffic.driver : `un ${r.traffic.cls}`} encima.`;
    else extra = `Parada de ${Math.round(r.loss)} segundos.`;
    const out = [head, extra];
    return out.join(" ");
  }

  /** Something offered on the radio that waits for the driver's "sí" ("¿te subo el TC?"). */
  private offer: { run: () => Promise<string>; until: number } | null = null;

  /** Says `text` and keeps `run` for a "sí" in the next minute. */
  private async makeOffer(text: string, run: () => Promise<string>) {
    this.offer = { run, until: Date.now() + 25_000 };
    this.lastAnswer = text;
    await this.speakWithRadio(text, { key: "offer" });
  }

  /** The driver's answer to the pending offer, or null if the phrase is something else. */
  private async answerOffer(question: string): Promise<string | null> {
    if (!this.offer || Date.now() > this.offer.until) {
      this.offer = null;
      return null;
    }
    const q = normalizeQueryText(question);
    // A yes with a question after it ("sí, pero ¿de qué?") is not a yes: ask again instead.
    const asking = /\b(que|por que|porque|cual|cuanto|cuanta|como|donde|quien|pero)\b/.test(q.replace(/^(si|vale|ok)\s+/, ""));
    if (asking || q.split(" ").length > 6) return null;
    if (/^(si|sip|vale|ok|okay|dale|venga|hazlo|aplica\w*|adelante|perfecto|de acuerdo|claro|por favor)\b/.test(q)) {
      const run = this.offer.run;
      this.offer = null;
      return run();
    }
    if (/^(no|nop|deja\w*|cancela\w*|olvida\w*|mejor no|espera)\b/.test(q)) {
      this.offer = null;
      return "Vale, no toco nada.";
    }
    return null;
  }

  /** Orders for the car's electronics ("pon el TC en 5", "reparto de frenos a 54"), and profiles. */
  private async executeElecVoiceCommand(question: string): Promise<string | null> {
    if (!isNativeTauri()) return null;
    const q = normalizeQueryText(question);
    const save = q.match(/\b(guarda\w*|graba\w*|memoriza\w*|salva\w*)\b.*\b(electronica|ajustes)\b.*\b(?:como|de|con el nombre)\s+(.+)$/);
    if (save) {
      const name = save[3].replace(/^(la|el|perfil)\s+/, "").trim();
      const snap = await api.getSnapshot().catch(() => null);
      const values = electronics.saveProfile(name.charAt(0).toUpperCase() + name.slice(1), snap?.player);
      return values ? `Guardada la electrónica «${name}».` : "No veo el coche para guardar su electrónica.";
    }
    if (/\b(electronica|ajustes)\b/.test(q)) {
      const name = electronics.findProfile(question);
      if (name) return electronics.loadProfile(name);
    }
    const order = parseElecCommand(question);
    if (!order || !isNativeTauri()) return null;
    return electronics.apply(order);
  }

  /** Works out the stop (energy to finish, tyres) and offers to apply it. */
  private async offerStop(snap: Snapshot | null): Promise<string> {
    const advice = adviseStop(snap, fuelPage.margin);
    if (!advice) return "Aún no tengo datos para recomendarte la parada: dame una vuelta lanzada.";
    let menu;
    try {
      menu = await pitMenu.read();
    } catch {
      return "No puedo acceder al menú de boxes de Le Mans Ultimate ahora mismo.";
    }
    const plan = parsePitCommand(advice.order, menu, snap?.player?.frontCompound ?? "");
    if (!plan?.changes.length) return "No he podido preparar una recomendación con este menú de boxes.";
    const changes = plan.changes;
    const text = `Te recomiendo ${plan.said.join(", ")}, porque ${advice.reasons.join(" y ")}. ¿Lo aplico?`;
    this.offer = {
      until: Date.now() + 60_000,
      run: async () => {
        try {
          await pitMenu.applyChanges(changes);
        } catch (e) {
          return `No he podido cambiar la parada: ${String(e)}`;
        }
        const secs = await pitMenu.estimate();
        return `Hecho.${secs != null && secs > 0.5 ? ` Parada estimada de ${Math.round(secs)} segundos.` : ""}`;
      },
    };
    return text;
  }

  /** Asks the local AI Race Engineer a question (or executes a hands-free voice command) and speaks the reply. */
  async ask(question = "", snap: Snapshot | null = null, fromPtt = false): Promise<string> {
    const cfg = config.value.aiEngineer;
    if (!cfg) return "";
    // A stuck earlier request never locks the radio: after 45 s it no longer counts as busy.
    if (this.busy && !fromPtt && Date.now() - this.busySince < 45000) return this.lastAnswer;

    const token = ++this.askToken;
    const askedAt = Date.now();
    this.busy = true;
    this.lastIntent = "";
    this.busySince = Date.now();
    this.lastError = "";
    this.lastQuestion = question.trim() || "Informe táctico de carrera";

    let answer = "";
    try {
      // A yes/no to something the engineer offered ("¿lo aplico?"), then the voice commands:
      // the pit menu, the electronics, then app actions.
      // With a language model, a question goes to it (whatever the words); the rules only take
      // orders, so a loosely matching rule never answers something else.
      const llm = cfg.brainMode !== "local_rules" && isNativeTauri();
      const order = isOrderPhrase(question);
      const cmdReply = question.trim()
        ? (await this.handlePitPrep(question, snap)) ??
          (await this.answerOffer(question)) ??
          this.radioAndRepeat(question) ??
          (await this.setupQuestion(question)) ??
          (await this.strategyQuestion(question, llm)) ??
          // With MDT IA / a language model, a question never runs a pit or electronics order.
          (llm && isQuestionPhrase(question) ? null : await this.executePitVoiceCommand(question, snap)) ??
          (llm && isQuestionPhrase(question) ? null : await this.executeElecVoiceCommand(question)) ??
          (await this.placeReply(question, snap)) ??
          (!llm || order ? this.executeVoiceCommand(question, snap) : null)
        : null;
      if (cmdReply) {
        answer = cmdReply;
      } else if (cfg.brainMode === "mdt_ia" && isNativeTauri()) {
        answer = await this.intentReply(question, snap);
      } else if (cfg.brainMode !== "local_rules" && isNativeTauri()) {
        const customPers = cfg.customPersonalities?.[cfg.personality];
        const basePrompt =
          customPers?.llmPrompt?.trim() ||
          PERSONALITY_PROMPTS[cfg.personality] ||
          PERSONALITY_PROMPTS.wec_pro;
        const pilotName = config.value.spotter?.driverName?.trim();
        const sysPrompt =
          (pilotName
            ? `${basePrompt}\nEl piloto se llama ${pilotName}. Dirígete a él por su nombre de forma natural en algunas respuestas de radio.`
            : basePrompt) + SHEET_RULES;
        const ctx = await this.sessionSheet(snap);
        // What the radio already told the driver: to answer "¿y eso por qué?" and not repeat it.
        const said = this.radioHistoryText();
        const situation = this.situationProvider?.() ?? "";
        const saidBlock =
          (said ? `\n\nLO QUE YA LE HAS DICHO POR RADIO (de más antiguo a más reciente):\n${said}` : "") +
          (situation ? `\n\nSITUACIÓN EN PISTA AHORA: ${situation}.` : "");
        const userPrompt = question.trim()
          ? `HOJA DE LA SESIÓN (datos de este instante):\n${ctx}${saidBlock}\n\nPregunta del piloto por radio: "${question.trim()}"`
          : `HOJA DE LA SESIÓN (datos de este instante):\n${ctx}${saidBlock}\n\nDame un informe breve de radio con lo más importante ahora mismo que no le hayas dicho ya.`;
        try {
          answer = await invoke<string>("ai_engineer_chat", {
            endpoint: cfg.endpoint || (cfg.brainMode === "ollama" ? "http://127.0.0.1:11434" : "http://127.0.0.1:1234"),
            model: cfg.model || "gemma3:4b",
            systemPrompt: sysPrompt,
            userPrompt,
          }).then(cleanLlmReply);
        } catch (e) {
          this.lastError = `LLM local no disponible (${String(e)}). Usando motor integrado.`;
          answer = this.generateLocalBrief(snap, question);
        }
      } else {
        answer = this.generateLocalBrief(snap, question);
      }

      // Answers to questions: sometimes with the driver's name (not to "no te he entendido").
      if (question.trim() && !/^no te he entendido/i.test(answer)) answer = this.withName(answer);
      this.lastAnswer = answer;
      this.logExchange(question, answer, cfg.brainMode);
      // The conversation card: what was asked, and the car it was about.
      if (question.trim()) {
        this.conv.note(topicOfAnswer(this.lastIntent), "piloto");
        if ((this.convMemory.lastRivalAt ?? 0) >= askedAt) this.conv.noteRival(this.convMemory.lastRivalName);
      }
      // A report the engineer gives by itself (no question) queues like any other message.
      if (token === this.askToken) await this.speakWithRadio(answer, question.trim() ? { answer: true } : { priority: 3, key: "brief" });
      return answer;
    } finally {
      if (token === this.askToken) {
        this.busy = false;
        if (fromPtt) this.pttUntil = 0;
      }
    }
  }

  private playPttTone(opening: boolean) {
    try {
      const ctx = this.getAudioCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(opening ? 1100 : 1400, now);
      osc.frequency.exponentialRampToValueAtTime(opening ? 1750 : 850, now + 0.075);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.18, now + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.11);
    } catch {}
  }

  private micLevelChannel: BroadcastChannel | null = null;
  private lastMicLevelBroadcast = 0;
  private broadcastMicLevel(level: number) {
    const now = performance.now();
    if (level > 0 && now - this.lastMicLevelBroadcast < 45) return;
    this.lastMicLevelBroadcast = now;
    try {
      if (!this.micLevelChannel && typeof BroadcastChannel !== "undefined") {
        this.micLevelChannel = new BroadcastChannel("mdt-mic-level");
      }
      this.micLevelChannel?.postMessage({ level });
    } catch {}
  }

  /**
   * True Walkie-Talkie Push-To-Talk:
   * Call `beginPushToTalk(snap)` on button PRESS — records until `endPushToTalk()` is called on RELEASE!
   */
  async beginPushToTalk(snap: Snapshot | null = null) {
    if (typeof window === "undefined" || this.listening) return;
    // The talk button always wins: whatever the radio was saying (or still working on) stops.
    this.askToken++;
    this.busy = false;
    this.stopSpeaking();
    this.pttUntil = Date.now() + 30000;
    for (const fn of this.pttStartHooks) {
      try {
        fn();
      } catch {}
    }
    this.listening = true;
    this.pttReleasedEarly = false;
    this.activePttSnap = snap;
    this.lastError = "";

    const driverName = this.getDriverDisplayName(snap);
    this.broadcastTeamRadio("Hablando por radio... (suelta el botón al terminar)", true, {
      speaker: "driver",
      folder: "PILOTO · PTT",
      label: "Piloto hablando",
      profile: driverName,
    });

    try {
      const selectedMicId = config.value.general.audioInputId?.trim() || "";
      const session = await startHoldMicRecording(selectedMicId, (lvl) => {
        this.broadcastMicLevel(lvl);
      });
      if (this.pttReleasedEarly) {
        await session.stop();
        this.broadcastMicLevel(0);
        this.listening = false;
        this.pttUntil = 0;
        this.broadcastTeamRadio(null, false);
        return;
      }
      this.activePttSession = session;
      this.playPttTone(true);
      if (this.pttSafetyTimer) clearTimeout(this.pttSafetyTimer);
      // Safety cap (15s max hold) so mic never stays open forever if focus is lost
      this.pttSafetyTimer = setTimeout(() => {
        void this.endPushToTalk();
      }, 15000);
    } catch (e) {
      this.broadcastMicLevel(0);
      this.listening = false;
      this.activePttSession = null;
      this.lastError = `No se pudo abrir el micrófono: ${String(e)}`;
      this.pttUntil = 0;
      this.broadcastTeamRadio(null, false);
    }
  }

  /** Stops PTT recording on button RELEASE and transcribes + answers immediately. */
  async endPushToTalk() {
    if (!this.listening) return;
    this.broadcastMicLevel(0);
    if (this.pttSafetyTimer) {
      clearTimeout(this.pttSafetyTimer);
      this.pttSafetyTimer = null;
    }
    if (!this.activePttSession) {
      // Released before getUserMedia resolved
      this.pttReleasedEarly = true;
      this.listening = false;
      this.pttUntil = 0;
      this.broadcastTeamRadio(null, false);
      return;
    }

    const session = this.activePttSession;
    const snap = this.activePttSnap;
    const driverName = this.getDriverDisplayName(snap);
    this.activePttSession = null;
    this.listening = false;
    this.playPttTone(false);

    try {
      const { wavBase64, durationMs, peak } = await session.stop();
      if (!wavBase64 || durationMs < 260) {
        this.lastError = "Mantén pulsado el botón mientras hablas y suéltalo al terminar.";
        this.broadcastTeamRadio(null, false);
        this.pttUntil = 0;
        return;
      }
      if (peak < 0.0025) {
        this.lastError = "El micrófono no captó sonido (nivel 0%). Revisa el micrófono en 'Audio y Micrófono' o desmutéalo.";
        this.broadcastTeamRadio(null, false);
        this.pttUntil = 0;
        return;
      }
      if (!isNativeTauri()) {
        this.lastError = "El reconocimiento de voz PTT offline está disponible en la app de escritorio.";
        this.broadcastTeamRadio(null, false);
        this.pttUntil = 0;
        return;
      }
      this.busy = true;
      this.busySince = Date.now();
      this.pttUntil = Date.now() + 30000;
      this.broadcastTeamRadio("Procesando transmisión del piloto...", true, {
        speaker: "driver",
        folder: "PILOTO · ENVIANDO",
        label: "Procesando voz",
        profile: driverName,
      });
      const myTurn = this.askToken;
      const transcript = await invoke<string>("listen_voice_command", {
        sttModel: config.value.general.sttModel ?? "base",
        timeoutSecs: 6,
        wavBase64,
        sttPrompt: this.sttPrompt(snap),
      });
      // Pressed again while this was being transcribed: the newer question wins.
      if (myTurn !== this.askToken) return;
      this.busy = false;
      const clean = collapseRepeats((transcript || "").trim());
      if (isWhisperHallucination(clean)) {
        // Noise or silence: Whisper "hears" YouTube endings. Say nothing rather than answer it.
        this.lastError = "No se oyó ninguna frase clara.";
        this.broadcastTeamRadio(null, false);
        this.pttUntil = 0;
        return;
      }
      if (!clean) {
        this.lastError = "No se entendió ninguna frase. Mantén pulsado el botón, habla claro y suéltalo al acabar.";
        this.broadcastTeamRadio(null, false);
        this.pttUntil = 0;
        return;
      }
      this.lastQuestion = clean;
      this.broadcastTeamRadio(clean, false, {
        speaker: "driver",
        folder: "PILOTO · RADIO",
        label: "Mensaje del piloto",
        profile: driverName,
      });
      await this.ask(clean, snap, true);
    } catch (e) {
      this.busy = false;
      this.pttUntil = 0;
      this.lastError = String(e);
      this.broadcastTeamRadio(null, false);
    }
  }

  /** Compatibility alias if called without hold/release. */
  async startVoicePushToTalk(snap: Snapshot | null = null) {
    await this.beginPushToTalk(snap);
  }

  /** Optional proactive engineer check called from the live telemetry loop. */
  // ---------------------------------------------------------------- live watchers

  private wasInPitLane: boolean | null = null;
  private lastPitReadAt = 0;
  private wet: boolean | null = null;
  private lastRainOfferAt = 0;
  private elecSaid: Partial<Record<ElecId, number>> | null = null;
  private elecPending = { key: "", since: 0 };

  /** Entering the pit lane: reads the programmed stop and how long it will take. */
  private watchPitEntry(snap: Snapshot) {
    const p = snap.player!;
    const me = snap.vehicles.find((v) => v.isPlayer);
    const inLane = p.inPits && !me?.inGarage;
    const entered = this.wasInPitLane === false && inLane && p.speed > 5;
    this.wasInPitLane = inLane;
    if (!entered || Date.now() - this.lastPitReadAt < 60_000) return;
    this.lastPitReadAt = Date.now();
    void (async () => {
      const secs = await pitMenu.estimate();
      if (!radio.allows("pitEntry", true)) return;
      const menu = await pitMenu.read().catch(() => null);
      if (!menu) return;
      const parts = describePitMenu(menu);
      radio.spoke();
      const time = secs != null && secs > 0.5 ? ` Unos ${Math.round(secs)} segundos.` : "";
      await this.speakWithRadio(`Entrando a boxes. Parada programada: ${parts.join(", ")}.${time}`, { key: "pitEntry" });
    })();
  }

  /** Rain starting or stopping: offers to move the TC two steps. */
  private watchRain(snap: Snapshot) {
    const p = snap.player!;
    const r = snap.session.weather?.raining ?? 0;
    if (this.wet == null) {
      this.wet = r > 0.3;
      return;
    }
    const startsRaining = !this.wet && r > 0.3;
    const dries = this.wet && r < 0.05;
    if (!startsRaining && !dries) return;
    this.wet = startsRaining;
    if (!radio.allows("offers", true) || p.tcMax <= 0 || Date.now() - this.lastRainOfferAt < 300_000) return;
    this.lastRainOfferAt = Date.now();
    radio.spoke();
    const delta = startsRaining ? 2 : -2;
    void this.makeOffer(
      startsRaining ? `Empieza a llover. Llevas TC ${p.tc}, ¿te lo subo a ${Math.min(p.tcMax, p.tc + 2)}?` : `Ya no llueve. Llevas TC ${p.tc}, ¿te lo bajo a ${Math.max(0, p.tc - 2)}?`,
      () => electronics.apply({ id: "tc", delta }),
    );
  }

  /** TC, map, bias… changed (from the wheel or LMU): says the new value once it has settled. */
  private watchElectronics(snap: Snapshot) {
    const p = snap.player!;
    const values: Partial<Record<ElecId, number>> = {};
    for (const d of ELEC) {
      const v = d.has(p) ? d.read(p) : null;
      if (v != null) values[d.id] = v;
    }
    const key = JSON.stringify(values);
    if (!this.elecSaid) {
      this.elecSaid = values;
      return;
    }
    const now = performance.now();
    // Brake migration moves the bias while braking: only settled values count.
    if (key !== this.elecPending.key || p.brake > 0.05) {
      this.elecPending = { key, since: now };
      return;
    }
    if (now - this.elecPending.since < 900 || key === JSON.stringify(this.elecSaid) || this.speaking) return;
    const changed = (Object.keys(values) as ElecId[]).filter((id) => values[id] !== this.elecSaid![id]);
    this.elecSaid = values;
    if (!radio.topicOn("electronics") || now < electronics.quietUntil || changed.length === 0 || changed.length > 3) return;
    const say = (id: ElecId) => {
      const v = values[id]!;
      const n = id === "bias" ? String(Math.round(v * 10) / 10).replace(".", " coma ") : String(v);
      const label = ELEC_LABELS[id];
      return `${label.charAt(0).toUpperCase()}${label.slice(1)} ${n}`;
    };
    void this.speakWithRadio(`${changed.map(say).join(", ")}.`, { key: "electronics" });
  }

  private field = new FieldTracker();
  private log = new SessionLog();
  private convMemory: ConversationMemory = {};
  /** What MDT IA reads before each question: session, topics of the last two minutes, last car named. */
  private conv = new ConversationContext();
  private pitPrep = createPitPrepSession();

  /** Interactive, step-by-step pit-stop preparation dialog with live LMU pit menu updates. */
  private async handlePitPrep(question: string, snap: Snapshot | null): Promise<string | null> {
    const cfg = config.value.aiEngineer;
    const personality = cfg?.personality ?? "wec_pro";
    const customPrompt = cfg?.customPersonalities?.[personality]?.llmPrompt;

    // "Prepara la parada" again while the assistant is open: start over (it used to take it as an
    // answer to the current step and ask the same thing again).
    const restart = isPitPrepActive(this.pitPrep) && isPitPrepRestart(question);
    if (!isPitPrepActive(this.pitPrep) || restart) {
      if (!isPitPrepStart(question)) return null;
      const live = (await api.getSnapshot().catch(() => null)) ?? snap;
      if (isNativeTauri()) {
        const menuOk = await pitMenu.read().catch(() => null);
        if (!menuOk) {
          return "No puedo acceder ahora mismo al menú de boxes de Le Mans Ultimate. Comprueba que estás en pista.";
        }
      }
      this.lastIntent = "asistente parada (inicio)";
      this.convMemory.lastTopic = "pit";
      this.convMemory.lastTopicAt = Date.now();
      return startPitPrep(this.pitPrep, live, personality, customPrompt).reply;
    }

    const live = (await api.getSnapshot().catch(() => null)) ?? snap;
    const menu = isNativeTauri() ? ((await pitMenu.read().catch(() => null)) ?? []) : [];
    const estBefore = isNativeTauri() ? await pitMenu.estimate().catch(() => null) : null;
    const res = stepPitPrep(this.pitPrep, question, menu, live, estBefore, personality, customPrompt);
    if (!res.handled) return null;

    this.lastIntent = `asistente parada (${this.pitPrep.active ? this.pitPrep.step : "fin"})`;
    this.convMemory.lastTopic = "pit";
    this.convMemory.lastTopicAt = Date.now();

    if (isNativeTauri()) {
      if (res.changes.length > 0) {
        await pitMenu.applyChanges(res.changes).catch(() => {});
      }
      if (res.applyToEnd) {
        await fuelPage.applyEnergy(live).catch(() => {});
      }
    }
    return res.reply;
  }

  private llmWarmAt = 0;
  /** On track with MDT IA: start its server ahead of the first question (loading takes seconds). */
  private warmLlm(cfg: NonNullable<typeof config.value.aiEngineer>) {
    if (cfg.brainMode !== "mdt_ia" || !isNativeTauri() || Date.now() - this.llmWarmAt < 60_000) return;
    this.llmWarmAt = Date.now();
    void invoke("llm_local_ensure", { device: cfg.llmDevice ?? "cpu" }).catch(() => {});
  }

  /** What MDT IA understood last ("gap_behind 0.97"), for the settings page. */
  lastIntent = $state("");

  /**
   * MDT IA: the small model says what was asked, the app answers it with the real numbers.
   * Unsure (low confidence) = ask again, never answer something else.
   */
  private async intentReply(question: string, snap: Snapshot | null): Promise<string> {
    const live = (await api.getSnapshot().catch(() => null)) ?? snap;
    const q = normalizeQueryText(question).replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim();
    const cfg = config.value.aiEngineer;
    const personality = cfg?.personality ?? "wec_pro";
    const customPrompt = cfg?.customPersonalities?.[personality]?.llmPrompt;
    if (!q) return answerIntent("summary", { snap: live, field: this.field, log: this.log, standing: 0, memory: this.convMemory, personality, customPrompt }) ?? "";
    const direct = answerDirectQuestion(question, { snap: live, field: this.field, log: this.log, standing: 0, question, memory: this.convMemory, personality, customPrompt });
    if (direct) {
      this.lastIntent = "consulta directa (contexto)";
      return direct;
    }
    const follow = answerFollowUp(question, { snap: live, field: this.field, log: this.log, standing: 0, question, memory: this.convMemory, personality, customPrompt });
    if (follow) {
      this.lastIntent = "seguimiento (contexto)";
      return follow;
    }
    let r: { label: string; confidence: number; ms: number };
    try {
      const device = cfg?.llmDevice ?? "cpu";
      // The conversation card goes with the question; the app sends it to the model only once the
      // installed model was trained with it (MODEL_READS_CONTEXT in llm_local.rs).
      r = await invoke("intent_classify", { question: q, device, context: this.conv.text(live?.session?.kind, q) });
    } catch (e) {
      this.lastError = `MDT IA no disponible (${String(e)}). Usando frases programadas.`;
      return this.generateLocalBrief(live, question);
    }
    this.lastIntent = `${r.label} · ${Math.round(r.confidence * 100)}% · ${r.ms} ms`;
    // "¿Cuántas vueltas?" with nothing talked about before: the laps left. Round 6 learnt it as a
    // follow-up and asks again when the card is empty (with a topic it decides, e.g. fuel laps).
    const bare = bareQuestionIntent(q, this.conv.hasTopics());
    if (bare && (r.label === "unknown" || r.confidence < INTENT_MIN_CONFIDENCE)) {
      r = { label: bare, confidence: 1, ms: r.ms };
      this.lastIntent = `${bare} · pregunta suelta · ${r.ms} ms`;
    }
    if (r.confidence < INTENT_MIN_CONFIDENCE) return radioAck("repeat_ask", personality, customPrompt);
    const label = r.label;
    if (label === "repeat") return this.radioAndRepeat("repite") ?? this.lastAnswer;
    if (label === "thanks") return radioAck("thanks", personality, customPrompt);
    if (label === "corners") {
      // Straight to the lap coach (no phrase matching in between).
      const report = await invoke<CoachReport | null>("lap_coach", { freshOnly: false }).catch(() => null);
      return report ? coachText(report, true) : "Aún no tengo dos vueltas limpias aquí con este coche para comparar.";
    }
    if (label === "pit_plan") return (await this.executePitVoiceCommand("que tengo en la parada", live)) ?? "No puedo leer la parada.";
    // Setup (round 7): what the rules missed but the model understood.
    if (label === "setup_advice") return (await this.refreshSetupReport()).reply;
    if (label === "setup_compare") return this.compareSetupChange();
    if (label === "setup_feel") {
      return (
        (await this.adviseFeeling(question)) ??
        "Cuéntame qué notas: si no gira, si se va de atrás, si rebota o si va inestable al frenar, y en qué parte de la curva."
      );
    }
    const standing = label.startsWith("pit") || label.startsWith("stops")
      ? ((await Promise.race([pitMenu.estimate().catch(() => null), new Promise<null>((res) => setTimeout(() => res(null), 400))])) ?? 0)
      : 0;
    return answerIntent(label, { snap: live, field: this.field, log: this.log, standing, question, given: this.givenPenalties, memory: this.convMemory, personality, customPrompt }) ?? radioAck("unknown", personality, customPrompt);
  }

  /** The session sheet for the language model, with the stop as programmed in LMU's pit menu. */
  private async sessionSheet(snap: Snapshot | null): Promise<string> {
    // The pit menu is read over LMU's local API: never let it hold the answer up.
    const within = <T,>(p: Promise<T>, ms: number) =>
      Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
    const [standing, menu] = await Promise.all([within(pitMenu.estimate(), 400), within(pitMenu.read(), 400)]);
    const pitPlan = menu ? describePitMenu(menu).join(", ") : undefined;
    return buildSessionSheet(snap, this.field, this.log, { standing: standing ?? 0, pitPlan });
  }
  private rivalInLane = new Map<number, boolean>();
  private coach = { lap: -1, active: false, said: 0 };
  private damageSeen = 0;
  private penalties = { count: -1, lap: -1 };
  private coachLap = { laps: -1, lastSaid: -10, lapId: -1 };

  /** After each lap: where it lost most against the best lap, if it is worth saying. */
  private watchCoach(snap: Snapshot) {
    const me = snap.vehicles.find((v) => v.isPlayer);
    if (!me || me.totalLaps === this.coachLap.laps) return;
    const first = this.coachLap.laps < 0;
    this.coachLap.laps = me.totalLaps;
    // Every 3 laps at most, and not always: a coach that talks every lap becomes noise.
    if (first || !radio.topicOn("coach") || me.totalLaps - this.coachLap.lastSaid < 3 || Math.random() < 0.3) return;
    // The lap reaches the database a moment after the line.
    setTimeout(async () => {
      const r = await invoke<CoachReport | null>("lap_coach", { freshOnly: true }).catch(() => null);
      if (!r || r.lapId === this.coachLap.lapId) return;
      this.coachLap.lapId = r.lapId;
      // Only clean laps close to the best, with a clear loss: a messy lap teaches nothing.
      if (!r.worst || r.worst.loss < 0.15 || r.lapTime - r.bestTime > 2.5) return;
      if (!radio.allows("coach")) return;
      this.coachLap.lastSaid = me.totalLaps;
      radio.spoke();
      void this.speakWithRadio(coachText(r, false), { priority: 3, key: "coach" });
    }, 1500);
  }

  /** Says `text` if `topic` may talk now (urgent ones skip the gap between messages). */
  private say(topic: RadioTopic, text: string, urgent = false) {
    if (!radio.allows(topic, urgent) || this.busy) return;
    radio.spoke();
    void this.speakWithRadio(this.withName(text), { mood: moodOfTopic(topic), priority: priorityOfTopic(topic, urgent), key: topic });
  }

  private gameDriverName = "";

  /** Now and then the engineer calls the driver by name, like a person on the radio. */
  private withName(text: string): string {
    const sp = config.value.spotter;
    const name = driverCallName(sp?.driverName, config.value.general.myCard?.name, this.gameDriverName);
    const freq = Math.max(0, Math.min(1, sp?.driverNameFrequency ?? 0.15));
    if (!name || !text || Math.random() > freq * 0.5 || text.includes(name)) return text;
    const t = text.trim();
    // No comma next to the name: the voice pauses at commas and "Miguel... nos han" sounds robotic.
    // "Miguel nos han sancionado..." / "...cúmplela en las próximas vueltas Miguel."
    const head = /^(P\d|TC|ABS|FCY|ERS|[A-Z]{2,}\b)/.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1);
    const first = t.split(/[.!?]/)[0];
    return Math.random() < 0.6 || first.length > 60 ? `${name} ${head}` : t.replace(/^([^.!?]+)([.!?])/, `$1 ${name}$2`);
  }

  /** The cars just ahead and behind in class going into the pits: undercut / overcut calls. */
  private watchRivals(snap: Snapshot) {
    const me = snap.vehicles.find((v) => v.isPlayer);
    if (!me || snap.session.kind !== "race") return;
    for (const v of snap.vehicles) {
      if (v.isPlayer || v.class !== me.class) continue;
      const inLane = v.inPits && !v.inGarage;
      const was = this.rivalInLane.get(v.id);
      this.rivalInLane.set(v.id, inLane);
      if (was !== false || !inLane) continue;
      if (v.classPlace === me.classPlace - 1) {
        this.say("rivals", `${v.driver}, el de delante, entra a boxes. Aprieta estas vueltas para el overcut.`);
      } else if (v.classPlace === me.classPlace + 1) {
        this.say("rivals", `${v.driver}, el de detrás, entra a boxes. Ojo con el undercut: si quieres cubrirlo, para en la próxima.`);
      }
    }
  }

  /** Close to reaching the end without one more stop: the energy per lap to make it, and how it goes. */
  private watchEnergyCoach(snap: Snapshot) {
    const me = snap.vehicles.find((v) => v.isPlayer);
    if (!me || me.totalLaps === this.coach.lap) return;
    const first = this.coach.lap < 0;
    this.coach.lap = me.totalLaps;
    if (first) return;
    const c = energyCoach(snap);
    const st = snap.strategy;
    if (!c) {
      if (this.coach.active && st.lapsOfVe >= st.lapsRemaining) this.say("energyCoach", "Ya llegas con la energía. Puedes atacar.");
      this.coach.active = false;
      return;
    }
    if (!this.coach.active) {
      this.coach = { lap: me.totalLaps, active: true, said: me.totalLaps };
      this.say("energyCoach", `Para llegar sin parar, gasta ${pctText(c.target)} por vuelta, un ${Math.round(c.saving * 100)} por ciento menos. Levanta antes en las frenadas largas.`);
      return;
    }
    const last = st.veLastLap;
    if (last > c.target * 1.03) {
      this.say("energyCoach", `Vuelta en ${pctText(last)}, el objetivo es ${pctText(c.target)}. Ahorra un poco más.`);
    } else if (me.totalLaps - this.coach.said >= 3) {
      this.coach.said = me.totalLaps;
      this.say("energyCoach", `Vas bien de energía: ${pctText(last)} por vuelta.`);
    }
  }

  /** New damage: offers to add the repair to the stop. */
  private watchDamage(snap: Snapshot) {
    const d = snap.player!.damage;
    const level = d ? Math.max(d.aero, ...d.suspension) : 0;
    if (level < this.damageSeen) this.damageSeen = level; // repaired
    if (level < this.damageSeen + 0.08) return;
    this.damageSeen = level;
    if (!radio.allows("damage", true)) return;
    radio.spoke();
    const where = d && d.aero >= Math.max(...d.suspension) ? "en la aerodinámica" : "en la suspensión";
    void this.makeOffer(`Tienes daños ${where}. ¿Añado la reparación a la parada?`, async () => {
      const menu = await pitMenu.read().catch(() => null);
      if (!menu) return "No puedo acceder al menú de boxes ahora mismo.";
      const plan = parsePitCommand("repara los daños", menu);
      if (!plan?.changes.length) return plan?.problems.length ? `No puedo: ${plan.problems.join(" y ")}.` : "El menú de boxes no ofrece reparar ahora mismo.";
      await pitMenu.applyChanges(plan.changes);
      return "Hecho, reparación añadida a la parada.";
    });
  }

  private rollingStart = new StartCountdown(false);
  private rollingCalled = "";

  /** Rolling starts have no lights: a heads-up some ten seconds before green. */
  private watchRollingStart(snap: Snapshot) {
    const t = this.rollingStart.update(snap);
    const key = `${snap.session.track}|${snap.session.code}`;
    if (t == null || t > 11 || this.rollingCalled === key) return;
    this.rollingCalled = key;
    this.say("session", pickOne([
      "Atento, el líder llega a la línea. Verde en diez segundos.",
      "Prepárate, verde en unos diez segundos.",
      "Se acerca la salida. Diez segundos, marcha correcta y atento al de delante.",
      "Última curva de la formación. Verde en nada, prepárate.",
    ]), true);
  }

  private rcSeen = 0;
  private liftCalledAt = 0;
  /** Penalties race control gave this session (for "¿de qué es la sanción?"). */
  private givenPenalties: { kind: string; seconds: number; reason: string }[] = [];
  private givenSession = "";
  private rcPenaltySaidAt = 0;
  /** Last track limits warning said (one cut reaches us up to three ways: say it once). */
  private tlWarnSaidAt = 0;
  /** When "one more and it is a penalty" was last said, by the engineer or the spotter. */
  tlLastCallAt = 0;

  /**
   * LMU's race control for the player, as the game shows it on screen: places to give back after
   * passing off track, time gained cutting, the last track limits warning, and penalties.
   */
  private watchRaceControl(snap: Snapshot) {
    const session = `${snap.session.track}|${snap.session.code}`;
    if (session !== this.givenSession) {
      this.givenSession = session;
      this.givenPenalties = [];
    }
    const list = snap.raceControl ?? [];
    for (const m of list) {
      if (m.seq <= this.rcSeen) continue;
      this.rcSeen = m.seq;
      if (m.kind === "giveBackPlaces") {
        const n = Math.round(m.value);
        const places = n === 1 ? "la posición" : `las ${n} posiciones`;
        this.say("penalty", pickOne([
          `Has ganado ${n === 1 ? "una posición" : `${n} posiciones`} fuera de pista. Devuelve ${places} o te sancionan.`,
          `Ojo, adelantamiento por fuera. Devuelve ${places} ya.`,
          `Dirección de carrera te va a sancionar si no devuelves ${places}. Déjalos pasar.`,
        ]), true);
      } else if (m.kind === "tlState" && m.value > 0.12) {
        // LMU is still evaluating and you kept the advantage: lift now and it ends green.
        if (Date.now() - this.liftCalledAt < 8000) continue;
        this.liftCalledAt = Date.now();
        this.say("penalty", pickOne(["Levanta, levanta.", "Suelta gas un momento, que te avisan.", "Levanta ahora y no te cuentan el corte."]), true);
      } else if (m.kind === "trackLimitsWarning") {
        // LMU sends one of these for every warning, not only the last: say the real margin.
        if (Date.now() - this.tlWarnSaidAt < 8000) continue;
        this.tlWarnSaidAt = Date.now();
        const margin = trackLimitsMargin(snap.player);
        if (isLastTrackLimitsWarning(margin)) {
          if (Date.now() - this.tlLastCallAt < 30_000) continue;
          this.tlLastCallAt = Date.now();
        }
        this.say("penalty", trackLimitsWarningPhrase(margin), true);
      } else if (m.kind === "penalty") {
        this.rcPenaltySaidAt = Date.now();
        this.givenPenalties.push({ kind: m.detail, seconds: m.value, reason: m.reason });
        const why = m.reason ? ` por ${penaltyReasonEs(m.reason)}` : "";
        const serve = m.detail === "timePenalty" ? "Se suma a tu tiempo final." : "Hay que cumplirla.";
        this.say("penalty", `${pickOne(["Sanción:", "Nos han sancionado:", "Dirección de carrera:"])} ${penaltyKindEs(m.detail, m.value)}${why}. ${serve}`, true);
      }
    }
  }

  private penaltyAnnounceTimer: ReturnType<typeof setTimeout> | null = null;

  /** A new penalty, a reminder every lap until it is served, and when it is. */
  private watchPenalties(snap: Snapshot) {
    const me = snap.vehicles.find((v) => v.isPlayer);
    if (!me) return;
    const count = me.numPenalties;
    if (this.penalties.count < 0) {
      this.penalties = { count, lap: me.totalLaps };
      return;
    }
    if (count > this.penalties.count) {
      const announce = (vehicle: typeof me) => {
        const pen = vehicle.penalties[vehicle.penalties.length - 1] ?? vehicle.penalties[0];
        // Already said from race control a moment ago (same penalty, more detail there).
        if (Date.now() - this.rcPenaltySaidAt < 15_000) return;
        const what = pen ? penaltyKindEs(pen.kind, pen.seconds) : "una sanción";
        const why = pen?.reason ? ` por ${penaltyReasonEs(pen.reason)}` : "";
        const serve =
          pen?.kind === "timePenalty"
            ? "Se suma a tu tiempo final, no hay que entrar."
            : "Cúmplela en boxes en las próximas vueltas.";
        this.say("penalty", `${pickOne(["Nos han sancionado:", "Sanción:", "Dirección de carrera:"])} ${what}${why}. ${serve}`, true);
      };

      const penNow = me.penalties[me.penalties.length - 1];
      if (this.penaltyAnnounceTimer) {
        clearTimeout(this.penaltyAnnounceTimer);
        this.penaltyAnnounceTimer = null;
      }
      if (penNow) {
        announce(me);
      } else {
        // Give LMU's trace log ~650 ms to flush the exact penalty kind & reason before speaking.
        this.penaltyAnnounceTimer = setTimeout(() => {
          this.penaltyAnnounceTimer = null;
          void api.getSnapshot().then((fresh) => {
            const freshMe = fresh?.vehicles.find((v) => v.isPlayer);
            if (freshMe && freshMe.numPenalties > 0) announce(freshMe);
          }).catch(() => announce(me));
        }, 650);
      }
      this.penalties = { count, lap: me.totalLaps };
      return;
    } else if (count < this.penalties.count) {
      if (this.penaltyAnnounceTimer) {
        clearTimeout(this.penaltyAnnounceTimer);
        this.penaltyAnnounceTimer = null;
      }
      if (count === 0) {
        this.say("penalty", "Sanción cumplida.", true);
      } else {
        const serveable = me.penalties.filter((p) => p.kind !== "timePenalty");
        if (serveable.length > 0) {
          const next = serveable[0];
          const why = next.reason ? ` por ${penaltyReasonEs(next.reason)}` : "";
          this.say("penalty", `Sanción cumplida. Todavía te queda ${penaltyKindEs(next.kind, next.seconds)}${why}.`, true);
        } else {
          this.say("penalty", "Sanción cumplida.", true);
        }
      }
    } else if (count > 0 && me.totalLaps !== this.penalties.lap) {
      // Do not remind about post-race time penalties that cannot be served in the pits.
      const serveable = me.penalties.filter((p) => p.kind !== "timePenalty");
      if (me.penalties.length > 0 && serveable.length === 0) {
        this.penalties = { count, lap: me.totalLaps };
        return;
      }
      const next = serveable[0] ?? me.penalties[0];
      if (next) {
        const why = next.reason ? ` por ${penaltyReasonEs(next.reason)}` : "";
        const extra = serveable.length > 1 ? ` y ${serveable.length - 1} más` : "";
        this.say("penalty", `Recuerda: tienes ${penaltyKindEs(next.kind, next.seconds)} pendiente${why}${extra}.`, true);
      } else {
        this.say("penalty", `Recuerda: tienes ${count === 1 ? "una sanción pendiente" : `${count} sanciones pendientes`}.`, true);
      }
    }
    this.penalties = { count, lap: me.totalLaps };
  }

  onTelemetry(snap: Snapshot | null) {
    // Radio settings of the session being driven (Ajustes → Radio → «Ajustes para»).
    radio.setSessionKind(snap?.connected ? snap.session?.kind : null);
    const cfg = config.value.aiEngineer;
    if (cfg?.enabled && snap?.player && snap.inRealtime && snap.source === "lmu") {
      // A new session (or the same one restarted) starts an empty conversation card.
      this.conv.updateSession(snap.session.track, snap.session.kind, snap.session.currentEt);
      this.field.update(snap);
      this.log.update(snap);
      this.warmLlm(cfg);
      this.watchPitEntry(snap);
      this.watchRain(snap);
      this.watchElectronics(snap);
      this.watchRivals(snap);
      this.watchEnergyCoach(snap);
      this.watchDamage(snap);
      this.watchPenalties(snap);
      this.feedSetup(snap);
      this.watchRaceControl(snap);
      const meName = snap.vehicles.find((v) => v.isPlayer)?.driver;
      if (meName) this.gameDriverName = meName;
      this.watchRollingStart(snap);
      this.watchCoach(snap);
    }
    if (!cfg?.enabled || !cfg.proactiveEnabled || !snap?.player || !snap.inRealtime) return;
    const p = snap.player;
    if (p.inPits || p.speed < 20 || this.busy || this.speaking) return;
    if (config.value.spotter?.quietInFastCorners && (Math.abs(p.gLat ?? 0) > 1.2 || p.brake > 0.65)) return;

    const every = Math.max(1, cfg.proactiveEveryLaps || 3);
    if (p.lapNumber > 0 && p.lapNumber !== this.lastProactiveLap && p.lapNumber % every === 0) {
      const now = Date.now();
      if (now - this.lastProactiveAt > 45000 && radio.allows("brief")) {
        radio.spoke();
        this.lastProactiveLap = p.lapNumber;
        this.lastProactiveAt = now;
        void this.ask("", snap);
      }
    }
  }
}

export const aiEngineer = new AiEngineerEngine();

// Dev only: a hot update of this module would start a second copy next to the old one (two
// engineers or spotters talking at once, listeners twice): reload the page instead.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
