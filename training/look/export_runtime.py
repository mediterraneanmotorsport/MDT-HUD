"""Exports a trained DetailNet (look_G.pt) to the runtime weight blob used by the MDT-FX
"Realismo IA" pass (src-tauri/src/realism_fx.rs, DX11 compute shaders).

Blob layout (little endian):
  8 bytes  magic  b"MDTRL2\\0\\0"
  4 x u32  channel widths c1..c4 (24, 32, 48, 64)
  u32      float count N
  N x f32  every tensor of the state_dict, in state_dict order (conv weight [Cout,Cin,3,3], bias)

--ref writes a test vector for `lm-overlay.exe --realism-selftest`: the network input (net-res
RGB image, PNG) plus PyTorch's log_s and d, so the HLSL port can be checked number for number.

Usage:
  python training/look/export_runtime.py training/runs/<run> --out src-tauri/assets/realism_detail.bin
  python training/look/export_runtime.py training/runs/<run> --ref <frame.png> --ref-out D:/MDT-cache/realism_ref
"""
import argparse
import struct
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from detail_model import DetailNet  # noqa: E402
from light_model import LightNet  # noqa: E402
from photo_model import PhotoNet  # noqa: E402
from photo4_model import PhotoNet4  # noqa: E402

LIGHT_ORDER = ["e1.0", "e2.0", "e3.0", "e4.0"] + [f"mid.{i}.{ab}" for i in range(3) for ab in "ab"] +               ["d3.0", "d2.0", "d1.0", "head_m", "head_d"]

PHOTO_ORDER = (["e1.0", "e2.0", "e3.0", "e4.0", "m4.a", "m4.b", "e5.0"] + [f"mid.{i}.{ab}" for i in range(2) for ab in "ab"] + ["d4.0", "d3.0", "d2.0", "d1.0", "head_m", "head_d"])

ORDER = ["e1.0", "e2.0", "e3.0", "e4.0", "mid.0.a", "mid.0.b", "mid.1.a", "mid.1.b",
         "d3.0", "d2.0", "d1.0", "head_s", "head_d"]


def half_like_shader(x: torch.Tensor) -> torch.Tensor:
    """The shader's 2x antialiased downsample: taps 1/8,3/8,3/8,1/8 at 2i-1..2i+2, renormalised at
    the borders. Must equal F.interpolate(scale 0.5, bilinear, antialias=True)."""
    k = torch.tensor([1, 3, 3, 1], dtype=x.dtype) / 8

    def axis(t, dim):
        n = t.shape[dim]
        out = []
        for i in range(n // 2):
            idx = [2 * i - 1, 2 * i, 2 * i + 1, 2 * i + 2]
            w = torch.stack([k[j] if 0 <= idx[j] < n else torch.zeros(()) for j in range(4)])
            acc = sum(w[j] * t.select(dim, idx[j]) for j in range(4) if 0 <= idx[j] < n)
            out.append(acc / w.sum())
        return torch.stack(out, dim)
    return axis(axis(x, 2), 3)


def export_light(args) -> int:
    """LightNet (v2) -> MDTLN1 blob (src-tauri/assets/realism_light.bin):
      8 bytes magic b"MDTLN1\0\0", 4 x u32 channels (32, 48, 64, 96), 3 x f32 bounds (max_m, max_o,
      max_d), u32 float count N, N x f32 (state_dict order, LIGHT_ORDER).
    --ref: input.png (net size) + y_rgb8.raw = PyTorch output with depth 0.5 (runtime without the
    depth engine), for `lm-overlay.exe --realism-selftest` with MDT_REALISM_MODEL=1."""
    ck = torch.load(Path(args.run) / (args.ckpt or "look_G.pt"), map_location="cpu")
    a = ck.get("args", {})
    kw = {k: a[k] for k in ("max_m", "max_o", "max_d") if a.get(k) is not None}
    net = LightNet(**kw).eval()
    net.load_state_dict(ck["G"])
    sd = net.state_dict()
    names = list(sd.keys())
    expect = [f"{n}.{t}" for n in LIGHT_ORDER for t in ("weight", "bias")]
    assert names == expect, f"unexpected layer order: {names}"
    flat = torch.cat([sd[n].flatten().float() for n in names]).numpy().astype("<f4")
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("wb") as f:
        f.write(b"MDTLN1" + bytes(2))
        f.write(struct.pack("<4I", 32, 48, 64, 96))
        f.write(struct.pack("<3f", net.max_m, net.max_o, net.max_d))
        f.write(struct.pack("<I", flat.size))
        f.write(flat.tobytes())
    print(f"{out}: {flat.size} floats ({out.stat().st_size / 1e6:.2f} MB) from {args.run} step {ck.get('step')}"
          f" | bounds m {net.max_m} o {net.max_o} d {net.max_d}")
    if args.ref:
        ro = Path(args.ref_out)
        ro.mkdir(parents=True, exist_ok=True)
        img = Image.open(args.ref).convert("RGB").resize((args.net_w, args.net_h), Image.LANCZOS)
        img.save(ro / "input.png")
        x = torch.from_numpy(np.asarray(img, np.float32) / 255).permute(2, 0, 1)[None]
        with torch.no_grad():
            y = net(x, None)
        (y[0].permute(1, 2, 0).numpy() * 255).round().clip(0, 255).astype(np.uint8).tofile(ro / "y_rgb8.raw")
        print(f"ref: {ro} mean |y - x| {(y - x).abs().mean() * 255:.2f}/255")
    return 0


def export_photo(args) -> int:
    """PhotoNet (v3, one model: light + colour + texture + material gloss) -> MDTPN1 blob
    (src-tauri/assets/realism_photo.bin):
      8 bytes magic b"MDTPN1\0\0", 5 x u32 channels (32, 48, 64, 96, 128), 4 x f32 bounds (max_m,
      max_o, max_d, max_g), u32 float count N, N x f32 (state_dict order, PHOTO_ORDER).
    Magic MDTPN2 = v3 Reflejos (trained with --gloss-pos): g = max_g * sigmoid(8 r - 4) >= 0 and the
    highlight map uses the wide ring (2 + 6 px); same layout otherwise.
    --ref: input.png (net size) + y_rgb8.raw = PyTorch output, for `lm-overlay.exe --realism-selftest`
    with MDT_REALISM_MODEL=3. --test-random: random heads (runtime check before a model is trained)."""
    ck = torch.load(Path(args.run) / (args.ckpt or "look_G.pt"), map_location="cpu")
    a = ck.get("args", {})
    kw = {k: a[k] for k in ("max_m", "max_o", "max_d", "max_g") if a.get(k) is not None}
    net = PhotoNet(gloss_pos=bool(a.get("gloss_pos")), **kw).eval()
    net.load_state_dict(ck["G"])
    if args.test_random:
        torch.manual_seed(0)
        with torch.no_grad():
            for h in (net.head_m, net.head_d):
                h.weight.normal_(0, 0.05)
                h.bias.normal_(0, 0.2)
    sd = net.state_dict()
    names = list(sd.keys())
    expect = [f"{n}.{t}" for n in PHOTO_ORDER for t in ("weight", "bias")]
    assert names == expect, f"unexpected layer order: {names}"
    flat = torch.cat([sd[n].flatten().float() for n in names]).numpy().astype("<f4")
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("wb") as f:
        f.write((b"MDTPN2" if net.gloss_pos else b"MDTPN1") + bytes(2))
        f.write(struct.pack("<5I", 32, 48, 64, 96, 128))
        f.write(struct.pack("<4f", net.max_m, net.max_o, net.max_d, net.max_g))
        f.write(struct.pack("<I", flat.size))
        f.write(flat.tobytes())
    print(f"{out}: {flat.size} floats ({out.stat().st_size / 1e6:.2f} MB) from {args.run} step {ck.get('step')}"
          f" | bounds m {net.max_m} o {net.max_o} d {net.max_d} g {net.max_g}"
          + (" | reflejos solo positivos (MDTPN2)" if net.gloss_pos else "") + (" | CABEZAS ALEATORIAS (prueba)" if args.test_random else ""))
    if args.ref:
        ro = Path(args.ref_out)
        ro.mkdir(parents=True, exist_ok=True)
        img = Image.open(args.ref).convert("RGB").resize((args.net_w, args.net_h), Image.LANCZOS)
        img.save(ro / "input.png")
        x = torch.from_numpy(np.asarray(img, np.float32) / 255).permute(2, 0, 1)[None]
        with torch.no_grad():
            y, aux = net(x, return_aux=True)
        (y[0].permute(1, 2, 0).numpy() * 255).round().clip(0, 255).astype(np.uint8).tofile(ro / "y_rgb8.raw")
        print(f"ref: {ro} mean |y - x| {(y - x).abs().mean() * 255:.2f}/255 | |g| {aux['g'].abs().mean():.3f}"
              f" g*spec {(aux['g'] * aux['spec']).abs().mean() * 255:.2f}/255")
    return 0


def export_photo4(args) -> int:
    """PhotoNet4 (v4 phase 1: v3 Reflejos + geometry, contact shadows, direct sun) -> MDTPN4 blob
    (src-tauri/assets/realism_photo4.bin): the MDTPN2 header and layers, then head_v4 (4 x 35 x 3 x 3
    + 4) and the sun linear (6 x 128 + 6) in state_dict order (all counted in N), then 3 x f32
    trailer (max_ao, max_sun, fov). --ref as for photo (MDT_REALISM_MODEL=4)."""
    ck = torch.load(Path(args.run) / (args.ckpt or "look_G.pt"), map_location="cpu")
    a = ck.get("args", {})
    kw = {k: a[k] for k in ("max_m", "max_o", "max_d", "max_g") if a.get(k) is not None}
    net = PhotoNet4(**kw).eval()
    net.load_state_dict(ck["G"])
    if args.test_random:
        torch.manual_seed(0)
        with torch.no_grad():
            for h in (net.head_m, net.head_d, net.head_v4):
                h.weight.normal_(0, 0.05)
                h.bias.normal_(0, 0.2)
            net.sun.weight.normal_(0, 0.3)
            net.sun.bias.normal_(0, 0.5)
    sd = net.state_dict()
    names = list(sd.keys())
    expect = [f"{n}.{t}" for n in PHOTO_ORDER + ["head_v4", "sun"] for t in ("weight", "bias")]
    assert names == expect, f"unexpected layer order: {names}"
    flat = torch.cat([sd[n].flatten().float() for n in names]).numpy().astype("<f4")
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("wb") as f:
        f.write(b"MDTPN4" + bytes(2))
        f.write(struct.pack("<5I", 32, 48, 64, 96, 128))
        f.write(struct.pack("<4f", net.max_m, net.max_o, net.max_d, net.max_g))
        f.write(struct.pack("<I", flat.size))
        f.write(flat.tobytes())
        f.write(struct.pack("<3f", net.max_ao, net.max_sun, net.fov))
    print(f"{out}: {flat.size} floats ({out.stat().st_size / 1e6:.2f} MB) from {args.run} step {ck.get('step')}"
          f" | MDTPN4 ao {net.max_ao} sol {net.max_sun} fov {net.fov}" + (" | CABEZAS ALEATORIAS (prueba)" if args.test_random else ""))
    if args.ref:
        ro = Path(args.ref_out)
        ro.mkdir(parents=True, exist_ok=True)
        img = Image.open(args.ref).convert("RGB").resize((args.net_w, args.net_h), Image.LANCZOS)
        img.save(ro / "input.png")
        x = torch.from_numpy(np.asarray(img, np.float32) / 255).permute(2, 0, 1)[None]
        with torch.no_grad():
            y, aux = net(x, return_aux=True)
        (y[0].permute(1, 2, 0).numpy() * 255).round().clip(0, 255).astype(np.uint8).tofile(ro / "y_rgb8.raw")
        print(f"ref: {ro} mean |y - x| {(y - x).abs().mean() * 255:.2f}/255 | sombras de contacto min {aux['ao'].min():.2f}"
              f" | sol {[round(v, 3) for v in aux['l'][0].tolist()]} a máx {aux['a'].max():.3f}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("run")
    ap.add_argument("--out", default=str(Path(__file__).resolve().parents[2] / "src-tauri" / "assets" / "realism_detail.bin"))
    ap.add_argument("--ref", help="frame to build a self-test vector from")
    ap.add_argument("--ref-out", default="D:/MDT-cache/realism_ref")
    ap.add_argument("--net-w", type=int, default=768)
    ap.add_argument("--net-h", type=int, default=432)
    ap.add_argument("--model", choices=["detail", "light", "photo", "photo4"], default="detail")
    ap.add_argument("--test-random", action="store_true", help="photo: random heads, to test the runtime port")
    ap.add_argument("--ckpt", help="checkpoint file inside the run (default look_G.pt), e.g. look_G_14000.pt")
    args = ap.parse_args()
    if args.model == "photo4":
        if args.out.endswith("realism_detail.bin"):
            args.out = args.out.replace("realism_detail.bin", "realism_photo4.bin")
        return export_photo4(args)
    if args.model == "photo":
        if args.out.endswith("realism_detail.bin"):
            args.out = args.out.replace("realism_detail.bin", "realism_photo.bin")
        return export_photo(args)
    if args.model == "light":
        if args.out.endswith("realism_detail.bin"):
            args.out = args.out.replace("realism_detail.bin", "realism_light.bin")
        return export_light(args)

    net = DetailNet().eval()
    net.load_state_dict(torch.load(Path(args.run) / "look_G.pt", map_location="cpu")["G"])
    sd = net.state_dict()
    names = list(sd.keys())
    expect = [f"{n}.{t}" for n in ORDER for t in ("weight", "bias")]
    assert names == expect, f"unexpected layer order: {names}"
    flat = torch.cat([sd[n].flatten().float() for n in names]).numpy().astype("<f4")
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("wb") as f:
        f.write(b"MDTRL2\0\0")  # 2 = replicate-padded convs
        f.write(struct.pack("<4I", 24, 32, 48, 64))
        f.write(struct.pack("<I", flat.size))
        f.write(flat.tobytes())
    print(f"{out}: {flat.size} floats ({out.stat().st_size / 1e6:.2f} MB) from {args.run}")

    # Shader-side downsample must match PyTorch's antialiased bilinear exactly.
    t = torch.rand(1, 3, 36, 64)
    ref = F.interpolate(t, size=(18, 32), mode="bilinear", align_corners=False, antialias=True)
    err = (half_like_shader(t) - ref).abs().max().item()
    print(f"half-downsample shader vs torch: max err {err:.2e}")
    assert err < 1e-5

    if args.ref:
        ro = Path(args.ref_out)
        ro.mkdir(parents=True, exist_ok=True)
        img = Image.open(args.ref).convert("RGB").resize((args.net_w, args.net_h), Image.LANCZOS)
        img.save(ro / "input.png")
        x = torch.from_numpy(np.asarray(img, np.float32) / 255).permute(2, 0, 1)[None]
        with torch.no_grad():
            y, aux = net(x, return_aux=True)
        aux["log_s"][0, 0].numpy().astype("<f4").tofile(ro / "log_s.f32")
        aux["d"][0, 0].numpy().astype("<f4").tofile(ro / "d.f32")
        (y[0].permute(1, 2, 0).numpy() * 255).round().clip(0, 255).astype(np.uint8).tofile(ro / "y_rgb8.raw")
        print(f"ref: {ro} log_s {tuple(aux['log_s'].shape[-2:])} d {tuple(aux['d'].shape[-2:])}"
              f" | |log_s| mean {aux['log_s'].abs().mean():.4f}, |d| mean {aux['d'].abs().mean():.4f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
