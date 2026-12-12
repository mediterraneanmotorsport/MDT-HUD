# TASK_LOG — historial resumido (nivel 3)

Una línea por hecho relevante, la más reciente al final. `ctx.mjs task set` añade líneas solo.
`ctx.mjs compact` mueve las entradas antiguas a `tasks/archive/` cuando pasa de 200 líneas.
Formato: `AAAA-MM-DD HH:MM · agente · tarea · texto`.

<!-- ctx:log -->
2026-12-09 · claude · - · Release v1.5.5 (commit 4029d27): MDT IA, tarjetas TV, menú rápido, HF8, radio sin bloqueos.
2026-12-09 · claude · - · Betas 1.5.6-beta.1/2: corrección de las «s» borradas, rivales aproximados, coche por posición, RadioLog.
2026-12-10 · claude · - · Betas 1.5.6-beta.3–5: sanciones/avisos LMU, cuenta atrás salida lanzada, spotter variado, presets FX onboard.
2026-12-10 · claude · - · Beta 1.5.6-beta.6: límites de pista estilo LMU, nombre sin comas, prompt Whisper ASCII.
2026-12-10 · claude · - · MDT IA ronda 3: GPU abortaba (ROCm); entrenada en CPU desde la ronda 2; holdout 75/81; instalada en local.
2026-12-10 · claude · - · Instalado el sistema de memoria y sincronización entre agentes (AGENTS.md, ctx.mjs, tasks/, skills).
2026-12-10 10:24 · claude · - · handoff a gemini: Instalado el sistema de memoria compartida (AGENTS.md, ctx.mjs, tasks/, skills /resume-project /handoff /update-context /verify-changes /sync-agents /task-statu
2026-12-10 10:24 · claude · - · handoff a gemini: Instalado el sistema de memoria compartida (AGENTS.md, ctx.mjs, tasks/, skills /resume-project /handoff /update-context /verify-changes /sync-agents /task-statu
2026-12-10 11:38 · gemini · T-0007 · reclamada
2026-12-10 11:57 · claude · T-0007 · BLOCKED → IN_PROGRESS: Smoke test 300 pasos en GPU RX 9070 XT completado sin abortos (14m53s, loss 0.1135); pendiente validar 2 epocas completas
2026-12-10 12:09 · claude · T-0011 · creada: Spotter en qualy privada, banderas por sector e ingeniero conversacional
2026-12-10 12:09 · gemini · T-0011 · reclamada
2026-12-10 12:13 · claude · T-0011 · IN_PROGRESS → IMPLEMENTED: Qualy privada silenciosa, amarillas filtradas por sector/proximidad e ingeniero conversacional con memoria de seguimiento (19/19 tests + vite build OK)
2026-12-10 12:52 · claude · T-0012 · creada: Selector CPU/GPU Vulkan para MDT IA y prioridad baja en Whisper/Piper
2026-12-10 12:52 · gemini · T-0012 · reclamada
2026-12-10 12:55 · claude · T-0012 · IN_PROGRESS → IMPLEMENTED: Selector CPU/GPU Vulkan para MDT IA + prioridad baja en Whisper y Piper (cargo check/test + vite build OK)
2026-12-10 13:55 · claude · T-0007 · IN_PROGRESS → VERIFIED: 2 epocas completas en RX 9070 XT en 8m 19s (410 pasos, 0 cortes, val 98.0%, holdout 93.8% = 76/81)
2026-12-12 17:26 · claude · - · código devuelto a la beta.9 (64 ediciones de Gemini de las betas 10–16 deshechas en 30 archivos; copia de la beta.16 en D:\MDT-backups\beta16-antes-de-volver-a-beta9_2026-12-12)
2026-12-12 17:31 · claude · - · recuperados de la beta.16 sobre la beta.9: límites de pista + tipos de sanción (penalties.rs scoringStream/NTFS, banner central, TrackLimits) y semáforo rojo→verde; MDT IA apunta a la ronda 5 (mdt-ia-2)
