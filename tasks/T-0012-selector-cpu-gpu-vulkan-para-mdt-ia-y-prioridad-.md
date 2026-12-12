# T-0012 · Selector CPU/GPU Vulkan para MDT IA y prioridad baja en Whisper/Piper

- Estado: IMPLEMENTED
- Prioridad: P2
- Agente: -
- Reclamada: -
- Creada: 2026-12-10
- Actualizada: 2026-12-10
- Archivos: src-tauri/src/llm_local.rs, src-tauri/src/commands.rs, src/lib/config.svelte.ts, src/lib/aiEngineer.svelte.ts, src/companion/components/MdtIaCard.svelte
- Dependencias: -

## Objetivo
- Evitar micro-tirones de CPU en LMU cuando el Ingeniero IA va a hablar o transcribir: añadir selector CPU/GPU (Vulkan para AMD, NVIDIA e Intel en Windows) para MDT IA y bajar la prioridad de Whisper y Piper.

## Descripción
- `llm_local.rs` pasa a descargar la build oficial de Windows con Vulkan (`llama-b13098-bin-win-vulkan-x64.zip`, 38 MB, SHA-256 verificado). El mismo binario permite alternar entre CPU (`-ngl 0`) y GPU (`-ngl 99`, AMD/NVIDIA/Intel) con fallback automático a CPU si Vulkan falla. Si el usuario ya tenía instalada la versión CPU y pulsa GPU, actualiza solo el motor (38 MB) sin volver a descargar el modelo.
- `commands.rs`: `piper.exe` y `whisper-cli.exe` pasan a `BELOW_NORMAL_PRIORITY_CLASS` (`0x0800_0000 | 0x0000_4000`) y Whisper limita hilos a `(cores / 2).clamp(2, 4)` en vez de `8` fijos.
- `MdtIaCard.svelte`: selector `CPU` / `GPU (AMD/NVIDIA/Intel)` y estado en vivo (`● Activa (GPU)` / `● Activa (CPU)`).

## Criterios de aceptación
- El selector CPU / GPU cambia el dispositivo activo de MDT IA y se refleja en la tarjeta.
- Sin micro-tirones de CPU en LMU al usar la radio o cuando habla el ingeniero.

## Cambios realizados
- 2026-12-10 gemini: actualizado `src-tauri/src/llm_local.rs`, `src-tauri/src/commands.rs`, `src/lib/config.svelte.ts`, `src/lib/aiEngineer.svelte.ts` y `src/companion/components/MdtIaCard.svelte`.
- 2026-12-10 claude: Selector CPU/GPU Vulkan para MDT IA + prioridad baja en Whisper y Piper (cargo check/test + vite build OK)

## Validaciones
- 2026-12-10 gemini: `cargo check` y `cargo test --lib llm_local` → OK (`intents_match_catalog` passed).
- 2026-12-10 gemini: `npx vite build` → OK (2.19 s) y `svelte-check` sin errores nuevos en los archivos tocados.

## Problemas
- (vacío)

## Decisiones
- (vacío)

## Próximo paso
- Probar en LMU cambiando MDT IA a GPU (o CPU con Whisper/Piper en prioridad baja) y confirmar ausencia de micro-tirones.
