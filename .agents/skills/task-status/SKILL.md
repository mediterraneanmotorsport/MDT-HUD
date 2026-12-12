---
name: task-status
description: Informe del estado de las tareas del proyecto: abiertas, bloqueadas, pendientes de validar por el usuario y siguiente paso de cada una.
---

# Estado de las tareas (task-status)

1. `node scripts/agent-context/ctx.mjs task list` (añade `--all` para ver también VERIFIED y CANCELLED). El índice está en `tasks/INDEX.md`.
2. Para las tareas `IN_PROGRESS`, `BLOCKED`, `PARTIALLY_IMPLEMENTED` y las `P1`: `node scripts/agent-context/ctx.mjs task show <id>` y lee
   «Próximo paso», «Problemas» y «Validaciones».
3. Presenta al usuario una tabla corta: tarea, estado, qué falta y quién debe hacerlo (agente o usuario).
   Distingue `IMPLEMENTED` (hecho, falta validar) de `VERIFIED` (validado).
4. Si alguna tarea lleva días sin moverse o su estado no cuadra con el código, dilo y propón corregirla.
