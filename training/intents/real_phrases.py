"""Exam with what the driver really said on the radio (RadioLog), exactly as Whisper wrote it, with
the mistakes of the recognizer. NEVER train on these: they measure how the model does in real
races, where holdout.py (written by us) said 100 % and the radio got about 2 of 3 right.

Expected label: an intent id, or "unknown" when it is not a question for the engineer (talking
to someone else, noise, Whisper inventing words): then the app asks again instead of answering
something else, which is what matters most.

Add phrases from each new race log here (python -I eval_real.py --model <gguf>).
Orders and phrases the app's rules take before the model (pit assistant, "quién va quinto",
"quién eres") are checked in tests/realPhrases.test.mjs instead.
"""

REAL: list[tuple[str, str]] = [
    # 2026-12-12 / 2026-12-13
    ("insanción tengo", "penalties"),
    ("¿De qué es la sanción?", "penalties"),
    ("¿Por qué me han puesto 20 segundos de desanción?", "penalties"),
    ("¿Cuántas vueltas queda?", "race_left"),
    ("Cuantas vueltas de gasolina tengo?", "fuel"),
    ("¿Por qué tengo que hablar?", "unknown"),
    ("¡Suscríbete!", "unknown"),
    ("Que neumáticos llevamos.", "tyre_compound"),
    ("Que neumáticos llevo.", "tyre_compound"),
    ("¿Cómo van los llamáticos?", "tyre_wear"),
    ("¿Cómo van los neumáticos?", "tyre_wear"),
    ("Temperatura de pista.", "weather"),
    ("¿Cuántas vueltas?", "race_left"),
    ("Cuántas vueltas.", "race_left"),
    ("¿Cómo vamos?", "summary"),
    ("Hola.", "unknown"),
    ("Me he camocado.", "unknown"),
    ("¡Muy bien!", "thanks"),
    ("¿Quién es el líder?", "leader"),
    ("gasolina", "fuel"),
    ("¿Por qué no habla?", "unknown"),
    # 2026-12-14 / 2026-12-15
    ("Cuántas vueltas me quedan de combustible?", "fuel"),
    ("Cuántas vueltas me quedan de combustible.", "fuel"),
    ("Cuántas vueltas quedan de combustible.", "fuel"),
    ("¿Cuál es el mejor tiempo de la sesión?", "fastest_lap"),
    ("Cuantas vueltas me van a durar estos neumáticos.", "tyre_life"),
    ("Cuantas vueltas me van a durar los neumáticos.", "tyre_life"),
    ("¿Qué tal van la temperatura de los neumáticos?", "tyre_temps"),
    ("Oye Carlos, temperatura de pista.", "weather"),
    ("El coche está roto, Carlos.", "damage"),
    ("Oye, Clara, ¿qué temperatura hay en pista?", "weather"),
    # 2026-12-16
    ("¿Tenemos ganas en el coche?", "damage"),
]

# Questions that only make sense after the one before ("¿y de qué?"): (what was said before, its
# topic on the conversation card, the follow-up, expected label). Scored with --context (round 6
# on); a model without the card only sees the follow-up and cannot know.
FOLLOW_UPS: list[tuple[str, str, str, str]] = [
    ("Cuantas vueltas me van a durar estos neumáticos.", "tyre_life", "Y cuando lo tendrás.", "tyre_life"),
    ("insanción tengo", "penalties", "Si pero de que?", "penalties"),
]
