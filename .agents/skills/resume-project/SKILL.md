---
name: resume-project
description: Recupera el contexto completo del proyecto MDT-HUD al empezar una sesión, tras agotar tokens, cambiar de agente o de rama, o retomar tras días. Úsalo antes de tocar código.
---

# Retomar el proyecto (resume-project)

Objetivo: saber el estado **real** antes de modificar nada. No cambies código durante esta skill.

1. Ejecuta `node scripts/agent-context/ctx.mjs status`. Anota: rama, último commit, cambios sin confirmar, cambios aparecidos desde la
   última sesión (pueden ser del otro agente o del usuario), tareas abiertas, último handoff y avisos.
2. Lee `CURRENT_STATUS.md`. Si el último handoff es reciente o viene de otro agente, lee `HANDOFF.md`.
3. Para cada tarea `IN_PROGRESS`, `PARTIALLY_IMPLEMENTED` o `BLOCKED`: `node scripts/agent-context/ctx.mjs task show <id>` y comprueba en
   el código que los archivos y cambios descritos existen (`git diff -- <archivo>`, búsqueda en el código).
4. Si memoria y código no coinciden, anótalo para el usuario y corrige la memoria (gana el código).
5. Solo si vas a tocar una zona nueva: lee la parte de `PROJECT_CONTEXT.md` que corresponda y, si es un
   cambio de arquitectura, `TECHNICAL_DECISIONS.md`.
6. Presenta al usuario, en español y en pocas líneas: estado, tarea en curso, problemas y el siguiente paso
   que propones. **Espera su conformidad antes de modificar código** si hay dudas o conflictos.
