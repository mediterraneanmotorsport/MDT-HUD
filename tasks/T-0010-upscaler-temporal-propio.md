# T-0010 · Upscaler temporal propio (plan de CLAUDE.md)

- Estado: BLOCKED
- Prioridad: P3
- Agente: -
- Reclamada: -
- Creada: 2026-12-10
- Actualizada: 2026-12-10
- Archivos: docs/cadena-actual.md
- Dependencias: -

## Objetivo
- Calidad similar a DLSS 5 con menos coste, en D3D12 + SM 6.10 LinAlg.

## Descripción
- Pausado desde 2026-12-04 (el usuario priorizó Realismo IA, ya integrado). Hecho: captura WGC, tiempos por tramo, Agility 1.621 + DXC 1.10, captura de dataset. Próximo paso acordado: pares sintéticos (degradación propia) + primer entrenamiento corto para tener PSNR/coste base.

## Criterios de aceptación
- Línea base PSNR/LPIPS y ms/frame frente a la ruta actual.

## Cambios realizados
- (vacío)

## Validaciones
- (vacío)

## Problemas
- El driver actual de la RX 9070 XT informa SM 6.9 sin LinAlg (hace falta el driver Agility SDK Retail).

## Decisiones
- (vacío)

## Próximo paso
- Retomar solo si el usuario lo pide.
