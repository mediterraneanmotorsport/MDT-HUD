---
name: verify-changes
description: Valida los cambios sin confirmar del proyecto con las pruebas reales del repo y anota el resultado en la tarea. Úsalo antes de marcar una tarea VERIFIED o de un handoff.
---

# Verificar cambios (verify-changes)

1. `node scripts/agent-context/ctx.mjs status` para ver qué archivos cambiaron.
2. Ejecuta `node scripts/agent-context/ctx.mjs verify` (npm test + `git diff --check`). Para cambios en Rust o Svelte, `node scripts/agent-context/ctx.mjs verify --full`
   (añade `cargo check` y `svelte-check` filtrado a los archivos cambiados).
3. Bases conocidas (no son regresiones): fallo `chart-locale` en `npm test`; ~70 errores de svelte-check en
   archivos no tocados (`AGENTS.md` §7).
4. Si tocaste una parte con test propio, ejecútalo aparte (p. ej. `cd src-tauri && cargo test --lib penalties`).
5. Anota cada validación en la tarea: `node scripts/agent-context/ctx.mjs task note <id> --section "Validaciones" --text "comando → resultado"`.
6. Lo que depende de Le Mans Ultimate, micrófono o hardware queda en `IMPLEMENTED`: indica al usuario
   exactamente qué probar. Solo marca `VERIFIED` cuando todo lo pertinente esté validado.
