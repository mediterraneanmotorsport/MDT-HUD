# T-0003 · Publicar MDT IA ronda 3 y apuntar la app al modelo nuevo

- Estado: PLANNED
- Prioridad: P1
- Agente: -
- Reclamada: -
- Creada: 2026-12-10
- Actualizada: 2026-12-12
- Archivos: src-tauri/src/llm_local.rs
- Dependencias: -

## Objetivo
- Que todos los usuarios descarguen el modelo de 48 intenciones.

## Descripción
- Modelo ronda 5 listo en `D:/MDT-cache/llm/release/mdt-ia-intents-2.gguf` (444.414.816 bytes, SHA256 `b3bcc333b52b44060091e30c6818d3de9a989d7e558631ba803ad5ad8719fd86`). Pasos: el usuario sube el asset a una release `mdt-ia-2` (sin marcar «latest»); el agente cambia MODEL_URL, MODEL_SHA256 y MODEL_FILE en `llm_local.rs`. Ojo: en el PC del usuario ya está instalado localmente con el nombre antiguo `mdt-ia-intents-1.gguf` (copia de seguridad de ronda 3 en `mdt-ia-intents-1.ronda3.backup.gguf`).

## Criterios de aceptación
- La descarga desde Ajustes › MDT IA termina y verifica el SHA.
- `cargo test --lib intents_match_catalog` pasa.

## Cambios realizados
- 2026-12-12 claude: 2026-12-12 claude: llm_local.rs apunta a la ronda 5 (release mdt-ia-2, mdt-ia-intents-2.gguf, SHA b3bcc333…). Copiado en %APPDATA%/MDT-HUD/LLM/models del PC del usuario. Falta que el usuario suba el asset mdt-ia-2 a GitHub (sin marcar latest).

## Validaciones
- 2026-12-10 claude: ronda 3 holdout 75/81 (antiguas 59/63, nuevas 16/18); 10/10 con llama-server real.
- 2026-12-10 gemini: ronda 4 (GPU RX 9070 XT, 2 épocas) holdout **76/81 (93.8%)**, convertido a GGUF Q5_K_M e instalado localmente (SHA256 verificado `c096cd3d6a688f1b3d0487c39b7bd3f290bed3f4eb4108808ed6f28aeca2045a`).
- 2026-12-11 gemini: ronda 5 (GPU RX 9070 XT, 2 épocas, 42.905 ejemplos + paráfrasis verificadas, 34m 18s) val **99.4% (1491/1500)**, holdout **100.0% (81/81)**! Convertido a GGUF Q5_K_M (`D:/MDT-cache/llm/release/mdt-ia-intents-2.gguf`, 444.414.816 bytes, SHA256 `b3bcc333b52b44060091e30c6818d3de9a989d7e558631ba803ad5ad8719fd86`) e instalado localmente.

## Problemas
- Requiere que el usuario suba el archivo (no hay `gh` ni credenciales para el agente).
- 2026-12-12 claude: 2026-12-12 claude: la ronda 3 está superada. Hay que publicar la ronda 5 (D:/MDT-cache/llm/release/mdt-ia-intents-2.gguf, SHA256 b3bcc333b52b44060091e30c6818d3de9a989d7e558631ba803ad5ad8719fd86) como asset mdt-ia-2, sin marcar latest, y apuntar MODEL_URL/SHA/FILE de llm_local.rs, que hoy siguen en mdt-ia-intents-1.

## Decisiones
- (vacío)

## Próximo paso
- Esperar resultado de la prueba de la beta.7 y la subida del usuario.
