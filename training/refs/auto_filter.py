"""Automatic first pass over a reference folder: flags images that would teach a wrong "look"
and appends them to <folder>/exclude.txt (read by train_look.py). Review stays manual on top.

Flags: black & white / sepia (low colour saturation), tiny images, extreme aspect ratios
(panoramas, stereo cards), near-duplicates (same 16x9 thumbnail).

Usage: python training/refs/auto_filter.py D:/MDT-refs/openverse
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def main() -> int:
    root = Path(sys.argv[1])
    rows = [json.loads(l) for l in (root / "manifest.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    ex_path = root / "exclude.txt"
    already = set()
    if ex_path.exists():
        already = {l.split("#", 1)[0].strip() for l in ex_path.read_text(encoding="utf-8-sig").splitlines()}
    seen, flagged = {}, []
    for r in rows:
        f = r["file"]
        if f in already:
            continue
        try:
            im = Image.open(root / f).convert("RGB")
        except Exception:
            flagged.append((f, "no se puede abrir"))
            continue
        w, h = im.size
        if min(w, h) < 432:
            flagged.append((f, f"pequena {w}x{h}"))
            continue
        if max(w, h) / min(w, h) > 2.4:
            flagged.append((f, f"proporcion extrema {w}x{h}"))
            continue
        hsv = np.asarray(im.resize((128, 72)).convert("HSV"), dtype=np.float32)
        sat = hsv[..., 1].mean() / 255.0
        if sat < 0.08:
            flagged.append((f, f"blanco y negro / sepia (sat {sat:.2f})"))
            continue
        key = np.asarray(im.resize((16, 9)).convert("L"), dtype=np.int16)
        dup = next((g for g, k in seen.items() if np.abs(k - key).mean() < 4), None)
        if dup:
            flagged.append((f, f"casi duplicada de {dup}"))
            continue
        seen[f] = key
    with ex_path.open("a", encoding="utf-8") as out:
        for f, why in flagged:
            out.write(f"{f}  # auto: {why}\n")
    print(f"{len(flagged)} marcadas de {len(rows)} -> {ex_path}")
    for f, why in flagged[:15]:
        print("  ", f, why)
    return 0


if __name__ == "__main__":
    sys.exit(main())
