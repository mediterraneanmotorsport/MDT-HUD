"""Temporal flicker of the Realismo IA pipeline on consecutive captured frames (5 per clip).

Metric = added temporal noise: mean |(y1 - y0) - (x1 - x0)| over consecutive frames, i.e. how
much the effect itself changes from one frame to the next (0 = perfectly stable). Also reports
the effect strength mean |y - x| so a stabiliser that simply removes the effect is visible.
Same maths as the runtime (src-tauri/src/realism_fx.rs): area downsample, DetailNet, guided
filter coefficients A,B at internal res, applied at full res.
"""
import argparse, glob, sys
from pathlib import Path
import numpy as np, torch, torch.nn.functional as F
from PIL import Image
sys.path.insert(0, str(Path(__file__).resolve().parent))
from detail_model import DetailNet

def lum(z): return 0.2126 * z[:, 0:1] + 0.7152 * z[:, 1:2] + 0.0722 * z[:, 2:3]
def box(z, r): return F.avg_pool2d(F.pad(z, (r, r, r, r), mode="replicate"), 2 * r + 1, 1)

def coeffs(net, x, pct, K, r, eps):
    H, W = x.shape[-2:]
    nh, nw = int(H * pct / 16) * 16, int(W * pct / 16) * 16
    xs = F.interpolate(x, size=(nh, nw), mode="area")
    with torch.no_grad():
        _, aux = net(xs, return_aux=True)
    I = lum(xs)
    p = I * torch.exp(K * F.interpolate(aux["log_s"], size=(nh, nw), mode="bilinear", align_corners=False)) + K * aux["d"]
    mI, mp = box(I, r), box(p, r)
    A = (box(I * p, r) - mI * mp) / (box(I * I, r) - mI * mI + eps)
    B = mp - A * mI
    return box(A, r), box(B, r), I

def apply(x, A, B):
    H, W = x.shape[-2:]
    Lf = lum(x)
    Ln = F.interpolate(A, size=(H, W), mode="bilinear", align_corners=False) * Lf + F.interpolate(B, size=(H, W), mode="bilinear", align_corners=False)
    return (x + (Ln - Lf)).clamp(0, 1)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("run")
    ap.add_argument("--clips", type=int, default=20)
    ap.add_argument("--pct", type=float, default=0.5)
    ap.add_argument("--work", type=int, default=1280, help="evaluate at this width (speed)")
    args = ap.parse_args()
    dev = torch.device("cuda")
    net = DetailNet().to(dev).eval()
    net.load_state_dict(torch.load(Path(args.run) / "look_G.pt", map_location=dev)["G"])
    clips = sorted(glob.glob("D:/MDT-dataset/native_2560x1440_1796341212/clip_*"))
    clips = [c for c in clips if len(glob.glob(c + "/f*.png")) >= 4][: args.clips]
    configs = {
        "actual (r2)": dict(r=2, eps=1e-4, ema=None),
        "(a) r4 eps4e-4": dict(r=4, eps=4e-4, ema=None),
        "(b) r2 + EMA": dict(r=2, eps=1e-4, ema=(0.25, 10.0)),
        "(a)+(b)": dict(r=4, eps=4e-4, ema=(0.25, 10.0)),
    }
    for K in (1.0, 2.0):
        for name, cfg in configs.items():
            noise, strength = [], []
            for c in clips:
                frames = sorted(glob.glob(c + "/f*.png"))
                hist = None
                prev = None
                for fpath in frames:
                    im = Image.open(fpath).convert("RGB")
                    im = im.resize((args.work, args.work * im.height // im.width), Image.BILINEAR)
                    x = torch.from_numpy(np.asarray(im, np.float32) / 255).permute(2, 0, 1)[None].to(dev)
                    A, B, I = coeffs(net, x, args.pct, K, cfg["r"], cfg["eps"])
                    if cfg["ema"] and hist is not None:
                        base, k = cfg["ema"]
                        a = (base + k * (I - hist[2]).abs()).clamp(base, 1.0)
                        a = box(a, 2)
                        A = hist[0] + (A - hist[0]) * a
                        B = hist[1] + (B - hist[1]) * a
                    hist = (A, B, I)
                    y = apply(x, A, B)
                    strength.append((y - x).abs().mean().item())
                    if prev is not None:
                        # Only where the input itself is static (< 2/255 change): any change of the
                        # effect there is pure flicker, not the effect following moving content.
                        static = ((x - prev[0]).abs().amax(1, keepdim=True) < 2 / 255).float()
                        if static.mean() > 0.02:
                            diff = ((y - prev[1]) - (x - prev[0])).abs().amax(1, keepdim=True)
                            noise.append(((diff * static).sum() / static.sum()).item())
                    prev = (x, y)
            print(f"K={K:.0f} {name:16s} parpadeo (zonas estáticas) {np.mean(noise)*255:6.3f}   fuerza {np.mean(strength)*255:6.2f}")

if __name__ == "__main__":
    main()
