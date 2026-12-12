---
name: sync-agents
description: Detecta divergencias entre agentes: cambios de otro agente desde la última sesión, tareas reclamadas por ambos, memoria desactualizada o contradicciones con el código.
---

# Sincronizar agentes (sync-agents)

1. `node scripts/agent-context/ctx.mjs status`: revisa «Commits nuevos / Cambios sin confirmar que no estaban al cerrar la última sesión»
   (trabajo del otro agente o del usuario) y el último handoff.
2. `node scripts/agent-context/ctx.mjs check`: avisos de CONFLICTO (dos agentes sobre los mismos archivos), duplicados, tareas estancadas,
   archivos citados que no existen, HEAD distinto al documentado, posibles secretos.
3. Para cada cambio ajeno: `git diff -- <archivo>` y relaciónalo con su tarea. Si no hay tarea, crea una con
   `node scripts/agent-context/ctx.mjs task new` o anótalo en la tarea correspondiente.
4. Si dos agentes tienen la misma tarea o archivos: **no edites**. Explica el conflicto al usuario y propón
   una rama por agente.
5. Corrige la memoria que esté desactualizada (`node scripts/agent-context/ctx.mjs status --write` para el bloque de git) y resume al usuario.
6. Nunca uses `git reset`, `git clean`, `git stash`, `checkout` destructivo, commit, push ni merge sin permiso.
