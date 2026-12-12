# Instalación del sistema de memoria y sincronización entre agentes

Estado de la instalación de este sistema (no de la app). Si una sesión se corta, la siguiente lee este
archivo, comprueba los archivos listados y sigue por la primera fase que no esté `HECHA`.

| Fase | Contenido | Estado |
|---|---|---|
| 0 | Auditoría del repositorio | HECHA |
| 1 | Reglas compartidas: `AGENTS.md`, `CLAUDE.md` | HECHA |
| 2 | Memoria: `CURRENT_STATUS.md`, `PROJECT_CONTEXT.md`, `TECHNICAL_DECISIONS.md`, `TASK_LOG.md`, `HANDOFF.md` | HECHA |
| 3 | Herramienta `scripts/agent-context/ctx.mjs` (estado git, tareas, comprobaciones, compactación, handoff) | HECHA |
| 4 | Sistema de tareas `tasks/` con las tareas reales abiertas | HECHA (T-0001…T-0010) |
| 5 | Skills y workflows (Antigravity `.agents/`, Claude Code `.claude/skills/`) | HECHA |
| 6 | Hooks de Claude Code (`.claude/settings.json`) y `.gitignore` | HECHA (activación: ver abajo) |
| 7 | Validación completa | HECHA |

## Auditoría (fase 0) — datos verificados el 2026-12-10

- App: MDT-HUD (Tauri 2 + Svelte 5 + Rust), overlay de telemetría para Le Mans Ultimate. Versión 1.5.5 publicada.
- Rama `trabajo/ingeniero-boxes-electronica`, HEAD `4029d27` (= `origin/main`). 29 archivos modificados y
  9 nuevos sin commit (trabajo de la 1.5.6, betas 1–6), más cambios locales del usuario en `VocesMDTQwen/`.
- Instrucciones de agentes existentes: `CLAUDE.md` (solo la línea de trabajo del upscaler neuronal),
  `.claude/agents/look-evaluator.md`. No había `AGENTS.md`, `GEMINI.md` ni `.agents/`.
- `.gitignore` ignora todo `.claude` (nada de Claude Code se versionaba).
- Scripts: `npm test` (node --test), `npm run check` (svelte-check), `cargo check`/`cargo test --lib` en
  `src-tauri`, betas con `npx tauri build --bundles nsis --config <json>`, release por tag `v*` (GitHub Actions).
- Antigravity (documentación oficial consultada 2026-12-10): lee `AGENTS.md` siempre; reglas en
  `.agents/rules/*.md` (frontmatter `trigger` obligatorio); skills en `.agents/skills/<n>/SKILL.md`
  (`name` + `description`, se invocan con `/<n>`); workflows `.agents/workflows/<n>.md` obsoletos pero activos.

## Registro por fase

**Fase 1** — `AGENTS.md` (nuevo, 6,6 KB < límite de 24 KB de Antigravity); `CLAUDE.md` (añadida cabecera de
Claude Code; el contenido original del upscaler se conserva íntegro como sección, porque
`docs/cadena-actual.md` lo referencia).

**Fase 2** — `PROJECT_CONTEXT.md`, `CURRENT_STATUS.md`, `TECHNICAL_DECISIONS.md` (D-001…D-011), `TASK_LOG.md`;
`HANDOFF.md` generado por la herramienta.

**Fase 3** — `scripts/agent-context/ctx.mjs` (Node, sin dependencias): status, check, task
new/list/show/claim/set/note, handoff, snapshot, compact, verify.

**Fase 4** — `tasks/T-0001…T-0010` con el estado real (IMPLEMENTED = falta la prueba del usuario;
BLOCKED = depende del usuario o del hardware) y `tasks/INDEX.md`.

**Fase 5** — `.agents/skills/<6>/SKILL.md` (procedimientos completos), `.agents/workflows/<6>.md`
(compatibilidad, remiten a la skill), `.claude/skills/<6>/SKILL.md` (remiten a la skill compartida).

**Fase 6** — `.claude/settings.json` (hooks SessionStart y Stop, nunca bloquean, timeout 15 s);
`.gitignore`: `.claude/*` con excepciones para `skills/`, `agents/`, `settings.json`; `.agents/state/` excluido.

**Fase 7 — validaciones ejecutadas (2026-12-10)**
- Copia aislada con git propio: crear tarea, duplicado rechazado, reclamar, conflicto entre agentes (salida 2),
  `VERIFIED` sin validaciones rechazado, `VERIFIED` con validación aceptado, detección de commits y archivos
  nuevos de otro agente entre sesiones, detección de un webhook de Discord pegado en la memoria, handoff,
  compactación (simulación y `--apply`), estado inválido, numeración tras archivar, conflicto por archivos
  compartidos entre tareas de agentes distintos, error de hook registrado sin bloquear (salida 0). Todo correcto.
- Repo real: `ctx.mjs verify --full` → npm test (solo el fallo previo conocido), `git diff --check`,
  `cargo check`, svelte-check en archivos cambiados: todo OK. `ctx.mjs check` → sin avisos.
- Comandos de los hooks probados a mano desde otra carpeta: salida 0, escriben `.agents/state/`.
- Skills/workflows: frontmatter (`name` = carpeta, `description`), tamaño < 12.000 caracteres.
- Corregidos durante la validación: hora de reclamación sin zona horaria, primer archivo de `git status`
  sin punto inicial, errores previos de svelte-check tratados como base conocida.

## Intervención manual pendiente
1. **Hooks de Claude Code**: se cargan al iniciar una sesión nueva. En esta sesión, abrir `/hooks` una vez
   (o reiniciar Claude Code) para que los lea. Comprobación: al empezar, el contexto debe incluir
   «== MDT-HUD · contexto (ctx.mjs status) ==».
2. **Antigravity**: abrir el proyecto y comprobar que `/resume-project` (y las otras cinco) aparecen al
   escribir `/`. Las skills están en el formato oficial (`.agents/skills/<n>/SKILL.md`); si una versión
   antigua solo muestra workflows, los de `.agents/workflows/` remiten a las mismas instrucciones.
   Antigravity carga `AGENTS.md` siempre (documentación oficial).
3. **Commit**: estos archivos no se han confirmado (regla: sin commits sin orden del usuario).

## Limitaciones
- La sincronización es documental: cada agente debe ejecutar el protocolo (las skills lo guían). No hay
  hooks equivalentes verificados en Antigravity: allí la recuperación empieza con `/resume-project`.
- La detección de «otro agente» compara con el último snapshot local (`.agents/state/`, no versionado):
  funciona en el mismo PC; en otro PC, el agente se apoya en `HANDOFF.md` y en git.
- El bloqueo de tareas es cooperativo (avisa y para), no un cerrojo real.
