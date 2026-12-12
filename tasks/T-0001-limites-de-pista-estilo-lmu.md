# T-0001 · Widget de límites de pista con la evaluación de LMU

- Estado: IMPLEMENTED
- Prioridad: P1
- Agente: -
- Reclamada: -
- Creada: 2026-12-10
- Actualizada: 2026-12-10
- Archivos: src/overlay/widgets/TrackLimits.svelte, src-tauri/src/lmu/penalties.rs, src-tauri/src/model.rs, src/lib/types.ts, src/lib/aiEngineer.svelte.ts
- Dependencias: -

## Objetivo
- Que el widget muestre lo mismo que LMU al salirse: evaluando (amarillo), naranja/rojo si no levanta, verde si queda dentro del margen, aviso si se lo ponen.

## Descripción
- Eventos de `trace_*.txt` → `Snapshot.raceControl` (tlEvaluating, tlState con Pts, tlClear, trackLimitsWarning, giveBackPlaces, penalty). Umbrales en TECHNICAL_DECISIONS D-005.

## Criterios de aceptación
- El widget cambia de color en el juego como el aviso de LMU.
- El ingeniero dice «levanta» solo cuando hay ventaja clara.

## Cambios realizados
- 2026-12-10 claude: implementado en la beta.6.

## Validaciones
- 2026-12-10 claude: `cargo test --lib penalties` → 6 OK (líneas reales del trace del usuario).
- 2026-12-10 claude: `npm test` → 31 OK, 1 fallo previo conocido.

## Problemas
- Falta la prueba en LMU del usuario.

## Decisiones
- (vacío)

## Próximo paso
- El usuario prueba la beta.6 en una sesión con salidas de pista y confirma colores y tiempos.
