import { VARIETY } from "./spotterVariety";
export type EngineerPersonality = "wec_pro" | "motivator" | "strategist" | "streamer_hype" | string;

export interface SpotterEventContext {
  place?: number;
  classPlace?: number;
  sector?: number;
  driver?: string;
  gap?: string;
  temp?: number;
  wear?: number;
  wheel?: string;
  mins?: number;
  laps?: string;
  advice?: string;
  gained?: number;
  lost?: number;
  delta?: string;
  wet?: number;
  count?: number;
  classLabel?: string;
  eta?: number;
  axle?: string;
  reason?: string;
  /** True only when live telemetry shows the driver actually needs to save fuel/VE. */
  needsSave?: boolean;
  /** True when the current car uses Virtual Energy (Hypercar/LMGT3). */
  hasVe?: boolean;
  /**
   * Called when the call finally gets the radio (it may have waited): the data as it is now, or
   * null if it is no longer true (the rival dropped back, the traffic went by). Then it is not said.
   */
  recheck?: () => SpotterEventContext | null;
}

export const EDITABLE_SPOTTER_EVENTS: { key: string; label: string; hint?: string }[] = [
  { key: "Salida a Pista", label: "Salida a Pista (Motivación inicial)" },
  { key: "Salida Carrera", label: "Salida de Carrera (Semáforo verde)" },
  { key: "Coche Izquierda", label: "Coche a la Izquierda" },
  { key: "Coche Derecha", label: "Coche a la Derecha" },
  { key: "Tres en Paralelo", label: "Tres en Paralelo" },
  { key: "Libre", label: "Libre (Costados despejados)" },
  { key: "Bandera Amarilla", label: "Bandera Amarilla" },
  { key: "Full Course Yellow", label: "Full Course Yellow (FCY)" },
  { key: "Bandera Azul", label: "Bandera Azul" },
  { key: "Bandera Verde", label: "Bandera Verde" },
  { key: "Entrada Boxes", label: "Entrada a Boxes" },
  { key: "Salida Boxes", label: "Salida de Boxes" },
  { key: "Salida Pit Lane", label: "Fin de Pit Lane" },
  { key: "Parada Exitosa", label: "Parada Exitosa" },
  { key: "Box Esta Vuelta", label: "Box en Esta Vuelta" },
  { key: "Gomas en Ventana", label: "Gomas en Ventana (Grip óptimo)" },
  { key: "Caza Rival", label: "Predicción de Caza (Recortando al de delante)", hint: "Variables: {driver}, {delta}, {laps}" },
  { key: "Defensa Rival", label: "Predicción de Defensa (Rival acercándose)", hint: "Variables: {driver}, {delta}, {laps}" },
  { key: "Sector Verde", label: "Sector Verde", hint: "Variables: {sector}" },
  { key: "Sector Purpura", label: "Sector Púrpura", hint: "Variables: {sector}" },
  { key: "Posicion Ganada", label: "Posición Ganada (Adelantamiento)", hint: "Variables: {place}" },
  { key: "Ganadas Incidente", label: "Posiciones Ganadas (Incidente / Múltiples)", hint: "Variables: {place}, {gained}" },
  { key: "Posicion Perdida", label: "Posición Perdida (Duelo en pista)", hint: "Variables: {place}" },
  { key: "Perdidas Por Fallo", label: "Posiciones Perdidas (Fallo / Múltiples)", hint: "Variables: {place}, {lost}" },
  { key: "Victoria", label: "Final: Victoria (P1)" },
  { key: "Podio", label: "Final: Podio (P2 / P3)", hint: "Variables: {place}" },
  { key: "Final Remontada", label: "Final: Enhorabuena / Remontada", hint: "Variables: {place}, {gained}" },
  { key: "Final Pesimista", label: "Final: Pesimista (Posiciones perdidas)", hint: "Variables: {place}, {lost}" },
  { key: "Animo Metronomo", label: "Ánimo: Racha de metrónomo (consistencia)", hint: "Variables: {laps}" },
  { key: "Animo Tras Error", label: "Ánimo: Recuperación tras error o salida" },
  { key: "Animo Defensa Exitosa", label: "Ánimo: Defensa aguantada con éxito", hint: "Variables: {driver}" },
  { key: "Animo Remontada", label: "Ánimo: Remontada en marcha", hint: "Variables: {gained}, {place}" },
  { key: "Animo Tramo Final", label: "Ánimo: Empujón en tramo final de carrera" },
  { key: "Animo Stint Limpio", label: "Ánimo: Stint largo limpio sin errores", hint: "Variables: {laps}" },
  { key: "Salida Limpia Ganando", label: "Vuelta 1: Salida limpia ganando puestos", hint: "Variables: {gained}, {place}" },
  { key: "Salida Limpia Solida", label: "Vuelta 1: Salida limpia manteniendo puesto", hint: "Variables: {place}" },
  { key: "Salida Caotica", label: "Vuelta 1: Salida caótica o con pérdida", hint: "Variables: {lost}, {place}" },
  { key: "Posicion Recuperada", label: "Ánimo: Posición recuperada (se la devuelves)", hint: "Variables: {place}" },
  { key: "Animo Buen Ritmo", label: "Ánimo: Vuelta muy cerca de tu mejor tiempo" },
  { key: "Animo Casi Mejor", label: "Ánimo: Casi mejoras (clasificación y libres)", hint: "Variables: {delta} (p. ej. «dos décimas»)" },
  { key: "Animo Sigue Asi", label: "Ánimo: Vas bien (tras un rato sin hablar)" },
  { key: "Ultima Vuelta", label: "Última vuelta" },
  { key: "Practica Tiempo Restante", label: "Práctica: quedan 10 / 5 / 2 min", hint: "Variables: {mins}" },
  { key: "Practica Fin", label: "Práctica: se acaba el tiempo" },
  { key: "Qualy Salida", label: "Clasificación: sales de boxes" },
  { key: "Qualy Vuelta Lanzada", label: "Clasificación: empieza la vuelta lanzada" },
  { key: "Qualy Vuelta Buena", label: "Clasificación: vuelta rápida en marcha", hint: "Variables: {delta} (lo que mejoras, p. ej. «dos décimas»)" },
  { key: "Qualy Tiempo Restante", label: "Clasificación: quedan 10 / 5 / 2 min", hint: "Variables: {mins}" },
  { key: "Qualy Ultima Vuelta", label: "Clasificación: se acaba el reloj" },
  { key: "Qualy Fin", label: "Clasificación: posición final", hint: "Variables: {place}" },
  { key: "Duelo Rueda a Rueda", label: "Batalla larga rueda a rueda", hint: "Variables: {driver}" },
  { key: "Batalla Ganada", label: "Batalla larga ganada (Adelantamiento trabajado)", hint: "Variables: {driver}, {place}" },
  { key: "Cambiar a Lluvia", label: "Estrategia lluvia: entrar a montar lluvia", hint: "Variables: {wet}" },
  { key: "Cambiar a Slicks", label: "Estrategia lluvia: entrar a montar slicks", hint: "Variables: {wet}" },
  { key: "Trafico Rapido Detras", label: "Tráfico multicategoría: prototipos doblando detrás", hint: "Variables: {count}, {classLabel}, {eta}" },
  { key: "Trafico Lento Delante", label: "Tráfico lento delante (categoría que alcanzas)", hint: "Variable: {classLabel} (p. ej. «un GT3», «dos LMP3»)" },
  { key: "Degradacion Desequilibrada", label: "Coaching: desgaste desigual delantero vs trasero", hint: "Variables: {axle}, {advice}" },
  { key: "Ventana Parada", label: "Estrategia: pre-aviso de ventana de parada (2 vueltas)", hint: "Variables: {laps}, {reason}, {advice}" },
  { key: "Bandera a Cuadros Lider", label: "Bandera a cuadros para el líder (aún te falta cruzar meta)" },
];

type PhraseBank = Partial<Record<string, string[]>>;

const PHRASES: Record<string, PhraseBank> = {
  wec_pro: {
    "Coche Izquierda": [
      "Coche a la izquierda.",
      "Tienes coche por la izquierda, mantén tu línea.",
      "Izquierda ocupada, aguanta por fuera.",
    ],
    "Coche Derecha": [
      "Coche a la derecha.",
      "Tienes coche por la derecha, deja espacio.",
      "Derecha ocupada, mantén la trazada.",
    ],
    "Tres en Paralelo": [
      "Cuidado, tres en paralelo.",
      "Tres coches en paralelo, máxima precaución.",
    ],
    "Libre": [
      "Libre.",
      "Despejado por ambos lados.",
      "Pista libre, puedes cerrar.",
    ],
    "Libre Detras": [
      "Libre, se queda detrás.",
      "Bien, ya se ha colocado detrás. Puedes volver a tu trazada.",
      "Libre, lo tienes detrás.",
    ],
    "Libre Adelantado": [
      "Libre, ya lo has pasado.",
      "Hecho, lo tienes detrás. Libre.",
      "Libre, adelantamiento completado.",
    ],
    "Libre Te Pasa": [
      "Libre, se ha ido delante.",
      "Te ha pasado. Libre, ahora a por él.",
      "Libre, sigue delante de ti.",
    ],
    "Salida a Pista": [
      "Radio check, te recibo alto y claro. Calienta gomas y frenos con progresividad.",
      "En pista. Todo verificado en telemetría, construye el ritmo paso a paso.",
      "Radio activa. Temperatura en ascenso, primeras vueltas limpias para meter gomas en ventana.",
    ],
    "Salida Carrera": [
      "Luces fuera, estamos en carrera. Cabeza fría en la primera curva.",
      "Arrancamos. Protege el interior y evita incidentes en la primera vuelta.",
    ],
    "Bandera Amarilla": [
      "Atención, bandera amarilla delante. Levanta ligeramente y vigila coches detenidos.",
      "Bandera amarilla en pista, precaución, prohibido adelantar.",
      "Precaución, incidente por delante con bandera amarilla.",
    ],
    "Full Course Yellow": [
      "Full Course Yellow activo. Reduce a ochenta kilómetros por hora y activa el limitador.",
      "Atención, procedimiento de Full Course Yellow. Controla la velocidad de inmediato.",
    ],
    "Bandera Azul": [
      "Bandera azul, coche más rápido aproximándose por detrás.",
      "Tráfico rápido detrás con bandera azul, mantén línea predecible.",
      "Bandera azul, facilita el paso en la próxima recta sin perder ritmo.",
    ],
    "Bandera Verde": [
      "Bandera verde, pista libre.",
      "Pista despejada, bandera verde, vuelve a ritmo de carrera.",
      "Verde en pista, gas a fondo.",
    ],
    "Bandera Negra": [
      "Atención, dirección de carrera nos ha impuesto una penalización.",
      "Tenemos sanción pendiente, revisaremos cuándo cumplirla.",
    ],
    "Vuelta Cancelada": [
      "Vuelta anulada por límites de pista. Enfría gomas y prepara la siguiente.",
      "Tiempo borrado por exceder límites de pista, céntrate en la próxima vuelta.",
    ],
    "Entrada Boxes": [
      "Entrando a calle de boxes, vigila la línea y activa el limitador.",
      "En pit lane, controla la velocidad hasta tu box.",
    ],
    "Salida Boxes": [
      "Saliendo de boxes, atención a la línea blanca y al tráfico en recta.",
      "De vuelta a pista, respeta la salida del pit lane.",
    ],
    "Salida Pit Lane": [
      "Fin de pit lane, quita el limitador. Gas a fondo.",
      "Línea de boxes superada, limitador fuera, empuja.",
    ],
    "Parada Exitosa": [
      "Buena parada de boxes. Coche listo, a marcar ritmo.",
      "Servicio completado limpio. Calienta gomas en esta vuelta de salida.",
    ],
    "Limitador Pit": [
      "Limitador activado.",
      "Velocidad de pit lane bloqueada.",
    ],
    "Box Esta Vuelta": [
      "Box en esta vuelta, combustible en reserva crítica.",
      "Entra a boxes al final de esta vuelta, vamos justos de combustible.",
    ],
    "Combustible Bajo": [
      "Quedan dos vueltas de combustible, prepara ventana de parada.",
      "Nivel de combustible bajo, dos vueltas de margen.",
    ],
    "Sector Verde": [
      "Sector {sector} en verde, mejora personal.",
      "Buen sector {sector}, estás bajando tu tiempo.",
    ],
    "Sector Purpura": [
      "Sector {sector} en púrpura, récord de sesión.",
      "Récord absoluto en el sector {sector}, excelente ritmo.",
    ],
    "Mejor Vuelta": [
      "¡Eso es! Mejor vuelta.",
      "¡Vueltón! Tu mejor tiempo.",
      "Mejor vuelta personal. Así, así.",
      "Ahí la tienes, tu mejor vuelta. Muy bien.",
    ],
    "Posicion Ganada": [
      "¡Eso es! Bien hecho, P{place}.",
      "¡Dentro! Muy limpio, ya eres P{place}.",
      "¡Muy bien! P{place}. Ahora abre hueco.",
      "Qué bien lo has hecho. P{place}, a por el siguiente.",
    ],
    "Ganadas Incidente": [
      "Bien sorteado el lío de delante, ganas {gained} posiciones y subes a P{place}.",
      "Gran reflejo evitando el incidente, avanzas {gained} puestos hasta P{place}. Mantén la calma.",
      "Has aprovechado bien el incidente delante, {gained} posiciones arriba hasta P{place}. A consolidar.",
    ],
    "Posicion Perdida": [
      "Posición perdida, bajas a P{place}. Ánimo, mantén la calma y recupera ritmo.",
      "Te han superado, estás P{place}. Sin nervios, quédate cerca y prepara la réplica.",
      "Bajas a P{place}, buen duelo igualmente. Cabeza fría que tienes ritmo para devolvérsela.",
    ],
    "Perdidas Por Fallo": [
      "Hemos perdido {lost} posiciones por ese fallo, estás en P{place}. Respira, borrón y cuenta nueva.",
      "Error caro, bajas {lost} puestos hasta P{place}. Cabeza fría, limpia los neumáticos y a remontar.",
      "Ánimo, han sido {lost} posiciones cedidas hasta P{place}. Queda carrera, vuelve a tu ritmo base.",
    ],
    "Daños Coche": [
      "Atención, detectamos daños en el coche. Evalúa el equilibrio en la siguiente curva.",
      "Hemos sufrido un toque, revisa sensaciones de dirección y aerodinámica.",
    ],
    "Lluvia Inminente": [
      "Empiezan a caer gotas en pista, extrema la precaución en frenada.",
      "Lluvia detectada en el circuito, vigila el agarre en los pianos.",
    ],
    "Frenos Calientes": [
      "Atención, discos de freno a {temp} grados. Mueve el reparto o refrigera en recta.",
      "Temperatura de frenos alta, {temp} grados, cuida las frenadas fuertes.",
    ],
    "Desgaste Neumaticos": [
      "Aviso de desgaste: la {wheel} baja al {wear} por ciento, gestiona el apoyo.",
      "Goma {wheel} al {wear} por ciento, evita deslizar en curva lenta.",
    ],
    "Aviso Limites Pista": [
      "Cuidado con los límites de pista, un aviso más y nos cae penalización.",
      "Estás al límite de track limits, mete el coche por lo negro para evitar sanción.",
    ],
    "Energia Virtual Baja": [
      "Energía virtual baja, quedan {laps} vueltas de margen. Prepara entrada a boxes.",
      "Atención a la energía virtual, {laps} vueltas restantes antes de parar.",
    ],
    "Rival Boxes": [
      "{driver} acaba de entrar a boxes. Tienes pista limpia, empuja para el overcut.",
      "El coche de delante, {driver}, entra a pit lane. Sube el ritmo en esta vuelta.",
    ],
    "Tiempo Restante": [
      "Quedan {mins} minutos de carrera, mantén el ritmo.",
      "Entramos en los últimos {mins} minutos de sesión, máxima concentración.",
    ],
    "Motor Caliente": [
      "Temperatura de motor elevada, sal del rebufo en recta para refrigerar.",
      "Atención, motor sobrecalentado, busca aire limpio.",
    ],
    "Coche Delante Cerca": [
      "Tienes a {driver} a {gap} segundos, a tiro de rebufo.",
      "{driver} delante a {gap} segundos, prepárale el adelantamiento.",
    ],
    "Presion Detras": [
      "{driver} viene pegado detrás a {gap} segundos, cubre el interior.",
      "Atención detrás, {driver} a {gap} segundos, defiende tu posición.",
    ],
    "Resumen Vuelta": [
      "Buen ritmo. Vas P{place}, {driver} delante a {gap} segundos.",
      "Ritmo constante en P{place}, diferencia de {gap} segundos con {driver}.",
    ],
    "Bloqueo Repetido": [
      "Segundo bloqueo seguido. {advice} para estabilizar la frenada.",
      "Estás bloqueando en frenada, {advice}.",
    ],
    "Lift And Coast": [
      "Haz lift and coast en las rectas largas, ahorrando {laps} vueltas evitas una parada extra.",
      "Ahorro de energía: levanta antes de frenar, con {laps} vueltas de ahorro llegamos sin parar.",
    ],
    "Victoria": [
      "Bandera a cuadros, victoria, P1. Carrera impecable de principio a fin, enhorabuena de todo el equipo.",
    ],
    "Podio": [
      "Bandera a cuadros, podio en P{place}. Excelente resultado y puntos muy valiosos para el equipo.",
    ],
    "Final Remontada": [
      "Enhorabuena, gran remontada de {gained} posiciones hasta P{place}. Muy buen trabajo en pista.",
      "Bandera a cuadros en P{place}, {gained} puestos ganados desde salida. Carrera muy sólida.",
    ],
    "Final Pesimista": [
      "Bandera a cuadros en P{place}. Hemos perdido {lost} posiciones hoy, día complicado para olvidar. Trae el coche a boxes.",
      "Terminamos P{place}, {lost} puestos abajo respecto a salida. Toca analizar qué ha fallado hoy.",
    ],
    "Gomas en Ventana": [
      "Gomas en ventana óptima, ya tienes grip para empujar.",
      "Temperatura de neumáticos perfecta, pista tuya, ya puedes apretar.",
    ],
    "Caza Rival": [
      "Le estás recortando {delta} por vuelta a {driver}. A este ritmo en {laps} lo tienes encima.",
      "Ritmo muy superior al de {driver}, recortas {delta} por vuelta. En {laps} estás en zona de ataque.",
    ],
    "Defensa Rival": [
      "Atención, {driver} viene {delta} más rápido por vuelta. En {laps} estará encima, prepara defensa.",
      "{driver} te recorta {delta} por vuelta por detrás. Mantén la calma y prepara la defensa en {laps}.",
    ],
    "Animo Metronomo": [
      "Qué constancia, {laps} vueltas clavadas. Me encanta.",
      "Pareces un reloj. {laps} vueltas casi idénticas, muy bien.",
      "Tiempos clavados vuelta tras vuelta. Así se gana una carrera.",
    ],
    "Animo Tras Error": [
      "Tranquilo, ya está. Respira y a lo nuestro.",
      "No pasa nada, eso le pasa a cualquiera. Siguiente curva.",
      "Olvídalo ya. Queda mucha carrera y tienes ritmo.",
      "Ya pasó. Cabeza fría, que lo estás haciendo bien.",
    ],
    "Animo Defensa Exitosa": [
      "¡Bien defendido! {driver} ya se queda atrás.",
      "Qué bien has aguantado a {driver}. Respira, ya tienes aire.",
      "Defensa de libro. {driver} se descuelga.",
    ],
    "Animo Remontada": [
      "¡Vaya remontada! {gained} puestos ya, P{place}.",
      "{gained} posiciones arriba, P{place}. Esto pinta muy bien.",
      "Sigue así, que vas lanzado. Ya eres P{place}.",
    ],
    "Animo Tramo Final": [
      "Últimas vueltas. Lo estás haciendo muy bien, aguanta un poco más.",
      "Ya casi está. Concentración y a cerrarlo.",
      "Tramo final. Tú puedes, sin errores hasta la bandera.",
    ],
    "Animo Stint Limpio": [
      "{laps} vueltas sin un fallo. Qué tanda más buena.",
      "Stint perfecto, {laps} vueltas limpias. Así da gusto.",
      "Ni un error en {laps} vueltas. Sigue así.",
    ],
    "Salida Limpia Ganando": [
      "Gran primera vuelta, limpia y {gained} posiciones ganadas hasta P{place}. Enhorabuena, ahora asienta tu ritmo.",
      "Salida impecable, sin un toque y {gained} puestos arriba hasta P{place}. Buen trabajo.",
    ],
    "Salida Limpia Solida": [
      "Primera vuelta limpia en P{place}, sin sustos ni toques. Ahora a coger ritmo de carrera.",
      "Bien sobrevivida la primera vuelta en P{place}. Coche intacto, empieza tu carrera.",
    ],
    "Salida Caotica": [
      "Vuelta uno complicada en P{place}, ánimo. Cabeza fría que queda toda la carrera para remontar.",
      "Inicio difícil, estás P{place} tras ese lío inicial. Respira, asienta el coche y a recuperar.",
    ],
    "Duelo Rueda a Rueda": [
      "Llevas una batalla muy intensa con {driver}. Respira, cuida la salida de curva y fuerza su error.",
      "Duelo largo rueda a rueda con {driver}. Cabeza fría, elige bien dónde atacar o cerrar.",
    ],
    "Batalla Ganada": [
      "Enhorabuena, qué batalla te has llevado contra {driver}, ya eres P{place}. Ahora abre hueco.",
      "Duelo ganado frente a {driver}, P{place}. Muy trabajado, consolida ahora un segundo de margen.",
    ],
    "Cambiar a Lluvia": [
      "La pista ya está al {wet} por ciento de agua y vas con secos. Te recomiendo entrar a montar gomas de lluvia.",
      "Atención estrategia: pista al {wet} por ciento mojada. Es el momento de entrar a cambiar a neumáticos de lluvia.",
    ],
    "Cambiar a Slicks": [
      "La pista ha bajado al {wet} por ciento de humedad y ya no llueve. Es ventana clara para entrar a slicks.",
      "Estrategia: pista secándose al {wet} por ciento. Te recomiendo parar y montar neumáticos de seco.",
    ],
    "Trafico Rapido Detras": [
      "Atención retrovisores, vienen {count} {classLabel} doblándote en {eta} segundos. Mantén tu trazada predecible.",
      "Tráfico rápido por detrás: {count} {classLabel} a {eta} segundos, facilita el paso sin salirte de tu línea.",
    ],
    "Degradacion Desequilibrada": [
      "Telemetría de gomas: estás cargando bastante más el eje {axle}. Te sugiero: {advice}.",
      "Aviso de degradación en el eje {axle}. Para equilibrar el stint, {advice}.",
    ],
    "Ventana Parada": [
      "Pre-aviso de estrategia: te quedan {laps} vueltas de {reason}. En breve toca parar; {advice}.",
      "Se abre tu ventana de parada en {laps} vueltas por {reason}. Referencia de neumáticos: {advice}.",
    ],
    "Bandera a Cuadros Lider": [
      "Bandera a cuadros para el líder. Mantén la concentración y completa esta vuelta hasta meta.",
      "El líder ya ha terminado la carrera, aún te falta cruzar meta. Trae el coche limpio.",
    ],
    "Posicion Recuperada": [
      "¡Se la has devuelto! P{place} otra vez.",
      "¡Eso es! Recuperas el puesto, P{place}.",
      "Muy bien, ya lo tienes otra vez detrás. P{place}.",
      "¡Bien! Lo que era nuestro vuelve. P{place}.",
    ],
    "Animo Buen Ritmo": [
      "Buena vuelta, muy cerca de tu mejor. Ese es el ritmo.",
      "Muy buen tiempo. Sigue así.",
      "Qué buena vuelta. Mantén eso.",
      "Ese ritmo es muy bueno, sigue igual.",
      "Bien, bien. Vuelta muy rápida.",
    ],
    "Animo Casi Mejor": [
      "Casi, a {delta} de tu mejor. La siguiente sale.",
      "Uf, por {delta}. Está ahí, vuelve a intentarlo.",
      "Muy cerca, {delta}. Tienes la vuelta en las manos.",
      "A {delta} de tu mejor. Ya casi, sigue apretando.",
    ],
    "Animo Sigue Asi": [
      "Vas muy bien, sigue así.",
      "Todo en orden por aquí. Gran trabajo.",
      "Por aquí todo perfecto. Tú a lo tuyo.",
      "Buen trabajo hasta ahora. Sigue con ese ritmo.",
      "Te veo muy cómodo. Sigue así.",
      "El coche va bien y tú mejor. Seguimos.",
      "Muy bien todo. Aquí estamos si necesitas algo.",
    ],
    "Ultima Vuelta": [
      "Última vuelta. Tráela a casa.",
      "Última vuelta, dalo todo hasta la bandera.",
      "Última. Limpia y sin riesgos hasta la bandera.",
      "Última vuelta, vamos. Una más y en casa.",
    ],
    // Practice and qualifying
    "Practica Tiempo Restante": [
      "Quedan {mins} minutos de práctica. Luego viene la clasificación: tráeme el coche entero.",
      "{mins} minutos para acabar la práctica. Nada de riesgos, que el coche llegue perfecto a la clasificación.",
      "Quedan {mins} minutos. Ve pensando en la clasificación y cuida el coche, lo queremos entero.",
      "Últimos {mins} minutos de práctica. Termina lo que estés probando y tráelo sano.",
      "Quedan {mins} minutos de práctica. Estate preparado, que después toca clasificar.",
    ],
    "Practica Fin": [
      "Se acabó la práctica. Tráelo con calma, que lo queremos perfecto para la clasificación.",
      "Fin de la práctica, buen trabajo. Entra tranquilo y sin tocar nada.",
      "Bandera en la práctica. Vuelve despacio, ahora a preparar la clasificación.",
    ],
    "Qualy Salida": [
      "Vamos allá. Rápidos, pero estables. Calienta bien las gomas en la vuelta de salida.",
      "Fuera de boxes. Tenemos que ser rápidos, pero estables. Tú puedes.",
      "Coche en pista. Prepara bien la vuelta, sin prisas en la de salida.",
      "Vamos, a por la vuelta. Rápido pero limpio, como tú sabes.",
      "Sal con calma, gomas a temperatura y luego a por todas.",
      "Venga, que esto es lo tuyo. Vuelta de salida tranquila y luego a fondo.",
    ],
    "Qualy Vuelta Lanzada": [
      "Vuelta lanzada. A por ella.",
      "Empieza la buena. Rápido, pero estable.",
      "Vamos, esta es la vuelta. Limpia y con cabeza.",
      "Lanzada. Confía en ti y empuja.",
      "Allá vamos. Frena fuerte y sal limpio.",
      "Esta cuenta. Vamos, que tienes ritmo.",
    ],
    "Qualy Vuelta Buena": [
      "Lo estás haciendo fenomenal. Tráela a casa.",
      "Vuelta buena, {delta} por debajo. Acábala, simplemente acábala.",
      "Vas mejorando, {delta}. Sin riesgos, tráela.",
      "Muy bien, vuelta rápida. Último sector limpio y ya está.",
      "Fenomenal. Ahora solo tráela, nada de inventos.",
      "Qué vuelta. Termínala tranquilo, ya la tienes.",
    ],
    "Qualy Tiempo Restante": [
      "Quedan {mins} minutos de clasificación. Cabeza fría, cada vuelta cuenta.",
      "{mins} minutos para el final de la clasificación. Rápido, pero limpio.",
      "Quedan {mins} minutos. Busca tu hueco y prepara la vuelta.",
      "{mins} minutos de clasificación. Confía en lo que has hecho, que hay vuelta.",
    ],
    "Qualy Ultima Vuelta": [
      "Se acaba el reloj: esta es la última. Dalo todo.",
      "Tiempo cumplido, la vuelta que llevas cuenta. ¡A por ella!",
      "Última oportunidad. Vamos, que la tienes.",
    ],
    "Qualy Fin": [
      "Fin de la clasificación: sales P{place} de tu clase. Buen trabajo.",
      "Bandera. P{place} de tu clase en parrilla. Tráelo con calma.",
      "Se acabó la clasificación. Sales P{place}. Ahora a por la carrera.",
    ],
  },

  motivator: {
    "Coche Izquierda": [
      "Coche a la izquierda, aguanta firme ahí.",
      "Lo tienes a tu izquierda, mantén tu sitio.",
    ],
    "Coche Derecha": [
      "Coche a la derecha, defiende tu línea.",
      "Por la derecha, aguanta limpio ahí.",
    ],
    "Tres en Paralelo": [
      "Cuidado, tres en paralelo, templanza y cabeza fría.",
      "Tres coches a la vez, respira y sal vivo de esta.",
    ],
    "Libre": [
      "Libre, dale gas.",
      "Despejado, a empujar.",
    ],
    "Salida a Pista": [
      "Vamos allá campeón, radio perfecta. Calienta bien esas gomas y a disfrutar en pista.",
      "Sales a pista, confía en tu ritmo. Haz dos vueltas limpias y luego a volar.",
      "Todo listo en el coche, hoy es tu día. Concentración máxima y a por todas.",
    ],
    "Salida Carrera": [
      "Luces fuera, vamos con todo. Primera curva limpia y a ganar posiciones.",
      "Arrancamos, corazón caliente y cabeza fría. A por ellos.",
    ],
    "Bandera Amarilla": [
      "Ojo, bandera amarilla delante, no arriesgues aquí.",
      "Amarilla en pista, levanta un punto y pasa seguro.",
      "Precaución delante con bandera amarilla, salva el coche.",
    ],
    "Full Course Yellow": [
      "Full Course Yellow en pista, baja a ochenta y aprovecha para respirar.",
      "Atención, Full Course Yellow, limitador puesto y concentración.",
    ],
    "Bandera Azul": [
      "Bandera azul, viene coche rápido detrás, déjalo pasar limpio sin perder tiempo.",
      "Tráfico rápido detrás con bandera azul, facilita el paso y sigue a lo tuyo.",
    ],
    "Bandera Verde": [
      "Bandera verde, pista libre, gas a fondo.",
      "Verde en pista, vuelve a atacar ahora.",
    ],
    "Entrada Boxes": [
      "Entrando a boxes, clava esa frenada y pon el limitador.",
      "En pit lane, tranquilo y preciso hasta la marca.",
    ],
    "Salida Boxes": [
      "Saliendo de boxes, cuidado con la línea blanca y a remontar.",
      "De vuelta a la batalla, ojo al tráfico al incorporarte.",
    ],
    "Salida Pit Lane": [
      "Fin de pit lane, quita el limitador y gas a fondo, vamos.",
      "Pista abierta, limitador fuera, enséñales tu ritmo.",
    ],
    "Parada Exitosa": [
      "Paradón del equipo, coche listo y gomas frescas. A comerse la pista.",
      "Parada limpia y rapidísima, ahora a volar.",
    ],
    "Sector Verde": [
      "Sector {sector} en verde, así se hace, sigue empujando.",
      "Muy bien ese sector {sector}, estás volando.",
    ],
    "Sector Purpura": [
      "Sector {sector} en púrpura, qué barbaridad de ritmo llevas.",
      "Récord en el sector {sector}, nadie te sigue hoy.",
    ],
    "Mejor Vuelta": [
      "Vueltón, mejor tiempo personal, sigue así.",
      "Brutal esa vuelta, nuevo récord personal.",
    ],
    "Posicion Ganada": [
      "Enhorabuena campeón, qué adelantamiento, ya estás en P{place}. Ahora a abrir hueco.",
      "Toma ya, P{place}. Qué bien la has metido, sigue apretando que tienes ritmo de sobra.",
      "Brutal esa maniobra, subes a P{place}. Estás volando hoy.",
    ],
    "Ganadas Incidente": [
      "Qué manos para librar ese lío, ganas {gained} posiciones de golpe hasta P{place}.",
      "A río revuelto, {gained} puestos arriba y ya eres P{place}. Bien vista esa escapada.",
      "Has salido limpio del caos y subes {gained} posiciones hasta P{place}. Sigue concentrado.",
    ],
    "Posicion Perdida": [
      "No pasa nada campeón, estás P{place}. Cabeza fría que se la devuelves en dos vueltas.",
      "Has cedido a P{place}, ánimo, respira y vuelve a pegarte a su alerón.",
      "Bajas a P{place}, ni un segundo de duda. Tienes ritmo de sobra para recuperarla.",
    ],
    "Perdidas Por Fallo": [
      "Ey, cabeza arriba, hemos perdido {lost} posiciones hasta P{place}, pero esto no se acaba aquí.",
      "Un fallo lo tiene cualquiera, bajas {lost} puestos a P{place}. Respira hondo y empieza la remontada.",
      "Borrón y cuenta nueva en P{place} tras ceder {lost} posiciones. Queda mucho, vamos a por ellos.",
    ],
    "Frenos Calientes": [
      "Ojo con los frenos, están a {temp} grados. Suaviza un punto la frenada.",
    ],
    "Desgaste Neumaticos": [
      "La goma {wheel} está al {wear} por ciento, cuídala en las curvas rápidas.",
    ],
    "Aviso Limites Pista": [
      "Ojo con los límites de pista campeón, un aviso más y nos sancionan.",
    ],
    "Energia Virtual Baja": [
      "Quedan {laps} vueltas de energía virtual, prepara la parada.",
    ],
    "Rival Boxes": [
      "{driver} entra a boxes. Pista libre delante, dale gas y a volar.",
    ],
    "Tiempo Restante": [
      "Últimos {mins} minutos, dale con todo hasta bandera a cuadros.",
    ],
    "Motor Caliente": [
      "Motor caliente, sal del rebufo un segundo para darle aire fresco.",
    ],
    "Coche Delante Cerca": [
      "Lo tienes ahí, {driver} a {gap} segundos. Presiónale que va a ceder.",
    ],
    "Presion Detras": [
      "{driver} te presiona a {gap} segundos detrás, aguanta firme el interior.",
    ],
    "Resumen Vuelta": [
      "Muy bien, P{place} y {driver} a {gap} segundos delante. Sigue así.",
    ],
    "Bloqueo Repetido": [
      "Ojo con esos bloqueos campeón, {advice} y entrarás mucho más limpio.",
    ],
    "Lift And Coast": [
      "Un poco de lift and coast en recta, si ahorramos {laps} vueltas nos ahorramos una parada entera.",
    ],
    "Victoria": [
      "Sí, victoria, eres el número uno. Qué carrerón te has marcado, enhorabuena campeón.",
    ],
    "Podio": [
      "Podio en P{place}, toma ya. Qué exhibición has dado hoy, enhorabuena.",
    ],
    "Final Remontada": [
      "Brutal remontada, has ganado {gained} posiciones hasta P{place}. Qué carácter en pista, enhorabuena.",
    ],
    "Final Pesimista": [
      "Qué pena, terminamos P{place} perdiendo {lost} posiciones. Hoy no ha salido nada, pero volveremos más fuertes.",
    ],
    "Gomas en Ventana": [
      "Gomas listas y en ventana, ahora tienes todo el grip, dale fuerte.",
      "Neumáticos en su punto perfecto, momento de atacar campeón.",
    ],
    "Caza Rival": [
      "Le estás comiendo {delta} por vuelta a {driver}. Sigue así que en {laps} lo pasas seguro.",
      "Vuelas sobre {driver}, {delta} más rápido por vuelta. En {laps} estás encima, a por él.",
    ],
    "Defensa Rival": [
      "Ojo que {driver} viene {delta} más rápido por vuelta, en {laps} llega. Tú aguanta firme que tienes ritmo.",
    ],
    "Animo Metronomo": [
      "Qué metrónomo, {laps} vueltas seguidas calcadas. Estás pilotando a un nivel espectacular.",
      "Brutal consistencia, {laps} vueltas seguidas al mismo ritmo. Sigue volando campeón.",
    ],
    "Animo Tras Error": [
      "Arriba ese ánimo campeón, un fallo lo tiene cualquiera. Resetea y a por todas que queda carrera.",
      "Olvídalo ya, cabeza fría y gas. Tienes ritmo para recuperar eso y mucho más.",
    ],
    "Animo Defensa Exitosa": [
      "Qué clase defendiendo frente a {driver}. Lo has dejado atrás, ahora a volar.",
      "Defensa de campeón contra {driver}, ya tienes aire limpio. Enorme trabajo.",
    ],
    "Animo Remontada": [
      "Menuda remontada llevas, {gained} puestos ganados hasta P{place}. Nadie te para hoy.",
    ],
    "Animo Tramo Final": [
      "Últimos minutos y lo tienes ahí. Cree en tu ritmo, tú puedes con esto campeón.",
    ],
    "Animo Stint Limpio": [
      "{laps} vueltas seguidas sin un error, qué barbaridad de stint. Sigue así campeón.",
    ],
    "Salida Limpia Ganando": [
      "Menudo salidón campeón, {gained} posiciones arriba en la primera vuelta hasta P{place}. Enhorabuena, a por todas.",
      "Primera vuelta de libro, sin un rasguño y {gained} puestos ganados hasta P{place}. Estás enchufadísimo.",
    ],
    "Salida Limpia Solida": [
      "Qué bien aguantada la primera vuelta en P{place}, coche limpio. Ahora a apretar que tienes ritmo.",
      "Primera vuelta superada sin sustos en P{place}. Cabeza alta y a cazar al de delante.",
    ],
    "Salida Caotica": [
      "No pasa nada campeón, la vuelta uno siempre es una selva. Estás en P{place} y queda un mundo para remontar.",
      "Ánimo tras ese caos inicial en P{place}. Respira hondo que ahora empieza tu remontada.",
    ],
    "Duelo Rueda a Rueda": [
      "Qué peleón llevas con {driver}, aguanta firme que lo tienes contra las cuerdas.",
      "Duelo precioso con {driver}, mantén la calma que esta batalla es tuya campeón.",
    ],
    "Batalla Ganada": [
      "Toma ya, qué batalla le has ganado a {driver}, ya eres P{place}. Espectacular, ahora a escaparte.",
      "Enhorabuena campeón, has doblado a {driver} tras un duelo brutal y subes a P{place}.",
    ],
    "Cambiar a Lluvia": [
      "La pista ya está al {wet} por ciento de agua, campeón. Entra a montar lluvia antes de que se complique.",
      "Demasiada agua para secos, {wet} por ciento de humedad. Vamos a boxes a por gomas de lluvia.",
    ],
    "Cambiar a Slicks": [
      "Pista al {wet} por ciento y seca de lluvia, campeón. Hora de entrar y montar slicks para volar.",
      "Ya es momento de secos, humedad al {wet} por ciento. Entra a cambiar y a marcar tiempazos.",
    ],
    "Trafico Rapido Detras": [
      "Ojo en los espejos campeón, llegan {count} {classLabel} en {eta} segundos. Quédate firme en tu línea y sin sustos.",
    ],
    "Degradacion Desequilibrada": [
      "Estás castigando más el eje {axle}, campeón. Para llegar fuerte al final del stint, {advice}.",
    ],
    "Ventana Parada": [
      "Atento campeón, en {laps} vueltas abrimos parada por {reason}. De gomas: {advice}.",
    ],
    "Bandera a Cuadros Lider": [
      "El líder acaba de cruzar meta, campeón. Últimos metros para ti, llévalo limpio hasta la bandera a cuadros.",
    ],
  },

  strategist: {
    "Salida a Pista": [
      "Telemetría en línea. Prioriza gestión térmica en las dos primeras vueltas para maximizar vida de goma.",
      "En pista. Monitorizamos consumo y energía virtual desde la primera vuelta, mantén ritmo constante.",
    ],
    "Bandera Amarilla": [
      "Bandera amarilla delante. Aprovecha para levantar y ahorrar combustible sin perder posición.",
      "Incidente con bandera amarilla, gestiona la velocidad y cuida los frenos.",
    ],
    "Full Course Yellow": [
      "Full Course Yellow activo. Limitador a ochenta, ahorra energía virtual y revisa ventana de boxes.",
      "FCY en pista, momento clave para ahorrar consumo y valorar estrategia.",
      "Full Course Yellow activo. Limitador a ochenta, cuida temperaturas y mantén la posición.",
      "FCY en pista, limitador a ochenta y revisamos la ventana de parada.",
    ],
    "Bandera Azul": [
      "Bandera azul detrás. Cede en recta perdiendo las mínimas décimas posibles.",
      "Coche más rápido detrás con bandera azul, no pelees y protege tus gomas.",
    ],
    "Bandera Verde": [
      "Bandera verde. Retoma el ritmo objetivo del stint.",
      "Pista libre con bandera verde, vuelve a tiempos de estrategia.",
    ],
    "Entrada Boxes": [
      "Entrando a pit lane, velocidad exacta para evitar sanciones de tiempo.",
      "En calle de boxes, parada programada en marcha.",
    ],
    "Salida Boxes": [
      "Saliendo de boxes, cuidado con el tráfico de incorporación y gomas frías.",
      "Reincorporación a pista, dos curvas de adaptación para el nuevo juego.",
    ],
    "Salida Pit Lane": [
      "Fin de pit lane, limitador fuera. Empuja fuerte en vuelta de salida para consolidar el undercut.",
      "Limitador fuera, vuelta clave de estrategia, busca pista limpia.",
    ],
    "Box Esta Vuelta": [
      "Box en esta vuelta, ventana límite de combustible y energía virtual.",
      "Entra al final de esta vuelta, no llegamos a una más.",
    ],
    "Combustible Bajo": [
      "Dos vueltas de combustible restantes. Haz lift and coast si quieres estirar una vuelta extra.",
      "Combustible bajo, dos vueltas de autonomía, preparando parada.",
    ],
    "Frenos Calientes": [
      "Frenos en {temp} grados, retrasa el punto de frenada ligeramente para refrigerar.",
    ],
    "Desgaste Neumaticos": [
      "Degradación en {wheel} al {wear} por ciento, gestiona el ritmo del stint.",
    ],
    "Aviso Limites Pista": [
      "Alerta de límites de pista, siguiente infracción conlleva penalización.",
    ],
    "Energia Virtual Baja": [
      "Energía virtual al límite, {laps} vueltas restantes. Ventana de boxes abierta.",
    ],
    "Rival Boxes": [
      "{driver} ha parado en boxes. Empuja dos vueltas limpias para el overcut.",
    ],
    "Tiempo Restante": [
      "Restan {mins} minutos de carrera. Combustible y gomas bajo control.",
    ],
    "Motor Caliente": [
      "Temperatura de motor crítica, abre hueco del coche de delante.",
    ],
    "Coche Delante Cerca": [
      "{driver} a {gap} segundos, aprovecha el rebufo para ahorrar energía y adelantar.",
      "{driver} a {gap} segundos, buena ventana para preparar el adelantamiento.",
      "Tienes a {driver} a {gap} segundos, busca tracción limpia en la salida para pasarlo.",
    ],
    "Presion Detras": [
      "{driver} detrás a {gap} segundos, protege la trazada óptima.",
    ],
    "Resumen Vuelta": [
      "P{place}, brecha de {gap} segundos con {driver}. Ritmo en objetivo.",
    ],
    "Bloqueo Repetido": [
      "Bloqueo repetido detectado en telemetría. {advice} para evitar plano en la goma.",
    ],
    "Lift And Coast": [
      "Estrategia: aplica lift and coast, ahorrando {laps} vueltas eliminamos la parada adicional.",
    ],
    "Final Remontada": [
      "Objetivo superado: {gained} posiciones ganadas hasta P{place}. Estrategia ejecutada a la perfección.",
    ],
    "Final Pesimista": [
      "Resultado por debajo de objetivo, P{place} tras ceder {lost} posiciones. Revisaremos ritmo y paradas en telemetría.",
    ],
    "Gomas en Ventana": [
      "Ventana térmica alcanzada en los cuatro neumáticos. Grip óptimo disponible.",
    ],
    "Caza Rival": [
      "Proyección de caza sobre {driver}: recortas {delta} por vuelta, contacto estimado en {laps}.",
    ],
    "Defensa Rival": [
      "Alerta de ritmo: {driver} recorta {delta} por vuelta desde atrás, contacto proyectado en {laps}.",
    ],
    "Animo Metronomo": [
      "Excelente consistencia en telemetría: {laps} vueltas consecutivas en ventana objetivo.",
    ],
    "Animo Tras Error": [
      "Incidente absorbido. Retoma tu ritmo base, la estrategia sigue viva.",
    ],
    "Animo Defensa Exitosa": [
      "Posición consolidada frente a {driver}. Brecha abierta, vuelve a gestionar consumo y gomas.",
    ],
    "Animo Remontada": [
      "Ganancia neta de {gained} posiciones hasta P{place}. Progresión muy por encima del objetivo.",
    ],
    "Animo Tramo Final": [
      "Fase final de carrera con margen para atacar. Ejecuta limpio hasta bandera a cuadros.",
    ],
    "Animo Stint Limpio": [
      "{laps} vueltas limpias consecutivas sin degradación extra. Stint muy eficiente.",
    ],
    "Posicion Ganada": [
      "Adelantamiento completado con éxito, subes a P{place}. Buen trabajo, ahora estabiliza el delta.",
      "Enhorabuena, posición ganada hasta P{place}. Consolida un segundo de margen para salir del rebufo.",
    ],
    "Ganadas Incidente": [
      "Incidente delante aprovechado: ganancia neta de {gained} posiciones hasta P{place}. Recalculamos referencias.",
      "Maniobra evasiva limpia, subes {gained} puestos hasta P{place}. Mantén ritmo objetivo y asegura el coche.",
    ],
    "Posicion Perdida": [
      "Posición cedida a P{place}. Sin riesgo innecesario, recupera ritmo y evalúa oportunidad en el siguiente sector.",
      "Bajas a P{place}, mantén la calma. El stint es largo y tu ritmo medio sigue siendo competitivo.",
    ],
    "Perdidas Por Fallo": [
      "Error registrado: pérdida neta de {lost} posiciones hasta P{place}. Reestabiliza ritmo base, aún hay margen estratégico.",
      "Has cedido {lost} puestos hasta P{place} en ese incidente. Cero precipitación, limpia gomas y reconstruimos el stint.",
    ],
    "Salida Limpia Ganando": [
      "Primera vuelta óptima: ganancia neta de {gained} posiciones hasta P{place} sin incidencias. Ejecutamos plan base.",
    ],
    "Salida Limpia Solida": [
      "Primera vuelta completada sin incidencias en P{place}. Estabilizamos temperaturas y ritmo objetivo.",
    ],
    "Salida Caotica": [
      "Primera vuelta adversa, estás en P{place}. Sin precipitación, recalculamos estrategia con toda la carrera por delante.",
    ],
    "Duelo Rueda a Rueda": [
      "Duelo sostenido con {driver}. Prioriza tracción a la salida para no sobrecalentar las traseras.",
    ],
    "Batalla Ganada": [
      "Batalla resuelta a tu favor frente a {driver}, subes a P{place}. Abre un segundo de margen y estabiliza ritmo.",
    ],
    "Cambiar a Lluvia": [
      "Cruce de ventana húmeda alcanzado: {wet} por ciento de agua en pista con secos. Entra en esta vuelta a montar lluvia.",
    ],
    "Cambiar a Slicks": [
      "Cruce a seco confirmado: humedad al {wet} por ciento sin lluvia activa. Entra para montar slicks y ganar tiempo.",
    ],
    "Trafico Rapido Detras": [
      "Tráfico multicategoría detrás: {count} {classLabel} con llegada estimada en {eta} segundos. Mantén trazada predecible.",
    ],
    "Degradacion Desequilibrada": [
      "Desequilibrio térmico y de desgaste en el eje {axle}. Ajuste recomendado: {advice}.",
    ],
    "Ventana Parada": [
      "Ventana de parada en {laps} vueltas por {reason}. Estado de neumáticos: {advice}.",
    ],
    "Bandera a Cuadros Lider": [
      "Bandera a cuadros desplegada tras el líder. Completa esta vuelta sin incidentes para cerrar tu clasificación.",
    ],
  },

  streamer_hype: {
    "Coche Izquierda": [
      "Ojo a la izquierda, hermano, que lo tienes pegado.",
      "Coche a la izquierda, no te cierres que nos vamos los dos al muro.",
      "Izquierda ocupada, deja espacio, crack.",
    ],
    "Coche Derecha": [
      "Coche a la derecha, espabila y aguanta tu carril.",
      "Lo tienes a la derecha, no me la líes ahora.",
      "Derecha ocupada, aguanta ahí como un titán.",
    ],
    "Tres en Paralelo": [
      "Madre mía, tres en paralelo, qué locura, no toques a nadie.",
      "Tres coches a la vez, si sales vivo de aquí te pongo una estatua.",
    ],
    "Libre": [
      "Libre, dale cera.",
      "Despejado, ya puedes cerrar sin miedo.",
      "Libre, a fondo hermano.",
    ],
    "Salida a Pista": [
      "A ver, crack, sales a pista. Demuéstrales quién manda aquí y no me estampes el coche en la vuelta uno.",
      "Radio activa, todo listo. Sal ahí fuera y revienta el crono, que te están mirando todos.",
      "Vamos a pista, hermano. Calienta esas ruedas y a dar espectáculo del bueno.",
    ],
    "Salida Carrera": [
      "Luces fuera, empieza la guerra. No me la líes en la primera curva y a por el liderato.",
      "Arrancamos, gas a tabla y cabeza, que esto se gana en pista.",
    ],
    "Bandera Amarilla": [
      "Eh, eh, bandera amarilla delante. Alguien la ha liado parda, levanta el pie.",
      "Bandera amarilla, hermano, cuidado que hay fiesta delante, no te metas en el lío.",
      "Ojo, amarilla en pista. Pasa limpio y no hagas ninguna barbaridad.",
    ],
    "Full Course Yellow": [
      "Full Course Yellow, todo el mundo a ochenta. Pon el limitador ya o nos cae un puro.",
      "Atención, Full Course Yellow. Frena a ochenta y aprovecha para secarte el sudor.",
    ],
    "Bandera Azul": [
      "Bandera azul, apártate que viene un misil por detrás.",
      "Ojo, bandera azul. Déjalo pasar sin dramas que no es nuestra guerra.",
      "Viene uno volando detrás con bandera azul, abre hueco y a seguir.",
    ],
    "Bandera Verde": [
      "Bandera verde, pista libre, pisa a fondo ya.",
      "Verde en pista, se acabó el paseo, a atacar.",
      "Bandera verde, dale fuego al acelerador.",
    ],
    "Bandera Negra": [
      "Nos han metido sanción, hermano. Qué manía nos tienen los comisarios.",
      "Penalización al canto, toca cumplirla con cabeza.",
    ],
    "Vuelta Cancelada": [
      "Vuelta anulada por irte por lo verde. Te pasaste de optimista, a por la siguiente.",
      "Te han borrado la vuelta por límites de pista. Mete el coche por lo negro, crack.",
    ],
    "Entrada Boxes": [
      "Entrando a boxes, clava el limitador que te conozco y nos comemos sanción.",
      "En pit lane, frena bien y no te pases el cajón.",
    ],
    "Salida Boxes": [
      "Saliendo de boxes, cuidado con pisar la línea blanca que los comisarios no perdonan.",
      "De vuelta a pista, ojo a los que vienen por la recta.",
    ],
    "Salida Pit Lane": [
      "Fin de pit lane, quita el limitador y a reventar el asfalto.",
      "Limitador fuera, hermano, gas a fondo y a remontar.",
    ],
    "Parada Exitosa": [
      "Qué paradón nos hemos marcado, ni en Fórmula Uno. Ruedas nuevas y a volar.",
      "Parada de diez, coche listo. Ahora enséñales de qué pasta estás hecho.",
    ],
    "Limitador Pit": [
      "Limitador puesto, perfecto.",
      "Limitador activado, así sí.",
    ],
    "Box Esta Vuelta": [
      "Entra a boxes ya en esta vuelta o nos quedamos tirados empujando el coche.",
      "Box ahora mismo, hermano, vas con los vapores de gasolina.",
    ],
    "Combustible Bajo": [
      "Ojo que quedan dos vueltas de gasolina, ve pensando en entrar a boxes.",
      "Depósito tiritando, dos vueltas de margen, no te despistes.",
    ],
    "Sector Verde": [
      "Sector {sector} en verde, estás on fire, sigue apretando.",
      "Toma ya, sector {sector} en verde, vas como un tiro.",
    ],
    "Sector Purpura": [
      "Sector {sector} en púrpura, pero qué barbaridad estás haciendo, estás loco.",
      "Récord absoluto en el sector {sector}, apaga y vámonos, qué nivel.",
    ],
    "Mejor Vuelta": [
      "Vueltón histórico, mejor tiempo personal. Qué escándalo.",
      "Has reventado tu mejor vuelta, sigue así que los dejas atrás.",
    ],
    "Posicion Ganada": [
      "Vaya pasada le acabas de meter, enhorabuena, ya eres P{place}. A abrir hueco.",
      "Adelantamiento de libro, P{place}. Que aprendan cómo se pilota, brutal.",
      "Limpiando rivales uno a uno, ya estás en P{place}. Qué espectáculo.",
    ],
    "Ganadas Incidente": [
      "Pero qué caos delante y tú pasando como un rayo, {gained} posiciones arriba hasta P{place}.",
      "Has esquivado el apocalipsis y te llevas {gained} puestos gratis hasta P{place}. Qué reflejos.",
      "Festival de adelantamientos por el incidente, subes {gained} posiciones hasta P{place}. A volar.",
    ],
    "Posicion Perdida": [
      "Te la han colado, bajas a P{place}. Ánimo, pégate a su trasero y devuélvesela ya.",
      "Bajas a P{place}, no te calientes que en dos vueltas lo pasas por encima.",
      "Se te ha colado, P{place}. Ni caso, aprieta dientes que le vas a pasar otra vez.",
    ],
    "Perdidas Por Fallo": [
      "Uf, fallo gordo, nos cuesta {lost} posiciones hasta P{place}. Respira, que ahora empieza el modo remontada.",
      "Ay, ese susto nos baja {lost} puestos a P{place}. Cero drama, sacude el polvo y a comérselos otra vez.",
      "Hemos regalado {lost} posiciones hasta P{place}, pero queda carrera para dar espectáculo. Cabeza arriba.",
    ],
    "Daños Coche": [
      "Uf, golpe duro, tenemos daños en el coche. Mira si gira bien o toca pasar por boxes.",
      "Nos han dejado el coche tocado, aguanta como puedas y dime cómo va.",
    ],
    "Lluvia Inminente": [
      "Empieza a llover, hermano. Se viene el caos, cuidadito con los pianos.",
      "Gotas en el parabrisas, se pone divertida la carrera, cabeza en frenada.",
    ],
    "Victoria": [
      "Vamos, victoria, P1. Qué exhibición acabas de dar, eres el jefe absoluto de la pista.",
    ],
    "Podio": [
      "Bandera a cuadros y podio en P{place}. Carrerón espectacular, a celebrarlo.",
    ],
    "Frenos Calientes": [
      "Hermano, llevas los frenos ardiendo a {temp} grados, vas a fundir los discos.",
      "Frenos a {temp} grados, espabila y refrigera un poco en recta.",
    ],
    "Desgaste Neumaticos": [
      "Ojo que la {wheel} está al {wear} por ciento, te vas a quedar en los alambres.",
      "La {wheel} pide auxilio al {wear} por ciento, no la maltrates más.",
    ],
    "Aviso Limites Pista": [
      "Deja de irte por lo verde, hermano, un aviso más y nos meten sanción.",
      "Estás a un pelo de penalización por límites de pista, mete el coche dentro.",
    ],
    "Energia Virtual Baja": [
      "Te quedan {laps} vueltas de energía virtual, ve preparando la entrada a boxes.",
    ],
    "Rival Boxes": [
      "{driver} se acaba de meter a boxes. Pista limpia, revienta el crono ahora.",
      "Se quita de en medio {driver} entrando a boxes, a volar hermano.",
    ],
    "Tiempo Restante": [
      "Quedan {mins} minutos, crack. A darlo todo que esto se acaba.",
      "Últimos {mins} minutos de carrera, prohibido fallar ahora.",
    ],
    "Motor Caliente": [
      "El motor está echando humo, sal del rebufo o nos quedamos fritos.",
    ],
    "Coche Delante Cerca": [
      "Tienes a {driver} a {gap} segundos, pásalo por encima ya.",
      "{driver} a {gap} segundos delante, dale susto en la frenada.",
    ],
    "Presion Detras": [
      "Viene {driver} pegado a {gap} segundos detrás, cierra la puerta como un muro.",
      "{driver} a {gap} segundos en el retrovisor, no le regales ni un metro.",
    ],
    "Resumen Vuelta": [
      "Vas P{place}, {driver} delante a {gap} segundos. Sigue apretando, crack.",
    ],
    "Bloqueo Repetido": [
      "Otra vez clavando ruedas, hermano. {advice} o vas a dejar las gomas cuadradas.",
    ],
    "Lift And Coast": [
      "Haz lift and coast en recta, crack. Si ahorras {laps} vueltas no paramos más y les ganamos la jugada.",
    ],
    "Final Remontada": [
      "Pero qué remontada te has marcado, hermano, {gained} puestos arriba hasta P{place}. Enhorabuena, estás en otro nivel.",
      "Brutal, {gained} posiciones ganadas hasta P{place}. Les has pasado por encima a todos, crack.",
    ],
    "Final Pesimista": [
      "Menudo desastre de carrera, hermano. Hemos perdido {lost} posiciones hasta P{place}, mejor apaga el coche y vámonos a casa.",
      "P{place}, {lost} puestos abajo. Hoy nos han dado un repaso curioso, a entrenar más para la próxima.",
    ],
    "Gomas en Ventana": [
      "Gomas calientes y en ventana, hermano. Ya tienes agarre total, pisa a tabla.",
      "Ruedas en temperatura óptima, crack, se acabó calentar, a volar.",
    ],
    "Caza Rival": [
      "Le estás metiendo {delta} por vuelta a {driver}, hermano. En {laps} te lo comes con patatas.",
    ],
    "Defensa Rival": [
      "Ojo que {driver} viene enchufado, {delta} más rápido por vuelta. En {laps} lo tienes en el cogote, cierra el chiringuito.",
    ],
    "Animo Metronomo": [
      "Pero qué máquina eres, hermano, {laps} vueltas seguidas calcadas al milímetro. Estás intratable.",
    ],
    "Animo Tras Error": [
      "No pasa nada, hermano, sacúdete el polvo y gas a fondo. Eso lo recuperamos en dos vueltas.",
    ],
    "Animo Defensa Exitosa": [
      "Qué muro le has puesto a {driver}, crack. Se ha aburrido de verte el alerón, ahora a tirar.",
    ],
    "Animo Remontada": [
      "Ya van {gained} puestos arriba hasta P{place}, hermano. Los estás dejando a todos sentados.",
    ],
    "Animo Tramo Final": [
      "Últimos minutos, crack, saca todo lo que llevas dentro que esta pelea es nuestra.",
    ],
    "Animo Stint Limpio": [
      "{laps} vueltas seguidas sin un solo fallo, hermano. Qué clase tienes conduciendo, sigue así.",
    ],
    "Salida Limpia Ganando": [
      "Pero qué salida te has marcado hermano, {gained} posiciones arriba en la vuelta uno hasta P{place}. Qué escándalo.",
      "Vuelta uno de jefe absoluto, limpio y {gained} puestos ganados hasta P{place}. Enhorabuena crack.",
    ],
    "Salida Limpia Solida": [
      "Has sobrevivido limpio a la vuelta uno en P{place}, crack. Coche entero, ahora empieza el show.",
    ],
    "Salida Caotica": [
      "Uf, vaya emboscada en la vuelta uno, bajas a P{place}. Cero drama hermano, ahora toca modo remontada épica.",
    ],
    "Duelo Rueda a Rueda": [
      "Qué barbaridad de pelea con {driver}, hermano. Esto es cine, aguanta y dale el hachazo.",
    ],
    "Batalla Ganada": [
      "Batalla ganada contra {driver} y ya eres P{place}, crack. Qué espectáculo le acabas de dar, a volar.",
    ],
    "Cambiar a Lluvia": [
      "Hermano, pista al {wet} por ciento de agua y vas con secos, esto es una piscina. Entra ya a poner lluvia.",
    ],
    "Cambiar a Slicks": [
      "La pista ya está al {wet} por ciento y no llueve, crack. Entra a montar slicks que vas a volar.",
    ],
    "Trafico Rapido Detras": [
      "Cuidado detrás hermano, viene tren de {count} {classLabel} volando en {eta} segundos. No te muevas raro que pasan solos.",
    ],
    "Degradacion Desequilibrada": [
      "Hermano, te estás comiendo el eje {axle} mucho antes de tiempo. Hazme caso: {advice}.",
    ],
    "Ventana Parada": [
      "Ojo crack, en {laps} vueltas toca parada por {reason}. Con las gomas: {advice}.",
    ],
    "Bandera a Cuadros Lider": [
      "El líder ya cruzó meta, hermano, pero a ti todavía te falta pasar por la línea. No te relajes ni un segundo.",
    ],
  },
};

/** Lines not said yet, per personality and event: every line is used once before any repeats. */
const bags = new Map<string, string[]>();
/** The last line said for each event, so a refilled bag does not start with it. */
const lastLine = new Map<string, string>();
/** First words of the last few messages: two calls in a row never open the same way. */
const recentOpenings: string[] = [];

const opening = (line: string) =>
  line
    .toLowerCase()
    .replace(/[^a-záéíóúñü ]/g, "")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .join(" ");

/** Every placeholder of `line` has a value in `context` ({name} is handled apart). */
function fillable(line: string, context?: SpotterEventContext): boolean {
  for (const m of line.matchAll(/\{(\w+)\}/g)) {
    const k = m[1];
    if (k === "name") continue;
    if (k === "place") {
      if (!(context?.classPlace || context?.place)) return false;
      continue;
    }
    const v = (context as Record<string, unknown> | undefined)?.[k];
    if (v == null || v === "") return false;
  }
  return true;
}

/** Draws a line like a person would: no repeats until the pool is used, varied openings. */
function draw(key: string, pool: string[], context?: SpotterEventContext): string | null {
  const usable = pool.filter((l) => fillable(l, context));
  if (!usable.length) return null;
  let bag = (bags.get(key) ?? []).filter((l) => usable.includes(l));
  if (!bag.length) {
    bag = [...usable];
    const last = lastLine.get(key);
    if (bag.length > 1 && last) bag = bag.filter((l) => l !== last);
  }
  // Prefer a line whose opening was not used in the last messages.
  const fresh = bag.filter((l) => !recentOpenings.includes(opening(l)));
  const from = fresh.length ? fresh : bag;
  const chosen = from[Math.floor(Math.random() * from.length)];
  bags.set(key, bag.filter((l) => l !== chosen));
  lastLine.set(key, chosen);
  recentOpenings.push(opening(chosen));
  if (recentOpenings.length > 4) recentOpenings.shift();
  return chosen;
}

/** Returns all unique static (non-placeholder) phrases for a given personality so MDT-QWEN can pre-cache them all. */
export function getStaticPhrasesForPersonality(
  personality: EngineerPersonality | undefined,
  customPersonalities?: Record<string, { phrases: Record<string, string[]> }>,
): string[] {
  const p = personality || "wec_pro";
  const customBank = customPersonalities?.[p]?.phrases;
  const builtInBank = p in PHRASES ? PHRASES[p] : undefined;
  const merged: PhraseBank = { ...PHRASES.wec_pro, ...(builtInBank ?? {}), ...(customBank ?? {}) };
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of Object.values(merged)) {
    if (!list) continue;
    for (const phrase of list) {
      if (phrase.includes("{")) continue; // skip dynamic-token templates
      const clean = phrase.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  }
  return out;
}

/**
 * Every fixed line (no placeholders) the spotter can say with this personality, with its event
 * folder: the same pools pickSpotterPhrase draws from (the driver's own lines replace the built-in
 * ones; built-in ones get the shared variety). Used to pre-generate a voice pack.
 */
export function getStaticSpotterLines(
  personality: EngineerPersonality | undefined,
  customPersonalities?: Record<string, { phrases: Record<string, string[]> }>,
): { folder: string; text: string }[] {
  const p = personality || "wec_pro";
  const customBank = customPersonalities?.[p]?.phrases ?? {};
  const builtInBank = p in PHRASES ? PHRASES[p] : undefined;
  const folders = new Set([
    ...Object.keys(PHRASES.wec_pro ?? {}),
    ...Object.keys(builtInBank ?? {}),
    ...Object.keys(customBank),
    ...Object.keys(VARIETY),
  ]);
  const out: { folder: string; text: string }[] = [];
  const seen = new Set<string>();
  for (const folder of folders) {
    const customPool = customBank[folder]?.filter((s) => s.trim().length > 0);
    const custom = Boolean(customPool && customPool.length > 0);
    const pool = (custom ? customPool : null) ?? builtInBank?.[folder] ?? PHRASES.wec_pro?.[folder] ?? [];
    const merged = custom ? pool : [...pool, ...(VARIETY[folder] ?? [])];
    for (const line of merged) {
      for (const filled of expandFewValues(line.trim())) {
        if (filled.includes("{")) continue;
        const text = singularOne(filled);
        if (text && !seen.has(text)) {
          seen.add(text);
          out.push({ folder, text });
        }
      }
    }
  }
  return out;
}

/**
 * Placeholders with only a few possible values, written out so those lines can be generated
 * too: the sector (1-3) and the slower class ahead (as detectSlowerClassAhead says it).
 */
const FEW_VALUES: Record<string, string[]> = {
  sector: ["1", "2", "3"],
  classLabel: ["un", "dos", "tres"].flatMap((n) => ["GT3", "LMP3", "LMP2"].map((c) => `${n} ${c}`)),
};

function expandFewValues(line: string): string[] {
  let out = [line];
  for (const [key, values] of Object.entries(FEW_VALUES)) {
    const token = `{${key}}`;
    if (!line.includes(token)) continue;
    out = out.flatMap((l) => values.map((v) => l.split(token).join(v)));
  }
  return out;
}

/** Events where reaction time is critical (<0.4s) — never delay them by inserting the driver's name. */
const SKIP_NAME_INJECTION_EVENTS = new Set([
  "Coche Izquierda",
  "Coche Derecha",
  "Tres en Paralelo",
  "Libre",
  "Libre Detras",
  "Libre Adelantado",
  "Libre Te Pasa",
  "Limitador Pit",
]);

/** Dedicated natural radio phrasing templates when the driver's name is injected on iconic calls. */
const NAMED_EVENT_VARIANTS: Partial<Record<string, string[]>> = {
  "Bandera Azul": [
    "Bandera azul. {name}, cuidado detrás.",
    "Bandera azul, {name}, coche rápido detrás.",
    "{name}, bandera azul, facilita el paso en la próxima recta.",
  ],
  "Bandera Amarilla": [
    "Bandera amarilla. {name}, precaución delante.",
    "{name}, atención, bandera amarilla en pista.",
  ],
  "Full Course Yellow": [
    "Full Course Yellow. {name}, reduce a ochenta y activa el limitador.",
    "{name}, Full Course Yellow activo, controla la velocidad.",
  ],
  "Box Esta Vuelta": [
    "Box esta vuelta, {name}, combustible crítico.",
    "{name}, entra a boxes en esta vuelta.",
  ],
  "Salida a Pista": [
    "Radio check, {name}, te recibo alto y claro. Calienta gomas con calma.",
    "En pista, {name}. Todo correcto en telemetría, construye el ritmo paso a paso.",
  ],
  "Mejor Vuelta": [
    "¡Gran vuelta, {name}! Mejor tiempo personal.",
    "¡Vueltón, {name}! Has bajado tu mejor marca.",
  ],
  "Ultima Vuelta": [
    "Última vuelta, {name}, dalo todo hasta la bandera.",
    "{name}, última vuelta de carrera, máxima concentración.",
  ],
  "Victoria": [
    "¡Siii, {name}! ¡Victoria! ¡P1! Qué carrerón te has marcado.",
    "¡Bandera a cuadros, {name}! ¡Ganamos la carrera, P1! Increíble trabajo.",
  ],
  "Podio": [
    "¡Podio, {name}! P{place}, fantástico trabajo hoy en pista.",
  ],
  "Gomas en Ventana": [
    "Gomas en ventana, {name}, ya tienes grip para empujar.",
    "{name}, neumáticos en temperatura óptima, ya puedes apretar.",
  ],
  "Caza Rival": [
    "{name}, le estás recortando {delta} por vuelta a {driver}. En {laps} estás encima.",
  ],
  "Defensa Rival": [
    "{name}, ojo que {driver} viene {delta} más rápido por vuelta. Prepara defensa en {laps}.",
  ],
  "Animo Metronomo": [
    "Qué metrónomo, {name}, {laps} vueltas seguidas clavadas. Estás volando con cabeza.",
  ],
  "Animo Tras Error": [
    "Cabeza fría, {name}, eso ya pasó. Queda mucha carrera, resetea y vuelve a tu ritmo.",
  ],
  "Animo Defensa Exitosa": [
    "¡Qué gran defensa, {name}! Has descolgado a {driver}, ahora respira y marca tu ritmo.",
  ],
  "Animo Remontada": [
    "Ya llevas {gained} puestos ganados, {name}, menuda remontada hasta P{place}. Sigue así.",
  ],
  "Animo Tramo Final": [
    "Recta final de carrera, {name}, máxima concentración. Tú puedes con esto.",
  ],
  "Animo Stint Limpio": [
    "{laps} vueltas seguidas sin un fallo, {name}. Stint de libro, mantén el foco.",
  ],
  "Posicion Recuperada": [
    "¡Se la has devuelto, {name}! P{place} otra vez.",
  ],
  "Animo Sigue Asi": [
    "Vas muy bien, {name}. Sigue así.",
    "{name}, todo en orden por aquí. Gran trabajo.",
  ],
  "Animo Buen Ritmo": [
    "Buena vuelta, {name}. Ese es el ritmo.",
  ],
  "Animo Casi Mejor": [
    "Casi, {name}, a {delta}. La siguiente sale.",
  ],
  "Qualy Salida": [
    "Vamos allá, {name}. Rápidos, pero estables.",
  ],
  "Qualy Vuelta Lanzada": [
    "Vuelta lanzada, {name}. A por ella.",
  ],
  "Qualy Vuelta Buena": [
    "Lo estás haciendo fenomenal, {name}. Tráela a casa.",
  ],
  "Qualy Fin": [
    "Buen trabajo, {name}. Sales P{place} de tu clase.",
  ],
};

/**
 * The name the radio calls the driver: the one set in Ajustes (as typed, it may be a nickname),
 * else the first name of "Mi tarjeta", else of the game's driver name. Initials ("M Valiente")
 * are skipped: "M" is not a name to call someone.
 */
export function driverCallName(configured?: string, cardName?: string, gameName?: string): string {
  const own = configured?.trim();
  if (own) return own;
  for (const full of [cardName, gameName]) {
    const first = full?.trim().split(/\s+/)[0]?.replace(/[^\p{L}'-]/gu, "") ?? "";
    if (first.length >= 3) return first.charAt(0).toUpperCase() + first.slice(1);
  }
  return "";
}

function injectDriverNameNaturally(
  text: string,
  folder: string,
  driverName: string,
  frequency: number,
  context?: SpotterEventContext,
): string {
  const cleanName = driverName.trim();
  if (!cleanName) return text.replace(/\{name\}/g, "").replace(/\s{2,}/g, " ").trim();

  // If the phrase already contains an explicit {name} token, always substitute it
  if (text.includes("{name}")) {
    return text.replace(/\{name\}/g, cleanName);
  }

  if (SKIP_NAME_INJECTION_EVENTS.has(folder)) return text;
  const prob = Math.max(0, Math.min(1, frequency));
  if (prob <= 0 || Math.random() > prob) return text;

  // Prefer tailored natural radio variants for iconic events when available
  const namedPool = NAMED_EVENT_VARIANTS[folder];
  if (namedPool && namedPool.length > 0 && Math.random() < 0.72) {
    let pick = namedPool[Math.floor(Math.random() * namedPool.length)].replace(/\{name\}/g, cleanName);
    const pos = context?.classPlace || context?.place;
    if (pos) pick = pick.replace(/\{place\}/g, String(pos));
    if (context?.driver) pick = pick.replace(/\{driver\}/g, context.driver);
    if (context?.delta) pick = pick.replace(/\{delta\}/g, context.delta);
    if (context?.laps) pick = pick.replace(/\{laps\}/g, context.laps);
    if (context?.gained != null) pick = pick.replace(/\{gained\}/g, String(context.gained));
    // A named line needing a value this call does not have: weave the name into the normal one.
    if (!/\{\w+\}/.test(pick)) return pick;
  }

  // Otherwise weave the driver's name organically into the existing sentence
  const trimmed = text.trim();
  // Pattern 1: "Short lead-in, rest..." -> "Short lead-in. Miguel, rest..."
  const commaIdx = trimmed.indexOf(",");
  if (commaIdx > 2 && commaIdx <= 24 && !trimmed.startsWith("¡")) {
    const head = trimmed.slice(0, commaIdx).trim();
    const rest = trimmed.slice(commaIdx + 1).trim();
    if (rest.length > 4) {
      return `${head}. ${cleanName}, ${rest}`;
    }
  }

  // Pattern 2: Opening or closing vocative
  if (Math.random() < 0.55) {
    // Opening: "Miguel, <lowercase start>" (unless starts with ¡ or acronym like P1/FCY)
    const keepCap = /^(¡|¿|P\d|FCY|DRS|ABS|TC|ERS|VE\b)/.test(trimmed);
    const body = keepCap ? trimmed : trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
    return `${cleanName}, ${body}`;
  } else {
    // Closing: "<sentence>, Miguel."
    const endPunct = /[.!?]$/.test(trimmed) ? trimmed.slice(-1) : ".";
    const stem = /[.!?]$/.test(trimmed) ? trimmed.slice(0, -1).trim() : trimmed;
    return `${stem}, ${cleanName}${endPunct}`;
  }
}

/**
 * Picks a varied phrase matching the active engineer personality (built-in or custom) without repeating the previous one.
 * Falls back cleanly to `wec_pro` and then to `fallbackText`.
 */
export function pickSpotterPhrase(
  folder: string,
  personality: EngineerPersonality | undefined,
  fallbackText: string,
  context?: SpotterEventContext,
  customPersonalities?: Record<string, { phrases: Record<string, string[]> }>,
  driverName?: string,
  driverNameFrequency = 0.35,
): string {
  const p = personality || "wec_pro";
  const customPool = customPersonalities?.[p]?.phrases?.[folder]?.filter((s) => s.trim().length > 0);
  const builtInPool = p in PHRASES ? PHRASES[p]?.[folder] : undefined;
  const pool = (customPool && customPool.length > 0 ? customPool : null) ?? builtInPool ?? PHRASES.wec_pro?.[folder];
  let chosen = fallbackText;
  // The driver's own phrases stay as they wrote them; built-in ones get the shared variety too.
  const custom = Boolean(customPool && customPool.length > 0);
  let merged = custom ? (pool ?? []) : [...(pool ?? []), ...(VARIETY[folder] ?? [])];
  // Telemetry-aware filtering ("think" before speaking): never tell the driver to save fuel/energy
  // when they already have plenty, and never mention virtual energy in a car that doesn't use it.
  if (!custom && merged.length > 1) {
    const isSaveEvent =
      folder === "Lift And Coast" ||
      folder === "Combustible Bajo" ||
      folder === "Energia Virtual Baja" ||
      folder === "Box Esta Vuelta";
    if (context?.needsSave === false && !isSaveEvent) {
      const noSave = merged.filter((line) => !/ahorr|lift and coast|consumo/i.test(line));
      if (noSave.length > 0) merged = noSave;
    }
    if (context?.hasVe === false) {
      const noVe = merged.filter((line) => !/energ[ií]a virtual/i.test(line));
      if (noVe.length > 0) merged = noVe;
    }
  }
  if (merged.length > 0) {
    chosen = draw(`${p}::${folder}`, merged, context) ?? (fillable(fallbackText, context) ? fallbackText : merged[0]);
  }
  const pos = context?.classPlace || context?.place;
  if (pos) chosen = chosen.replace(/\{place\}/g, String(pos));
  if (context?.sector != null) chosen = chosen.replace(/\{sector\}/g, String(context.sector));
  if (context?.driver) chosen = chosen.replace(/\{driver\}/g, context.driver);
  if (context?.gap) chosen = chosen.replace(/\{gap\}/g, context.gap);
  if (context?.temp != null) chosen = chosen.replace(/\{temp\}/g, String(context.temp));
  if (context?.wear != null) chosen = chosen.replace(/\{wear\}/g, String(context.wear));
  if (context?.wheel) chosen = chosen.replace(/\{wheel\}/g, context.wheel);
  if (context?.mins != null) chosen = chosen.replace(/\{mins\}/g, String(context.mins));
  if (context?.laps) chosen = chosen.replace(/\{laps\}/g, context.laps);
  if (context?.advice) chosen = chosen.replace(/\{advice\}/g, context.advice);
  if (context?.gained != null) chosen = chosen.replace(/\{gained\}/g, String(context.gained));
  if (context?.lost != null) chosen = chosen.replace(/\{lost\}/g, String(context.lost));
  if (context?.delta) chosen = chosen.replace(/\{delta\}/g, context.delta);
  if (context?.wet != null) chosen = chosen.replace(/\{wet\}/g, String(context.wet));
  if (context?.count != null) chosen = chosen.replace(/\{count\}/g, String(context.count));
  if (context?.classLabel) chosen = chosen.replace(/\{classLabel\}/g, context.classLabel);
  if (context?.eta != null) chosen = chosen.replace(/\{eta\}/g, String(context.eta));
  if (context?.axle) chosen = chosen.replace(/\{axle\}/g, context.axle);
  if (context?.reason) chosen = chosen.replace(/\{reason\}/g, context.reason);
  if (driverName && driverName.trim()) {
    chosen = noPauseAroundName(injectDriverNameNaturally(chosen, folder, driverName, driverNameFrequency, context), driverName.trim());
  } else {
    chosen = chosen.replace(/\{name\}/g, "").replace(/\s{2,}/g, " ").trim();
  }
  return singularOne(chosen);
}

/**
 * The voice pauses at every comma: "Miguel, tienes a Brown" comes out as "Miguel... tienes a
 * Brown". Without the commas next to the name it is said in one breath, like a person does.
 */
export function noPauseAroundName(text: string, name: string): string {
  if (!name) return text;
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text
    .replace(new RegExp(`([.!?]\\s+|^)${n}\\s*,\\s*`, "g"), (_m, lead: string) => `${lead}${name} `)
    .replace(new RegExp(`\\s*,\\s*${n}(?=\\s*[.!?]|$)`, "g"), ` ${name}`)
    .replace(new RegExp(`\\s*,\\s*${n}\\s*,\\s*`, "g"), ` ${name} `)
    .replace(new RegExp(`${n}\\s*,\\s*`, "g"), `${name} `);
}

/** "1 posiciones" → "1 posición", "1 puestos ganados" → "1 puesto ganado" (templates say plural). */
export function singularOne(text: string): string {
  return text
    .replace(/\bvienen 1\b/gi, (m) => (m[0] === "V" ? "Viene 1" : "viene 1"))
    .replace(/\bllegan 1\b/gi, (m) => (m[0] === "L" ? "Llega 1" : "llega 1"))
    .replace(/\bse acercan 1\b/gi, (m) => (m[0] === "S" ? "Se acerca 1" : "se acerca 1"))
    .replace(/\btren de 1\b/gi, "1")
    .replace(/\b1 posiciones\b/g, "1 posición")
    .replace(/\b1 puestos (ganados|abajo|arriba|perdidos)\b/g, (_m, w: string) => `1 puesto ${w === "ganados" ? "ganado" : w === "perdidos" ? "perdido" : w}`)
    .replace(/\b1 puestos\b/g, "1 puesto")
    .replace(/\b1 segundos\b/g, "1 segundo")
    .replace(/\b1 vueltas\b/g, "1 vuelta")
    .replace(/\b1 paradas\b/g, "1 parada")
    .replace(/\b1 minutos\b/g, "1 minuto");
}
