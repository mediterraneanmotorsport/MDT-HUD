"""Downloads real-world reference photos from Wikimedia Commons for the realism ("look") model.

Only files whose per-file license allows use in a distributed app are kept:
CC0, public domain and CC BY (any version). CC BY-SA is excluded by default (ShareAlike on
trained weights is unclear); NC/ND are always excluded. Every kept image is logged in
manifest.jsonl with author, license and source URL, for attribution in the app credits.

Never used for DLSS outputs: these are real photographs only.

Usage:
  python training/refs/commons_fetch.py --out D:/MDT-refs/commons --max 300
  python training/refs/commons_fetch.py --category "Circuit de Spa-Francorchamps" --max 100
"""
import argparse
import hashlib
import json
import re
import sys
import time
import urllib.parse
import urllib.error
import urllib.request
from pathlib import Path

API = "https://commons.wikimedia.org/w/api.php"
# Generic client name (no personal contact data), per Wikimedia's User-Agent policy format.
UA = "MDT-HUD-refs-fetch/0.1 (dataset tool; python-urllib)"

DEFAULT_CATEGORIES = [
    "24 Hours of Le Mans",
    "Circuit de Spa-Francorchamps",
    "Autodromo Nazionale Monza",
    "Bahrain International Circuit",
    "Sebring International Raceway",
    "Fuji Speedway",
    "FIA World Endurance Championship",
    "Le Mans Prototypes",
    "Sports car racing",
]

ALLOWED = re.compile(r"^(cc0|cc[- ]zero|public domain|pd|cc[- ]by \d(\.\d)?|cc[- ]by \d\.\d [a-z]+|cc by)$", re.I)
EXCLUDED = re.compile(r"(-sa|by-sa| sa |nc|nd|fair use|gfdl|all rights reserved)", re.I)


def fetch(url: str, timeout: int = 120, tries: int = 6) -> bytes:
    """GET with polite retries: honours Retry-After on 429/503, else exponential backoff."""
    delay = 2.0
    for attempt in range(tries):
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 502, 503, 504) or attempt == tries - 1:
                raise
            wait = float(e.headers.get("Retry-After") or delay)
        except (urllib.error.URLError, TimeoutError):
            if attempt == tries - 1:
                raise
            wait = delay
        time.sleep(min(wait, 120.0))
        delay *= 2
    raise RuntimeError("unreachable")


def api(params: dict) -> dict:
    params = {**params, "format": "json", "formatversion": "2"}
    return json.loads(fetch(API + "?" + urllib.parse.urlencode(params), timeout=60))


def license_ok(short: str, allow_sa: bool) -> bool:
    s = (short or "").strip()
    if not s:
        return False
    if allow_sa and re.match(r"^cc[- ]by-sa \d(\.\d)?", s, re.I):
        return True
    return bool(ALLOWED.match(s)) and not EXCLUDED.search(s)


def strip_html(s: str) -> str:
    return re.sub(r"<[^>]+>", "", s or "").strip()


def category_files(category: str, depth: int, seen_cats: set):
    """Yields File: titles in a category, recursing into subcategories up to `depth`."""
    cat = category if category.startswith("Category:") else f"Category:{category}"
    if cat in seen_cats:
        return
    seen_cats.add(cat)
    cont = {}
    while True:
        data = api({"action": "query", "list": "categorymembers", "cmtitle": cat, "cmlimit": "200",
                    "cmtype": "file|subcat", **cont})
        for m in data.get("query", {}).get("categorymembers", []):
            if m["ns"] == 6:
                yield m["title"]
            elif m["ns"] == 14 and depth > 0:
                yield from category_files(m["title"], depth - 1, seen_cats)
        if "continue" not in data:
            break
        cont = data["continue"]
        time.sleep(0.2)


# Wikimedia serves only these thumbnail widths without heavy rate limiting (https://w.wiki/GHai);
# a non-standard width (1600 before 2026-12-05) got HTTP 429 on most files.
THUMB_STEPS = (250, 330, 500, 960, 1280, 1920)


def standard_width(w: int) -> int:
    return min(THUMB_STEPS, key=lambda s: (abs(s - w), -s))


def file_infos(titles: list, width: int) -> list:
    data = api({"action": "query", "titles": "|".join(titles), "prop": "imageinfo",
                "iiprop": "url|extmetadata|mime|size", "iiurlwidth": str(width)})
    return data.get("query", {}).get("pages", [])


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="D:/MDT-refs/commons")
    ap.add_argument("--category", action="append", help="Commons category (repeatable); default: racing list")
    ap.add_argument("--depth", type=int, default=1, help="subcategory recursion depth")
    ap.add_argument("--max", type=int, default=300, help="max images to keep in total")
    ap.add_argument("--width", type=int, default=1280, help="download width (Commons thumbnail; snapped to a standard step)")
    ap.add_argument("--min-width", type=int, default=1200, help="skip originals narrower than this")
    ap.add_argument("--allow-sa", action="store_true", help="also accept CC BY-SA (off by default)")
    args = ap.parse_args()
    if hasattr(args, "width"):
        args.width = standard_width(args.width)

    out = Path(args.out)
    (out / "img").mkdir(parents=True, exist_ok=True)
    manifest_path = out / "manifest.jsonl"
    have = set()
    if manifest_path.exists():
        for line in manifest_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                have.add(json.loads(line)["title"])

    kept, skipped_license, skipped_other = len(have), 0, 0
    seen_cats: set = set()
    with manifest_path.open("a", encoding="utf-8") as manifest:
        for category in args.category or DEFAULT_CATEGORIES:
            titles = [t for t in category_files(category, args.depth, seen_cats) if t not in have]
            titles = [t for t in titles if re.search(r"\.(jpe?g|png|webp|tiff?)$", t, re.I)]
            for i in range(0, len(titles), 40):
                if kept >= args.max:
                    break
                for page in file_infos(titles[i:i + 40], args.width):
                    if kept >= args.max:
                        break
                    ii = (page.get("imageinfo") or [None])[0]
                    if not ii or not ii.get("mime", "").startswith("image/"):
                        skipped_other += 1
                        continue
                    meta = ii.get("extmetadata", {})
                    lic = strip_html(meta.get("LicenseShortName", {}).get("value", ""))
                    if not license_ok(lic, args.allow_sa):
                        skipped_license += 1
                        continue
                    if ii.get("width", 0) < args.min_width:
                        skipped_other += 1
                        continue
                    src = ii.get("thumburl") or ii["url"]
                    try:
                        blob = fetch(src)
                    except Exception as e:  # gave up after retries: skip this file
                        print("  error", page["title"], e, file=sys.stderr)
                        skipped_other += 1
                        continue
                    sha = hashlib.sha256(blob).hexdigest()
                    ext = Path(urllib.parse.urlparse(src).path).suffix.lower() or ".jpg"
                    name = f"{sha[:16]}{ext}"
                    (out / "img" / name).write_bytes(blob)
                    rec = {
                        "title": page["title"],
                        "file": f"img/{name}",
                        "sha256": sha,
                        "license": lic,
                        "license_url": meta.get("LicenseUrl", {}).get("value", ""),
                        "author": strip_html(meta.get("Artist", {}).get("value", "")),
                        "credit": strip_html(meta.get("Credit", {}).get("value", "")),
                        "source": ii.get("descriptionurl", ""),
                        "category": category,
                        "orig_size": [ii.get("width"), ii.get("height")],
                    }
                    manifest.write(json.dumps(rec, ensure_ascii=False) + "\n")
                    manifest.flush()
                    have.add(page["title"])
                    kept += 1
                    time.sleep(1.0)  # polite pace for upload.wikimedia.org
            print(f"[{category}] guardadas en total: {kept}")
            if kept >= args.max:
                break
    print(f"OK: {kept} imágenes | descartadas por licencia: {skipped_license} | otras: {skipped_other}")
    print(f"Manifiesto: {manifest_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
