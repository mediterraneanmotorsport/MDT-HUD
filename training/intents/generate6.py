"""Round 6 dataset: every example carries the conversation card (ficha.py), as the app sends it.

    py -3 -I generate6.py --paraphrases data/paraphrases_ok.jsonl --out data_r6

What it teaches, on top of rounds 1-5 (catalog.py + teacher paraphrases):
  * complete questions keep their meaning whatever the card says (most examples: random cards);
  * follow-ups ("y de que", "y su mejor vuelta", "y detras") take the newest topic / the card's car;
  * the same follow-ups with an empty card, and phrases not meant for the engineer, are "unknown";
  * practice and qualifying ways of asking (context_catalog.SESSION_PHRASES), with that session.

Writes train/val/test.jsonl ({"q", "y"}; q = the whole card). Test = holdout.py (old phrases on a
neutral race card + HOLDOUT_CONTEXT). Nothing equal to a test or real_phrases.py question is trained on.
"""

import argparse
import json
import random
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog import INTENTS, RIVAL_NAMES  # noqa: E402
from context_catalog import (  # noqa: E402
    FOLLOW_GENERIC, FOLLOW_RIVAL, FOLLOW_SHIFT, FOLLOW_SPECIFIC, NOT_FOR_ME, RIVAL_TOPICS, SESSION_PHRASES,
)
from ficha import SESSIONS, TOPIC_NOW_S, TOPIC_TTL_S, ficha  # noqa: E402
from generate import MERGED, WORD_ERRORS, dress, noisy, norm, rival  # noqa: E402
from holdout import HOLDOUT, HOLDOUT_CONTEXT  # noqa: E402
from real_phrases import FOLLOW_UPS, REAL  # noqa: E402

# Words Whisper got wrong in the real radio logs (round 6).
WORD_ERRORS.update({
    "parada": ["varada", "barada", "aparado"],
    "danos": ["ganas", "banos"],
    "neumaticos": WORD_ERRORS["neumaticos"] + ["llamaticos", "neumatico"],
    "medios": ["medioso", "me dios"],
})

# Surnames for the card's car: placeholders from several countries (none from real entry lists).
SURNAMES = RIVAL_NAMES + [
    "nakamura", "oconnor", "vandenberg", "laurent", "rinaldi", "kovacs", "lindqvist", "herrera", "sato", "weber",
    "novotny", "dupont", "marchetti", "wilson", "kaminski", "jimenez", "takahashi", "fischer", "moreno", "evans",
    "nielsen", "romero", "becker", "kim", "alvarez", "hansen", "conti", "walsh", "zimmermann", "navarro",
]
RACE_ONLY = {"pit_rejoin", "pit_when", "pit_cost", "stops_pending", "positions_gained", "reach_end", "save_target"}
SKIP_TOPICS = {"unknown", "thanks", "repeat"}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--paraphrases", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--per-intent", type=int, default=900)
    ap.add_argument("--seed", type=int, default=11)
    args = ap.parse_args()
    rng = random.Random(args.seed)

    topics_all = [i for i in INTENTS if i not in SKIP_TOPICS]
    blocked = {norm(q) for q, _ in HOLDOUT} | {norm(c[3]) for c in HOLDOUT_CONTEXT}
    blocked |= {norm(q) for q, _ in REAL} | {norm(q) for _, _, q, _ in FOLLOW_UPS}

    def session_for(intent: str) -> str:
        if intent in RACE_ONLY:
            return "carrera" if rng.random() < 0.85 else rng.choice(SESSIONS)
        return rng.choices(SESSIONS, weights=[6, 2, 2])[0]

    def age(fresh: bool) -> float:
        return rng.uniform(2, TOPIC_NOW_S) if fresh else rng.uniform(TOPIC_NOW_S + 1, TOPIC_TTL_S)

    def card(first: str | None = None, fresh: bool = True, extra: int | None = None) -> list[tuple[str, str, float]]:
        """Topics, newest first; `first` forced on top. Random otherwise (0-3 topics)."""
        out: list[tuple[str, str, float]] = []
        last = 0.0
        if first:
            last = age(fresh) if rng.random() < 0.85 else age(not fresh)
            out.append((first, rng.choice(["piloto", "radio"]), last))
        n = extra if extra is not None else rng.choice([0, 0, 1, 1, 2, 3])
        for t in rng.sample(topics_all, min(n, 3 - len(out))):
            if t in {x[0] for x in out}:
                continue
            last = rng.uniform(max(last, 2), TOPIC_TTL_S)
            out.append((t, rng.choice(["piloto", "radio"]), last))
        return out[:3]

    def wrap(q: str, label: str, session: str, topics, rival_name: str | None) -> tuple[str, str]:
        return ficha(session, topics, rival_name, q), label

    rows: dict[str, str] = {}
    counts: dict[str, int] = defaultdict(int)

    def add(q: str, label: str, session: str, topics, rival_name: str | None, kind: str) -> None:
        if not q or q in blocked:
            return
        text, y = wrap(q, label, session, topics, rival_name)
        if text not in rows:
            rows[text] = y
            counts[kind] += 1

    def ask(base: str) -> str:
        q = dress(base, rng)
        return noisy(q, rng) if rng.random() < 0.5 else q

    # 1. Rounds 1-5 questions on random cards (they keep their label).
    pool: dict[str, list[str]] = defaultdict(list)
    for intent, (_, seeds) in INTENTS.items():
        pool[intent] += seeds
    if args.paraphrases and args.paraphrases.is_file():
        for line in args.paraphrases.read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            row["intent"] = MERGED.get(row["intent"], row["intent"])
            if row["intent"] in INTENTS:
                pool[row["intent"]].append(row["q"])
    for intent in INTENTS:
        n = args.per_intent // 2 if intent in ("thanks", "repeat") else args.per_intent
        for _ in range(n * 2):
            if counts[f"base:{intent}"] >= n:
                break
            base = rng.choice(pool[intent])
            label = intent
            if "{rival}" in base:
                who = rival(rng)
                base = base.replace("{rival}", who)
                label = f"rival|{norm(who)}"
            topics = card()
            r = rng.choice(SURNAMES) if topics and rng.random() < 0.3 else None
            add(ask(base), label, session_for(intent), topics, r, f"base:{intent}")

    # 1b. Two questions in one breath ("como van las gomas y cuanta energia me queda"), as round 5.
    two = [i for i in INTENTS if i not in ("thanks", "repeat", "unknown", "summary", "rival")]
    for _ in range(2500):
        a, b = rng.sample(two, 2)
        qa = ask(rng.choice([p for p in pool[a] if "{rival}" not in p]))
        qb = norm(rng.choice([p for p in pool[b] if "{rival}" not in p]))
        q = f"{qa} {rng.choice(['y', 'y tambien', 'y luego', 'ah y'])} {qb}"
        add(q, f"{a}+{b}", session_for(a), card(), None, "compound")

    # 2. Practice and qualifying phrases, mostly with their own session.
    for intent, by_session in SESSION_PHRASES.items():
        for sess, phrases in by_session.items():
            for _ in range(60 * len(phrases)):
                s = sess if rng.random() < 0.85 else rng.choice(SESSIONS)
                topics = card()
                add(ask(rng.choice(phrases)), intent, s, topics, None, f"session:{sess}")

    # 3. Generic follow-ups: the newest topic (the card's car when the topic is about a car).
    for _ in range(4000):
        t = rng.choice(topics_all)
        topics = card(first=t, extra=rng.choice([0, 0, 1, 2]))
        newest = topics[0][0]
        r = rng.choice(SURNAMES) if newest in RIVAL_TOPICS or rng.random() < 0.2 else None
        label = f"rival|{r}" if newest in ("rival", "place_car") and r else newest
        if newest in ("rival", "place_car") and not r:
            continue
        add(ask(rng.choice(FOLLOW_GENERIC)), label, session_for(newest), topics, r, "follow:generic")

    # 4. Follow-ups that fit one topic.
    for intent, phrases in FOLLOW_SPECIFIC.items():
        for _ in range(40 * len(phrases)):
            topics = card(first=intent, extra=rng.choice([0, 1, 2]))
            add(ask(rng.choice(phrases)), intent, session_for(intent), topics, None, "follow:specific")

    # 5. Follow-ups that move to a close topic.
    for _ in range(60 * len(FOLLOW_SHIFT)):
        src, phrase, label = rng.choice(FOLLOW_SHIFT)
        topics = card(first=src, extra=rng.choice([0, 1]))
        add(ask(phrase), label, session_for(label), topics, None, "follow:shift")

    # 6. About the card's car.
    for _ in range(2500):
        r = rng.choice(SURNAMES)
        topics = card(first=rng.choice(RIVAL_TOPICS), extra=rng.choice([0, 1]))
        add(ask(rng.choice(FOLLOW_RIVAL)), f"rival|{r}", "carrera" if rng.random() < 0.8 else rng.choice(SESSIONS), topics, r, "follow:rival")

    # 7. Follow-ups with nothing to follow: unknown.
    # Follow-ups that are a whole question on their own ("cuantas vueltas son" = laps left) never
    # teach "unknown": round 6 learnt to ask again on a bare "¿cuántas vueltas?".
    whole = {norm(p) for ps in pool.values() for p in ps}  # also a whole question somewhere: not "unknown"
    every_follow = [p for p in FOLLOW_GENERIC + [p for ps in FOLLOW_SPECIFIC.values() for p in ps] + FOLLOW_RIVAL if "vueltas" not in p and norm(p) not in whole]
    for _ in range(1500):
        add(ask(rng.choice(every_follow)), "unknown", rng.choice(SESSIONS), [], None, "follow:empty")

    # 8. Not for the engineer, with or without a card.
    for _ in range(2500):
        topics = card()
        r = rng.choice(SURNAMES) if topics and rng.random() < 0.3 else None
        add(ask(rng.choice(NOT_FOR_ME)), "unknown", rng.choice(SESSIONS), topics, r, "not_for_me")

    items = list(rows.items())
    rng.shuffle(items)
    n_val = max(1000, len(items) // 25)
    args.out.mkdir(parents=True, exist_ok=True)

    def write(name: str, data: list[tuple[str, str]]) -> None:
        with (args.out / name).open("w", encoding="utf-8") as f:
            for q, y in data:
                f.write(json.dumps({"q": q, "y": y}, ensure_ascii=False) + "\n")

    test = [ficha("carrera", [], None, norm(q)) for q, _ in HOLDOUT]
    test_rows = [(t, y if "|" not in y else y.split("|")[0] + "|" + norm(y.split("|", 1)[1])) for t, (_, y) in zip(test, HOLDOUT)]
    test_rows += [(ficha(s, tp, r, norm(q)), y) for s, tp, r, q, y in HOLDOUT_CONTEXT]
    write("val.jsonl", items[:n_val])
    write("train.jsonl", items[n_val:])
    write("test.jsonl", test_rows)

    labels: dict[str, int] = defaultdict(int)
    for _, y in items:
        for part in y.split("+"):
            labels[part.split("|")[0]] += 1
    print(f"train {len(items) - n_val}, val {n_val}, test {len(test_rows)}")
    print("tipos: " + " ".join(f"{k}:{v}" for k, v in sorted(counts.items()) if not k.startswith("base:")))
    print("base: " + str(sum(v for k, v in counts.items() if k.startswith("base:"))))
    print(" ".join(f"{k}:{v}" for k, v in sorted(labels.items())))


if __name__ == "__main__":
    main()
