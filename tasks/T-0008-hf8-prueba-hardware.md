# T-0008 · Vibración HF8 Pro: prueba con el asiento real

- Estado: IMPLEMENTED
- Prioridad: P3
- Agente: -
- Reclamada: -
- Creada: 2026-12-10
- Actualizada: 2026-12-10
- Archivos: src-tauri/src/haptics.rs, src/companion/components/HapticsCard.svelte
- Dependencias: -

## Objetivo
- Confirmar que los 8 motores responden y los efectos se sienten bien.

## Descripción
- Protocolo serie USB 115200 (`M<motor><0-255>\r`). Solo se listan puertos USB conectados. Experimental.

## Criterios de aceptación
- «Probar motores» enciende 0→7 en su sitio.
- Efectos (pianos, ABS, motor) proporcionados.

## Cambios realizados
- (vacío)

## Validaciones
- 2026-12-09 claude: tests de render de efectos en `haptics.rs` OK.

## Problemas
- El usuario aún no lo ha probado con el asiento.

## Decisiones
- (vacío)

## Próximo paso
- Prueba del usuario en casa.
