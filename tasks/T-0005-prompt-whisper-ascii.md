# T-0005 · Tildes rotas en la transcripción («neum�ticos»)

- Estado: IMPLEMENTED
- Prioridad: P2
- Agente: -
- Reclamada: -
- Creada: 2026-12-10
- Actualizada: 2026-12-10
- Archivos: src-tauri/src/commands.rs
- Dependencias: -

## Objetivo
- Que Whisper no devuelva caracteres rotos.

## Descripción
- Causa: el `--prompt` con tildes llegaba a whisper-cli en la página de códigos ANSI. Arreglo: prompt solo ASCII.

## Criterios de aceptación
- Las preguntas con «neumáticos» llegan bien al RadioLog.

## Cambios realizados
- 2026-12-10 claude: prompt ASCII.

## Validaciones
- 2026-12-10 claude: `cargo check` OK.

## Problemas
- Falta la prueba con micrófono del usuario.

## Decisiones
- (vacío)

## Próximo paso
- Revisar el RadioLog tras la próxima sesión.
