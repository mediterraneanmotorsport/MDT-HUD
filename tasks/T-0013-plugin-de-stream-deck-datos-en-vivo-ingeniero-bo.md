# T-0013 · Plugin de Stream Deck (datos en vivo, ingeniero, boxes, electrónica)

- Estado: IMPLEMENTED
- Prioridad: P2
- Agente: -
- Reclamada: -
- Creada: 2026-12-17
- Actualizada: 2026-12-18
- Archivos: streamdeck/com.mdt.hud.sdPlugin/lib/flags.mjs, streamdeck/com.mdt.hud.sdPlugin/lib/icons.mjs
- Dependencias: -

## Objetivo
- Usar el Stream Deck normal (15 teclas) del usuario con MDT: teclas con datos en vivo y botones para el ingeniero, el menú de boxes, la electrónica y la app.

## Descripción
- (pendiente)
- 2026-12-17 claude: Plugin propio sin dependencias en streamdeck/com.mdt.hud.sdPlugin (Node 24 de Stream Deck: WebSocket y fetch integrados). 7 acciones: Dato en vivo (18 datos), Hablar (pulsar para hablar), Pregunta (12 fijas o texto libre), Cómo noto el coche (12 sensaciones → asesor de setup), Ajuste de parada (fila del menú de boxes ±1/5/10, muestra el valor), Electrónica (TC/ABS/mapa/reparto… con valor), Control de MDT (informe, repetir, callar, radio en silencio, HUD, perfil, TV, FX, energía para acabar). App: rutas /__deck/ en mobile_server.rs (solo 127.0.0.1, sin CORS, rechaza Origin y exige la cabecera X-MDT-Deck; puerto 1422, que existe en dev y en release) y deck-action/deck-pit-changed en remoteControl.svelte.ts (la radio confirma sin «desde el muro»). Instalación: streamdeck/instalar.ps1. Iconos: node streamdeck/make-icons.mjs.

## Criterios de aceptación
- (pendiente)

## Cambios realizados
- 2026-12-17 claude: Hecho y probado sin el aparato; falta probar con el Stream Deck y MDT reales.
- 2026-12-17 claude: 2026-12-17 claude: instalado en el Stream Deck del usuario con instalar.ps1; el registro de Stream Deck dice «[com.mdt.hud] Plugin connected», sin errores.
- 2026-12-17 claude: 2026-12-17 claude: botón en la app (Ajustes › Dispositivos, StreamDeckCard.svelte): el plugin va dentro del ejecutable (src-tauri/src/streamdeck.rs, include_bytes de cada archivo; la prueba bundles_every_plugin_file falla si se añade un archivo al plugin sin listarlo). streamdeck_status (instalado, versión, Stream Deck abierto) y streamdeck_install (cierra Stream Deck, escribe el plugin en %APPDATA%/Elgato/StreamDeck/Plugins, lo vuelve a abrir). Para que salga «Actualizar plugin» hay que subir Version en manifest.json.
- 2026-12-17 claude: 2026-12-17 claude: plugin 1.1.0.0 (iconos nuevos, banderas en ola sin perder datos, semáforo, secuencia de inicio, ráfaga verde); ver TASK_LOG.
- 2026-12-17 claude: 2026-12-17 claude: plugin 1.3.5.0 — BOXES y COCHE como menús (entrar en la función → añadir/quitar), gasolina/energía, ruedas por rueda o sin cambio, consejo de neumáticos, alertas que parpadean (rival < 1 s, box ya/pronto). Consumo medido: 0,2 % de un núcleo y 66 MB sin carrera; 2,1 % y 76 MB en carrera (simulada); GPU 0.
- 2026-12-18 claude: 2026-12-18 claude: plugin 1.4.0.0 — «Parada lista» en BOXES (gasolina/energía, ruedas y reparación contra lo recomendado; al pulsar carga lo que falta), «Lluvia» en GOMAS (pista mojada, tendencia, A MOJADO/A SECO parpadeando) y daños (la fila Reparar daños parpadea si hay daño sin reparar; pulsar repara todo). Pestaña BOXES parpadea azul/naranja para cambiar de gomas. Pruebas 36 ok, e2e simulado ok; sin instalar ni probar en pista. Ver TASK_LOG.

## Validaciones
- 2026-12-17 claude: node --test tests/streamdeck.test.mjs → 11 ok; npm test 157 ok / 1 falla conocida; svelte-check 63 (base); cargo check ok; prueba e2e con Stream Deck y MDT simulados (Node 24.22.1 de Stream Deck) → 7 teclas dibujadas, 7 órdenes correctas, parada 10→15 L

## Problemas
- (vacío)

## Decisiones
- (vacío)

## Próximo paso
- (pendiente)
