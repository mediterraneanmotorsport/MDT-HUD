"""DINOv2 ViT-S/14 (Meta, Apache-2.0: LICENSE and MODEL_CARD of facebookresearch/dinov2) as a
TRAINING-ONLY teacher of scene understanding for Realismo IA v4 (option A, 2026-12-06).

Our small network learns to reproduce DINOv2's patch features from its own 1/16 features, so it
inherits DINOv2's notion of "what is this" (paint, glass, rubber, carbon, fabric, grass, asphalt,
metal, screens...) without running DINOv2 in the game: zero runtime cost.

Only the weights file is downloaded (no code from the hub is executed), loaded with
weights_only=True into the plain ViT-S/14 below (same layer names as the official checkpoint):
  https://dl.fbaipublicfiles.com/dinov2/dinov2_vits14/dinov2_vits14_pretrain.pth
  -> D:/MDT-cache/dinov2/dinov2_vits14_pretrain.pth

Input: RGB 0..1 at 672x378 (48x27 patches = the 1/16 grid of a 768x432 training frame).
Output: L2-normalised patch features (B, 384, 27, 48).
"""
import math
from pathlib import Path

import torch
import torch.nn as nn
import torch.nn.functional as F

WEIGHTS = Path("D:/MDT-cache/dinov2/dinov2_vits14_pretrain.pth")
IN_W, IN_H = 672, 378
GRID_W, GRID_H = IN_W // 14, IN_H // 14
DIM = 384


class _Attn(nn.Module):
    def __init__(self, dim, heads):
        super().__init__()
        self.heads = heads
        self.qkv = nn.Linear(dim, dim * 3)
        self.proj = nn.Linear(dim, dim)

    def forward(self, x):
        b, n, c = x.shape
        q, k, v = self.qkv(x).view(b, n, 3, self.heads, c // self.heads).permute(2, 0, 3, 1, 4)
        # Explicit attention: F.scaled_dot_product_attention fails on our ROCm build
        # (hipErrorInvalidValue, 2026-12-06); same maths, ~160 MB extra at batch 4.
        att = torch.softmax((q @ k.transpose(-2, -1)) * (q.shape[-1] ** -0.5), dim=-1)
        x = att @ v
        return self.proj(x.transpose(1, 2).reshape(b, n, c))


class _LS(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.gamma = nn.Parameter(torch.ones(dim))

    def forward(self, x):
        return x * self.gamma


class _Mlp(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.fc1 = nn.Linear(dim, dim * 4)
        self.fc2 = nn.Linear(dim * 4, dim)

    def forward(self, x):
        return self.fc2(F.gelu(self.fc1(x)))


class _Block(nn.Module):
    def __init__(self, dim, heads):
        super().__init__()
        self.norm1 = nn.LayerNorm(dim, eps=1e-6)
        self.attn = _Attn(dim, heads)
        self.ls1 = _LS(dim)
        self.norm2 = nn.LayerNorm(dim, eps=1e-6)
        self.mlp = _Mlp(dim)
        self.ls2 = _LS(dim)

    def forward(self, x):
        x = x + self.ls1(self.attn(self.norm1(x)))
        return x + self.ls2(self.mlp(self.norm2(x)))


class _PatchEmbed(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.proj = nn.Conv2d(3, dim, 14, 14)


class DinoS14(nn.Module):
    def __init__(self, weights: Path = WEIGHTS):
        super().__init__()
        self.cls_token = nn.Parameter(torch.zeros(1, 1, DIM))
        self.pos_embed = nn.Parameter(torch.zeros(1, 1370, DIM))
        self.mask_token = nn.Parameter(torch.zeros(1, DIM))
        self.patch_embed = _PatchEmbed(DIM)
        self.blocks = nn.ModuleList([_Block(DIM, 6) for _ in range(12)])
        self.norm = nn.LayerNorm(DIM, eps=1e-6)
        if not Path(weights).exists():
            raise FileNotFoundError(f"{weights}: descarga dinov2_vits14_pretrain.pth (ver docstring)")
        self.load_state_dict(torch.load(weights, map_location="cpu", weights_only=True))
        self.eval()
        for p in self.parameters():
            p.requires_grad_(False)
        self.register_buffer("mean", torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1), persistent=False)
        self.register_buffer("std", torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1), persistent=False)

    def _pos(self, gh, gw):
        cls, pos = self.pos_embed[:, :1], self.pos_embed[:, 1:]
        n = int(math.sqrt(pos.shape[1]))
        pos = pos.reshape(1, n, n, DIM).permute(0, 3, 1, 2)
        pos = F.interpolate(pos, size=(gh, gw), mode="bicubic", align_corners=False)
        return torch.cat([cls, pos.permute(0, 2, 3, 1).reshape(1, gh * gw, DIM)], 1)

    @torch.no_grad()
    def forward(self, x):
        x = F.interpolate(x, size=(IN_H, IN_W), mode="bilinear", align_corners=False, antialias=True)
        x = (x - self.mean) / self.std
        t = self.patch_embed.proj(x).flatten(2).transpose(1, 2)
        t = torch.cat([self.cls_token.expand(t.shape[0], -1, -1), t], 1) + self._pos(GRID_H, GRID_W)
        for blk in self.blocks:
            t = blk(t)
        t = self.norm(t)[:, 1:]
        f = t.transpose(1, 2).reshape(x.shape[0], DIM, GRID_H, GRID_W)
        return F.normalize(f, dim=1)


if __name__ == "__main__":
    # Quick look: PCA of the features (3 main components as RGB) next to the frame.
    import sys

    import numpy as np
    from PIL import Image

    dev = "cuda" if torch.cuda.is_available() else "cpu"
    net = DinoS14().to(dev)
    frames, out = sys.argv[2:], sys.argv[1]
    xs = torch.stack([torch.from_numpy(np.asarray(Image.open(f).convert("RGB").resize((768, 432), Image.LANCZOS),
                                                  np.float32) / 255).permute(2, 0, 1) for f in frames]).to(dev)
    f = net(xs)                                                         # (B,384,27,48)
    flat = f.permute(0, 2, 3, 1).reshape(-1, DIM)
    flat = flat - flat.mean(0)
    _, _, v = torch.pca_lowrank(flat, q=3)
    p = (flat @ v[:, :3]).reshape(len(frames), GRID_H, GRID_W, 3)
    p = (p - p.amin((0, 1, 2))) / (p.amax((0, 1, 2)) - p.amin((0, 1, 2)) + 1e-6)
    pv = F.interpolate(p.permute(0, 3, 1, 2), size=(432, 768), mode="nearest")
    rows = [torch.cat([xs[i], pv[i]], 2) for i in range(len(frames))]
    img = (torch.cat(rows, 1).permute(1, 2, 0).clamp(0, 1).cpu().numpy() * 255).astype(np.uint8)
    Image.fromarray(img).save(out, quality=88)
    print(out)
