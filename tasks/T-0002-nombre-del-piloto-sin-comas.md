# T-0002 · Nombre del piloto en la radio: sin pausas y con frecuencia ajustable

- Estado: IMPLEMENTED
- Prioridad: P2
- Agente: -
- Reclamada: -
- Creada: 2026-12-10
- Actualizada: 2026-12-10
- Archivos: src/lib/spotterPhrases.ts, src/lib/aiEngineer.svelte.ts, src/overlay/QuickMenu.svelte, src/companion/pages/Settings.svelte, src/companion/settingsSearch.ts
- Dependencias: -

## Objetivo
- Que la radio diga el nombre de forma natural (sin coma = sin pausa) y no demasiado a menudo.

## Descripción
- `noPauseAroundName`, frecuencia por defecto 15 % (spotter) y ×0,5 en el ingeniero; control en Ajustes › Spotter y en el menú rápido.

## Criterios de aceptación
- El nombre no provoca pausa.
- Se puede ajustar o desactivar.

## Cambios realizados
- 2026-12-10 claude: implementado en la beta.6.

## Validaciones
- 2026-12-10 claude: `node --test tests/spotterVariety.test.mjs` → 6 OK (300 frases sin coma junto al nombre).

## Problemas
- Falta la escucha del usuario.

## Decisiones
- (vacío)

## Próximo paso
- Confirmación del usuario en una sesión.
