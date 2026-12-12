---
name: update-context
description: Actualiza la memoria del proyecto (CURRENT_STATUS, PROJECT_CONTEXT, TECHNICAL_DECISIONS, tareas) tras un cambio relevante, sin hacer handoff.
---

# Actualizar la memoria (update-context)

1. `node scripts/agent-context/ctx.mjs status` para ver qué cambió.
2. Según lo ocurrido, actualiza **solo** lo necesario (cambios incrementales, sin reescribir documentos):
   - Estado o próximo paso → `CURRENT_STATUS.md` (manténlo corto; luego `node scripts/agent-context/ctx.mjs status --write`).
   - Arquitectura, módulo, integración, puerto o regla → `PROJECT_CONTEXT.md`.
   - Decisión técnica → nueva entrada en `TECHNICAL_DECISIONS.md` (las antiguas se marcan SUSTITUIDA).
   - Avance de una tarea → `node scripts/agent-context/ctx.mjs task note` / `node scripts/agent-context/ctx.mjs task set`.
3. No copies razonamientos largos ni salidas de herramientas: solo hechos verificables y necesarios.
4. No guardes secretos (tokens, URL de webhooks, `.env`, `config.json` del usuario).
5. `node scripts/agent-context/ctx.mjs check` y corrige lo que señale.
