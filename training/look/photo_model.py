"""Realism v3: ONE model for light, colour of light, texture and material reflections.
Requested 2026-12-05 after testing v1 (texture) and v2 (light) side by side: "deberíamos haberlo
hecho único", with a better global illumination of the whole image, texture reflections that
depend on whether the material reflects, no colour blotches, "ese look fotorrealista".

PhotoNet = LightNet (v2) + v1-strength texture + a learned material gloss map + scene-wide context:
    y = x + (M(p) - I) x + o(p)            light + colour of light per region (1/4 res, HDRNet-style)
          + d                               luma texture (internal res, up to +-MAX_D like v1)
          + g * spec(x)                     material reflections: g in [-MAX_G, MAX_G] per pixel
                                            (glossy paint/glass/wet tarmac > 0, grass/fabric/carbon <= 0)
                                            scales spec = the input's own local highlights
                                            (luminance above its 2-px neighbourhood, clamped)
Global illumination: the encoder goes down to 1/32 (two ResBlocks there) so the light field is
decided with the whole scene in view (sun direction, sky, open vs covered), not a third of it.
Trained against real photos with an extra whole-frame "global light" discriminator (train_look.py
--model photo). Never DLSS 5 output.

v3 "Reflejos" (2026-12-05, gloss_pos=True): the first v3 learned g ~ 0 / slightly negative because the
anti-halo rule forbade any highlight above its neighbourhood. Here g = MAX_G * sigmoid(8 r - 4) >= 0
(reflections can only be reinforced, the network decides where: paint, glass, wet tarmac), MAX_G 2.5,
and spec is measured on two rings (2 px and 6 px) so broad bodywork reflections count too.
Blob MDTPN2 (export_runtime.py) tells the runtime to use act 5 + the wide ring.

Runtime (src-tauri/src/realism_fx.rs) uses the same kernels as v2: conv 3x3 (CO 4/8), bilinear up,
antialiased half, PixelShuffle(2) — here 8 channels -> 2 planes (d, g) — and the ring high-pass
of the luminance at the internal resolution, so GPU == PyTorch.
"""
import torch
import torch.nn as nn
import torch.nn.functional as F

MAX_M = 0.15
MAX_O = 0.04
MAX_D = 0.05
MAX_G = 1.0
SPEC_MAX = 0.12
PAD = "replicate"

# Ring of 8 taps at 2 px (same as HP_TAPS of the runtime): local mean around a pixel, centre excluded.
_TAPS = ((0, -2), (0, 2), (-2, 0), (2, 0), (-1, -1), (-1, 1), (1, -1), (1, 1))
_RING = torch.zeros(1, 1, 5, 5)
for _dy, _dx in _TAPS:
    _RING[0, 0, _dy + 2, _dx + 2] = 1.0 / 8.0
# Wide variant (v3 Reflejos): the same 8 taps plus the same ring scaled x3 (6 px), 16 taps in all.
_RING_W = torch.zeros(1, 1, 13, 13)
for _dy, _dx in _TAPS:
    _RING_W[0, 0, _dy + 6, _dx + 6] += 1.0 / 16.0
    _RING_W[0, 0, 3 * _dy + 6, 3 * _dx + 6] += 1.0 / 16.0
GLOSS_BIAS = 4.0   # g = max_g * sigmoid(GLOSS_GAIN * r - GLOSS_BIAS): ~0 at init, never negative
GLOSS_GAIN = 8.0   # lets the gloss channel leave ~0 at a normal learning rate


def luma(x):
    return 0.2126 * x[:, 0:1] + 0.7152 * x[:, 1:2] + 0.0722 * x[:, 2:3]


def spec_map(x, wide: bool = False):
    """Local highlights of the input: luminance above its ring mean, clamped (replicate borders)."""
    L = luma(x)
    if wide:
        loc = F.conv2d(F.pad(L, (6, 6, 6, 6), mode="replicate"), _RING_W.to(x))
    else:
        loc = F.conv2d(F.pad(L, (2, 2, 2, 2), mode="replicate"), _RING.to(x))
    return (L - loc).clamp(0.0, SPEC_MAX)


def cbr(cin, cout, stride=1):
    return nn.Sequential(nn.Conv2d(cin, cout, 3, stride, 1, padding_mode=PAD), nn.LeakyReLU(0.2, inplace=True))


class ResBlock(nn.Module):
    def __init__(self, c):
        super().__init__()
        self.a = nn.Conv2d(c, c, 3, 1, 1, padding_mode=PAD)
        self.b = nn.Conv2d(c, c, 3, 1, 1, padding_mode=PAD)

    def forward(self, x):
        return x + self.b(F.leaky_relu(self.a(x), 0.2))


class PhotoNet(nn.Module):
    def __init__(self, c=(32, 48, 64, 96, 128), max_m: float = MAX_M, max_o: float = MAX_O,
                 max_d: float = MAX_D, max_g: float = MAX_G, gloss_pos: bool = False):
        super().__init__()
        self.max_m, self.max_o, self.max_d, self.max_g = max_m, max_o, max_d, max_g
        self.gloss_pos = gloss_pos  # v3 Reflejos: g >= 0 and the wide (2 + 6 px) highlight ring
        c1, c2, c3, c4, c5 = c
        self.e1 = cbr(3, c1)            # 1/2
        self.e2 = cbr(c1, c2, 2)        # 1/4
        self.e3 = cbr(c2, c3, 2)        # 1/8
        self.e4 = cbr(c3, c4, 2)        # 1/16
        self.m4 = ResBlock(c4)
        self.e5 = cbr(c4, c5, 2)        # 1/32: scene-wide context (global illumination)
        self.mid = nn.Sequential(ResBlock(c5), ResBlock(c5))
        self.d4 = cbr(c5 + c4, c4)      # 1/16
        self.d3 = cbr(c4 + c3, c3)      # 1/8
        self.d2 = cbr(c3 + c2, c2)      # 1/4
        self.d1 = cbr(c2 + c1, c1)      # 1/2
        self.head_m = nn.Conv2d(c2, 12, 3, 1, 1, padding_mode=PAD)       # 3x3 matrix + offset at 1/4
        self.head_d = nn.Conv2d(c1 + 3, 8, 3, 1, 1, padding_mode=PAD)    # (texture, gloss) x PixelShuffle(2)
        for h in (self.head_m, self.head_d):
            nn.init.zeros_(h.weight)
            nn.init.zeros_(h.bias)

    @staticmethod
    def up(x, ref):
        return F.interpolate(x, size=ref.shape[-2:], mode="bilinear", align_corners=False)

    def forward(self, x, depth=None, return_aux: bool = False):
        h, w = x.shape[-2:]
        half = F.interpolate(x, size=(h // 2, w // 2), mode="bilinear", align_corners=False, antialias=True)
        f1 = self.e1(half)
        f2 = self.e2(f1)
        f3 = self.e3(f2)
        f4 = self.m4(self.e4(f3))
        f5 = self.mid(self.e5(f4))
        g4 = self.d4(torch.cat([self.up(f5, f4), f4], 1))
        g3 = self.d3(torch.cat([self.up(g4, f3), f3], 1))
        g2 = self.d2(torch.cat([self.up(g3, f2), f2], 1))
        g1 = self.d1(torch.cat([self.up(g2, f1), f1], 1))

        raw = self.head_m(g2)                                            # (B,12,H/4,W/4)
        m = torch.cat([self.max_m * torch.tanh(raw[:, :9]), self.max_o * torch.tanh(raw[:, 9:])], 1)
        mf = F.interpolate(m, size=(h, w), mode="bilinear", align_corners=False)
        dm = mf[:, :9].view(-1, 3, 3, h, w)                              # M - I
        o = mf[:, 9:]
        y = x + torch.einsum("bijhw,bjhw->bihw", dm, x) + o

        rd = self.head_d(torch.cat([g1, half], 1))                       # 8 ch at 1/2
        if self.gloss_pos:
            gr = self.max_g * torch.sigmoid(GLOSS_GAIN * rd[:, 4:] - GLOSS_BIAS)
        else:
            gr = self.max_g * torch.tanh(rd[:, 4:])
        dg = F.pixel_shuffle(torch.cat([self.max_d * torch.tanh(rd[:, :4]), gr], 1), 2)
        if dg.shape[-2:] != (h, w):
            dg = F.interpolate(dg, size=(h, w), mode="bilinear", align_corners=False)
        d, g = dg[:, 0:1], dg[:, 1:2]
        s = spec_map(x, wide=self.gloss_pos)
        base = y + d
        y = (base + g * s).clamp(0.0, 1.0)
        if return_aux:
            return y, {"m": m, "d": d, "g": g, "spec": s, "base": base}
        return y


if __name__ == "__main__":
    for gp in (False, True):
        net = PhotoNet(gloss_pos=gp, max_g=2.5 if gp else MAX_G)
        x = torch.rand(2, 3, 432, 768)
        y = net(x)
        print("gloss_pos", gp, "params:", sum(p.numel() for p in net.parameters()),
              "| change at init, max abs diff:", (y - x).abs().max().item())
