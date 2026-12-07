"""Downloads real-world racing photos through the Openverse API (openverse.org), which indexes
openly licensed images (mostly Flickr). Same rules as commons_fetch.py:

- Only CC0, Public Domain Mark and CC BY (any version) are requested and re-checked per result;
  BY-SA / NC / ND are never kept.
- Every kept image goes to manifest.jsonl with creator, license, license URL and the original
  page, for attribution in the app credits.
- Real photographs only: never DLSS 5 output, never broadcast footage.

Usage:
  python training/refs/openverse_fetch.py --out D:/MDT-refs/openverse --max 800
"""
import argparse
import hashlib
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://api.openverse.org/v1/images/"
UA = "MDT-HUD-refs-fetch/0.1 (dataset tool; python-urllib)"
OK_LICENSES = {"cc0", "pdm", "by"}

DEFAULT_QUERIES = [
    "le mans race car", "24 hours of le mans", "spa francorchamps", "endurance racing",
    "sports car racing", "hypercar race", "lmp2 race", "gt3 race car", "gte race car",
    "racing circuit", "race track", "motorsport track", "monza circuit", "sebring race",
    "nurburgring race", "silverstone race", "imola race", "fuji speedway", "bahrain circuit",
    "onboard race car", "pit lane race", "race car rain", "racing car kerb",
]


def fetch(url: str, timeout: int = 90, tries: int = 6) -> bytes:
    delay = 3.0
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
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


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="D:/MDT-refs/openverse")
    ap.add_argument("--query", action="append", help="search term (repeatable); default: racing list")
    ap.add_argument("--max", type=int, default=800)
    ap.add_argument("--pages", type=int, default=5, help="result pages per query (20 results each, anonymous limit)")
    ap.add_argument("--min-side", type=int, default=432, help="skip images whose short side is smaller (training uses 432)")
    args = ap.parse_args()

    out = Path(args.out)
    (out / "img").mkdir(parents=True, exist_ok=True)
    manifest_path = out / "manifest.jsonl"
    have_ids, have_sha = set(), set()
    if manifest_path.exists():
        for line in manifest_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                r = json.loads(line)
                have_ids.add(r["openverse_id"])
                have_sha.add(r["sha256"])

    kept, skipped = len(have_ids), 0
    with manifest_path.open("a", encoding="utf-8") as manifest:
        for q in args.query or DEFAULT_QUERIES:
            for page in range(1, args.pages + 1):
                if kept >= args.max:
                    break
                params = {"q": q, "license": ",".join(sorted(OK_LICENSES)), "page_size": "20", "page": str(page),
                          "mature": "false"}
                try:
                    data = json.loads(fetch(API + "?" + urllib.parse.urlencode(params)))
                except Exception as e:
                    print(f"  [{q} p{page}] error API: {e}", file=sys.stderr)
                    break
                results = data.get("results", [])
                if not results:
                    break
                for r in results:
                    if kept >= args.max:
                        break
                    # Wikimedia results are covered by commons_fetch.py, and upload.wikimedia.org answers
                    # 429 to full-size downloads, which stalled this fetcher (2026-12-04).
                    if r.get("source") == "wikimedia" or "upload.wikimedia.org" in (r.get("url") or ""):
                        skipped += 1
                        continue
                    lic = (r.get("license") or "").lower()
                    if lic not in OK_LICENSES or r.get("id") in have_ids:
                        skipped += 1
                        continue
                    w, h = r.get("width") or 0, r.get("height") or 0
                    if w and h and min(w, h) < args.min_side:
                        skipped += 1
                        continue
                    try:
                        blob = fetch(r["url"], timeout=60, tries=2)  # fail fast on a bad image host
                    except Exception:
                        skipped += 1
                        continue
                    sha = hashlib.sha256(blob).hexdigest()
                    if sha in have_sha or len(blob) < 20_000:
                        skipped += 1
                        continue
                    name = f"{sha[:16]}.jpg"
                    (out / "img" / name).write_bytes(blob)
                    rec = {
                        "openverse_id": r["id"],
                        "file": f"img/{name}",
                        "sha256": sha,
                        "license": f"{lic} {r.get('license_version') or ''}".strip(),
                        "license_url": r.get("license_url", ""),
                        "author": r.get("creator", ""),
                        "author_url": r.get("creator_url", ""),
                        "title": r.get("title", ""),
                        "source": r.get("foreign_landing_url", ""),
                        "provider": r.get("source", ""),
                        "attribution": r.get("attribution", ""),
                        "query": q,
                    }
                    manifest.write(json.dumps(rec, ensure_ascii=False) + "\n")
                    manifest.flush()
                    have_ids.add(r["id"])
                    have_sha.add(sha)
                    kept += 1
                    time.sleep(0.5)
                time.sleep(3.5)  # anonymous API rate limit
            print(f"[{q}] total guardadas: {kept}")
            if kept >= args.max:
                break
    print(f"OK: {kept} imágenes | descartadas: {skipped} | manifiesto: {manifest_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
