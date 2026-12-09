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
    ]),
    # --- Pace ----------------------------------------------------------------------------------
    "my_pace": ("Mi ritmo y última vuelta", [
        "estoy haciendo buenos tiempos", "mis vueltas son buenas", "que tal mis cronos", "ruedo rapido o lento",
        "que ritmo llevo", "como voy de ritmo", "que tiempo he hecho", "cuanto he hecho en la ultima",
        "cual ha sido mi ultima vuelta", "voy bien de ritmo", "estoy rodando bien", "mis tiempos como van",
        "que tal la ultima vuelta", "estoy siendo constante", "voy lento",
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
    ]),
    "flags": ("Banderas activas", [
        "hay bandera amarilla", "hay banderas", "donde esta la amarilla", "que bandera hay", "hay algun accidente",
        "esta neutralizado",
    ]),
    "penalties": ("Sanciones pendientes", [
        "tengo alguna sancion", "me han sancionado", "tengo penalizacion", "tengo que cumplir algo", "tengo un drive through",
    ]),
    "track_limits": ("Avisos de límites de pista", [
        "cuantos avisos de limites llevo", "track limits", "me han avisado por limites", "cuantos limites de pista tengo",
        "estoy cerca de la sancion por limites",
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
