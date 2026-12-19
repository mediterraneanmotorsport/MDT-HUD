import { displayName } from "./baseVoices";
import { radio, topicOfSpotterCall } from "./radioPolicy.svelte";
import { moodOfSpotterCall } from "./voiceExpressions";
import { radioPriorityOfCall } from "./radioQueue";
import { CLEAR_CALL, clearOutcome, DuelMemory, tenthsText, trackGap } from "./raceSituation";
import { emit, listen } from "@tauri-apps/api/event";
import { aiEngineer, radioOutcome } from "./aiEngineer.svelte";
import { TYRE_COLD_BELOW, TYRE_HOT_FROM } from "./tyreWindow";
import { applyOutputSink } from "./audioDevices.svelte";
import { config } from "./config.svelte";
import { api, isNativeTauri } from "./api";
import { invoke } from "@tauri-apps/api/core";
import { driverCallName, pickSpotterPhrase, type SpotterEventContext } from "./spotterPhrases";
import {
  classifyLap1Start,
  classifyPositionChange,
  detectFasterClassTrain,
  detectSlowerClassAhead,
  evaluatePitWindowPreAlert,
  evaluateRaceFinishState,
  evaluateRainTyreStrategy,
  evaluateTyreWearBalance,
  isLastTrackLimitsWarning,
  isPrivateQualifying,
  needsFuelOrEnergySave,
  relevantYellowFlag,
  trackLimitsMargin,
} from "./spotterFilters";
import type { Snapshot } from "./types";

export type SpotterPriority = 1 | 2 | 3 | 4 | 5;

export interface SpotterEventDef {
  folder: string;
  label: string;
  priority: SpotterPriority;
  cooldownMs: number;
  category: "traffic" | "flags" | "strategy" | "car" | "session" | "encouragement";
  ttsDefault: string;
}

export const SPOTTER_EVENTS: SpotterEventDef[] = [
  // PRIORIDAD 1: Tráfico en paralelo (Inmediato e interrumpible)
  { folder: "Coche Izquierda", label: "Coche a la izquierda", priority: 1, cooldownMs: 2500, category: "traffic", ttsDefault: "Coche a la izquierda" },
  { folder: "Coche Derecha", label: "Coche a la derecha", priority: 1, cooldownMs: 2500, category: "traffic", ttsDefault: "Coche a la derecha" },
  { folder: "Tres en Paralelo", label: "Tres en paralelo", priority: 1, cooldownMs: 2500, category: "traffic", ttsDefault: "Cuidado, tres en paralelo" },
  { folder: "Libre", label: "Pista libre (costados despejados)", priority: 1, cooldownMs: 1800, category: "traffic", ttsDefault: "Libre" },
  { folder: "Libre Detras", label: "Libre: el coche se queda detrás", priority: 1, cooldownMs: 1800, category: "traffic", ttsDefault: "Libre, se queda detrás." },
  { folder: "Libre Adelantado", label: "Libre: lo has adelantado", priority: 1, cooldownMs: 1800, category: "traffic", ttsDefault: "Libre, ya lo has pasado." },
  { folder: "Libre Te Pasa", label: "Libre: te ha adelantado", priority: 1, cooldownMs: 1800, category: "traffic", ttsDefault: "Libre, se ha ido delante." },

  // PRIORIDAD 2: Banderas, Salida y Seguridad
  { folder: "Salida Carrera", label: "Salida de carrera (Semáforo verde)", priority: 2, cooldownMs: 40000, category: "flags", ttsDefault: "¡Luces fuera, estamos en carrera! Cuidado en la primera curva, todos juntos." },
  { folder: "Full Course Yellow", label: "Full Course Yellow (FCY)", priority: 2, cooldownMs: 18000, category: "flags", ttsDefault: "Atención, Full Course Yellow en pista" },
  { folder: "Bandera Amarilla", label: "Bandera amarilla", priority: 2, cooldownMs: 14000, category: "flags", ttsDefault: "Atención, bandera amarilla" },
  { folder: "Bandera Azul", label: "Bandera azul", priority: 2, cooldownMs: 16000, category: "flags", ttsDefault: "Bandera azul, coche rápido detrás" },
  { folder: "Bandera Negra", label: "Bandera negra / Penalización", priority: 2, cooldownMs: 25000, category: "flags", ttsDefault: "Atención, tenemos una penalización" },
  { folder: "Vuelta Cancelada", label: "Vuelta anulada (Límites de pista)", priority: 2, cooldownMs: 15000, category: "flags", ttsDefault: "Vuelta anulada por límites de pista. Enfría gomas y prepara la siguiente." },
  { folder: "Bandera Verde", label: "Bandera verde", priority: 2, cooldownMs: 10000, category: "flags", ttsDefault: "Bandera verde, pista libre" },
  { folder: "Lluvia Inminente", label: "Comienzo de lluvia", priority: 2, cooldownMs: 35000, category: "flags", ttsDefault: "Atención, están cayendo las primeras gotas en pista. Precaución, la superficie resbala." },

  // PRIORIDAD 3: Estrategia, Boxes y Combustible
  { folder: "Box Esta Vuelta", label: "Box en esta vuelta (<1.2 vueltas)", priority: 3, cooldownMs: 35000, category: "strategy", ttsDefault: "Box en esta vuelta, combustible crítico" },
  { folder: "Combustible Bajo", label: "Combustible bajo (<2.5 vueltas)", priority: 3, cooldownMs: 45000, category: "strategy", ttsDefault: "Atención, quedan dos vueltas de combustible" },
  { folder: "Entrada Boxes", label: "Entrada a calle de boxes", priority: 3, cooldownMs: 15000, category: "strategy", ttsDefault: "Entrando a calle de boxes, vigila la velocidad" },
  { folder: "Salida Boxes", label: "Salida de boxes a pista", priority: 3, cooldownMs: 15000, category: "strategy", ttsDefault: "Saliendo de boxes, cuidado con la línea blanca" },
  { folder: "Salida Pit Lane", label: "Salida del pit lane (Línea de boxes)", priority: 3, cooldownMs: 15000, category: "strategy", ttsDefault: "Fin de pit lane, limitador fuera. Gas a fondo, a por ellos." },
  { folder: "Parada Exitosa", label: "Salida de parada limpia", priority: 3, cooldownMs: 35000, category: "strategy", ttsDefault: "Buena parada de boxes. Ruedas nuevas y depósito listo, a por ellos." },
  { folder: "Limitador Pit", label: "Limitador de boxes activado", priority: 3, cooldownMs: 15000, category: "strategy", ttsDefault: "Limitador activado" },
  { folder: "Pista Secandose", label: "Pista secándose", priority: 3, cooldownMs: 45000, category: "strategy", ttsDefault: "La lluvia ha cesado y la pista empieza a secarse, cuida neumáticos o prepara slicks." },

  // PRIORIDAD 4: Estado del Coche y Daños
  { folder: "Daños Coche", label: "Daños en el coche / Motor", priority: 4, cooldownMs: 30000, category: "car", ttsDefault: "Atención, hemos sufrido daños en el coche" },
  { folder: "Abandono DNF", label: "Abandono / DNF", priority: 4, cooldownMs: 60000, category: "car", ttsDefault: "Una lástima, tenemos daños graves y debemos retirar el coche. Apaga el motor con seguridad." },
  { folder: "Neumaticos Frios", label: "Neumáticos fríos", priority: 4, cooldownMs: 45000, category: "car", ttsDefault: "Cuidado con los neumáticos fríos" },
  { folder: "Neumaticos Calientes", label: "Neumáticos sobrecalentados", priority: 4, cooldownMs: 45000, category: "car", ttsDefault: "Cuidado, neumáticos sobrecalentados" },

  // PRIORIDAD 4: Lucha y Presión en pista
  { folder: "Trafico Salida Boxes", label: "Tráfico en recta al salir de boxes", priority: 2, cooldownMs: 18000, category: "traffic", ttsDefault: "¡Atención! Tráfico rápido en recta de meta, cede el paso al incorporarte." },
  { folder: "Coche Delante Cerca", label: "Rival delante a tiro (< 0.8s)", priority: 4, cooldownMs: 30000, category: "traffic", ttsDefault: "Tienes al coche de delante a tiro de rebufo, presiónale, cometerá un error." },
  { folder: "Presion Detras", label: "Presión por detrás (< 0.6s)", priority: 4, cooldownMs: 25000, category: "traffic", ttsDefault: "Tienes a un rival pegado detrás a pocas décimas, defiende el interior." },
  { folder: "Trafico Delante", label: "Tráfico de otra categoría / Doblados", priority: 4, cooldownMs: 25000, category: "traffic", ttsDefault: "Tráfico de otra categoría delante, busca una salida limpia sin comprometer tu trazada." },

  // PRIORIDAD 5: Ritmo, Adelantamientos y Momentos de Carrera
  { folder: "Salida a Pista", label: "Coche sale a pista (Inicio de tanda)", priority: 3, cooldownMs: 30000, category: "session", ttsDefault: "Radio check, te recibo alto y claro. Coche en pista, calienta neumáticos y frenos con calma." },
  { folder: "Sector Verde", label: "Sector verde (Mejora personal)", priority: 4, cooldownMs: 6000, category: "session", ttsDefault: "Sector {sector} en verde, mejorando tu marca personal." },
  { folder: "Sector Purpura", label: "Sector púrpura (Récord de sesión)", priority: 4, cooldownMs: 6000, category: "session", ttsDefault: "¡Sector {sector} en púrpura! El más rápido de la sesión." },
  { folder: "Posicion Ganada", label: "Posición ganada (Adelantamiento)", priority: 5, cooldownMs: 12000, category: "session", ttsDefault: "¡Enhorabuena! Gran adelantamiento, estás en P{place}. Ahora abre hueco y marca tu ritmo." },
  { folder: "Ganadas Incidente", label: "Posiciones ganadas (Incidente / Múltiples)", priority: 5, cooldownMs: 12000, category: "session", ttsDefault: "Bien sorteado el lío delante, ganas {gained} posiciones y subes a P{place}." },
  { folder: "Posicion Perdida", label: "Posición perdida (Duelo en pista)", priority: 5, cooldownMs: 12000, category: "session", ttsDefault: "Hemos perdido la posición, estás en P{place}. Ánimo, cabeza fría, mantén el ritmo y se la devuelves." },
  { folder: "Perdidas Por Fallo", label: "Posiciones perdidas (Fallo / Múltiples)", priority: 5, cooldownMs: 12000, category: "encouragement", ttsDefault: "Hemos perdido {lost} posiciones por ese fallo, estás en P{place}. Respira, borrón y cuenta nueva." },
  { folder: "Lider Carrera", label: "Líder de carrera (P1 en pista)", priority: 5, cooldownMs: 30000, category: "session", ttsDefault: "P1. Eres el líder de la carrera, gestiona el ritmo y cuida gomas." },
  { folder: "Mejor Vuelta", label: "Mejor vuelta personal", priority: 5, cooldownMs: 15000, category: "session", ttsDefault: "Gran vuelta, mejor tiempo personal" },
  { folder: "Mitad Carrera", label: "Ecuador de carrera (50%)", priority: 5, cooldownMs: 60000, category: "session", ttsDefault: "Mitad de carrera completada. El ritmo es bueno, mantén la consistencia." },
  { folder: "Ultima Vuelta", label: "Última vuelta", priority: 5, cooldownMs: 60000, category: "session", ttsDefault: "Última vuelta de carrera, dalo todo." },

  // PRIORIDAD 5: Final de Carrera según Resultado
  { folder: "Victoria", label: "Final: Victoria (P1 Ganador)", priority: 5, cooldownMs: 60000, category: "session", ttsDefault: "¡Siii! ¡Victoria! ¡P1! ¡Qué carrerón te has marcado, increíble trabajo de todo el equipo!" },
  { folder: "Podio", label: "Final: Podio (P2 o P3)", priority: 5, cooldownMs: 60000, category: "session", ttsDefault: "¡Bandera a cuadros! ¡Estamos en el podio, P{place}! Gran carrera y valiosos puntos, fantástico trabajo." },
  { folder: "Top 10", label: "Final: En los puntos (P4 - P10)", priority: 5, cooldownMs: 60000, category: "session", ttsDefault: "Bandera a cuadros. Terminamos en P{place}. Carrera sólida con buenos puntos para el equipo. Buen esfuerzo." },
  { folder: "Final Dificil", label: "Final: Carrera difícil (> P10 o daños)", priority: 5, cooldownMs: 60000, category: "session", ttsDefault: "Bandera a cuadros. Día complicado hoy en pista. Trae el coche a boxes, analizaremos los datos para la próxima." },
  { folder: "Final Carrera", label: "Final: Bandera a cuadros estándar", priority: 5, cooldownMs: 60000, category: "session", ttsDefault: "Bandera a cuadros, final de carrera" },
  { folder: "Final Remontada", label: "Final: Enhorabuena / Remontada", priority: 5, cooldownMs: 60000, category: "session", ttsDefault: "Enhorabuena, gran remontada de {gained} posiciones hasta P{place}." },
  { folder: "Final Pesimista", label: "Final: Pesimista (Posiciones perdidas)", priority: 5, cooldownMs: 60000, category: "session", ttsDefault: "Bandera a cuadros en P{place}, hemos perdido {lost} posiciones hoy." },

  // EVENTOS PRO DE INGENIERO IA (Telemetría avanzada en vivo)
  { folder: "Frenos Calientes", label: "Frenos sobrecalentados (>780°C mantenidos)", priority: 3, cooldownMs: 45000, category: "car", ttsDefault: "Atención, discos de freno a {temp} grados, refrigera en recta." },
  { folder: "Desgaste Neumaticos", label: "Desgaste crítico de neumático (<35%)", priority: 3, cooldownMs: 60000, category: "car", ttsDefault: "Aviso de desgaste: la {wheel} baja al {wear} por ciento." },
  { folder: "Aviso Limites Pista", label: "Alerta de límites de pista (cerca de sanción)", priority: 2, cooldownMs: 35000, category: "flags", ttsDefault: "Cuidado con los límites de pista, un aviso más y nos cae penalización." },
  { folder: "Energia Virtual Baja", label: "Energía Virtual (VE) baja (<18%)", priority: 3, cooldownMs: 50000, category: "strategy", ttsDefault: "Energía virtual baja, quedan {laps} vueltas de margen." },
  { folder: "Rival Boxes", label: "Rival de delante entra a boxes (Overcut)", priority: 3, cooldownMs: 35000, category: "strategy", ttsDefault: "{driver} acaba de entrar a boxes. Pista limpia, empuja para el overcut." },
  { folder: "Tiempo Restante", label: "Hito de tiempo restante en carrera (15 / 10 / 5 / 2 min)", priority: 4, cooldownMs: 50000, category: "session", ttsDefault: "Quedan {mins} minutos de carrera, mantén el ritmo." },
  // PRÁCTICA Y CLASIFICACIÓN: el ingeniero acompaña la sesión, no solo la carrera
  { folder: "Practica Tiempo Restante", label: "Práctica: quedan 10 / 5 / 2 min (prepara la clasificación)", priority: 4, cooldownMs: 50000, category: "session", ttsDefault: "Quedan {mins} minutos de práctica. Luego viene la clasificación: tráeme el coche entero." },
  { folder: "Practica Fin", label: "Práctica: se acaba el tiempo", priority: 4, cooldownMs: 600000, category: "session", ttsDefault: "Se acabó la práctica. Tráelo con calma, que lo queremos perfecto para la clasificación." },
  { folder: "Qualy Salida", label: "Clasificación: sales de boxes", priority: 3, cooldownMs: 30000, category: "encouragement", ttsDefault: "Vamos allá. Rápidos, pero estables. Calienta bien las gomas en la vuelta de salida." },
  { folder: "Qualy Vuelta Lanzada", label: "Clasificación: empieza la vuelta lanzada", priority: 3, cooldownMs: 60000, category: "encouragement", ttsDefault: "Vuelta lanzada. A por ella." },
  { folder: "Qualy Vuelta Buena", label: "Clasificación: vuelta rápida en marcha (último sector)", priority: 3, cooldownMs: 60000, category: "encouragement", ttsDefault: "Lo estás haciendo fenomenal. Tráela a casa." },
  { folder: "Qualy Tiempo Restante", label: "Clasificación: quedan 10 / 5 / 2 min", priority: 4, cooldownMs: 50000, category: "session", ttsDefault: "Quedan {mins} minutos de clasificación. Cabeza fría, cada vuelta cuenta." },
  { folder: "Qualy Ultima Vuelta", label: "Clasificación: se acaba el reloj, última vuelta", priority: 2, cooldownMs: 600000, category: "session", ttsDefault: "Se acaba el reloj: esta es la última. Dalo todo." },
  { folder: "Qualy Fin", label: "Clasificación: posición final", priority: 4, cooldownMs: 600000, category: "session", ttsDefault: "Fin de la clasificación: sales P{place} de tu clase. Buen trabajo." },
  { folder: "Motor Caliente", label: "Motor sobrecalentado", priority: 3, cooldownMs: 45000, category: "car", ttsDefault: "Temperatura de motor elevada, sal del rebufo para refrigerar." },
  { folder: "Resumen Vuelta", label: "Resumen periódico de ritmo y gap", priority: 5, cooldownMs: 60000, category: "session", ttsDefault: "Buen ritmo. Vas P{place}, {driver} delante a {gap} segundos." },
  { folder: "Bloqueo Repetido", label: "Coaching: bloqueo repetido + ajuste de Brake Bias", priority: 3, cooldownMs: 55000, category: "car", ttsDefault: "Segundo bloqueo seguido. {advice} para estabilizar la frenada." },
  { folder: "Lift And Coast", label: "Coaching: Lift & Coast automático para ahorrar parada", priority: 3, cooldownMs: 90000, category: "strategy", ttsDefault: "Haz lift and coast en las rectas largas, ahorrando {laps} vueltas evitas una parada extra." },
  { folder: "Gomas en Ventana", label: "Neumáticos en ventana óptima de temperatura", priority: 4, cooldownMs: 90000, category: "car", ttsDefault: "Gomas en ventana óptima, ya tienes grip para empujar." },
  { folder: "Caza Rival", label: "Predicción de caza (recortando al coche de delante)", priority: 4, cooldownMs: 55000, category: "strategy", ttsDefault: "Le estás recortando {delta} por vuelta a {driver}. En {laps} estás encima." },
  { folder: "Defensa Rival", label: "Predicción de defensa (rival detrás recortando)", priority: 4, cooldownMs: 55000, category: "strategy", ttsDefault: "Atención, {driver} viene {delta} más rápido por vuelta. En {laps} estará encima, prepara defensa." },

  // MENSAJES DE ÁNIMO CONTEXTUALES (Psicología y motivación en carrera)
  { folder: "Animo Metronomo", label: "Ánimo: Racha de metrónomo (consistencia)", priority: 5, cooldownMs: 180000, category: "encouragement", ttsDefault: "Ritmo de metrónomo, {laps} vueltas seguidas clavadas al mismo tiempo. Gran trabajo." },
  { folder: "Animo Tras Error", label: "Ánimo: Recuperación tras error o salida", priority: 5, cooldownMs: 120000, category: "encouragement", ttsDefault: "Cabeza fría, eso ya pasó. Queda mucha carrera, resetea y vuelve a tu ritmo." },
  { folder: "Animo Defensa Exitosa", label: "Ánimo: Defensa aguantada con éxito", priority: 5, cooldownMs: 120000, category: "encouragement", ttsDefault: "Gran defensa frente a {driver}, ya has abierto hueco. Respira y marca tu ritmo." },
  { folder: "Animo Remontada", label: "Ánimo: Remontada en marcha", priority: 5, cooldownMs: 180000, category: "encouragement", ttsDefault: "Ya llevas {gained} posiciones ganadas hasta P{place}. Gran remontada, sigue empujando." },
  { folder: "Animo Tramo Final", label: "Ánimo: Empujón en tramo final de carrera", priority: 5, cooldownMs: 240000, category: "encouragement", ttsDefault: "Recta final de carrera, máxima concentración ahora. Tienes ritmo de sobra, dalo todo." },
  { folder: "Animo Stint Limpio", label: "Ánimo: Stint largo limpio sin errores", priority: 5, cooldownMs: 240000, category: "encouragement", ttsDefault: "{laps} vueltas seguidas sin un solo fallo. Stint de libro, mantén el foco." },
  { folder: "Salida Limpia Ganando", label: "Vuelta 1: Salida limpia ganando puestos", priority: 5, cooldownMs: 120000, category: "encouragement", ttsDefault: "Gran primera vuelta, limpia y {gained} posiciones ganadas hasta P{place}." },
  { folder: "Salida Limpia Solida", label: "Vuelta 1: Salida limpia manteniendo puesto", priority: 5, cooldownMs: 120000, category: "encouragement", ttsDefault: "Primera vuelta limpia en P{place}, sin sustos ni toques. Ahora a coger ritmo." },
  { folder: "Salida Caotica", label: "Vuelta 1: Salida caótica o con pérdida", priority: 5, cooldownMs: 120000, category: "encouragement", ttsDefault: "Vuelta uno complicada en P{place}, ánimo. Cabeza fría que queda toda la carrera." },
  { folder: "Duelo Rueda a Rueda", label: "Batalla larga rueda a rueda", priority: 4, cooldownMs: 75000, category: "encouragement", ttsDefault: "Llevas un duelo intenso con {driver}. Respira, cuida la salida de curva y fuerza su error." },
  { folder: "Posicion Recuperada", label: "Ánimo: Posición recuperada (se la devuelves)", priority: 5, cooldownMs: 30000, category: "encouragement", ttsDefault: "¡Se la has devuelto! Otra vez P{place}." },
  { folder: "Animo Buen Ritmo", label: "Ánimo: Vuelta muy cerca de tu mejor tiempo", priority: 5, cooldownMs: 300000, category: "encouragement", ttsDefault: "Buena vuelta, muy cerca de tu mejor. Ese es el ritmo." },
  { folder: "Animo Casi Mejor", label: "Ánimo: Casi mejoras (clasificación y libres)", priority: 5, cooldownMs: 240000, category: "encouragement", ttsDefault: "Casi, a {delta} de tu mejor. La siguiente sale." },
  { folder: "Animo Sigue Asi", label: "Ánimo: Vas bien (tras un rato sin hablar)", priority: 5, cooldownMs: 480000, category: "encouragement", ttsDefault: "Vas muy bien, sigue así." },
  { folder: "Batalla Ganada", label: "Batalla larga ganada (Adelantamiento trabajado)", priority: 4, cooldownMs: 35000, category: "encouragement", ttsDefault: "Enhorabuena, qué batalla te has llevado contra {driver}, ya eres P{place}." },
  { folder: "Cambiar a Lluvia", label: "Estrategia lluvia: entrar a montar lluvia", priority: 2, cooldownMs: 90000, category: "strategy", ttsDefault: "La pista ya está al {wet} por ciento de agua y vas con secos. Entra a montar gomas de lluvia." },
  { folder: "Cambiar a Slicks", label: "Estrategia lluvia: entrar a montar slicks", priority: 2, cooldownMs: 90000, category: "strategy", ttsDefault: "La pista ha bajado al {wet} por ciento de humedad y ya no llueve. Entra a montar slicks." },
  { folder: "Trafico Rapido Detras", label: "Tráfico multicategoría: prototipos doblando detrás", priority: 3, cooldownMs: 35000, category: "traffic", ttsDefault: "Atención retrovisores, vienen {count} {classLabel} doblándote en {eta} segundos. Mantén tu línea." },
  { folder: "Trafico Lento Delante", label: "Tráfico lento delante (otra categoría, según el relativo)", priority: 2, cooldownMs: 12000, category: "traffic", ttsDefault: "Tráfico lento delante: {classLabel}." },
  { folder: "Degradacion Desequilibrada", label: "Coaching: desgaste desigual delantero vs trasero", priority: 4, cooldownMs: 180000, category: "car", ttsDefault: "Estás desgastando más el eje {axle}. Te sugiero: {advice}." },
  { folder: "Ventana Parada", label: "Estrategia: pre-aviso de ventana de parada (2 vueltas)", priority: 3, cooldownMs: 120000, category: "strategy", ttsDefault: "Pre-aviso de estrategia: quedan {laps} vueltas de {reason}. En breve toca parar; {advice}." },
  { folder: "Bandera a Cuadros Lider", label: "Bandera a cuadros para el líder (aún te falta cruzar meta)", priority: 2, cooldownMs: 60000, category: "flags", ttsDefault: "Bandera a cuadros para el líder. Mantén la concentración y completa esta vuelta hasta meta." },
];

/** The figures and names of a call changed between when it was detected and now. */
function dataChanged(before: SpotterEventContext | undefined, now: SpotterEventContext): boolean {
  const keys = ["driver", "gap", "eta", "count", "classLabel", "laps", "delta"] as const;
  return keys.some((k) => now[k] !== undefined && now[k] !== before?.[k]);
}

const EVENT_MAP = new Map<string, SpotterEventDef>(SPOTTER_EVENTS.map((e) => [e.folder, e]));

/** Comments a human engineer would not repeat every time (gaps, encouragement, sectors). */
const CHATTY = new Set([
  "Coche Delante Cerca", "Presion Detras", "Trafico Delante", "Sector Verde", "Sector Purpura", "Posicion Ganada",
  "Posicion Perdida", "Tiempo Restante", "Resumen Vuelta", "Gomas en Ventana", "Caza Rival",
  "Defensa Rival", "Top 10",
]);

/**
 * Words of support that do not answer something that just happened (a pass, a defence…): they are
 * not left to chance, but two of them are never closer than ENCOURAGE_GAP_MS, so they never tire.
 */
const AMBIENT_ENCOURAGEMENT = new Set([
  "Animo Metronomo", "Animo Stint Limpio", "Animo Remontada", "Animo Tramo Final", "Animo Buen Ritmo",
  "Animo Casi Mejor", "Animo Sigue Asi", "Animo Tras Error",
]);
const ENCOURAGE_GAP_MS = 90_000;

interface QueuedClip {
  event: SpotterEventDef;
  enqueuedAt: number;
  context?: SpotterEventContext;
}

export interface ActiveSpotterTransmission {
  folder: string;
  label: string;
  priority: SpotterPriority;
  text: string;
  profile: string;
  category: "traffic" | "flags" | "strategy" | "car" | "session" | "encouragement";
  startedAt: number;
  speaker?: "driver" | "engineer";
}

class SpotterEngine {
  manifest = $state<Record<string, Record<string, string[]>>>({
    Sara: {},
    Antonio: {},
  });
  lastEvent = $state<string | null>(null);
  playing = $state(false);
  currentTransmission = $state<ActiveSpotterTransmission | null>(null);

  private lastPlayedFile = new Map<string, string>();
  private lastTriggeredAt = new Map<string, number>();
  private currentAudio: HTMLAudioElement | null = null;
  private currentBeepAudio: HTMLAudioElement | null = null;
  private playGen = 0;
  private currentPriority: SpotterPriority | null = null;
  private currentStartedAt = 0;
  private queue: QueuedClip[] = [];
  /** When each event was last said, and when the recent non-urgent messages were. */
  private lastSaidAt = new Map<string, number>();
  /** The player's name as the game shows it (fallback for calling the driver by name). */
  private gameDriverName = "";
  private chatter: number[] = [];
  /** When the last word of support was said (performance.now()). */
  private lastEncouragementAt = -Infinity;
  /** A place lost in a fight, to cheer when it is won back: when, and the place held before. */
  private placeLost: { at: number; before: number } | null = null;
  private deferredCornerQueue: QueuedClip[] = [];
  private inFastCorner = false;
  private audioCtx: AudioContext | null = null;

  private getAudioContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.audioCtx) {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      if (Ctx) this.audioCtx = new Ctx();
    }
    if (this.audioCtx && this.audioCtx.state === "suspended") {
      void this.audioCtx.resume();
    }
    applyOutputSink(this.audioCtx);
    return this.audioCtx;
  }

  /** Public tester for the mic beep from Settings. */
  public playMicBeep(opening: boolean) {
    const vol = config.value.widgets?.spotter?.options?.beepsVolume ?? config.value.spotter?.beepsVolume ?? config.value.spotter?.volume ?? 0.85;
    this.playRadioClick(opening, vol);
  }

  /** Plays a short WEC race-radio mic click/chirp on PTT open or close. */
  private playRadioClick(opening: boolean, volume: number) {
    const ctx = this.getAudioContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(opening ? 1950 : 1350, now);
      if (opening) osc.frequency.exponentialRampToValueAtTime(2400, now + 0.035);
      else osc.frequency.exponentialRampToValueAtTime(900, now + 0.04);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(volume * 0.14, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.05);
    } catch {
      // Ignore if audio context not unlocked yet
    }
  }

  /** Routes an HTMLAudioElement through a WEC walkie-talkie bandpass filter (380 Hz - 3300 Hz). */
  private applyRadioFilter(audio: HTMLAudioElement, volume: number) {
    const ctx = this.getAudioContext();
    if (!ctx) {
      audio.volume = volume;
      return;
    }
    try {
      const src = ctx.createMediaElementSource(audio);
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 380;

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 3300;

      const mid = ctx.createBiquadFilter();
      mid.type = "peaking";
      mid.frequency.value = 1650;
      mid.Q.value = 1.4;
      mid.gain.value = 6.5;

      const gain = ctx.createGain();
      gain.gain.value = volume * 1.15;

      src.connect(hp);
      hp.connect(mid);
      mid.connect(lp);
      lp.connect(gain);
      gain.connect(ctx.destination);
    } catch {
      audio.volume = volume;
    }
  }

  // Telemetry state tracking to prevent loops and chatter
  private lateralState: "clear" | "left" | "right" | "three" = "clear";
  private lateralSince = 0;
  /** The car that came alongside and where it was then (m, + ahead): how it ended decides the "libre". */
  private alongside: { id: number; startGap: number } | null = null;
  /** The duel with the car ahead and the one behind: said once, again only if it closes in. */
  private duels = new DuelMemory();
  private clearCandidateSince = 0;
  private hadFcy = false;
  private hadYellow = false;
  private hadBlue = false;
  private lastPenalties = 0;
  /** Last slower-class car announced ahead, and when (see "Trafico Lento Delante"). */
  private lastSlowAheadId = -1;
  private lastSlowAheadAt = -Infinity;
  private lastSpeedLimiter = false;
  private speedLimiterTicks = 0;
  private lastInPits: boolean | null = null;
  private wasInPitStop = false;
  private wasRecentlyInPits = false;
  private lastPitExitTime = 0;
  /** When the pit lane exit was called at the limiter line (Salida Pit Lane / traffic / qualy). */
  private pitLaneExitCallAt = 0;
  private warnedFuelLow = false;
  private warnedBoxNow = false;
  private lastDentsMax = 0;
  private lastDetached = false;
  private lastCompletedLaps = -1;
  private lastBestLap = 0;
  private calledLastLap = false;
  private calledFinish = false;
  private calledLeaderCheckered = false;
  private calledRaceStart = false;
  private calledHalfRace = false;
  private calledDnf = false;
  private lastPhase: number | null = null;
  private lastTrackPlace: number | null = null;
  private lastMistakeAt = 0;
  private lastIncidentAheadAt = 0;
  private calledLap1Summary = false;
  private advisedBoxForWets = false;
  private advisedBoxForSlicks = false;
  private advisedTyreBalance = false;
  private advisedPitWindow = false;
  private battleRivalId: number | null = null;
  private battleRivalName = "";
  private battleMode: "attack" | "defend" = "attack";
  private battleSince = 0;
  private battleCalled = false;
  private posPending: {
    startPlace: number;
    lastPlace: number;
    firstAt: number;
    lastChangedAt: number;
    sawIncidentAhead: boolean;
    sawMistake: boolean;
    allPitPasses: boolean;
  } | null = null;
  private aheadCloseTicks = 0;
  private behindCloseTicks = 0;
  private lastRain: number | null = null;
  private wasDriving = false;
  private lastSector: number | null = null;
  private lastLapInvalidated = false;
  private sectorSessionKey = "";
  private mySessionBestSectors: [number, number, number] = [0, 0, 0];
  private broadcastChannel: BroadcastChannel | null = null;
  private radioChannelOpen = false;
  private closeRadioTimer: ReturnType<typeof setTimeout> | null = null;
  private warnedVeLow = false;
  private warnedTrackLimits = false;
  private lastOverheating = false;
  private lastAheadId: number | null = null;
  private lastAheadDriver = "";
  private lastAheadInPits = false;
  private calledTimeMilestones = new Set<number>();
  // Practice and qualifying: out lap after leaving the pits, the "fenomenal, tráela" said once per
  // lap, and the end of the clock (then the final position, in qualifying).
  private qualyOutLap = false;
  private qualyGoodLapCalled = false;
  private sessionClockEnded = false;
  private calledQualyEnd = false;
  private prevTimeRemaining = 0;
  private lastSummaryLap = 0;
  private prevWheelSurfTemp: [number, number, number, number] = [0, 0, 0, 0];
  private frontLockupCount = 0;
  private rearLockupCount = 0;
  private lastLockupAt = 0;
  private advisedLiftCoast = false;
  private raceStartPlace: number | null = null;
  private inQualyHotlap = false;
  private tyresWereCold = false;
  // Temperature calls use time-smoothed values (exponential moving averages), not instant
  // readings: one heavy stop spikes the discs and a cold track keeps tyres hovering around the
  // threshold, which made both calls fire every braking zone / every lap (fixed 2026-12-04).
  private tempAt = 0;
  private brakeEma = 0;
  private brakeHotArmed = true;
  private tyreEma = 0;
  private tyreColdSince = 0;
  private tyreColdCalledLap = -99;
  private tyreHotSince = 0;
  private tyreWindowSince = 0;
  private prevLapAheadId: number | null = null;
  private prevLapAheadGap: number | null = null;
  private prevLapBehindId: number | null = null;
  private prevLapBehindGap: number | null = null;
  private lastChaseCallLap = 0;
  private lastDefendCallLap = 0;
  // Encouragement / morale state
  private recentCleanLapTimes: number[] = [];
  private cleanLapStreak = 0;
  private currentLapHadIncident = false;
  private highSpeedSeenAt = 0;
  private incidentDetectedAt = 0;
  private defendingRivalId: number | null = null;
  private defendingRivalName = "";
  private defendingSince = 0;
  private calledRemontadaAtGained = 0;
  private calledFinalPush = false;
  private needsSaveNow = false;
  private hasVeNow = false;

  /** What is going on around the car now, in words for the engineer (alongside, duels). */
  situationText(): string {
    const parts: string[] = [];
    if (this.lateralState === "three") parts.push("vas tres en paralelo");
    else if (this.lateralState !== "clear") parts.push(`tienes un coche a tu ${this.lateralState === "left" ? "izquierda" : "derecha"}`);
    parts.push(...this.duels.describe());
    return parts.join("; ");
  }

  constructor() {
    if (typeof window !== "undefined") {
      aiEngineer.situationProvider = () => this.situationText();
      void this.refreshManifest();

      // Talk button pressed: drop what the spotter was saying and what it had waiting.
      aiEngineer.onPttStart(() => {
        this.queue = [];
        this.deferredCornerQueue = [];
        if (this.playing) this.stopCurrent();
      });

      // Sincronización entre ventanas (Companion <-> Overlay)
      if (isNativeTauri()) {
        void listen<{ transmission: ActiveSpotterTransmission | null; playing: boolean }>(
          "spotter-transmission-change",
          (event) => {
            if (event.payload) {
              this.currentTransmission = event.payload.transmission;
              this.playing = event.payload.playing;
            }
          }
        );
      }

      if (typeof BroadcastChannel !== "undefined") {
        try {
          this.broadcastChannel = new BroadcastChannel("mdt-spotter-sync");
          this.broadcastChannel.onmessage = (event) => {
            if (event.data && typeof event.data === "object") {
              this.currentTransmission = event.data.transmission;
              this.playing = event.data.playing;
            }
          };
        } catch {}
      }
    }
  }

  private broadcastState() {
    const payload = {
      transmission: this.currentTransmission,
      playing: this.playing,
    };
    if (isNativeTauri()) {
      void emit("spotter-transmission-change", payload);
    }
    try {
      this.broadcastChannel?.postMessage(payload);
    } catch {}
  }

  async refreshManifest() {
    try {
      const data = await api.getSpotterManifest();
      if (data && typeof data === "object" && Object.keys(data).length > 0) {
        this.manifest = data;
        return;
      }
    } catch {}
    try {
      const res = await fetch("/__spotter_files", { cache: "no-store" });
      if (res.ok && res.headers.get("content-type")?.includes("json")) {
        this.manifest = await res.json();
      }
    } catch {
      // Fallback if running without Vite middleware
    }
  }

  get availableProfiles(): string[] {
    const keys = new Set(["Sara", "Antonio", ...Object.keys(this.manifest)]);
    return [...keys];
  }

  getFilesFor(profile: string, folder: string): string[] {
    const profObj = this.manifest[profile];
    if (profObj) {
      let list: string[] = [];
      if (profObj[folder] && profObj[folder].length > 0) {
        list = profObj[folder];
      } else {
        // Case-insensitive lookup (e.g. "Bandera Amarilla" vs "Bandera amarilla")
        const targetLower = folder.toLowerCase().trim();
        for (const [k, v] of Object.entries(profObj)) {
          if (k.toLowerCase().trim() === targetLower && v.length > 0) {
            list = v;
            break;
          }
        }
      }
      // Filtrar y excluir estrictamente cualquier archivo residual "Audio(n).wav"
      return list.filter((url) => !/\/audio\d+/i.test(decodeURIComponent(url)));
    }
    return [];
  }

  /** Picks a random file from the folder without repeating the immediately previous one. */
  private pickRandomUrl(profile: string, folder: string): string | null {
    const files = this.getFilesFor(profile, folder);
    if (files.length === 0) return null;
    if (files.length === 1) return files[0];
    const key = `${profile}::${folder}`;
    const prev = this.lastPlayedFile.get(key);
    const pool = files.filter((f) => f !== prev);
    const chosen = pool[Math.floor(Math.random() * pool.length)] ?? files[0];
    this.lastPlayedFile.set(key, chosen);
    return chosen;
  }

  private isAiSpotterActive(): boolean {
    const aiCfg = config.value.aiEngineer;
    // No separate switch: with the engineer on, it says the track calls; which ones is chosen per
    // session in Ajustes → Radio. (`useForSpotterEvents` is ignored: it silenced every call with
    // nothing on screen to say why.)
    return Boolean(
      aiCfg?.enabled &&
      (aiCfg.voiceEngine === "onnx" || aiCfg.voiceEngine === "qwen3" || aiCfg.voiceEngine === "elevenlabs" || aiCfg.voiceEngine === "perf") &&
      isNativeTauri(),
    );
  }

  /**
   * Track calls are said only by the AI engineer, with its voice, whenever it is on; what it calls
   * and how much is the radio (Ingeniero IA → Radio: level and topics). (The old recorded
   * Perfil/<voz> clips are no longer used on track.)
   */
  callsOn(): boolean {
    return this.isAiSpotterActive();
  }

  /** Trigger a spotter event respecting priority, cooldowns, and anti-loop rules. */
  trigger(folder: string, force = false, context?: SpotterEventContext) {
    const cfg = config.value.spotter;
    if (!force && !this.callsOn()) return;

    const def = EVENT_MAP.get(folder);
    if (!def) return;
    // The driver is talking or waiting for the answer: the radio is theirs.
    if (!force && aiEngineer.radioHeld) return;

    if (!force) {
      // What the radio says and how much (Ingeniero IA → Radio): level, topic switches and the gap between
      // non-urgent messages. Traffic and flags (priority 1–2) are urgent.
      if (!radio.allows(topicOfSpotterCall(def.folder, def.category), def.priority <= 2)) return;
      // The engineer says these with more detail: do not say them twice.
      if (def.folder === "Entrada Boxes" && radio.topicOn("pitEntry") && config.value.aiEngineer?.enabled) return;
      if (def.folder === "Bandera Negra" && radio.topicOn("penalty") && config.value.aiEngineer?.enabled) return;
      if (def.priority >= 3) radio.spoke();

      const now = performance.now();
      const last = this.lastTriggeredAt.get(folder) ?? -Infinity;
      if (now - last < def.cooldownMs) return;
      this.lastTriggeredAt.set(folder, now);
      // Like a person: comments (gaps, encouragement, sectors) are not repeated every time, and
      // after a talkative spell the radio goes quiet for a while. Urgent calls are never skipped.
      if (AMBIENT_ENCOURAGEMENT.has(folder) && now - this.lastEncouragementAt < ENCOURAGE_GAP_MS) return;
      if (CHATTY.has(folder)) {
        this.chatter = this.chatter.filter((t) => now - t < 120_000);
        const lastSame = this.lastSaidAt.get(folder) ?? -Infinity;
        if (now - lastSame < 150_000 && Math.random() < 0.5) return;
        if (this.chatter.length >= 4 && Math.random() < 0.65) return;
      }
    }

    const now = performance.now();

    // #2 Quiet in Qualy Hotlap: suppress non-critical chatter (P3-P5) during qualifying flying laps
    if (
      !force &&
      cfg?.quietInFastCorners &&
      this.inQualyHotlap &&
      def.priority >= 3 &&
      def.folder !== "Gomas en Ventana"
    ) {
      return;
    }

    // #10 Quiet in Fast Corners: defer non-urgent calls (P3-P5) while cornering hard or heavy braking
    if (!force && cfg?.quietInFastCorners && this.inFastCorner && def.priority >= 3) {
      this.deferredCornerQueue = this.deferredCornerQueue.filter(
        (q) => q.event.folder !== def.folder && now - q.enqueuedAt < 12000,
      );
      this.deferredCornerQueue.push({ event: def, enqueuedAt: now, context });
      if (this.deferredCornerQueue.length > 2) this.deferredCornerQueue.shift();
      return;
    }

    // If currently playing something:
    if (this.playing && this.currentPriority != null) {
      const canInterrupt =
        force ||
        def.priority < this.currentPriority ||
        (def.priority === 1 && this.currentPriority === 1 && now - this.currentStartedAt > 280);

      if (canInterrupt) {
        this.stopCurrent();
        this.playNow(def, context);
        return;
      }

      // Do not queue low-priority messages (P4/P5) while busy to avoid chatter loops
      if (def.priority >= 4) return;

      // Replace or append in short priority queue (max 2 items)
      this.queue = this.queue.filter((q) => q.event.folder !== def.folder && now - q.enqueuedAt < 3000);
      this.queue.push({ event: def, enqueuedAt: now, context });
      this.queue.sort((a, b) => a.event.priority - b.event.priority);
      if (this.queue.length > 2) this.queue.length = 2;
      return;
    }

    this.playNow(def, context);
  }

  private stopCurrent() {
    this.playGen++;
    if (this.currentBeepAudio) {
      this.currentBeepAudio.pause();
      this.currentBeepAudio.onended = null;
      this.currentBeepAudio.onerror = null;
      this.currentBeepAudio = null;
    }
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.onended = null;
      this.currentAudio.onerror = null;
      this.currentAudio = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    this.playing = false;
    this.currentPriority = null;
    this.currentTransmission = null;
    this.broadcastState();
  }

  private pruneQueue() {
    const now = performance.now();
    this.queue = this.queue.filter((item) => {
      const maxAge = item.event.priority === 1 ? 2500 : 7500;
      return now - item.enqueuedAt <= maxAge;
    });
  }

  private playNextInQueue(): boolean {
    this.pruneQueue();
    if (this.queue.length === 0) return false;
    const next = this.queue.shift()!;
    this.playNow(next.event, next.context);
    return true;
  }

  private playNow(def: SpotterEventDef, context?: SpotterEventContext) {
    if (this.closeRadioTimer) {
      clearTimeout(this.closeRadioTimer);
      this.closeRadioTimer = null;
    }

    const cfg = config.value.spotter;
    const ai = config.value.aiEngineer;
    const profile = !this.isAiSpotterActive()
      ? cfg?.profile || "Sara"
      : ai?.voiceEngine === "qwen3"
        ? displayName(ai.qwen3Profile?.trim() || "Sara")
        : ai?.voiceEngine === "perf"
          ? ai.perfVoice?.trim() || "Clara"
          : cfg?.profile || "Sara";
    const volume = Math.max(0, Math.min(1, cfg?.volume ?? 0.85));
    const useRadio = cfg?.radioEffect ?? true;

    // Pick a varied phrase tailored to the active AI engineer personality (built-in or custom)
    const personality = config.value.aiEngineer?.personality ?? "wec_pro";
    const enrichedCtx: SpotterEventContext = {
      needsSave: this.needsSaveNow,
      hasVe: this.hasVeNow,
      ...(context ?? {}),
    };
    const phraseFor = (ctx: SpotterEventContext) => pickSpotterPhrase(
      def.folder,
      personality,
      def.ttsDefault,
      ctx,
      config.value.aiEngineer?.customPersonalities,
      driverCallName(cfg?.driverName, config.value.general.myCard?.name, this.gameDriverName),
      // With an ElevenLabs phrase pack the fixed calls come from it: a name added to them would
      // send them to the other engine (another voice in the middle of the session).
      config.value.aiEngineer?.elevenPack ? 0 : (cfg?.driverNameFrequency ?? 0.15),
    );
    let ttsText = phraseFor(enrichedCtx);

    this.lastEvent = `${profile}: ${def.folder}`;
    const saidAt = performance.now();
    this.lastSaidAt.set(def.folder, saidAt);
    if (CHATTY.has(def.folder)) this.chatter.push(saidAt);
    if (def.category === "encouragement") this.lastEncouragementAt = saidAt;
    this.playing = true;
    this.currentPriority = def.priority;
    this.currentStartedAt = performance.now();
    this.currentTransmission = {
      folder: def.folder,
      label: def.label,
      priority: def.priority,
      text: ttsText,
      profile,
      category: def.category,
      startedAt: this.currentStartedAt,
      speaker: "engineer",
    };
    if (!this.isAiSpotterActive()) {
      this.broadcastState();
    }

    const gen = ++this.playGen;

    const wSpotter = config.value.widgets?.spotter?.options;
    const beepsVol = Math.max(0, Math.min(1, wSpotter?.beepsVolume ?? cfg?.beepsVolume ?? volume));

    const playStartBeep = (): Promise<void> => {
      const s = wSpotter?.startSound ?? cfg?.startSound ?? "1.mp3";
      if (!s || s === "none") return Promise.resolve();
      if (s === "mic_click") {
        if (useRadio) {
          this.playRadioClick(true, beepsVol);
          return new Promise((resolve) => setTimeout(resolve, 65));
        }
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (this.currentBeepAudio === beep) {
            this.currentBeepAudio = null;
          }
          resolve();
        };
        const beep = new Audio(`/Sound/Spotter%20alert/${encodeURIComponent(s)}?t=${Date.now()}`);
        applyOutputSink(beep);
        beep.volume = beepsVol;
        this.currentBeepAudio = beep;
        // Safety fallback so a broken/long clip never blocks the voice indefinitely
        const timer = setTimeout(finish, 1800);
        beep.onended = finish;
        beep.onerror = finish;
        beep.play().catch(finish);
      });
    };

    const playEndBeep = () => {
      const s = wSpotter?.endSound ?? cfg?.endSound ?? "f1-radio-end.mp3";
      if (!s || s === "none") return;
      if (s === "mic_click") {
        if (useRadio) this.playRadioClick(false, beepsVol);
        return;
      }
      const audio = new Audio(`/Sound/Spotter%20alert/${encodeURIComponent(s)}?t=${Date.now()}`);
      applyOutputSink(audio);
      audio.volume = beepsVol;
      audio.play().catch(() => {});
    };

    // Realistic open radio channel: only play opening beep when the channel was closed
    const ensureRadioOpen = (): Promise<void> => {
      if (this.radioChannelOpen) {
        return new Promise((resolve) => setTimeout(resolve, 110));
      }
      this.radioChannelOpen = true;
      return playStartBeep();
    };

    const finishTransmission = () => {
      setTimeout(() => {
        if (!this.playing && !this.radioChannelOpen) {
          this.currentTransmission = null;
          this.broadcastState();
        }
      }, 1200);
    };

    // Realistic closing: if more messages are queued (or arrive within 260ms), keep the radio open and speak back-to-back!
    const onClipFinished = () => {
      if (gen !== this.playGen) return;
      this.pruneQueue();
      if (this.queue.length > 0) {
        // Keep radioChannelOpen = true and chain the next instruction seamlessly
        this.playing = false;
        this.currentPriority = null;
        this.playNextInQueue();
        return;
      }

      this.playing = false;
      this.currentPriority = null;
      this.broadcastState();
      if (this.closeRadioTimer) clearTimeout(this.closeRadioTimer);
      this.closeRadioTimer = setTimeout(() => {
        this.closeRadioTimer = null;
        if (this.playing) return;
        if (this.playNextInQueue()) return;
        if (this.radioChannelOpen) {
          this.radioChannelOpen = false;
          playEndBeep();
        }
        finishTransmission();
      }, 260);
    };

    // If AI Engineer with Piper .onnx or Qwen3-TTS is enabled for on-track Spotter events:
    // Pre-synthesize audio FIRST so the Team Radio card & opening beep NEVER appear with dead silence!
    if (this.isAiSpotterActive()) {
      const mood = moodOfSpotterCall(def.folder);
      void aiEngineer
        .prepareAudio(ttsText, mood)
        .then(async (wavReady) => {
          if (gen !== this.playGen || !wavReady || aiEngineer.radioHeld) return;
          // The voice took too long: the message is no longer true (a gap, a car alongside).
          const age = performance.now() - this.currentStartedAt;
          if (age > (def.priority <= 2 ? 3000 : 7000)) return;
          // Its turn on the one radio (lib/radioQueue.ts): cars alongside and flags cut in, the
          // rest waits for the end of what is being said, or is dropped if it gets too late.
          const prio = radioPriorityOfCall(def.priority);
          // Same figures as the last time this call was heard (energy, laps, gap): nothing new.
          if (prio >= 2 && aiEngineer.alreadySaid(def.folder, ttsText)) {
            aiEngineer.logRadio(ttsText, "no dicho: mismo dato que ya oíste", def.folder);
            return;
          }
          // Cars alongside must be said alone and at once; calls checked again at their turn
          // would skip that check if they went out joined to another one.
          const alongside = topicOfSpotterCall(def.folder, def.category) === "traffic";
          const turn = await aiEngineer.acquireRadio(prio, def.folder, {
            text: ttsText,
            joinable: !alongside && !context?.recheck,
          });
          if (!turn) return;
          let taken: { key: string | null; text: string }[] = [];
          try {
            if (gen !== this.playGen || aiEngineer.radioHeld) return;
            // Still true now that it has the radio? (it may have waited a few seconds)
            const fresh = context?.recheck ? context.recheck() : undefined;
            if (fresh === null) {
              aiEngineer.logRadio(ttsText, "no dicho: al llegarle el turno ya no era verdad", def.folder);
              return;
            }
            if (fresh && dataChanged(context, fresh)) {
              ttsText = phraseFor({ ...enrichedCtx, ...fresh });
            }
            // Other calls waiting now go out in the same transmission (not with a car alongside).
            const ownText = ttsText;
            if (!alongside) {
              const joined = aiEngineer.joinWaiting(turn, ttsText);
              ttsText = joined.text;
              taken = joined.taken;
            }
            if (this.currentTransmission) this.currentTransmission = { ...this.currentTransmission, text: ttsText };
            this.broadcastState();
            await ensureRadioOpen();
            if (gen !== this.playGen) return;
            await aiEngineer.speakWithRadio(ttsText, {
              skipStartBeep: true,
              skipEndBeep: true,
              skipBroadcast: true,
              mood,
              turn,
            });
            // Cars alongside and "libre" are not worth remembering: they would fill the history.
            const heard = aiEngineer.stillOnAir(turn);
            if (heard && !alongside) {
              aiEngineer.noteHeard(def.folder, ownText, prio >= 2);
              for (const m of taken) aiEngineer.noteHeard(m.key ?? def.folder, m.text, true);
            }
            // Cars alongside would flood the log: only the rest is written.
            if (!alongside) aiEngineer.logRadio(ttsText, radioOutcome(heard, aiEngineer.yielded(turn), taken.length), def.folder);
          } finally {
            aiEngineer.releaseRadio(turn);
          }
        })
        .catch(() => {})
        .finally(() => {
          onClipFinished();
        });
      return;
    }

    const url = this.pickRandomUrl(profile, def.folder);

    if (url) {
      // Preload voice clip while start beep plays so there is zero gap and zero overlap
      const buster = url.includes("?") ? `&t=${Date.now()}` : `?t=${Date.now()}`;
      const audio = new Audio(`${url}${buster}`);
      applyOutputSink(audio);
      audio.crossOrigin = "anonymous";
      audio.preload = "auto";
      if (useRadio) this.applyRadioFilter(audio, volume);
      else audio.volume = volume;
      this.currentAudio = audio;
      const done = () => {
        if (this.currentAudio === audio) {
          this.currentAudio = null;
          onClipFinished();
        }
      };
      audio.onended = done;
      audio.onerror = () => {
        if (gen !== this.playGen) return;
        if (cfg?.ttsFallback) this.speakFallback(ttsText, profile, volume, done);
        else done();
      };
      void ensureRadioOpen().then(() => {
        if (gen !== this.playGen || this.currentAudio !== audio) return;
        audio.play().catch(() => {
          if (gen !== this.playGen) return;
          if (cfg?.ttsFallback) this.speakFallback(ttsText, profile, volume, done);
          else done();
        });
      });
      return;
    }

    // No hay archivos de audio para este evento en el perfil -> Fallback a TTS o fin
    const fallbackDone = () => {
      onClipFinished();
    };

    void ensureRadioOpen().then(() => {
      if (gen !== this.playGen) return;
      if (cfg?.ttsFallback ?? true) {
        this.speakFallback(ttsText, profile, volume, fallbackDone);
      } else {
        fallbackDone();
      }
    });
  }

  private speakFallback(text: string, profile: string, volume: number, onDone: () => void) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      onDone();
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "es-ES";
      u.volume = volume;
      u.rate = 1.12;
      u.pitch = profile.toLowerCase().includes("antonio") ? 0.88 : 1.08;
      const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.startsWith("es"));
      if (voices.length > 0) {
        const wantMale = profile.toLowerCase().includes("antonio");
        const matched = voices.find((v) =>
          wantMale
            ? /pablo|alvaro|jorge|raul|antonio|male/i.test(v.name)
            : /helena|laura|sabina|elvira|sara|monica|paulina|female/i.test(v.name),
        );
        if (matched) u.voice = matched;
        else u.voice = voices[0];
      }
      u.onend = onDone;
      u.onerror = onDone;
      window.speechSynthesis.speak(u);
    } catch {
      onDone();
    }
  }

  /** Evaluates a live telemetry snapshot and triggers appropriate spotter calls without looping. */
  /** The latest telemetry, to check a call is still true when it finally gets the radio. */
  private lastSnap: Snapshot | null = null;

  update(snap: Snapshot | null) {
    radio.setSessionKind(snap?.connected ? snap.session?.kind : null);
    const meName = snap?.vehicles.find((v) => v.isPlayer)?.driver;
    if (meName) this.gameDriverName = meName;
    // Watched while the engineer gives track calls, or for the shoulder vibration alone.
    const active = this.callsOn() || Boolean(config.value.general.haptics?.enabled && isNativeTauri());
    if (!active || !snap?.player) {
      this.lateralState = "clear";
      this.wasDriving = false;
      return;
    }

    this.lastSnap = snap;
    const p = snap.player;
    const s = snap.session;
    const st = snap.strategy;
    const me = snap.vehicles.find((v) => v.isPlayer);
    const now = performance.now();

    // Auto-disable spotter if:
    // 1) Another driver is focused/spectated instead of the main player
    const focusingOtherDriver =
      (snap.focusedSlot != null && (!me || (snap.focusedSlot !== me.slotId && snap.focusedSlot !== me.id))) ||
      (me != null && p.id !== me.id);
    // 2) The user is NOT actively on track (disconnected, not in realtime, in garage, or AI/spectator/replay control)
    const userOnTrack = Boolean(
      snap.connected &&
        snap.inRealtime &&
        me &&
        !me.inGarage &&
        (me.control === 0 || snap.source === "demo"),
    );

    if (focusingOtherDriver || !userOnTrack) {
      this.lateralState = "clear";
      this.clearCandidateSince = 0;
      this.wasDriving = false;
      this.queue = [];
      return;
    }

    // #2 Track qualifying flying lap for silent-mode filtering
    this.inQualyHotlap = s.kind === "qualifying" && !p.inPits && p.speed > 25 && !p.lapInvalidated;
    this.needsSaveNow = needsFuelOrEnergySave(snap);
    this.hasVeNow = (p.virtualEnergy ?? 0) > 0;

    // #10 Track whether driver is in a fast corner / heavy braking zone and flush deferred messages on straights
    const heavyCornerOrBrake = !p.inPits && p.speed > 18 && (Math.abs(p.gLat ?? 0) > 1.2 || (p.brake ?? 0) > 0.65);
    const straightAndCalm = p.inPits || (Math.abs(p.gLat ?? 0) < 0.85 && (p.brake ?? 0) < 0.25);
    if (heavyCornerOrBrake) {
      this.inFastCorner = true;
    } else if (straightAndCalm) {
      this.inFastCorner = false;
      if (this.deferredCornerQueue.length > 0 && !this.playing && !aiEngineer.radioHeld) {
        while (this.deferredCornerQueue.length > 0) {
          const item = this.deferredCornerQueue.shift()!;
          if (now - item.enqueuedAt <= 14000) {
            this.playNow(item.event, item.context);
            break;
          }
        }
      }
    }

    // Start of driving stint / leaving garage into the game
    const isDriving = Boolean(p.speed > 1.2);
    if (isDriving && !this.wasDriving) {
      this.wasDriving = true;
      this.trigger("Salida a Pista");
    }

    // -------------------------------------------------------------------------
    // 1. PRIORITY 1: Side-by-side Traffic Spotter with Hysteresis
    // In LMU private qualifying, rivals are ghosted/invisible: never call lateral traffic.
    // -------------------------------------------------------------------------
    const privateQualy = isPrivateQualifying(snap);
    if (!privateQualy && !p.inPits && p.speed > 8) {
      let hasLeft = false;
      let hasRight = false;
      let nearest: { id: number; distSq: number } | null = null;
      const enterLat = this.lateralState === "clear" ? 2.85 : 3.45;
      const enterLon = this.lateralState === "clear" ? 4.5 : 5.5;

      for (const v of snap.vehicles) {
        if (v.isPlayer || v.inPits) continue;
        const wx = v.pos[0] - p.pos[0];
        const wz = v.pos[2] - p.pos[2];
        const distSq = wx * wx + wz * wz;
        if (distSq > 64) continue;
        const cos = Math.cos(p.yaw);
        const sin = Math.sin(p.yaw);
        // LMU / rFactor 2 uses a left-handed coordinate system:
        // +X = left side of the car, +Y = up, +Z = rear of the car (forward = -Z).
        // Therefore dx = wx * cos(yaw) - wz * sin(yaw) is positive to the LEFT and negative to the RIGHT.
        const dx = wx * cos - wz * sin;
        const dz = -wx * sin - wz * cos;

        if (Math.abs(dz) <= enterLon && Math.abs(dx) <= enterLat) {
          if (dx > 0.4) hasLeft = true;
          else if (dx < -0.4) hasRight = true;
          if (Math.abs(dx) > 0.4 && (!nearest || distSq < nearest.distSq)) nearest = { id: v.id, distSq };
        }
      }

      const nextState: "clear" | "left" | "right" | "three" =
        hasLeft && hasRight ? "three" : hasLeft ? "left" : hasRight ? "right" : "clear";

      if (nextState !== "clear") {
        this.clearCandidateSince = 0;
        if (nextState !== this.lateralState) {
          if (this.lateralState === "clear") {
            this.lateralSince = now;
            const car = nearest ? snap.vehicles.find((v) => v.id === nearest!.id) : undefined;
            this.alongside = car && me ? { id: car.id, startGap: trackGap(car.lapDist, me.lapDist, s.trackLength) } : null;
          }
          this.lateralState = nextState;
          if (nextState === "three") this.trigger("Tres en Paralelo");
          else if (nextState === "left") this.trigger("Coche Izquierda");
          else if (nextState === "right") this.trigger("Coche Derecha");
          // Felt in the seat too: a tap on that shoulder (both when three-wide).
          if (config.value.general.haptics?.enabled && isNativeTauri()) {
            for (const kind of nextState === "three" ? ["left", "right"] : [nextState]) {
              void invoke("haptics_event", { kind }).catch(() => {});
            }
          }
        }
      } else if (this.lateralState !== "clear") {
        if (this.clearCandidateSince === 0) {
          this.clearCandidateSince = now;
        } else if (now - this.clearCandidateSince > 420) {
          if (now - this.lateralSince > 350) {
            // How it ended: it stayed behind, you passed it, it passed you (or just "libre").
            const car = this.alongside ? snap.vehicles.find((v) => v.id === this.alongside!.id) : undefined;
            const outcome = car && me && this.alongside ? clearOutcome(this.alongside.startGap, trackGap(car.lapDist, me.lapDist, s.trackLength)) : "plain";
            this.trigger(CLEAR_CALL[outcome]);
          }
          this.alongside = null;
          this.lateralState = "clear";
          this.clearCandidateSince = 0;
        }
      }
    } else {
      this.lateralState = "clear";
    }

    // -------------------------------------------------------------------------
    // 2. PRIORITY 2: Flags, Race Start & Track Safety
    // -------------------------------------------------------------------------
    // Green flag race start
    if (s.kind === "race") {
      const isGreen = s.phase === 5;
      if (isGreen && this.lastPhase != null && this.lastPhase >= 2 && this.lastPhase <= 4 && !this.calledRaceStart) {
        this.calledRaceStart = true;
        this.trigger("Salida Carrera");
      }
      this.lastPhase = s.phase;
    }

    if (privateQualy) {
      // LMU qualifying is private: FCY, local yellow/green and blue flags do not affect the driver.
      this.hadFcy = false;
      this.hadYellow = false;
      this.hadBlue = false;
    } else {
      const isFcy = s.phase === 6 || s.yellowFlagState > 0;
      if (isFcy && !this.hadFcy) {
        this.trigger("Full Course Yellow");
      }
      this.hadFcy = isFcy;

      // Local Yellow detection: ONLY warn when it actually affects the driver (personal flag,
      // same sector, close to entering the yellow sector, or a slow/stopped car ahead within 500 m).
      const yellow = relevantYellowFlag(snap, me);
      const localYellow = yellow.affected;
      if (localYellow) this.lastIncidentAheadAt = now;

      const anyYellow = isFcy || localYellow;
      if (localYellow && !this.hadYellow && !isFcy) {
        this.trigger("Bandera Amarilla", false, yellow.sector ? { sector: yellow.sector } : undefined);
      } else if (!anyYellow && this.hadYellow && s.phase === 5) {
        this.trigger("Bandera Verde");
      }
      this.hadYellow = anyYellow;

      const isBlue = me?.flag === 6;
      if (isBlue && !this.hadBlue) {
        this.trigger("Bandera Azul");
      }
      this.hadBlue = isBlue;
    }

    const curPenalties = me?.numPenalties ?? 0;
    if (curPenalties > this.lastPenalties && curPenalties > 0) {
      // The engineer announces the exact kind and reason; the spotter only plays the call
      // (forced when the penalty detail is already known, as in beta.16).
      const known = (me?.penalties?.length ?? 0) > 0;
      this.trigger("Bandera Negra", known);
    }
    this.lastPenalties = curPenalties;

    // Weather change & rain/slick tyre crossover strategy
    const rain = s.weather?.raining ?? 0;
    const wet = s.weather?.avgWetness ?? 0;
    const rainAdvice = evaluateRainTyreStrategy(snap);
    if (this.lastRain != null) {
      if (this.lastRain < 0.05 && rain >= 0.05 && !rainAdvice.isWetTyre) {
        this.trigger("Lluvia Inminente");
      } else if (this.lastRain >= 0.1 && rain < 0.02 && wet > 0.15) {
        this.trigger("Pista Secandose");
      }
    }
    this.lastRain = rain;

    if (s.kind === "race" && !p.inPits && p.speed > 20) {
      if (rainAdvice.action === "box_for_wets" && !this.advisedBoxForWets) {
        this.advisedBoxForWets = true;
        this.advisedBoxForSlicks = false;
        this.trigger("Cambiar a Lluvia", false, { wet: rainAdvice.wetnessPct });
      } else if (rainAdvice.action === "box_for_slicks" && !this.advisedBoxForSlicks) {
        this.advisedBoxForSlicks = true;
        this.advisedBoxForWets = false;
        this.trigger("Cambiar a Slicks", false, { wet: rainAdvice.wetnessPct });
      } else if (rainAdvice.action === "dry" || rainAdvice.action === "stay_slicks") {
        this.advisedBoxForSlicks = false;
        if (wet < 0.16) this.advisedBoxForWets = false;
      } else if (rainAdvice.action === "stay_wets") {
        this.advisedBoxForWets = false;
        if (wet > 0.22) this.advisedBoxForSlicks = false;
      }
    } else if (p.inPits) {
      this.advisedBoxForWets = false;
      this.advisedBoxForSlicks = false;
      this.advisedTyreBalance = false;
      this.advisedPitWindow = false;
    }

    // Slower class ahead on the road (the relative): which class you are about to catch. Practice,
    // qualifying and race; the same car is announced once until it is out of range.
    if (!p.inPits && p.speed > 20) {
      const slow = detectSlowerClassAhead(snap, me);
      if (slow && (slow.id !== this.lastSlowAheadId || now - this.lastSlowAheadAt > 45000)) {
        this.lastSlowAheadId = slow.id;
        this.lastSlowAheadAt = now;
        this.trigger("Trafico Lento Delante", false, {
          classLabel: slow.classLabel,
          count: slow.count,
          recheck: () => {
            const me2 = this.lastSnap?.vehicles.find((v) => v.isPlayer);
            const now2 = this.lastSnap && me2 ? detectSlowerClassAhead(this.lastSnap, me2) : null;
            return now2 ? { classLabel: now2.classLabel, count: now2.count } : null;
          },
        });
      }
    }

    // Multiclass faster-class train approaching from behind (Hypercar / LMP2 lapping GT3/LMP2)
    if (!p.inPits && p.speed > 20 && !privateQualy) {
      const fasterTrain = detectFasterClassTrain(snap, me);
      if (fasterTrain && fasterTrain.etaSec <= 8) {
        this.trigger("Trafico Rapido Detras", false, {
          count: fasterTrain.count,
          classLabel: fasterTrain.classLabel,
          eta: fasterTrain.etaSec,
          recheck: () => {
            const me2 = this.lastSnap?.vehicles.find((v) => v.isPlayer);
            const t = this.lastSnap && me2 ? detectFasterClassTrain(this.lastSnap, me2) : null;
            return t && t.etaSec <= 10 ? { count: t.count, classLabel: t.classLabel, eta: t.etaSec } : null;
          },
        });
      }
    }

    // Live axle tyre-wear imbalance coaching (once per stint) & pit-window 2-lap pre-alert
    if (s.kind === "race" && !p.inPits && p.speed > 25 && p.lapNumber >= 3) {
      if (!this.advisedTyreBalance) {
        const balance = evaluateTyreWearBalance(snap);
        if (balance) {
          this.advisedTyreBalance = true;
          this.trigger("Degradacion Desequilibrada", false, {
            axle: balance.axle,
            advice: balance.advice,
          });
        }
      }
      if (!this.advisedPitWindow) {
        const pitPre = evaluatePitWindowPreAlert(snap);
        if (pitPre) {
          this.advisedPitWindow = true;
          this.trigger("Ventana Parada", false, {
            laps: String(pitPre.lapsLeft),
            reason: pitPre.reason,
            advice: pitPre.tyreAdvice,
          });
        }
      }
    }

    // -------------------------------------------------------------------------
    // 3. PRIORITY 3: Fuel / Energy, Pit Entry/Exit & Pit Limiter
    // -------------------------------------------------------------------------
    if (this.lastInPits !== null && p.inPits !== this.lastInPits) {
      if (p.inPits) {
        this.trigger("Entrada Boxes");
        this.wasInPitStop = true;
      } else {
        if (this.wasInPitStop) {
          this.trigger("Parada Exitosa");
          this.wasInPitStop = false;
        } else if (now - this.pitLaneExitCallAt > 40_000) {
          // LMU leaves the pit lane well after the limiter line: if the exit was already called
          // there («fuera limitador»), «mira la línea blanca» would come too late.
          this.trigger("Salida Boxes");
        }
        this.lastPitExitTime = now;
        this.wasRecentlyInPits = true;
        this.tyresWereCold = true;
        this.tyreEma = 0; // fresh or cold tyres after the stop: restart the average
        this.tyreColdSince = 0;
        this.prevLapAheadId = null;
        this.prevLapAheadGap = null;
        this.prevLapBehindId = null;
        this.prevLapBehindGap = null;
        setTimeout(() => {
          this.wasRecentlyInPits = false;
        }, 15000);
      }
    }
    this.lastInPits = p.inPits;

    if (p.speedLimiter) {
      this.speedLimiterTicks = (this.speedLimiterTicks ?? 0) + 1;
    } else {
      this.speedLimiterTicks = 0;
    }
    const isPitLimiter = (this.speedLimiterTicks ?? 0) >= 2;
    if (isPitLimiter && !this.lastSpeedLimiter) {
      this.trigger("Limitador Pit");
    } else if (this.lastSpeedLimiter && !isPitLimiter && (p.inPits || this.wasRecentlyInPits || now - this.lastPitExitTime < 14000)) {
      // Exiting pit lane: check if fast traffic approaching in turn 1 / main straight (skip in private qualifying)
      let hasApproachingTraffic = false;
      if (!privateQualy) {
        for (const v of snap.vehicles) {
          if (v.isPlayer || v.inPits) continue;
          if (v.sector === 1 && v.lapDist < 420 && v.speed > 35) {
            hasApproachingTraffic = true;
            break;
          }
        }
      }
      if (s.kind === "qualifying") this.qualyOutLap = true;
      this.pitLaneExitCallAt = now;
      if (hasApproachingTraffic) {
        this.trigger("Trafico Salida Boxes");
      } else if (s.kind === "qualifying" && !this.sessionClockEnded) {
        // Leaving for a qualifying run: a word of support, not "limitador fuera".
        this.trigger("Qualy Salida");
      } else {
        this.trigger("Salida Pit Lane");
      }
    }
    this.lastSpeedLimiter = isPitLimiter;

    if (p.inPits) {
      this.warnedFuelLow = false;
      this.warnedBoxNow = false;
      this.warnedVeLow = false;
    } else if (st.samples > 0 && st.lapsOfFuel > 0) {
      const lapsRem = st.lapsOfVe > 0 ? Math.min(st.lapsOfFuel, st.lapsOfVe) : st.lapsOfFuel;
      if (lapsRem < 1.2 && !this.warnedBoxNow) {
        this.warnedBoxNow = true;
        this.warnedFuelLow = true;
        this.trigger("Box Esta Vuelta");
      } else if (lapsRem < 2.5 && !this.warnedFuelLow) {
        this.warnedFuelLow = true;
        this.trigger("Combustible Bajo");
      } else if (p.virtualEnergy > 0 && p.virtualEnergy < 0.18 && st.lapsOfVe > 0 && st.lapsOfVe < 2.5 && !this.warnedVeLow) {
        this.warnedVeLow = true;
        this.trigger("Energia Virtual Baja", false, { laps: st.lapsOfVe.toFixed(1) });
      }
    }

    // Track limits: "one more and it is a penalty" only when that is true (the next warning point
    // reaches the penalty), and not again if the engineer just said it.
    const tlMargin = trackLimitsMargin(p);
    if (tlMargin && !p.inPits) {
      if (tlMargin.have > 0 && isLastTrackLimitsWarning(tlMargin) && !this.warnedTrackLimits) {
        this.warnedTrackLimits = true;
        if (Date.now() - aiEngineer.tlLastCallAt > 30_000) {
          aiEngineer.tlLastCallAt = Date.now();
          this.trigger("Aviso Limites Pista");
        }
      } else if (tlMargin.left > 2) {
        this.warnedTrackLimits = false;
      }
    }

    // Engine overheating warning
    if (p.overheating && !this.lastOverheating && !p.inPits) {
      this.trigger("Motor Caliente");
    }
    this.lastOverheating = Boolean(p.overheating);

    // -------------------------------------------------------------------------
    // 4. PRIORITY 4: Car Damage, DNF, Brakes, Wear & Tyre Temps
    // -------------------------------------------------------------------------
    const maxDent = Math.max(0, ...p.dents);
    const hasNewDamage = maxDent > this.lastDentsMax || (p.detached && !this.lastDetached);
    if (hasNewDamage && p.lapNumber >= 0) {
      this.trigger("Daños Coche");
    }
    this.lastDentsMax = maxDent;
    this.lastDetached = p.detached;

    // DNF detection
    const isDnf =
      me?.finishStatus === 2 ||
      me?.finishStatus === 3 ||
      (p.rpm < 50 && maxDent > 0.6 && !p.inPits && p.speed < 1);
    if (isDnf && !this.calledDnf && s.kind === "race" && p.lapNumber >= 1) {
      this.calledDnf = true;
      this.trigger("Abandono DNF");
    }

    if (!p.inPits && p.speed > 25 && p.wheels.length === 4) {
      const dtS = this.tempAt ? Math.min(1, Math.max(0, (now - this.tempAt) / 1000)) : 0;
      this.tempAt = now;
      const ema = (prev: number, v: number, tauS: number) =>
        prev === 0 ? v : prev + (v - prev) * (1 - Math.exp(-dtS / tauS));

      // Tyres: ~20 s average of the 4 surface temperatures.
      const avgTemp =
        p.wheels.reduce((acc, w) => acc + (w.surfaceTemp[0] + w.surfaceTemp[1] + w.surfaceTemp[2]) / 3, 0) / 4;
      if (avgTemp > 10) this.tyreEma = ema(this.tyreEma, avgTemp, 20);
      const t = this.tyreEma;
      // Overheated: average at 95 °C or more held for 15 s (lib/tyreWindow.ts).
      if (t >= TYRE_HOT_FROM) {
        if (!this.tyreHotSince) this.tyreHotSince = now;
        else if (now - this.tyreHotSince > 15000) this.trigger("Neumaticos Calientes");
      } else {
        this.tyreHotSince = 0;
      }
      // Cold: average below 60 °C held for 30 s of driving, at most once every 3 laps.
      if (t > 10 && t < TYRE_COLD_BELOW) {
        if (!this.tyreColdSince) this.tyreColdSince = now;
        else if (now - this.tyreColdSince > 30000 && p.lapNumber - this.tyreColdCalledLap >= 3) {
          this.trigger("Neumaticos Frios");
          this.tyreColdCalledLap = p.lapNumber;
          this.tyresWereCold = true;
        }
      } else {
        this.tyreColdSince = 0;
      }
      // Back in the window, only after a cold call or a pit exit: average 65-95 °C held for 10 s.
      if (this.tyresWereCold && t >= TYRE_COLD_BELOW + 5 && t < TYRE_HOT_FROM) {
        if (!this.tyreWindowSince) this.tyreWindowSince = now;
        else if (now - this.tyreWindowSince > 10000) {
          this.tyresWereCold = false;
          this.tyreWindowSince = 0;
          this.trigger("Gomas en Ventana");
        }
      } else {
        this.tyreWindowSince = 0;
      }

      // Brakes: ~12 s average of the hottest disc. A single heavy stop peaks far higher than the
      // average, so only sustained overheating is called; re-armed once it drops below 700 °C.
      const maxBrake = Math.max(...p.wheels.map((w) => w.brakeTemp));
      this.brakeEma = ema(this.brakeEma, maxBrake, 12);
      if (this.brakeEma > 780 && this.brakeHotArmed) {
        this.brakeHotArmed = false;
        this.trigger("Frenos Calientes", false, { temp: Math.round(this.brakeEma) });
      } else if (this.brakeEma < 700) {
        this.brakeHotArmed = true;
      }

      // Critical tyre wear warning (<35% on worst corner)
      const wheelNames = ["delantera izquierda", "delantera derecha", "trasera izquierda", "trasera derecha"];
      const minIdx = p.wheels.reduce((mi, w, i, arr) => (w.wear < arr[mi].wear ? i : mi), 0);
      const minWearPct = Math.round(p.wheels[minIdx].wear * 100);
      if (minWearPct > 0 && minWearPct <= 35) {
        this.trigger("Desgaste Neumaticos", false, { wheel: wheelNames[minIdx], wear: minWearPct });
      }

      // #5 Real-time Brake Lockup Coaching: detect repeated front/rear wheel lockups & advise Brake Bias tweak
      const surfTemps: [number, number, number, number] = [
        (p.wheels[0].surfaceTemp[0] + p.wheels[0].surfaceTemp[1] + p.wheels[0].surfaceTemp[2]) / 3,
        (p.wheels[1].surfaceTemp[0] + p.wheels[1].surfaceTemp[1] + p.wheels[1].surfaceTemp[2]) / 3,
        (p.wheels[2].surfaceTemp[0] + p.wheels[2].surfaceTemp[1] + p.wheels[2].surfaceTemp[2]) / 3,
        (p.wheels[3].surfaceTemp[0] + p.wheels[3].surfaceTemp[1] + p.wheels[3].surfaceTemp[2]) / 3,
      ];
      if (p.brake > 0.38 && p.speed > 18 && now - this.lastLockupAt > 9000) {
        const frontSpike =
          (this.prevWheelSurfTemp[0] > 20 && surfTemps[0] - this.prevWheelSurfTemp[0] > 5.5) ||
          (this.prevWheelSurfTemp[1] > 20 && surfTemps[1] - this.prevWheelSurfTemp[1] > 5.5) ||
          p.wheels[0].flat ||
          p.wheels[1].flat;
        const rearSpike =
          (this.prevWheelSurfTemp[2] > 20 && surfTemps[2] - this.prevWheelSurfTemp[2] > 5.5) ||
          (this.prevWheelSurfTemp[3] > 20 && surfTemps[3] - this.prevWheelSurfTemp[3] > 5.5) ||
          p.wheels[2].flat ||
          p.wheels[3].flat;
        if (frontSpike) {
          this.lastLockupAt = now;
          this.frontLockupCount += 1;
          if (this.frontLockupCount >= 2) {
            this.frontLockupCount = 0;
            this.trigger("Bloqueo Repetido", false, { advice: "mueve el reparto de frenada medio punto atrás" });
          }
        } else if (rearSpike) {
          this.lastLockupAt = now;
          this.rearLockupCount += 1;
          if (this.rearLockupCount >= 2) {
            this.rearLockupCount = 0;
            this.trigger("Bloqueo Repetido", false, { advice: "sube el reparto de frenada medio punto delante" });
          }
        }
      }
      this.prevWheelSurfTemp = surfTemps;

      // #5 Automatic Lift & Coast Coaching: when saving 0.2..1.3 laps avoids a full extra pit stop!
      if (s.kind === "race" && st.samples >= 2 && st.lapsRemaining > 1.5 && !this.advisedLiftCoast) {
        const minRem = p.virtualEnergy > 0 && st.lapsOfVe > 0 ? Math.min(st.lapsOfFuel, st.lapsOfVe) : st.lapsOfFuel;
        const deficit = st.lapsRemaining - minRem;
        if (minRem > 1.2 && deficit >= 0.2 && deficit <= 1.3) {
          this.advisedLiftCoast = true;
          this.trigger("Lift And Coast", false, { laps: deficit.toFixed(1) });
        }
      }
    }

    // Lucha directa, presión y rival de delante entrando a boxes (Overcut!)
    if (s.kind !== "race" || !me || p.inPits) {
      this.duels.end("ahead");
      this.duels.end("behind");
    }
    if (s.kind === "race" && me && !p.inPits && p.speed > 35) {
      const rivalAhead = snap.vehicles.find((v) => v.place === me.place - 1);
      const shortName = (full: string) => {
        const parts = full.trim().split(/\s+/);
        return parts.length > 1 ? parts[parts.length - 1] : full.trim() || "el rival";
      };

      // Detect if the rival directly ahead just pitted!
      if (this.lastAheadId != null) {
        const tracked = snap.vehicles.find((v) => v.id === this.lastAheadId);
        if (tracked && tracked.inPits && !this.lastAheadInPits && p.lapNumber >= 2) {
          this.trigger("Rival Boxes", false, { driver: shortName(this.lastAheadDriver) });
        }
        this.lastAheadInPits = Boolean(tracked?.inPits);
      }
      if (rivalAhead && !rivalAhead.inPits) {
        this.lastAheadId = rivalAhead.id;
        this.lastAheadDriver = rivalAhead.driver;
        this.lastAheadInPits = false;
      }

      // Rival ahead within 0.8s (with real driver name + exact gap!)
      if (me.timeBehindNext > 0.05 && me.timeBehindNext <= 0.8 && rivalAhead && !rivalAhead.inPits) {
        this.aheadCloseTicks = (this.aheadCloseTicks ?? 0) + 1;
        this.duels.update("ahead", rivalAhead.id, me.timeBehindNext);
        // Said when the duel starts, and again only if you close in clearly (not every 30 s).
        if (this.aheadCloseTicks >= 40 && this.duels.shouldCall("ahead", rivalAhead.id, shortName(rivalAhead.driver), me.timeBehindNext, now)) {
          const aheadId = rivalAhead.id;
          this.trigger("Coche Delante Cerca", false, {
            driver: shortName(rivalAhead.driver),
            gap: me.timeBehindNext.toFixed(1),
            recheck: () => {
              const me2 = this.lastSnap?.vehicles.find((v) => v.isPlayer);
              const r2 = this.lastSnap?.vehicles.find((v) => v.id === aheadId);
              if (!me2 || !r2 || r2.inPits || r2.place !== me2.place - 1) return null;
              if (me2.timeBehindNext <= 0.05 || me2.timeBehindNext > 1.0) return null;
              return { driver: shortName(r2.driver), gap: me2.timeBehindNext.toFixed(1) };
            },
          });
          this.aheadCloseTicks = 0;
        }
      } else {
        this.aheadCloseTicks = 0;
        if (!rivalAhead || rivalAhead.inPits || me.timeBehindNext > 1.3 || me.timeBehindNext <= 0.05) this.duels.end("ahead");
      }

      // Sustained wheel-to-wheel battle tracker (same class)
      const myClassPos = me.classPlace && me.classPlace > 0 ? me.classPlace : me.place;
      const classAhead = snap.vehicles.find(
        (v) => !v.isPlayer && !v.inPits && v.class === me.class && (v.classPlace || v.place) === myClassPos - 1,
      );
      const classBehind = snap.vehicles.find(
        (v) => !v.isPlayer && !v.inPits && v.class === me.class && (v.classPlace || v.place) === myClassPos + 1,
      );
      const gapClassAhead = classAhead ? Math.max(0, me.timeBehindLeader - classAhead.timeBehindLeader) : 99;
      const gapClassBehind = classBehind ? Math.max(0, classBehind.timeBehindLeader - me.timeBehindLeader) : 99;

      // Did we just win a sustained attacking battle?
      if (this.battleRivalId != null && this.battleMode === "attack" && now - this.battleSince >= 12000) {
        const fought = snap.vehicles.find((v) => v.id === this.battleRivalId);
        const foughtPos = fought ? (fought.classPlace || fought.place) : 0;
        if (fought && !fought.inPits && foughtPos > myClassPos) {
          const gapNow = fought.timeBehindLeader - me.timeBehindLeader;
          if (gapNow >= 0.5) {
            const wonName = this.battleRivalName || shortName(fought.driver);
            this.battleRivalId = null;
            this.battleSince = 0;
            this.battleCalled = false;
            this.trigger("Batalla Ganada", false, { driver: wonName, place: myClassPos, classPlace: myClassPos });
          }
        }
      }

      if (classAhead && gapClassAhead > 0.05 && gapClassAhead <= 0.7) {
        if (this.battleRivalId !== classAhead.id || this.battleMode !== "attack") {
          this.battleRivalId = classAhead.id;
          this.battleRivalName = shortName(classAhead.driver);
          this.battleMode = "attack";
          this.battleSince = now;
          this.battleCalled = false;
        } else if (!this.battleCalled && now - this.battleSince >= 14000) {
          this.battleCalled = true;
          this.trigger("Duelo Rueda a Rueda", false, { driver: this.battleRivalName });
        }
      } else if (classBehind && gapClassBehind > 0.05 && gapClassBehind <= 0.65) {
        if (this.battleRivalId !== classBehind.id || this.battleMode !== "defend") {
          this.battleRivalId = classBehind.id;
          this.battleRivalName = shortName(classBehind.driver);
          this.battleMode = "defend";
          this.battleSince = now;
          this.battleCalled = false;
        } else if (!this.battleCalled && now - this.battleSince >= 16000) {
          this.battleCalled = true;
          this.trigger("Duelo Rueda a Rueda", false, { driver: this.battleRivalName });
        }
      } else if (this.battleRivalId != null) {
        const trackedBattle = snap.vehicles.find((v) => v.id === this.battleRivalId);
        const absGap = trackedBattle ? Math.abs(trackedBattle.timeBehindLeader - me.timeBehindLeader) : 99;
        if (!trackedBattle || trackedBattle.inPits || absGap > 1.5) {
          this.battleRivalId = null;
          this.battleSince = 0;
          this.battleCalled = false;
        }
      }

      // Rival behind within 0.65s (with real driver name + exact gap!)
      const rivalBehind = snap.vehicles.find((v) => v.place === me.place + 1);
      if (!rivalBehind || rivalBehind.inPits) this.duels.end("behind");
      if (rivalBehind && !rivalBehind.inPits) {
        const gapBehind = rivalBehind.timeBehindLeader - me.timeBehindLeader;
        if (gapBehind > 0.05 && gapBehind <= 0.65) {
          this.behindCloseTicks = (this.behindCloseTicks ?? 0) + 1;
          this.duels.update("behind", rivalBehind.id, gapBehind);
          if (this.behindCloseTicks >= 40 && this.duels.shouldCall("behind", rivalBehind.id, shortName(rivalBehind.driver), gapBehind, now)) {
            const behindId = rivalBehind.id;
            this.trigger("Presion Detras", false, {
              driver: shortName(rivalBehind.driver),
              gap: gapBehind.toFixed(1),
              recheck: () => {
                const me2 = this.lastSnap?.vehicles.find((v) => v.isPlayer);
                const r2 = this.lastSnap?.vehicles.find((v) => v.id === behindId);
                if (!me2 || !r2 || r2.inPits || r2.place !== me2.place + 1) return null;
                const g = r2.timeBehindLeader - me2.timeBehindLeader;
                if (g <= 0.05 || g > 0.9) return null;
                return { driver: shortName(r2.driver), gap: g.toFixed(1) };
              },
            });
            this.behindCloseTicks = 0;
          }
        } else {
          this.behindCloseTicks = 0;
          if (gapBehind > 1.2 || gapBehind <= 0.05) this.duels.end("behind");
        }

        // Encouragement #3: Successful defense (held rival <= 0.75s for >= 18s, then pulled gap >= 1.35s)
        if (gapBehind > 0.05 && gapBehind <= 0.75) {
          if (this.defendingRivalId !== rivalBehind.id) {
            this.defendingRivalId = rivalBehind.id;
            this.defendingRivalName = shortName(rivalBehind.driver);
            this.defendingSince = now;
          }
        } else if (
          this.defendingRivalId === rivalBehind.id &&
          gapBehind >= 1.2 &&
          now - this.defendingSince >= 12000
        ) {
          const defended = this.defendingRivalName || shortName(rivalBehind.driver);
          this.defendingRivalId = null;
          this.defendingSince = 0;
          this.trigger("Animo Defensa Exitosa", false, { driver: defended });
        } else if (this.defendingRivalId != null && this.defendingRivalId !== rivalBehind.id && gapBehind > 1.2) {
          this.defendingRivalId = null;
          this.defendingSince = 0;
        }
      } else {
        this.behindCloseTicks = 0;
        this.defendingRivalId = null;
        this.defendingSince = 0;
      }

      // Encouragement #5: Final push in closing minutes/laps while in a live battle
      if (!this.calledFinalPush && p.lapNumber >= 3) {
        const nearTimeEnd = s.timeRemaining > 30 && s.timeRemaining <= 240 && s.endEt >= 420;
        const nearLapEnd = s.maxLaps > 5 && s.maxLaps - (me.totalLaps ?? p.lapNumber) <= 3 && s.maxLaps - (me.totalLaps ?? p.lapNumber) >= 1;
        const inBattleAhead = Boolean(rivalAhead && !rivalAhead.inPits && me.timeBehindNext > 0.1 && me.timeBehindNext <= 2.5);
        const behindGapNow = rivalBehind && !rivalBehind.inPits ? rivalBehind.timeBehindLeader - me.timeBehindLeader : 99;
        const inBattleBehind = behindGapNow > 0.1 && behindGapNow <= 1.8;
        if ((nearTimeEnd || nearLapEnd) && (inBattleAhead || inBattleBehind)) {
          this.calledFinalPush = true;
          this.trigger("Animo Tramo Final");
        }
      }

      // Encouragement #4: Comeback in progress (>= 3 positions gained from race start)
      if (this.raceStartPlace != null && p.lapNumber >= 2 && !this.wasRecentlyInPits && now - this.lastPitExitTime > 20000) {
        const curPos = me.classPlace && me.classPlace > 0 ? me.classPlace : me.place;
        const gained = this.raceStartPlace - curPos;
        if (gained >= 3 && gained >= this.calledRemontadaAtGained + 3) {
          this.calledRemontadaAtGained = gained;
          this.trigger("Animo Remontada", false, { gained, place: curPos, classPlace: curPos });
        }
      }

      // Traffic ahead from different class or lapped
      if (rivalAhead && !rivalAhead.inPits && me.timeBehindNext > 0.05 && me.timeBehindNext < 1.4) {
        const isDifferentClass = rivalAhead.class && me.class && rivalAhead.class !== me.class;
        const isLapped = rivalAhead.totalLaps < me.totalLaps;
        if (isDifferentClass || isLapped) {
          this.trigger("Trafico Delante");
        }
      }

      // Timed race milestones (15, 10, 5, 2 minutes remaining)
      if (s.timeRemaining > 60 && s.endEt >= 600) {
        const minsLeft = Math.ceil(s.timeRemaining / 60);
        for (const m of [15, 10, 5, 2]) {
          if (minsLeft === m && s.timeRemaining <= m * 60 && s.timeRemaining > m * 60 - 15 && !this.calledTimeMilestones.has(m)) {
            this.calledTimeMilestones.add(m);
            this.trigger("Tiempo Restante", false, { mins: m });
            break;
          }
        }
      }
    }

    // Practice and qualifying: the time left (practice: "the qualifying comes next, bring the car
    // back whole") and the end of the clock (qualifying: the lap being driven still counts).
    if (me && (s.kind === "practice" || s.kind === "qualifying")) {
      const qualy = s.kind === "qualifying";
      // The same session restarted (the clock went up again): its calls start over.
      if (s.timeRemaining > this.prevTimeRemaining + 30 && this.prevTimeRemaining > 0) {
        this.calledTimeMilestones.clear();
        this.sessionClockEnded = false;
        this.calledQualyEnd = false;
      }
      if (this.prevTimeRemaining <= 0 && s.timeRemaining > 60) this.sessionClockEnded = false;
      if (s.timeRemaining > 60 && s.endEt >= 600) {
        const minsLeft = Math.ceil(s.timeRemaining / 60);
        for (const m of [10, 5, 2]) {
          if (minsLeft === m && s.timeRemaining > m * 60 - 15 && !this.calledTimeMilestones.has(m)) {
            this.calledTimeMilestones.add(m);
            this.trigger(qualy ? "Qualy Tiempo Restante" : "Practica Tiempo Restante", false, { mins: m });
            break;
          }
        }
      }
      if (this.prevTimeRemaining > 0 && s.timeRemaining <= 0 && s.endEt >= 300 && !this.sessionClockEnded) {
        this.sessionClockEnded = true;
        const pushing = !p.inPits && !p.lapInvalidated && (snap.timing.deltaPb == null || snap.timing.deltaPb < 1.5);
        if (qualy && pushing) this.trigger("Qualy Ultima Vuelta");
        else if (!qualy) this.trigger("Practica Fin");
      }
      this.prevTimeRemaining = s.timeRemaining;
    }

    // -------------------------------------------------------------------------
    // 5. PRIORITY 5: Lap Records, Overtakes, Mid-Race & Finish Result
    // -------------------------------------------------------------------------
    const completedLaps = me?.totalLaps ?? p.lapNumber;
    const pb = snap.timing.personalBest;

    // Encouragement #2: Recovery morale boost after an off-track / spin / sudden speed drop
    if (!p.inPits && s.phase === 5 && !this.hadFcy && p.lapNumber >= 1) {
      if (p.speed > 38) {
        this.highSpeedSeenAt = now;
      } else if (p.speed < 12 && this.highSpeedSeenAt > 0 && now - this.highSpeedSeenAt < 8000 && !this.wasRecentlyInPits) {
        this.incidentDetectedAt = now;
        this.lastMistakeAt = now;
        this.currentLapHadIncident = true;
        this.highSpeedSeenAt = 0;
      }
      // Track off-track excursions (grass=2, dirt=3, gravel=4 on >=2 wheels) as driver mistakes
      if (p.speed > 10 && Array.isArray(p.wheels)) {
        const offTrackWheels = p.wheels.filter((w) => w.surfaceType >= 2 && w.surfaceType <= 4).length;
        if (offTrackWheels >= 2) {
          this.lastMistakeAt = now;
          this.currentLapHadIncident = true;
        }
      }
      if (this.incidentDetectedAt > 0 && p.speed > 32 && now - this.incidentDetectedAt >= 4500 && now - this.incidentDetectedAt <= 25000) {
        this.incidentDetectedAt = 0;
        this.trigger("Animo Tras Error");
      } else if (this.incidentDetectedAt > 0 && now - this.incidentDetectedAt > 25000) {
        this.incidentDetectedAt = 0;
      }
    }

    // Lap milestone checks
    if (this.lastCompletedLaps >= 0 && completedLaps > this.lastCompletedLaps) {
      let triggeredBattleCall = false;

      // Qualifying: crossing the line after the out lap starts the push lap; after the clock
      // ended, the lap just finished was the last one: the final position.
      if (s.kind === "qualifying" && me) {
        this.qualyGoodLapCalled = false;
        if (this.sessionClockEnded && !this.calledQualyEnd) {
          this.calledQualyEnd = true;
          const place = me.classPlace || me.place;
          this.trigger("Qualy Fin", false, { place, classPlace: place });
        } else if (this.qualyOutLap && !p.inPits && !this.sessionClockEnded) {
          this.qualyOutLap = false;
          this.trigger("Qualy Vuelta Lanzada");
        }
      }

      // Encouragement #1 (Metronome consistency) & #6 (Clean stint streak)
      const finishedLapTime = snap.timing.lastLapTime;
      const wasCleanLap = !this.lastLapInvalidated && !this.currentLapHadIncident && !p.inPits && !this.wasRecentlyInPits && finishedLapTime > 20;
      if (wasCleanLap) {
        this.cleanLapStreak += 1;
        this.recentCleanLapTimes.push(finishedLapTime);
        if (this.recentCleanLapTimes.length > 4) this.recentCleanLapTimes.shift();

        if (this.cleanLapStreak === 8 || (this.cleanLapStreak > 8 && (this.cleanLapStreak - 8) % 10 === 0)) {
          triggeredBattleCall = true;
          this.trigger("Animo Stint Limpio", false, { laps: String(this.cleanLapStreak) });
        } else if (this.recentCleanLapTimes.length === 4) {
          const minT = Math.min(...this.recentCleanLapTimes);
          const maxT = Math.max(...this.recentCleanLapTimes);
          if (maxT - minT <= 0.45) {
            this.recentCleanLapTimes = [];
            triggeredBattleCall = true;
            this.trigger("Animo Metronomo", false, { laps: "4" });
          }
        }
      } else {
        this.cleanLapStreak = 0;
        this.recentCleanLapTimes = [];
      }
      // Opening Lap (Lap 1) outcome reaction in race
      if (s.kind === "race" && me && completedLaps === 1 && !this.calledLap1Summary && this.raceStartPlace != null) {
        this.calledLap1Summary = true;
        const curPos = me.classPlace && me.classPlace > 0 ? me.classPlace : me.place;
        const lap1 = classifyLap1Start({
          startPlace: this.raceStartPlace,
          currentPlace: curPos,
          hadIncident: this.currentLapHadIncident || now - this.lastMistakeAt < 35000,
        });
        if (lap1.event) {
          triggeredBattleCall = true;
          this.trigger(lap1.event, false, {
            place: curPos,
            classPlace: curPos,
            gained: lap1.gained,
            lost: lap1.lost,
          });
        }
      }

      this.currentLapHadIncident = false;

      // #3 Predicción de Caza / Defensa (lap-by-lap closing rate to rival ahead & behind)
      if (s.kind === "race" && me && !p.inPits && completedLaps >= 2) {
        const shortSurname = (full: string) => {
          const parts = full.trim().split(/\s+/);
          return parts.length > 1 ? parts[parts.length - 1] : full.trim() || "el rival";
        };
        const formatClosing = (sec: number) =>
          sec >= 1 ? `${sec.toFixed(1)} segundos` : `${Math.round(sec * 10)} décimas`;
        const formatLaps = (n: number) => (n === 1 ? "una vuelta" : `${n} vueltas`);

        const aheadCar = snap.vehicles.find((v) => v.place === me.place - 1);
        if (aheadCar && !aheadCar.inPits && me.timeBehindNext > 0.2 && me.timeBehindNext < 40) {
          const gapAhead = me.timeBehindNext;
          if (
            this.prevLapAheadId === aheadCar.id &&
            this.prevLapAheadGap != null &&
            !this.wasRecentlyInPits
          ) {
            const closing = this.prevLapAheadGap - gapAhead;
            if (
              closing >= 0.35 &&
              closing < 8 &&
              gapAhead >= 0.8 &&
              gapAhead <= 7.0 &&
              completedLaps - this.lastChaseCallLap >= 2
            ) {
              const estLaps = Math.max(1, Math.min(9, Math.round(gapAhead / closing)));
              this.lastChaseCallLap = completedLaps;
              triggeredBattleCall = true;
              this.trigger("Caza Rival", false, {
                driver: shortSurname(aheadCar.driver),
                delta: formatClosing(closing),
                laps: formatLaps(estLaps),
              });
            }
          }
          this.prevLapAheadId = aheadCar.id;
          this.prevLapAheadGap = gapAhead;
        } else {
          this.prevLapAheadId = null;
          this.prevLapAheadGap = null;
        }

        const behindCar = snap.vehicles.find((v) => v.place === me.place + 1);
        if (behindCar && !behindCar.inPits) {
          const gapBehind = behindCar.timeBehindLeader - me.timeBehindLeader;
          if (gapBehind > 0.2 && gapBehind < 40) {
            if (
              !triggeredBattleCall &&
              this.prevLapBehindId === behindCar.id &&
              this.prevLapBehindGap != null &&
              !this.wasRecentlyInPits
            ) {
              const closingBehind = this.prevLapBehindGap - gapBehind;
              if (
                closingBehind >= 0.35 &&
                closingBehind < 8 &&
                gapBehind >= 0.7 &&
                gapBehind <= 6.0 &&
                completedLaps - this.lastDefendCallLap >= 2
              ) {
                const estLaps = Math.max(1, Math.min(9, Math.round(gapBehind / closingBehind)));
                this.lastDefendCallLap = completedLaps;
                triggeredBattleCall = true;
                this.trigger("Defensa Rival", false, {
                  driver: shortSurname(behindCar.driver),
                  delta: formatClosing(closingBehind),
                  laps: formatLaps(estLaps),
                });
              }
            }
            this.prevLapBehindId = behindCar.id;
            this.prevLapBehindGap = gapBehind;
          } else {
            this.prevLapBehindId = null;
            this.prevLapBehindGap = null;
          }
        } else {
          this.prevLapBehindId = null;
          this.prevLapBehindGap = null;
        }
      }

      // Like a person on the wall: a word for a lap close to the best, and a pat on the back
      // after a long quiet spell when everything is going well.
      const newPb = pb > 0 && (this.lastBestLap === 0 || pb < this.lastBestLap - 0.001);
      if (!newPb && !triggeredBattleCall && wasCleanLap && me && completedLaps >= 3) {
        const offBest = pb > 0 ? finishedLapTime - pb : 99;
        const quietFor = Date.now() - aiEngineer.lastOnAirAt;
        if ((s.kind === "qualifying" || s.kind === "practice") && offBest > 0.001 && offBest <= 0.15) {
          triggeredBattleCall = true;
          this.trigger("Animo Casi Mejor", false, { delta: tenthsText(offBest) });
        } else if (s.kind === "race" && offBest > 0.001 && offBest <= 0.3) {
          triggeredBattleCall = true;
          this.trigger("Animo Buen Ritmo");
        } else if (s.kind === "race" && quietFor > 240_000 && (!this.placeLost || now - this.placeLost.at > 180_000)) {
          triggeredBattleCall = true;
          this.trigger("Animo Sigue Asi");
        }
      }
      if (newPb) {
        this.lastBestLap = pb;
        this.trigger("Mejor Vuelta");
      } else if (!triggeredBattleCall && s.kind === "race" && me && completedLaps >= 3 && completedLaps - this.lastSummaryLap >= 4) {
        // Periodic race pace/gap check every ~4 laps when not already celebrating a PB
        const aheadCar = snap.vehicles.find((v) => v.place === me.place - 1);
        if (aheadCar && me.timeBehindNext > 0.5 && me.timeBehindNext < 30) {
          const parts = aheadCar.driver.trim().split(/\s+/);
          const drv = parts.length > 1 ? parts[parts.length - 1] : aheadCar.driver.trim() || "el de delante";
          this.lastSummaryLap = completedLaps;
          this.trigger("Resumen Vuelta", false, {
            place: me.classPlace || me.place,
            classPlace: me.classPlace || me.place,
            driver: drv,
            gap: me.timeBehindNext.toFixed(1),
          });
        }
      }
      if (s.maxLaps > 0 && completedLaps === s.maxLaps - 1 && !this.calledLastLap) {
        this.calledLastLap = true;
        this.trigger("Ultima Vuelta");
      }
    }
    this.lastCompletedLaps = completedLaps;
    if (pb > 0 && this.lastBestLap === 0) this.lastBestLap = pb;

    // Sector completion check (PB Green & Session Best Purple)
    const curSessionKey = `${snap.source}|${s.track}|${s.code}`;
    if (curSessionKey !== this.sectorSessionKey) {
      this.sectorSessionKey = curSessionKey;
      this.mySessionBestSectors = [0, 0, 0];
      this.calledTimeMilestones.clear();
      this.qualyOutLap = false;
      this.qualyGoodLapCalled = false;
      this.sessionClockEnded = false;
      this.calledQualyEnd = false;
      this.lastSummaryLap = 0;
      this.lastAheadId = null;
      this.warnedTrackLimits = false;
      this.warnedVeLow = false;
      this.frontLockupCount = 0;
      this.rearLockupCount = 0;
      this.advisedLiftCoast = false;
      this.raceStartPlace = null;
      // Every race has its own start call (it stayed "called" after the first race of the run).
      this.calledRaceStart = false;
      this.lastPhase = null;
      this.tyresWereCold = false;
      this.tempAt = 0;
      this.brakeEma = 0;
      this.brakeHotArmed = true;
      this.tyreEma = 0;
      this.tyreColdSince = 0;
      this.tyreColdCalledLap = -99;
      this.tyreHotSince = 0;
      this.tyreWindowSince = 0;
      this.prevLapAheadId = null;
      this.prevLapAheadGap = null;
      this.prevLapBehindId = null;
      this.prevLapBehindGap = null;
      this.lastChaseCallLap = 0;
      this.lastDefendCallLap = 0;
      this.recentCleanLapTimes = [];
      this.cleanLapStreak = 0;
      // Opening Lap (Lap 1) outcome reaction in race
      if (s.kind === "race" && me && completedLaps === 1 && !this.calledLap1Summary && this.raceStartPlace != null) {
        this.calledLap1Summary = true;
        const curPos = me.classPlace && me.classPlace > 0 ? me.classPlace : me.place;
        const lap1 = classifyLap1Start({
          startPlace: this.raceStartPlace,
          currentPlace: curPos,
          hadIncident: this.currentLapHadIncident || now - this.lastMistakeAt < 35000,
        });
        if (lap1.event) {
          this.trigger(lap1.event, false, {
            place: curPos,
            classPlace: curPos,
            gained: lap1.gained,
            lost: lap1.lost,
          });
        }
      }

      this.currentLapHadIncident = false;
      this.highSpeedSeenAt = 0;
      this.incidentDetectedAt = 0;
      this.defendingRivalId = null;
      this.defendingRivalName = "";
      this.defendingSince = 0;
      this.calledRemontadaAtGained = 0;
      this.calledFinalPush = false;
      this.placeLost = null;
      this.lastEncouragementAt = -Infinity;
    }

    const curSector = p.sector;
    if (this.lastSector != null && this.lastSector !== curSector && !p.inPits && !p.lapInvalidated && p.speed > 25) {
      let completedSectorIdx = -1;
      let sectorTime = 0;

      if (this.lastSector === 1 && curSector === 2) {
        completedSectorIdx = 0;
        sectorTime = snap.timing.currentSectors[0];
      } else if (this.lastSector === 2 && curSector === 3) {
        completedSectorIdx = 1;
        sectorTime = snap.timing.currentSectors[1];
      } else if (this.lastSector === 3 && curSector === 1) {
        completedSectorIdx = 2;
        sectorTime = snap.timing.lastSectors[2];
      }

      if (completedSectorIdx >= 0 && sectorTime > 0.5) {
        const sectorNum = completedSectorIdx + 1;
        const prevMySessionBest = this.mySessionBestSectors[completedSectorIdx];
        const prevPb = snap.timing.personalBestSectors[completedSectorIdx];

        // Compute the fastest individual sector time among OTHER vehicles in the same class (or all others if no class)
        const myClass = me?.class || p.vehicleClass || "";
        let bestRivalSector = Infinity;
        for (const v of snap.vehicles) {
          if (v.isPlayer || v.id === p.id) continue;
          if (myClass && v.class && v.class !== myClass) continue;
          const candidates: number[] = [];
          if (completedSectorIdx === 0) {
            if (v.bestS1 > 0.5) candidates.push(v.bestS1);
            if (v.lastS1 > 0.5) candidates.push(v.lastS1);
            if (v.curS1 > 0.5) candidates.push(v.curS1);
          } else if (completedSectorIdx === 1) {
            if (v.bestS2 > v.bestS1 && v.bestS1 > 0.5) candidates.push(v.bestS2 - v.bestS1);
            if (v.lastS2 > v.lastS1 && v.lastS1 > 0.5) candidates.push(v.lastS2 - v.lastS1);
            if (v.curS2 > v.curS1 && v.curS1 > 0.5) candidates.push(v.curS2 - v.curS1);
          } else if (completedSectorIdx === 2) {
            if (v.bestLap > v.bestS2 && v.bestS2 > 0.5) candidates.push(v.bestLap - v.bestS2);
            if (v.lastLap > v.lastS2 && v.lastS2 > 0.5) candidates.push(v.lastLap - v.lastS2);
          }
          for (const c of candidates) {
            if (c > 0.5 && c < bestRivalSector) bestRivalSector = c;
          }
        }

        const hasRivalRef = Number.isFinite(bestRivalSector);
        const beatOwnSession = prevMySessionBest === 0 || sectorTime < prevMySessionBest - 0.002;
        const beatOwnPrevious =
          (prevMySessionBest > 0 && sectorTime < prevMySessionBest - 0.002) ||
          (prevPb > 0 && sectorTime < prevPb - 0.002);

        // Qualifying, into the last sector with a lap better than the best: "lo estás haciendo
        // fenomenal, tráela". Said instead of the sector call, and only if still true when it airs.
        const dPb = snap.timing.deltaPb;
        if (s.kind === "qualifying" && completedSectorIdx === 1 && !this.qualyGoodLapCalled && dPb != null && dPb < -0.05) {
          this.qualyGoodLapCalled = true;
          this.trigger("Qualy Vuelta Buena", false, {
            delta: tenthsText(-dPb),
            recheck: () => {
              const now2 = this.lastSnap;
              const d = now2?.timing.deltaPb;
              const pl = now2?.player;
              return d != null && d < 0 && pl && !pl.lapInvalidated && !pl.inPits && pl.sector === 3 ? { delta: tenthsText(-d) } : null;
            },
          });
        } else if (hasRivalRef && beatOwnSession && sectorTime < bestRivalSector - 0.002) {
          // Fastest sector of the entire session (among class rivals) -> PURPLE
          this.trigger("Sector Purpura", false, { sector: sectorNum });
        } else if (beatOwnPrevious) {
          // Improved personal sector time, but NOT faster than the class/session benchmark -> GREEN
          this.trigger("Sector Verde", false, { sector: sectorNum });
        }

        if (prevMySessionBest === 0 || sectorTime < prevMySessionBest) {
          this.mySessionBestSectors[completedSectorIdx] = sectorTime;
        }
      }
    }
    this.lastSector = curSector;

    // Lap invalidated / track limits
    if (p.lapInvalidated && !this.lastLapInvalidated && !p.inPits && p.speed > 25) {
      this.lastMistakeAt = now;
      this.trigger("Vuelta Cancelada");
    }
    this.lastLapInvalidated = p.lapInvalidated;

    // Mid-race milestone
    if (s.kind === "race" && !this.calledHalfRace) {
      if (s.maxLaps > 4 && completedLaps >= Math.floor(s.maxLaps / 2)) {
        this.calledHalfRace = true;
        this.trigger("Mitad Carrera");
      } else if (s.endEt > 0 && s.currentEt >= s.endEt / 2 && s.endEt >= 300) {
        this.calledHalfRace = true;
        this.trigger("Mitad Carrera");
      }
    }

    // Overtakes / position change on track with 2.4s settle window to distinguish
    // clean 1-car overtakes/losses from multi-car incident gains or mistake drops.
    if (s.kind === "race" && me && !p.inPits && p.lapNumber >= 1) {
      const curPlace = me.classPlace && me.classPlace > 0 ? me.classPlace : me.place;
      const pitSettled = !this.wasRecentlyInPits && now - this.lastPitExitTime > 15000;
      if (!pitSettled) {
        this.posPending = null;
        if (curPlace > 0) this.lastTrackPlace = curPlace;
      } else if (curPlace > 0) {
        if (this.lastTrackPlace !== null && this.lastTrackPlace > 0 && curPlace !== this.lastTrackPlace) {
          const gainedNow = this.lastTrackPlace - curPlace;
          let thisTickOnlyPit = false;
          if (gainedNow > 0) {
            const passedRivals = snap.vehicles.filter((v) => {
              if (v.isPlayer || v.class !== me.class) return false;
              const vp = v.classPlace && v.classPlace > 0 ? v.classPlace : v.place;
              return vp > curPlace && vp <= this.lastTrackPlace!;
            });
            thisTickOnlyPit = passedRivals.length > 0 && passedRivals.every((v) => v.inPits);
          }
          const incidentNow = this.hadYellow || now - this.lastIncidentAheadAt < 8000;
          const mistakeNow = now - this.lastMistakeAt < 10000 || p.speed < 16;

          if (!this.posPending) {
            this.posPending = {
              startPlace: this.lastTrackPlace,
              lastPlace: curPlace,
              firstAt: now,
              lastChangedAt: now,
              sawIncidentAhead: incidentNow,
              sawMistake: mistakeNow,
              allPitPasses: gainedNow > 0 && thisTickOnlyPit,
            };
          } else {
            this.posPending.lastPlace = curPlace;
            this.posPending.lastChangedAt = now;
            if (incidentNow) this.posPending.sawIncidentAhead = true;
            if (mistakeNow) this.posPending.sawMistake = true;
            this.posPending.allPitPasses = this.posPending.allPitPasses && gainedNow > 0 && thisTickOnlyPit;
          }
        }
        this.lastTrackPlace = curPlace;

        if (
          this.posPending &&
          (now - this.posPending.lastChangedAt >= 2400 || now - this.posPending.firstAt >= 4500)
        ) {
          const pending = this.posPending;
          this.posPending = null;
          const decision = classifyPositionChange({
            startPlace: pending.startPlace,
            endPlace: pending.lastPlace,
            playerMistake: pending.sawMistake || now - this.lastMistakeAt < 10000,
            incidentAhead: pending.sawIncidentAhead || this.hadYellow || now - this.lastIncidentAheadAt < 8000,
            onlyPitPasses: pending.allPitPasses,
          });
          let event: string | null = decision.event;
          if (event === "Posicion Perdida" || event === "Perdidas Por Fallo") {
            if (!this.placeLost || now - this.placeLost.at > 240_000) this.placeLost = { at: now, before: pending.startPlace };
            else this.placeLost.at = now;
          } else if ((event === "Posicion Ganada" || event === "Ganadas Incidente") && this.placeLost) {
            if (now - this.placeLost.at <= 240_000 && pending.lastPlace <= this.placeLost.before) event = "Posicion Recuperada";
            if (pending.lastPlace <= this.placeLost.before || now - this.placeLost.at > 240_000) this.placeLost = null;
          }
          if (event) {
            if (event === "Perdidas Por Fallo") {
              // Avoid firing a duplicate "Animo Tras Error" right after this specific recovery call
              this.incidentDetectedAt = 0;
            }
            this.trigger(event, false, {
              place: pending.lastPlace,
              classPlace: pending.lastPlace,
              gained: decision.gained,
              lost: decision.lost,
            });
          }
        }
      }
    } else if (p.inPits || s.kind !== "race") {
      this.posPending = null;
    }

    // Capture starting class position at race start (Lap 0/1) to measure positions gained/lost at finish
    if (s.kind === "race" && me && this.raceStartPlace == null && p.lapNumber <= 1) {
      const startPos = me.classPlace && me.classPlace > 0 ? me.classPlace : me.place;
      if (startPos > 0) this.raceStartPlace = startPos;
    }

    // Contextual Finish: separate leader crossing checkered flag (phase 8) from the player actually
    // crossing the finish line (me.finishStatus === 1), so results are never announced prematurely!
    const finishState = evaluateRaceFinishState(snap, me);
    if (finishState === "leader_finished" && !this.calledLeaderCheckered && !this.calledFinish) {
      this.calledLeaderCheckered = true;
      this.trigger("Bandera a Cuadros Lider");
    } else if (finishState === "player_finished" && !this.calledFinish) {
      this.calledFinish = true;
      this.calledLeaderCheckered = true;
      const finalPos = me?.classPlace && me.classPlace > 0 ? me.classPlace : (me?.place ?? 1);
      const gained = this.raceStartPlace != null ? this.raceStartPlace - finalPos : 0;
      const lost = gained < 0 ? Math.abs(gained) : 0;
      const ctx = { place: me?.place ?? finalPos, classPlace: finalPos, gained: Math.max(0, gained), lost };

      if (finalPos === 1) {
        this.trigger("Victoria", false, ctx);
      } else if (finalPos <= 3) {
        this.trigger("Podio", false, ctx);
      } else if (gained >= 2) {
        this.trigger("Final Remontada", false, ctx);
      } else if (lost >= 2) {
        this.trigger("Final Pesimista", false, ctx);
      } else if (finalPos <= 10) {
        this.trigger("Top 10", false, ctx);
      } else {
        this.trigger("Final Pesimista", false, { ...ctx, lost: Math.max(1, lost) });
      }
    } else if (finishState === "running" && s.phase < 7) {
      this.calledFinish = false;
      this.calledLeaderCheckered = false;
    }
  }
}

export const spotter = new SpotterEngine();

// Dev only: a hot update of this module would start a second copy next to the old one (two
// engineers or spotters talking at once, listeners twice): reload the page instead.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
