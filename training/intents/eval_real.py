"""Runs the real-phrase exam (real_phrases.py) on a MDT IA GGUF, the way the app asks it
(src-tauri/src/llm_local.rs: same prompt, grammar and confidence), on the CPU.

    py -3 -I eval_real.py --model "%APPDATA%/MDT-HUD/LLM/models/mdt-ia-intents-2.gguf"

Starts its own llama-server on --port (not the app's 18431) and stops it at the end.
Three outcomes per phrase: right, asked again (confidence under 0.6 or "unknown") and WRONG
(answered something else with confidence: the one that hurts on the radio).
"""

import argparse
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ficha import ficha  # noqa: E402
from real_phrases import FOLLOW_UPS, REAL  # noqa: E402

MIN_CONFIDENCE = 0.6  # INTENT_MIN_CONFIDENCE in src/lib/aiEngineer.svelte.ts
PROMPT = "<|im_start|>user\n{q}<|im_end|>\n<|im_start|>assistant\n"
ROOT = Path(__file__).resolve().parents[2]


def intents() -> list[str]:
    src = (ROOT / "src-tauri/src/llm_local.rs").read_text(encoding="utf-8")
    block = src.split("pub const INTENTS: &[&str] = &[", 1)[1].split("];", 1)[0]
    return re.findall(r'"([a-z_]+)"', block)


def grammar(ids: list[str]) -> str:
    items = " | ".join(f'"{i}"' for i in ids if i != "rival")
    return f'root ::= item ("+" item)?\nitem ::= {items} | "rival|" name\nname ::= [a-z0-9 ]{{1,40}}\n'


def clean(q: str) -> str:
    """What the app sends: lower case, no accents, letters and digits only."""
    q = unicodedata.normalize("NFD", q.lower())
    q = "".join(c for c in q if unicodedata.category(c) != "Mn")
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9ñ ]+", " ", q)).strip()


def classify(url: str, q: str, gram: str) -> tuple[str, float]:
    body = json.dumps({
        "prompt": PROMPT.replace("{q}", q),  # already cleaned (and on its card with --context)
        "n_predict": 24,
        "temperature": 0,
        "grammar": gram,
        "n_probs": 1,
        "cache_prompt": True,
    }).encode()
    req = urllib.request.Request(f"{url}/completion", data=body, headers={"content-type": "application/json"})
    v = json.loads(urllib.request.urlopen(req, timeout=30).read())
    conf = 1.0
    for t in v.get("completion_probabilities") or []:
        p = t.get("prob")
        if p is None and t.get("logprob") is not None:
            import math
            p = math.exp(t["logprob"])
        if p is not None:
            conf = min(conf, p)
    return v.get("content", "").strip(), conf


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # -I ignores PYTHONIOENCODING; accents and arrows in the report
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--server", default=os.path.expandvars("%APPDATA%/MDT-HUD/LLM/bin/llama-server.exe"))
    ap.add_argument("--port", type=int, default=18446)
    ap.add_argument("--context", action="store_true", help="round 6 on: phrases on the conversation card")
    args = ap.parse_args()

    url = f"http://127.0.0.1:{args.port}"
    proc = subprocess.Popen(
        [args.server, "-m", args.model, "--host", "127.0.0.1", "--port", str(args.port),
         "-c", "512", "--parallel", "1", "--no-webui", "-ngl", "0", "-t", "4"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(120):
            try:
                urllib.request.urlopen(f"{url}/health", timeout=1)
                break
            except Exception:
                time.sleep(0.5)
        gram = grammar(intents())
        # With --context (round 6 on) every phrase goes on a conversation card, as the app sends it:
        # an empty race card for the loose phrases, the previous topic for the follow-ups.
        wrap = (lambda q, topics: ficha("carrera", topics, None, clean(q))) if args.context else (lambda q, topics: clean(q))
        score = {"bien": 0, "repite": 0, "MAL": 0}

        def check(text: str, gold: str, shown: str) -> None:
            label, conf = classify(url, text, gram)
            said = label if conf >= MIN_CONFIDENCE else "-"
            res = "bien" if said == gold else "repite" if said in ("-", "unknown") else "MAL"
            score[res] += 1
            print(f"{res:<12} {gold:<14} {label + f' {conf:.0%}':<22} {shown}")

        print(f"{'resultado':<12} {'esperado':<14} {'entendido':<22} frase")
        for q, gold in REAL:
            check(wrap(q, []), gold, q)
        n = len(REAL)
        if args.context:
            print("\nSeguimientos (con la ficha de la conversación):")
            for prev, topic, q, gold in FOLLOW_UPS:
                check(wrap(q, [(topic, "piloto", 10)]), gold, f"«{prev}» → «{q}»")
            n += len(FOLLOW_UPS)
        else:
            print("\nSeguimientos (sin ficha: no puntúan, el modelo solo ve la frase):")
            for prev, _, q, gold in FOLLOW_UPS:
                label, conf = classify(url, clean(q), gram)
                print(f"  «{prev}» → «{q}»: esperado {gold}, entiende {label} {conf:.0%}")
        print(f"\nBien {score['bien']}/{n} ({score['bien'] / n:.0%}) · pide repetir {score['repite']} · MAL (contesta otra cosa) {score['MAL']}")
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__ == "__main__":
    main()
