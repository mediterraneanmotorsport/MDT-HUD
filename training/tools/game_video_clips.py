"""Turns a Le Mans Ultimate gameplay recording (AMD/Game Bar/OBS .mp4, no MDT FX active) into a
training session in the LMU dataset format, the same one the app's capture writes:

  D:/MDT-dataset/<session>/clip_000001/f00.png ... f04.png   consecutive video frames
  D:/MDT-dataset/<session>/frames.jsonl                     one row per frame, status "ok"

train_look.py pairs frame idx with idx+2 of the same clip (33 ms apart at 60 fps), so every clip
holds a few consecutive frames; clips are taken every --every seconds across the video.

ONLY game footage recorded by the user with every MDT effect OFF (Realismo IA, FX, LUT): the model
must learn from the game's own image. Never broadcast/onboard recordings of third parties, never
DLSS 5 output. Real-world references go to D:/MDT-refs instead (training/refs/video_frames.py).

Usage (repo root):
  training\\.venv\\Scripts\\python.exe training\\tools\\game_video_clips.py "D:/MDT-dataset-videos/x.mp4"
      --session video_imola_ext --track "Imola" --view exterior
Then review the contact sheet it prints and add menus/loading/replay-UI clips to exclude.txt.
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path


def probe(video: Path) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height,r_frame_rate,codec_name:format=duration", "-of", "json", str(video)],
        capture_output=True, text=True, check=True).stdout
    j = json.loads(out)
    s = j["streams"][0]
    num, den = s["r_frame_rate"].split("/")
    return {"w": s["width"], "h": s["height"], "fps": float(num) / float(den),
            "codec": s["codec_name"], "dur": float(j["format"]["duration"])}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("--session", required=True, help="folder name inside the dataset, e.g. video_imola_ext")
    ap.add_argument("--dataset", default="D:/MDT-dataset")
    ap.add_argument("--every", type=float, default=2.0, help="seconds between clip starts")
    ap.add_argument("--frames", type=int, default=5, help="consecutive frames per clip")
    ap.add_argument("--skip", type=float, default=1.0, help="seconds skipped at start and end (fades, UI)")
    ap.add_argument("--track", default=None)
    ap.add_argument("--view", default=None, help="exterior / cockpit / replay ...")
    ap.add_argument("--raining", type=float, default=0.0)
    ap.add_argument("--crop", default=None, help='w:h:x:y of the game picture, e.g. "1904:1072:328:184": cut black side '
                    'bars (game at 4:3) and keep 16:9, since training resizes every frame to 768x432 (no stretching). '
                    'Find the bars with: ffmpeg -i x.mp4 -t 20 -vf fps=1,cropdetect -f null -')
    args = ap.parse_args()

    video = Path(args.video)
    info = probe(video)
    if args.crop:
        cw, ch, _, _ = map(int, args.crop.split(":"))
        if abs(cw / ch - 16 / 9) > 0.02:
            print(f"--crop {args.crop} no es 16:9 ({cw / ch:.3f}); el entrenamiento lo estiraría")
            return 1
        info["w"], info["h"] = cw, ch
    sess = Path(args.dataset) / f"native_{info['w']}x{info['h']}_{args.session}"
    if (sess / "frames.jsonl").exists():
        print(f"{sess} ya existe: bórralo o usa otro --session")
        return 1
    sess.mkdir(parents=True, exist_ok=True)
    rows, clip, t = [], 0, args.skip
    while t + args.frames / info["fps"] < info["dur"] - args.skip:
        clip += 1
        cdir = sess / f"clip_{clip:06d}"
        cdir.mkdir(exist_ok=True)
        # -ss before -i seeks to the nearest keyframe and decodes forward: exact frames, fast.
        vf = ["-vf", f"crop={args.crop}"] if args.crop else []
        subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-i", str(video), *vf, "-frames:v", str(args.frames),
                        "-start_number", "0", str(cdir / "f%02d.png")], check=True)
        got = sorted(cdir.glob("f*.png"))
        for i, f in enumerate(got):
            rows.append({"clip": clip, "idx": i, "file": f"clip_{clip:06d}/{f.name}", "status": "ok",
                         "width": info["w"], "height": info["h"], "backend": "video",
                         "source": video.name, "time_s": round(t + i / info["fps"], 3),
                         "game": {"track": args.track, "view": args.view, "raining": args.raining}})
        t += args.every
        print(f"\r{clip} clips ({t:.0f}/{info['dur']:.0f} s)", end="", flush=True)
    (sess / "frames.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    print(f"\nOK: {sess}  {clip} clips x {args.frames} frames  ({info['codec']} {info['w']}x{info['h']} {info['fps']:.0f} fps)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
