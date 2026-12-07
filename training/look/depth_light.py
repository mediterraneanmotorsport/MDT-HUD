"""Depth-driven light (prototype): physically motivated, deterministic, temporally stable.

Uses Depth Anything V2 Small (Apache-2.0; AiDepth/depth_anything_v2_vits.onnx) to get relative
inverse depth (disparity), then applies:
  1. Depth darkening / AO + contact shadows (Luft, Colditz, Deussen 2006, "Image Enhancement by
     Unsharp Masking the Depth Buffer"): where a pixel lies BEHIND its neighbourhood (cavities,
     asphalt next to a car, base of walls) it is darkened, at a fine and a wide radius. Attenuated
     with distance so sky behind trees is not dirtied.
  2. Aerial perspective: far pixels blend slightly toward the horizon colour (real air haze).
Hue is kept for (1) (same gain on R,G,B); (2) is a mild blend.

Usage (preview):
  python training/look/depth_light.py <frame.png> [...] --out D:/MDT-cache/depth_light
"""
import argparse
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
import torch.nn.functional as F
from PIL import Image

MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


def load_session(path: str):
    return ort.InferenceSession(path, providers=["CPUExecutionProvider"])


def disparity(sess, img: np.ndarray, w: int = 518, h: int = 294) -> np.ndarray:
    """Relative inverse depth in [0,1] (1 = closest), same size as img (H,W,3 float 0..1)."""
    small = np.asarray(Image.fromarray((img * 255).astype(np.uint8)).resize((w, h), Image.BICUBIC), np.float32) / 255
    x = ((small - MEAN) / STD).transpose(2, 0, 1)[None]
    d = sess.run(None, {"pixel_values": x.astype(np.float32)})[0][0]
    # Relative scale only (divide by the 99th percentile), NO low clipping: in an onboard view the
    # cockpit fills the range and the whole track outside would collapse to ~0 otherwise.
    hi = np.percentile(d, 99)
    d = np.clip(d / max(hi, 1e-6), 1e-4, 1.0)
    return np.asarray(Image.fromarray(d.astype(np.float32)).resize((img.shape[1], img.shape[0]), Image.BILINEAR))


def blur(t: torch.Tensor, sigma: float) -> torch.Tensor:
    r = int(3 * sigma)
    k = torch.exp(-(torch.arange(-r, r + 1, dtype=t.dtype) ** 2) / (2 * sigma * sigma))
    k = (k / k.sum()).to(t.device)
    t = F.conv2d(F.pad(t, (r, r, 0, 0), mode="replicate"), k.view(1, 1, 1, -1))
    return F.conv2d(F.pad(t, (0, 0, r, r), mode="replicate"), k.view(1, 1, -1, 1))


def depth_light(img: np.ndarray, disp: np.ndarray, ao_fine=0.35, ao_wide=0.25, haze=0.09) -> np.ndarray:
    x = torch.from_numpy(img.copy()).permute(2, 0, 1)[None]
    d = torch.from_numpy(disp.copy())[None, None].float()
    s = img.shape[1] / 768.0  # radii defined at 768 px width
    # (1) depth darkening on LOG disparity: scale-invariant, so a gap between trees 200 m away
    # counts like one on the dash (linear disparity crushed the whole outside of an onboard view).
    ld = torch.log(d)
    dd_fine = F.relu(blur(ld, 3 * s) - ld)
    dd_wide = F.relu(blur(ld, 14 * s) - ld)
    sky = (d < 1.5 * torch.quantile(d.flatten()[::97], 0.01)).float()  # farthest ~1%: sky, no AO (no dark rims around trees)
    occl = (ao_fine * dd_fine + ao_wide * dd_wide) * (1 - sky)
    gain = torch.exp(-occl).clamp(0.6, 1.0)
    y = x * gain
    # (2) aerial perspective (0.18 washed out Spa's hills on 2026-12-04; 0.09) toward the horizon colour (median of the farthest 2% pixels).
    far = (1.0 - d).clamp(0, 1) ** 3
    flat = x.flatten(2)
    idx = d.flatten().argsort()[: max(1, d.numel() // 50)]
    horizon = flat[0][:, idx].median(dim=1).values.view(1, 3, 1, 1)
    a = haze * far
    y = y * (1 - a) + horizon * a
    return y.clamp(0, 1)[0].permute(1, 2, 0).numpy(), gain[0, 0].numpy()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("frames", nargs="+")
    ap.add_argument("--model", default=str(Path(__file__).resolve().parents[2] / "AiDepth" / "depth_anything_v2_vits.onnx"))
    ap.add_argument("--out", default="D:/MDT-cache/depth_light")
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    sess = load_session(args.model)
    rows = []
    for f in args.frames:
        img = np.asarray(Image.open(f).convert("RGB").resize((1280, 720), Image.LANCZOS), np.float32) / 255
        disp = disparity(sess, img)
        y, gain = depth_light(img, disp)
        dvis = np.repeat(disp[..., None], 3, 2)
        gvis = np.repeat(gain[..., None], 3, 2)
        top = np.concatenate([img, y], 1)
        bot = np.concatenate([dvis, gvis], 1)
        rows.append(np.concatenate([top, bot], 0))
        print(Path(f).name, "| oscurecimiento max %.0f%%, medio %.1f%%" % ((1 - gain.min()) * 100, (1 - gain.mean()) * 100))
    sheet = (np.concatenate(rows, 0) * 255).astype(np.uint8)
    Image.fromarray(sheet).resize((sheet.shape[1] // 2, sheet.shape[0] // 2), Image.LANCZOS).save(out / "depth_light_preview.jpg", quality=90)
    print(out / "depth_light_preview.jpg")
    return 0


if __name__ == "__main__":
    sys.exit(main())
