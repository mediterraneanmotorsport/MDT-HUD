# PROJECT_CONTEXT — memoria estable (nivel 2)

Qué es el proyecto y cómo está hecho. Cambia poco; actualízalo cuando cambie la arquitectura, un módulo
importante, una integración o una regla. Verificado contra el código el 2026-12-10 (v1.5.5 + trabajo 1.5.6).

## Qué es
**MDT-HUD** (Mediterranean Motorsport): suite para **Le Mans Ultimate (LMU)** en Windows.
Lee la memoria compartida del juego (sin plugins ni inyección) y ofrece:
- **Overlay** de widgets sobre el juego (relativo, clasificación, delta, combustible, límites de pista…),
  avisos estilo retransmisión TV y menú rápido en el juego.
- **Companion** (ventana principal): ajustes, sesiones, análisis, FX Studio, Dash Studio, récords.
- **Spotter e ingeniero de carrera por voz**: avisos, push-to-talk, MDT IA (modelo propio de intenciones),
  voces locales (Qwen3-TTS en GPU o Piper ONNX), Whisper para reconocimiento de voz.
- **Motor FX DirectX 11** sobre la imagen del juego (presets onboard, Realismo IA, frame generation y
  super resolution, DLSS 5 experimental con DLL del usuario).
- **Vibración en asiento** Next Level Racing HF8 por USB (experimental), audio 3D, DDU móvil y pit wall remoto.
Usuario y desarrollador principal: piloto de simracing; idioma de la app y del trabajo: español.

## Stack
- **Tauri 2** (Rust) + **Svelte 5** (runes) + TypeScript + Vite + Tailwind 4. Licencia MIT.
- Rust en `src-tauri/` (crate `lm-overlay`), frontend en `src/`. Versión en `package.json`
  (Cargo.toml y Cargo.lock se actualizan a la vez en cada release).
- Python solo para herramientas: servidor de voz Qwen3-TTS (`src-tauri/qwen3_tts_server.py`, embebido con
  `include_str!` y escrito en la carpeta de voces al arrancar) y entrenamiento (`training/`, venv propio).
- llama.cpp (binario CPU descargado por la app) para MDT IA.

## Ventanas y flujo de datos
- `src-tauri/src/engine.rs`: bucle de telemetría. Lee LMU (`lmu/`), aplica `PenaltyTracker`, `start_log`,
  `haptics::feed`, y emite el evento `snapshot` (tipo `Snapshot`, `model.rs` ↔ `src/lib/types.ts`).
- **Ventana principal (companion)**: `live.svelte.ts` reparte cada snapshot a `spotter.update` y
  `aiEngineer.onTelemetry` (solo en esta ventana). Aquí corren el spotter, el ingeniero, el PTT y el volante.
- **Ventana overlay** (`#overlay`): `src/overlay/Overlay.svelte` dibuja widgets (`src/overlay/widgets/`),
  `BroadcastAlertToast`, `QuickMenu` y la capa FX. La configuración se sincroniza entre ventanas con el
  evento `config-changed` (`config.svelte.ts`, `save_config` en Rust).

## Módulos importantes
| Zona | Archivos |
|---|---|
| Lectura LMU | `src-tauri/src/lmu/` (`layout.rs` estructuras de memoria, `mod.rs` parseo, `penalties.rs` sanciones y límites de pista desde `UserData/Log/trace_*.txt`), `lmu_pit.rs` (API REST local del menú de boxes), `lmu_keys.rs` |
| Comandos Tauri | `src-tauri/src/commands.rs` (config, voz, STT Whisper, TTS, FX, DLSS…), registrados en `lib.rs` |
| FX gráficos | `fx_engine.rs` (shader HLSL DX11, presets en `config.svelte.ts` `ONBOARD_FX_PRESETS`), `fg_worker.rs`, `amf_frc.rs`, `realism_fx.rs`, `neural_fx.rs`, `dlssnr_amd.rs`, `nr_nvidia.rs`, `wgc_capture.rs` |
| Voz/IA | `src/lib/aiEngineer.svelte.ts` (ingeniero, PTT, `speakWithRadio`), `spotter.svelte.ts` + `spotterPhrases.ts` + `spotterVariety.ts`, `intentAnswers.ts`, `sessionSheet.ts`, `raceStrategy.ts`, `radioPolicy.svelte.ts`, `qwenStream.ts`; Rust `llm_local.rs` (MDT IA), `commands.rs` (Whisper, Qwen3-TTS) |
| Boxes/electrónica | `pitMenu.svelte.ts`, `electronics.svelte.ts`, `fuelPage.svelte.ts`, `pitVoice.ts`, `pitAdvisor.ts`, `wheelControl.svelte.ts` (volante, páginas MFD) |
| Otros | `haptics.rs` (HF8 serie), `start_log.rs`, `coach.rs` (análisis de vuelta), `db.rs` (SQLite `laps.db`), `online.rs`, `mobile_server.rs` (DDU móvil), `recorder.rs` |
| Entrenamiento | `training/intents/` (MDT IA), `training/look/` (Realismo IA; subagente `.claude/agents/look-evaluator.md`) |

## Integraciones y puertos locales
- Qwen3-TTS: `http://127.0.0.1:18421` (`/health`, `/synthesize_stream`, `/reload`, `/shutdown`).
- MDT IA (llama-server): puerto 18431. Profesor para entrenar MDT IA: usar otro puerto (p. ej. 18440).
- LMU: memoria compartida + API REST local (menú de boxes) + `trace_*.txt` (sanciones, límites de pista).
- GitHub Releases: actualizador Tauri (`latest.json` de la última release) y descargas de modelos
  (`mdt-ia-1`, …). Una release de modelo **no** debe quedar marcada como «latest».

## Datos del usuario (fuera del repo)
- `%APPDATA%\MDT-HUD\`: `config.json`, `laps.db`, `RadioLog\` (preguntas por radio), `StartLog\`
  (salidas), `LLM\` (llama.cpp + modelo MDT IA). `%LOCALAPPDATA%\MDT-HUD\`: instalación, ASI DLSS, logs.
- `VocesMDTQwen/` en el repo: voces del usuario (no versionar sus cambios).

## MDT IA (modelo de intenciones)
Qwen3-0.6B ajustado: convierte la pregunta en un id de intención (48 en `training/intents/catalog.py`,
la misma lista en `INTENTS` de `llm_local.rs`, comprobada por el test `intents_match_catalog`). La app
calcula la respuesta (`intentAnswers.ts`). Reglas previas al modelo: órdenes de boxes/electrónica, coche
por posición (`placeAsked`), compuesto. Entrenamiento: `paraphrase.py` (profesor Qwen3-4B) → `verify.py`
→ `generate.py` → `train_intent.py` → GGUF Q5_K_M (llama.cpp `convert_hf_to_gguf.py` + `llama-quantize`).

## Línea de trabajo paralela: upscaler neuronal propio
Objetivo y plan en `CLAUDE.md` (sección «Línea de trabajo»); estado real del código en
`docs/cadena-actual.md`. Restricción clave: no usar salidas de DLSS 5 para entrenar.

## Limitaciones conocidas
- Lo que depende del juego, micrófono o hardware solo se puede validar con el usuario.
- ROCm en Windows (RX 9070 XT) puede abortar entrenamientos largos en GPU: usar `--save-every` o `--device cpu`.
- `svelte-check` y `npm test` tienen fallos previos conocidos (ver `AGENTS.md` §7).
