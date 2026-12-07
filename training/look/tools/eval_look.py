"""Checks the checkpoints of a v3 PhotoNet run against the installed anchor model (v3 look_G_20000)
on a fixed set of control frames. Writes images and prints one table, so two runs can always be
compared the same way. Used by the `look-evaluator` agent (.claude/agents/look-evaluator.md).

For each checkpoint and frame:
  cambio      mean |y - x| (0..255): how much the model changes the frame
  vs_ancla    mean |y - y_anchor|: how far it moved from the installed v3 (light, colour, texture)
  gspec_car   mean g*spec on car pixels (DeepLabV3 mask; reflections where they belong)
  pico_fuera  top-0.5 % g*spec off the cars (0..255): white rims, HUD text, railings, lines
  negros      mean lift of near-black input pixels (0..255; > ~1.5 = milky blacks)
  sat_cielo   mean saturation of blue sky pixels, model vs input (washed-out sky)
  parpadeo    flicker f00 -> f01 where the image did not change (0 = stable)
  sombra%     v4: mean darkening of the contact shadows; sol = mean sun strength a

Images (in --out):
  <ckpt>_grid.jpg   per frame: anchor | checkpoint | g map | g*spec x8
  <ckpt>_zoom.png   per zoom box, x3: original | anchor | checkpoint
  <ckpt>_luz.jpg    v4 only: anchor | checkpoint | contact shadows | sun factor (grey = neutral) | n.l

Usage (repo root):
  training\\.venv\\Scripts\\python.exe training\\look\\tools\\eval_look.py training\\runs\\look_<date>
  ... --ckpts look_G_08000.pt look_G_10000.pt     (default: every look_G_NNNNN.pt of the run)
  ... --frames a.png b.png --zoom "a.png@x0,y0,x1,y1"  (boxes in 768x432 coordinates)
"""
import argparse
import glob
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image

LOOK = Path(__file__).resolve().parents[1]
ROOT = LOOK.parents[1]
sys.path.insert(0, str(LOOK))
from photo_model import PhotoNet  # noqa: E402
from photo4_model import PhotoNet4  # noqa: E402

ANCHOR = ROOT / "training" / "runs" / "look_20261205_164652" / "look_G_20000.pt"
DATASET = "D:/MDT-dataset"
BAHRAIN = f"{DATASET}/native_2560x1440_1796340696"
COCKPIT = f"{DATASET}/native_2560x1440_1796340489/clip_000068/f00.png"   # game HUD + own cockpit
CONTROL = [f"{BAHRAIN}/clip_000057/f00.png", f"{BAHRAIN}/clip_000051/f00.png",
           f"{BAHRAIN}/clip_000001/f00.png", COCKPIT]
ZOOM = [f"{BAHRAIN}/clip_000057/f00.png@380,160,540,240",   # dark Corvette + white kerb line
        f"{BAHRAIN}/clip_000001/f00.png@150,330,320,432",   # McLaren next to a white line
        f"{COCKPIT}@480,280,700,400",                       # HUD labels and button rings
        f"{COCKPIT}@100,100,330,240"]                       # pit wall, railings, pillar
W, H = 768, 432


def load_model(path, dev):
    ck = torch.load(path, map_location=dev)
    a = ck.get("args", {})
    kw = {k: a[k] for k in ("max_m", "max_o", "max_d", "max_g") if a.get(k) is not None}
    if a.get("model", "photo") == "photo4":
        n = PhotoNet4(**kw).to(dev).eval()
    elif a.get("model", "photo") == "photo":
        n = PhotoNet(gloss_pos=bool(a.get("gloss_pos")), **kw).to(dev).eval()
    else:
        raise SystemExit(f"{path}: solo modelos v3/v4 PhotoNet (--model photo / photo4), este es {a.get('model')}")
    n.load_state_dict(ck["G"])
    return n


def load_img(path, dev):
    x = np.asarray(Image.open(path).convert("RGB").resize((W, H), Image.LANCZOS), np.float32) / 255
    return torch.from_numpy(x).permute(2, 0, 1)[None].to(dev)


def to_np(t):
    return t[0].permute(1, 2, 0).clamp(0, 1).cpu().numpy()


def sky_sat(x, y):
    """Saturation (0..255) of bright blue pixels in the top 40 % of the frame; None if no sky."""
    xs, ys = x[: int(H * 0.4)], y[: int(H * 0.4)]
    sky = (xs[..., 2] > xs[..., 0] + 0.03) & (xs.mean(-1) > 0.45)
    if sky.mean() < 0.02:
        return None
    sat = lambda im: (im.max(-1) - im.min(-1))[sky].mean() * 255
    return sat(xs), sat(ys)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("run", help="training/runs/look_<date>")
    ap.add_argument("--ckpts", nargs="*", help="checkpoint files in the run (default: all look_G_NNNNN.pt)")
    ap.add_argument("--anchor", default=str(ANCHOR), help="reference model (default: installed v3 look_G_20000)")
    ap.add_argument("--frames", nargs="*", help="control frames (default: 3 Bahrain + cockpit/HUD + 4 spread clips)")
    ap.add_argument("--zoom", nargs="*", help='"frame.png@x0,y0,x1,y1" in 768x432 coordinates')
    ap.add_argument("--out", help="output folder (default D:/MDT-cache/eval/<run>)")
    ap.add_argument("--no-seg", action="store_true", help="skip the car mask (gspec_car / pico_fuera = -)")
    args = ap.parse_args()

    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    run = Path(args.run)
    ckpts = args.ckpts or sorted(p.name for p in run.glob("look_G_[0-9]*.pt"))
    if not ckpts:
        print(f"No hay checkpoints look_G_NNNNN.pt en {run}")
        return 1
    frames = args.frames
    if not frames:
        clips = sorted(glob.glob(f"{DATASET}/*/clip_*/f00.png"))
        spread = [clips[i] for i in np.linspace(0, len(clips) - 1, 4).astype(int)] if clips else []
        frames = list(dict.fromkeys(f.replace("\\", "/") for f in CONTROL + spread if Path(f).exists()))
    zooms = [z for z in (args.zoom if args.zoom is not None else ZOOM) if Path(z.split("@")[0]).exists()]
    out = Path(args.out or f"D:/MDT-cache/eval/{run.name}")
    out.mkdir(parents=True, exist_ok=True)

    anchor = load_model(args.anchor, dev)
    xs = {f: load_img(f, dev) for f in set(frames) | {z.split("@")[0] for z in zooms}}
    with torch.no_grad():
        ya = {f: anchor(x) for f, x in xs.items()}
    cars = {}
    if not args.no_seg:
        from train_look import CarSeg  # torchvision DeepLabV3, same mask as in training (eroded ~2 px)
        seg = CarSeg(dev)
        for f in frames:
            cars[f] = -F.max_pool2d(-seg(xs[f]), 9, 1, 4)
        del seg

    print(f"run {run.name} | ancla {Path(args.anchor).parent.name}/{Path(args.anchor).name} | salida {out}")
    print(f"{'checkpoint':16} {'frame':12} {'cambio':>7} {'vs_ancla':>8} {'gspec_car':>9} {'pico_fuera':>10} "
          f"{'negros':>7} {'sat_cielo':>13} {'parpadeo':>8} {'sombra%':>7} {'sol':>5}")
    # The anchor's own row first: the installed model is the reference for every column.
    for name in ["ancla"] + ckpts:
        net = anchor if name == "ancla" else load_model(run / name, dev)
        rows, rows_v4 = [], []
        for f in frames:
            x = xs[f]
            with torch.no_grad():
                y, aux = net(x, return_aux=True)
            g = aux.get("g", torch.zeros_like(x[:, :1]))
            gs = g * aux["spec"] if "spec" in aux else torch.zeros_like(g)
            xn, yn, yan = to_np(x), to_np(y), to_np(ya[f])
            change = np.abs(yn - xn).mean() * 255
            vs_a = np.abs(yn - yan).mean() * 255
            if f in cars:
                car = cars[f]
                gcar = ((gs * car).sum() / (car.sum() + 1)).item() * 255
                vis = (gs * (1 - car)).flatten(1)
                peak = vis.topk(max(1, vis.shape[1] // 200), dim=1).values.mean().item() * 255
                gcar_s, peak_s = f"{gcar:9.2f}", f"{peak:10.2f}"
            else:
                gcar_s, peak_s = f"{'-':>9}", f"{'-':>10}"
            dark = xn.mean(-1) < 0.08
            blacks = f"{((yn - xn).mean(-1)[dark].mean() * 255):7.2f}" if dark.mean() > 0.005 else f"{'-':>7}"
            sk = sky_sat(xn, yn)
            sky_s = f"{sk[0]:5.0f} -> {sk[1]:4.0f}" if sk else f"{'-':>13}"
            flick_s = f"{'-':>8}"
            nxt = Path(f).with_name("f01.png")
            if nxt.exists():
                xb = load_img(str(nxt), dev)
                with torch.no_grad():
                    yb = net(xb)
                static = ((xb - x).abs().amax(1, keepdim=True) < 2 / 255).float()
                flick = ((((yb - y) - (xb - x)).abs() * static).sum() / (static.sum() * 3 + 1)).item() * 255
                flick_s = f"{flick:8.2f}"
            label = f"{Path(f).parent.parent.name[-4:]}/{Path(f).parent.name[-3:]}"   # dataset id / clip
            v4_s = f"{'-':>7} {'-':>5}"
            if "ao" in aux:
                # v4: mean contact-shadow darkening (%) and mean sun strength a (0..max_sun).
                v4_s = f"{(1 - aux['ao'].mean().item()) * 100:7.2f} {aux['a'].mean().item():5.3f}"
                up = lambda t: F.interpolate(t, size=(H, W), mode="bilinear", align_corners=False)[0].permute(1, 2, 0).cpu().numpy()
                aom = np.repeat(up(aux["ao"]), 3, -1)
                sunm = np.clip(up(aux["sun"]) * 0.5, 0, 1)                 # 0.5 = neutral grey
                shm = np.repeat(up(aux["shade"]), 3, -1)
                rows_v4.append(np.concatenate([yan, yn, aom, sunm, shm], 1))
            print(f"{name:16} {label:12} {change:7.2f} {vs_a:8.2f} {gcar_s} {peak_s} {blacks} {sky_s} {flick_s} {v4_s}")
            gm = np.repeat(np.clip(g[0, 0].cpu().numpy() / net.max_g, 0, 1)[..., None], 3, -1)
            gsm = np.repeat(np.clip(gs[0, 0].cpu().numpy() * 8, 0, 1)[..., None], 3, -1)
            rows.append(np.concatenate([yan, yn, gm, gsm], 1))
        if name == "ancla":
            continue
        stem = name.replace(".pt", "")
        Image.fromarray((np.concatenate(rows, 0) * 255).astype(np.uint8)).save(out / f"{stem}_grid.jpg", quality=90)
        if rows_v4:
            # v4: anchor | checkpoint | contact shadows (white = none) | sun factor (grey = neutral) | n.l
            Image.fromarray((np.clip(np.concatenate(rows_v4, 0), 0, 1) * 255).astype(np.uint8)).save(out / f"{stem}_luz.jpg", quality=88)
        if zooms:
            zr = []
            for z in zooms:
                f, box = z.split("@")
                x0, y0, x1, y1 = map(int, box.split(","))
                with torch.no_grad():
                    yn = to_np(net(xs[f]))
                crops = [im[y0:y1, x0:x1] for im in (to_np(xs[f]), to_np(ya[f]), yn)]
                zr.append(np.concatenate(crops, 1))
            wmax = max(r.shape[1] for r in zr)
            zr = [np.pad(r, ((0, 0), (0, wmax - r.shape[1]), (0, 0))) for r in zr]
            zi = Image.fromarray((np.concatenate(zr, 0) * 255).astype(np.uint8))
            zi.resize((zi.width * 3, zi.height * 3), Image.NEAREST).save(out / f"{stem}_zoom.png")
    print("imágenes: <ckpt>_grid.jpg (ancla | checkpoint | mapa g | g*spec x8) y "
          "<ckpt>_zoom.png (original | ancla | checkpoint, x3)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
