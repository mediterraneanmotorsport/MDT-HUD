"""Realism stage 2: DETAIL, TEXTURE and LIGHT (not colour grading). Requested 2026-12-04:
"no modifiques tanto el color, sino el detalle, textura y el trabajo de la luz".

DetailNet edits the image only through two outputs, both applied equally to R, G and B so hue is
preserved by construction:
  1. light field   S  (1 channel, 1/4 res, multiplicative gain in [e^-0.3, e^0.3]): contact
     shadows, cavity/AO-like darkening, lit-surface lift, highlight roll-off.
  2. detail residual D (1 channel, full res, additive): micro-contrast and texture (asphalt,
     carbon, foliage, wear).
  out = x * S + D

A small U-Net runs on a half-resolution copy (1280x720 for a 1440p frame) with a 1/16 bottleneck
for scene-wide light context. Both heads start at zero, so an untrained net is the identity.
Trained unpaired against real photos (train_look.py --model detail); never DLSS 5 output.
"""
import torch
import torch.nn as nn
import torch.nn.functional as F

# Bounds after the first detail trial (2026-12-04) darkened skies and drew halos:
# light field within e^+-0.3 (~ -26%..+35%), detail residual within +-0.08.
MAX_LOG_GAIN = 0.3
MAX_DETAIL = 0.08
# Replicate (not zero) padding: with zeros the net could "see" the image border and, pushed by the
# shift-equivariance loss, learned to switch itself off in a ~100 px band along every edge
# (2026-12-04, visible as an untouched margin in MDT-FX). The runtime shader clamps indices to match.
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


class DetailNet(nn.Module):
    def __init__(self, c=(24, 32, 48, 64)):
        super().__init__()
        c1, c2, c3, c4 = c
        self.e1 = cbr(3, c1)            # 1/2
        self.e2 = cbr(c1, c2, 2)        # 1/4
        self.e3 = cbr(c2, c3, 2)        # 1/8
        self.e4 = cbr(c3, c4, 2)        # 1/16
        self.mid = nn.Sequential(ResBlock(c4), ResBlock(c4))
        self.d3 = cbr(c4 + c3, c3)      # 1/8
        self.d2 = cbr(c3 + c2, c2)      # 1/4
        self.d1 = cbr(c2 + c1, c1)      # 1/2
        self.head_s = nn.Conv2d(c2, 1, 3, 1, 1, padding_mode=PAD)       # light field at 1/4
        self.head_d = nn.Conv2d(c1 + 3, 4, 3, 1, 1, padding_mode=PAD)   # 4 ch -> PixelShuffle(2) -> detail at full res
        for h in (self.head_s, self.head_d):
            nn.init.zeros_(h.weight)
            nn.init.zeros_(h.bias)

    @staticmethod
    def up(x, ref):
        return F.interpolate(x, size=ref.shape[-2:], mode="bilinear", align_corners=False)

    def forward(self, x, return_aux: bool = False):
        h, w = x.shape[-2:]
        half = F.interpolate(x, size=(h // 2, w // 2), mode="bilinear", align_corners=False, antialias=True)
        f1 = self.e1(half)
        f2 = self.e2(f1)
        f3 = self.e3(f2)
        f4 = self.mid(self.e4(f3))
        g3 = self.d3(torch.cat([self.up(f4, f3), f3], 1))
        g2 = self.d2(torch.cat([self.up(g3, f2), f2], 1))
        g1 = self.d1(torch.cat([self.up(g2, f1), f1], 1))

        log_s = MAX_LOG_GAIN * torch.tanh(self.head_s(g2))           # (B,1,H/4,W/4)
        s = torch.exp(F.interpolate(log_s, size=(h, w), mode="bilinear", align_corners=False))
        d = MAX_DETAIL * torch.tanh(F.pixel_shuffle(self.head_d(torch.cat([g1, half], 1)), 2))  # (B,1,H',W')
        if d.shape[-2:] != (h, w):
            d = F.interpolate(d, size=(h, w), mode="bilinear", align_corners=False)
        y = (x * s + d).clamp(0.0, 1.0)
        if return_aux:
            return y, {"log_s": log_s, "d": d}
        return y


if __name__ == "__main__":
    net = DetailNet()
    x = torch.rand(2, 3, 432, 768)
    y = net(x)
    print("params:", sum(p.numel() for p in net.parameters()))
    print("identity at init, max abs diff:", (y - x).abs().max().item())
