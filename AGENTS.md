# AGENTS.md — reglas compartidas (Claude Code, Antigravity/Gemini y cualquier otro agente)

Este archivo lo cargan todos los agentes. Es corto a propósito: el detalle está en los documentos de
memoria (ver «Niveles de memoria»). Habla con el usuario **en español**, claro y sin jerga.

## 1. Fuentes de verdad
1. El **código** manda sobre lo que hace la app.
2. **Git** manda sobre qué ha cambiado (`git status`, `git log`, `git diff`).
3. La **memoria** (estos documentos) guarda el contexto: decisiones, estado, tareas, siguiente paso.
Si memoria y código no coinciden, gana el código: avisa al usuario y corrige la memoria.

## 2. Niveles de memoria (lee solo lo que necesites)
| Nivel | Archivo | Cuándo leerlo |
|---|---|---|
| 1 | `CURRENT_STATUS.md` + salida de `node scripts/agent-context/ctx.mjs status` | **Siempre** al empezar |
| 1 | `HANDOFF.md` | Al empezar si viene de otro agente o de otra sesión |
| 2 | `PROJECT_CONTEXT.md` | Antes de tocar una zona que no conoces |
| 2 | `TECHNICAL_DECISIONS.md` | Antes de cambiar arquitectura o algo que «parece raro» |
| 2 | `tasks/T-*.md` | La tarea en la que vas a trabajar |
| 3 | `TASK_LOG.md`, `tasks/archive/` | Solo para buscar historia |
No cargues todos los documentos en cada tarea.

## 3. Protocolo al EMPEZAR (o al recuperar tras corte, cambio de agente, rama o días sin tocar)
1. `node scripts/agent-context/ctx.mjs status` → rama, último commit, cambios sin confirmar, tareas
   abiertas, último handoff y avisos de incoherencias.
2. Lee `CURRENT_STATUS.md` y, si existe un handoff reciente, `HANDOFF.md`.
3. Si hay tareas `IN_PROGRESS` o `PARTIALLY_IMPLEMENTED`, abre su archivo y **comprueba en el código**
   lo que dice (que los archivos y cambios existen). No des nada por hecho porque esté escrito.
4. Antes de modificar código, resume al usuario: estado, tarea en curso, siguiente paso propuesto.

## 4. Protocolo al TERMINAR una tarea o la sesión
1. Actualiza el archivo de la tarea (`tasks/T-*.md`): cambios, validaciones, problemas, siguiente paso.
2. Cambia el estado con `ctx.mjs task set <id> <ESTADO> --note "..."` (registra en `TASK_LOG.md`).
3. Actualiza `CURRENT_STATUS.md` (estado real y próximo paso) y, si hubo una decisión técnica,
   añádela a `TECHNICAL_DECISIONS.md`.
4. `node scripts/agent-context/ctx.mjs handoff --from <agente> --to <agente> --note "..."` deja
   `HANDOFF.md` listo para el siguiente agente.
5. `node scripts/agent-context/ctx.mjs check` y corrige los avisos de memoria antes de irte.

## 5. Tareas
Cada unidad de trabajo vive en `tasks/T-NNNN-<slug>.md` (crear con `ctx.mjs task new "<título>"`).
Estados: `PLANNED`, `IN_PROGRESS`, `BLOCKED`, `PARTIALLY_IMPLEMENTED`, `IMPLEMENTED`, `VERIFIED`, `CANCELLED`.
- `IMPLEMENTED` = el código está hecho. `VERIFIED` = **además** se ejecutaron las validaciones
  pertinentes con resultado correcto y están anotadas en la sección «Validaciones» de la tarea.
  La herramienta rechaza `VERIFIED` sin validaciones anotadas.
- Lo que solo puede probar el usuario en el juego (LMU) queda en `IMPLEMENTED` hasta que él confirme.
- Antes de trabajar en una tarea: `ctx.mjs task claim <id> --agent <claude|gemini>`. Si otra tarea o
  agente la tiene reclamada hace menos de 12 h, la herramienta avisa: **para y pregunta al usuario**.
  Para trabajo en paralelo, usad ramas distintas.

## 6. Git: proteger el trabajo
- Nunca sin permiso explícito del usuario: `git reset`, `git clean`, `git checkout -- <ruta>`,
  `git stash`, `git commit`, `git push`, `git merge`, `git rebase`, borrar ramas.
- No borres ni reescribas cambios sin confirmar que no hiciste tú (pueden ser del usuario o del otro agente).
- `VocesMDTQwen/` contiene voces y caché personales del usuario: no las añadas a commits.
- Releases: solo cuando el usuario diga explícitamente «publicar» / «sacamos la release». Las betas se
  compilan en local y se copian a `C:\Users\Miguel\Downloads\MDT-HUD-beta-MDTIA\`.

## 7. Validación (comandos reales del repo)
| Qué | Comando | Base conocida |
|---|---|---|
| Tests JS | `npm test` | 1 fallo previo conocido: `chart-locale` (idioma POSIX en Windows), no es regresión |
| Tipos Svelte/TS | `npx svelte-check --threshold error` | ~70 errores previos en archivos no tocados; filtra por los archivos cambiados |
| Rust | `cd src-tauri && cargo check` / `cargo test --lib` | sin errores |
| Build interfaz | `npx vite build` | correcto |
| Beta Windows | `npx tauri build --bundles nsis --config <json con "version">` | ~5 min |
Lo que depende de Le Mans Ultimate, del micrófono o de hardware (HF8, volante) solo lo valida el usuario.

## 8. Restricciones del proyecto (no negociables)
- **Nunca** incluir DLL de NVIDIA (el usuario elige su `nvngx_dlssnr.dll`).
- Le Mans Ultimate **no tiene safety car**: no hacer estrategias de SC (sí FCY).
- Órdenes de voz por reglas; las **preguntas** van al modelo de intenciones MDT IA y la app calcula la respuesta.
- No escribir en el juego (menú de boxes, teclas) en sesiones online salvo lo que ya hace la app a petición del piloto.
- No entrenar con la GPU mientras el usuario juega.
- `npm install` / dependencias nuevas: pedir permiso antes.
- No usar la foto de perfil del usuario en material promocional.

## 9. Seguridad
- No guardes secretos en la memoria ni en commits: tokens, contraseñas, URL de webhooks (Discord),
  `.env`, `remote_token.txt`, `config.json` del usuario.
- No ejecutes scripts destructivos ni descargues y ejecutes código sin revisarlo.
- Las herramientas de memoria (`scripts/agent-context/`) solo leen git y escriben documentos de memoria
  y `.agents/state/` (no versionado); nunca hacen commits ni tocan código de la app.

## 10. Comandos de memoria
`node scripts/agent-context/ctx.mjs <comando>`:
`status` · `check` · `task new|list|show|set|claim|note` · `handoff` · `snapshot` · `compact` · `verify`.
Ayuda: `node scripts/agent-context/ctx.mjs help`.
Skills/workflows equivalentes: `/resume-project`, `/handoff`, `/update-context`, `/verify-changes`,
`/sync-agents`, `/task-status` (Antigravity: `.agents/skills/`; Claude Code: `.claude/skills/`).
