"""Realism ("look") model: HDRNet-style bilateral grid of affine colour transforms.

Why this design (see docs/cadena-actual.md and memory "own-model-scope"):
- The network never paints pixels. A tiny CNN looks at a 384x216 copy of the frame and predicts a
  grid of 3x4 affine colour transforms (16x16 spatial cells x 8 luminance bins). A per-pixel
  guide decides which luminance bin each pixel uses; the grid is sliced (trilinear) and applied
  at full resolution. Runtime cost is dominated by slicing, a few ALU ops per pixel at 1440p.
- Geometry and texture can't change, so the game image can't be "hallucinated" or distorted:
  the model can only change light, contrast and colour locally, which is most of a "real" look.
- Initialised to the identity: untrained it returns the input unchanged.

Trained unpaired (LMU frames vs real photos/video) with a PatchGAN discriminator: train_look.py.
"""
import torch
import torch.nn as nn
import torch.nn.functional as F

# Default 4x4 spatial cells: a realistic "look" is mostly global/tonal; 16x16 let each region
# drift to its own colour (orange sky patches, salmon sand) in the 2026-12-04 trial.
GRID_H, GRID_W, GRID_D = 4, 4, 8
LOW_H, LOW_W = 216, 384
N_COEF = 12  # 3x4 affine per cell


def conv(cin, cout, stride=1, act=True):
    layers = [nn.Conv2d(cin, cout, 3, stride, 1)]
    if act:
        layers.append(nn.LeakyReLU(0.2, inplace=True))
    return nn.Sequential(*layers)


class GridNet(nn.Module):
    """Low-res frame -> bilateral grid (B, 12, D, GH, GW). Local path + global path (HDRNet)."""

    def __init__(self, width: int = 32, grid_hw=(GRID_H, GRID_W)):
        super().__init__()
        self.grid_hw = tuple(grid_hw)
        w = width
        self.splat = nn.Sequential(conv(3, w // 2, 2), conv(w // 2, w, 2), conv(w, w * 2, 2), conv(w * 2, w * 2, 2))
        self.local = nn.Sequential(conv(w * 2, w * 2), conv(w * 2, w * 2, act=False))
        self.glob_conv = nn.Sequential(conv(w * 2, w * 2, 2), conv(w * 2, w * 2, 2))
        self.glob_fc = nn.Sequential(nn.Linear(w * 2, w * 2), nn.LeakyReLU(0.2, inplace=True), nn.Linear(w * 2, w * 2))
        self.out = nn.Conv2d(w * 2, N_COEF * GRID_D, 1)
        nn.init.zeros_(self.out.weight)
        nn.init.zeros_(self.out.bias)  # zero residual -> identity transform at init

    def forward(self, low):
        f = self.splat(low)
        f = F.adaptive_avg_pool2d(f, self.grid_hw)
        loc = self.local(f)
        g = self.glob_conv(f).mean(dim=(2, 3))
        g = self.glob_fc(g)[:, :, None, None]
        f = F.leaky_relu(loc + g, 0.2)
        b = f.shape[0]
        return self.out(f).view(b, N_COEF, GRID_D, *self.grid_hw)


class Guide(nn.Module):
    """Per-pixel guide in [0,1]: learned pointwise curve over RGB (starts as luminance)."""

    def __init__(self, hidden: int = 16):
        super().__init__()
        self.mix = nn.Conv2d(3, 1, 1)
        with torch.no_grad():
            self.mix.weight.copy_(torch.tensor([0.2126, 0.7152, 0.0722]).view(1, 3, 1, 1))
            self.mix.bias.zero_()
        self.curve = nn.Sequential(nn.Conv2d(1, hidden, 1), nn.ReLU(inplace=True), nn.Conv2d(hidden, 1, 1))
        nn.init.zeros_(self.curve[2].weight)
        nn.init.zeros_(self.curve[2].bias)

    def forward(self, x):
        y = self.mix(x)
        return (y + self.curve(y)).clamp(0.0, 1.0)


IDENTITY = torch.tensor([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], dtype=torch.float32)


def slice_grid(grid, guide):
    """Trilinear lookup of the grid at (x, y, guide) for every full-res pixel -> (B, 12, H, W)."""
    b, _, h, w = guide.shape
    ys = torch.linspace(-1, 1, h, device=guide.device)
    xs = torch.linspace(-1, 1, w, device=guide.device)
    gy, gx = torch.meshgrid(ys, xs, indexing="ij")
    gz = guide[:, 0] * 2 - 1
    coords = torch.stack([gx.expand(b, h, w), gy.expand(b, h, w), gz], dim=-1).unsqueeze(1)  # (B,1,H,W,3)
    out = F.grid_sample(grid, coords, mode="bilinear", padding_mode="border", align_corners=True)
    return out[:, :, 0]


def slice_grid_dense(grid, guide):
    """Same trilinear lookup as `slice_grid`, built from dense ops (bilinear upsample in x/y +
    tent weights along the luminance axis). Much faster to train on ROCm: grid_sample 3D's
    backward uses atomics (~98 ms vs ~a few ms per step at 4x768x432, measured 2026-12-04)."""
    b, c, d, gh, gw = grid.shape
    h, w = guide.shape[-2:]
    up = F.interpolate(grid.reshape(b, c * d, gh, gw), size=(h, w), mode="bilinear", align_corners=True)
    up = up.view(b, c, d, h, w)
    z = guide * (d - 1)  # (B,1,H,W), border-clamped by construction (guide in [0,1])
    bins = torch.arange(d, device=guide.device, dtype=guide.dtype).view(1, d, 1, 1)
    wts = (1.0 - (z - bins).abs()).clamp_min(0.0)  # (B,D,H,W) tent weights
    return (up * wts.unsqueeze(1)).sum(dim=2)


def apply_affine(coef, x):
    """coef (B,12,H,W) residual over identity, x (B,3,H,W) -> (B,3,H,W)."""
    b, _, h, w = x.shape
    a = coef.view(b, 3, 4, h, w) + IDENTITY.to(x.device).view(1, 3, 4, 1, 1)
    return (a[:, :, :3] * x.unsqueeze(1)).sum(dim=2) + a[:, :, 3]


class LookNet(nn.Module):
    def __init__(self, width: int = 32, grid_hw=(GRID_H, GRID_W)):
        super().__init__()
        self.grid_net = GridNet(width, grid_hw)
        self.guide = Guide()

    def forward(self, x, return_grid: bool = False):
        low = F.interpolate(x, size=(LOW_H, LOW_W), mode="bilinear", align_corners=False, antialias=True)
        grid = self.grid_net(low)
        coef = slice_grid_dense(grid, self.guide(x))  # == slice_grid, faster to train
        y = apply_affine(coef, x).clamp(0.0, 1.0)
        return (y, grid) if return_grid else y


class PatchD(nn.Module):
    """PatchGAN discriminator (70x70 receptive field) with spectral norm."""

    def __init__(self, width: int = 64, in_ch: int = 3):
        super().__init__()
        sn = nn.utils.spectral_norm
        w = width
        self.net = nn.Sequential(
            sn(nn.Conv2d(in_ch, w, 4, 2, 1)), nn.LeakyReLU(0.2, inplace=True),
            sn(nn.Conv2d(w, w * 2, 4, 2, 1)), nn.LeakyReLU(0.2, inplace=True),
            sn(nn.Conv2d(w * 2, w * 4, 4, 2, 1)), nn.LeakyReLU(0.2, inplace=True),
            sn(nn.Conv2d(w * 4, w * 4, 4, 1, 1)), nn.LeakyReLU(0.2, inplace=True),
            sn(nn.Conv2d(w * 4, 1, 4, 1, 1)),
        )

    def forward(self, x):
        return self.net(x * 2 - 1)


if __name__ == "__main__":
    net = LookNet()
    x = torch.rand(2, 3, 432, 768)
    y = net(x)
    print("params G:", sum(p.numel() for p in net.parameters()), "D:", sum(p.numel() for p in PatchD().parameters()))
    print("identity at init, max abs diff:", (y - x).abs().max().item())
