"""Side-by-side check of a trained LightNet (v2) checkpoint against the current v1 DetailNet.

Writes one JPG with a row per frame: original | v1 | v2, and prints per frame how much each model
changes the image (mean |y - x| in 0..255) plus the v2 FLICKER on consecutive captured frames
(mean |(y1 - y0) - (x1 - x0)| where the image itself did not change; 0 = perfectly stable).

Usage (repo root):
  training\\.venv\\Scripts\\python.exe training\\look\\compare_models.py training\\runs\\look_<date> --ckpt look_G_14000.pt
  ... --frames D:\\MDT-dataset\\native_x\\clip_000014\\f00.png D:\\...\\f00.png   (default: 4 spread clips)
  ... --no-depth    (simulate the runtime without the depth engine: depth = 0.5)
"""
import argparse
import glob
import sys
from pathlib import Path

import numpy as np
import torch
from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from detail_model import DetailNet  # noqa: E402
from light_model import LightNet  # noqa: E402
from photo_model import PhotoNet  # noqa: E402

ROOT = HERE.parents[1]
V1_RUN = ROOT / "training" / "runs" / "look_20261204_234131"
DEPTH_ONNX = ROOT / "AiDepth" / "depth_anything_v2_vits.onnx"


def load_img(path: str) -> np.ndarray:
    return np.asarray(Image.open(path).convert("RGB").resize((768, 432), Image.LANCZOS), np.float32) / 255


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("run", help="training/runs/look_<date> of the v2 model")
    ap.add_argument("--ckpt", default="look_G.pt", help="checkpoint inside the run, e.g. look_G_14000.pt")
    ap.add_argument("--frames", nargs="*", help="LMU frames (f00.png of a clip); default: 4 spread clips")
    ap.add_argument("--dataset", default="D:/MDT-dataset")
    ap.add_argument("--out", default="D:/MDT-cache/compare_models.jpg")
    ap.add_argument("--no-depth", action="store_true")
    args = ap.parse_args()

    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    ck = torch.load(Path(args.run) / args.ckpt, map_location=dev)
    a = ck.get("args", {})
    # The run's own model: v2 LightNet or v3 PhotoNet (shown in the "v2" column either way).
    if a.get("model") == "photo":
        v2 = PhotoNet(gloss_pos=bool(a.get("gloss_pos")), **{k: a[k] for k in ("max_m", "max_o", "max_d", "max_g") if a.get(k) is not None}).to(dev).eval()
    else:
        v2 = LightNet(**{k: a[k] for k in ("max_m", "max_o", "max_d") if a.get(k) is not None}).to(dev).eval()
    v2.load_state_dict(ck["G"])
    v1 = DetailNet().to(dev).eval()
    v1.load_state_dict(torch.load(V1_RUN / "look_G.pt", map_location=dev)["G"])

    sess = None
    if not args.no_depth and a.get("model") != "photo":
        import depth_light as DL
        sess = DL.load_session(str(DEPTH_ONNX))

    def depth_of(img):
        if sess is None:
            return None
        import depth_light as DL
        d = DL.disparity(sess, img)
        dep = np.clip(1 + np.log10(np.maximum(d, 1e-4)) / 4, 0, 1).astype(np.float32)
        return torch.from_numpy(dep)[None, None].to(dev)

    frames = args.frames
    if not frames:
        clips = sorted(glob.glob(f"{args.dataset}/*/clip_*/f00.png"))
        frames = [clips[i] for i in np.linspace(0, len(clips) - 1, 4).astype(int)] if clips else []
    if not frames:
        print("No hay frames: pasa --frames o graba un dataset.")
        return 1

    to8 = lambda t: (t[0].permute(1, 2, 0).cpu().numpy() * 255).round().clip(0, 255).astype(np.uint8)
    rows = []
    print(f"v2: {args.run} / {args.ckpt} (paso {ck.get('step')})  profundidad: {'no (0.5)' if sess is None else 'sí'}")
    for f in frames:
        img = load_img(f)
        x = torch.from_numpy(img).permute(2, 0, 1)[None].to(dev)
        with torch.no_grad():
            y1, y2 = v1(x), v2(x, depth_of(img))
        rows.append(np.concatenate([to8(x), to8(y1), to8(y2)], 1))
        line = f"{Path(f).parent.name}: cambio medio v1 {np.abs(to8(y1).astype(int) - to8(x)).mean():.2f}  v2 {np.abs(to8(y2).astype(int) - to8(x)).mean():.2f}"
        nxt = Path(f).with_name("f01.png")
        if nxt.exists():
            img_b = load_img(str(nxt))
            xb = torch.from_numpy(img_b).permute(2, 0, 1)[None].to(dev)
            with torch.no_grad():
                yb = v2(xb, depth_of(img_b))
            static = ((xb - x).abs().amax(1, keepdim=True) < 2 / 255).float()
            flick = ((((yb - y2) - (xb - x)).abs() * static).sum() / (static.sum() * 3 + 1)).item() * 255
            line += f"  | parpadeo v2 {flick:.2f}"
        print(line)
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.concatenate(rows, 0)).save(args.out, quality=92)
    print(f"imagen: {args.out}  (columnas: original | v1 | v2)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
