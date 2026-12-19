"""Catalogue of what a driver asks the race engineer on the radio.

Each intent is one piece of data the app can compute and say (src/lib/sessionSheet.ts and the
answer templates). The intent model only maps a free-form question to one or two of these ids
(plus a rival when the question names one); the app writes the answer with the real numbers.

`phrases` are seed ways of asking, written loosely on purpose (no accents, colloquial, cut).
The generator (generate.py) combines them with openers/closers, rival names and speech-to-text
noise; held-out phrasings for the test set live in holdout.py and are never trained on.
"""

# id: (description shown for review, seed phrases)
INTENTS: dict[str, tuple[str, list[str]]] = {
    # --- Position and gaps -------------------------------------------------------------------
    "position": ("Posición actual (clase y general)", [
        "voy en zona de puntos", "estoy en el top cinco", "que plaza ocupo", "cuantos tengo por delante en mi clase", "en que lugar de la tabla estoy", "voy en cabeza de mi clase o no",
        "en que posicion voy", "que puesto llevo", "voy en que posicion", "como voy en la clasificacion",
        "que posicion tengo", "en que puesto estoy", "donde voy", "voy primero", "estoy en el podio",
        "cuantos tengo delante", "en que lugar voy", "que posicion en la clase", "voy p que",
        "yo voy tercero o cuarto", "voy cuarto o quinto", "estoy sexto o septimo", "cuantos coches tengo delante", "cuantos coches van delante mio",
    ]),
    "gap_ahead": ("Coche de delante: quién, a cuánto y si le recorto", [
        "cuantas decimas hay con el de delante", "a cuantos segundos tengo al siguiente", "que distancia hay con el coche que llevo delante", "cuanto falta para el que va delante",
        "a cuanto tengo al de delante", "cuanto me saca el de delante", "a cuanto esta el de delante",
        "distancia con el de delante", "cuanto hay hasta el siguiente", "quien va delante", "el de delante a cuanto",
        "gap al de delante", "cuantos segundos al coche de delante", "a cuanto voy del de delante",
        "cuanto me falta para pillar al de delante", "quien tengo delante y a cuanto",
            "le estoy recortando al de delante", "le pillo al de delante", "se me escapa el de delante",
        "voy mas rapido que el de delante", "estoy ganando tiempo al de delante", "me acerco al de delante",
        "llego al de delante antes del final", "en cuantas vueltas pillo al de delante", "el de delante va mas lento",
        "le gano o le pierdo al de delante",
    ]),
    "gap_behind": ("Coche de detrás: quién, a cuánto y si me alcanza", [
        "que ventaja tengo sobre el siguiente por detras", "cuanto aire tengo por detras", "a cuantas decimas viene el de atras",
        "a cuanto tengo al de detras", "cuanto le saco al de atras", "quien va detras", "distancia con el de atras",
        "gap al de detras", "el de atras a cuanto esta", "cuanto margen tengo por detras", "tengo a alguien cerca detras",
        "cuantos segundos le saco al de atras", "quien viene por detras", "cuanto colchon tengo",
            "me esta pillando el de atras", "el de atras se acerca", "me recorta el de detras", "viene mas rapido el de atras",
        "me va a alcanzar el de detras", "estoy perdiendo tiempo con el de atras", "el de detras va mas rapido que yo",
        "cuanto me recorta el de atras por vuelta", "me caza el de atras", "tengo que defenderme",
    ]),
    "gap_leader": ("Distancia al líder", [
        "a cuanto esta el lider", "cuanto me saca el primero", "distancia al lider", "a cuanto voy del primero",
        "cuanto me saca el que va primero", "gap con el lider", "estoy a cuanto de la cabeza",
    ]),
    "leader": ("Quién va líder", [
        "quien va primero", "quien lidera", "quien va lider", "quien manda en la carrera", "quien va en cabeza",
        "quien esta ganando",
    ]),
    "rival": ("Datos de un rival concreto (hueco, ritmo, paradas, gomas)", [
        "a cuanto esta {rival}", "como va {rival}", "que ritmo lleva {rival}", "ha parado {rival}",
        "donde esta {rival}", "cuantas paradas lleva {rival}", "que gomas lleva {rival}", "{rival} va mas rapido que yo",
        "cuanto me saca {rival}", "en que posicion va {rival}", "{rival} me esta pillando", "como anda {rival}",
    ]),
    "standings": ("Cómo va la clase (resumen de posiciones)", [
        "como va la clasificacion", "dame la clasificacion", "quienes van delante", "como estan las posiciones",
        "resumen de posiciones", "como va la carrera de mi clase", "dime el top",
        "como esta el top tres", "dame el top diez", "quienes estan en el top cinco", "como va la tabla arriba",
    ]),
    # --- Pace ----------------------------------------------------------------------------------
    "my_pace": ("Mi ritmo y última vuelta", [
        "estoy haciendo buenos tiempos", "mis vueltas son buenas", "que tal mis cronos", "ruedo rapido o lento",
        "que ritmo llevo", "como voy de ritmo", "que tiempo he hecho", "cuanto he hecho en la ultima",
        "cual ha sido mi ultima vuelta", "voy bien de ritmo", "estoy rodando bien", "mis tiempos como van",
        "que tal la ultima vuelta", "estoy siendo constante", "voy lento",
        "estoy rodando rapido", "estoy rodando en buen ritmo", "como estoy rodando", "estoy haciendo buen ritmo",
    ]),
    "best_lap": ("Mi mejor vuelta", [
        "cual es mi mejor vuelta", "mi mejor tiempo", "cuanto es mi vuelta rapida", "que vuelta rapida tengo",
        "mi record de hoy",
    ]),
    "fastest_lap": ("Vuelta rápida de la clase y quién la tiene", [
        "quien ha hecho la vuelta rapida", "cual es la vuelta rapida", "quien es el mas rapido", "quien tiene el mejor tiempo",
        "el mejor tiempo de la clase", "quien va mas rapido en pista",
    ]),
    "compare_pace": ("¿Mi ritmo frente al de los rivales?", [
        "soy mas rapido que los de delante", "como es mi ritmo comparado con los demas", "voy mas lento que el resto",
        "estoy al ritmo de los de delante", "mi ritmo es competitivo",
        "como voy de ritmo respecto al lider", "soy mas rapido que el lider", "voy mejor de ritmo que el de delante",
        "me acerco al ritmo de cabeza",
    ]),
    "sectors": ("En qué sector pierdo tiempo", [
        "que parcial hago peor", "como van mis parciales", "en que parcial me dejo tiempo", "cual es mi peor sector",
        "en que sector pierdo", "donde estoy perdiendo tiempo", "que sector tengo peor", "como van mis sectores",
        "donde me dejo el tiempo", "en que parte de la pista pierdo", "que sector mejoro",
    ]),
    "corners": ("En qué curvas pierdo (análisis de curvas)", [
        "en que curva pierdo", "en que frenada pierdo", "que curva hago mal", "donde freno mal",
        "en que curvas me dejo tiempo", "que curva tengo que mejorar",
    ]),
    "delta": ("Cómo va esta vuelta frente a mi mejor", [
        "como va esta vuelta", "voy mejorando en esta vuelta", "esta vuelta voy mas rapido", "delta de esta vuelta",
        "estoy en vuelta buena", "voy por debajo de mi mejor",
    ]),
    # --- Fuel, energy, stint -------------------------------------------------------------------
    "fuel": ("Gasolina que queda", [
        "cuanta gasolina me queda", "como voy de combustible", "cuanto fuel tengo", "litros que quedan",
        "cuanta gasolina llevo", "tengo gasolina", "voy justo de gasolina",
    ]),
    "energy": ("Energía virtual que queda", [
        "cuanta energia me queda", "como voy de energia", "cuanta energia virtual tengo", "porcentaje de energia",
        "voy bien de energia", "me queda energia", "cuanta bateria me queda",
    ]),
    "consumption": ("Consumo por vuelta", [
        "cuanto gasto por vuelta", "que consumo llevo", "cuanta energia gasto por vuelta", "consumo por vuelta",
        "estoy gastando mucho", "cuanto combustible gasto por vuelta",
    ]),
    "reach_end": ("¿Llego al final sin parar?", [
        "acabo la carrera con lo que tengo", "termino sin volver a entrar", "con esta energia llego a meta",
        "llego al final sin parar", "me da para acabar", "llego sin repostar", "puedo terminar sin entrar",
        "aguanto hasta el final", "me llega la energia para acabar", "tengo que parar otra vez",
        "me hace falta otra parada", "llegamos sin parar",
    ]),
    "save_target": ("Cuánto tengo que ahorrar", [
        "cuanto tengo que ahorrar", "tengo que ahorrar", "cuanto tengo que levantar", "hago lift and coast",
        "que consumo necesito para llegar", "a cuanto tengo que gastar por vuelta", "necesito ahorrar energia",
    ]),
    "stint_left": ("Vueltas que me quedan de stint (cuándo toca parar)", [
        "cuantas vueltas me quedan de stint", "cuando tengo que parar", "cuantas vueltas aguanto",
        "en que vuelta paro", "cuando toca entrar", "cuanto me queda para la parada", "cuando es la ventana de parada",
    ]),
    "race_left": ("Cuánto queda de carrera/sesión", [
        "cuanto falta para la bandera a cuadros", "cuanto queda para la meta", "cuanto le queda a la carrera", "cuantos minutos de carrera quedan", "cuanto falta para que acabe esto",
        "cuanto queda", "cuanto falta para el final", "cuantas vueltas quedan", "cuanto tiempo queda",
        "cuanto queda de carrera", "queda mucho", "cuantos minutos quedan",
        "cuanto le falta a esto", "cuanto nos queda para terminar", "cuanto queda para acabar", "falta mucho para terminar",
        # round 6: alone, with nothing talked about before
        "cuantas vueltas faltan", "cuantas vueltas nos quedan", "y cuantas vueltas quedan", "cuantas vueltas quedan de carrera",
    ]),
    # --- Pit stop ------------------------------------------------------------------------------
    "pit_rejoin": ("Dónde salgo si paro ahora", [
        "si paro ahora donde salgo", "en que posicion salgo si entro", "donde quedo si paro",
        "si entro a boxes que puesto pierdo", "si paro en esta vuelta donde salgo", "como quedo despues de parar",
        "salgo delante de alguien si paro", "con quien salgo si paro",
    ]),
    "pit_when": ("¿Paro ahora o aguanto una vuelta más?", [
        "paro ahora o aguanto", "me conviene parar ya", "es buen momento para parar", "aguanto una vuelta mas",
        "entro esta vuelta o la siguiente", "cuando me conviene parar", "hago undercut", "paro antes que el de delante",
    ]),
    "pit_cost": ("Cuánto tiempo cuesta la parada", [
        "cuanto pierdo en boxes", "cuanto dura la parada", "cuanto tiempo se pierde en el pit",
        "cuanto cuesta parar", "cuanto se pierde entrando a boxes",
    ]),
    "pit_plan": ("Qué tengo programado en la parada", [
        "que tengo en la parada", "que me vais a hacer en la parada", "que hay programado en boxes",
        "que ruedas me poneis", "cuanta energia me echais", "que lleva la parada",
    ]),
    "stops_pending": ("Quién tiene que parar todavía", [
        "quien tiene que parar todavia", "han parado los de delante", "quien no ha parado", "le falta parar al de delante",
        "quien lleva menos paradas", "posicion virtual", "como quedamos cuando paren todos",
    ]),
    # --- Tyres and car -------------------------------------------------------------------------
    "tyre_wear": ("Desgaste de neumáticos", [
        "como van las gomas", "como estan los neumaticos", "cuanto desgaste llevo", "que tal las ruedas",
        "las gomas aguantan", "cuanta goma me queda", "como estan las ruedas",
        # round 3: real radio logs and what speech recognition makes of "neumaticos"
        "como van los neumaticos", "como van los llamaticos", "como van los neumatico", "que tal van las cubiertas",
        "como van las ruedas de desgaste", "cuanto queda de goma", "estan muy gastadas las gomas",
    ]),
    "tyre_temps": ("Temperatura de neumáticos", [
        "como van de temperatura los neumaticos", "las ruedas tienen temperatura",
        "temperatura de las gomas", "estan calientes las ruedas", "las gomas estan frias", "que temperatura tienen los neumaticos",
        "se me calientan las ruedas",
    ]),
    "tyre_pressures": ("Presiones de neumáticos", [
        "que presiones llevo", "como van las presiones", "presion de las ruedas", "estan bien las presiones",
    ]),
    "tyre_life": ("Cuántas vueltas aguantan las gomas", [
        "cuantas vueltas aguantan las gomas", "llegan las ruedas al final del stint", "aguantan los neumaticos",
        "cuando tengo que cambiar ruedas", "hacemos doble stint de gomas",
    ]),
    "brakes": ("Temperatura de frenos", [
        "como van los discos", "temperatura de las pinzas", "los discos estan muy calientes", "como estan las pastillas de freno",
        "como van los frenos", "temperatura de frenos", "estan calientes los frenos", "se me calientan los frenos",
    ]),
    "damage": ("Daños del coche", [
        "tengo danos", "como esta el coche", "he roto algo", "tengo el coche tocado", "como esta la aero",
        "esta bien la suspension", "me he cargado algo",
    ]),
    "electronics": ("Ajustes actuales (TC, ABS, mapa, reparto)", [
        "que tc llevo", "en que mapa voy", "que reparto de frenada llevo", "como tengo la electronica",
        "que abs tengo", "que motor llevo puesto",
    ]),
    "engine": ("Temperaturas de motor (agua, aceite)", [
        "como va el motor", "temperatura del agua", "temperatura del aceite", "se calienta el motor",
    ]),
    # --- Conditions and race control -----------------------------------------------------------
    "weather": ("Clima ahora (lluvia, temperaturas)", [
        "que tiempo hace", "esta lloviendo", "va a llover", "como esta la pista", "temperatura de pista",
        "la pista esta mojada", "hay agua en la pista", "esta secando la pista",
        "pongo gomas de lluvia", "esta para lluvia ya", "cambio a slicks", "esta para secos ya",
        "como esta de mojada la pista", "conviene poner lluvia",
    ]),
    "flags": ("Banderas activas", [
        "hay bandera amarilla", "hay banderas", "donde esta la amarilla", "que bandera hay", "hay algun accidente",
        "esta neutralizado",
    ]),
    "penalties": ("Sanciones pendientes", [
        "tengo alguna sancion", "me han sancionado", "tengo penalizacion", "tengo que cumplir algo", "tengo un drive through",
        # round 3: from the radio logs
        "de que es la sancion", "por que me han sancionado", "por que me han puesto veinte segundos", "insancion tengo",
        "que sancion me han puesto", "por que tengo penalizacion", "cuantos segundos de sancion tengo", "la sancion es por que",
        "me han metido un drive through por que", "que me han hecho de sancion",
    ]),
    "track_limits": ("Avisos de límites de pista", [
        "cuantos avisos de limites llevo", "track limits", "me han avisado por limites", "cuantos limites de pista tengo",
        "estoy cerca de la sancion por limites",
        "cuantos puntos de limites llevo", "me queda margen de limites de pista", "cuantos cortes me quedan", "llevo muchos avisos",
    ]),
    # --- Round 3 --------------------------------------------------------------------------------
    "place_car": ("Coche en una posición concreta: quién va P5, ritmo o mejor vuelta del décimo", [
        "quien va quinto", "quien va en quinta posicion", "en que tiempos esta rodando el decimo", "cual es el mejor tiempo del quinto",
        "quien va tercero", "a cuanto esta el segundo", "que ritmo lleva el cuarto", "quien es el p cinco", "quien va en la posicion siete",
        "como va el que va sexto", "cuanto me saca el primero", "el octavo a cuanto esta", "quien esta en el puesto diez",
        "que vuelta ha hecho el segundo", "quien va septimo de la general", "el que va noveno como va",
        "a cuanto tengo al que va tercero", "a cuanto llevo al que va cuarto", "cuanto me saca el que va quinto", "a cuanto esta el que va octavo",
    ]),
    "tyre_compound": ("Qué compuesto de neumático llevo", [
        "que neumaticos llevo", "que neumaticos llevamos", "que gomas llevo", "con que compuesto voy", "llevo blandos o medios",
        "que ruedas tengo puestas", "voy con duros", "que compuesto tengo", "que gomas montamos", "voy con mojado o con seco",
        "llevamos blandos puestos", "llevo duros montados", "estamos con medios puestos", "vamos con blandos o duros", "llevamos intermedios puestos",
        "con que neumaticos estoy rodando", "con que ruedas estoy corriendo", "que tipo de gomas llevo ahora", "con que compuesto estamos rodando",
    ]),
    "positions_gained": ("Posiciones ganadas o perdidas desde la salida", [
        "cuantas posiciones he ganado", "cuantos puestos he ganado", "he ganado posiciones", "desde donde sali",
        "cuantos puestos he remontado", "he perdido posiciones desde la salida", "en que posicion sali", "cuanto he remontado",
        "voy mejor que en la salida",
        "sali mas adelante o mas atras", "estoy mejor o peor que en parrilla", "que tal ha ido la salida",
        "como fue la primera vuelta", "subi o baje puestos desde la salida",
    ]),
    "fastest_now": ("Quién va más rápido ahora en mi clase", [
        "quien va mas rapido ahora", "quien es el mas rapido en pista", "quien tiene mejor ritmo ahora mismo", "quien esta volando",
        "quien ha hecho la ultima vuelta mas rapida", "hay alguien mas rapido que yo", "quien rueda mas rapido de la clase",
    ]),
    "traffic": ("Tráfico de otras clases: hypercar que viene detrás, GT lentos delante, doblados", [
        "viene algun hypercar", "me van a doblar", "hay trafico delante", "viene algun prototipo por detras", "tengo gts delante",
        "cuanto falta para que me pille el hypercar", "hay coches lentos delante", "viene trafico rapido", "voy a pillar trafico",
        "hay algun doblado cerca",
        "cuantos hypercar vienen detras", "viene un tren de prototipos", "en cuanto me alcanzan los hypercar", "vienen doblados por detras",
    ]),
    "pace_trend": ("Si pierdo o gano ritmo vuelta a vuelta (degradación)", [
        "estoy perdiendo ritmo", "como caen las gomas", "voy cada vez mas lento", "se nota la degradacion", "mis tiempos van bajando o subiendo",
        "estoy mejorando", "pierdo tiempo por vuelta", "como evolucionan mis tiempos", "estoy rodando igual que antes",
        "se estan cayendo mis tiempos", "mis vueltas estan empeorando", "estoy cayendo en ritmo", "se me va cayendo el ritmo",
    ]),
    # --- Round 6 --------------------------------------------------------------------------------
    "lap_chance": ("¿Me da tiempo a otra vuelta? (vueltas que caben en lo que queda de sesión)", [
        "me da tiempo a otra vuelta", "me da tiempo a abrir otra vuelta", "llego a hacer otra vuelta",
        "cuantas vueltas me da tiempo a dar", "puedo hacer otra vuelta lanzada", "es esta la ultima vuelta",
        "esta es mi ultima vuelta", "me da para otro intento", "tengo tiempo para otro intento",
        "cuantos intentos me quedan", "llego a cruzar antes de que acabe el tiempo", "abro otra vuelta o no",
        "me da tiempo a una mas", "cuantas vueltas puedo hacer todavia", "me queda tiempo para otra lanzada",
        "si cruzo ahora tengo otra vuelta", "da tiempo a otra",
    ]),
    # --- Round 7: setup (src/lib/setupAdvisor.ts) ---------------------------------------------------
    "setup_advice": ("Qué cambiarías del setup (con lo que mide la telemetría)", [
        "que cambiarias del setup", "como mejoro el coche", "que le toco al coche", "que ajusto del reglaje",
        "algun consejo de setup", "que harias con el setup", "como ves el setup", "que mejorarias del coche",
        "el setup esta bien", "hay algo que cambiar en el coche", "dame consejos de puesta a punto", "que tal el setup",
        "como afino el coche", "que le cambiamos al coche", "como lo pongo mas rapido", "que tocarias del reglaje",
        "tengo bien el coche", "hay algo raro en el coche que se pueda ajustar",
    ]),
    "setup_feel": ("El piloto cuenta cómo va el coche (subviraje, sobreviraje, rebotes, frenada, punta)", [
        "el coche subvira en las lentas", "subviro mucho al salir", "no gira en la entrada", "se me va de atras en las rapidas",
        "sobrevira al acelerar", "la trasera esta muy suelta", "el coche rebota en los pianos", "salta mucho en los baches",
        "esta inestable en frenada", "me falta velocidad punta", "el morro no entra", "se me abre en las curvas rapidas",
        "el coche empuja de morro", "la trasera se mueve al frenar", "se me cruza a la salida de las lentas",
        "va muy nervioso de atras", "el coche no tracciona", "patino mucho al salir", "no quiere girar en las horquillas",
        "se me va el culo en la frenada", "me pasan en las rectas", "el coche esta duro en los pianos",
    ]),
    "setup_compare": ("¿Ha mejorado el coche con el último cambio de setup?", [
        "ha mejorado con el cambio", "que tal el cambio de setup", "funciona el nuevo setup", "voy mas rapido con el cambio",
        "el cambio ha servido", "compara con antes del cambio", "estoy mejor que antes del cambio", "ha empeorado con el cambio",
        "se nota el cambio", "ha funcionado lo que hemos tocado", "como va el coche despues del cambio", "merece la pena el cambio",
    ]),
    # --- General -------------------------------------------------------------------------------
    "summary": ("Resumen general: cómo voy", [
        "como voy", "dame un resumen", "informame", "como esta todo", "dame un informe", "situacion",
        "que tal todo", "dame la foto general", "como vamos",
    ]),
    "repeat": ("Repetir la última respuesta", [
        "repite", "no te he oido", "que has dicho", "repitemelo", "otra vez", "no te he entendido",
    ]),
    "thanks": ("Agradecimiento / confirmación (no pide datos)", [
        "gracias", "vale", "recibido", "ok perfecto", "entendido", "copiado", "de acuerdo",
    ]),
    "unknown": ("Fuera de lo que sabemos (la app dice que no tiene ese dato)", [
        "como esta tu familia", "que tal el fin de semana", "pon la tele", "que dia es hoy", "como se llama el circuito de al lado", "te gusta el futbol", "quien eres", "que tal estas", "abre el navegador", "cuanto vale la gasolina en la calle", "pon la radio", "llama a mi madre", "que tiempo hara manana en mi ciudad",
        "que hora es", "pon musica", "cuanto cuesta el coche", "quien gano ayer", "que tal el partido",
        "a que hora es la cena", "cuentame un chiste", "cual es la capital de francia", "que version del juego es",
        "va a llover dentro de una hora", "cuanto pesa el coche", "cuantos caballos tiene el motor",
    ]),
}

# Ways a rival is named on the radio. Names are generic placeholders (none from real entry lists);
# brands/numbers follow the cars in LMU's grid.
RIVAL_FORMS = [
    "{name}", "el {brand}", "el coche {num}", "el {num}", "el numero {num}", "el {brand} {num}", "{name} el del {brand}",
]
RIVAL_NAMES = [
    "garcia", "smith", "muller", "rossi", "martin", "lopez", "fernandez", "dubois", "kowalski", "silva", "jensen",
    "tanaka", "novak", "bianchi", "schmidt", "hughes", "moreau", "ruiz", "costa", "andersen", "petrov", "olsen",
]
RIVAL_BRANDS = [
    "toyota", "ferrari", "porsche", "peugeot", "cadillac", "bmw", "alpine", "lamborghini", "aston", "mclaren",
    "corvette", "lexus", "mercedes", "ford", "isotta", "glickenhaus", "vanwall", "oreca",
]

OPENERS = [
    "", "", "", "", "oye ", "oye tio ", "a ver ", "ingeniero ", "box ", "eh ", "una pregunta ", "dime ", "oye dime ",
    "venga ", "radio ", "box box no ", "escucha ", "vale y ", "y ", "mira ", "tio ", "rapido ",
]
CLOSERS = [
    "", "", "", "", " tio", " por favor", " rapido", " no", " o que", " eh", " ingeniero", " ya", " cambio",
    " dime", " vale", " porfa",
]
