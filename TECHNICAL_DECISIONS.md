# TECHNICAL_DECISIONS — registro de decisiones (nivel 2)

Una entrada por decisión vigente. Formato: `## D-NNN título (fecha) · estado`. Estados: VIGENTE,
SUSTITUIDA por D-xxx, REVISAR. No borres decisiones: márcalas como sustituidas.

## D-001 Leer LMU sin inyección (2026) · VIGENTE
Memoria compartida + API REST local + `trace_*.txt`. Motivo: anticheat y estabilidad; sin plugins.

## D-002 Órdenes por reglas, preguntas por modelo de intenciones (2026-12-09) · VIGENTE
Las órdenes de voz (boxes, electrónica) siguen siendo reglas deterministas. Las preguntas van a MDT IA,
que solo elige una intención; la app calcula la respuesta con datos reales (`intentAnswers.ts`).
Motivo: un LLM de 4B ocupaba ~3 GB de VRAM mientras se juega y podía inventar números.

## D-003 MDT IA en CPU con llama.cpp y gramática (2026-12-09) · VIGENTE
Qwen3-0.6B ajustado, GGUF Q5_K_M (~444 MB), `llama-server` CPU con gramática GBNF que limita la salida
a las intenciones; umbral de confianza 0,6. Coste ~40–130 ms por pregunta sin usar la GPU del juego.

## D-004 Modelos y datos con licencia permisiva, app MIT (2026) · VIGENTE
Nada de código GPL. Qwen (Apache-2.0), llama.cpp (MIT). No se distribuyen DLL de NVIDIA/Intel.

## D-005 Sanciones y límites de pista desde el log del juego (2026-12-10) · VIGENTE
La memoria compartida solo da el número de sanciones. El tipo/motivo y la evaluación de límites de pista
(«Off Track», «Back On Track» + `Pts`, «No Track Cut», «Warning», «Illegal Pass») salen de
`UserData/Log/trace_*.txt` (`lmu/penalties.rs`) → `Snapshot.raceControl`. Umbrales de color del widget:
`Pts` ≤0,05 amarillo, ≤0,12 naranja, >0,12 rojo; «No Track Cut» verde.

## D-006 Cuenta atrás de salida lanzada por distancia del líder (2026-12-10) · VIGENTE
LMU pasa de formación (fase 3) a verde (5) sin fase 4 en salidas lanzadas. El verde llega cuando el
líder está ~125–130 m antes de la línea; se aprende por circuito en `localStorage` (`startCountdown.ts`).

## D-007 Voz: nunca esperar indefinidamente (2026-12-09) · VIGENTE
Todo audio de radio se resuelve aunque lo corten (`PcmStreamPlayer.stop`, `currentAudioDone`); el
push-to-talk tiene prioridad (`radioHeld`) y cancela frases pendientes. Motivo: el PTT quedaba bloqueado.

## D-008 Nombre del piloto sin comas (2026-12-10) · VIGENTE
La voz hace pausa en cada coma; el nombre se intercala sin comas (`noPauseAroundName`). Frecuencia por
defecto 15 % (spotter) y la mitad en el ingeniero.

## D-009 Releases (2026) · VIGENTE
Tag `v*` → GitHub Actions (`release.yml`, tauri-action) → instalador + firma + `latest.json`. Betas en
local con `--config {"version":"x.y.z-beta.N","bundle":{"createUpdaterArtifacts":false}}`. Publicar solo
con orden explícita del usuario. Las releases de modelos (`mdt-ia-N`) no se marcan como «latest».

## D-010 Presets FX calibrados con medidas (2026-12-10) · VIGENTE
Presets onboard ajustados midiendo luminancia/saturación/tono por regiones en capturas de LMU frente a
onboards reales y renderizando con el shader real (test ignorado `fx_preview_on_a_screenshot`).
Autoexposición desactivada en esos presets para no deshacer el calibrado.

## D-011 Memoria compartida entre agentes en el repositorio (2026-12-10) · VIGENTE
`AGENTS.md` + documentos de memoria + `tasks/` + `scripts/agent-context/ctx.mjs` (sin dependencias).
Procedimientos como skills de Antigravity (`.agents/skills/`), con workflows de compatibilidad
(`.agents/workflows/`, obsoletos en Antigravity) y envoltorios para Claude Code (`.claude/skills/`).
`.gitignore` versiona solo `.claude/skills/`, `.claude/agents/` y `.claude/settings.json`.

## D-012 Auditorías externas de rendimiento: medir antes de tocar (2026-12-12) · VIGENTE
Una auditoría hecha con ChatGPT sobre el binario v1.5.5 del PC de otro usuario (sin código fuente) llevó a
aplicar de golpe su «plan de optimización» en las betas 10–16 (emisión de snapshots según visibilidad de
ventanas, prioridad baja de CPU/GPU para Qwen3-TTS y llama-server, parar servidores de IA al cambiar
ajustes, sin precalentar voces en pista, modo máximo rendimiento…) y rompió la radio y otras cosas; se
volvió a la beta.9. Regla: una auditoría externa da **hipótesis**; cada cambio de rendimiento va por
separado, con medida antes/después (PresentMon/CapFrameX en LMU) y prueba del usuario, y nunca toca a la
vez el flujo de snapshots, la radio y el ciclo de vida de los servidores de IA. Ojo: la ventana `main`
(companion) ejecuta spotter, ingeniero y PTT: no es «solo interfaz» y no se le recorta la telemetría.

## D-013 Voz: ApexPit sustituye a PyTorch (2026-12-15) · VIGENTE
El motor de voz es **ApexPit**: qwentts.cpp (MIT, ggml) compilado con Vulkan, con los mismos pesos
Qwen3-TTS 0.6B Base (Apache-2.0) en GGUF: talker **Q6_K** (cuantizado en el PC del usuario desde el BF16
de huggingface.co/Serveurperso/Qwen3-TTS-GGUF) y códec Q8_0. Medido en RX 9070 XT frente a PyTorch con el
mismo texto y voz: VRAM 3,98 → 2,0–2,2 GB, 8 frases 17,4 → 5,8 s, primer audio en streaming ~0,1–0,35 s.
Q5_K_M y Q4_K_M no emiten fin de frase (cada frase llega al máximo de 164 s): Q6_K es el mínimo. FP8 no
se usa: solo RX 9000/RTX 40-50 y PyTorch ROCm en Windows no lo soporta bien; Q8_0/Q6_K funcionan en
cualquier GPU con Vulkan. Programas en `ApexPit/bin` (versionados y empaquetados como SttWhisper: build
con GGML_CPU_ALL_VARIANTS + GGML_BACKEND_DL para cualquier CPU, más el runtime VC++ 14.52); modelos en
`VocesMDTQwen/ApexPit/models` (los baja el instalador). `qwen3_tts_server.py` conserva la API, la caché, los
perfiles y los paquetes, arranca `tts-server.exe` (puerto libre desde 18431) y prepara cada voz con
`qwen-codec.exe` en CPU (`<perfil>/.apexpit/`), porque registrarla desde WAV dentro del servidor deja
+764 MB de VRAM. El entorno Python solo necesita numpy + soundfile. Hallazgo útil: en Windows ROCm la VRAM
que PyTorch libera no vuelve a Windows (solo se reutiliza para el mismo tamaño).

## D-014 El ingeniero IA se encarga de todo: el «spotter» deja de existir para el usuario (2026-12-15) · VIGENTE
Petición del usuario: «spotter» e «ingeniero IA» causaban confusión. Los avisos de pista (coche al lado,
banderas, límites, daños, récords, ánimo) los dice solo el ingeniero, con su voz: `spotter.callsOn()` =
ingeniero encendido con motor de voz + `config.spotter.enabled !== false` (ahora «Avisos de pista»). Los
audios grabados `Perfil/<voz>` ya no suenan en pista (solo quedan para pruebas forzadas con el ingeniero
apagado); la detección de coches al lado sigue corriendo para la vibración HF8 aunque el ingeniero esté
apagado. Interfaz: fuera la pestaña «Spotter de Voz»; sus opciones están en Ingeniero IA → «Avisos de
pista» (`engineer/TrackCallsPanel.svelte`). Las claves de configuración siguen siendo `config.spotter.*` y
el código interno conserva el nombre `spotter` (compatibilidad con configuraciones guardadas). Los
volúmenes de voz de Overlays/QuickMenu/EditStudio controlan ya `aiEngineer.volume`.
- **Ampliación (mismo día):** no hay dos sitios. «Avisos de pista» desaparece como sección: los avisos son temas de la **Radio** (un solo panel con nivel, temas, curvas y nombre). Un único «silenciar» para todo: el nivel «Silencio» de la radio (atajos, volante, paleta, móvil). Las categorías y el interruptor antiguos del spotter se migran al cargar y ya no se usan.

## D-015 Una sola cola de radio para todo lo que dice el ingeniero (2026-12-15) · VIGENTE
- **Problema:** cortes a media frase. Avisos de pista y mensajes del ingeniero tenían turnos separados; cualquier mensaje nuevo cortaba en seco el que sonaba.
- **Decisión:** `src/lib/radioQueue.ts` decide los turnos de todo (avisos, mensajes propios, respuestas). Prioridades: 0 respuesta al piloto (solo espera a un urgente), 1 urgente (coche al lado, banderas: corta con fundido corto), 2 importante (espera al final del mensaje o de la frase), 3 secundario (solo con la radio libre). Lo que espera caduca y se sustituye por tema.
- **Descartado (propuesta externa de ChatGPT):** voz Piper para urgentes (las frases fijas ya salen grabadas al instante y mantenemos ApexPit), LLM para redactar avisos (se quedan con reglas, instantáneas y sin inventar), VAD (se habla con botón).
- **Ampliación:** `radioSaid.ts` recuerda el dato oído por tema; el mismo dato sin cambios no se repite en 3 minutos (no aplica a urgentes ni respuestas).
- **Ampliación 2 (2026-12-15):** los avisos que cambian rápido se recalculan al darles turno (`recheck`); el ingeniero guarda lo oído (historial de 12) para «¿qué me has dicho de…?» y para el modelo de lenguaje; `raceSituation.ts` sigue la situación (cómo acaba un coche al lado, duelos delante/detrás sin repetir).

## D-016 Los ánimos no se dejan al azar (2026-12-16) · VIGENTE
- **Decisión:** los ánimos salen desde el nivel de radio Normal (antes Completo). Ya no los filtra el azar de `CHATTY`: en su lugar, los ánimos «de ambiente» (constancia, stint limpio, remontada, tramo final, buen ritmo, casi mejoras, vas bien, tras error) guardan 90 s entre sí. Las reacciones a algo concreto (adelantamiento, batalla ganada, defensa aguantada, posición recuperada) no tienen ese hueco.
- **Por qué:** el usuario notó al ingeniero «muy soso»: los ánimos pedían condiciones difíciles, tenían pocas frases formales y la mitad se descartaba al azar.
- **Cómo revertir:** `from: "full"` en `radioRules.ts` y volver a meter los ánimos en `CHATTY` (spotter.svelte.ts).

## D-017 MDT IA lee una ficha de la conversación (2026-12-16) · VIGENTE
- **Decisión:** desde la ronda 6, cada pregunta va al modelo dentro de una ficha: tipo de sesión (carrera/clasificacion/practica), hasta 3 temas de los últimos 2 minutos (intención, quién lo dijo: piloto o radio, ahora ≤30 s / antes) y el último coche nombrado (apellido). La ficha es de una sesión: una sesión nueva, o la misma reiniciada (el reloj vuelve atrás), empieza vacía. App: `src/lib/convContext.ts`; entrenamiento: `training/intents/ficha.py` (mismo texto, comprobado con la misma muestra en las dos pruebas).
- **Por qué:** el usuario pidió que el ingeniero entienda el contexto de lo que se habla, no solo la pregunta anterior; en los registros reales fallaban «¿de qué?», «¿y cuándo lo tendrás?» y frases que no eran para él.
- **Cómo funciona sin romper nada:** `MODEL_READS_CONTEXT` en `llm_local.rs` está en `false` hasta instalar un modelo entrenado con la ficha; con el modelo de la ronda 5 la app sigue enviando solo la pregunta.
- **Cómo revertir:** `MODEL_READS_CONTEXT = false` y volver a `mdt-ia-intents-2.gguf`.

## D-018 El Stream Deck habla con MDT por /__deck/, solo desde el propio PC (2026-12-17) · VIGENTE
- **Decisión:** el plugin (`streamdeck/com.mdt.hud.sdPlugin`) usa rutas propias `/__deck/` del servidor local en `127.0.0.1:1422` (existe en dev y en release), no las del pit wall. Sin token ni ajuste que activar: MDT solo contesta si la conexión viene de loopback, sin cabecera `Origin` y con `X-MDT-Deck`; esas rutas se atienden antes de la respuesta OPTIONS permisiva y sin cabeceras CORS, así que una página web no puede usarlas.
- **Por qué:** el pit wall necesita su código porque llega por la red; el Stream Deck está en el mismo PC y pedir un código al usuario solo complicaría la instalación. Plugin sin paquetes (Node 24 de Stream Deck trae WebSocket y fetch) para no añadir dependencias.
- **Cómo revertir:** quitar la rama `/__deck/` de `handle_client` y `handle_deck` en `mobile_server.rs`, y los oyentes `deck-*` de `remoteControl.svelte.ts`.


## D-019 Voz «Rendimiento»: Kokoro propio en castellano, en el procesador (2026-12-18) · VIGENTE
Motor de voz `perf` («Rendimiento» en la interfaz, sin marcas) para equipos con poca gráfica, donde ApexPit
provoca microparones (beta testers con RTX 2060). Es un Kokoro-82M (Apache-2.0) reentrenado por nosotros con
la receta kikiri-tts (Apache-2.0/MIT) sobre audio que genera ApexPit con nuestras voces. Las voces de fábrica de
Kokoro se descartaron: dicen la θ castellana como «s».
- **Texto a fonemas:** el conversor de castellano es propio (`src/lib/castilianG2p.ts`, port de
  `D:/MDT-cache/kokoro/g2p_es.py`). No usamos espeak-ng porque es GPL.
- **Inferencia:** Rust (`src-tauri/src/perf_voice.rs`) con `ort` 2.0.0-rc.15 en modo load-dynamic y
  `VozRendimiento/onnxruntime.dll` 1.31.1 (MIT). Usa 2 hilos sin espera activa. Modelo fp32 de 310 MB:
  0,65 s para 4,4 s de audio. El int8 (109 MB) se descartó: el usuario lo oía sucio.
- **Archivos:** cada personaje es `%APPDATA%\MDT-HUD\VozRendimiento\voces\<nombre>\voz.onnx` (el modelo con
  la voz dentro) más `foto.jpg`. Se añaden con el asistente «Crear personaje», que comprueba que el modelo carga
  y habla antes de guardarlo. No caben en el repositorio
  (más de 100 MB); para publicar hará falta un recurso descargable.
- **Modo rendimiento:** al apagar ApexPit pasa a esta voz si está instalada, y si no a la ligera.

Alternativas medidas el 2026-12-18:
- ApexPit solo con el procesador: RTF 0,75 con 8 hilos.
- Las voces de fábrica de Kokoro: sin θ castellana.
- **2026-12-19: «Rendimiento» sustituye a «Ligero».** El motor también ejecuta las voces Piper (VITS: entradas
  input, input_lengths y scales, más sid), con su `.onnx.json` y nuestro conversor de castellano, sin piper.exe ni
  espeak-ng. Con elef1, Whisper entiende el 92 % con nuestro conversor frente al 85 % con espeak, y la frase sale
  en 0,07 s.
  - Lee las voces de `VocesONNX` (la de la app y la del usuario) donde están: «Carlos_MDT» → «Carlos». Elena usa el
    hablante «F».
  - «Ligero» sale de la interfaz. La configuración `voiceEngine: "onnx"` pasa a `"perf"` con la misma voz
    (`perfNameOfOnnx`), y `"perf"` es el motor por defecto.
  - El código de piper.exe (`synthesize_onnx_tts`, `install_piper_tts`, ramas onnx de aiEngineer) queda sin uso,
    pendiente de limpiar.
