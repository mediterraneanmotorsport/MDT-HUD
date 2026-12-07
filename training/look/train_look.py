"""Unpaired training of the realism ("look") model: LMU frames -> real photos/video.

Data (never DLSS 5 output):
  - LMU: raw frames from the dataset capture (MDT_DATASET_DIR), consecutive pairs from clips.
  - Real: manifests under --refs (commons_fetch.py, video_frames.py), licenses logged per image.
Losses (generator): LSGAN adversarial on 256px crops + grid smoothness (TV) + small pull towards
identity + temporal stability between consecutive frames (grids of frame t and t+1 should match).

Usage:
  python training/look/train_look.py --steps 20000
  python training/look/train_look.py --steps 200 --smoke   (quick end-to-end check)
"""
import argparse
import json
import random
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from torch.utils.data import DataLoader, Dataset

sys.path.insert(0, str(Path(__file__).resolve().parent))
from model import LOW_H, LOW_W, LookNet, PatchD  # noqa: E402
from detail_model import DetailNet  # noqa: E402
from light_model import LightNet  # noqa: E402
from photo_model import PhotoNet, spec_map  # noqa: E402
from photo4_model import PhotoNet4  # noqa: E402

W, H = 768, 432  # training resolution of LMU frames (16:9)
CROP = 256


def cache_image(src: Path, dst: Path, size=None, short_side=None):
    if dst.exists():
        return
    img = Image.open(src).convert("RGB")
    if size:
        img = img.resize(size, Image.LANCZOS)
    elif short_side:
        s = short_side / min(img.size)
        img = img.resize((max(1, round(img.width * s)), max(1, round(img.height * s))), Image.LANCZOS)
    dst.parent.mkdir(parents=True, exist_ok=True)
    img.save(dst, quality=95)


def build_lmu_pairs(dataset_dir: Path, cache: Path, gap: int = 2):
    """(t, t+gap) frames of the same clip with status ok, cached at 768x432.

    `<dataset>/exclude.txt` drops menus/UI footage: one entry per line, either a session folder
    name (`native_2560x1440_1796340489`) or `<session>/clip_000012`; `#` starts a comment.
    """
    excl = set()
    ex_file = dataset_dir / "exclude.txt"
    if ex_file.exists():
        for line in ex_file.read_text(encoding="utf-8-sig").splitlines():
            line = line.split("#", 1)[0].strip().replace("\\", "/")
            if line:
                excl.add(line)
    pairs = []
    for jl in sorted(dataset_dir.glob("*/frames.jsonl")):
        sess = jl.parent
        if sess.name in excl:
            continue
        rows = [json.loads(l) for l in jl.read_text(encoding="utf-8").splitlines() if l.strip()]
        ok = {(r["clip"], r["idx"]): r for r in rows if r.get("status") == "ok" and r.get("file")}
        for (clip, idx), r in ok.items():
            if f"{sess.name}/clip_{clip:06d}" in excl:
                continue
            nxt = ok.get((clip, idx + gap))  # a few frames apart: 8 ms neighbours are nearly identical
            if not nxt:
                continue
            a = cache / "lmu" / sess.name / r["file"].replace("/", "_").replace(".png", ".jpg")
            b = cache / "lmu" / sess.name / nxt["file"].replace("/", "_").replace(".png", ".jpg")
            cache_image(sess / r["file"], a, size=(W, H))
            cache_image(sess / nxt["file"], b, size=(W, H))
            pairs.append((a, b))
    return pairs


def upper_luma(path: Path) -> float:
    """Mean luma (0-1) of the upper half: a cheap day/night proxy (sky / scene above the road)."""
    im = np.asarray(Image.open(path).convert("L").resize((96, 54)), dtype=np.float32)
    return float(im[:27].mean() / 255.0)


def build_refs(refs_dir: Path, cache: Path, min_luma: float = 0.0):
    """Real references from every `<refs>/*/manifest.jsonl`; `min_luma` drops night/dark images
    so the reference distribution matches the LMU footage (all daytime so far)."""
    out, dark = [], 0
    for jl in sorted(refs_dir.glob("*/manifest.jsonl")):
        # `<folder>/exclude.txt`: one manifest `file` per line (e.g. img/0123abcd.jpg), `#` comments.
        ex = jl.parent / "exclude.txt"
        excl = set()
        if ex.exists():
            for l in ex.read_text(encoding="utf-8-sig").splitlines():
                l = l.split("#", 1)[0].strip().replace("\\", "/")
                if l:
                    excl.add(l)
        for line in jl.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            r = json.loads(line)
            src = jl.parent / r["file"]
            if not src.exists() or r["file"] in excl:
                continue
            dst = cache / "refs" / jl.parent.name / (Path(r["file"]).stem + ".jpg")
            cache_image(src, dst, short_side=H)
            if min_luma > 0 and upper_luma(dst) < min_luma:
                dark += 1
                continue
            out.append(dst)
    if dark:
        print(f"referencias descartadas por oscuras (< {min_luma:.2f}): {dark}")
    return out


def build_depth(pairs, cache: Path, model_path: Path) -> dict:
    """Depth Anything V2 Small log-disparity (0..1, 1 = nearest) for every LMU frame, cached as
    float16 .npy at the training resolution. Input of LightNet (light model only)."""
    import depth_light as DL
    frames = sorted({str(f) for pr in pairs for f in pr})
    out, todo = {}, []
    for f in frames:
        dst = cache / "depth" / (Path(f).parent.name + "_" + Path(f).stem + ".npy")
        out[f] = dst
        if not dst.exists():
            todo.append((f, dst))
    if todo:
        sess = DL.load_session(str(model_path))
        for i, (f, dst) in enumerate(todo):
            img = np.asarray(Image.open(f).convert("RGB"), np.float32) / 255
            d = DL.disparity(sess, img)
            feat = np.clip(1.0 + np.log10(np.maximum(d, 1e-4)) / 4.0, 0.0, 1.0).astype(np.float16)
            dst.parent.mkdir(parents=True, exist_ok=True)
            np.save(dst, feat)
            if (i + 1) % 50 == 0:
                print(f"profundidad {i + 1}/{len(todo)}")
    return out


def build_car_masks(pairs, cache: Path, dev) -> dict:
    """Car masks (CarSeg, 0..1 uint8) of every first frame of a pair, cached at the training
    resolution. Computed once: DeepLabV3 is ~10x slower than a training step on ROCm."""
    import hashlib
    frames = sorted({str(pr[0]) for pr in pairs})
    out, todo = {}, []
    for f in frames:
        dst = cache / "carmask" / (hashlib.sha1(f.encode()).hexdigest()[:16] + ".npy")
        out[f] = dst
        if not dst.exists():
            todo.append((f, dst))
    if todo:
        seg = CarSeg(dev)
        for i, (f, dst) in enumerate(todo):
            x = to_tensor(Image.open(f).convert("RGB"))[None].to(dev)
            m = (seg(x)[0, 0].clamp(0, 1) * 255).round().byte().cpu().numpy()
            dst.parent.mkdir(parents=True, exist_ok=True)
            np.save(dst, m)
            if (i + 1) % 50 == 0:
                print(f"máscaras de coche {i + 1}/{len(todo)}")
    return out


def to_tensor(img: Image.Image) -> torch.Tensor:
    return torch.from_numpy(np.asarray(img, dtype=np.float32) / 255.0).permute(2, 0, 1)


class LmuPairs(Dataset):
    def __init__(self, pairs, augment: bool = True, depth: dict | None = None, masks: dict | None = None):
        self.pairs, self.augment, self.depth, self.masks = pairs, augment, depth, masks

    def __len__(self):
        return len(self.pairs)

    def _depth(self, f):
        if not self.depth:
            return torch.zeros(1, H, W)
        return torch.from_numpy(np.load(self.depth[str(f)]).astype(np.float32))[None]

    def __getitem__(self, i):
        a, b = self.pairs[i]
        xa, xb = to_tensor(Image.open(a).convert("RGB")), to_tensor(Image.open(b).convert("RGB"))
        da, db = self._depth(a), self._depth(b)
        ma = (torch.from_numpy(np.load(self.masks[str(a)]).astype(np.float32) / 255.0)[None]
              if self.masks else torch.zeros(1, xa.shape[1], xa.shape[2]))
        if self.augment and random.random() < 0.5:  # horizontal flip, same for both frames
            xa, xb, da, db, ma = xa.flip(-1), xb.flip(-1), da.flip(-1), db.flip(-1), ma.flip(-1)
        return xa, xb, da, db, ma


class RealCrops(Dataset):
    """Random 256px crops of real references. Sources (cache sub-folders: commons, comma2k19, own...)
    are drawn by weight, not by file count, so a big but less suitable source can't dominate
    (2026-12-04: 630 hazy dashcam frames vs 41 track photos washed the whole image out)."""

    def __init__(self, files, n, weights: dict):
        self.n = n
        self.groups = {}
        for f in files:
            self.groups.setdefault(Path(f).parent.name, []).append(f)
        names = sorted(self.groups)
        w = [max(0.0, weights.get(k, weights.get("*", 1.0))) for k in names]
        if sum(w) <= 0:
            w = [1.0] * len(names)
        self.names, self.w = names, w

    def describe(self) -> str:
        tot = sum(self.w)
        return ", ".join(f"{k}: {len(self.groups[k])} imgs, {100 * w / tot:.0f}%" for k, w in zip(self.names, self.w))

    def __len__(self):
        return self.n

    def __getitem__(self, i):
        src = random.choices(self.names, weights=self.w)[0]
        img = Image.open(random.choice(self.groups[src])).convert("RGB")
        # Random scale so real crops cover a similar field of view range as the 768x432 LMU frames.
        s = random.uniform(0.8, 1.2)
        img = img.resize((max(CROP, round(img.width * s)), max(CROP, round(img.height * s))), Image.BILINEAR)
        x0 = random.randint(0, img.width - CROP)
        y0 = random.randint(0, img.height - CROP)
        t = to_tensor(img.crop((x0, y0, x0 + CROP, y0 + CROP)))
        return t.flip(-1) if random.random() < 0.5 else t


class RealGlobal(Dataset):
    """Whole real references (16:9 centre crop) at GLOBAL_W x GLOBAL_H for the global-light
    discriminator: how light, shade, sky and exposure are distributed over a whole picture."""

    def __init__(self, files, n, weights: dict):
        self.inner = RealCrops(files, n, weights)

    def __len__(self):
        return self.inner.n

    def __getitem__(self, i):
        r = self.inner
        src = random.choices(r.names, weights=r.w)[0]
        img = Image.open(random.choice(r.groups[src])).convert("RGB")
        w, h = img.size
        cw, ch = (w, round(w * 9 / 16)) if w * 9 <= h * 16 else (round(h * 16 / 9), h)
        x0, y0 = (w - cw) // 2, (h - ch) // 2
        t = to_tensor(img.crop((x0, y0, x0 + cw, y0 + ch)).resize((GLOBAL_W, GLOBAL_H), Image.BOX))
        return t.flip(-1) if random.random() < 0.5 else t


GLOBAL_W, GLOBAL_H = 128, 72


def to_global(x):
    return F.interpolate(x, size=(GLOBAL_H, GLOBAL_W), mode="area")


def random_crops(x, n_per=1):
    b = x.shape[0]
    out = []
    for i in range(b):
        for _ in range(n_per):
            y0 = random.randint(0, x.shape[2] - CROP)
            x0 = random.randint(0, x.shape[3] - CROP)
            out.append(x[i, :, y0:y0 + CROP, x0:x0 + CROP])
    return torch.stack(out)


def luma(x):
    return 0.2126 * x[:, 0:1] + 0.7152 * x[:, 1:2] + 0.0722 * x[:, 2:3]


def local_stats(y, k: int = 9):
    mu = F.avg_pool2d(y, k, 1, k // 2, count_include_pad=False)
    var = (F.avg_pool2d(y * y, k, 1, k // 2, count_include_pad=False) - mu * mu).clamp_min(0)
    return mu, var


def ssim_luma(a, b, k: int = 9):
    """SSIM on luminance (structure must survive; colour/brightness may change)."""
    ya, yb = luma(a), luma(b)
    ma, va = local_stats(ya, k)
    mb, vb = local_stats(yb, k)
    cov = F.avg_pool2d(ya * yb, k, 1, k // 2, count_include_pad=False) - ma * mb
    c1, c2 = 0.01 ** 2, 0.03 ** 2
    s = ((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2))
    return s.mean()


def contrast_loss(x, y, k: int = 9):
    """One-sided: penalise LOSING local contrast (haze, washed out); gaining it is allowed."""
    _, vx = local_stats(luma(x), k)
    _, vy = local_stats(luma(y), k)
    eps = 1e-4  # sqrt has an infinite gradient at 0 (flat sky / black cockpit) -> NaN without it
    return F.relu((vx + eps).sqrt() - (vy + eps).sqrt()).mean()


def chroma_shift_loss(x, y, tol: float = 0.04, k: int = 32):  # tol: --chroma-tol
    """Hinge on large-scale colour casts: low-pass Cb/Cr difference may move up to `tol`
    (a mild grade is part of a real look); beyond that it is penalised. Added after the
    2026-12-04 v3 trial turned sunny sand and a glove orange-red."""
    def cbcr(z):
        yy = luma(z)
        return torch.cat([z[:, 2:3] - yy, z[:, 0:1] - yy], dim=1)
    d = F.avg_pool2d(cbcr(y) - cbcr(x), k, k)
    return F.relu(d.abs() - tol).mean()


def gm_axis(z):
    """Green-magenta chroma axis: (R + B) / 2 - G."""
    return 0.5 * (z[:, 0:1] + z[:, 2:3]) - z[:, 1:2]


def green_magenta_loss(x, y, tol: float = 0.01, k: int = 4):
    """v5 (user 2026-12-06: "aparecen manchas ... colores como el magenta"): daylight changes colour
    along the warm/cool axis, almost never along green-magenta. The per-region colour matrix of
    v3/v4 drew local magenta/green spots (p99.9 +16/255 at 100 %, +32 at 200 %). Penalise the shift
    of that axis: its mean and the worst 0.5 % of every frame (the spots), at 1/k resolution."""
    d = F.avg_pool2d((gm_axis(y) - gm_axis(x)).abs(), k, k)
    d = F.relu(d - tol).flatten(1)
    top = d.topk(max(1, d.shape[1] // 200), dim=1).values.mean()
    return d.mean() + top


def sun_tint_loss(tint):
    """v5: the sun tint (one per frame) may only be warm or neutral along the daylight axis: no
    green/magenta and no blue (v4 learnt R = G = -0.15, B = 0: a cold-blue/magenta cast on sunlit
    faces that grew with the slider). Brightness belongs to the sun strength, so the mean is 0 too."""
    t = tint
    gm = 0.5 * (t[:, 0] + t[:, 2]) - t[:, 1]
    return (gm ** 2 + t.mean(1) ** 2).mean() * 100.0 + F.relu(t[:, 2] - t[:, 0]).mean() * 10.0


def neutral_loss(x, y, sat_max: float = 0.06, warm_max: float = 0.03, cool_max: float = 0.04,
                 tol: float = 0.01, k: int = 4):
    """Sunlight, physically: on near-neutral surfaces (asphalt, concrete, carbon) the only tint
    allowed is the one real daylight gives. Surfaces in direct sun may turn slightly WARM, surfaces
    in shade (lit by the blue sky) slightly COOL; shade never turns warm, sun never turns cool,
    and no green/magenta tint anywhere. Chroma is relative to brightness, so a tint on a dark
    dash counts as much as on bright concrete.
    Added 2026-12-05: the light test run turned the shaded dash and the road orange (warm photos
    in the references; chroma-tol only sees large casts). Sun vs shade = brightness relative to
    the frame's mean (sunlit ground is brighter than average, cockpit/shadow darker)."""
    def rel(z):
        yy = luma(z)
        return torch.cat([z[:, 2:3] - yy, z[:, 0:1] - yy], 1) / (yy + 0.05)  # (cb, cr)
    lx = F.avg_pool2d(luma(x), k, k)
    cx, cy = F.avg_pool2d(rel(x), k, k), F.avg_pool2d(rel(y), k, k)
    neutral = (cx.abs().amax(1, keepdim=True) < sat_max).float()
    dc = cy - cx
    warm = (dc[:, 1:2] - dc[:, 0:1]) * 0.7071      # + = warmer (more red, less blue)
    tint = (dc[:, 1:2] + dc[:, 0:1]) * 0.7071      # green/magenta axis: never wanted
    # Relative to the frame's bright end (q90), not its mean: in cockpit views the mean is the dark
    # carbon, which made the dash top count as "sun" and turn brown (sun test run, 2026-12-05).
    q90 = torch.quantile(lx.flatten(1), 0.9, dim=1).view(-1, 1, 1, 1)
    r = lx / (q90 + 1e-3)
    sun = ((r - 0.55) / 0.3).clamp(0, 1) * ((lx - 0.15) / 0.2).clamp(0, 1)  # 0 = shade, 1 = direct sun
    hi = tol + warm_max * sun                       # shade: at most `tol` warmer
    lo = -(tol + cool_max * (1 - sun))              # sun: at most `tol` cooler
    bad = F.relu(warm - hi) + F.relu(lo - warm) + F.relu(tint.abs() - tol)
    return (bad * neutral).sum() / (neutral.sum() + 1.0)


def hue_loss(x, y, sat_min: float = 0.06, cos_tol: float = 0.99, k: int = 4):
    """Colours keep their hue: green foliage stays green, a red car stays red. Light may change
    brightness and saturation, and tint neutrals (neutral_loss), but not rotate hue. Penalises
    1 - cos(angle between input and output chroma) beyond ~8 degrees on coloured pixels.
    Added 2026-12-05: the sun test run turned Spa's trees autumn red/purple."""
    def rel(z):
        yy = luma(z)
        return torch.cat([z[:, 2:3] - yy, z[:, 0:1] - yy], 1) / (yy + 0.05)
    cx, cy = F.avg_pool2d(rel(x), k, k), F.avg_pool2d(rel(y), k, k)
    nx, ny = cx.norm(dim=1, keepdim=True), cy.norm(dim=1, keepdim=True)
    cos = (cx * cy).sum(1, keepdim=True) / (nx * ny + 1e-6)
    coloured = (nx > sat_min).float()
    return (F.relu(cos_tol - cos) * coloured).sum() / (coloured.sum() + 1.0)


def rel_chroma(z):
    yy = luma(z)
    return torch.cat([z[:, 2:3] - yy, z[:, 0:1] - yy], 1) / (yy + 0.05)


def blotch_loss(x, y, n_off: int = 4, sigma_c: float = 0.04, sigma_l: float = 0.12, w_luma: float = 0.3):
    """Anti-blotch (2026-12-05): two places whose INPUT has the same colour and brightness must get
    the same colour change. v2 painted warm/blue patches on the asphalt around the cars while the
    rest of the same asphalt stayed neutral: exactly a different edit for an identical input.
    Bilateral consistency over random offsets of 8..80 px (at 1/2 res): the weight is the input
    similarity (relative chroma and log-brightness, so sun and shade of one surface may differ);
    the penalty is the difference of the colour part of the edit (and a little of its brightness)."""
    xs, e = F.avg_pool2d(x, 2), F.avg_pool2d(y - x, 2)
    cx, lx = rel_chroma(xs), torch.log(luma(xs) + 0.02)
    el = luma(e)
    ec = e - el
    total, H2, W2 = x.new_zeros(()), xs.shape[2], xs.shape[3]
    for _ in range(n_off):
        r = random.uniform(4, 40)
        a = random.uniform(0, 2 * 3.14159265)
        dy, dx = int(round(r * np.sin(a))), int(round(r * np.cos(a)))
        if abs(dy) >= H2 or abs(dx) >= W2:
            continue
        sa = (slice(None), slice(None), slice(max(0, dy), H2 + min(0, dy)), slice(max(0, dx), W2 + min(0, dx)))
        sb = (slice(None), slice(None), slice(max(0, -dy), H2 + min(0, -dy)), slice(max(0, -dx), W2 + min(0, -dx)))
        dc = (cx[sa] - cx[sb]).pow(2).sum(1, keepdim=True) / sigma_c ** 2
        dl = (lx[sa] - lx[sb]).pow(2) / sigma_l ** 2
        wgt = torch.exp(-(dc + dl))
        diff = (ec[sa] - ec[sb]).abs().sum(1, keepdim=True) + w_luma * (el[sa] - el[sb]).abs()
        total = total + (wgt * diff).sum() / (wgt.sum() + 1.0)
    return total / n_off


def black_lift_loss(x, y, dark: float = 0.08, tol: float = 0.01):
    """Blacks stay black: dark paint, tyres, carbon and deep shadow may not turn milky (v2 lifted
    the dark car bodies). Only brightening of dark input pixels beyond `tol` is penalised."""
    lx, ly = luma(x), luma(y)
    w = (1.0 - lx / dark).clamp(0, 1)
    return (F.relu(ly - lx - tol) * w).sum() / (w.sum() + 1.0)


def tone_shift_loss(x, y, tol: float = 0.03, k: int = 32):
    """Hinge on large-scale BRIGHTNESS shifts: the low-pass luminance (k x k blocks) may move up
    to `tol` in log space (~3%); beyond that it is penalised. The light/detail edit must stay
    local (contact shadows, AO, texture) instead of re-exposing whole surfaces. Added after the
    2026-12-04 long run darkened flat signs (green Rolex board) and dense asphalt."""
    lx = torch.log(F.avg_pool2d(luma(x), k, k) + 0.02)
    ly = torch.log(F.avg_pool2d(luma(y), k, k) + 0.02)
    return F.relu((ly - lx).abs() - tol).mean()


def overshoot_loss(x, y, k: int = 5):
    """Anti-halo: luminance may not exceed the local max of the input neighbourhood nor fall
    below its local min (classic ringing/halo guard of sharpening filters). Added after the
    first detail trial drew bright halos along windscreen pillars and the dash."""
    lx, ly = luma(x), luma(y)
    hi = F.max_pool2d(lx, k, 1, k // 2)
    lo = -F.max_pool2d(-lx, k, 1, k // 2)
    return (F.relu(ly - hi) + F.relu(lo - ly)).mean()


def matte_loss(x, g):
    """v3 Reflejos: matte materials get no reinforced reflections. Foliage (green clearly dominant)
    and near-black surfaces (tyres, carbon, shadow) are the matte cases a racing frame is full of;
    glitter on leaves also shimmers in motion."""
    r, gg, b = x[:, 0:1], x[:, 1:2], x[:, 2:3]
    green = torch.sigmoid((gg - torch.maximum(r, b) - 0.02) * 60.0)
    dark = torch.sigmoid((0.10 - luma(x)) * 60.0)
    return (g * torch.clamp(green + dark, 0.0, 1.0)).mean()


def clip_loss(x, y_full, thr: float = 0.97):
    """v3 Reflejos: a reinforced highlight may not burn to white where the input was not white."""
    lx, ly = luma(x), luma(y_full)
    return (F.relu(ly - torch.clamp(lx, min=thr)) ).mean()


class CarSeg:
    """v3 Reflejos, training only: where the cars are (paint, glass), from torchvision's DeepLabV3
    ResNet-50 (BSD-3, VOC labels car/bus/motorbike). The first long run rewarded every highlight
    and put the reflections on white lines, kerbs, fences and sign letters; with this mask the
    reward counts only on cars and gloss elsewhere is penalised. The runtime never needs it: the
    network learns to recognise the cars itself."""

    def __init__(self, dev):
        from torchvision.models.segmentation import deeplabv3_resnet50, DeepLabV3_ResNet50_Weights
        self.m = deeplabv3_resnet50(weights=DeepLabV3_ResNet50_Weights.DEFAULT).to(dev).eval()
        for q in self.m.parameters():
            q.requires_grad_(False)
        self.mean = torch.tensor([0.485, 0.456, 0.406], device=dev).view(1, 3, 1, 1)
        self.std = torch.tensor([0.229, 0.224, 0.225], device=dev).view(1, 3, 1, 1)

    @torch.no_grad()
    def __call__(self, x):
        p = self.m((x - self.mean) / self.std)["out"].softmax(1)
        car = (p[:, 6:7] + p[:, 7:8] + p[:, 14:15]).clamp(0, 1)   # bus, car, motorbike
        return F.max_pool2d(car, 5, 1, 2)                          # include the silhouette's edge


def with_spec(t):
    """Input of the reflections judge: the picture plus its own local highlights (wide ring, x4)."""
    return torch.cat([t, 4.0 * spec_map(t, wide=True)], 1)


def new_edge_loss(x, y, k: float = 30.0):
    """No new edges: the edit (y - x) may only change sharply where the input already has an edge.
    Blocks of colour and smears (light run of 2026-12-05) are exactly edges of the edit on flat
    or finely textured input. Weighted by exp(-k |grad x|)."""
    e = y - x
    lx = x.mean(1, keepdim=True)
    gx_e, gy_e = e.diff(dim=3).abs().sum(1, keepdim=True), e.diff(dim=2).abs().sum(1, keepdim=True)
    gx_x, gy_x = lx.diff(dim=3).abs(), lx.diff(dim=2).abs()
    return (gx_e * torch.exp(-k * gx_x)).mean() + (gy_e * torch.exp(-k * gy_x)).mean()


def tv(grid):
    """Smoothness of the grid along every axis that has more than one cell (a 1x1 spatial grid
    would otherwise take the mean of an empty tensor -> NaN)."""
    total = grid.new_zeros(())
    for dim in (2, 3, 4):  # luminance bins, grid rows, grid cols
        if grid.shape[dim] > 1:
            total = total + grid.diff(dim=dim).abs().mean()
    return total


def save_samples(net, fixed, path: Path, fixed_depth=None):
    net.eval()
    with torch.no_grad():
        y = net(fixed, fixed_depth) if isinstance(net, (LightNet, PhotoNet)) else net(fixed)
    net.train()
    rows = [torch.cat([fixed[i], y[i]], dim=2) for i in range(fixed.shape[0])]  # before | after
    img = torch.cat(rows, dim=1).clamp(0, 1).mul(255).byte().permute(1, 2, 0).cpu().numpy()
    Image.fromarray(img).save(path, quality=92)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dataset", default="D:/MDT-dataset")
    ap.add_argument("--refs", default="D:/MDT-refs")
    ap.add_argument("--cache", default="D:/MDT-cache/look")
    ap.add_argument("--runs", default=str(Path(__file__).resolve().parents[1] / "runs"))
    ap.add_argument("--steps", type=int, default=20000)
    ap.add_argument("--batch", type=int, default=4)
    ap.add_argument("--lr", type=float, default=1e-4)
    ap.add_argument("--w-tv", type=float, default=1.0)
    ap.add_argument("--w-id", type=float, default=0.3)
    ap.add_argument("--grid", type=int, default=4, help="spatial grid cells per side (4 = mostly global look)")
    ap.add_argument("--model", choices=["detail", "grid", "light", "photo", "photo4"], default="detail", help="detail = texture + light, hue kept (stage 2); grid = colour/tone grade (stage 1)")
    ap.add_argument("--w-ssim", type=float, default=1.0, help="keep luminance structure (1 - SSIM)")
    ap.add_argument("--w-contrast", type=float, default=4.0, help="penalise losing local contrast (haze)")
    ap.add_argument("--w-chroma", type=float, default=20.0, help="penalise large-scale colour casts beyond a small tolerance")
    ap.add_argument("--w-overshoot", type=float, default=20.0, help="anti-halo: output may not leave the local min/max of the input")
    ap.add_argument("--chroma-tol", type=float, default=0.04, help="colour-cast tolerance of the chroma loss (light model: 0.07, light may be warm/cool)")
    ap.add_argument("--w-dlow", type=float, default=0.0, help="light model: weight of the low-resolution 'light' discriminator (judges illumination, not texture)")
    ap.add_argument("--w-static", type=float, default=0.0, help="light model: real consecutive frames, effect must not change where the image does not")
    ap.add_argument("--w-newedge", type=float, default=0.0, help="light model: penalise edges of the edit where the input has none (anti-blocks)")
    ap.add_argument("--w-neutral", type=float, default=0.0, help="light model: neutral surfaces get only daylight tints (warm in sun, cool in shade)")
    ap.add_argument("--w-hue", type=float, default=0.0, help="light model: coloured pixels keep their hue (foliage stays green)")
    ap.add_argument("--max-m", type=float, default=None, help="light model: bound of |M - I| (default light_model.MAX_M)")
    ap.add_argument("--max-o", type=float, default=None, help="light model: bound of the colour offset")
    ap.add_argument("--max-d", type=float, default=None, help="light model: bound of the luma detail")
    ap.add_argument("--max-g", type=float, default=None, help="photo model: bound of the material gloss gain")
    ap.add_argument("--w-blotch", type=float, default=0.0, help="anti-blotch: same input colour+brightness -> same colour change")
    ap.add_argument("--w-black", type=float, default=0.0, help="blacks stay black (no milky dark paint / tyres / shadow)")
    ap.add_argument("--w-dglob", type=float, default=0.0, help="weight of the whole-frame global-light discriminator (128x72)")
    ap.add_argument("--w-gloss", type=float, default=0.05, help="photo model: sparsity of the gloss map (|g|)")
    ap.add_argument("--gloss-pos", action="store_true", help="photo model v3 Reflejos: g >= 0 (only reinforce reflections), wide highlight ring")
    ap.add_argument("--init", default=None, help="start G from this checkpoint (e.g. the v3 look_G_20000.pt)")
    ap.add_argument("--w-glossr", type=float, default=0.0, help="v3 Reflejos: reward for reinforcing the input's own highlights (g * spec)")
    ap.add_argument("--w-dspec", type=float, default=0.0, help="v3 Reflejos: weight of the reflections judge (RGB + highlight map vs real photos)")
    ap.add_argument("--w-matte", type=float, default=0.0, help="v3 Reflejos: no reflections on foliage and near-black surfaces")
    ap.add_argument("--w-clip", type=float, default=0.0, help="v3 Reflejos: reinforced highlights may not burn to white")
    ap.add_argument("--car-seg", action="store_true", help="v3 Reflejos: reward reflections on cars only (DeepLabV3 mask, training only)")
    ap.add_argument("--w-offcar", type=float, default=0.0, help="v3 Reflejos with --car-seg: penalise gloss outside the cars")
    ap.add_argument("--v4-lr-mult", type=float, default=5.0, help="v4: learning-rate multiplier of the new layers (geometry, AO, sun)")
    ap.add_argument("--w-ao", type=float, default=0.0, help="v4: pull the contact shadows towards the physical target computed from Depth Anything (training only)")
    ap.add_argument("--ao-gain", type=float, default=1.0, help="v4: strength of that target (1 = depth_light.py defaults)")
    ap.add_argument("--w-sunmin", type=float, default=0.0, help="v4: keep the direct sun active (a >= --sun-min on non-sky pixels); the judges pick its direction")
    ap.add_argument("--sun-min", type=float, default=0.10)
    ap.add_argument("--w-geo", type=float, default=2.0, help="v4 (photo4): distil the geometry head from Depth Anything (training only)")
    ap.add_argument("--w-offpeak", type=float, default=0.0, help="v3 Reflejos with --car-seg: penalise the strongest VISIBLE off-car gloss (top 0.5%% of g*spec per frame: HUD text, railings)")
    ap.add_argument("--w-gm", type=float, default=0.0, help="v5: penalise green/magenta colour shifts (mean + worst 0.5 %% per frame: the magenta spots)")
    ap.add_argument("--w-tint", type=float, default=0.0, help="v5 (photo4): sun tint only warm/neutral, no green/magenta/blue cast")
    ap.add_argument("--w-lstable", type=float, default=0.0, help="v5 (photo4, needs --w-static): light factor and sun direction stable between consecutive frames")
    ap.add_argument("--w-dino", type=float, default=0.0, help="v5 (photo4): distil DINOv2 ViT-S/14 patch features into the 1/16 features (material/scene understanding, training only)")
    ap.add_argument("--keep", default=None, help="v3 Reflejos: frozen own model whose light, colour and texture must be kept (anchor)")
    ap.add_argument("--w-keep", type=float, default=0.0, help="weight of the anchor to --keep (light field m and texture d)")
    ap.add_argument("--tone-tol", type=float, default=0.03, help="large-scale brightness change allowed before the tone loss (log)")
    ap.add_argument("--depth-dropout", type=float, default=0.0, help="light model: per-sample probability of replacing depth by 0.5 (runtime without the depth engine)")
    ap.add_argument("--no-depth", action="store_true", help="light model without the depth input")
    ap.add_argument("--depth-model", default=str(Path(__file__).resolve().parents[2] / "AiDepth" / "depth_anything_v2_vits.onnx"))
    ap.add_argument("--w-tone", type=float, default=20.0, help="penalise large-scale brightness shifts beyond ~3%% (keeps the edit local)")
    ap.add_argument("--ref-weights", default="openverse=0.70,commons=0.15,comma2k19=0.15,*=0.1", help="sampling weight per reference source folder")
    ap.add_argument("--w-temp", type=float, default=1.0)
    ap.add_argument("--temp-margin", type=int, default=64, help="pixels next to the borders excluded from the shift-equivariance loss")
    ap.add_argument("--temp-gap", type=int, default=2, help="frame distance inside a clip for the temporal loss")
    ap.add_argument("--ref-min-luma", type=float, default=0.27, help="drop dark (night) references; 0 keeps all")
    ap.add_argument("--sample-every", type=int, default=500)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--smoke", action="store_true", help="tiny run to check the pipeline end to end")
    args = ap.parse_args()
    if args.smoke:
        args.steps, args.sample_every = min(args.steps, 200), 100

    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    cache = Path(args.cache)
    t0 = time.time()
    pairs = build_lmu_pairs(Path(args.dataset), cache, args.temp_gap)
    refs = build_refs(Path(args.refs), cache, args.ref_min_luma)
    print(f"datos: {len(pairs)} pares LMU, {len(refs)} referencias reales ({time.time() - t0:.0f} s de caché) | {dev}")
    if len(pairs) < 8 or len(refs) < 8:
        print("Faltan datos (mínimo 8 pares LMU y 8 referencias).", file=sys.stderr)
        return 1

    run = Path(args.runs) / time.strftime("look_%Y%m%d_%H%M%S")
    run.mkdir(parents=True, exist_ok=True)
    (run / "args.json").write_text(json.dumps(vars(args), indent=2))

    depth = None
    if args.model == "photo":
        args.no_depth = True  # runtime has no depth engine: v3 is trained for exactly that
    # v4: depth is the TEACHER of the geometry head, never an input (the game has no depth engine).
    if args.model == "photo4" or (args.model == "light" and not args.no_depth):
        t1 = time.time()
        depth = build_depth(pairs, cache, Path(args.depth_model))
        print(f"profundidad: {len(depth)} frames ({time.time() - t1:.0f} s)")
    masks = build_car_masks(pairs, cache, dev) if args.car_seg else None
    lmu = DataLoader(LmuPairs(pairs, depth=depth, masks=masks), batch_size=args.batch, shuffle=True, drop_last=True,
                     num_workers=args.workers, persistent_workers=args.workers > 0)
    ref_w = {k.strip(): float(v) for k, v in (kv.split("=") for kv in args.ref_weights.split(",") if "=" in kv)}
    real_ds = RealCrops(refs, 10**9, ref_w)
    print("referencias:", real_ds.describe())
    real = DataLoader(real_ds, batch_size=args.batch * 2, num_workers=args.workers,
                      persistent_workers=args.workers > 0)
    real_it = iter(real)

    if args.model == "detail":
        G = DetailNet().to(dev)  # detail + light, hue preserved (stage 2)
    elif args.model == "light":
        kw = {k: v for k, v in (("max_m", args.max_m), ("max_o", args.max_o), ("max_d", args.max_d)) if v is not None}
        G = LightNet(use_depth=not args.no_depth, **kw).to(dev)  # colour of light + local tone (v2)
    elif args.model in ("photo", "photo4"):
        kw = {k: v for k, v in (("max_m", args.max_m), ("max_o", args.max_o), ("max_d", args.max_d), ("max_g", args.max_g)) if v is not None}
        if args.model == "photo4":
            args.gloss_pos = True
            G = PhotoNet4(**kw).to(dev)  # v4: v3 Reflejos + geometry, contact shadows, direct sun
        else:
            G = PhotoNet(gloss_pos=args.gloss_pos, **kw).to(dev)  # v3: light + colour + texture + material gloss, one model
        if args.init:
            ck0 = torch.load(args.init, map_location=dev)
            missing, _ = G.load_state_dict(ck0["G"], strict=args.model != "photo4")
            if missing:
                print("nuevas capas v4 (sin inicializar desde --init):", sorted({k.split(".")[0] for k in missing}))
            if args.gloss_pos and not ck0.get("args", {}).get("gloss_pos"):
                # The old gloss channels were trained for tanh (signed): restart them at g ~ 0.
                with torch.no_grad():
                    G.head_d.weight[4:].zero_()
                    G.head_d.bias[4:].zero_()
            if args.model == "photo4" and args.w_tint > 0:
                # v4's tint learnt R = G = -0.15 with tanh saturated (no gradient left to fix it):
                # restart the tint outputs at neutral, the sun direction is kept.
                with torch.no_grad():
                    G.sun.weight[3:].zero_()
                    G.sun.bias[3:].zero_()
            print(f"G inicial: {args.init} (paso {ck0.get('step')})")
    else:
        G = LookNet(grid_hw=(args.grid, args.grid)).to(dev)  # colour/tone grade (stage 1)
    D = PatchD().to(dev)
    # Low-resolution "light" judge: sees 4x-downsampled crops, i.e. how light and shade are
    # distributed, not texture (stage 3, 2026-12-05).
    D_low = PatchD().to(dev) if args.w_dlow > 0 else None
    # Whole-frame "global light" judge (v3): the entire picture at 128x72 vs whole real photos.
    D_glob = PatchD().to(dev) if args.w_dglob > 0 else None
    # Anchor (v3 Reflejos, user 2026-12-05: "que no pierda las otras propiedades"): our own v3
    # model, frozen; the new one must keep its light/colour field and texture and only add gloss.
    T = None
    if args.keep and args.w_keep > 0:
        ckt = torch.load(args.keep, map_location=dev)
        ta = ckt.get("args", {})
        T = PhotoNet(gloss_pos=bool(ta.get("gloss_pos")),
                     **{k: ta[k] for k in ("max_m", "max_o", "max_d", "max_g") if ta.get(k) is not None}).to(dev).eval()
        T.load_state_dict(ckt["G"])
        for q in T.parameters():
            q.requires_grad_(False)
    # Reflections judge (v3 Reflejos): crops with their highlight map, so it learns how real paint,
    # glass and wet tarmac highlights look next to matte grass, fabric and carbon.
    D_spec = PatchD(in_ch=4).to(dev) if args.w_dspec > 0 else None
    glob_it = None
    if D_glob is not None:
        glob_it = iter(DataLoader(RealGlobal(refs, 10**9, ref_w), batch_size=args.batch, num_workers=2,
                                  persistent_workers=True))
    # v5: DINOv2 ViT-S/14 (Apache-2.0) as a training-only teacher of scene/material understanding.
    # A 1x1 projection (not part of G, never exported) maps our 1/16 features to its 384-d patch
    # features; cosine distillation makes the encoder tell paint, glass, carbon, fabric, grass...
    dino = dino_proj = None
    if args.w_dino > 0:
        if args.model != "photo4":
            raise SystemExit("--w-dino solo con --model photo4")
        from dinov2_teacher import DIM as DINO_DIM, DinoS14
        dino = DinoS14().to(dev)
        dino_proj = torch.nn.Conv2d(96, DINO_DIM, 1).to(dev)
    if args.model == "photo4":
        # The new v4 layers start from zero on top of a trained v3: let them move faster.
        new = [p for n_, p in G.named_parameters() if n_.startswith(("head_v4", "sun"))]
        old = [p for n_, p in G.named_parameters() if not n_.startswith(("head_v4", "sun"))]
        if dino_proj is not None:
            new += list(dino_proj.parameters())
        opt_g = torch.optim.Adam([{"params": old}, {"params": new, "lr": args.lr * args.v4_lr_mult}],
                                 lr=args.lr, betas=(0.5, 0.999))
    else:
        opt_g = torch.optim.Adam(G.parameters(), lr=args.lr, betas=(0.5, 0.999))
    d_params = (list(D.parameters()) + (list(D_low.parameters()) if D_low is not None else [])
                + (list(D_glob.parameters()) if D_glob is not None else [])
                + (list(D_spec.parameters()) if D_spec is not None else []))
    opt_d = torch.optim.Adam(d_params, lr=args.lr, betas=(0.5, 0.999))
    fixed_ds = LmuPairs(pairs, augment=False, depth=depth)  # fixed preview frames: never flipped
    fidx = list(range(0, len(pairs), max(1, len(pairs) // 4)))[:4]
    fixed = torch.stack([fixed_ds[i][0] for i in fidx]).to(dev)
    fixed_depth = torch.stack([fixed_ds[i][2] for i in fidx]).to(dev) if depth else None
    save_samples(G, fixed, run / "sample_00000.jpg", fixed_depth)

    step, t_log = 0, time.time()
    log = (run / "log.jsonl").open("a", encoding="utf-8")
    while step < args.steps:
        for xa, xb, da, db, ma in lmu:
            xa, xb = xa.to(dev, non_blocking=True), xb.to(dev, non_blocking=True)
            da, db = (da.to(dev, non_blocking=True), db.to(dev, non_blocking=True)) if depth else (None, None)
            if da is not None and args.depth_dropout > 0:
                # Same frame pair loses depth together: the runtime has depth for the whole clip or not at all.
                keep = (torch.rand(da.shape[0], 1, 1, 1, device=dev) >= args.depth_dropout).float()
                da = da * keep + 0.5 * (1 - keep)
                db = db * keep + 0.5 * (1 - keep)
            yr = next(real_it).to(dev, non_blocking=True)

            if args.model == "detail":
                ya, aux = G(xa, return_aux=True)
            elif args.model == "photo4":
                ya, aux = G(xa, None, return_aux=True)
            elif args.model in ("light", "photo"):
                ya, aux = G(xa, da, return_aux=True)
            else:
                ya, grid_a = G(xa, return_grid=True)
                low_b = F.interpolate(xb, size=(LOW_H, LOW_W), mode="bilinear", align_corners=False, antialias=True)
                grid_b = G.grid_net(low_b)
            fake = random_crops(ya, 2)

            # D step (LSGAN)
            opt_d.zero_grad(set_to_none=True)
            loss_d = ((D(yr) - 1) ** 2).mean() + (D(fake.detach()) ** 2).mean()
            if D_low is not None:
                lo = lambda t: F.avg_pool2d(t, 4)
                loss_d = loss_d + ((D_low(lo(yr)) - 1) ** 2).mean() + (D_low(lo(fake.detach())) ** 2).mean()
            if D_glob is not None:
                yg = next(glob_it).to(dev, non_blocking=True)
                loss_d = loss_d + ((D_glob(yg) - 1) ** 2).mean() + (D_glob(to_global(ya).detach()) ** 2).mean()
            if D_spec is not None:
                loss_d = loss_d + ((D_spec(with_spec(yr)) - 1) ** 2).mean() + (D_spec(with_spec(fake.detach())) ** 2).mean()
            loss_d.backward()
            opt_d.step()

            # G step
            opt_g.zero_grad(set_to_none=True)
            adv = ((D(fake) - 1) ** 2).mean()
            if D_low is not None:
                adv = adv + args.w_dlow * ((D_low(F.avg_pool2d(fake, 4)) - 1) ** 2).mean()
            if D_glob is not None:
                adv = adv + args.w_dglob * ((D_glob(to_global(ya)) - 1) ** 2).mean()
            if D_spec is not None:
                adv = adv + args.w_dspec * ((D_spec(with_spec(fake)) - 1) ** 2).mean()
            l_glossr = l_matte = l_clip = l_keep = l_offcar = l_offpeak = xa.new_zeros(())
            if T is not None:
                with torch.no_grad():
                    _, aux_t = T(xa, None, return_aux=True)
                l_keep = (aux["m"] - aux_t["m"]).abs().mean() + 2.0 * (aux["d"] - aux_t["d"]).abs().mean()
                if args.model == "photo4" and "g" in aux_t:
                    # v4 builds on v3 Reflejos: keep its car reflections too (gloss is up to 2.5, scale down).
                    l_keep = l_keep + 0.2 * (aux["g"] - aux_t["g"]).abs().mean()
            l_blotch = blotch_loss(xa, ya) if args.w_blotch > 0 else xa.new_zeros(())
            l_black = black_lift_loss(xa, ya) if args.w_black > 0 else xa.new_zeros(())
            l_static = xa.new_zeros(())
            l_edge = new_edge_loss(xa, ya) if args.w_newedge > 0 else xa.new_zeros(())
            l_neutral = neutral_loss(xa, ya) if args.w_neutral > 0 else xa.new_zeros(())
            l_hue = hue_loss(xa, ya) if args.w_hue > 0 else xa.new_zeros(())
            l_geo = l_ao = l_sunmin = l_lstable = l_tint = l_dino = xa.new_zeros(())
            # v5: colour changes only along daylight axes (no magenta/green spots).
            l_gm = green_magenta_loss(xa, aux["base"].clamp(0, 1)) if args.w_gm > 0 else xa.new_zeros(())
            if args.model == "photo4":
                if args.w_tint > 0:
                    l_tint = sun_tint_loss(aux["tint"])
                if dino is not None:
                    with torch.no_grad():
                        ft = dino(xa)                                              # (B,384,27,48)
                    fs = dino_proj(aux["f4"])
                    if fs.shape[-2:] != ft.shape[-2:]:
                        fs = F.interpolate(fs, size=ft.shape[-2:], mode="bilinear", align_corners=False)
                    l_dino = 1.0 - (F.normalize(fs, dim=1) * ft).sum(1).mean()
            if args.model == "photo4" and da is not None:
                # Geometry head vs Depth Anything (cached log-disparity feature, same 0..1 scale).
                zt = F.avg_pool2d(da, 2)
                l_geo = (aux["z"] - zt).abs().mean()
                # The judges alone switched the new effects off (run look_20261206_051441: shadows
                # ~0.05 %, sun a ~0.001). Physical target for the contact shadows: the same depth
                # darkening computed on the teacher depth with depth_light.py's strengths.
                # Directional (from above) since the isotropic one drew halos: see photo4_model.py.
                ztf = G._blur(zt, G.k_f)
                nearT = ((ztf - 0.15) / 0.15).clamp(0.0, 1.0)
                aoT = torch.exp(-args.ao_gain * 25.0 * G.contact_occ(ztf) * nearT).clamp(0.55, 1.0)
                l_ao = (aux["ao"] - aoT).abs().mean()
                # Direct sun kept on where there is geometry (not sky / far background).
                l_sunmin = (F.relu(args.sun_min - aux["a"]) * nearT).mean()
            if args.model in ("light", "photo", "photo4"):
                mm, det = aux["m"], aux["d"]
                # Per-region transform must be smooth; edits stay moderate.
                l_tv = mm.diff(dim=2).abs().mean() + mm.diff(dim=3).abs().mean()
                l_id = mm.abs().mean() + 2.0 * det.abs().mean()
                if "g" in aux:
                    l_id = l_id + args.w_gloss * aux["g"].abs().mean()
                    if args.gloss_pos:
                        if masks is not None:
                            # Cached masks are dilated 2 px; erode them ~2 px inside the silhouette:
                            # the road right next to a dark car looked like a highlight and got a
                            # white rim (pilot 4), so the outline counts as "off car".
                            car = -F.max_pool2d(-ma.to(dev, non_blocking=True), 9, 1, 4)
                            # Means over car / non-car pixels: cars are ~3 % of a frame, a plain
                            # mean made the reward vanish next to the off-car penalty (pilot 3).
                            l_glossr = -(aux["g"] * aux["spec"] * car).sum() / (car.sum() + 1.0)
                            l_offcar = (aux["g"] * (1.0 - car)).sum() / ((1.0 - car).sum() + 1.0)
                            if args.w_offpeak > 0:
                                # The mean above hardly sees small bright UI / railings: the game HUD
                                # got white rims and washed-out labels (run look_20261205_233425).
                                # Penalise the worst visible off-car gloss of every frame instead.
                                vis = (aux["g"] * aux["spec"] * (1.0 - car)).flatten(1)
                                k = max(1, vis.shape[1] // 200)
                                l_offpeak = vis.topk(k, dim=1).values.mean()
                        else:
                            l_glossr = -(aux["g"] * aux["spec"]).mean()
                        l_matte = matte_loss(xa, aux["g"]) if args.w_matte > 0 else l_matte
                        l_clip = clip_loss(xa, aux["base"] + aux["g"] * aux["spec"]) if args.w_clip > 0 else l_clip
                dy, dx = random.randint(1, 7), random.randint(1, 7)
                ys = G(xa[:, :, dy:, dx:], da[:, :, dy:, dx:] if da is not None else None)
                m = args.temp_margin
                l_temp = (ys[:, :, m:-m, m:-m] - ya[:, :, dy + m:-m, dx + m:-m]).abs().mean()
                if args.w_static > 0:
                    # Real consecutive frames: where the image does not change, the effect must not.
                    if args.model == "photo4" and args.w_lstable > 0:
                        yb, aux_b = G(xb, None, return_aux=True)
                    else:
                        yb = G(xb, db)
                    static = ((xb - xa).abs().amax(1, keepdim=True) < 2 / 255).float()
                    l_static = (((yb - ya) - (xb - xa)).abs() * static).sum() / (static.sum() * 3 + 1.0)
                    if args.model == "photo4" and args.w_lstable > 0:
                        # v5 (user 2026-12-06: "manchas y parpadeo"): the sun/shadow factor and the sun
                        # direction may only change where the picture does (at 1/2 res, where they live).
                        st2 = 1.0 - F.max_pool2d(F.avg_pool2d(1.0 - static, 2), 3, 1, 1)   # eroded static mask
                        lab = (aux_b["ao"] * aux_b["sun"] - aux["ao"] * aux["sun"]).abs()
                        l_lstable = ((lab * st2).sum() / (st2.sum() * 3 + 1.0)
                                     + (aux_b["l"] - aux["l"]).abs().mean() + (aux_b["tint"] - aux["tint"]).abs().mean())
            elif args.model == "detail":
                log_s, det = aux["log_s"], aux["d"]
                # Light field must be smooth; edits stay moderate.
                l_tv = log_s.diff(dim=2).abs().mean() + log_s.diff(dim=3).abs().mean()
                l_id = log_s.abs().mean() + 2.0 * det.abs().mean()
                # Stability under motion: shift the input a few pixels, the output must shift the
                # same way without the generated detail changing (prevents shimmering/boiling).
                dy, dx = random.randint(1, 7), random.randint(1, 7)
                ys = G(xa[:, :, dy:, dx:])
                # Compare only away from the borders: penalising the band next to them taught the
                # net to switch itself off near every edge (margin was 16 before 2026-12-04).
                m = args.temp_margin
                l_temp = (ys[:, :, m:-m, m:-m] - ya[:, :, dy + m:-m, dx + m:-m]).abs().mean()
            else:
                l_tv, l_id, l_temp = tv(grid_a), grid_a.abs().mean(), (grid_a - grid_b).abs().mean()
            l_ssim, l_con = 1.0 - ssim_luma(xa, ya), contrast_loss(xa, ya)
            l_chroma = chroma_shift_loss(xa, ya, tol=args.chroma_tol)
            # v3 Reflejos: the anti-halo rule judges everything but the reinforced reflections
            # (a highlight above its neighbourhood is exactly what they are); clip_loss guards them.
            l_over = overshoot_loss(xa, aux["base"].clamp(0, 1)) if args.gloss_pos else overshoot_loss(xa, ya)
            l_tone = tone_shift_loss(xa, ya, tol=args.tone_tol) if args.model in ("detail", "light", "photo", "photo4") else xa.new_zeros(())
            loss_g = (adv + args.w_tv * l_tv + args.w_id * l_id + args.w_temp * l_temp
                      + args.w_ssim * l_ssim + args.w_contrast * l_con + args.w_chroma * l_chroma
                      + args.w_overshoot * l_over + args.w_tone * l_tone + args.w_static * l_static
                      + args.w_newedge * l_edge + args.w_neutral * l_neutral + args.w_hue * l_hue
                      + args.w_blotch * l_blotch + args.w_black * l_black
                      + args.w_glossr * l_glossr + args.w_matte * l_matte + args.w_clip * l_clip
                      + args.w_keep * l_keep + args.w_offcar * l_offcar + args.w_offpeak * l_offpeak + args.w_geo * l_geo
                      + args.w_ao * l_ao + args.w_sunmin * l_sunmin
                      + args.w_gm * l_gm + args.w_tint * l_tint + args.w_lstable * l_lstable + args.w_dino * l_dino)
            loss_g.backward()
            opt_g.step()

            step += 1
            if step % 50 == 0 or step == 1:
                rec = {"step": step, "d": loss_d.item(), "adv": adv.item(), "tv": l_tv.item(), "id": l_id.item(),
                       "temp": l_temp.item(), "ssim": l_ssim.item(), "con": l_con.item(), "chroma": l_chroma.item(), "over": l_over.item(), "tone": l_tone.item(), "static": l_static.item(), "edge": l_edge.item(), "neutral": l_neutral.item(), "hue": l_hue.item(), "blotch": l_blotch.item(), "black": l_black.item(), "gspec": -l_glossr.item(), "keep": l_keep.item(), "offcar": l_offcar.item(), "offpeak": l_offpeak.item(), "geo": l_geo.item(), "ao": l_ao.item(), "sunmin": l_sunmin.item(), "gm": l_gm.item(), "tint": l_tint.item(), "lstable": l_lstable.item(), "dino": l_dino.item(), "matte": l_matte.item(), "clip": l_clip.item(),
                       "s_per_step": (time.time() - t_log) / (50 if step > 1 else 1)}
                t_log = time.time()
                log.write(json.dumps(rec) + "\n")
                log.flush()
                print(" ".join(f"{k}={v:.4f}" if isinstance(v, float) else f"{k}={v}" for k, v in rec.items()))
                if not all(np.isfinite(v) for v in rec.values()):
                    print("NaN/inf en las pérdidas: abortando", file=sys.stderr)
                    return 2
            if step % args.sample_every == 0 or step == args.steps:
                save_samples(G, fixed, run / f"sample_{step:05d}.jpg", fixed_depth)
                ck = {"G": G.state_dict(), "step": step, "args": vars(args)}
                torch.save(ck, run / "look_G.pt")
                # Keep every checkpoint: the best one is not always the last (light run 2026-12-05).
                torch.save(ck, run / f"look_G_{step:05d}.pt")
            if step >= args.steps:
                break
    print(f"OK: {run}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
