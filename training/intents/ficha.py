"""The conversation card MDT IA reads before each question (round 6 on). Must write exactly what
the app writes (src/lib/convContext.ts, fichaText): both are checked against the same example
(SAMPLE below and tests/convContext.test.mjs).

    sesion: carrera
    temas: penalties radio ahora, fuel piloto antes
    rival: garcia
    pregunta: y de que
"""

TOPIC_NOW_S = 30  # up to this age a topic is "ahora", after it "antes" (TOPIC_NOW_MS in the app)
TOPIC_TTL_S = 120  # older topics are not on the card (TOPIC_TTL_MS)
SESSIONS = ("carrera", "clasificacion", "practica")


def ficha(session: str, topics: list[tuple[str, str, float]], rival: str | None, question: str) -> str:
    """topics: (intent, "piloto"|"radio", age in seconds), most recent first, at most 3."""
    t = ", ".join(f"{i} {src} {'ahora' if age <= TOPIC_NOW_S else 'antes'}" for i, src, age in topics) or "-"
    return f"sesion: {session}\ntemas: {t}\nrival: {rival or '-'}\npregunta: {question}"


SAMPLE = ficha("carrera", [("penalties", "radio", 5), ("fuel", "piloto", 60)], "garcia", "y de que")
assert SAMPLE == "sesion: carrera\ntemas: penalties radio ahora, fuel piloto antes\nrival: garcia\npregunta: y de que"
