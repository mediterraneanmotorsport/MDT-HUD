# HANDOFF — transferencia entre agentes
Generado por `ctx.mjs handoff`. El agente que llega: ejecuta `ctx.mjs status`, lee esto y
**verifica en el código** antes de continuar (AGENTS.md §3). No edites a mano el bloque de estado.

## Estado al entregar
- De: claude → A: gemini · 2026-12-10 10:24 · HEAD `4029d27` · rama `trabajo/ingeniero-boxes-electronica`
- Último commit: 2026-12-09 19:17 «release: v1.5.5 — MDT IA, tarjetas de piloto TV, menú rápido, vibración HF8 y radio sin bloqueos»
- Sin confirmar: 28 modificados, 45 nuevos, 0 borrados
  - `M` .gitignore
  - `M` CLAUDE.md
  - `M` src-tauri/src/commands.rs
  - `M` src-tauri/src/demo.rs
  - `M` src-tauri/src/fx_engine.rs
  - `M` src-tauri/src/lib.rs
  - `M` src-tauri/src/llm_local.rs
  - `M` src-tauri/src/lmu/mod.rs
  - `M` src-tauri/src/lmu/penalties.rs
  - `M` src-tauri/src/model.rs
  - `M` src/companion/pages/Settings.svelte
  - `M` src/companion/settingsSearch.ts
  - `M` src/lib/aiEngineer.svelte.ts
  - `M` src/lib/config.svelte.ts
  - `M` src/lib/format.ts
  - `M` src/lib/intentAnswers.ts
  - `M` src/lib/soundFx.svelte.ts
  - `M` src/lib/spotter.svelte.ts
  - `M` src/lib/spotterPhrases.ts
  - `M` src/lib/types.ts
  - `M` src/overlay/BroadcastAlertToast.svelte
  - `M` src/overlay/QuickMenu.svelte
  - `M` src/overlay/widgets/TrackLimits.svelte
  - `M` training/intents/catalog.py
  - `M` training/intents/generate.py
  - `M` training/intents/holdout.py
  - `M` training/intents/paraphrase.py
  - `M` training/intents/train_intent.py
  - `??` .agents/skills/handoff/SKILL.md
  - `??` .agents/skills/resume-project/SKILL.md
  - … y 43 más (`git status`)
- Archivos locales del usuario en `VocesMDTQwen/`: 119 (no tocar)

## Tareas abiertas
- T-0001 · IMPLEMENTED · P1 · Widget de límites de pista con la evaluación de LMU — próximo: El usuario prueba la beta.6 en una sesión con salidas de pista y confirma colores y tiempos.
- T-0002 · IMPLEMENTED · P2 · Nombre del piloto en la radio: sin pausas y con frecuencia ajustable — próximo: Confirmación del usuario en una sesión.
- T-0003 · PLANNED · P1 · Publicar MDT IA ronda 3 y apuntar la app al modelo nuevo — próximo: Esperar resultado de la prueba de la beta.6 y la subida del usuario.
- T-0004 · PLANNED · P1 · Release v1.5.6 — próximo: Esperar orden del usuario.
- T-0005 · IMPLEMENTED · P2 · Tildes rotas en la transcripción («neum�ticos») — próximo: Revisar el RadioLog tras la próxima sesión.
- T-0006 · IMPLEMENTED · P3 · Presets FX onboard calibrados con onboards reales — próximo: Opinión del usuario en el juego.
- T-0007 · BLOCKED · P2 · Entrenamiento en GPU (ROCm) aborta a los pocos pasos — próximo: Tras reiniciar: `train_intent.py --max-steps 300 --amp bf16 --ckpt` y ver si aguanta.
- T-0008 · IMPLEMENTED · P3 · Vibración HF8 Pro: prueba con el asiento real — próximo: Prueba del usuario en casa.
- T-0009 · BLOCKED · P3 · Luces GRID LED Brows controladas por telemetría — próximo: Preguntar al usuario modelo exacto y si funciona con SimHub.
- T-0010 · BLOCKED · P3 · Upscaler temporal propio (plan de CLAUDE.md) — próximo: Retomar solo si el usuario lo pide.

## Nota del agente saliente
Instalado el sistema de memoria compartida (AGENTS.md, ctx.mjs, tasks/, skills /resume-project /handoff /update-context /verify-changes /sync-agents /task-status). La app tiene sin confirmar todo el trabajo de la 1.5.6 (betas 1-6), pendiente de prueba del usuario en LMU (T-0001, T-0002, T-0005). Nada commiteado: no hagas commit ni push sin orden del usuario. Empieza con /resume-project.

## Avisos de coherencia al entregar
- (ninguno)
