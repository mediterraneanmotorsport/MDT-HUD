"""Downloads real-world VIDEOS (onboard, dashcam, trackside) from Wikimedia Commons.

Same license policy as commons_fetch.py: only CC0, public domain and CC BY are kept (no SA, NC,
ND); every video is logged in videos.jsonl with author, license and source for the app credits.
Frames are then extracted with video_frames.py --video-manifest, which carries the per-video
license into the frame manifest that train_look.py reads.

Usage:
  python training/refs/commons_video_fetch.py --out D:/MDT-refs/commons_video --max 60
"""
import argparse
import hashlib
import json
import re
import sys
import time
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from commons_fetch import api, fetch, license_ok, strip_html, category_files  # noqa: E402

QUERIES = [
    "onboard", "on-board camera", "onboard lap", "in-car camera race", "dashcam", "dash cam",
    "race car", "racing circuit", "track day", "touring car race", "sports car race",
    "endurance race", "hillclimb", "rally onboard", "driving highway", "driving road",
]
# Relevance: title/description must mention driving or motorsport, and not space/ships/trains.
RELEVANT = re.compile(r"(\bcars?\b|racing|\brace\b|circuit|raceway|speedway|motorsport|rally|dash ?cam|\bdriv(e|ing|er view)\b|"
                      r"\bpov\b|highway|motorway|freeway|autobahn|autopista|carretera|\blap\b|track ?day|formula|"
                      r"\bf1\b|kart|n(ue|ü)rburgring|le mans|hill ?climb|\bghd\b|touring|onboard|on-board|in-car)", re.I)
IRRELEVANT = re.compile(r"(\biss\b|space ?station|spacex|rover|nasa|\btrain\b|railway|tram|\bship\b|hmas|navy|ferry|aircraft|"
                        r"wikimania|wikipedia|bookmobile|bibliob|animation|render|simulat|video ?game|gameplay|"
                        r"assetto|gran turismo|forza|iracing|rfactor|police|body-?cam|shoot|deputy|detainment|robs|"
                        r"chase|glaucoma|google assistant|entrevista|interview|salon|shorts|safe driving tips|anti-dui|"
                        r"grasbaan|motorsnelheid|motorterrein|motorraces|tt races|motorcycle|enduro|drag)", re.I)

CATEGORIES = ["Videos of motorsports", "Onboard camera videos", "Dashcam videos", "Videos of driving"]


def search_titles(query: str, limit: int):
    cont = {}
    got = 0
    while got < limit:
        data = api({"action": "query", "list": "search", "srnamespace": "6", "srlimit": "50",
                    "srsearch": f"{query} filetype:video", **cont})
        hits = data.get("query", {}).get("search", [])
        for h in hits:
            yield h["title"]
        got += len(hits)
        if "continue" not in data or not hits:
            break
        cont = data["continue"]
        time.sleep(0.3)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="D:/MDT-refs/commons_video")
    ap.add_argument("--max", type=int, default=60, help="max videos to keep")
    ap.add_argument("--min-height", type=int, default=480)
    ap.add_argument("--min-seconds", type=float, default=10.0)
    ap.add_argument("--max-mb", type=float, default=600.0)
    ap.add_argument("--per-query", type=int, default=150)
    ap.add_argument("--titles", help="file with one File: title per line (hand-curated list); skips the search")
    ap.add_argument("--transcode", default="720p", help="download Commons' transcoded WebM at this height (much smaller; '' = original)")
    ap.add_argument("--list-only", action="store_true", help="print candidates, download nothing")
    args = ap.parse_args()

    out = Path(args.out)
    (out / "videos").mkdir(parents=True, exist_ok=True)
    man_path = out / "videos.jsonl"
    have = set()
    if man_path.exists():
        have = {json.loads(l)["title"] for l in man_path.read_text(encoding="utf-8").splitlines() if l.strip()}

    titles, seen = [], set()
    if args.titles:
        titles = [(l.strip(), "curated") for l in Path(args.titles).read_text(encoding="utf-8").splitlines()
                  if l.strip().startswith("File:")]
        seen = {t for t, _ in titles}
    for q in ([] if args.titles else QUERIES):
        for t in search_titles(q, args.per_query):
            if t not in seen:
                seen.add(t); titles.append((t, f"search:{q}"))
    seen_cats: set = set()
    for c in ([] if args.titles else CATEGORIES):
        try:
            for t in category_files(c, 1, seen_cats):
                if t not in seen and re.search(r"\.(webm|ogv|ogg|mpg|mpeg)$", t, re.I):
                    seen.add(t); titles.append((t, f"category:{c}"))
        except Exception as e:
            print("  categoría", c, e, file=sys.stderr)
    titles = [(t, src) for t, src in titles if t not in have]
    print(f"candidatos: {len(titles)}")

    kept, bad_lic, other = len(have), 0, 0
    with man_path.open("a", encoding="utf-8") as man:
        for i in range(0, len(titles), 40):
            if kept >= args.max:
                break
            chunk = titles[i:i + 40]
            origin = dict(chunk)
            data = api({"action": "query", "titles": "|".join(t for t, _ in chunk), "prop": "imageinfo",
                        "iiprop": "url|extmetadata|mime|size"})
            for page in data.get("query", {}).get("pages", []):
                if kept >= args.max:
                    break
                ii = (page.get("imageinfo") or [None])[0]
                if not ii or not ii.get("mime", "").startswith(("video/", "application/ogg")):
                    other += 1; continue
                meta = ii.get("extmetadata", {})
                text = page["title"] + " " + strip_html(meta.get("ImageDescription", {}).get("value", "")) + " " +                     strip_html(meta.get("Categories", {}).get("value", ""))
                if not RELEVANT.search(text) or IRRELEVANT.search(text):
                    other += 1; continue
                lic = strip_html(meta.get("LicenseShortName", {}).get("value", ""))
                if not license_ok(lic, False):
                    bad_lic += 1; continue
                h, dur, size = ii.get("height", 0), float(ii.get("duration") or 0), ii.get("size", 0)
                if h < args.min_height or h > ii.get("width", 0) or dur < args.min_seconds or size > args.max_mb * 1e6:
                    other += 1; continue
                rec = {
                    "title": page["title"], "license": lic,
                    "license_url": meta.get("LicenseUrl", {}).get("value", ""),
                    "author": strip_html(meta.get("Artist", {}).get("value", "")),
                    "credit": strip_html(meta.get("Credit", {}).get("value", "")),
                    "source": ii.get("descriptionurl", ""), "found_by": origin.get(page["title"], ""),
                    "size": [ii.get("width"), h], "duration_s": dur,
                    "description": strip_html(meta.get("ImageDescription", {}).get("value", ""))[:300],
                }
                if args.list_only:
                    print(f"{lic:12s} {ii.get('width')}x{h} {dur:6.0f}s  {page['title']}")
                    kept += 1; continue
                blob = None
                if args.transcode and h > int(args.transcode.rstrip("p")):
                    # upload.wikimedia.org/wikipedia/commons/a/ab/X.webm -> .../transcoded/a/ab/X.webm/X.webm.720p.vp9.webm
                    u = ii["url"]
                    i = u.index("/wikipedia/commons/") + len("/wikipedia/commons/")
                    name = u.rsplit("/", 1)[1]
                    tu = f"{u[:i]}transcoded/{u[i:]}/{name}.{args.transcode}.vp9.webm"
                    try:
                        blob = fetch(tu, timeout=600, tries=2)
                        rec["transcode"] = args.transcode
                    except Exception:
                        blob = None
                if blob is None:
                    try:
                        blob = fetch(ii["url"], timeout=600)
                    except Exception as e:
                        print("  error", page["title"], e, file=sys.stderr); other += 1; continue
                sha = hashlib.sha256(blob).hexdigest()
                ext = ".webm" if rec.get("transcode") else (Path(urllib.parse.urlparse(ii["url"]).path).suffix.lower() or ".webm")
                name = f"{sha[:16]}{ext}"
                (out / "videos" / name).write_bytes(blob)
                rec.update({"file": f"videos/{name}", "sha256": sha})
                man.write(json.dumps(rec, ensure_ascii=False) + "\n"); man.flush()
                kept += 1
                print(f"[{kept}] {lic} {ii.get('width')}x{h} {dur:.0f}s {page['title']}")
                time.sleep(1.0)
    print(f"OK: {kept} vídeos | descartados por licencia: {bad_lic} | otros: {other}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
