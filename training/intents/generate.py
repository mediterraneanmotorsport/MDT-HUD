"""Builds the intent dataset: seeds (catalog.py) + teacher paraphrases (paraphrase.py), with radio
openers/closers, rival names and speech-to-text noise; two questions joined for compound labels.

    python -I generate.py --paraphrases data/paraphrases.jsonl --out data [--per-intent 900]

Writes data/train.jsonl, data/val.jsonl and data/test.jsonl ({"q", "y"}); test = holdout.py,
and nothing in train/val equals a test phrase.
"""

import argparse
import json
import random
import re
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog import CLOSERS, INTENTS, OPENERS, RIVAL_BRANDS, RIVAL_FORMS, RIVAL_NAMES  # noqa: E402
from holdout import HOLDOUT  # noqa: E402


# Intents folded into another one (their seeds moved in catalog.py); old paraphrase files keep the old ids.
MERGED = {"trend_ahead": "gap_ahead", "trend_behind": "gap_behind"}


def norm(s: str) -> str:
    """What Whisper text looks like after the app's normalisation: lower case, no accents or marks."""
    s = unicodedata.normalize("NFD", s.lower())
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    s = re.sub(r"[¿?¡!.,;:\"'«»()]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def rival(rng: random.Random) -> str:
    form = rng.choice(RIVAL_FORMS)
    return form.format(name=rng.choice(RIVAL_NAMES), brand=rng.choice(RIVAL_BRANDS), num=rng.choice(
        [str(rng.randint(1, 99)), rng.choice(["siete", "ocho", "cincuenta y uno", "noventa y nueve", "doce", "seis"])]))


# Speech-to-text slips heard with engine noise.
SWAPS = [("v", "b"), ("b", "v"), ("ll", "y"), ("y", "ll"), ("c", "s"), ("z", "s"), ("h", "")]
# Whole words as Whisper heard them in real radio logs (engine noise, accent, a short word glued on).
WORD_ERRORS = {
    "neumaticos": ["llamaticos", "neumatico", "newmaticos", "neumaticas", "numaticos"],
    "sancion": ["insancion", "desancion", "sanciones", "sansion"],
    "gomas": ["bomas", "gomitas"],
    "boxes": ["boxe", "bosses", "box"],
    "gasolina": ["gasolin", "la solina"],
    "energia": ["enerjia", "energa"],
    "vueltas": ["vuelta", "buelta"],
    "limites": ["limite", "limits"],
}


def noisy(q: str, rng: random.Random) -> str:
    words = q.split()
    r = rng.random()
    if r < 0.10 and len(words) > 4:  # a word lost
        del words[rng.randrange(1, len(words))]
    elif r < 0.18 and len(words) > 2:  # two words heard as one
        i = rng.randrange(len(words) - 1)
        words[i : i + 2] = [words[i] + words[i + 1]]
    elif r < 0.30:  # a letter misheard
        i = rng.randrange(len(words))
        a, b = rng.choice(SWAPS)
        if a in words[i]:
            words[i] = words[i].replace(a, b, 1)
    elif r < 0.36:  # filler
        words.insert(rng.randrange(len(words) + 1), rng.choice(["eh", "em", "esto", "o sea"]))
    if rng.random() < 0.15:  # a known word misheard as a whole
        for i, w in enumerate(words):
            if w in WORD_ERRORS and rng.random() < 0.6:
                words[i] = rng.choice(WORD_ERRORS[w])
    if rng.random() < 0.05:  # stutter
        i = rng.randrange(len(words))
        words.insert(i, words[i])
    return " ".join(words)


def dress(q: str, rng: random.Random) -> str:
    return norm(rng.choice(OPENERS) + q + rng.choice(CLOSERS))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--paraphrases", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--per-intent", type=int, default=900)
    ap.add_argument("--compound", type=int, default=2500, help="two-question samples")
    ap.add_argument("--seed", type=int, default=7)
    args = ap.parse_args()
    rng = random.Random(args.seed)

    pool: dict[str, list[str]] = defaultdict(list)
    for intent, (_, seeds) in INTENTS.items():
        pool[intent] += seeds
    if args.paraphrases and args.paraphrases.is_file():
        for line in args.paraphrases.read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            row["intent"] = MERGED.get(row["intent"], row["intent"])
            if row["intent"] in INTENTS:
                pool[row["intent"]].append(row["q"])
    test_set = {norm(q) for q, _ in HOLDOUT}

    def sample(intent: str) -> tuple[str, str]:
        base = rng.choice(pool[intent])
        label = intent
        if "{rival}" in base:
            who = rival(rng)
            base = base.replace("{rival}", who)
            label = f"rival|{norm(who)}"
        q = dress(base, rng)
        if rng.random() < 0.5:
            q = noisy(q, rng)
        return q, label

    rows: dict[str, str] = {}
    for intent in INTENTS:
        n = args.per_intent // 2 if intent in ("thanks", "repeat") else args.per_intent
        for _ in range(n * 3):
            if sum(1 for y in rows.values() if y.split("|")[0] == intent) >= n:
                break
            q, y = sample(intent)
            if q and q not in test_set and q not in rows:
                rows[q] = y
    # Two questions in one breath ("como van las gomas y cuanta energia me queda").
    data_intents = [i for i in INTENTS if i not in ("thanks", "repeat", "unknown", "summary")]
    for _ in range(args.compound):
        a, b = rng.sample(data_intents, 2)
        qa, ya = sample(a)
        qb, yb = sample(b)
        qb = re.sub(r"^(oye tio|oye dime|oye|a ver|ingeniero|box|eh|dime|venga|radio|escucha|mira|tio|rapido|una pregunta|y|vale y) ", "", qb)
        q = f"{qa} {rng.choice(['y', 'y tambien', 'y luego', 'ah y'])} {qb}"
        if q not in test_set:
            rows[q] = f"{ya}+{yb}"

    # Two questions sharing one verb ("como estoy por delante y por detras").
    shared = [
        ("dame los huecos de delante y de detras", "gap_ahead+gap_behind"),
        ("como estoy por delante y por detras", "gap_ahead+gap_behind"),
        ("cuanto hay delante y cuanto detras", "gap_ahead+gap_behind"),
        ("distancias con los de delante y detras", "gap_ahead+gap_behind"),
        ("que tengo delante y detras", "gap_ahead+gap_behind"),
        ("cuanta gasolina y energia me queda", "fuel+energy"),
        ("como van las gomas y los frenos", "tyre_wear+brakes"),
        ("temperaturas de ruedas y frenos", "tyre_temps+brakes"),
        ("presiones y temperaturas de las gomas", "tyre_pressures+tyre_temps"),
        ("cuanto queda y llego sin parar", "race_left+reach_end"),
        ("mi ritmo y el del de delante", "my_pace+gap_ahead"),
    ]
    for _ in range(400):
        base, y = rng.choice(shared)
        q = dress(base, rng)
        if rng.random() < 0.4:
            q = noisy(q, rng)
        if q not in test_set:
            rows[q] = y

    items = list(rows.items())
    rng.shuffle(items)
    n_val = max(500, len(items) // 20)
    args.out.mkdir(parents=True, exist_ok=True)

    def write(name: str, data: list[tuple[str, str]]) -> None:
        with (args.out / name).open("w", encoding="utf-8") as f:
            for q, y in data:
                f.write(json.dumps({"q": q, "y": y}, ensure_ascii=False) + "\n")

    write("val.jsonl", items[:n_val])
    write("train.jsonl", items[n_val:])
    write("test.jsonl", [(norm(q), y if "|" not in y else y.split("|")[0] + "|" + norm(y.split("|", 1)[1])) for q, y in HOLDOUT])
    counts = defaultdict(int)
    for _, y in items:
        for part in y.split("+"):
            counts[part.split("|")[0]] += 1
    print(f"train {len(items) - n_val}, val {n_val}, test {len(HOLDOUT)}")
    print(" ".join(f"{k}:{v}" for k, v in sorted(counts.items())))


if __name__ == "__main__":
    main()
