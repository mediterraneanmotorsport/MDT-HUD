"""Writes more natural ways of asking each intent with a local teacher model (Qwen3-4B-Instruct-2507,
Apache-2.0) served by llama.cpp's llama-server (OpenAI API on --url).

    python -I paraphrase.py --url http://127.0.0.1:18431 --out data/paraphrases.jsonl [--per 10]

Each seed phrase of catalog.py is rewritten `--per` times in colloquial Spanish (Spain), short,
as said on a race radio. Output lines: {"intent": id, "seed": phrase, "q": paraphrase}.
Rival seeds keep the {rival} placeholder.
"""

import argparse
import json
import re
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog import INTENTS  # noqa: E402

PROMPT = """Eres un piloto de carreras de resistencia hablando por la radio con su ingeniero, en español de España.
Te doy una pregunta que el piloto quiere hacer y lo que significa. Escribe {n} formas DISTINTAS en que un piloto diría esa misma pregunta en plena carrera: coloquiales, cortas (3 a 12 palabras), algunas incompletas o con muletillas, con vocabulario variado (gomas/ruedas/neumáticos, boxes/pit/parar, etc.).
No cambies lo que se pregunta. {extra}Escribe solo las frases, una por línea, sin numerar, sin comillas.

Significado: {meaning}
Pregunta: {seed}"""


def chat(url: str, prompt: str, temperature: float) -> str:
    body = json.dumps({
        "messages": [{"role": "user", "content": prompt}],
        "temperature": temperature,
        "top_p": 0.95,
        "max_tokens": 400,
    }).encode()
    req = urllib.request.Request(f"{url}/v1/chat/completions", data=body, headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)["choices"][0]["message"]["content"]


def clean(line: str) -> str:
    line = re.sub(r"^\s*(\d+[.)-]|[-*•])\s*", "", line).strip().strip('"«»“”')
    return line


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:18431")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--per", type=int, default=10)
    ap.add_argument("--temperature", type=float, default=0.9)
    ap.add_argument("--skip-from", type=Path, help="earlier paraphrases: their seeds are not done again")
    ap.add_argument("--intents", default="", help="comma list: only these intents (another pass on thin ones)")
    args = ap.parse_args()
    done: set[tuple[str, str]] = set()
    if args.skip_from and args.skip_from.exists():
        for l in args.skip_from.read_text(encoding="utf-8").splitlines():
            if l.strip():
                r = json.loads(l)
                done.add((r["intent"], r["seed"]))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    total = 0
    with args.out.open("w", encoding="utf-8") as f:
        only = {i for i in args.intents.split(",") if i}
        for intent, (meaning, seeds) in INTENTS.items():
            if only and intent not in only:
                continue
            extra = "Mantén exactamente el texto {rival} donde se nombra al rival. " if intent == "rival" else ""
            if intent == "unknown":
                extra = "Son preguntas que no tienen nada que ver con datos de la carrera en curso. "
            for seed in seeds:
                if (intent, seed) in done:
                    continue
                text = chat(args.url, PROMPT.format(n=args.per, meaning=meaning, seed=seed, extra=extra), args.temperature)
                seen = set()
                for raw in text.splitlines():
                    q = clean(raw)
                    if not q or len(q) > 90 or q.lower() in seen:
                        continue
                    if intent == "rival" and "{rival}" not in q:
                        continue
                    seen.add(q.lower())
                    f.write(json.dumps({"intent": intent, "seed": seed, "q": q}, ensure_ascii=False) + "\n")
                    total += 1
            print(f"{intent}: {total}", flush=True)
    print(f"total {total}")


if __name__ == "__main__":
    main()
