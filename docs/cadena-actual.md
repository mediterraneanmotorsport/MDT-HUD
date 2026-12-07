# Cadena actual de captura → red → presentación (revisión 2026-12-03)

Paso 1 del plan de `CLAUDE.md`. Describe lo que hace hoy el código (árbol de trabajo, no el último commit) y propone dónde medir. No se ha cambiado código.

## 0. Diferencias con lo que dice CLAUDE.md

| CLAUDE.md dice | El código hace |
|---|---|
| Red DLSS 5 ejecutada con kernels **HIP** propios | **No hay HIP en el repo.** La red la ejecuta un binario de terceros, `dlssnr-amd.asi` (DLSSNR-AMD + OptiScaler/RenoDX), que se carga en `MDT-HUD.exe` con `LoadLibraryW` y engancha `IDXGISwapChain::Present` del propio proceso. Corre en un **dispositivo Vulkan propio** (ACO o compilador del driver). Es una caja negra: sin código fuente ni instrumentación interna. |
| Interop HIP↔D3D | Interop **D3D11 ↔ Vulkan con keyed mutex** dentro del ASI ("route" en su log). A eso se suman D3D11 ↔ D3D11 entre procesos y D3D11 ↔ D3D12 (FSR/XeSS). |
| Captura de la ventana del juego | En la revisión: **DXGI Desktop Duplication de la salida 0**. Ahora: **WGC sobre la ventana de LMU** (multimonitor) y Desktop Duplication como respaldo (ver §6). |
| Optical flow como entrada de la red | El flujo óptico propio **solo se usa para generar frames (FG)**. MDT no se lo pasa a la red. El log del ASI dice "motion vectors sampled in place", pero no se sabe qué recurso usa. Hay que verificarlo. |
| Reescalado | **No hay reescalado**: entrada = salida (2560×1440 en el log). La red trabaja a `NRResolutionScale` (2304×1296 = 0,9) y vuelve a resolución nativa. Es un filtro de aspecto/reiluminación. La "SR" del worker (VideoSR, FSR1, NIS/CAS, FSR4) también trabaja a la misma resolución. |
| — | `neural_fx.rs` y `ai_depth.rs` (ONNX Runtime + DirectML) **no están en `lib.rs`**: es código muerto, aunque sirve de precedente de inferencia en D3D12. |

## 1. Visión general

```
LMU (D3D11, su propia swapchain) ──DWM──► escritorio
                                             │
════ Proceso A: MDT-HUD.exe, hilo run_fx_loop, dispositivo D3D11 "A" ═══════════════
 [1] AcquireNextFrame (Desktop Duplication, salida 0)          fx_engine.rs:3288
 [2] CopyResource → copy_tex   (turbo_bypass: → backbuf)        fx_engine.rs:3298-3300
 [3] FX HLSL (solo si !turbo_bypass):                           fx_engine.rs:3320-3718
     auto-exposición 1×1 (staging, Map DO_NOT_WAIT), bloom W/2·W/4,
     radiancia W/8·W/32, PS principal (~30 efectos) → backbuf, copia a prev_tex
 [4] swapchain.Present(0,0)  (swapchain SEQUENTIAL oculta)      fx_engine.rs:3727
        └─► hook dlssnr-amd.asi: D3D11→Vulkan (keyed mutex) → red CC_* en su
            dispositivo Vulkan → vuelta al backbuf ("network" + "route")
 [5] push_frame: CopyResource → shared_tex[slot] + Flush + SetEvent   fg_worker.rs:243-286
════ Proceso B: MDT-HUD.exe --mdt-fg-worker, dispositivo D3D11 "B" ═════════════════
 [6] WaitForSingleObject(evento) / VBlank waitable              fg_worker.rs:1403-1716
 [7] ingest_real_with_sr: SR opcional (AMF VideoSR/FSR1, NIS/CAS, FSR4-ML vía D3D12)  fg_worker.rs:1255
 [8] Flujo óptico propio: pirámide de luma W/2→W/16 + búsqueda   fg_worker.rs:1126 (run_ffx_optical_flow)
     — o AMF FRC (hardware), FSR 3.1 FG (D3D12), XeSS-FG (D3D12)  selección: fg_worker.rs:1428
 [9] Interpolación ×2/×3/×4 + Present(1,0) adaptativo VBlank o Present(0, tearing)  fg_worker.rs:1791 / 1849 / 1969
```

**Ruta sin worker** (DLSS apagado o FG en proceso): tras [3], el mismo proceso A calcula el flujo a W/8 (3 pases PS: flujo → suavizado bilateral → interpolación) y presenta en una swapchain FLIP_DISCARD visible (`fx_engine.rs:3790-3870`).

**Hasta 4 dispositivos GPU por frame:** D3D11 A, Vulkan (ASI), D3D11 B y D3D12 (FSR/XeSS). El objetivo de `CLAUDE.md` es uno solo, en D3D12.

## 2. Etapas en detalle

| # | Etapa | Dónde | Resolución | Notas |
|---|---|---|---|---|
| 1 | Captura | `fx_engine.rs:2533` (DuplicateOutput), `:3288` | monitor completo | Timeout de 16 ms (FG) o 50 ms. `frame_info.LastPresentTime` solo se usa como `!= 0`. |
| 2 | Copia | `:3298-3300` | W×H | Con `CopyResource` de la textura del escritorio a `copy_tex`/`backbuf`: solo funciona si ambas miden lo mismo (ver §6). |
| 3 | FX DX11 | `:3320-3718`, HLSL en `:725-1700` | W, W/2, W/4, W/8, W/32 | Un PS principal grande y pases auxiliares. "Performance mode" salta varios. |
| 4 | Red (ASI) | hook en `Present`, `:3727`; configuración en `dlssnr_amd.rs:805` (ini, recarga en caliente) | red a W·scale | Modelos `CC_SMALL_FP8`, `CC_SILVER_AARDWOLD` y sus variantes INT4, extraídos del `nvngx_dlssnr.dll` del usuario. |
| 5 | Traspaso A→B | `fg_worker.rs:280-285` | W×H BGRA8 | Ping-pong de 2 texturas NT compartidas. Sincronización: solo `Flush` + evento. |
| 6-9 | FG/SR/Present | `fg_worker.rs:773-2010` | W/2..W/16 (flujo), W×H | El worker publica fps/frame_ms en memoria compartida (`FgSharedState`). |

## 3. Interop y sincronización

- **D3D11 A ↔ Vulkan (ASI):** keyed mutex en su propio dispositivo Vulkan. Cuesta entre 1,4 y 2,7 ms por frame según el log (§4). Es el sobrecoste que quiere eliminar la arquitectura objetivo.
- **D3D11 A → D3D11 B (entre procesos):** texturas `SHARED_NTHANDLE`, sin keyed mutex ni fence. El comentario de `fg_worker.rs:278` da por hecho que `Flush()` garantiza el orden entre dispositivos, pero WDDM no lo garantiza. Hay riesgo de que B lea un slot a medio escribir, y eso además falsea las mediciones de latencia.
- **D3D11 B ↔ D3D12 (FSR/XeSS):** `OpenSharedHandle` con fence en el lado D3D12 (`cpp/veyra_dx12_bridge.cpp:111-143, 481-524`).

## 4. Datos que ya hay (log anterior del ASI)

`src-tauri/target/debug/dlssnr-amd.log`: una sesión de 177 s, build antiguo (ruta `Downloads\…`) y ajustes del juego desconocidos. Sirve de orientación, no de línea base.

- GPU: **RX 9070 XT (gfx1201)**. Captura de 2560×1440, red a **2304×1296**, modelo `CC_SMALL_FP8`.
- `evaluate`: **10,7–16,4 ms/frame** (network 8,6–14,0 ms + route 1,4–2,7 ms), unas 50–60 evaluaciones/s.
- "ACO network did not build (PAL metadata version); building with the driver's compiler": la ruta ACO rápida **falló** y se usó el compilador del driver.
- Construcción de la red: 1,5 s. Mientras dura, los frames pasan sin procesar.

## 5. Métricas que existen hoy

- `NativeFxStatus.frame_ms`/`fps`: tiempo de CPU entre `Present` (`fx_engine.rs:3876-3919`) o, en modo worker, lo que el worker escribe en memoria compartida (`:3755-3766`).
- `DlssNrStatus.gpu_ms`: se obtiene analizando el log del ASI (`dlssnr_amd.rs:375`). Solo se actualiza cada 300 evaluaciones.
- **No hay ni una sola query de timestamp de GPU** en D3D11 ni en D3D12. No se mide la latencia de captura.

## 6. Requisitos antes de medir

1. ~~El árbol de trabajo no compila (`fx_engine.rs:3046`, E0061)~~ **Corregido (2026-12-03):** el bucle obtiene el rectángulo con `query_lmu_window` y se lo pasa a `ActivePipeline::create`. Si no encuentra LMU, o la ventana está casi toda fuera de la salida 0, usa el monitor completo. La tubería se recrea cuando la ventana se mueve o cambia de tamaño (se comprueba cada 500 ms).
2. ~~`CopyResource` falla sin avisar con el recorte~~ **Corregido:** cuando no es el monitor completo, la captura usa `CopySubresourceRegion` con un `D3D11_BOX` (`crop_x`/`crop_y`).
3. **Captura de ventana multimonitor (2026-12-03):** si se encuentra la ventana de LMU, ahora se captura con **Windows.Graphics.Capture** (`src-tauri/src/wgc_capture.rs`), sin borde amarillo ni cursor. Funciona aunque la ventana ocupe 2 o 3 monitores. La ventana FX, la swapchain y el worker usan el rectángulo de cliente completo. Desktop Duplication de la salida 0 queda como respaldo (sin LMU, WGC no soportado o fallo al crearlo). Con WGC, el dispositivo D3D11 A se crea sin `SINGLETHREADED` y con `SetMultithreadProtected(true)`, porque el frame pool free-threaded lo usa desde sus propios hilos. La tubería se recrea si cambian el tamaño, el rectángulo o el HWND de LMU. Limitación: WGC no captura juegos en **pantalla completa exclusiva**; hay que usar ventana sin bordes. Ojo con el coste: a 3×2560×1440 la red y los pases FX procesan 3 veces más píxeles.
3. El paso 3 del plan ("¿usan WMMA los kernels HIP?") hay que reformularlo: no hay HIP. La pregunta pasa a ser si el ASI usa WMMA/cooperative matrix en Vulkan. Se responde con una captura de **RGP** (ver instrucciones `V_WMMA_*` en el ISA) o inspeccionando `dlssnr-amd\aco` y `shaders`.

## 7. Propuesta de instrumentación

Principios: desactivada por defecto (flag en config/ini) y anillo de 4 juegos de queries por dispositivo, leídos 3 frames después con `GetData(..., D3D11_ASYNC_GETDATA_DONOTFLUSH)` para no bloquear. Cada frame se envuelve en `TIMESTAMP_DISJOINT`. Salida a CSV (un frame por fila) y medias/p99 en `NativeFxStatus` → `PerfHudOverlay.svelte`.

### Proceso A (`fx_engine.rs`)

| ID | Punto | Tipo | Mide |
|---|---|---|---|
| A0 | `frame_info.LastPresentTime` tras `AcquireNextFrame` (`:3288`) | QPC (ya lo da DXGI) | instante en que DWM compuso el frame del juego |
| A1 | QPC justo al volver `AcquireNextFrame` | QPC | **latencia de captura** = A1−A0; tiempo de espera en Acquire |
| A2/A3 | antes/después de la copia de captura (`:3298-3300`) | GPU ts | coste de la copia |
| A4…A8 | entre pases FX: medidor AE, bloom, radiancia, PS principal, copia a prev (`:3357-3718`) | GPU ts | ms por pase FX |
| A9/A10 | QPC antes/después de `Present` en modo worker (`:3727`) | QPC | tiempo de CPU dentro del hook del ASI (incluye su espera por keyed mutex) |
| A11 | GPU ts antes/después de `Present` en el contexto A | GPU ts | trabajo D3D11 que el ASI encola en A (copias). **El trabajo en Vulkan no aparece aquí.** |
| A12 | `[nr] … ms (network X, route Y)` del log | parser existente | coste de la red y de la interop. Mejor si el ini permite registrar con más frecuencia; si no, medir por fuera con RGP. |
| A13/A14 | antes/después de `CopyResource` a `shared_tex` (`fg_worker.rs:280`) | GPU ts | coste del traspaso A→B |

**Implementado (2026-12-03), proceso A** (`src-tauri/src/stage_timing.rs`):
- Activación: variable de entorno `MDT_FX_TIMING=1` antes de lanzar MDT-HUD.
- Salida: medias cada 500 ms en `NativeFxStatus.timing` (backend `wgc`/`dupl`, W×H, `gpuCaptureMs`, `gpuFxMs`, `gpuPresentMs`, `gpuHandoffMs`, `gpuTotalMs`, `cpuAcquireWaitMs`, `captureLatencyMs` media/máx., `cpuPresentMs`) y un CSV por frame en `mdt-fx-timing.csv`, junto al exe. El CSV tiene filas `cpu` y `gpu` que comparten número de frame; las `gpu` llegan con unos frames de retraso.
- Marcas de GPU: inicio justo antes de la copia de captura → captura → fin de FX → `Present` → traspaso al worker. En la ruta sin worker, `gpuPresentMs` incluye los pases de FG en proceso.
- Latencia de captura: QPC al recibir el frame − `LastPresentTime` (Desktop Duplication) o `SystemRelativeTime` (WGC).
- Pendiente: A12 (red/route del ASI, de momento solo en su log) y todo el proceso B.

### Proceso B (`fg_worker.rs`)

| ID | Punto | Tipo | Mide |
|---|---|---|---|
| B0 | al despertar del evento: `qpc_now_us() − shm.frame_qpc_us` (el campo ya existe) | QPC | latencia del traspaso entre procesos |
| B1/B2 | alrededor de `ingest_real_with_sr` (`:1255`) | GPU ts | coste de SR |
| B3/B4 | alrededor de `run_ffx_optical_flow` (`:1126`) | GPU ts | **coste del flujo óptico** (pirámide W/2..W/16) |
| B5/B6 | alrededor de cada pase de interpolación y antes de cada `Present` | GPU ts | coste por frame generado |
| B7 | QPC del `Present` del frame real | QPC | **latencia de extremo a extremo** = B7 − A0 (mismo reloj QPC en los dos procesos) |
| B8 | dentro de `cpp/veyra_dx12_bridge.cpp` (`mdt_fsr_dx12_dispatch`, `mdt_xess_fg_present`, `amf_frc_bridge.cpp` Submit/Query) | `ID3D12QueryHeap` TIMESTAMP + `ResolveQueryData`; QPC en las esperas de fence | coste de FSR/XeSS/AMF y espera de fences |

Los resultados de B se escriben en campos nuevos `*_us` de `FgSharedState`. A los lee como ya lee `read_stats`.

### Fuera del proceso (validación)

- **PresentMon** sobre `Le Mans Ultimate.exe` y los dos procesos `MDT-HUD.exe`: MsBetweenPresents, latencia de pantalla y modo de presentación (comprobar que el worker usa independent flip).
- **RGP** (AMD) / **Nsight** (NVIDIA) para la cola Vulkan del ASI: desglose de la red, uso de WMMA, ocupación.
- **PIX 2612.02** cuando exista la ruta D3D12 (paso 5 del plan).

### Contexto por frame que conviene registrar

Resolución de captura, resolución de trabajo de la red (`NRResolutionScale` y `Layers` del ini), resolución del flujo, multiplicador FG, motor FG/SR, `turbo_bypass`, modelo, GPU y driver.

## 8. Primera medición (sesión del 2026-12-04)

RX 9070 XT, LMU a 2560×1440 en un monitor, build debug, `MDT_FX_TIMING=1`. Unos 63.000 frames: los primeros ~2.900 con Desktop Duplication y el resto con WGC; worker activo en casi todo el tramo WGC; un tramo con `turbo_bypass`.

| Medida | Valor | Cómo leerlo |
|---|---|---|
| Copia de captura (GPU) | 0,55–0,65 ms | Coste real, muy por encima de lo que debería costar copiar 1440p; a revisar. |
| FX DX11 (GPU) | 0,16–0,24 ms (0 con turbo_bypass) | Coste real, despreciable. |
| `gpuPresentMs` + `gpuHandoffMs` | ≈ 15–16 ms entre los dos | **No es coste: es espera.** La cola D3D11 se bloquea en los keyed mutex del ASI hasta que termina la red en Vulkan. El reparto entre las dos etapas cambia según el modo. |
| Total del frame en la línea de tiempo D3D11 | **16,6–16,7 ms**, clavado | La cadena va sincronizada a 60 Hz. |
| Red DLSS 5 (log del ASI) | **10,07 ms** de media (network 8,74 + route 1,33), máx. 18,5 ms | Red a 2560×1440 completa (sin `NRResolutionScale`), compilador del driver (ACO falló otra vez por "PAL metadata version"). |
| Evaluaciones de la red | ~54/s | Por debajo de 60: la red no da para 60 fps en todos los frames. |
| Latencia de captura, Desktop Duplication | ~5 ms de media | Desde `LastPresentTime` hasta que recibimos el frame. |
| Latencia de captura, WGC | no válida | `SystemRelativeTime` resultó posterior a nuestro QPC en el 99 % de los frames. Ahora se registra con signo para entender el desfase. |
| Espera en Acquire (CPU) | 2–17 ms | Depende del ritmo del juego; sin fps del juego no se puede interpretar. |

**Conclusiones:**
- **La cuenta a batir es la red DLSS 5:** ~10 ms de GPU por frame a 1440p (≈ 60 % de un frame a 60 Hz) más ~1,3 ms de interop. Nuestras etapas propias suman < 1 ms.
- Los timestamps D3D11 no sirven para medir el coste de DLSS, porque recogen esperas de sincronización. Para medir la **carga real de GPU** hace falta PresentMon (`GPUBusy`) o RGP.

**Corregido después de esta sesión:**
1. Las filas `gpu` del CSV llevaban el número del frame en curso en vez del del frame medido.
2. La latencia WGC ahora se guarda con signo.
3. La búsqueda de la ventana en primer plano exige un tamaño mínimo de 640×360, igual que la búsqueda entre ventanas, para no engancharse a ventanas pequeñas de LMU.

## 9. Agility SDK 1.621 + DXC 1.10 (paso 4, 2026-12-04)

- **Paquetes:** `scripts/fetch-agility.ps1` descarga de nuget.org `Microsoft.Direct3D.D3D12` 1.621.0 y `Microsoft.Direct3D.DXC` 1.10.2611.19, comprueba la versión en el `.nuspec` y los coloca en `src-tauri/vendor/agility`, `src-tauri/vendor/dxc` y `src-tauri/D3D12/D3D12Core.dll`. Esas carpetas están en `.gitignore`. CI (`release.yml`) ejecuta el script antes de compilar.
- **Runtime:** sin exportaciones globales `D3D12SDKVersion`/`D3D12SDKPath`. Con ellas, si falta el DLL, `D3D12CreateDevice` falla en todo el proceso (0x887E0003, comprobado), y además cambiarían de runtime los bridges FSR/XeSS existentes. En su lugar, `agility::win::create_device` usa `ID3D12SDKConfiguration1::CreateDeviceFactory(621, <exe>\D3D12\)` y, si falla, el runtime del sistema. El resto de usuarios de D3D12 no se ven afectados.
- **Empaquetado:** `tauri.conf.json` incluye `D3D12/D3D12Core.dll`, que va junto a `MDT-HUD.exe`. En dev, `build.rs` copia también `d3d12SDKLayers.dll` a `target/<perfil>/D3D12/`.
- **Shaders:** `build.rs` compila `src-tauri/shaders/*.hlsl` con DXC. La primera línea del shader lleva los argumentos (`// dxc: -T cs_6_10 -E main`) y el resultado se incrusta como `agility::shaders::<NOMBRE>: Option<&[u8]>`. Sonda: `shaders/probe_sm610.hlsl` (usa `GetGroupWaveIndex()`).
- **Sonda:** `lm-overlay.exe --d3d12-caps` imprime JSON con adaptador, runtime, SM máximo, tier de LinAlg y resultado del PSO SM 6.10.

Resultado en la RX 9070 XT con el driver **32.0.31041.1004**:

| Runtime | SM máximo | LinAlg | PSO SM 6.10 |
|---|---|---|---|
| Sistema (sin DLL) | 6.8 | — | — |
| **Agility 1.621** | **6.9** | **no (tier 0)** | no se intenta |

→ El runtime funciona, pero **este driver no expone SM 6.10 ni LinAlg**. Según `CLAUDE.md`, en RX 9000 hace falta el driver *AMD Agility SDK Retail Edition 26.20.12.04*. Hasta tenerlo, el backend rápido (LinAlg) no se puede ejecutar en esta máquina; el de respaldo (FP16 / dot products empaquetados, SM 6.x) sí.

## 10. Captura de datos de entrenamiento (2026-12-04)

`src-tauri/src/dataset_capture.rs`, conectado en el bucle del FX justo después de la captura. Graba el **frame crudo del juego** (antes de MDT-FX y sin HUD) en clips de N frames consecutivos, más metadatos por frame. Nunca usa salidas de DLSS 5.

Variables de entorno (antes de lanzar MDT-HUD):

| Variable | Valor por defecto | Uso |
|---|---|---|
| `MDT_DATASET_DIR` | — (obligatoria) | carpeta raíz de salida |
| `MDT_DATASET_TAG` | `cap` | etiqueta de la pasada: `low`, `native`, `ss`… |
| `MDT_DATASET_CLIP` | 5 | frames consecutivos por clip (1–32) |
| `MDT_DATASET_INTERVAL` | 2.0 | segundos entre inicios de clip |

Salida: `<dir>/<tag>_<W>x<H>_<unix>/clip_NNNNNN/fKK.png` (RGB8) y `frames.jsonl` (una línea por frame). Cada línea lleva clip, índice, archivo, estado (`ok`, `dropped_gpu`, `dropped_disk`), W×H, backend, QPC, latencia de captura y datos del juego: `session_et`, `player_et`, vuelta, `lap_dist`, velocidad, `pos`, `yaw`, pista, vehículo, hora del día y lluvia. Al recrear la tubería (cambio de tamaño o de ventana) se abre una sesión nueva.

Sin bloqueos: lectura con un anillo de 6 staging textures y `Map(DO_NOT_WAIT)`; PNG (`Compression::Fast`) en un hilo aparte, con un máximo de 24 frames en cola. Lo que no cabe se descarta y queda registrado, para que el entrenamiento ignore los clips incompletos.

Volumen orientativo a 1440p: ~4–6 MB por PNG; con 5 frames cada 2 s, ~10–15 MB/s (≈ 40–50 GB/h).

Uso previsto:
- **Pares sintéticos (A):** pasada `native` o `ss` con LMU a resolución completa (o con supersampling interno). La baja resolución se genera offline con nuestra propia degradación.
- **Pares reales (B):** la misma repetición de LMU dos veces, una con la ventana a baja resolución (`TAG=low`) y otra a resolución completa (`TAG=native`). Los frames se emparejan por `session_et` y se validan con `pos`/`yaw`. En repeticiones hay que **desactivar "solo en pista" en el FX**, porque `in_realtime` es falso. Falta verificar que `session_et` avanza durante las repeticiones.

Pendiente: scripts offline de emparejamiento y degradación, y entorno de entrenamiento. En esta máquina no hay Python instalado.

### 10.1 Primera prueba (2026-12-04): repetición en Bahrain, 2560×1440, WGC, build debug

- **Imagen:** correcta. Frame crudo del juego, sin HUD ni efectos, colores bien. ~6 MB por PNG.
- **Metadatos:** en las repeticiones, la memoria compartida de LMU **no da tiempo ni coche** (`in_realtime=false`, `session_et=0`, sin jugador en los 759 frames). → **Los pares reales (B) no se pueden emparejar por tiempo de juego.** Opciones: alinear por contenido de imagen entre las dos pasadas, o buscar otra fuente de tiempo de la repetición. Por ahora, **los pares sintéticos (A) son la vía principal.**
- **Rendimiento:** 441 de 759 frames descartados por el disco (`dropped_disk`) y ~50 ms entre frames "consecutivos". Causa: la conversión BGRA→RGB píxel a píxel en el hilo del FX y el PNG sin optimizar en debug. Medido en debug: 104 ms de conversión + 230 ms de PNG por frame a 1440p.
- **Corregido:** el hilo del FX solo copia filas con memcpy; la conversión de color pasa a los escritores; hay 3 hilos escritores; y `png`, `fdeflate`, `crc32fast`, `miniz_oxide` y `flate2` se compilan con `opt-level=3` también en dev (`Cargo.toml`). Las líneas de `frames.jsonl` pueden salir desordenadas entre hilos; ordenar por `clip`/`idx`.

### 10.2 Segunda prueba (2026-12-04): repetición onboard en Spa

- **Captura:** 255 frames, **0 descartados**, frames de un clip a **8,3 ms** (≈ 120 fps, sin saltos). Las correcciones de 10.1 funcionan.
- **Metadatos en repeticiones:** `player_et` avanza en pasos de 20 ms (50 Hz) y `session_et` a 5 Hz. Pero el "jugador" es el coche propio aparcado, no el que enfoca la cámara: `pos`, `yaw` y `speed` no cambian. Pendiente: añadir el vehículo enfocado (`focused_slot`) a los metadatos, y para los pares reales alinear por tiempo + imagen.

## 11. Entorno de entrenamiento (2026-12-04)

- Python 3.12.10 (winget, por usuario) y venv en `training/.venv`, fuera de git. Instalación reproducible: `training/setup.ps1` + `training/requirements.txt`.
- **PyTorch 2.12.0+rocm7.14.1** desde `https://repo.amd.com/rocm/whl-multi-arch/` (`torch[device-gfx1201]`), con ROCm/HIP 7.14 en la RX 9070 XT.
- **El entrenamiento funciona en Windows**, aunque la documentación de ROCm 7.2 para Windows decía "No ML training support". Comprobado con `training/tools/gpu_train_check.py`: red convolucional 9→64→64→64→12 + PixelShuffle, batch 8 a 256² → 512², AdamW. FP32: 48,9 ms/paso; **FP16 autocast: 28,1 ms/paso**; sin NaN; 722 MB de VRAM como máximo. Las trazas `*_grid_desc_*` son depuración de Composable Kernel, no errores.

## 12. Realismo IA en el FX (DX11, en tiempo real)

Red propia `DetailNet` (training/look/detail_model.py, ~282 k parámetros) ejecutada como compute
shaders cs_5_0 en el mismo dispositivo D3D11 del FX: sin copia a CPU, sin frame de retraso y válida
para todas las GPUs soportadas. Código: `src-tauri/src/realism_fx.rs`; pesos embebidos
`src-tauri/assets/realism_detail.bin` (exportados con `training/look/export_runtime.py`).

- Posición: justo tras la captura (y tras el gancho de dataset), antes del resto de efectos; lee
  una copia de `copy_tex` y escribe el resultado en `copy_tex` (ahora con `BIND_RENDER_TARGET`).
- Salida de la red: campo de luz `log_s` (1/4 de la resolución interna) y detalle `d`;
  resultado interno `x * exp(I*L*log_s) + I*T*d` (I/L/T = sliders Intensidad, Luz, Textura).
  Aplicación a resolución completa con filtro guiado (He et al. 2013): el cambio de luminancia se
  ajusta como `A*lum(x)+B` (ventana 5x5, eps 1e-4) y A, B se aplican al frame a 1440p. Escalar
  directamente los campos se veía blando y con dobles bordes. Mismo cambio en R, G y B.
- Shaders: FXC tarda ~30 s con los bucles desenrollados; se compilan una vez en un hilo aparte
  al arrancar el FX y se guardan en `%LOCALAPPDATA%\MDT-HUD\realism_cache` (después, instantáneo).
  OnboardFxLayer.svelte también envía los parámetros: debe incluir todos los campos.
- Parámetros (`NativeFxParams`): `realism_ai` (0 = apagado, sin coste), `realism_light`,
  `realism_texture` (0..2), `realism_scale` (0,25..1 = resolución de la red como fracción de la
  pantalla; 1 = resolución completa). `realism_quality` queda obsoleto e ignorado.
- Memoria: ~34 floats por píxel de red en un único buffer (límite D3D11 de 2^27 elementos); los
  planos del filtro guiado reutilizan `up1`. Máximo 3,8 Mpx de red (100 % de 2560x1440); en
  pantallas más grandes la escala baja sola.
- Coste con LMU abierto (2560x1440): 30 % = 2,2 ms, 50 % = 3,0 ms, 75 % = 6,0 ms, 100 % = 10,2 ms.
- Verificación: `lm-overlay.exe --realism-selftest <input.png> <dir>` compara con PyTorch
  (`export_runtime.py --ref`): error máx. 1e-5 en log_s/d, ≤ 1 nivel de 8 bits en la imagen.
- Coste medido (RX 9070 XT, 2560x1440, timestamps D3D11): calidad 0 = 1,33 ms, 1 = 1,73 ms,
  2 = 2,25 ms. Optimizaciones: pesos en groupshared, 4 píxeles x 8 canales por hilo, escalado
  del decodificador precalculado (de 3,3 ms a 1,33 ms).
- Pendiente: luz por profundidad (Depth Anything) en runtime; créditos CC BY de las referencias
  (autores en los manifest.jsonl de D:/MDT-refs).

### 12.1 Ajustes avanzados, looks de cámara y presets (2026-12-05)

- `RealismSettings` (realism_fx.rs) recoge todos los controles; en `NativeFxParams` son
  `realism_stability` (EMA temporal de A, B), `realism_smooth` (radio del filtro guiado 1..4),
  `realism_shadows` / `realism_highlights` (fuerza por zona tonal), `realism_gloss` / `realism_micro`
  (paso alto nativo de 8 taps solo en textura de baja amplitud), `realism_color` (aditivo ↔
  multiplicativo), `realism_sky` / `realism_sky_blue` (máscara de cielo heurística).
- Looks de cámara, calculados en el paso de aplicación (función `looks()` común a v1 y v2), tomados
  de onboards reales de piloto (solo como referencia visual, nunca como datos de entrenamiento):
  `realism_rolloff` (hombro suave de altas luces con desaturación), `realism_veil` (velo del
  parabrisas: menos contraste + reflejo gris en zonas claras de la mitad superior), `realism_haze`
  (perspectiva aérea en la franja bajo el cielo; heurística hasta tener profundidad en runtime).
  Usan un desenfoque 1/64 del frame (cadena de 4 `cs_half` sobre `half`). Coste: décimas de ms.
- Presets en FX Studio (Natural, Estándar, Cinemático, TV, OnBoard): fijan intensidad, avanzados y
  looks a la vez (`realismPreset` guarda el activo; mover un slider lo pasa a «Personalizado»).

## 13. Realismo IA v2: LightNet, color de la luz (2026-12-05)

Modelo `LightNet` (training/look/light_model.py, 766.588 parámetros), elegido en FX Studio con
«Modelo: v2 · Color de la luz (beta)» (`realism_model` = 1; v1 sigue siendo el predeterminado).

- Salida: por región, a 1/4 de la resolución interna, una matriz 3x3 cerca de la identidad y un
  offset de color (`y = x + (M - I)·x + o`, estilo HDRNet: el campo suave se aplica al píxel a
  resolución completa) más un detalle de luminancia `d` a resolución interna. Límites
  |M - I| ≤ 0,12, |o| ≤ 0,04, |d| ≤ 0,03 (la mitad que en la primera versión, que pintaba bloques).
- Entrada: RGB + profundidad (Depth Anything V2 Small, log-disparidad). El motor de profundidad no
  está en el runtime: la entrada es 0,5 constante y el modelo se entrena con `--depth-dropout 0.3`
  para funcionar con y sin ella.
- Entrenamiento (train_look.py `--model light`), reglas añadidas tras ver los fallos:
  `new_edge_loss` (sin bordes nuevos: bloques y manchas), `neutral_loss` (luz diurna: al sol las
  superficies neutras pueden calentarse un poco, a la sombra solo enfriarse; sol = brillo relativo
  al percentil 90 del frame, no a la media, que en cockpit es el carbono), `hue_loss` (el tono de lo
  que tiene color se conserva: vegetación verde), `--w-ssim 4`. Copias cada `--sample-every` pasos
  (`look_G_XXXXX.pt`). Guía paso a paso: `docs/guia-entrenamiento-realismo-ia.pdf`.
- Runtime (realism_fx.rs): blob `MDTLN1` en `src-tauri/assets/realism_light.bin`
  (`export_runtime.py --model light --ckpt ...`). Mismos kernels que v1 más `cs_mtemp` (EMA
  temporal del campo de 12 canales con el cambio de luminancia del bloque) y `cs_dtex`; las convs
  con más de 112 canales de entrada usan la variante CO 4 (MAX_CIN 224, mismos 32 KB de
  groupshared). `g1` se superpone a los planos del codificador ya muertos y `head_m` va antes de
  `d1`: ~43 floats por píxel, tope 3,0 Mpx de red (2560x1440 al ~90 %).
- Aplicación (`ps_apply_light`): el campo M/o y `d` se copian a texturas fp16 (Texture2DArray de 3
  capas RGBA16F y R16G16F: `d` + luminancia de la entrada de la red como guía). Después, los mismos
  controles y looks que v1.
- Reescalado guiado (2026-12-05, «FSR propio» del efecto): la salida de la red se reproduce tal cual
  se entrenó (M/o bilineal de 1/4 a los centros de los píxeles internos, `d` por píxel interno) y
  solo el último salto, resolución interna → pantalla, es un joint-bilateral de 4 tomas: cada toma
  pesa `exp(-(L_toma - L_aquí)² / 0,08²)`, con `L_aquí` = media del píxel y su entorno. Así la
  corrección del exterior no se derrama sobre el salpicadero. Coste no medible (dentro del ruido).
  `MDT_REALISM_GUIDED=0` en el selftest = bilineal, para comparar.
- Escala Auto (`realism_scale` = 0, nuevo predeterminado): ambos modelos se entrenaron con
  capturas de LMU a 768x432, así que la red trabaja a 432 px de alto (30 % en 1440p, 40 % en 1080p,
  20 % en 4K). Medido en 8 capturas: la salida cambia con la escala sobre todo porque la red decide
  distinto (no por el estirado), y la escala de entrenamiento es la del aspecto previsto.
- Verificación: `MDT_REALISM_MODEL=1 lm-overlay.exe --realism-selftest` +
  `training/look/check_selftest.py`: diferencia máx. 1/255 con PyTorch (con y sin guiado: a escala
  1:1 el guiado no cambia nada). `MDT_REALISM_NOBENCH=1` omite la medición de coste.
- Coste v2 (RX 9070 XT, 2560x1440, GPU libre, ±20 % entre ejecuciones): 30 % ≈ 2,2 ms, 50 % ≈ 4,1 ms,
  75 % ≈ 7 ms, 100 % ≈ 12 ms. Lo más caro es `d1` + `head_d` + `d2` (a media resolución interna).
- Ajuste fino «como en DLSS 5» (2026-12-05, FX Studio, mismos nombres que la tarjeta DLSS 5): Tono
  local / Iluminación global (v2: el campo de luz = media del frame, último mip de MTex con
  GenerateMips, + desviación regional; cada parte con su factor), Color neural (v2: escala solo la
  parte de color del cambio), Pasadas (1–4x: extrapolación del cambio, como Fast Passes), Anti-halo
  (v2: mezcla con un reescalado guiado también en el salto ×4 del campo de luz, guía = luminancia a
  esa resolución en la capa 3 de MTex), Restauración de negros (desactivada / estándar < 0,05 /
  suave < 0,12 / negro profundo < 0,25: el cambio positivo se atenúa en los oscuros) y Reescalado
  (guiado / bilineal). Las etiquetas antiguas se renombraron: Estructura local = textura de la red,
  Sombras/Cockpit, Luces altas/Cielo, Micro-detalle (asfalto/carbono). Con los valores neutros la
  salida sigue idéntica a PyTorch; v1 da exactamente lo mismo que antes. Selftest:
  `MDT_REALISM_FINE=<local>,<global>,<color>,<pasadas>,<halo>,<negros>`.
- Defecto visto al probarlo (Bahrain, checkpoint 16000): la red pinta manchas cálidas/azuladas en el
  asfalto alrededor de los coches y aclara las carrocerías oscuras. No son halos de reescalado
  (el anti-halo limpia los contornos pero no las manchas): es salida del modelo y se nota más con
  Pasadas > 1 o Tono local alto. Arreglo real: regla de entrenamiento contra manchas de color en
  zonas de color uniforme.
- Modo combinado v1 + v2 (`realism_model` = 2, 2026-12-05): dos redes en cadena en el mismo frame.
  1) v2 con su detalle a 0 y sin looks: luz y color. 2) v1 sobre ese resultado con su luz a 0 y
  solo el detalle fino de su textura (`tex_highpass`: `d` menos su desenfoque a 1/8, en
  `cs_gf_stats`), más los looks una sola vez. Sin el paso alto, la «textura» de v1 trae un aclarado
  general (+3/255 de media) que en v1 compensa su propia luz y lavaba la imagen. Coste en Auto
  (1440p) ≈ 4 ms (v1 ≈ 1,6–2,6, v2 ≈ 2,2–2,6, mediciones con ruido). v1 y v2 por separado siguen
  idénticos a antes. Selftest: `MDT_REALISM_MODEL=2`.

## 15. Realismo IA v3: PhotoNet, un único modelo (2026-12-05)

Pedido tras comparar v1 (textura) y v2 (luz) con el modo combinado: un solo modelo, mejor
iluminación global, reflejos según el material, sin manchas de color, aspecto fotorrealista.
`training/look/photo_model.py` (1.330.092 parámetros), FX Studio «v3 · Fotorrealista»
(`realism_model` = 3).

- Salida: `y = x + (M - I)·x + o` (luz y color de la luz por regiones a 1/4, como v2)
  `+ d` (textura de luminancia, límite 0,05, más cerca de v1) `+ g · spec(x)` (reflejos: `g` ∈ [-1, 1]
  es un mapa de «brillo del material» aprendido; `spec` = luminancia por encima de su anillo de
  8 tomas a 2 px, recortada a [0, 0,12]: los propios realces de la imagen). Límites |M - I| ≤ 0,15,
  |o| ≤ 0,04.
- Iluminación global: el codificador baja a 1/32 (dos ResBlocks a 128 canales) para decidir la luz
  viendo toda la escena, y un tercer discriminador juzga el frame entero a 128x72 frente a fotos
  reales completas (`--w-dglob`). La tolerancia de cambio de brillo a gran escala sube de 3 % a 8 %
  (`--tone-tol 0.08`).
- Reglas nuevas en `train_look.py`: `blotch_loss` (anti-manchas: dos zonas con el mismo color y
  brillo de entrada reciben el mismo cambio de color; consistencia bilateral sobre desplazamientos
  de 8–80 px) y `black_lift_loss` (los negros no se aclaran: pintura oscura, neumáticos, sombras).
  Sin profundidad (el runtime no tiene el motor).
- Entrenamiento: `--model photo --steps 24000 --w-blotch 40 --w-black 20 --w-dglob 0.5
  --tone-tol 0.08 --chroma-tol 0.06` + las reglas de v2 (`--w-newedge 20 --w-neutral 20 --w-hue 5
  --w-static 5 --w-dlow 0.5`), ~0,33 s/paso en la RX 9070 XT.
- Runtime (`realism_fx.rs` `plan_photo`): blob `MDTPN1` (`assets/realism_photo.bin`,
  `export_runtime.py --model photo`). Mismos kernels que v2; el PixelShuffle admite ahora 8 canales
  → 2 planos (textura, brillo) con `act 4`, y `cs_dtex` calcula `g · spec` a la resolución interna
  (DTex RGBA16F: d, guía, reflejos). Nivel 1/32 con tamaños impares redondeados como la conv de
  stride 2 (27 → 14). Verificado con cabezas aleatorias (`--test-random`): máx. 2/255 frente a
  PyTorch. Ajuste «Reflejos del material» (`realism_reflect`, 0–2).
- Resultado (run `look_20261205_164652`, 24k pasos): elegido `look_G_20000` (instalado en
  `realism_photo.bin`). Sin manchas de color alrededor de los coches, parpadeo 0,09, cambio medio
  1,4–3,7/255. Las demás copias (21k–24k) apagan más el cielo azul en Le Mans (saturación 43 → 21–26;
  la 20k → 32). El mapa de brillo `g` aprendió casi solo valores negativos y pequeños (|g| ≈ 0,05,
  `g · spec` ≈ 0,25/255): frente a fotos reales, la red suaviza algo los realces duros del juego en
  vez de reforzarlos; «Reflejos del material» apenas cambia la imagen con este modelo.
- Verificado con los pesos entrenados: GPU == PyTorch, diferencia máx. 1/255 (con y sin guiado).
  Ojo: el selftest con `MDT_REALISM_PCT` usa intensidad 2 (solo inspección visual), no sirve para
  comparar. Coste RX 9070 XT a 2560x1440: Auto (30 %) 2,3 ms, 50 % 3,6 ms, 75 % 5,8 ms,
  100 % 8,3 ms (pase más caro: d1).

### 15.1 v3 Reflejos: reflejos marcados en los coches (2026-12-06)

Pedido: reflejos del material claramente reforzados, sin perder la luz, el color, la textura, el
anti-manchas, los negros ni la estabilidad de v3. Instalado en `realism_photo.bin` (blob `MDTPN2`).

- Modelo (`PhotoNet(gloss_pos=True)`, mismos 1.330.092 parámetros): `g = 2,5 · sigmoid(8r − 4)`
  (solo refuerza, ≈ 0 al iniciar) y `spec` con anillo ancho (16 tomas: 8 a 2 px + 8 a 6 px), para
  que el realce cubra el panel y no solo el borde. Runtime: `act 5` en la conv y `gf_r = 1` en
  `cs_dtex`. `MDTPN1` (v3 anterior) sigue funcionando.
- Máscaras de coche solo para entrenar: DeepLabV3-ResNet50 de torchvision (BSD-3; clases coche,
  autobús y moto), cacheadas en `cache/carmask/*.npy` y erosionadas unos 2 px. La app no las lleva:
  la red aprende sola dónde hay carrocería.
- Pérdidas nuevas (`train_look.py`):
  - `--w-glossr`: premio `g·spec` por píxel de coche.
  - `--w-offcar`: castigo a `g` fuera del coche.
  - `--w-offpeak`: castigo al 0,5 % de píxeles con más `g·spec` visible fuera del coche, por frame.
  - `--w-matte`: sin brillo en vegetación ni en negros.
  - `--w-clip`: sin quemar a blanco.
  - `--keep`/`--w-keep`: ancla a la v3 20000 congelada (`|m − m_T| + 2|d − d_T|`), que conserva la luz y la textura.
- Intentos descartados:
  - Premio `g·spec` sin máscara: reflejos en líneas, pianos, vallas y letras.
  - Máscara dilatada: halo blanco alrededor de los coches oscuros.
  - Solo `--w-offcar` (media; run `look_20261205_233425`, 10k pasos): limpio en exterior, pero en
    cabina blanqueaba el HUD del juego (etiquetas, aros de botones) y el borde de un pilar. La media
    no ve elementos pequeños; de ahí `--w-offpeak`.
- Elegido: run `look_20261206_004552`, `look_G_03000`. Ajuste de 3000 pasos desde la 10000 anterior
  con `--w-offpeak 20`.
  - Reflejos nítidos en carrocería y cristal de los coches principales; HUD y cabina intactos (`g·spec` máx. 1/255).
  - Parpadeo 0,05 (v3: 0,09) y diferencia media con v3 de 1,1–2,5/255.
  - Los coches lejanos o pequeños reciben poco refuerzo.
  - El asfalto mojado no se trata: no hay datos de lluvia.
- Verificado: GPU == PyTorch (máx. 1/255). Coste igual que v3 (50 % 3,6 ms, 75 % 5,9 ms, 100 % 8,4 ms).
  El ajuste «Reflejos del material» ahora sí tiene efecto (0–2). Copia de la v3 anterior:
  `D:/MDT-cache/realism_photo_v3_20000.bin`.
- Evaluación de runs: `training/look/tools/eval_look.py <run>`. Compara cada checkpoint con el ancla
  v3 en los frames de control: Bahrain, cabina con HUD y 4 clips repartidos. Mide cambio, distancia
  al ancla, reflejos en coches, pico de reflejos fuera del coche, negros, cielo y parpadeo, y genera
  la rejilla y los recortes ampliados en `D:/MDT-cache/eval/<run>/`. El agente de Claude Code
  `look-evaluator` (`.claude/agents/look-evaluator.md`, local) sigue ese procedimiento y solo
  instala si se le pide.

## 16. Realismo IA v4 (beta): sol y sombras de contacto (2026-12-06)

Pedido: acercarse más al fotorrealismo (luz indirecta, sombras de contacto, dispersión, transmisión,
materiales), con prioridad en **cómo reciben los coches y materiales la luz directa del sol y por qué
lado**. Las capturas de DLSS 5 del usuario se usan solo como guía visual, nunca como datos.
Fase 1 instalada como modelo aparte: `assets/realism_photo4.bin` (blob `MDTPN4`), FX Studio
«v4 · Sol y sombras (beta)» (`realism_model` = 4) y ajuste «Sol y sombras de contacto» (`realism_sun`,
0–2). La v3 (`realism_photo.bin`) no cambia.

- Modelo `training/look/photo4_model.py` (`PhotoNet4` = v3 Reflejos + 2.038 parámetros):
  - **Geometría:** cabeza a 1/2 que estima la profundidad (rasgo log-disparidad), aprendida de Depth
    Anything V2 Small (Apache-2.0) solo al entrenar (`--w-geo`). En el juego no hay motor de
    profundidad.
  - **Sombras de contacto direccionales:** se oscurece lo que tiene geometría más cercana *encima* en
    la imagen (suelo bajo el coche, bajos, salpicadero bajo el parabrisas). La versión isotrópica
    (borrosa − z) dibujaba un halo claro alrededor de cada silueta. Objetivo físico en el
    entrenamiento (`--w-ao`), porque sin él los jueces apagaban el efecto (run `look_20261206_051441`).
  - **Sol:** dirección y tinte únicos por fotograma (desde las características a 1/32), normales
    desde la geometría suavizada. Las caras orientadas al sol se aclaran y calientan, y las opuestas
    se oscurecen. Se anula en bordes de profundidad (las normales saltan ahí y dibujaban anillos
    alrededor de los coches, run `look_20261206_053911`). Fuerza mínima `--w-sunmin` / `--sun-min 0.08`;
    la dirección la deciden los jueces de realismo.
- Entrenamiento elegido: run `look_20261206_054903`, `look_G_06000` (`--model photo4 --w-ao 20
  --w-sunmin 10 --sun-min 0.08 --w-geo 4 --v4-lr-mult 5`, ancla v3 Reflejos `look_G_03000`, mismas
  reglas que v3). Resultado:
  - Reflejos, HUD, negros (mejor que v3) y cielo intactos.
  - Sombras de contacto visibles sobre todo en cabina (~2,3 %) y bajo los coches.
  - Sol activo (a ≈ 0,08).
  - Parpadeo algo mayor que v3 en un clip (0,67 frente a 0,44; el runtime lo suaviza temporalmente).
  - Defecto conocido: un oscurecimiento difuso del asfalto junto a algunos coches.
- Runtime (`realism_fx.rs`, `MODEL_PHOTO4`): `head_v4` (conv, `act 6`), `cs_sunvec` (media 1/32 +
  lineal, suavizado temporal), `cs_blur1d` (gaussiana separable), `cs_v4light` (sombras direccionales,
  normales, sol, suavizado temporal) → textura `L4` a 1/2. `ps_apply_light` aplica
  `(x + dm + o)·(L − 1)·kV4`.
  - Verificado: GPU == PyTorch, máx. 1/255 (y con cabezas aleatorias, 1 píxel a 3/255 en un borde).
  - Coste a 2560x1440: Auto 2,3 ms, 50 % 3,8 ms, 75 % 6,2 ms, 100 % 8,9 ms (v3: 2,2 / 3,6 / 5,8 / 8,4).
- Herramientas:
  - `training/look/tools/sun_probe.py`: prueba de geometría y sol. Deducir el sol del sombreado no
    funciona por el color de las decoraciones; las sombras proyectadas serían mejor pista.
  - `eval_look.py`: admite v4 (columnas `sombra%` y `sol`, imágenes `<ckpt>_luz.jpg`).
- Pendiente:
  - DINOv2 Small (Apache-2.0, pesos en `D:/MDT-cache/dinov2`, `training/look/dinov2_teacher.py`) como
    profesor de reconocimiento de materiales.
  - StableNormal (Apache-2.0) como profesor de normales.
  - Fases de dispersión y transmisión, y de materiales (barniz, metales, tejidos, cristal, asfalto
    mojado solo con lluvia según la telemetría).

## 14. Frame Gen: revisión del 2026-12-05 (`fg_worker.rs`)

Motores: FFX Piramidal DX11 (propio, 2x/3x/4x), AMD AMF FRC, AMD FSR 3.1 / FSR 4 ML (DX12) e
Intel XeSS-FG + XeLL (DX12). Cambios en el motor FFX y en la latencia:

- Búsqueda de flujo: 4 niveles desde 8 texeles en W/16 (±240 px a resolución completa; antes ±112).
  El paisaje cercano de una onboard a alta velocidad superaba el rango, el flujo fallaba y la
  interpolación caía al fundido.
- `PSFgInterp`: en bordes de movimiento compiten el vector bilineal y los 4 texeles del campo W/4
  (gana el que mejor alinea las dos muestras deformadas), para no mezclar el movimiento del coche y
  el del fondo. Donde el flujo no es fiable se mantiene el frame real más cercano en el tiempo en
  vez del fundido al 45 % (imagen doble); el fundido queda solo para cambios pequeños sin
  movimiento (luz).
- «Latency boost» solo tenía efecto con XeSS-FG (activa XeLL). Ahora, en el resto de motores, baja
  la latencia máxima del dispositivo de 2 a 1 frames y, en el modo sin VSync, cada Present espera
  (máx. 4 ms) al objeto de latencia de la swap chain: nunca se acumulan frames en la cola.
- Pendiente de medir en juego: calidad (bordes del coche, pianos y vallas a alta velocidad),
  ms por frame del worker y latencia con y sin Latency boost.

## 17. Realismo IA v5 · Completo (2026-12-06)

Un único modelo con todo (luz, color, textura, reflejos por material, sol direccional, sombras de
contacto). Misma arquitectura y blob que v4 (`MDTPN4`, `realism_photo4.bin`, modelo 4 en FX Studio):
coste igual. Run `training/runs/look_20261206_112157`, checkpoint `look_G_06000` (init v4 6000,
ancla v3R 3000 con `--w-keep 10`). Copia de la v4: `D:/MDT-cache/realism_photo4_v4_06000.bin`.

Qué cambia respecto a v4 (motivo: el usuario vio manchas, parpadeo y magenta al subir la intensidad):
- `--w-gm 40`: penaliza cambios en el eje verde-magenta (media + peor 0,5 % por frame). Manchas
  magenta p99.9 a 100 %: v4 +13…+22/255 -> v5 +2…+7.
- `--w-tint 1`: tinte del sol solo cálido/neutro (v4 había aprendido R=G=-0.15, saturado; se
  reinicia a neutro al cargar el init).
- `--w-lstable 10`: luz AO×sol, dirección y tinte del sol estables entre frames consecutivos donde
  la imagen no cambia. Parpadeo clip de control: v4 0.67 -> v5 0.44 (v3: 0.47).
- `--w-dino 2`: DINOv2 ViT-S/14 (Apache-2.0, solo entrenamiento, `dinov2_teacher.py`) como profesor
  de materiales: proyección 1×1 (no exportada) de las features 1/16 (96 canales) a sus 384; coseno
  0 -> 0.74. En ROCm `scaled_dot_product_attention` falla: atención explícita.
- Motor: por encima del 100 % de intensidad solo se extrapola el brillo; `n_colour` se divide por
  la intensidad efectiva (también afecta a v1–v4).

Verificación: GPU vs PyTorch media 0.072/255; 12 px de 331 776 (un punto junto al borde de un coche,
borde de profundidad) llegan a 10/255. Coste 1440p: 30 % 2.5 ms, 50 % 3.9–4.8, 100 % 8.9–10.3.
Selftest: usar una carpeta `--ref-out` limpia (la salida GPU va a `<ref>/gpu`; restos antiguos dan
falsos "NO COINCIDE").

Generación de fotogramas (mismo día): FidelityFX DX12 nunca arrancaba ("No se encontraron DLLs…")
porque `ffx_api_loader.h` solo rellena `ffxLoadFunctions` con `_WINDOWS` definido (MSBuild sí, cc no).
`build.rs` lo define ahora; las búsquedas de NeuralFX incluyen `_up_/NeuralFX` del instalador.
