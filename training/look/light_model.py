"""Realism stage 3 (v2): LIGHT first. Requested 2026-12-05 after testing v1 in LMU: "fíjate sobre
todo en cómo trabaja la luz" — v1 only had a grey gain field, so light looked flat and could not
be warm in the sun / cool in the shade, roll off highlights or pick up bounce colour.

LightNet predicts, per region (1/4 of the internal resolution, smooth), a full colour transform
    y = M(p) @ [r, g, b] + o(p)        (M 3x3 near identity, o small offset)
plus a fine luminance detail residual d. Like HDRNet, the smooth per-region transform is applied
to the full-resolution pixel, so edges stay native while light, colour of light and local
contrast change. Optional 4th input: depth (Depth Anything V2 Small, log-disparity in [0, 1])
so the network knows what occludes what, what is far (aerial perspective) and where the sky is.

Bounds keep it a light/material edit, not a repaint: |M - I| <= MAX_M, |o| <= MAX_O, |d| <= MAX_D.
Heads start at zero: an untrained net is the identity. Replicate padding (see detail_model.py).
Trained unpaired against real photos/video (own or openly licensed) — never DLSS 5 output.
"""
import torch
import torch.nn as nn
import torch.nn.functional as F

# Bounds halved 2026-12-05: with 0.25/0.08/0.06 the 20k run "painted" colour blocks and smeared
# fine detail in high-contrast regions (road ahead, steering wheel) instead of relighting them.
MAX_M = 0.12
MAX_O = 0.04
MAX_D = 0.03
PAD = "replicate"


def cbr(cin, cout, stride=1):
    return nn.Sequential(nn.Conv2d(cin, cout, 3, stride, 1, padding_mode=PAD), nn.LeakyReLU(0.2, inplace=True))


class ResBlock(nn.Module):
    def __init__(self, c):
        super().__init__()
        self.a = nn.Conv2d(c, c, 3, 1, 1, padding_mode=PAD)
        self.b = nn.Conv2d(c, c, 3, 1, 1, padding_mode=PAD)

    def forward(self, x):
        return x + self.b(F.leaky_relu(self.a(x), 0.2))


class LightNet(nn.Module):
    def __init__(self, c=(32, 48, 64, 96), use_depth: bool = True, max_m: float = MAX_M,
                 max_o: float = MAX_O, max_d: float = MAX_D):
        super().__init__()
        self.use_depth = use_depth
        self.max_m, self.max_o, self.max_d = max_m, max_o, max_d
        cin = 4 if use_depth else 3
        c1, c2, c3, c4 = c
        self.e1 = cbr(cin, c1)          # 1/2
        self.e2 = cbr(c1, c2, 2)        # 1/4
        self.e3 = cbr(c2, c3, 2)        # 1/8
        self.e4 = cbr(c3, c4, 2)        # 1/16
        self.mid = nn.Sequential(ResBlock(c4), ResBlock(c4), ResBlock(c4))
        self.d3 = cbr(c4 + c3, c3)      # 1/8
        self.d2 = cbr(c3 + c2, c2)      # 1/4
        self.d1 = cbr(c2 + c1, c1)      # 1/2
        self.head_m = nn.Conv2d(c2, 12, 3, 1, 1, padding_mode=PAD)       # 3x3 matrix + offset at 1/4
        self.head_d = nn.Conv2d(c1 + 3, 4, 3, 1, 1, padding_mode=PAD)    # luma detail, PixelShuffle(2)
        for h in (self.head_m, self.head_d):
            nn.init.zeros_(h.weight)
            nn.init.zeros_(h.bias)

    @staticmethod
    def up(x, ref):
        return F.interpolate(x, size=ref.shape[-2:], mode="bilinear", align_corners=False)

    def forward(self, x, depth=None, return_aux: bool = False):
        h, w = x.shape[-2:]
        inp = x
        if self.use_depth:
            if depth is None:
                depth = torch.full_like(x[:, :1], 0.5)
            inp = torch.cat([x, depth], 1)
        half = F.interpolate(inp, size=(h // 2, w // 2), mode="bilinear", align_corners=False, antialias=True)
        f1 = self.e1(half)
        f2 = self.e2(f1)
        f3 = self.e3(f2)
        f4 = self.mid(self.e4(f3))
        g3 = self.d3(torch.cat([self.up(f4, f3), f3], 1))
        g2 = self.d2(torch.cat([self.up(g3, f2), f2], 1))
        g1 = self.d1(torch.cat([self.up(g2, f1), f1], 1))

        raw = self.head_m(g2)                                            # (B,12,H/4,W/4)
        m = torch.cat([self.max_m * torch.tanh(raw[:, :9]), self.max_o * torch.tanh(raw[:, 9:])], 1)
        mf = F.interpolate(m, size=(h, w), mode="bilinear", align_corners=False)
        dm = mf[:, :9].view(-1, 3, 3, h, w)                              # M - I
        o = mf[:, 9:]
        y = x + torch.einsum("bijhw,bjhw->bihw", dm, x) + o
        d = self.max_d * torch.tanh(F.pixel_shuffle(self.head_d(torch.cat([g1, half[:, :3]], 1)), 2))
        if d.shape[-2:] != (h, w):
            d = F.interpolate(d, size=(h, w), mode="bilinear", align_corners=False)
        y = (y + d).clamp(0.0, 1.0)
        if return_aux:
            return y, {"m": m, "d": d}
        return y


if __name__ == "__main__":
    net = LightNet()
    x = torch.rand(2, 3, 432, 768)
    dep = torch.rand(2, 1, 432, 768)
    y = net(x, dep)
    print("params:", sum(p.numel() for p in net.parameters()))
    print("identity at init, max abs diff:", (y - x).abs().max().item())
