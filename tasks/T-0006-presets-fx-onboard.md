# T-0006 · Presets FX onboard calibrados con onboards reales

- Estado: IMPLEMENTED
- Prioridad: P3
- Agente: -
- Reclamada: -
- Creada: 2026-12-10
- Actualizada: 2026-12-10
- Archivos: src/lib/config.svelte.ts, src-tauri/src/fx_engine.rs
- Dependencias: -

## Objetivo
- Que los presets se parezcan a onboards reales (GT3 habitáculo, Hypercar TV, cámara baja, atardecer en Le Mans).

## Descripción
- Calibrados con medidas por regiones y render con el shader real (test ignorado `fx_preview_on_a_screenshot`). Eliminados WEC Le Mans Film, Kodak 2383, Noche HDR, Retro 90s (migración a «custom»).

## Criterios de aceptación
- El usuario los encuentra realistas; en zonas de sombra no quedan demasiado oscuros.

## Cambios realizados
- 2026-12-10 claude: 4 presets nuevos, 4 eliminados.

## Validaciones
- 2026-12-10 claude: render de comparación en `Downloads/MDT-HUD-beta-MDTIA/presets-onboard-*.jpg`.

## Problemas
- Posible oscuridad excesiva bajo árboles (autoexposición desactivada a propósito).

## Decisiones
- (vacío)

## Próximo paso
- Opinión del usuario en el juego.
