# Changelog

## [1.5.6](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.5.5...v1.5.6) (2026-12-19) - Voz «Rendimiento», nuevo ApexPit, Stream Deck e ingeniero que conversa

### Novedades
* **Voz «Rendimiento»**: el ingeniero habla en castellano usando solo el procesador (0 % de tarjeta gráfica), pensada para equipos donde la voz en la gráfica provoca tirones. Usa nuestro propio conversor de castellano (la «z» y la «c» como en España) y una frase tarda una fracción de segundo. Sustituye a la antigua voz ligera; si la usabas, pasas a esta con la misma voz.
* **Crear personaje en «Rendimiento»**: añade voces desde su archivo .onnx; la app comprueba que hablan antes de guardarlas.
* **ApexPit, nuevo motor de voces clonadas**: la mitad de memoria de vídeo, unas 3 veces más rápido y una instalación de ~1 GB en vez de ~8 GB. Incluye el asistente **«Crear personaje con tu voz»** (grabas unos segundos o eliges un audio) y una galería de voces con foto.
* **MDTLabs**: voces en la nube con tu propia cuenta, con expresiones, y paquetes de frases para compartir.
* **Ingeniero que conversa**: respuestas variadas, recuerda de qué estabais hablando, prepara la parada paso a paso por voz (neumáticos, presiones, daños, combustible) y te aconseja el setup según lo que notas en el coche.
* **MDT IA mejorado**: entiende más preguntas (también de setup) y puede ir en el procesador o en la gráfica.
* **Límites de pista**: widget con la evaluación del propio juego (avisos, margen real antes de la sanción) y el tipo exacto de sanción.
* **Spotter**: más variedad, clasificación privada sin avisos de tráfico, banderas amarillas solo de tu sector, duelos, lluvia, tráfico de otras clases y ventana de parada.
* **Stream Deck**: plugin propio, se instala desde Ajustes › Dispositivos. Teclas con datos en vivo, hablar con el ingeniero, menú de boxes y electrónica, banderas, semáforo, «parada lista», lluvia y daños.
* **FX fuera del juego**: la opción «Aplicar fuera de LMU (monitor entero)» permite probar DLSS 5 y los efectos sin estar en pista.
* **Aspecto**: temas de diseño nuevos y tamaño de la interfaz ajustable.

### Correcciones
* **Apagar el ingeniero** cierra también su voz y MDT IA, sin dejar programas en marcha.
* **Temperaturas de frenos** correctas en °C (antes salían muy altas).
* **Voz entrecortada** en carrera corregida.
* **Personalidades personalizadas**: su texto ya se aplica en todas las respuestas.
* **Fantasma de tu mejor vuelta**: vuelve a cargarse.
* **Abandono por motor calado**: el spotter ya lo detecta.
* **Importar perfil (.mdtprofile)**: ya no falla.

## [1.5.5](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.5.4...v1.5.5) (2026-12-09) - MDT IA, tarjetas de piloto TV, menú rápido y vibración en el asiento

### Novedades
* **MDT IA (ingeniero que entiende tus palabras)**: un modelo propio y ligero (470 MB, funciona en el procesador, sin usar la gráfica) que entiende la pregunta aunque no uses las palabras exactas. Las respuestas se calculan en el momento con los datos reales de la sesión. Se descarga desde Ajustes › Ingeniero.
* **Preguntas de ingeniero profesional**: «¿en qué posición salgo si entro ahora?» tiene en cuenta el tiempo que se pierde en el pit lane (medido en cada circuito), la parada, el tráfico al salir y la diferencia con parar en la vuelta siguiente.
* **Menú rápido en el juego (Ctrl+Shift+F3)**: un menú tipo videojuego sobre el juego con lo importante ordenado por apartados (HUD, radio, sonidos, vibración, imagen y retransmisión). Se maneja con teclado, ratón o mando.
* **Tarjetas de piloto estilo TV**: la tarjeta del onboard con el degradado de cada equipo o marca, como en las retransmisiones del WEC. Los avisos de vuelta rápida, líder, podio, boxes, FCY y el nuevo aviso de **adelantamiento** usan el mismo estilo.
* **Mi tarjeta**: diseña la tuya (colores, textura, logo, tu foto con tamaño y posición, textos) en Ajustes › General.
* **Vibración en el asiento (experimental)**: Next Level Racing HF8 / HF8 Pro por USB, con los 8 motores (motor, cambios, ABS, TC, pianos, baches, bloqueos, derrapes, golpes y coche al lado). En Ajustes › Dispositivos solo aparecen los dispositivos conectados.

### Correcciones
* **Botón para hablar**: ya no se queda bloqueado. Si un aviso del spotter cortaba la respuesta del ingeniero, el botón dejaba de responder hasta reiniciar la app.
* **Prioridad de la radio**: al pulsar el botón para hablar, el spotter se calla y no habla hasta que oyes la respuesta.
* **Avisos atrasados**: los mensajes que tardan demasiado en generarse se descartan en lugar de sonar todos seguidos con datos viejos.
* **Menú de boxes**: cambiar la parada con el menú del propio juego ya no se deshace. MDT sigue al juego y muestra su página de boxes.
* **Semáforo de salida**: suena al ponerse verde también en las salidas lanzadas (LMU pasa de la formación al verde sin cuenta atrás), y los pitidos de luces rojas solo en la cuenta atrás de las salidas paradas.
* **Respuestas largas**: ya no se cortan; se dicen por frases.
* **Atajo de los FX (teclado, volante y voz)**: enciende y apaga el efecto también con el HUD oculto.
* **Voces MDT-QWEN**: una recarga de voces fallida ya no deja la radio sin voz, y tras actualizar se reinicia el servidor de voz antiguo.

## [1.5.4](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.5.3...v1.5.4) (2026-12-09) - DLSS 5 en NVIDIA (experimental), FX en grabaciones y animación de apertura

### Novedades
* **DLSS 5 en NVIDIA RTX 20/30/40/50 (experimental)**: en FX Studio, elige tu `nvngx_dlssnr.dll` (la oficial en RTX 50, o una de la comunidad en RTX 20/30/40) y MDT-HUD la usa directamente. Incluye modelo (Auto, Original, Comunidad Calidad/Rendimiento), estilo y frecuencia de la red (cada frame, media velocidad o un tercio) para ganar FPS en gráficas modestas. MDT-HUD no incluye ninguna DLL de NVIDIA.
* **Detección de gráfica en DLSS 5**: la tarjeta muestra si tu GPU es compatible. En AMD RX 7000/9000 sigue igual que antes; en gráficas no compatibles (p. ej. RX 6000) aparece un aviso en vez de fallar sin decir nada.
* **Prioridad de GPU**: con DLSS 5 activo, MDT-HUD pide prioridad alta a Windows para no perder FPS cuando Le Mans Ultimate está en primer plano.
* **Animación al abrir y cerrar la app**: presentación estilo retransmisión WEC con el toro de MDT. Se puede desactivar en Ajustes › Animaciones y se salta con un clic o Esc.
* **Una sola instancia**: abrir MDT-HUD otra vez trae al frente la ventana que ya estaba abierta.
* **Aviso de monitor a 60 Hz** en MDT-FG.

### Correcciones
* **Efectos FX en grabaciones**: los efectos ya salen al grabar en pantalla completa o al compartir en Discord.
* **Widget de neumáticos**: el coche ya no se ve encogido debajo de las temperaturas.

## [1.5.3](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.5.2...v1.5.3) (2026-12-08) - Volante y teclado, voz de alta precisión y voces importadas

### Novedades
* **Volante y teclado**: todas las asignaciones de botones y teclas en una sola pestaña de Ajustes, agrupadas y explicadas. Las teclas asignadas ahora también funcionan con Le Mans Ultimate delante.
* **Reconocimiento de voz de alta precisión**: elige entre el modelo estándar (incluido, ~0,5 s) y uno más pesado que se equivoca menos con ruido de motor (descarga de 190 MB).
* **Voces importadas**: las frases de un paquete .mdtvoice.json se guardan como audios en la carpeta de la voz y suenan aunque MDT-QWEN no esté arrancado.
* **Ajustes generales en grupos desplegables**: aspecto, comportamiento, edición, animaciones, broadcast y sistema.
* **Animación al actualizar**: gráficos estilo retransmisión WEC durante la descarga y presentación de la nueva versión con el toro de MDT.

### Correcciones
* **Importar voces**: ya no aparece el archivo «cache_pack» sin audios.
* **Órdenes de voz**: se entienden «ponmedios» y «traceras» del reconocimiento estándar.
* **Modo HUD limpio (F10)**: funciona en carrera, no solo en modo edición.
* **Voz de Windows**: se quita como motor de respuesta del ingeniero; sin MDT-QWEN, las frases que no vienen en el paquete no se leen con otra voz.

## [1.3.0](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.2.3...v1.3.0) (2026-11-21) - Pit Wall Pro, Dash Studio Pro, Sincronización Móvil 30Hz y Mejoras Generales

### Novedades Principales
* **Pit Wall Pro (`/#pitwall`)**:
  * **3 Modos de Vista**: `🖥️ Lovely`, `🧠 Ingeniero` y `📱 Tablet`, con separador arrastrable y paneles reordenables.
  * **Mapa Interactivo de Circuito**: zoom (`1x / 1.6x / 2.4x`), sectores `S1 / S2 / S3` coloreados con banderas amarillas por sector, indicador de lluvia, clics para enfocar coches y marcador fantasma **REJOIN**.
  * **Race Control Feed** en vivo, **Tarjeta de Duelo Directo (<1.8s)**, **Predictor de Tráfico / Doblados**, **Panel de Penalizaciones & Track Limits** y **Línea Temporal de Stints**.
  * **Mapa de Calor Térmico de Neumáticos** (3 bandas Inner/Mid/Outer) + **Degradación `%/vta`** y aviso de esquina crítica.
  * **Animaciones Broadcast**: FLIP al adelantar, banners cinematográficos de banderas, destello morado/verde al cruzar meta y crono **IN PIT** con tiempo total + tiempo parado en box.
  * **Modo Auto-Director** con selector de categoría, **Rivales Vigilados (`★`)**, **Columna VE/Stint**, **Registro de Vueltas + Exportar CSV/Discord**, **10 Temas de Escudería**, **Presets de Rol**, **Lock Layout (`🔒`)** y **Modo Zen (`🧘`)**.
  * **Sectores individuales exactos** (empezando desde `0.000` en cada sector) y visibles para cualquier piloto seleccionado.
* **MDT Dash Studio Pro**:
  * 18 tipos de elementos (Delta Hypercar, 14 iconos motorsport, G-Meter, Volante, Relatives, Sectores, LEDs convergentes/doble barra/clásica), 5 animaciones de arranque, estilos 3D, gradientes transparentes, 5 plantillas nuevas y sincronización completa con Overlay y Móvil.
* **Móvil DDU & Sincronización 30 Hz**:
  * Sincronización directa a 30 Hz sin buffering, sistema **Anti-Sleep** sobre HTTP LAN, bloqueo permanente de Google Translate (`notranslate`) y cambio de páginas desde el volante incluso en pantalla completa.
* **Aplicación General (Companion, Overlays & Windows)**:
  * **Command Center** renovado, **Paleta de Comandos (`Ctrl+K`)**, **Barra Lateral Plegable** con mini-widget de Hz y Spotter, **Asistente de Inicio (4 pasos)** y **Centro de Toasts**.
  * **Guía de Frenada en Boxes (`PitBoxMeter`)** y **Auto-Atenuar widgets en curvas rápidas (`👁️`)**.
  * **Análisis Curva a Curva** (Top 3 curvas donde pierdes más tiempo en frenada y aceleración) y **Race Debrief Card** con exportación a Discord y PNG.
  * **Botones del Volante para Acciones Globales** (Ocultar HUD, Silenciar Spotter, Cambiar Perfil, Marcar Timestamp).
  * **Inicio Automático con Windows** e icono nativo en la **Bandeja del Sistema (System Tray)**.
* **Seguridad en Pista & Spotter**:
  * Detección mejorada de bandera amarilla en el Spotter.
  * Desactivación automática del Spotter cuando el piloto principal no está en pista o cuando se enfoca otro coche.
  * Bloqueo automático de cambio de piloto en Pit Wall y Móvil mientras el piloto principal está conduciendo en pista.

## [1.2.1](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.2.0...v1.2.1) (2026-11-18) - Reubicación de Ajustes de Audio a la Pestaña Overlays

### Improvements
* **Reubicación de Sonidos de Spotter**: Las opciones para elegir y probar el sonido de inicio y fin de locución se han trasladado a la pestaña **Overlays** dentro de la tarjeta de configuración de **Radio de Spotter (Team radio)**, acompañadas de sus botones de prueba `▶ Probar audio`.
* **Reubicación de Alerta de Batalla**: La activación y el botón `⚔️ ▶ Probar audio` del sonido `Battle.mp3` se han integrado directamente en la pestaña **Overlays** dentro de la tarjeta de **Duelo por posición (Battle for Pos)**.
* **Ajustes Limpios**: Eliminados los controles redundantes de la pantalla general de Ajustes.

## [1.2.0](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.1.5...v1.2.0) (2026-11-18) - Dual Perfiles Simultáneos, Multi-Monitor, Standings WEC y Personalización de Audios

### Features & Improvements
* **Soporte de Dos Perfiles Simultáneos (Broadcast vs Overlays en Juego)**:
  * Desacoplamiento total entre el perfil de retransmisión para OBS (`/#broadcast` o `/broadcast`) y el perfil del HUD de conducción para el piloto en juego.
  * OBS carga de forma independiente el perfil de retransmisión configurado sin alterar ni cambiar el perfil activo de conducción en pantalla.
* **Soporte Multi-Monitor Completo en Modo Edición y Configuración**:
  * Los widgets del overlay ahora pueden desplazarse libremente a cualquiera de los monitores conectados (incluyendo pantallas secundarias o laterales con coordenadas negativas o extendidas).
  * El modo edición (`Ctrl+Shift+F9`) expande la ventana del overlay para cubrir todos los monitores disponibles automáticamente.
  * Añadida opción `🖥️ Todos los monitores (Multi-pantalla)` en el selector de pantalla de Ajustes.
* **Standings: Nuevas Columnas y Opciones Configurables**:
  * *Puntos / Sanciones de Penalización*: Columna opcional para visualizar penalizaciones activas (DT, SG, avisos) de cada coche.
  * *Porcentaje de Daño*: Visualización del daño del vehículo en carrocería y suspensión.
  * *Tiempo de Parada en Boxes*: Muestra en vivo la duración del pit stop mientras el coche está en boxes y el tiempo final de la última parada.
* **Standings: Animación de Intercambio de Posiciones estilo WEC**:
  * Transición visual dinámica tipo retransmisión WEC: resalte verde con brillo y flecha para los pilotos que suben posición, y resalte rojo con brillo y flecha para los pilotos que bajan posición.
* **Team Radio Spotter: 4 Diseños Exclusivos**:
  * *WEC Oficial*: Banner televisivo oficial con fondo glassmorphism azul oscuro, ecualizador animado e indicador ON AIR.
  * *Fórmula 1*: Gráfico con esquinas inclinadas en ángulo, cabecera roja «RADIO», tipografía en mayúsculas TV y ecualizador F1.
  * *Cápsula Compacta*: Barra horizontal redondeada y minimalista para habitáculos reducidos con punto de grabación y texto compacto.
  * *Táctico Cyberpunk*: HUD técnico monospace con frecuencia de radio (`FREQ 454.025 MHz // CH-01`), bordes cian neón y retícula táctica.
* **Gestión Personalizada de Sonidos de Spotter y Duelos**:
  * Selector para sonido de inicio de radio con 17 tonos disponibles (`1.mp3` a `17.mp3`, pitido sintético o ninguno) con botón «▶ Probar».
  * Selector para sonido de finalización de radio (`f1-radio-end.mp3`, tonos o dejarlo vacío/ninguno) con botón «▶ Probar».
  * Alerta de sonido para **Batalla por Posición** (`Battle.mp3`) cuando dos coches compiten a menos de 1s, con control de volumen y botón de prueba.
* **Corrección de Reporte a Discord en Modo Edición**:
  * Bloqueado cualquier reporte automático de sesión a Discord cuando se desactiva el modo edición o se apagan los datos demo.

## [1.1.1](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.1.0...v1.1.1) (2026-11-17) - Corrección de Carga de Audios y Sincronización Automática de Perfiles

### Bug Fixes & Improvements
* **Sincronización Automática de Nuevas Carpetas de Voz en %APPDATA%**: Solucionada la condición que impedía a la aplicación volcar nuevos eventos de audio al actualizar cuando la carpeta del piloto ya existía en el equipo. A partir de ahora, cada actualización sincroniza e incorpora automáticamente las nuevas carpetas de eventos sin sobreescribir los audios personalizados del usuario.
* **Soporte de Decodificación URL en Servidor Local de Audios**: Incorporada decodificación de espacios (`%20`) en las rutas HTTP de `/Perfil/`, permitiendo que todos los archivos dentro de carpetas compuestas (p. ej. `Salida Pit Lane`, `Sector Purpura`, `Sector Verde`, etc.) se sirvan y reproduzcan al instante.
* **Búsqueda Insensible a Mayúsculas/Minúsculas en Manifiesto**: El motor del spotter localiza ahora los clips de audio independientemente de si la carpeta o archivo se guardó con mayúsculas o minúsculas (`Bandera amarilla` vs `Bandera Amarilla`, `1.wav` vs `Audio1.wav`).

## [1.1.0](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.0.9...v1.1.0) (2026-11-17) - Radio de Spotter Animada & Triggers de Competición

### Features & Improvements
* **Widget Overlay Animado de Spotter (Team Radio WEC)**: Nuevo widget opcional en pantalla con animación de transmisión en tiempo real, indicador LED «ON AIR», ecualizador de ondas de sonido dinámico y subtítulos de lo que comunica el spotter. Insignias luminosas contextuales según la prioridad y evento (Púrpura, Verde, Rojo, Amarillo, Cian). Totalmente configurable y reposicionable desde la pestaña Overlays.
* **Nuevas Funciones y Triggers del Spotter Contextual**:
  * *Salida Pit Lane*: Aviso de incorporación y pista libre al cruzar la línea de salida de boxes o desconectar el limitador de velocidad.
  * *Salida a Pista*: Mensaje de confirmación de radio check y salida a pista al pulsar «Drive» o abandonar el garaje.
  * *Sectores en Verde*: Notificación inmediata al batir la mejor marca personal en el Sector 1, 2 o 3 con sustitución dinámica del sector.
  * *Sectores en Púrpura*: Notificación al conseguir el récord absoluto de la sesión en el sector.
  * *Vuelta Cancelada*: Aviso en tiempo real de tiempo anulado por límites de pista.
  * *Alerta de Tráfico al Incorporarse*: Aviso prioritario si se aproxima un rival rápido por la recta principal al salir de boxes.
* **Soporte de Perfiles de Audio Dinámicos**: Escaneo automático de archivos de audio `.wav`, `.mp3` y `.ogg` con cualquier nomenclatura (`Audio1.wav`, `1.wav`, etc.) y respaldo inmediato mediante síntesis de voz (TTS) con filtro de radio walkie-talkie.
* **Integración Avanzada con OBS Studio**: Soporte completo para fuentes de navegador con fondo transparente 100% alfa en `http://localhost:1420/#broadcast` y `http://localhost:1420/#overlay`.

## [1.0.8](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.0.7...v1.0.8) (2026-11-16) - Beta Telemetría en Vivo & Pitwall

### Features & Improvements
* **Telemetría en Vivo y Retransmisión Comunitaria**: Se comparte automáticamente la telemetría en tiempo real entre los pilotos y compañeros del equipo Mediterranean Motorsport a través de la red MQTT.
* **Muro de Ingenieros (Pitwall) Completo en la App**: Visualización en vivo del muro de telemetría completo (Lovely Pitwall) dentro de la aplicación, incluyendo tabla de clasificación en directo, mapa de la pista con posiciones de todos los coches, telemetría de pedales (acelerador, freno, embrague), velocidades, marchas, presiones, temperaturas y estado de los 4 neumáticos, electrónica (TC, ABS, BB, Map) y estrategia de combustible.
* **Detección de Sesión en Garaje y Boxes**: La retransmisión y detección de sesión se activa tan pronto el piloto entra al circuito o servidor (incluso en el garaje preparando el coche), mostrando el distintivo `🟡 EN BOXES / GARAJE` o `🟢 EN PISTA`.
* **Identificación Automática del Piloto**: Extracción automática del nombre real del piloto y tags de equipo MDT en Le Mans Ultimate.
* **Opción de Rollback a v1.0.7 Estable**: Botón directo en Ajustes para volver a la versión estable 1.0.7 en cualquier momento si se desea salir de la beta.

### Bug Fixes
* **Corrección de excepción en reloj de pista**: eliminado el formateo por slice en valores numéricos de `timeOfDay`.
* **Protección de geometrías en TrackMap**: blindado el acceso a coordenadas `pos` para coches sin trazada registrada.
* **Ajuste de escalado de Pitwall**: corrección de desbordamientos `h-dvh w-dvw` al visualizarlo embebido dentro de la ventana de la aplicación.
* **Control seguro de desconexión**: blindado el reseteo de sesión y botón `(✕ Salir)` al alternar entre pestañas.

## [1.0.7](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.0.6...v1.0.7) (2026-11-16)

### Bug Fixes

* **Restauración del Actualizador Automático con Firma (`latest.json` & `.sig`)**: reactivado `createUpdaterArtifacts: true` en el empaquetador Tauri para generar automáticamente los artefactos de actualización firmados y `latest.json`, restaurando el botón azul de «Instalar y reiniciar» en la aplicación de todos los usuarios.
* **Botón de Descarga Directa de Fallback**: añadido botón visible «Descargar e Instalar» en el menú lateral y en Ajustes ante cualquier versión más reciente en GitHub.

## [1.0.6](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.0.4...v1.0.6) (2026-11-16)

### Features & Improvements

* **Integración Oficial con Discord (`Ingeniera MDT`)**: Webhook oficial integrado por defecto para todos los miembros y pilotos de MDT (`https://discord.com/api/webhooks/...`). Envío automático al finalizar cada sesión o stint del informe gráfico PNG con el nombre del piloto, tiempos por sector, vuelta rápida, vueltas completadas y telemetría de neumáticos.
* **Modo Broadcast (Espectador) con Selección de Piloto en Tiempo Real**: Perfil de overlays especializado para comentaristas y streamers (`MDT Modo Broadcast`). Al hacer clic sobre cualquier piloto en la tabla de clasificación (Standings o Pitwall), el juego enfoca automáticamente la cámara en dicho coche mediante la API REST de LMU (`/rest/watch/focus/{slotid}`) y todos los complementos (velocidad, marchas, pedales, RPM, neumáticos y consumos) muestran los datos en vivo del piloto seleccionado.
* **DDU Móvil Server-Sent Events (SSE) a 30 FPS**: Arquitectura de transmisión reactiva continua sin saturación de conexiones HTTP ni congelaciones de datos en velocidad o marchas. Incluye soporte de Screen Wake Lock para mantener la pantalla del móvil siempre encendida sin apagarse por inactividad, auto-ocultación de la barra de configuración tras 5 segundos y logotipo oficial de MDT al escanear.
* **Aviso de Limitador de Boxes Preciso**: Detección basada en el bit real del limitador del simulador (`speed_limiter_active`), eliminando cualquier falso destello durante cambios de marcha e indicando el limitador al instante incluso a coche parado.
* **Muro de Ingenieros (Pitwall) con Mapa Interactivo**: Integración del mapa completo del circuito en vivo con telemetría de rivales, estrategia de combustible, lift & coast, meteorología con previsión de cambios y personalización de datos a mostrar.
* **Gestor de Perfiles de Voz del Spotter**: Botón directo para acceder a la carpeta de perfiles de voz `.wav` en Windows con escaneo dinámico de nuevos perfiles de audio personalizados.
* **Auto-escalado de Perfiles entre Resoluciones (Auto-size)**: Ajuste proporcional de posición y tamaño de todos los widgets al importar configuraciones de otras pantallas (p. ej. Ultrawide a 1080p).

### Features & Bug Fixes

* **Opción de Mapa del Circuito sin Recuadro (`showFrame`)**: añadido el interruptor «Mostrar recuadro de fondo» en las opciones del complemento **Mapa del circuito** (y en el menú ⚙️ Configurar del DDU Móvil) para poder mostrar únicamente la silueta del circuito y los coches flotando con contorno de alto contraste sin caja de fondo
* **Corrección de Complementos del Overlay al Desactivar y Volver a Activar**: solucionado el bloqueo por filtro `lastSaved` y la doble escritura asíncrona en `saveConfig()`, garantizando que cualquier complemento reaparezca al instante al reactivarlo, e incorporado auto-ajuste dentro de los bordes del monitor (`WidgetFrame`) para que ningún complemento quede fuera de pantalla en monitores 1080p o con escalado DPI
* **Conexión Wi-Fi del Dashboard Móvil para Todos los Usuarios + Firewall en 1 Clic**: eliminada la IP por defecto estática, añadida detección multi-interfaz (`ipconfig` + rutas LAN priorizando `192.168.x.x` frente a VPNs/adaptadores virtuales), selector de IPs en vivo y apertura automática / botón de 1 clic para autorizar el puerto TCP `1420` en el **Firewall de Windows Defender**

## [1.0.3](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.0.2...v1.0.3) (2026-11-14)

### Features & Bug Fixes

* **Sincronización Reactiva Instantánea en el DDU Móvil (`#mobile`) sin cambiar de página**: corregido el conflicto por el que `loadConfig()` en navegadores móviles llamaba al mock vacío tras la primera carga y mejorada la reactividad en sitio (`applyMergedInPlace` + `config.revision`) junto con el estado compartido `AppState.mobile` en Rust (`< 30 ms`), el endpoint `/__mobile_track_map` y la cabecera `Access-Control-Allow-Private-Network: true`
* **5 Temas Visuales Radicalmente Distintos en App + Overlays + Móvil (con Fuentes Propias)**: `MDT-AURA` (Barlow / cristal aeroespacial neón), `MDT-F1` (Impact / Arial Black Italic con cortes diagonales y franja roja `#e10600`), `MDT-HY` (Bahnschrift / Consolas con textura de fibra de carbono tejida y borde rojo/dorado WEC), `MDT-GT3` (Cascadia Mono 100% digital con cuadrícula de osciloscopio y doble filete verde/amarillo) y `MDT-LMP2` (Franklin Gothic / Georgia con doble franja Gulf naranja y azul cielo), además de selector rápido en la barra superior de la aplicación
* **Nueva Marca de Agua MDT (Stream) con Piloto en Vivo, Bandera SVG del País y Foto Circular**: muestra automáticamente el nombre del piloto que está conduciendo en Le Mans Ultimate, detecta o permite elegir la bandera de su país en SVG nítido y permite subir una foto del piloto recortada dentro de un círculo con anillo luminoso

## [1.0.2](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.0.1...v1.0.2) (2026-11-14)

### Bug Fixes & Improvements

* **Sincronización 1:1 en Tiempo Real entre el Dashboard de PC y el DDU Móvil**: el servidor nativo comparte automáticamente `config.json` (`appConfig`) con el teléfono para que ambos usen exactamente el mismo diseño, opciones, unidades, tema y textos en español (`MARCHA`, `VELOCIDAD`, `LIMITADOR DE PIT ACTIVO`, `TC ACTIVO`, `ABS ACTIVO`, `HÍBRIDO`, `EMPUJE / REGEN / ESPERA`)
* **Lectura de Memoria Compartida a 66 Hz sin Bloqueos (`LMU_Data`)**: eliminado el bloqueo de 250 ms de `LMU_Data_HoldEvent` en LMU y desactivado el bucle de prueba `mock.ts` en clientes móviles (`#mobile`, `#pitwall`), corrigiendo por completo las **marchas** y el panel en vivo de **TC (`SLIP / CUT`), ABS, MAP, BB, Migración (`MIG`) y Barras (`ARB`)** con resaltado luminoso instantáneo al cambiar cada parámetro

## [1.0.1](https://github.com/mediterraneanmotorsport/MDT-HUD/compare/v1.0.0...v1.0.1) (2026-11-13)

### Features

* **Servidor HTTP Nativo en Rust para DDU Móvil (`#mobile`) y Muro de Ingenieros (`#pitwall`)**: ahora el ejecutable de escritorio `MDT-HUD.exe` incluye su propio servidor integrado en el puerto `1420` sin depender de servidores externos, sirviendo la telemetría a 30 Hz y datos demo en toda la red Wi-Fi (`http://<IP_LOCAL>:1420`)
* **5 Temas Completos de Overlay (`MDT-AURA`, `MDT-F1`, `MDT-HY`, `MDT-GT3`, `MDT-LMP2`)** seleccionables en vivo tanto en el PC como en el móvil
* **DDU Móvil Individual a Pantalla Completa con Auto-Escalado**: 1 único dashboard por pestaña adaptado automáticamente al 100% de la pantalla del teléfono, con soporte para **Swipe táctil**, botones del volante (60 FPS), **Código QR Wi-Fi** y editor para **ordenar (`↑`/`↓`), eliminar (`✕`) o añadir (`+`) pantallas**
* **Borde Periférico Delta (Verde/Rojo) y Destello Estroboscópico de Batería al 100%**: el borde del Delta y del HUD se ilumina en verde al mejorar tiempo y en rojo al perder, y parpadea con destello verde neón cuando la batería híbrida ERS alcanza el 100%
* **Calculadora de Estrategia y Stints WEC (`StintPlanner`)**, **Semáforo Térmico de Neumáticos (`FRÍO / ÓPT / CAL`) + Balance de Desgaste (`BAL D/T`)**, **Pop-ups Automáticos Inteligentes Opcionales** y **Muro de Ingenieros de 4 columnas (`#pitwall`)**

## [1.0.0](https://github.com/mediterraneanmotorsport/MDT-HUD/releases/tag/v1.0.0) (2026-11-13)

### Features

* lanzamiento oficial de **MDT-HUD v1.0.0** para **Mediterranean Motorsport** con identidad visual `#2287EC`, iconos y logos del toro MDT e interfaz 100% en español
* **Cuadro de mandos (Dashboard)** con 5 modos seleccionables (`WEC Broadcast MDT`, `Cosworth/MoTeC DDU`, `Tacómetro Circular + Volante`, `Compacto Horizontal` y `Clásico`), 3 estilos de luces de RPM, volante animado y barras de pedales integradas
* **Spotter de Voz e Ingeniero de Pista** con 102 audios `.wav` (`Perfil/Sara` y `Perfil/Antonio`), selección aleatoria sin repetición, cola de prioridades P1–P5 anti-bucle y filtro Walkie-Talkie WEC
* nuevos widgets: **Radar de Proximidad**, **Cazador de Rivales (Pace & Catch)**, **Barra de Luces de Cambio LED**, **Contador de Límites de Pista (Track Limits)**, **Asistente de Lift & Coast y Regeneración** y **Marca de Agua MDT (Stream)**
* resaltado automático de **compañeros de equipo MDT** en Clasificación, Relativo y Mapa del Circuito
* exportación de **Informe Gráfico PNG de Sesión con logos de MDT** para Discord y compartición de perfiles `.mdthud.json` con 3 plantillas de equipo

## [0.11.0](https://github.com/szpolny/mulsanne/compare/v0.10.0...v0.11.0) (2026-11-09)


### Features

* improve tyre, fuel saver and relative estimates ([#29](https://github.com/szpolny/mulsanne/issues/29)) ([ea40968](https://github.com/szpolny/mulsanne/commit/ea4096830ae5d22b89f6b01c2e75eb79ea55ca3f)), closes [#28](https://github.com/szpolny/mulsanne/issues/28)

## [0.10.0](https://github.com/szpolny/mulsanne/compare/v0.9.0...v0.10.0) (2026-11-08)


### Features

* ask users to star the project on GitHub ([#23](https://github.com/szpolny/mulsanne/issues/23)) ([88d8345](https://github.com/szpolny/mulsanne/commit/88d83451ed1536e8212e4230164597f637b0a428))
* show the game's car renders for the driven livery ([#25](https://github.com/szpolny/mulsanne/issues/25)) ([6d71e8d](https://github.com/szpolny/mulsanne/commit/6d71e8ddd2b195edb9a4a5df26932d428168e6c5))

## [0.9.0](https://github.com/szpolny/mulsanne/compare/v0.8.1...v0.9.0) (2026-11-07)


### Features

* add experimental Linux support ([#21](https://github.com/szpolny/mulsanne/issues/21)) ([3a294d5](https://github.com/szpolny/mulsanne/commit/3a294d5bcbcaef107e8c7e793cf80b45c8daca3e))

## [0.8.1](https://github.com/szpolny/mulsanne/compare/v0.8.0...v0.8.1) (2026-11-07)


### Bug Fixes

* cache the daily race schedule and fetch it about once a day ([#19](https://github.com/szpolny/mulsanne/issues/19)) ([703ddd5](https://github.com/szpolny/mulsanne/commit/703ddd51476af8b2ecaa8e6cd79aa74f99ce6d8d))

## [0.8.0](https://github.com/szpolny/mulsanne/compare/v0.7.1...v0.8.0) (2026-11-07)


### Features

* show tyre wear per lap, core temperatures and a fuel saver ([#17](https://github.com/szpolny/mulsanne/issues/17)) ([2883126](https://github.com/szpolny/mulsanne/commit/28831263e4c7604f02d1426cd3cf95cbd3b95a6c))

## [0.7.1](https://github.com/szpolny/mulsanne/compare/v0.7.0...v0.7.1) (2026-10-31)


### Bug Fixes

* clean up changelog references and show notes for skipped versions ([#14](https://github.com/szpolny/mulsanne/issues/14)) ([0cca665](https://github.com/szpolny/mulsanne/commit/0cca665a300e0e9e78285900df16dd20330b5431))

## [0.7.0](https://github.com/szpolny/mulsanne/compare/v0.6.1...v0.7.0) (2026-10-31)


### Features

* add per-widget size and opacity ([#11](https://github.com/szpolny/mulsanne/issues/11)) ([1f1ab4e](https://github.com/szpolny/mulsanne/commit/1f1ab4e92f33a16a6123fb8951d5f93646819e92)), closes [#9](https://github.com/szpolny/mulsanne/issues/9)
* choose which monitor the overlay appears on ([#13](https://github.com/szpolny/mulsanne/issues/13)) ([3530790](https://github.com/szpolny/mulsanne/commit/3530790f95897fc4176bc783510c740851e0ab3f)), closes [#8](https://github.com/szpolny/mulsanne/issues/8)

## [0.6.1](https://github.com/szpolny/mulsanne/compare/v0.6.0...v0.6.1) (2026-10-25)


### Bug Fixes

* improve trace chart zoom and pan controls ([64ddf25](https://github.com/szpolny/mulsanne/commit/64ddf25b27e1267aff11d30efbd15e51863ae6eb))

## [0.6.0](https://github.com/szpolny/mulsanne/compare/v0.5.0...v0.6.0) (2026-10-25)


### Features

* add synchronized trace chart zoom controls ([96841f1](https://github.com/szpolny/mulsanne/commit/96841f1b5eab8a23b1725830e787ba638742d5fb))
* display unserved penalty details ([e7f04e7](https://github.com/szpolny/mulsanne/commit/e7f04e7aee32af817f5af4dba170400951e61fa6))


### Bug Fixes

* migrate app data to the new identifier ([b39b942](https://github.com/szpolny/mulsanne/commit/b39b942de2047908e5d7179d1f4d5bcdc362c26f))

## [0.5.0](https://github.com/szpolny/mulsanne/compare/v0.4.0...v0.5.0) (2026-10-23)


### Features

* add optional online lap rankings with manual or automatic uploads ([6f40b7c](https://github.com/szpolny/mulsanne/commit/6f40b7cd2d3649358845d0dc241e849c42cd7246))
* compare your laps with ranked laps' telemetry ([6f40b7c](https://github.com/szpolny/mulsanne/commit/6f40b7cd2d3649358845d0dc241e849c42cd7246))
* record the game version with each session ([6f40b7c](https://github.com/szpolny/mulsanne/commit/6f40b7cd2d3649358845d0dc241e849c42cd7246))
* suggest racing display names and allow anonymous uploads ([6f40b7c](https://github.com/szpolny/mulsanne/commit/6f40b7cd2d3649358845d0dc241e849c42cd7246))

## [0.4.0](https://github.com/szpolny/mulsanne/compare/v0.3.0...v0.4.0) (2026-10-16)


### Features

* add issue reporting guidance ([bade695](https://github.com/szpolny/mulsanne/commit/bade695edb271cc895f6c929c261f14066b48c81))
* show optional lap times in relative widget ([ddc6dd9](https://github.com/szpolny/mulsanne/commit/ddc6dd95ee340a2daed933d6e6c1f6f9780d864d))
* show release notes after app updates ([4f150d9](https://github.com/szpolny/mulsanne/commit/4f150d91dbfcb4a59240efa31c729b361cbc6ec0))
* show repair damage in telemetry widget ([6c0aa59](https://github.com/szpolny/mulsanne/commit/6c0aa5964fbe48ab4510bd26d10578105530a20c))


### Bug Fixes

* preserve fractional track limit points ([31ce72a](https://github.com/szpolny/mulsanne/commit/31ce72a45aa14a0ef36aab93df88cafcc17fc97b))

## [0.3.0](https://github.com/szpolny/mulsanne/compare/v0.2.0...v0.3.0) (2026-10-14)


### Features

* add an option to hide the clutch bar ([e79a272](https://github.com/szpolny/mulsanne/commit/e79a272b808e80218eedbe4cffeb292819552db2))
* add overlay layout profiles ([4868f7c](https://github.com/szpolny/mulsanne/commit/4868f7c5d3af4dd68ee27c85fdcbbb8305edb373))
* add session progress and class position stats ([fe019e8](https://github.com/szpolny/mulsanne/commit/fe019e8c3a79926a1aa537bf77a78511c50fbbc5))
* add virtual energy and improve input widgets ([6ea40c7](https://github.com/szpolny/mulsanne/commit/6ea40c7fbf8cad5269083c79ab46b0cdee790f07))
* customize class standings and lap time highlights ([1ca8dcd](https://github.com/szpolny/mulsanne/commit/1ca8dcd6a5eff02367cd36fe725cdd20a3567040))
* show finish status and chequered flags ([f8b381e](https://github.com/szpolny/mulsanne/commit/f8b381e0ebf0b7d495c2bc6a193531f52519403a))
* show upcoming daily race schedule ([39b7ce1](https://github.com/szpolny/mulsanne/commit/39b7ce152871690c282b8d653a36a29a44af96dd))
* show vehicle status and force feedback on dashboard ([d9ce1a0](https://github.com/szpolny/mulsanne/commit/d9ce1a057e46ee40d012f917a16376cd94014bc5))


### Bug Fixes

* show local yellow only in the player's sector ([c5291bf](https://github.com/szpolny/mulsanne/commit/c5291bff3dd04444cc8e75effa64f8190e4f4798))

## [0.2.0](https://github.com/szpolny/mulsanne/compare/v0.1.0...v0.2.0) (2026-10-13)


### Features

* add installers and auto-updates ([bc9bb7f](https://github.com/szpolny/mulsanne/commit/bc9bb7f306127ab156e2b5fad902fb0f9539ed8c))
