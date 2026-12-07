"""Extracts reference frames from the user's OWN real-world videos (onboard, trackside...).

Only use footage you recorded yourself or have explicit permission to use; never broadcast
footage and never DLSS 5 output. Every frame is logged in manifest.jsonl (source video,
timestamp, license tag) like the Commons fetcher, so the whole reference set is auditable.

Frames are sampled every --every seconds (default 1.0) to avoid near-duplicates, resized so the
long side is --long-side (default 1600), and near-static frames (pauses, menus) are skipped.

Usage:
  python training/refs/video_frames.py D:/MDT-refs/videos --out D:/MDT-refs/own --license "own"
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

import av
import numpy as np
from PIL import Image

VIDEO_EXT = {".mp4", ".mov", ".mkv", ".avi", ".m4v", ".mts", ".webm", ".ogv", ".ogg", ".mpg", ".mpeg", ".hevc", ".h265", ".h264"}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("inputs", nargs="+", help="video files or folders")
    ap.add_argument("--out", default="D:/MDT-refs/own")
    ap.add_argument("--every", type=float, default=1.0, help="seconds between kept frames")
    ap.add_argument("--long-side", type=int, default=1600)
    ap.add_argument("--min-diff", type=float, default=2.0, help="skip frames whose mean abs diff to the last kept one is below this (0-255)")
    ap.add_argument("--license", default="own", help='license tag for the manifest, e.g. "own", "permission:<who>", "MIT (comma2k19)"')
    ap.add_argument("--video-manifest", help="videos.jsonl from commons_video_fetch.py: per-video license/author/source are copied into each frame record")
    ap.add_argument("--max-frames", type=int, default=0, help="cap frames per video (0 = no cap); long videos then sample evenly")
    ap.add_argument("--assume-fps", type=float, default=20.0, help="fps used when the stream has no timestamps (raw .hevc)")
    args = ap.parse_args()

    videos = []
    for p in map(Path, args.inputs):
        if p.is_dir():
            videos += sorted(q for q in p.rglob("*") if q.suffix.lower() in VIDEO_EXT)
        elif p.suffix.lower() in VIDEO_EXT:
            videos.append(p)
    if not videos:
        print("No se encontraron vídeos", file=sys.stderr)
        return 1

    vmeta = {}
    if args.video_manifest:
        vm = Path(args.video_manifest)
        for l in vm.read_text(encoding="utf-8").splitlines():
            if l.strip():
                r = json.loads(l)
                vmeta[(vm.parent / r["file"]).resolve()] = r
        videos = [v for v in videos if v.resolve() in vmeta]
    out = Path(args.out)
    (out / "img").mkdir(parents=True, exist_ok=True)
    total = 0
    with (out / "manifest.jsonl").open("a", encoding="utf-8") as manifest:
        for vid in videos:
            kept = 0
            next_t = 0.0
            last_small = None
            meta = vmeta.get(vid.resolve(), {})
            every = args.every
            with av.open(str(vid)) as container:
                stream = container.streams.video[0]
                stream.thread_type = "AUTO"
                dur = float(container.duration or 0) / 1e6
                if args.max_frames and dur > 0:
                    every = max(every, dur / args.max_frames)
                for n, frame in enumerate(container.decode(stream)):
                    t = frame.time if frame.time is not None else n / args.assume_fps
                    if t < next_t:
                        continue
                    next_t = t + every
                    img = frame.to_image()  # RGB PIL image
                    rot = getattr(frame, "rotation", 0) or 0  # phone portrait clips carry a display matrix
                    if rot:
                        img = img.rotate(rot, expand=True)
                    scale = args.long_side / max(img.size)
                    if scale < 1.0:
                        img = img.resize((round(img.width * scale), round(img.height * scale)), Image.LANCZOS)
                    small = np.asarray(img.resize((64, 36)), dtype=np.float32)
                    if last_small is not None and np.abs(small - last_small).mean() < args.min_diff:
                        continue
                    last_small = small
                    sha = hashlib.sha256(img.tobytes()).hexdigest()
                    name = f"{sha[:16]}.jpg"
                    img.save(out / "img" / name, quality=95)
                    rec = {
                        "file": f"img/{name}",
                        "sha256": sha,
                        "license": meta.get("license", args.license),
                        "source": meta.get("source", str(vid.resolve())),
                        "time_s": round(float(t), 3),
                        "size": [img.width, img.height],
                    }
                    for k in ("license_url", "author", "credit", "title"):
                        if k in meta:
                            rec[k] = meta[k]
                    manifest.write(json.dumps(rec, ensure_ascii=False) + "\n")
                    kept += 1
            print(f"{vid.name}: {kept} frames")
            total += kept
    print(f"OK: {total} frames en {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
