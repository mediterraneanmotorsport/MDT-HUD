"""Phase 1 probe (Realismo IA v4, direct sunlight): can we recover from a single game frame
(a) which way every surface faces and (b) where the sun comes from? No training, just a check.

  1. Depth Anything V2 Small (Apache-2.0, AiDepth/depth_anything_v2_vits.onnx) -> relative disparity.
  2. Back-projection with an assumed horizontal FOV -> camera-space normals (finite differences).
  3. Sun direction: Lambert fit of linear luminance  Y ~ a + s * max(0, n.l)  over non-sky pixels,
     a few reweighted rounds (pixels that face away from l only see the ambient term).

Image per frame: original | normals (RGB = x right, y up, z towards camera) | disparity |
shading max(0, n.l) with the sun arrow (screen projection) and its angles.
Camera frame: x right, y up, z towards the viewer. "sol detrás de la cámara" = front-lit scene,
"sol delante" = backlit (contraluz).

Usage (repo root):
  training\\.venv\\Scripts\\python.exe training\\look\\tools\\sun_probe.py <frame.png> ... --out D:/MDT-cache/sun_probe
"""
import argparse
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

LOOK = Path(__file__).resolve().parents[1]
ROOT = LOOK.parents[1]
sys.path.insert(0, str(LOOK))
import depth_light as DL  # noqa: E402

W, H = 768, 432


def srgb_to_lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def box(a, r):
    """Mean filter (2r+1)^2 via integral image."""
    p = np.pad(a, r + 1, mode="edge").cumsum(0).cumsum(1)
    k = 2 * r + 1
    return (p[k:, k:] - p[:-k, k:] - p[k:, :-k] + p[:-k, :-k])[: a.shape[0], : a.shape[1]] / (k * k)


def normals_from_disp(d, fov_deg):
    h, w = d.shape
    f = (w / 2) / math.tan(math.radians(fov_deg) / 2)
    z = 1.0 / np.maximum(box(d, 2), 1e-3)                 # relative depth (affine-invariant: approx.)
    u, v = np.meshgrid(np.arange(w) - w / 2, np.arange(h) - h / 2)
    P = np.stack([u * z / f, -v * z / f, -z], -1)          # x right, y up, camera looks down -z
    du = np.gradient(P, axis=1)
    dv = np.gradient(P, axis=0)
    n = np.cross(dv, du)
    n /= np.linalg.norm(n, axis=-1, keepdims=True) + 1e-9
    n[n[..., 2] < 0] *= -1                                 # face the camera
    return n


def fit_sun(n, y, valid):
    """Y ~ a + s * max(0, n.l): start from the linear fit, then refit on pixels lit by l."""
    N, Y = n[valid], y[valid]
    l = np.array([0.3, 0.7, 0.3])
    for _ in range(6):
        lit = (N @ l) > 0.05
        A = np.concatenate([np.ones((N.shape[0], 1)), N * lit[:, None]], 1)
        coef, *_ = np.linalg.lstsq(A, Y, rcond=None)
        v = coef[1:]
        if np.linalg.norm(v) < 1e-6:
            break
        l = v / np.linalg.norm(v)
    shade = np.clip(N @ l, 0, None)
    a, s = np.linalg.lstsq(np.stack([np.ones_like(shade), shade], 1), Y, rcond=None)[0]
    r2 = 1 - np.var(Y - a - s * shade) / max(np.var(Y), 1e-9)
    return l, r2, s / max(a, 1e-6)


def albedo_norm(img, y, region, k=6):
    """Divide luminance by the median of its colour cluster inside `region`: lines, paint colours
    and liveries have different albedo, which otherwise dominates the Lambert fit (R2 ~ 0)."""
    yn = np.zeros_like(y)
    c = img[region] / (img[region].sum(-1, keepdims=True) + 1e-4)          # chromaticity
    keys = (np.floor(c[:, 0] * k) * k + np.floor(c[:, 1] * k)).astype(int)
    yr = y[region]
    out = np.zeros_like(yr)
    for kk in np.unique(keys):
        m = keys == kk
        if m.sum() < 30:
            continue
        out[m] = yr[m] / max(np.median(yr[m]), 1e-4)
    yn[region] = out
    return yn, region & (yn > 0)


def describe(l):
    elev = math.degrees(math.asin(np.clip(l[1], -1, 1)))
    side = "derecha" if l[0] > 0.15 else "izquierda" if l[0] < -0.15 else "centro"
    depth = "detrás de la cámara (frontal)" if l[2] > 0.15 else "delante (contraluz)" if l[2] < -0.15 else "lateral"
    return f"sol: {side}, {depth}, altura {elev:.0f}°"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("frames", nargs="+")
    ap.add_argument("--out", default="D:/MDT-cache/sun_probe")
    ap.add_argument("--fov", type=float, default=70.0, help="assumed horizontal field of view (degrees)")
    ap.add_argument("--cars", action="store_true", help="fit the sun on car pixels only (DeepLabV3 mask), albedo-normalised per colour cluster")
    ap.add_argument("--depth-w", type=int, default=1036, help="depth model input width (multiple of 14)")
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    sess = DL.load_session(str(ROOT / "AiDepth" / "depth_anything_v2_vits.onnx"))
    rows = []
    seg = None
    if args.cars:
        import torch
        from train_look import CarSeg
        dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        cs = CarSeg(dev)
        def seg(im):
            with torch.no_grad():
                m = cs(torch.from_numpy(im).permute(2, 0, 1)[None].to(dev))[0, 0].cpu().numpy()
            return m > 0.5
    for f in args.frames:
        img = np.asarray(Image.open(f).convert("RGB").resize((W, H), Image.LANCZOS), np.float32) / 255
        d = DL.disparity(sess, img, w=args.depth_w, h=int(round(args.depth_w * 9 / 16 / 14)) * 14)
        n = normals_from_disp(d, args.fov)
        lin = srgb_to_lin(img)
        y = lin @ np.array([0.2126, 0.7152, 0.0722])
        sky = (d < 0.03) | ((img[..., 2] > img[..., 0] + 0.05) & (y > 0.35) & (np.arange(H)[:, None] < H * 0.5))
        valid = ~sky & (y > 0.005) & (y < 0.95)
        if args.cars:
            car = seg(img)
            yn, region = albedo_norm(img, y, valid & car)
            l, r2, contrast = fit_sun(n, yn, region) if region.sum() > 200 else (np.array([0, 1.0, 0]), 0.0, 0.0)
        else:
            l, r2, contrast = fit_sun(n, y, valid)
        shade = np.clip(n @ l, 0, 1)
        shade[sky] = 0
        name = f"{Path(f).parent.parent.name[-12:]}/{Path(f).parent.name}"
        print(f"{name:32} {describe(l):58} ajuste R² {r2:.2f}  contraste sol/ambiente {contrast:.2f}")
        nv = ((n * 0.5 + 0.5) * 255).astype(np.uint8)
        dv = (np.repeat(d[..., None], 3, -1) * 255).astype(np.uint8)
        sv = Image.fromarray((np.repeat(shade[..., None], 3, -1) * 255).astype(np.uint8))
        dr = ImageDraw.Draw(sv)
        cx, cy = W // 2, H // 2
        dr.line([cx, cy, cx + l[0] * 150, cy - l[1] * 150], fill=(255, 200, 0), width=5)
        dr.ellipse([cx + l[0] * 150 - 8, cy - l[1] * 150 - 8, cx + l[0] * 150 + 8, cy - l[1] * 150 + 8], fill=(255, 200, 0))
        dr.text((8, 8), f"{describe(l)}  R2 {r2:.2f}", fill=(255, 80, 80))
        rows.append(np.concatenate([(img * 255).astype(np.uint8), nv, dv, np.asarray(sv)], 1))
    Image.fromarray(np.concatenate(rows, 0)).save(out / "sun_probe.jpg", quality=88)
    print(f"imagen: {out / 'sun_probe.jpg'}  (original | normales | disparidad | sombreado n·l + flecha del sol)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
