"""Contact sheets to review captured data quickly: one thumbnail per clip (LMU sessions) or per
image (reference folders), labelled, N per row. Used to fill D:/MDT-dataset/exclude.txt.

Usage:
  python training/tools/contact_sheet.py lmu  D:/MDT-dataset  --out D:/MDT-cache/sheets
  python training/tools/contact_sheet.py refs D:/MDT-refs/commons --out D:/MDT-cache/sheets
"""
import argparse
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw

TW, TH = 320, 180


def sheet(items, title: str, out: Path, cols: int = 6):
    """items: list of (label, image path). Saves one or more JPG pages of up to 48 thumbnails."""
    per_page = cols * 8
    for page in range(0, max(1, len(items)), per_page):
        chunk = items[page:page + per_page]
        rows = (len(chunk) + cols - 1) // cols
        img = Image.new("RGB", (cols * TW, rows * (TH + 18) + 24), (20, 20, 20))
        d = ImageDraw.Draw(img)
        d.text((6, 4), f"{title}  ({page + 1}-{page + len(chunk)} de {len(items)})", fill=(255, 255, 0))
        for i, (label, path) in enumerate(chunk):
            x, y = (i % cols) * TW, 24 + (i // cols) * (TH + 18)
            try:
                t = Image.open(path).convert("RGB")
                t.thumbnail((TW, TH))
                img.paste(t, (x + (TW - t.width) // 2, y))
            except Exception:
                d.text((x + 6, y + TH // 2), "error", fill=(255, 0, 0))
            d.text((x + 4, y + TH + 2), label, fill=(220, 220, 220))
        dst = out / f"{title}_{page // per_page + 1:02d}.jpg"
        img.save(dst, quality=85)
        print(dst)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("kind", choices=["lmu", "refs"])
    ap.add_argument("root")
    ap.add_argument("--out", default="D:/MDT-cache/sheets")
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    root = Path(args.root)

    if args.kind == "lmu":
        for jl in sorted(root.glob("*/frames.jsonl")):
            rows = [json.loads(l) for l in jl.read_text(encoding="utf-8").splitlines() if l.strip()]
            first = {}
            for r in sorted(rows, key=lambda r: (r["clip"], r["idx"])):
                if r.get("status") == "ok" and r.get("file") and r["clip"] not in first:
                    first[r["clip"]] = r
            items = [(f"clip_{c:06d}", jl.parent / r["file"]) for c, r in sorted(first.items())]
            sheet(items, jl.parent.name, out)
    else:
        rows = [json.loads(l) for l in (root / "manifest.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
        items = [(f"{i:03d} {r.get('license', '')[:18]}", root / r["file"]) for i, r in enumerate(rows)]
        sheet(items, root.name, out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
