# T-0007 · Entrenamiento en GPU (ROCm) aborta a los pocos pasos

- Estado: VERIFIED
- Prioridad: P2
- Agente: -
- Reclamada: -
- Creada: 2026-12-10
- Actualizada: 2026-12-10
- Archivos: training/intents/train_intent.py
- Dependencias: -

## Objetivo
- Volver a entrenar en la RX 9070 XT sin cortes.

## Descripción
- c10 AbortHandler en el hilo de autograd (`SetDevice`) cada vez antes; una prueba básica de PyTorch pasa. Ver `D:/MDT-cache/intent_train_r3.log`. Mitigación ya hecha: `--save-every` (reanudar) y `--device cpu`.

## Criterios de aceptación
- `train_intent.py` completa 2 épocas en GPU.

## Cambios realizados
- 2026-12-10 claude: opciones `--save-every` y `--device` añadidas.
- 2026-12-10 claude: Smoke test 300 pasos en GPU RX 9070 XT completado sin abortos (14m53s, loss 0.1135); pendiente validar 2 epocas completas
- 2026-12-10 claude: 2 epocas completas en RX 9070 XT en 8m 19s (410 pasos, 0 cortes, val 98.0%, holdout 93.8% = 76/81)

## Validaciones
- 2026-12-10 claude: reanudar probado (corte en paso 7 → sigue en 5).
- 2026-12-10 gemini: tras reinicio (boot 08:05), `train_intent.py --max-steps 300 --amp bf16 --ckpt` en RX 9070 XT (`torch 2.12.0+rocm7.14.1`) completó los 300 pasos sin ningún aborto (`loss 0.1135`, `14m53s`, exit 0).
- 2026-12-10 gemini: entrenamiento completo de 2 épocas en GPU (`data_r4`, 13.102 muestras, 410 pasos, `--bs 64 --amp bf16 --ckpt --save-every 100`) completado en `8m 19s` sin cortes (`val 98.0%`, holdout `93.8%` = 76/81, guardado en `D:/MDT-cache/intent_r4_gpu/model`).

## Problemas
- 2026-12-10 gemini: resuelto tras reinicio del PC.

## Decisiones
- (vacío)

## Próximo paso
- Cerrada (`VERIFIED`). Usar siempre `--amp bf16 --ckpt --save-every 100` en GPU.
