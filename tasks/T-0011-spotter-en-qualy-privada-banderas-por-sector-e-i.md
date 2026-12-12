# T-0011 · Spotter en qualy privada, banderas por sector e ingeniero conversacional

- Estado: IMPLEMENTED
- Prioridad: P1
- Agente: -
- Reclamada: -
- Creada: 2026-12-10
- Actualizada: 2026-12-11
- Archivos: src/lib/spotterFilters.ts, src/lib/spotter.svelte.ts, src/lib/spotterVariety.ts, src/lib/intentAnswers.ts, src/lib/aiEngineer.svelte.ts, tests/spotterFilters.test.mjs
- Dependencias: -

## Objetivo
- Silenciar tráfico lateral/boxes y banderas en clasificación privada de LMU, limitar las banderas amarillas/verdes en carrera solo a las que afectan al piloto, y hacer que el Ingeniero IA responda de forma mucho más natural y conversacional (con memoria de seguimiento).

## Descripción
- En LMU la clasificación es privada (los rivales son fantasmas): el spotter no debe avisar de coches a izquierda/derecha, tráfico al salir de boxes ni banderas amarillas/verdes/azules/FCY.
- En carrera, `spotter.svelte.ts` comprobaba `sectorFlagsRaw.some(...)` sobre todo el circuito; ahora solo avisa si la amarilla es personal, está en el mismo sector, el piloto se acerca al sector con amarilla (<=650 m / 14% de vuelta) o hay un coche lento/parado delante a <=500 m.
- En `intentAnswers.ts` + `aiEngineer.svelte.ts`: variantes naturales sin repetición, diagnósticos contextuales (ventanas de gomas/frenos, si llegas al final con fuel/energía, ETA de caza/defensa en vueltas, contexto de qualy privada y sector de banderas) y memoria conversacional de 45 s (`answerFollowUp`) para preguntas encadenadas sobre el rival recién mencionado.

## Criterios de aceptación
- En clasificación de LMU no suenan avisos de tráfico lateral ni banderas.
- En carrera solo avisa de bandera amarilla/verde si afecta al sector del piloto o incidente cercano.
- El Ingeniero IA responde con frases naturales variadas y entiende seguimientos («¿y cuántas paradas lleva?»).

## Cambios realizados
- 2026-12-10 gemini: creado `src/lib/spotterFilters.ts` (`isPrivateQualifying`, `relevantYellowFlag`); integrado en `src/lib/spotter.svelte.ts` y `src/lib/spotterVariety.ts`; mejorado `src/lib/intentAnswers.ts` (`pickReply`, `radioAck`, `ConversationMemory`, `answerFollowUp`, diagnósticos contextuales) e integrado en `src/lib/aiEngineer.svelte.ts`; añadidos 8 tests en `tests/spotterFilters.test.mjs`.
- 2026-12-10 claude: Qualy privada silenciosa, amarillas filtradas por sector/proximidad e ingeniero conversacional con memoria de seguimiento (19/19 tests + vite build OK)
- 2026-12-10 claude: gemini: añadido personalityVoice.ts para adaptar todas las respuestas de MDT IA y seguimientos a wec_pro, motivator, strategist, streamer_hype y personalizadas (21/21 tests + vite build OK)
- 2026-12-10 claude: gemini: añadido filtrado consciente de telemetría (needsFuelOrEnergySave + hasVe) en spotterFilters.ts, spotterPhrases.ts y spotter.svelte.ts para no pedir ahorrar energía/combustible cuando vas sobrado ni mencionar energía virtual en coches sin VE (22/22 tests + vite build OK)
- 2026-12-10 claude: Deteccion inteligente de cambios de posicion por clase con ventana de 2.4s (classifyPositionChange): enhorabuena en adelantamiento limpio (Posicion Ganada), ganancia multiple o por incidente delante (Ganadas Incidente), animo en perdida limpia (Posicion Perdida), recuperacion tras fallo o perdida multiple (Perdidas Por Fallo) y silencio en pases de coches que solo entran a boxes. Frases en las 4 personalidades + spotterVariety. 24/24 tests + vite build OK.
- 2026-12-10 claude: Anadidos 4 bloques conversacionales/estrategicos: (1) reacciones a vuelta 1/salida (Salida Limpia Ganando, Salida Limpia Solida, Salida Caotica), (2) duelos largos rueda a rueda por clase (Duelo Rueda a Rueda, Batalla Ganada), (3) estrategia automatica de cruce lluvia/slicks (evaluateRainTyreStrategy: Cambiar a Lluvia, Cambiar a Slicks, sin falsos avisos si ya llevas lluvia), y (4) consultas directas de voz + follow-up de lluvia/salida/ritmo vs lider en intentAnswers.ts y aiEngineer.svelte.ts. 28/28 tests + vite build OK.
- 2026-12-11 claude: Corregido final de carrera prematuro (evaluateRaceFinishState): phase===8 sin finishStatus===1 dispara Bandera a Cuadros Lider y solo canta Victoria/Podio/Final cuando el piloto cruza meta (finishStatus===1). Anadido asistente conversacional interactivo paso a paso de parada en boxes (pitPrepWizard.ts) con memoria, rectificaciones en cualquier paso, repaso y aplicacion real a LMU. 34/34 tests + vite build OK.

## Validaciones
- 2026-12-10 gemini: `node --test tests/spotterFilters.test.mjs tests/findRival.test.mjs tests/placeAsked.test.mjs tests/spotterVariety.test.mjs` → 19/19 OK.
- 2026-12-10 gemini: `npx vite build` → OK (2.16 s).
- 2026-12-10 gemini: `npx svelte-check --threshold error` → 0 errores nuevos en los archivos tocados.

## Problemas
- (vacío)

## Decisiones
- (vacío)

## Próximo paso
- Probar en LMU (clasificación privada + carrera con amarillas en otros sectores + preguntas encadenadas al ingeniero) para marcar `VERIFIED`.
