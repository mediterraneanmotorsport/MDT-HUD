# MDT HUD para Stream Deck

Plugin propio para el Stream Deck. No usa paquetes de terceros: funciona con el Node.js que trae
el propio Stream Deck. Necesita MDT HUD abierto en el mismo PC.

## Instalar o actualizar
1. Cierra el juego si quieres (no hace falta).
2. Ejecuta `streamdeck\instalar.ps1` (clic derecho → «Ejecutar con PowerShell»). Cierra Stream
   Deck, copia el plugin y lo vuelve a abrir.
3. En Stream Deck aparece la categoría **MDT HUD**: arrastra las acciones a las teclas y elige
   qué hace cada una en el panel de abajo.

## Acciones
| Acción | Qué hace |
|---|---|
| **Dato en vivo** | Muestra un dato que se actualiza 4 veces por segundo y cambia de color: combustible o energía en vueltas (rojo si no llegas), lo que falta para acabar, posición, distancia al de delante/detrás, **rivales de tu clase** (delante y detrás, con nombre, distancia y si ganas o pierdes tiempo; al pulsar el ingeniero te lo cuenta), **repostaje calculado** (gasolina o energía justa para acabar más tu margen; al pulsar la carga en la parada), **parada lista** (gasolina, ruedas y reparación cargadas contra lo recomendado; verde si está todo; al pulsar carga lo que falta), **lluvia** (cuánto llueve, lo mojada que está la pista y si va a más o a menos; parpadea cuando toca cambiar a mojado o a seco), delta, última/mejor/prevista, lo que queda de sesión, stint, temperaturas de gomas y frenos, presiones, desgaste, agua y aceite, TC/ABS/mapa, velocidad. |
| **Hablar con el ingeniero** | Mantén pulsado para hablar por radio, suelta para que conteste. |
| **Pregunta al ingeniero** | Una pregunta de un toque (combustible, distancias, cuándo paro, setup…) o la que escribas tú. Contesta por radio con los datos reales. |
| **Cómo noto el coche** | Le dices lo que notas (subvira al entrar en lentas, patina al acelerar, rebota en pianos…) y te dice qué cambiar del setup. |
| **Ajuste de parada** | Cambia una fila del menú de boxes del juego (combustible, energía, neumáticos, daños, frenos…) en pasos de 1, 5 o 10, y la tecla muestra el valor. El ingeniero te lo confirma por radio. La fila de daños parpadea si el coche tiene daños y la parada no los repara; al pulsarla, repara. |
| **Electrónica** | Sube o baja TC, ABS, mapa motor, reparto de frenada, barras… con el valor actual en la tecla. |
| **Control de MDT** | Informe del ingeniero, repetir, callarle, radio en silencio, mostrar/ocultar el HUD, siguiente perfil, modo retransmisión, FX, energía justa para acabar. |

## Banderas y secuencias
- **Banderas**: roja, a cuadros, negra, amarilla (toda la pista o tu sector), azul y verde tras una
  amarilla. El fondo de las teclas se llena del color en ola, de izquierda a derecha; la amarilla y
  la azul parpadean con la cara normal. No se pierde nada: el texto cambia a negro o blanco y el
  color de aviso del dato (p. ej. rojo de «no llegas») pasa al marco. Cada tecla puede no iluminarse
  (opción «Banderas»). Sanción, daños y límites de pista salen en el dato «Bandera actual».
- **Inicio**: al conectar con MDT, barrido rojo, cuadros y «MDT» en la fila del medio.
- **Semáforo**: en una salida parada las teclas son las luces (una columna por luz) y al apagarse
  sale una ráfaga verde con «VERDE». En las salidas lanzadas, solo la ráfaga verde.
- En el panel de cada tecla, «Ver efecto» enseña el inicio, el semáforo y una bandera sin estar en pista.

## Ejemplo para las 15 teclas
```
[ COMBUST. ] [ DELANTE  ] [ DETRÁS   ] [ DELTA    ] [  HABLAR  ]
[ GOMAS °C ] [ FRENOS °C] [ QUEDA    ] [ ¿CÓMO VOY] [  REPITE  ]
[ TC ▼     ] [ TC ▲     ] [ COMB. +5 ] [ COMB. −5 ] [ NEUMÁT.  ]
```

## Cómo se conecta
El plugin habla con MDT por `http://127.0.0.1:1422/__deck/…`. MDT solo responde a ese canal desde
el propio PC y nunca a una página web. No hay que activar nada en MDT.

Para programadores: código en `com.mdt.hud.sdPlugin/` (`plugin.mjs` y `lib/`), pruebas en
`tests/streamdeck.test.mjs`, iconos con `node streamdeck/make-icons.mjs`.
