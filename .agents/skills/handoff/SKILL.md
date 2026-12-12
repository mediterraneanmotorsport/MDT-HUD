---
name: handoff
description: Deja el trabajo listo para otro agente (Claude Code ↔ Antigravity/Gemini) o para la siguiente sesión: memoria, tareas y HANDOFF.md al día. Úsalo al terminar o antes de quedarte sin contexto.
---

# Transferir el trabajo (handoff)

1. Para cada tarea tocada: `node scripts/agent-context/ctx.mjs task note <id> --section "Cambios realizados" --text "..." --files "a, b"`
   y, si validaste, `--section "Validaciones" --text "comando → resultado"`. Escribe el próximo paso
   concreto en la sección «Próximo paso» del archivo de la tarea.
2. Cambia el estado con `node scripts/agent-context/ctx.mjs task set <id> <ESTADO> --note "..."`.
   `IMPLEMENTED` si el código está hecho; `VERIFIED` solo con validaciones anotadas y correctas;
   `PARTIALLY_IMPLEMENTED` si lo dejas a medias (describe exactamente dónde te quedaste).
3. Actualiza `CURRENT_STATUS.md` (estado real, problemas, último punto validado, próximo paso). Si hubo una
   decisión técnica, añade una entrada `D-NNN` en `TECHNICAL_DECISIONS.md`.
4. `node scripts/agent-context/ctx.mjs handoff --from <tú> --to <otro> --note "qué hiciste, qué queda, qué debe verificar"`.
5. `node scripts/agent-context/ctx.mjs check`: corrige los errores de memoria antes de irte.
6. No hagas commit ni push salvo que el usuario lo pida. Dile en una frase que el handoff está listo.
