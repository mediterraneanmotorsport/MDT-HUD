# CLAUDE.md — instrucciones de Claude Code

**Lee primero `AGENTS.md`**: contiene las reglas comunes con Antigravity/Gemini (protocolo de inicio y
cierre, tareas, git, validación, restricciones y seguridad). Este archivo solo añade lo propio de Claude Code.

## Memoria compartida y memoria privada
- La memoria del proyecto vive **en el repositorio** (`CURRENT_STATUS.md`, `HANDOFF.md`,
  `PROJECT_CONTEXT.md`, `TECHNICAL_DECISIONS.md`, `TASK_LOG.md`, `tasks/`). Es lo único que ve Gemini.
- La memoria automática de Claude (`~/.claude/projects/.../memory/`) es privada: úsala para preferencias
  del usuario, pero **todo hecho o decisión del proyecto va también a la memoria del repositorio**.
- No confíes en el resumen de una conversación anterior: verifica con `ctx.mjs status` y el código.

## Automatización instalada
- Hook `SessionStart` (`.claude/settings.json`): ejecuta `ctx.mjs status --brief` y te da al arrancar la
  rama, el último commit, los cambios sin confirmar, las tareas abiertas y los avisos de incoherencias.
- Hook `Stop`: `ctx.mjs snapshot --quiet` guarda el estado de git en `.agents/state/` (no versionado)
  para detectar en la siguiente sesión qué cambió entre medias (por ejemplo, trabajo de Gemini).
  Si un hook falla, deja el error en `.agents/state/hook-errors.log` y nunca bloquea el trabajo.
- Skills del proyecto (`/resume-project`, `/handoff`, `/update-context`, `/verify-changes`,
  `/sync-agents`, `/task-status`): envuelven los procedimientos de `.agents/skills/<nombre>/SKILL.md`,
  que son los mismos que usa Antigravity.
- Antes de que se agote el contexto en una tarea larga, actualiza la tarea y `HANDOFF.md`
  (skill `/handoff`): la siguiente sesión retoma desde ahí.

## Línea de trabajo: upscaler neuronal propio (documento original de este archivo)
El texto siguiente es el contexto con el que empezó esta línea de trabajo; `docs/cadena-actual.md`
recoge las diferencias encontradas con el código real (§0) y manda sobre él.

### Contexto del proyecto

### Qué es esta aplicación
Aplicación propia de reescalado/renderizado neuronal para juegos que funciona **sin inyectarse en el juego**:
- Captura la ventana del juego (captura de ventana).
- Calcula optical flow entre frames.
- Ejecuta la red de DLSS 5 mediante una implementación **tipo HIP** (kernels propios en AMD).
- Presenta el resultado en una ventana/overlay propia.

No usa datos internos del juego (ni depth, ni motion vectors del motor): solo la imagen capturada + optical flow.

GPUs soportadas actualmente: **NVIDIA RTX 20/30/40/50** y **AMD RX 6000/7000/9000**.

### Objetivo
Conseguir calidad similar o mejor que la ruta actual de DLSS 5 con **mucha menos carga de GPU y menos latencia**, aprovechando **DirectX 12 Agility SDK 1.621 + Shader Model 6.10 (LinAlg Matrix)**.

### Hechos clave sobre el SDK (diciembre 2026)
- Agility SDK **1.621.0** (D3D12SDKVersion **621**), retail desde el 2-dic-2026, con **DXC 1.10.2611**.
- Shader Model 6.10 incluye: `linalg::Matrix` (LinAlg), `GetGroupWaveIndex()` / `GetGroupWaveCount()`, groupshared memory variable (límite real vía `MaxGroupSharedMemoryPerGroup`, antes 32 KB), intrínsecos de raytracing (TriangleObjectPositions, ClusterID), `DebugBreak`, UAVs sobre depth buffers, acumulación atómica de vectores en LinAlg.
- Soporte de LinAlg por GPU:
  - RTX 20–50: sí, de momento con driver de desarrollador de NVIDIA.
  - RX 9000: sí (driver AMD Agility SDK Retail Edition 26.20.12.04).
  - RX 7000: SM 6.10 sí, **LinAlg no**.
  - RX 6000: **sin LinAlg**.
  - Intel Arc B: sí (driver beta 101.9261).
- PIX 2612.02 soporta 1.621 y LinAlg (inspección de matrices en el Shader Debugger llegará más tarde).
- Como es la versión retail, no hace falta modo desarrollador de Windows.

### Arquitectura objetivo
1. **Una única cadena D3D12** (runtime 1.621 empaquetado con la app): captura → optical flow → red → presentación, todo en la misma cola/dispositivo, **sin interop HIP↔D3D**.
2. **Dos backends de inferencia**, elegidos al arrancar con `CheckFeatureSupport`:
   - **Rápido:** compute shaders SM 6.10 con `linalg::Matrix` (RX 9000, RTX).
   - **Respaldo:** compute shaders FP16 / dot products empaquetados, o mantener la ruta HIP actual, para RX 6000/7000.
3. **Modelo propio ligero** (p. ej. U-Net pequeña temporal/recurrente): entradas = frame actual + salida anterior reproyectada con el optical flow; la mayor parte del trabajo a resolución reducida; pesos FP16 u 8 bits si el formato está soportado.

### Reglas
- **No destilar ni entrenar a partir de salidas de DLSS 5** (restricciones de licencia de NVIDIA). Entrenar con pares propios: frames a baja resolución + optical flow → capturas nativas/supersampled.
- No romper el soporte actual de ninguna GPU: el camino nuevo se añade junto al existente.
- Medir antes de optimizar.

### Plan de trabajo
1. **Revisar el proyecto** y documentar la cadena actual: captura, interop HIP, optical flow, inferencia, presentación.
2. **Instrumentar tiempos por tramo** (timestamps de GPU en D3D y eventos HIP): ms por frame de cada etapa, resolución de entrada/salida.
3. Determinar si los kernels HIP usan WMMA y cuánto cuesta la interop.
4. Integrar Agility SDK 1.621 + DXC 1.10.2611 en el build.
5. Prototipo: red pequeña en compute shader SM 6.10 con LinAlg dentro de la cadena D3D12.
6. Comparar con la ruta DLSS 5: calidad (PSNR/LPIPS) y coste (ms/frame), e iterar en tamaño de modelo.
7. Implementar el backend de respaldo para RX 6000/7000.
