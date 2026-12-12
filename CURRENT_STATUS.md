# CURRENT_STATUS — estado real (nivel 1, léelo siempre)

**Proyecto:** MDT-HUD, overlay + ingeniero de voz + FX para Le Mans Ultimate (Tauri 2 / Svelte 5 / Rust).
Detalle en `PROJECT_CONTEXT.md`. Reglas en `AGENTS.md`.

<!-- ctx:git:start -->
_Bloque automático (`ctx.mjs handoff` / `ctx.mjs status --write`). No editar a mano._
- Rama: `trabajo/ingeniero-boxes-electronica` · HEAD `c284ea2` (wip: 1.5.6 beta.9 recuperada + sistema de memoria entre agentes) · actualizado 2026-12-12 17:31
- Sin confirmar: 15 modificados, 6 nuevos, 0 borrados — `CURRENT_STATUS.md`, `TASK_LOG.md`, `src-tauri/src/demo.rs`, `src-tauri/src/engine.rs`, `src-tauri/src/llm_local.rs`, `src-tauri/src/lmu/layout.rs`, `src-tauri/src/lmu/mod.rs`, `src-tauri/src/lmu/penalties.rs`, `src-tauri/src/model.rs`, `src/lib/aiEngineer.svelte.ts`, `src/lib/spotter.svelte.ts`, `src/overlay/BroadcastAlertToast.svelte` …
- Archivos locales del usuario (no versionar): 184 en `VocesMDTQwen/`
<!-- ctx:git:end -->

## Versión publicada
v1.5.5 (2026-12-09). En curso: **1.5.6**, probada por el usuario hasta la beta.6 (sin commit).

## Cambios recientes sin confirmar (1.5.6, betas 1–6)
- Ingeniero: corrección grave (la app borraba las «s» antes de MDT IA), rivales por nombre aproximado,
  coche por posición, compuesto, registro `RadioLog`, sanciones con tipo y motivo, avisos de límites
  de pista de LMU, cuenta atrás en salidas lanzadas, nombre del piloto sin comas y con frecuencia ajustable.
- Spotter: banco de frases nuevo (`spotterVariety.ts`), sin repeticiones, menos charla repetitiva; **clasificación privada en LMU** sin tráfico lateral ni banderas (`spotterFilters.ts`); **banderas amarillas/verdes en carrera** filtradas solo al sector del piloto o incidente cercano (<=500 m); **filtrado de ahorro de combustible/energía** según telemetría real (`needsFuelOrEnergySave`); **cambios de posición inteligentes por clase** con ventana de 2.4 s (`classifyPositionChange`); **reacciones a vuelta 1 / salida** (`classifyLap1Start`), **duelos largos rueda a rueda** (`Duelo Rueda a Rueda` / `Batalla Ganada`), **estrategia de lluvia/slicks** (`evaluateRainTyreStrategy`), **tráfico multicategoría detrás** (`detectFasterClassTrain`), **coaching de degradación por eje** (`evaluateTyreWearBalance`), **pre-aviso de ventana de parada** (`evaluatePitWindowPreAlert`) y **separación de bandera a cuadros del líder vs cruce de meta del piloto** (`evaluateRaceFinishState`: `Bandera a Cuadros Lider` cuando `phase === 8` y resultado final solo cuando `finishStatus === 1`).
- Ingeniero IA conversacional: respuestas naturales variadas sin repetición, diagnósticos contextuales (gomas, frenos, fuel/energía, ETA en vueltas), memoria de seguimiento de 45 s (`answerFollowUp`), tono adaptado a todas las personalidades (`personalityVoice.ts`) y **asistente interactivo paso a paso de parada en boxes** (`pitPrepWizard.ts`: «prepara la parada» → neumáticos, presiones, daños, combustible/energía, extras, con memoria, rectificaciones en cualquier paso, repaso y aplicación directa al menú real de LMU).
- Rendimiento radio IA (`T-0012`): selector **CPU / GPU (AMD · NVIDIA · Intel vía Vulkan Windows)** para MDT IA (`llm_local.rs` + `MdtIaCard.svelte`) con fallback automático a CPU; `whisper-cli.exe` y `piper.exe` en `BELOW_NORMAL_PRIORITY_CLASS` y Whisper limitado a 2–4 hilos.
- Overlay: widget de límites de pista con la evaluación de LMU (amarillo/naranja/rojo/verde),
  aviso de sanción corregido (antes nunca salía), presets FX onboard nuevos (calibrados con onboards reales), **menú rápido lateral izquierdo tipo NVIDIA** (`QuickMenu.svelte`, sin oscurecer el juego, alternable con `V` entre lateral/centrado, pestaña **Widgets** en vivo, sliders FX en directo y controles completos de personalidad/CPU-GPU/ánimo) y **Editor FX profesional acoplado a la izquierda** (`FxOverlayEditor.svelte`: mantener `👁 Original`/Espacio, comparador `A/B`, `Deshacer/Rehacer` + doble clic para resetear slider, buscador de parámetros, auto-preset Día/Noche/Lluvia en `Overlay.svelte`, copiar/pegar JSON y envío a Discord por **canal/webhook FX dedicado** separado del de telemetría).
- Discord: envío automático opcional del **archivo de setup `.svm`** utilizado por el piloto junto con el resumen de sesión (`read_active_lmu_setup` en `commands.rs` vía REST de LMU + escaneo de `UserData/player/Settings`, adjunto `files[1]` en `send_discord_webhook`, toggle `includeSetup` en `Ajustes › Discord y directo`, desactivado por defecto) renombrado a `MDT-COCHE-CIRCUITO-PILOTO.svm` (`setupName.ts`).
- **2026-12-12: código devuelto a la beta.9 a petición del usuario** (las betas 10–16 rompían cosas). Se
  deshicieron en orden inverso las 64 ediciones de Gemini posteriores a la compilación de la beta.9
  (paso 11829 de su conversación) sobre 30 archivos. Copia de la beta.16 en
  `D:\MDT-backups\beta16-antes-de-volver-a-beta9_2026-12-12\beta16\`. **Ya NO está en el código** lo de la lista
  siguiente (era de las betas 10–16); se puede recuperar pieza a pieza desde esa copia si el usuario lo pide.
  **Recuperado de la beta.16 (el usuario confirma que funcionaba):** límites de pista + tipos de sanción
  (incluye lectura nativa de `scoringStream` en `LMU_Data`, detección fuera de pista con
  `path_lateral`/`track_edge`, «vuelta anulada») y el semáforo rojo→verde. En el spotter, la llamada
  `trigger("Bandera Negra", texto)` de la beta.16 era errónea (el texto nunca sonaba): queda como
  `trigger("Bandera Negra", known)`, mismo comportamiento.
- Fixes de pruebas en carrera (post-beta.9):
  - (RECUPERADO) **Límites de pista y tipos de sanción** (`penalties.rs`, `BroadcastAlertToast.svelte`, `aiEngineer.svelte.ts`, `spotter.svelte.ts`): corregido el fallo NTFS en Windows donde `metadata().len()` cacheaba el tamaño del `trace_*.txt` activo de LMU (ahora usa `SeekFrom::End(0)` + `read_to_end`, poll cada 150 ms, fallback de carpeta Steam, ventana 15 s y prioridad al coche del jugador); banner central en pantalla para evaluación de límites (`EVALUANDO…` / `LEVANTA` / `¡LEVANTA YA!` / `SIN CORTE`), badge exacto de sanción (`DT`, `S/G`, `+Xs`), anuncio y recordatorio de voz con el tipo/motivo exacto y sin recordar `timePenalty` post-carrera.
  - (RECUPERADO) **Semáforo de salida LMU** (`BroadcastAlertToast.svelte`, `Flags.svelte`): sin cuenta atrás artificial; 5 luces totalmente en rojo al acercarse la salida y cambio instantáneo a 5 luces verdes al darse la salida.
  - (RETIRADO) **Edición manual de parada tras el ingeniero** (`pitMenu.svelte.ts`, `lmu_pit.rs`, `PitMenu.svelte`): snapshot de `base` dentro de la cola, reset de `lmuDrives` tras cada escritura de voz, sincronización de `TIRES:` con las 4 ruedas en `loadPitMenu` y botones `◂`/`▸` clicables.
  - (RETIRADO) **Modo «⚡ Máximo rendimiento»** (`config.svelte.ts`, `Companion.svelte`, `Settings.svelte`, `QuickMenu.svelte`): 1 clic reversible que baja a 5 Hz y pausa FX/Audio3D/SonidosFX/animaciones/IA manteniendo 100% activo el registro de tiempos y el envío a Discord.
- MDT IA ronda 5 (48 intenciones, 42.905 ejemplos + paráfrasis verificadas en `catalog.py`) entrenada en GPU RX 9070 XT en `34m 18s`: **99.4% (1491/1500)** en val y **100.0% (81/81)** en holdout nunca visto! Convertida a GGUF Q5_K_M (`D:/MDT-cache/llm/release/mdt-ia-intents-2.gguf`, SHA256 `b3bcc333b52b44060091e30c6818d3de9a989d7e558631ba803ad5ad8719fd86`) e instalada localmente.
- Sistema de memoria entre agentes instalado (`AGENTS.md`, `ctx.mjs`, `tasks/`, skills, hooks): ver `IMPLEMENTATION_PROGRESS.md`.

## Tareas abiertas
Ver `node scripts/agent-context/ctx.mjs task list` (índice en `tasks/INDEX.md`).

## Bloqueos y problemas conocidos
- GPU (ROCm, RX 9070 XT): **resuelto y verificado** (`T-0007 VERIFIED`: 2 épocas completas en `8m 19s`, 0 cortes).
- MDT IA ronda 5: `llm_local.rs` ya apunta a `mdt-ia-2/mdt-ia-intents-2.gguf` (SHA b3bcc333…) y está copiado en el
  PC del usuario, pero **el asset aún no está subido a GitHub**: hasta que el usuario lo suba (release `mdt-ia-2`,
  sin marcar latest), una instalación nueva de MDT IA fallará en la descarga.

## Último punto validado
- 2026-12-12 (código = beta.9 reconstruida): `ctx.mjs verify --full` → npm test 58 OK / 1 fallo conocido, cargo check OK,
  `git diff --check` OK. svelte-check: 4 errores que ya estaban en la beta.9 y en la beta.16
  (`systemPrompt` en `CustomPersonalityDef` ×3; `triggeredBattleCall` usado fuera de su ámbito en
  `spotter.svelte.ts` ~l.1772 → fallo real en ejecución en esa rama, pendiente de corregir).

### Histórico (betas 10–14, ya retirado del código)
- `node --test tests/setupName.test.mjs tests/spotterFilters.test.mjs tests/findRival.test.mjs tests/placeAsked.test.mjs tests/spotterVariety.test.mjs`: 38/38 OK. `cargo test --lib penalties` (6/6 OK), `cargo test --lib lmu_pit` (3/3 OK), `npx vite build` OK.
- **Beta.14 compilada y copiada** (`C:\Users\Miguel\Downloads\MDT-HUD-beta-MDTIA\MDT-HUD_1.5.6-beta.14_x64-setup.exe`, 417.01 MiB) con todo lo de beta.13 + fix del bucle en `pitPrepWizard.ts` (respuestas naturales de negación en presiones, paso libre a preguntas normales de carrera, auto-cierre tras 2 fallos y sin muletillas raras en preguntas intermedias) + fix de combustible vs energía virtual y vueltas decimales en `pitVoice.ts`. Validación en juego: pendiente del usuario.

## Próximo paso
Seguir desde la **beta.9** (instalador `MDT-HUD_1.5.6-beta.9_x64-setup.exe`): el usuario dice qué quiere recuperar o
corregir y se añade con cambios pequeños, probando cada uno. Texto antiguo: el usuario prueba la **beta.14** en LMU (y opcionalmente ejecuta el benchmark automatizado en `D:\MDT-Bench\Iniciar_Benchmark.bat`). Con su resultado: corregir lo que falle → preparar la publicación del modelo (`mdt-ia-2`) → release 1.5.6 cuando diga «publicar».
