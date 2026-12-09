"""Keeps only the teacher paraphrases whose meaning did not drift: the teacher classifies each one
against the whole catalogue (blind to the intended label) and the phrase stays if both agree.

    python -I verify.py --url http://127.0.0.1:18435 --inp data/paraphrases.jsonl --out data/paraphrases_ok.jsonl
"""

import argparse
import json
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from catalog import INTENTS  # noqa: E402

MENU = "\n".join(f"{k}: {desc}" for k, (desc, _) in INTENTS.items())
SYSTEM = f"""Clasificas lo que un piloto pregunta a su ingeniero por radio en una carrera de resistencia.
Categorías (id: significado):
{MENU}
Responde SOLO con el id de la categoría que mejor encaja, sin nada más. Si nombra a un piloto, marca o dorsal concreto, es rival."""


def classify(url: str, q: str) -> str:
    body = json.dumps({
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": q.replace("{rival}", "el Ferrari 51")}],
        "temperature": 0,
        "max_tokens": 12,
        "cache_prompt": True,
    }).encode()
    req = urllib.request.Request(f"{url}/v1/chat/completions", data=body, headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)["choices"][0]["message"]["content"].strip().split()[0].strip(".,:")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:18435")
    ap.add_argument("--inp", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    rows = [json.loads(l) for l in args.inp.read_text(encoding="utf-8").splitlines() if l.strip()]
    kept = dropped = 0
    with args.out.open("w", encoding="utf-8") as f, (args.out.parent / "paraphrases_dropped.jsonl").open("w", encoding="utf-8") as d:
        for i, row in enumerate(rows):
            got = classify(args.url, row["q"])
            if got == row["intent"]:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
                kept += 1
            else:
                d.write(json.dumps({**row, "teacher": got}, ensure_ascii=False) + "\n")
                dropped += 1
            if (i + 1) % 200 == 0:
                print(f"{i + 1}/{len(rows)} kept {kept} dropped {dropped}", flush=True)
    print(f"kept {kept}, dropped {dropped}")


if __name__ == "__main__":
    main()
