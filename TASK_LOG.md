# TASK_LOG — historial resumido (nivel 3)

Una línea por hecho relevante, la más reciente al final. `ctx.mjs task set` añade líneas solo.
`ctx.mjs compact` mueve las entradas antiguas a `tasks/archive/` cuando pasa de 200 líneas.
Formato: `AAAA-MM-DD HH:MM · agente · tarea · texto`.

<!-- ctx:log -->
## 2026-12-18 · claude · Stream Deck: parada lista, lluvia y daños (T-0013)
- Plugin 1.4.0.0. Tres teclas nuevas, sin archivos nuevos (el ejecutable incluye la lista de archivos del plugin):
  - «Parada lista» (`pit_ready`, en BOXES): gasolina/energía, ruedas y reparación contra lo recomendado
    (`stopCheck` en `lib/metrics.mjs`); verde si todo cuadra; al pulsar carga lo que falta.
  - «Lluvia» (`rain`, en GOMAS): lluvia, % de pista mojada y tendencia (`RainTrend`, 3 min);
    «A MOJADO»/«A SECO» parpadeando (`tyreSwitch` en `lib/boxes.mjs`, la misma regla que el consejo de ruedas).
  - Daños: la fila «Reparar daños» parpadea con daño ≥ 5 % sin reparar; la 1.ª pulsación pone reparar todo.
  - La pestaña BOXES también parpadea: azul (a mojado), naranja (a seco o box pronto), rojo (box ya).
- Validado: `tests/streamdeck.test.mjs` 36 ok; `npm test` 193 ok / 1 falla conocida; prueba con Stream Deck y MDT
  simulados (una pulsación → 4 de lluvia + reparar + energy_finish). Pendiente: instalarlo (Ajustes › Dispositivos)
  y probarlo en pista.
## 2026-12-18 · claude · Voz Kokoro, fase 1 (prueba fuera de la app)
- Motivo: beta testers con gráficas modestas (RTX 2060) notan microparones con ApexPit. Kokoro-82M (Apache-2.0)
  como motor ligero adicional en CPU; ApexPit sigue siendo el principal.
- En `D:/MDT-cache/kokoro` (venv propio con onnxruntime, modelos ONNX de onnx-community y voces ef_dora,
  em_alex, em_santa). Conversor de castellano propio `g2p_es.py` (sin espeak-ng, que es GPL): reglas del español,
  θ, diptongos, alófonos β/ð/ɣ, acento antes de la vocal tónica, números a palabras y léxico de carreras.
- Medido (Ryzen 7 9700X, CPU): modelo int8 con 2 hilos 0,95 s/frase de media (RTF 0,21); fp32 2 hilos 1,16 s.
  Inteligibilidad con Whisper base: conversor propio Dora 96 % / Alex 93 % / Santa 91 % frente a espeak-ng
  93 / 92 / 87; int8 96 / 94 / 94.
- Audios para el usuario en `Descargas/Prueba-voz-Kokoro` (LEEME.txt). Pendiente: que el usuario los escuche y
  decida la fase 2 (motor «Kokoro (ligero)» en la app). Kokoro no clona voces.
- Resultado de la escucha (usuario): **no suena a castellano**: la θ sale como «s» (doce → «dose», cero → «sero»).
  El conversor sí manda θ; el modelo la convierte en s con las 3 voces españolas, también con voces inglesas y con
  mezclas (medido: energía de siseo 4-11 kHz igual con θ que con s en palabras españolas; en inglés sí distingue).
  Probable causa: Kokoro aprendió español con audio latino y fonemas castellanos de espeak. Arreglo real: mod o
  ajuste fino con audio castellano. Único mod encontrado en HF (juangonp/kokoro-spanish-onnx): sin descripción.
- Alternativa medida: **ApexPit en CPU** (`tts-server --device CPU`, 8 hilos, Ryzen 7 9700X, voz Sara, 17 frases):
  primer audio 0,6 s en streaming, frase entera 4,1 s de media, RTF 0,75 (la 1.ª frase 8,9 s por el arranque).
  Misma voz y castellano que en GPU. Pendiente: hilos/prioridad (LMU usa mucha CPU) y probar en CPU modesta.
  Script: `D:/MDT-cache/kokoro/apexpit_cpu.py`.
- **Piloto Kokoro + Clara (2026-12-18)**, en `D:/MDT-cache/kikiri` (receta kikiri-tts, Apache-2.0/MIT):
  ApexPit leyó 3.000 frases (256 del ingeniero + Common Voice CC0) con la voz Clara en 18 min; Whisper dejó 2.606
  (2,7 h). Entrenamiento en la RX 9070 XT (torch 2.11+rocm7.14.1): hizo falta desactivar SDPA fusionada
  (hipErrorInvalidValue) y MIOpen (`cudnn.enabled=False`, 20× más rápido con longitudes variables); batch 4 y
  max_len 100 para no desbordar la VRAM (con 8 pedía 24 GB y Windows tiraba de RAM). Fase 1: 3 pasadas a 3,2 s/paso;
  fase 2: 9 s/paso. θ medida: 0 dB con las voces de fábrica → 4,7 dB (pasada 1) → 6,4 (pasada 3).
  El usuario: pronunciación «perfecta»; tras la fase 2, «muchísimo menos robótica». Pendiente: pasada 5 y decidir el
  entrenamiento completo (más audio, más pasadas, adversario SLM) y la licencia de la voz de referencia de Clara.
- Piloto terminado (16:20): pasada 5 → Whisper 96,4 % en las 17 frases (Dora de fábrica 96 %), θ 4,4 dB de media
  («gracias» la más floja). Audios en `Descargas/Prueba-voz-Kokoro/Clara entrenada`. Checkpoints en
  `D:/MDT-cache/kikiri/StyleTTS2/logs/clara-pilot` (epoch_2nd_00001.pth + voz `out/e5/clara.pt`). GPU libre.
- Origen de la voz de referencia de Clara (usuario, 2026-12-18): es la voz de un familiar suyo (no de un paquete
  comercial). Para publicarla en la app hace falta su permiso expreso.
- **Integrado en la app (sin probar en la app real):** motor «Rendimiento» (`voiceEngine: "perf"`, voz Clara).
  - Archivos: `perf_voice.rs`, comandos `perf_voice_status` y `synthesize_perf_tts`, `castilianG2p.ts` (+ prueba
    con 321 frases idénticas a Python), VoicePanel (motor + «Elegir voz» solo con Clara), cabecera, spotter,
    modo rendimiento. Decisión D-019.
  - Comprobado: cargo test perf_voice 3/3, más la prueba de punta a punta con el modelo instalado (0,78 s para
    4,4 s de audio; Whisper entiende la frase); svelte-check 0 errores; npm test 196/1 conocida; vite build y
    cargo check ok.
  - Pendiente: probarlo en la app, instalador o descarga del modelo para otros equipos, y el permiso de la
    persona de la voz de Clara antes de publicar.
- **«Crear personaje» para Rendimiento** (petición del usuario): cada personaje = `VozRendimiento/voces/<nombre>/`
  con `voz.onnx` (Clara reexportada con su voz dentro: entradas input_ids + speed) y `foto.jpg`.
  - Asistente `PerfVoiceWizard.svelte` (nombre, foto y permiso → elegir .onnx → la app lo carga y le hace hablar
    antes de guardarlo → 4 frases de prueba → «Usar esta voz»). VoicePanel: tarjetas con foto, borrar y
    «＋ Crear personaje».
  - Comandos: `perf_voice_add` (cuerpo binario y nombre en la cabecera), `perf_voice_delete`,
    `perf_voice_set_photo`.
  - Comprobado: cargo test perf_voice 6/6 (con la prueba de punta a punta añadir → hablar → borrar);
    svelte-check 0 errores; npm test 196/1 conocida; vite build ok.
  - Sin probar en la app. Copia de Clara para probar el asistente: `Descargas/Prueba-voz-Kokoro/Clara entrenada/Clara.onnx`.
## 2026-12-19 · claude · FX: «Aplicar fuera de LMU (monitor entero)»
- Hasta ahora DLSS 5 y el resto del FX no funcionaban fuera del juego por dos bloqueos:
  - «Activar solo cuando estás en pista» (encendido de fábrica): sin sesión de LMU, el motor no arranca.
  - `fx_focus_ok`: la ventana FX se esconde si delante hay otro programa que no es LMU ni MDT-HUD.
- Opción nueva `outsideGame` (`outside_game` en NativeFxParams), apagada de fábrica, en FX Studio junto a
  «Compatible con grabación». Encendida, el motor corre sin sesión (con LMU cerrado captura el monitor entero) y no
  se esconde con otras ventanas delante. Se envía también desde OnboardFxLayer y FxOverlayEditor (si no, la
  apagarían). No es un efecto: está en FX_MODIFIER_FIELDS (prueba en idle_tests).
- Comprobado: cargo test idle_tests y fx_engine ok; svelte-check 0 errores; npm test 196/1 conocida; vite build ok.
  Sin probar en la app real.
## 2026-12-19 · claude · Voz «Rendimiento»: Clara sonaba distorsionada en la app
- Causa: el modelo da picos de hasta 1,34. Al pasarlo a WAV de 16 bits se recortaban (0,1–0,25 % de las muestras), y
  el filtro de radio lo saturaba todavía más. Los audios del piloto no lo notaban tanto. En dev, además, la voz no
  aparecía: la app en desarrollo lee `%APPDATA%\MDT-HUD\dev\VozRendimiento` (copiada allí).
- Arreglo: `normalise_peak` en `perf_voice.rs` deja el pico de cada frase en 0,85 (prueba
  `loud_phrases_are_scaled_down_not_clipped`). cargo test perf_voice 6/6.
- Pendiente: que el usuario confirme de oído. Si sigue sonando sucia, probar el modelo fp32 (310 MB) en vez del int8.
- Escucha comparada del usuario: A (PyTorch) y B (ONNX fp32) suenan limpias; C (ONNX int8, la de la app) suena sucia,
  aunque el ruido por encima de 8 kHz medido sea igual. La app pasa a fp32 (`voz.onnx` de 310 MB en
  `VozRendimiento/voces/Clara`, en la carpeta normal y en la de dev). En Rust va más rápido: 0,65 s para 4,4 s de
  audio. El usuario dice que A y B suenan «menos sucias», no del todo limpias: lo que queda es la calidad del piloto
  (2,7 h de audio, 5 pasadas, sin el adversario SLM).
- El usuario intentó añadir `D:\Entrenamiento de voces\exported\elef1.onnx` como personaje «Rendimiento»: es una voz
  Piper (entradas input, input_lengths y scales; la entrenó en noviembre partiendo de davefx). Copiada con su
  .onnx.json a VocesONNX (la normal y la de dev) para el motor «Ligero». El asistente ya reconoce las voces Piper y
  dice dónde van.
## 2026-12-19 · claude · «Rendimiento» ejecuta también las voces Piper; fuera el motor «Ligero»
- Petición del usuario: quitar «Ligero» y pasar sus voces a «Rendimiento». `elef1.onnx` (su voz Piper) copiada a
  VocesONNX.
- `perf_voice.rs`: dos tipos de voz (Kokoro y Piper). Piper: ids «^ fonema _ … $», con ʧ como t + ʃ; scales del
  .onnx.json, length_scale dividido por la velocidad; sid «F» si hay varios hablantes; WAV a 22.050 Hz.
  Personajes: VozRendimiento/voces (borrables) + VocesONNX (la de la app y la de datos, de solo lectura).
  `perf_voice_add` acepta un paquete «MDTVOZ01» con el .onnx.json delante (`split_bundle`).
- Interfaz: fuera «Ligero» de VoicePanel; el asistente acepta .onnx + .onnx.json (selección múltiple); 🗑 solo en los
  personajes creados; el modo rendimiento pasa siempre a «perf»; migración `onnx` → `perf` con la misma voz.
- Comprobado: cargo test perf_voice 9/9 (con la prueba de punta a punta: Clara 0,96 s, Carlos, Elena y Sara 0,12 s
  por frase una vez cargadas); svelte-check 0 errores; npm test 196/1 conocida; vite build ok. Sin probar en la app.
2026-12-19 13:29 · claude · - · compactación: 1 acciones

## 2026-12-19 · claude · Preparación de la v1.5.6 para GitHub
- El usuario: las versiones de GitHub son limpias (no betas). La versión pasa a 1.5.6 en package.json, Cargo.toml y
  Cargo.lock, y el CHANGELOG tiene su apartado de la 1.5.6.
- Release de modelo `mdt-ia-4` creada por la API de GitHub (sesión de git del PC; no hay `gh`), sin marcar como latest,
  con `mdt-ia-intents-4.gguf` (444.414.816 bytes). Descarga comprobada: SHA 453e8e6f…, el que espera llm_local.rs.
