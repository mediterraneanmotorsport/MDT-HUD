// Extra ways of saying each spotter call, shared by every personality. A real engineer never says
// the same sentence twice in a row: these pools are mixed with the personality's own lines and
// drawn without repetition (see pickSpotterPhrase). Only placeholders the event really provides
// are used ({driver}, {gap}, {place}, {sector}, {mins}, {laps}, {gained}, {lost}, {delta},
// {temp}, {wear}, {wheel}, {advice}); a line whose placeholders are missing is skipped.

export const VARIETY: Record<string, string[]> = {
  // ---- traffic: short, they must fit between two corners
  "Coche Izquierda": [
    "Izquierda.",
    "Coche a tu izquierda.",
    "Por la izquierda, por la izquierda.",
    "Lo tienes a la izquierda.",
    "Izquierda, sigue ahí.",
    "Coche por dentro, izquierda.",
  ],
  "Coche Derecha": [
    "Derecha.",
    "Coche a tu derecha.",
    "Por la derecha, por la derecha.",
    "Lo tienes a la derecha.",
    "Derecha, sigue ahí.",
    "Coche por fuera, derecha.",
  ],
  "Tres en Paralelo": [
    "Tres en paralelo, estás en medio.",
    "Tres coches a la par, cuidado.",
    "Ojo, tres de frente.",
    "Tres en línea, no cierres.",
  ],
  Libre: ["Libre.", "Despejado.", "Ya está, libre.", "Limpio.", "Pasado, libre.", "Sin nadie al lado.", "Todo tuyo."],

  // ---- battles
  "Coche Delante Cerca": [
    "{driver} a {gap}, lo tienes.",
    "{gap} con {driver}. Paciencia, ya cae.",
    "Estás encima de {driver}, {gap}.",
    "{driver} a tiro, {gap}. Busca la salida de curva.",
    "Lo tienes a {gap}. Que cometa él el error.",
    "{driver} está sufriendo, {gap}. Mantén la presión.",
    "{gap} con el de delante. Prepara la recta.",
    "Pegado a {driver}. Elige bien dónde.",
    "Rebufo de {driver}, {gap}. Atento en la frenada.",
    "Ahí está {driver}, a {gap}. Sin prisa.",
    "{gap}. Te está viendo por el retrovisor.",
    "Sigue así, {driver} a {gap} y bajando.",
  ],
  "Presion Detras": [
    "{driver} detrás a {gap}.",
    "Te sigue {driver}, {gap}. Línea limpia.",
    "{gap} con {driver} detrás. Cuida la salida de curva.",
    "Tienes a {driver} en el retrovisor, {gap}.",
    "{driver} se acerca, {gap}. Defiende sin cerrar puertas.",
    "Ojo atrás, {driver} a {gap}.",
    "{driver} a {gap}. Tú a lo tuyo, frena bien.",
    "Viene {driver}, {gap}. Interior cubierto en la próxima.",
    "Detrás {driver}, {gap}. No le regales la tracción.",
    "{gap} con el de atrás. Sin errores ahora.",
  ],
  "Caza Rival": [
    "Le quitas {delta} por vuelta a {driver}. En {laps} vueltas lo tienes.",
    "{driver} pierde {delta} por vuelta contigo. Unas {laps} vueltas.",
    "Vas {delta} más rápido que {driver}. Lo cazas en {laps}.",
    "Recortando {delta} cada vuelta. {driver} en {laps} vueltas.",
    "Buen ritmo, {delta} mejor que {driver}. Sigue así y llegas en {laps}.",
  ],
  "Defensa Rival": [
    "{driver} viene {delta} más rápido. Te alcanza en {laps} vueltas.",
    "Ojo, {driver} te recorta {delta} por vuelta.",
    "{driver} rueda {delta} mejor. Unas {laps} vueltas y lo tienes encima.",
    "Te come {delta} por vuelta {driver}. Hay que apretar.",
    "{driver} viene fuerte, {delta} por vuelta. Cuida las salidas.",
  ],
  "Animo Defensa Exitosa": [
    "Bien defendido. {driver} se queda atrás.",
    "Eso es, {driver} ya no te ve.",
    "Buena defensa, has abierto hueco con {driver}.",
    "Limpio y sin regalar nada. {driver} se descuelga.",
    "{driver} se rinde. Ahora a tu ritmo.",
    "Bien aguantado. Respira.",
  ],

  // ---- positions
  "Posicion Ganada": [
    "¡Buen adelantamiento! Subes a P{place}.",
    "¡Enhorabuena, qué pasada! P{place}, ahora abre hueco.",
    "Eso es, adelantamiento muy limpio. Ya vas P{place}.",
    "¡Bien hecho! Uno menos, estás en P{place}.",
    "Gran maniobra, dentro en P{place}. A seguir empujando.",
    "P{place}, así se adelanta. No mires atrás.",
    "¡Fantástico! Subes a P{place}, marca tu ritmo.",
  ],
  "Ganadas Incidente": [
    "Bien esquivado el lío delante. Ganas {gained} posiciones hasta P{place}.",
    "Has aprovechado muy bien el incidente delante, subes {gained} puestos hasta P{place}.",
    "¡Qué reflejos! {gained} posiciones ganadas de golpe, estás P{place}.",
    "Buena lectura de pista: {gained} puestos arriba hasta P{place}. Sigue concentrado.",
    "Has sacado petróleo ahí delante, subes {gained} posiciones a P{place}.",
  ],
  "Posicion Perdida": [
    "Te ha pasado, bajas a P{place}. Ánimo, tienes ritmo para devolvérsela.",
    "Perdemos una posición, P{place}. Tranquilo, queda carrera, pégate a él.",
    "P{place}. Sin dramas, mantén la calma y aprieta en la siguiente.",
    "Nos ha adelantado, P{place}. Cabeza fría, a recuperar ese puesto.",
    "Bajamos a P{place}. Confía en tu ritmo, ya volverá a caer.",
    "P{place}. No pasa nada, respira y vuelve a atacarle.",
  ],
  "Perdidas Por Fallo": [
    "Has perdido {lost} posiciones tras el fallo, estás en P{place}. Respira y borrón y cuenta nueva.",
    "Caemos {lost} puestos hasta P{place}. Tranquilo, limpia gomas y vuelve a tu ritmo.",
    "Fallo caro, {lost} posiciones abajo hasta P{place}. Cabeza fría, queda carrera para remontar.",
    "P{place}, hemos cedido {lost} puestos en ese susto. Olvídalo ya y céntrate en la siguiente curva.",
    "Perdemos {lost} posiciones hasta P{place}. No te vengas abajo, recupera el foco poco a poco.",
  ],
  "Animo Remontada": [
    "{gained} puestos ganados, P{place}. Muy bien.",
    "Ya vas P{place}, {gained} posiciones arriba.",
    "P{place}. Llevas {gained} adelantamientos limpios.",
    "Gran carrera, de vuelta hasta P{place}.",
    "{gained} puestos recuperados. Sigue así.",
    "P{place}. Esto va muy bien.",
  ],

  // ---- pace and sectors
  "Sector Verde": [
    "Sector {sector}, mejoras.",
    "Bien el {sector}.",
    "Sector {sector} más rápido que antes.",
    "Buen sector {sector}.",
    "Verde en el {sector}.",
    "Mejoras en el {sector}, sigue.",
    "Ese sector {sector}, muy bien.",
  ],
  "Sector Purpura": [
    "Morado en el sector {sector}. El más rápido de todos.",
    "Sector {sector} en morado.",
    "Nadie ha ido más rápido en el {sector}.",
    "Récord en el sector {sector}. Brutal.",
    "Morado en el {sector}. Así se hace.",
  ],
  "Mejor Vuelta": [
    "Mejor vuelta.",
    "Ahí está, tu mejor vuelta.",
    "Vuelta récord personal. Muy bien.",
    "Mejoras tu tiempo. Repite eso.",
    "Gran vuelta, la mejor hasta ahora.",
    "Mejor vuelta. Ese es el ritmo.",
  ],
  "Animo Metronomo": [
    "{laps} vueltas iguales. Muy constante.",
    "Clavando tiempos, {laps} seguidas.",
    "Ritmo muy estable, sigue así.",
    "{laps} vueltas casi idénticas. Perfecto.",
    "Constante como un reloj.",
  ],
  "Animo Stint Limpio": [
    "{laps} vueltas sin errores. Muy bien.",
    "Stint muy limpio, {laps} vueltas.",
    "Ni un fallo en {laps} vueltas. Sigue así.",
    "Muy limpio todo el stint.",
  ],
  "Animo Tras Error": [
    "Ya está, olvídalo.",
    "Pasa página. Siguiente curva.",
    "No pasa nada, queda mucho.",
    "Tranquilo. Recupera el ritmo poco a poco.",
    "Respira. Lo importante es acabar.",
    "Fuera de la cabeza. Vamos.",
  ],
  "Animo Tramo Final": [
    "Últimas vueltas. Concentración.",
    "Ya queda poco. Sin errores.",
    "Tramo final, mantén lo que tienes.",
    "Se acaba. Trae el coche a casa.",
    "Últimos minutos, cabeza.",
  ],
  "Tiempo Restante": [
    "{mins} minutos.",
    "Quedan {mins} minutos.",
    "{mins} minutos para el final.",
    "Te informo, {mins} minutos.",
    "Faltan {mins} minutos de carrera.",
  ],
  "Resumen Vuelta": [
    "P{place}, {driver} a {gap} delante.",
    "Vas P{place}. {driver} a {gap}.",
    "P{place}. El siguiente, {driver}, a {gap}.",
    "Seguimos P{place}, {gap} con {driver}.",
  ],

  // ---- flags
  "Bandera Amarilla": [
    "Amarilla en el sector {sector}, precaución.",
    "Bandera amarilla delante, sector {sector}. No se adelanta.",
    "Ojo, amarilla en el sector {sector}, levanta si hay coche parado.",
    "Amarilla delante, levanta.",
    "Bandera amarilla, no se adelanta.",
    "Cuidado, amarilla en tu zona.",
  ],
  "Bandera Azul": [
    "Azul, deja pasar.",
    "Bandera azul. Viene uno más rápido.",
    "Azul. Déjale sitio en la recta.",
    "Tráfico rápido detrás, bandera azul.",
  ],
  "Bandera Verde": ["Verde.", "Verde, verde.", "Pista limpia, verde.", "Verde, a fondo.", "Ya está, verde otra vez."],
  "Full Course Yellow": [
    "Full course yellow. Ochenta por hora.",
    "Neutralizada. Baja a ochenta.",
    "Full course yellow, limitador de ochenta.",
    "Amarilla en todo el circuito. Ochenta.",
  ],
  "Vuelta Cancelada": [
    "Vuelta anulada por límites.",
    "Te borran esa vuelta, límites de pista.",
    "No cuenta, has pisado fuera.",
    "Vuelta cancelada. A por la siguiente.",
  ],
  "Aviso Limites Pista": [
    "Ojo con los límites de pista.",
    "Otro aviso de límites. Cuidado.",
    "Estás pisando fuera, ojo.",
    "Límites de pista. Uno más y es sanción.",
    "Cuidado con las salidas de curva, te están avisando.",
  ],

  // ---- pits
  "Entrada Boxes": [
    "Entras a boxes, limitador.",
    "Boxes, boxes. Limitador.",
    "Calle de boxes, cuidado con la velocidad.",
    "Dentro de boxes. Limitador puesto.",
  ],
  "Salida Boxes": [
    "Sales de boxes, ojo con el tráfico.",
    "Fuera de boxes. Cuidado al incorporarte.",
    "Saliendo. Mira la línea blanca.",
    "Sales. Gomas frías, con cuidado.",
  ],
  "Salida Pit Lane": ["Fin del pit lane, gas.", "Quita el limitador.", "Fuera limitador, a fondo.", "Ya puedes, limitador fuera."],
  "Parada Exitosa": [
    "Buena parada. A fondo.",
    "Parada limpia. Vamos.",
    "Todo bien en la parada. A recuperar.",
    "Coche listo. Gomas frías la primera vuelta.",
  ],
  "Limitador Pit": ["Limitador.", "Limitador puesto.", "Limitador activado."],
  "Box Esta Vuelta": [
    "Box esta vuelta.",
    "Entra esta vuelta, box.",
    "Esta vuelta a boxes.",
    "Box, box. Esta vuelta.",
  ],
  "Combustible Bajo": [
    "Vamos justos de combustible.",
    "Poco combustible, piensa en la parada.",
    "Combustible bajo. Ahorra donde puedas.",
  ],
  "Energia Virtual Baja": [
    "Energía para {laps} vueltas.",
    "Te quedan unas {laps} vueltas de energía.",
    "Energía baja, {laps} vueltas.",
  ],

  // ---- car
  "Gomas en Ventana": [
    "Gomas en temperatura. Ya puedes.",
    "Neumáticos listos, empuja.",
    "Ya tienes agarre. Vamos.",
    "Gomas a punto.",
  ],
  "Frenos Calientes": [
    "Frenos a {temp} grados, cuídalos.",
    "Discos muy calientes, {temp}.",
    "Ojo con los frenos, {temp} grados.",
  ],
  "Motor Caliente": [
    "Motor caliente. Sal del rebufo en recta.",
    "Temperatura de motor alta, busca aire limpio.",
    "Ojo con el motor, se calienta.",
  ],
  "Lluvia Inminente": [
    "Empieza a llover.",
    "Caen gotas. Cuidado en las frenadas.",
    "Lluvia en pista, menos agarre.",
    "Está empezando a llover, ojo con los pianos.",
  ],
  "Bloqueo Repetido": ["Otro bloqueo. {advice}.", "Bloqueas otra vez. {advice}.", "Sigues bloqueando. {advice}."],
  "Salida Limpia Ganando": [
    "Buena salida, {gained} puestos arriba y ya eres P{place}.",
    "Primera vuelta limpia, ganas {gained} posiciones hasta P{place}.",
  ],
  "Salida Limpia Solida": [
    "Primera vuelta superada sin toques en P{place}.",
    "Salida limpia en P{place}, ahora a coger ritmo.",
  ],
  "Salida Caotica": [
    "Vuelta uno movida en P{place}. Respira que queda mucha carrera.",
    "Inicio complicado en P{place}, cabeza fría y a recuperar poco a poco.",
  ],
  "Duelo Rueda a Rueda": [
    "Buen duelo con {driver}, mantén la calma y elige bien el hueco.",
    "Pelea larga con {driver}, cuida las salidas de curva.",
  ],
  "Batalla Ganada": [
    "Gran pelea ganada frente a {driver}, ya estás P{place}.",
    "Adelantamiento trabajado contra {driver}, P{place}. Enhorabuena.",
  ],
  "Cambiar a Lluvia": [
    "Pista al {wet} por ciento mojada, conviene entrar a montar lluvia.",
    "Ya hay {wet} por ciento de agua en pista, entra a por gomas de lluvia.",
  ],
  "Cambiar a Slicks": [
    "Pista al {wet} por ciento de humedad y sin lluvia, ventana para slicks.",
    "Ya puedes pasar a secos, humedad al {wet} por ciento.",
  ],
  "Trafico Lento Delante": [
    // No seconds: when you reach them depends on the corners in between, the guess was often wrong.
    "Tráfico lento delante: {classLabel}.",
    "Ojo, {classLabel} delante. Elige bien por dónde pasar.",
    "Te acercas a {classLabel}, paciencia y pasa limpio.",
    "Tráfico de otra categoría delante: {classLabel}.",
  ],
  "Trafico Rapido Detras": [
    "Ojo atrás, llegan {count} {classLabel} en {eta} segundos. Mantén tu línea.",
    "Se acercan {count} {classLabel} para doblarte en {eta} segundos.",
  ],
  "Degradacion Desequilibrada": [
    "Estás gastando más el eje {axle}, {advice}.",
    "Desgaste más alto en el eje {axle}. Prueba esto: {advice}.",
  ],
  "Ventana Parada": [
    "Ventana de boxes en {laps} vueltas por {reason}; {advice}.",
    "Quedan {laps} vueltas de {reason}, prepara la parada; {advice}.",
  ],
  "Bandera a Cuadros Lider": [
    "El líder ya ha cruzado meta, completa esta vuelta para terminar.",
    "Bandera a cuadros para el líder, llévalo limpio hasta la línea de meta.",
  ],
};
