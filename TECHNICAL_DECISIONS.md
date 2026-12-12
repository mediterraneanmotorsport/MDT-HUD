# TECHNICAL_DECISIONS — registro de decisiones (nivel 2)

Una entrada por decisión vigente. Formato: `## D-NNN título (fecha) · estado`. Estados: VIGENTE,
SUSTITUIDA por D-xxx, REVISAR. No borres decisiones: márcalas como sustituidas.

## D-001 Leer LMU sin inyección (2026) · VIGENTE
Memoria compartida + API REST local + `trace_*.txt`. Motivo: anticheat y estabilidad; sin plugins.

## D-002 Órdenes por reglas, preguntas por modelo de intenciones (2026-12-09) · VIGENTE
Las órdenes de voz (boxes, electrónica) siguen siendo reglas deterministas. Las preguntas van a MDT IA,
que solo elige una intención; la app calcula la respuesta con datos reales (`intentAnswers.ts`).
Motivo: un LLM de 4B ocupaba ~3 GB de VRAM mientras se juega y podía inventar números.

## D-003 MDT IA en CPU con llama.cpp y gramática (2026-12-09) · VIGENTE
Qwen3-0.6B ajustado, GGUF Q5_K_M (~444 MB), `llama-server` CPU con gramática GBNF que limita la salida
a las intenciones; umbral de confianza 0,6. Coste ~40–130 ms por pregunta sin usar la GPU del juego.

## D-004 Modelos y datos con licencia permisiva, app MIT (2026) · VIGENTE
Nada de código GPL. Qwen (Apache-2.0), llama.cpp (MIT). No se distribuyen DLL de NVIDIA/Intel.

## D-005 Sanciones y límites de pista desde el log del juego (2026-12-10) · VIGENTE
La memoria compartida solo da el número de sanciones. El tipo/motivo y la evaluación de límites de pista
(«Off Track», «Back On Track» + `Pts`, «No Track Cut», «Warning», «Illegal Pass») salen de
`UserData/Log/trace_*.txt` (`lmu/penalties.rs`) → `Snapshot.raceControl`. Umbrales de color del widget:
`Pts` ≤0,05 amarillo, ≤0,12 naranja, >0,12 rojo; «No Track Cut» verde.

## D-006 Cuenta atrás de salida lanzada por distancia del líder (2026-12-10) · VIGENTE
LMU pasa de formación (fase 3) a verde (5) sin fase 4 en salidas lanzadas. El verde llega cuando el
líder está ~125–130 m antes de la línea; se aprende por circuito en `localStorage` (`startCountdown.ts`).

## D-007 Voz: nunca esperar indefinidamente (2026-12-09) · VIGENTE
Todo audio de radio se resuelve aunque lo corten (`PcmStreamPlayer.stop`, `currentAudioDone`); el
push-to-talk tiene prioridad (`radioHeld`) y cancela frases pendientes. Motivo: el PTT quedaba bloqueado.

## D-008 Nombre del piloto sin comas (2026-12-10) · VIGENTE
La voz hace pausa en cada coma; el nombre se intercala sin comas (`noPauseAroundName`). Frecuencia por
defecto 15 % (spotter) y la mitad en el ingeniero.

## D-009 Releases (2026) · VIGENTE
Tag `v*` → GitHub Actions (`release.yml`, tauri-action) → instalador + firma + `latest.json`. Betas en
local con `--config {"version":"x.y.z-beta.N","bundle":{"createUpdaterArtifacts":false}}`. Publicar solo
con orden explícita del usuario. Las releases de modelos (`mdt-ia-N`) no se marcan como «latest».

## D-010 Presets FX calibrados con medidas (2026-12-10) · VIGENTE
Presets onboard ajustados midiendo luminancia/saturación/tono por regiones en capturas de LMU frente a
onboards reales y renderizando con el shader real (test ignorado `fx_preview_on_a_screenshot`).
Autoexposición desactivada en esos presets para no deshacer el calibrado.

## D-011 Memoria compartida entre agentes en el repositorio (2026-12-10) · VIGENTE
`AGENTS.md` + documentos de memoria + `tasks/` + `scripts/agent-context/ctx.mjs` (sin dependencias).
Procedimientos como skills de Antigravity (`.agents/skills/`), con workflows de compatibilidad
(`.agents/workflows/`, obsoletos en Antigravity) y envoltorios para Claude Code (`.claude/skills/`).
`.gitignore` versiona solo `.claude/skills/`, `.claude/agents/` y `.claude/settings.json`.
