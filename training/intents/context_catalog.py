"""Round 6: phrases that need the conversation card (ficha.py) to be understood, and the ways of
asking that belong to practice and qualifying (rounds 1-5 were mostly race).

Written loosely on purpose, like catalog.py (no accents, colloquial, cut). NEVER copy here the
phrases of real_phrases.py: they are the exam.
"""

# --- Practice and qualifying -----------------------------------------------------------------
# intent -> session -> phrases (sampled with that session on the card most of the time).
SESSION_PHRASES: dict[str, dict[str, list[str]]] = {
    "position": {
        "clasificacion": [
            "voy en pole", "estoy en la pole", "en que posicion saldria", "con este tiempo donde salgo",
            "en que puesto de parrilla estoy", "estoy dentro de la hyperpole", "paso a la hyperpole",
            "me meto en la hyperpole", "estoy dentro del corte", "en que posicion de la tabla estoy",
            "donde quedo con esta vuelta", "en que lugar saldria manana", "estoy en primera linea",
        ],
        "practica": [
            "en que posicion voy en los libres", "que puesto tengo en la tabla de tiempos", "donde estoy en la tabla",
            "en que lugar voy en la practica", "estoy arriba en la tabla",
        ],
    },
    "gap_leader": {
        "clasificacion": [
            "a cuanto estoy de la pole", "cuanto me falta para la pole", "cuanto me saca la pole",
            "a cuantas decimas estoy de la pole", "estoy lejos de la pole", "cuanto me falta para ser primero",
            "que me falta para la pole",
        ],
        "practica": [
            "a cuanto estoy del mejor tiempo", "cuanto me saca el mas rapido de la practica",
            "a cuanto estoy del primero en libres", "cuanto me falta para el mejor tiempo",
        ],
    },
    "leader": {
        "clasificacion": [
            "quien tiene la pole", "quien va en pole", "quien esta primero en la tabla", "quien marca la pole",
            "de quien es la pole",
        ],
        "practica": ["quien va primero en la tabla", "quien es el primero en los libres"],
    },
    "gap_ahead": {
        "clasificacion": [
            "cuanto me falta para subir un puesto", "a cuanto estoy del de delante en la tabla",
            "cuanto necesito para pasar al siguiente", "a cuanto esta el tiempo del de delante",
            "cuanto tengo que bajar para ganar un puesto",
        ],
        "practica": ["a cuanto estoy del de delante en la tabla", "cuanto me falta para el siguiente tiempo"],
    },
    "gap_behind": {
        "clasificacion": [
            "a cuanto me tiene el de detras en la tabla", "me pueden quitar el puesto",
            "cuanto margen tengo con el de detras en la tabla", "estoy seguro en este puesto",
        ],
        "practica": ["cuanto le saco al de detras en la tabla"],
    },
    "fastest_lap": {
        "clasificacion": [
            "que tiempo tiene la pole", "cual es el tiempo de la pole", "que tiempo hay que hacer para la pole",
            "cual es la referencia", "en que tiempo esta la pole",
        ],
        "practica": [
            "quien es el mas rapido de la practica", "cual es el mejor tiempo de los libres", "que tiempo es el mejor hoy",
        ],
    },
    "best_lap": {
        "clasificacion": [
            "ha valido mi vuelta", "cual es mi mejor tiempo de la clasificacion", "he mejorado mi tiempo",
            "que tiempo he marcado", "cuanto he marcado en la lanzada",
        ],
        "practica": ["cual es mi mejor vuelta de la practica", "cual es mi mejor tiempo de hoy", "que tiempo he hecho en los libres"],
    },
    "delta": {
        "clasificacion": [
            "voy en vuelta de pole", "esta vuelta mejora", "como va el delta", "voy mejor que mi mejor vuelta",
            "esta vuelta va buena", "voy en verde", "voy por debajo en esta lanzada",
        ],
        "practica": ["como va esta vuelta respecto a mi mejor", "voy mejorando esta vuelta"],
    },
    "track_limits": {
        "clasificacion": [
            "me han quitado la vuelta", "me han borrado el tiempo", "ha contado la vuelta", "me han anulado la vuelta",
            "por que me han cancelado la vuelta", "la vuelta es valida", "me la han invalidado",
        ],
        "practica": ["me han quitado el tiempo", "ha contado esa vuelta"],
    },
    "traffic": {
        "clasificacion": [
            "tengo pista libre", "hay hueco para la vuelta lanzada", "viene alguien en vuelta lanzada",
            "voy a pillar a alguien en la vuelta", "hay alguien lento delante", "tengo hueco delante",
            "me estorba alguien",
        ],
        "practica": ["hay trafico en la tanda", "tengo hueco para empujar"],
    },
    "tyre_temps": {
        "clasificacion": [
            "estan las gomas listas para atacar", "tengo las ruedas en temperatura", "puedo atacar ya",
            "estan calientes las gomas para la vuelta", "ya puedo empujar con las gomas",
        ],
        "practica": ["las gomas entran en temperatura", "tardan mucho en calentarse las ruedas"],
    },
    "race_left": {
        "clasificacion": [
            "cuanto queda de clasificacion", "cuanto queda de qualy", "cuantos minutos quedan de sesion",
            "cuanto falta para que acabe la qualy", "cuanto queda para la bandera",
        ],
        "practica": [
            "cuanto queda de practica", "cuanto queda de libres", "cuantos minutos de sesion quedan",
            "cuanto le queda a la sesion", "cuanto falta para que acabe la practica",
        ],
    },
    "lap_chance": {
        "clasificacion": [
            "me da tiempo a otra vuelta en la qualy", "llego a otra lanzada", "cuantas lanzadas me quedan",
            "me da para otra vuelta rapida",
        ],
        "practica": ["me da tiempo a otra vuelta antes de que acabe", "cuantas vueltas me quedan de sesion"],
    },
    "sectors": {
        "clasificacion": [
            "donde pierdo con la pole", "que sector tengo que mejorar para la pole", "en que sector me saca tiempo la pole",
        ],
        "practica": ["en que sector estoy peor en esta tanda", "que sector tengo que trabajar"],
    },
    "summary": {
        "clasificacion": ["como va la qualy", "que tal la clasificacion", "como vamos en la qualy"],
        "practica": ["como va la practica", "como va la sesion", "que tal la sesion", "como vamos en libres"],
    },
    "fuel": {
        "clasificacion": ["llevo poca gasolina", "cuanta gasolina llevo para la qualy"],
        "practica": ["cuanta gasolina me queda para la tanda"],
    },
    "my_pace": {
        "practica": [
            "que tal la tanda", "como va la tanda larga", "que ritmo de carrera tengo", "que tal mis tiempos en libres",
            "estoy rodando bien en esta tanda", "que tal el ritmo de la tanda",
        ],
    },
    "compare_pace": {
        "practica": [
            "mi ritmo de tanda larga es bueno", "como es mi ritmo comparado con los demas en libres",
            "tengo ritmo para la carrera", "estoy al nivel de los de arriba en ritmo",
        ],
    },
    "pace_trend": {
        "practica": ["como caen los tiempos en la tanda", "estoy mejorando en esta tanda", "se nota la degradacion en la tanda larga"],
    },
    "consumption": {
        "practica": [
            "cuanto gasto por vuelta en esta tanda", "que consumo tengo en ritmo de carrera", "cuanto consumo para calcular la carrera",
        ],
    },
    "tyre_wear": {
        "practica": ["como se gastan las gomas en la tanda", "cuanto desgaste por vuelta llevo"],
    },
    "tyre_life": {
        "practica": ["cuantas vueltas aguantan estas gomas en carrera", "aguantan un stint entero", "cuanto duraran las gomas en carrera"],
    },
    "corners": {
        "practica": ["donde puedo mejorar en esta pista", "que curva tengo que trabajar"],
    },
}

# --- Follow-ups --------------------------------------------------------------------------------
# Said after a topic, about that topic: "por que", "y eso". Label = the newest topic on the card;
# with an empty card they mean nothing (unknown).
FOLLOW_GENERIC = [
    "y eso", "por que", "y eso por que", "como", "explicamelo", "dime mas", "mas detalles", "y ahora", "y entonces",
    "seguro", "en serio", "cuanto exactamente", "y eso que significa", "a que te refieres", "y que hago",
    "que hago entonces", "y eso es bueno", "es mucho", "y cuanto", "como que", "que quieres decir", "y eso cuanto es",
    "concreta", "dame el dato", "y como lo ves", "y que me recomiendas",
]

# Follow-ups that only fit some topics (label = that topic).
FOLLOW_SPECIFIC: dict[str, list[str]] = {
    "penalties": [
        "de que", "de que es", "por que me la han puesto", "cuantos segundos", "y cuando la cumplo",
        "tengo que entrar a cumplirla", "es por limites", "y es de cuanto", "que tipo de sancion", "y eso por que me lo han puesto",
    ],
    "track_limits": ["cuantos llevo", "y cuantos me quedan", "cuantos mas puedo", "y me sancionan ya", "en que curva"],
    "flags": ["donde", "en que sector", "me afecta", "sigue", "ya esta verde", "donde es el accidente", "y donde esta"],
    "fuel": ["y para cuantas vueltas", "y vueltas", "cuantas vueltas son", "y en litros", "y eso cuantas vueltas son"],
    "energy": ["y para cuantas vueltas", "cuantas vueltas son", "y en porcentaje", "y eso cuantas vueltas son"],
    "consumption": ["y cuando lo tendras", "y cuando lo sabras", "y por vuelta", "es mucho o poco"],
    "tyre_life": ["y cuando lo tendras", "y cuando lo sabras", "cuando me lo puedes decir", "y mas o menos", "aguantan o no"],
    "stint_left": ["y cuando lo tendras", "y cuando lo sabras", "en que vuelta entonces", "y mas o menos"],
    "tyre_wear": ["y la peor", "cual esta peor", "y las de delante", "y las traseras", "y la delantera izquierda", "es normal"],
    "tyre_temps": ["y detras", "y delante", "siguen frias", "siguen calientes", "estan en ventana"],
    "damage": ["es grave", "de que", "donde", "hay que repararlo", "afecta mucho", "se puede seguir asi"],
    "weather": ["y va a llover mas", "y la pista", "cuando", "cuanto falta para que llueva", "se va a secar"],
    "race_left": ["y en vueltas", "cuantas vueltas son", "y en minutos", "y eso en vueltas"],
    "gap_ahead": ["y le pillo", "en cuantas vueltas", "se acerca", "le recorto", "va mas lento que yo"],
    "gap_behind": ["me pilla", "se acerca", "en cuantas vueltas llega", "va mas rapido que yo", "me alcanza"],
    "pit_when": ["y si espero una vuelta", "y si aguanto", "entonces paro", "seguro que paro ya"],
    "pit_rejoin": ["y con trafico", "y delante de quien", "salgo bien"],
    "brakes": ["siguen calientes", "y ahora", "es peligroso"],
    "engine": ["sigue caliente", "y ahora", "es peligroso", "levanto"],
    "lap_chance": ["y si no levanto", "y otra mas", "seguro", "y si apuro"],
    "delta": ["y ahora", "sigo mejorando", "y en el ultimo sector"],
    "position": ["y en la clase", "y de mi clase"],
    "traffic": ["cuantos", "de que clase", "cuando llegan", "por donde", "son rapidos"],
    "setup_feel": ["al salir", "al entrar", "en el medio", "a la salida", "en la entrada", "en las lentas", "en las rapidas", "en el apoyo", "sobre todo al salir", "en la frenada"],
    "setup_advice": ["y que mas", "algo mas", "y lo segundo", "y eso como lo cambio"],
    "setup_compare": ["y en que sector", "cuanto he ganado", "y lo de rozar"],
}

# Follow-ups that switch to a close topic: (topic on the card, phrase, label).
FOLLOW_SHIFT: list[tuple[str, str, str]] = [
    ("fuel", "y de energia", "energy"), ("energy", "y de gasolina", "fuel"), ("energy", "y gasolina", "fuel"),
    ("fuel", "y llego", "reach_end"), ("energy", "llego al final", "reach_end"), ("race_left", "y llego", "reach_end"),
    ("fuel", "y cuanto gasto", "consumption"), ("energy", "y por vuelta cuanto gasto", "consumption"),
    ("gap_ahead", "y detras", "gap_behind"), ("gap_ahead", "y el de detras", "gap_behind"), ("gap_ahead", "y por detras", "gap_behind"),
    ("gap_behind", "y delante", "gap_ahead"), ("gap_behind", "y el de delante", "gap_ahead"), ("gap_behind", "y por delante", "gap_ahead"),
    ("position", "y el de delante", "gap_ahead"), ("position", "y el lider", "gap_leader"), ("leader", "a cuanto esta", "gap_leader"),
    ("leader", "y a cuanto lo tengo", "gap_leader"),
    ("tyre_wear", "y de temperatura", "tyre_temps"), ("tyre_temps", "y de desgaste", "tyre_wear"),
    ("tyre_wear", "y presiones", "tyre_pressures"), ("tyre_temps", "y las presiones", "tyre_pressures"),
    ("tyre_wear", "y cuanto aguantan", "tyre_life"), ("tyre_wear", "cuantas vueltas aguantan", "tyre_life"),
    ("pit_when", "y donde salgo", "pit_rejoin"), ("pit_when", "con quien salgo", "pit_rejoin"),
    ("pit_when", "y cuanto pierdo", "pit_cost"), ("pit_rejoin", "y cuanto pierdo", "pit_cost"),
    ("best_lap", "y la pole", "fastest_lap"), ("best_lap", "y el mejor de la clase", "fastest_lap"), ("fastest_lap", "y yo", "best_lap"),
    ("fastest_lap", "y la mia", "best_lap"), ("my_pace", "y los demas", "compare_pace"), ("my_pace", "y donde pierdo", "sectors"),
    ("best_lap", "y donde pierdo", "sectors"), ("sectors", "y en que curva", "corners"),
    ("race_left", "me da tiempo a otra", "lap_chance"), ("race_left", "y cuantas vueltas me da", "lap_chance"),
    ("damage", "y cuanto cuesta repararlo", "pit_cost"), ("penalties", "y los limites", "track_limits"),
]

# About the last car named on the card (rival: <surname>): label rival|<surname>.
FOLLOW_RIVAL = [
    "y su mejor vuelta", "y que ritmo lleva", "ha parado ya", "cuantas paradas lleva", "y a cuanto esta",
    "y que gomas lleva", "va mas rapido que yo", "y el como va", "y ese", "como va ese", "y en que posicion va",
    "y su ultima vuelta", "y el a cuanto esta", "y ese que ritmo lleva", "ha entrado ya a boxes", "y el cuantas paradas",
]
# Topics after which the card's rival is the one being talked about.
RIVAL_TOPICS = ["rival", "place_car", "gap_ahead", "gap_behind", "leader", "gap_leader", "fastest_lap", "fastest_now"]

# Not a question for the engineer: talking to someone else, swearing at a rival, radio checks,
# Whisper inventing words. The app asks again or keeps quiet (unknown).
NOT_FOR_ME = [
    "hola que tal", "buenas", "por que no contesta", "por que no responde", "joder", "madre mia", "vamos vamos",
    "uf que cerca", "que cabron", "mira este", "que hace este", "este tio esta loco", "no me jodas", "me ha sacado",
    "que susto", "casi me la pego", "esto funciona", "me oyes", "probando probando", "uno dos uno dos", "se oye",
    "que pasa", "bueno", "a ver", "un momento", "nada nada", "no era para ti", "estaba hablando con otro",
    "perdona era a otro", "ja ja ja", "que risa", "gracias por ver el video", "subtitulos realizados por la comunidad",
    "musica", "aplausos", "me cago en todo", "que mal", "vaya tela", "venga hombre", "no puede ser", "otra vez este",
    "que haces", "apartate", "dejame pasar", "muevete", "pero que hace", "me ha tocado", "me ha empujado", "que torpe",
    "ay", "eh eh eh", "mmm", "hmm", "cariño ahora no", "mama estoy corriendo", "luego te llamo",
    "espera que estoy en carrera", "baja la musica", "pasame el agua", "se me ha caido",
]
