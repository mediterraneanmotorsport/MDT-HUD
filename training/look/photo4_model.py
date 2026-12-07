"""Realism v4, phase 1: direct sunlight + contact shadows on top of v3 "Reflejos" (PhotoNet gloss_pos).

Requested 2026-12-06: closer to photorealism — above all how cars and materials receive DIRECT
SUNLIGHT and on which side, plus contact shadows (indirect light, scattering, transmission and
materials come in later phases). Trained only against real photos and our own models; never on
DLSS 5 output (screenshots of it are visual guidance only).

Everything of v3 is kept (same layers, initialised from the installed v3 checkpoint):
    y_light = x + (M - I) x + o                        light + colour of light per region (1/4)
New, applied to y_light (physically structured, the network only sets strengths):
    z      = geometry head at 1/2: log-disparity feature (0..1, 1 = near), distilled at training
             time from Depth Anything V2 Small (Apache-2.0). The game never needs a depth engine.
    zf     = blur_1.5(z)
    AO     = exp(-k * h(up(zf) - zf) * near),  h(d) = relu(d) exp(-relu(d) / TAU)
             DIRECTIONAL contact shadows: up(zf) = weighted mean of the R pixels ABOVE (decay R/3),
             so a surface below something nearer (the ground under a car, the floor under the
             dash) gets darker and the background above a roof does not. The isotropic version
             (blur - z) drew a light halo around every silhouette (2026-12-06 calibration); h()
             ignores big depth jumps (far background). k >= 0 per pixel, learned (target in
             train_look.py --w-ao: the same formula on the teacher depth).
    n      = surface normals from z (back-projection with an assumed 70 deg horizontal FOV).
    l, t   = sun direction (unit, camera space) and sun tint, ONE per frame, from the 1/32
             scene-wide features (global pooled): the network learns where the sun is.
    e      = clamp(1 - 30 |zf - z|, 0, 1): 0 on depth edges (the normals flip there and the sun drew
             dark/bright rings around the cars in run look_20261206_053911)
    SUN    = (1 + a e (2 max(0, n.l) - 1)) * (1 + a e max(0, n.l) * t)
             faces towards the sun brighter and warmer, faces away darker (sky fill only);
             a in [0, MAX_SUN] per pixel, learned.
    y      = y_light * AO * SUN + d + g * spec(x)      texture and car reflections as in v3

Runtime port (realism_fx.rs) comes after the pilot proves the look; all new ops are separable
blurs, finite differences and per-pixel maths at 1/2 resolution.
"""
import math

import torch
import torch.nn as nn
import torch.nn.functional as F

from photo_model import GLOSS_BIAS, GLOSS_GAIN, PAD, PhotoNet, spec_map

LN_SCALE = 4.0 * math.log(10.0)   # z feature = 1 + log10(disparity) / 4  ->  ln disparity = LN_SCALE (z - 1)
MAX_AO = 60.0                     # directional contact-shadow strength (teacher target 25)
AO_R = 12                         # pixels above (at 1/2 res) that can shade a pixel
AO_TAU = 0.06                     # depth-jump falloff of h() (feature units)
EDGE_K = 30.0                     # sun edge mask: e = clamp(1 - EDGE_K |zf - z|)
MAX_SUN = 0.30
FOV_DEG = 70.0


def _gauss(sigma: float) -> torch.Tensor:
    r = int(math.ceil(3 * sigma))
    k = torch.exp(-(torch.arange(-r, r + 1, dtype=torch.float32) ** 2) / (2 * sigma * sigma))
    return (k / k.sum()).view(1, 1, 1, -1)


def _logit(p: float) -> float:
    return math.log(p / (1 - p))


class PhotoNet4(PhotoNet):
    def __init__(self, max_ao: float = MAX_AO, max_sun: float = MAX_SUN, fov: float = FOV_DEG, **kw):
        kw["gloss_pos"] = True
        super().__init__(**kw)
        self.max_ao, self.max_sun, self.fov = max_ao, max_sun, fov
        c1, c5 = 32, 128
        # 1/2 res: z (geometry), k_fine, k_wide (contact shadows), a (sun strength)
        self.head_v4 = nn.Conv2d(c1 + 3, 4, 3, 1, 1, padding_mode=PAD)
        nn.init.zeros_(self.head_v4.weight)
        with torch.no_grad():
            # channel 2 is reserved (unused since the directional AO); a ~ 0.02 at init.
            self.head_v4.bias.copy_(torch.tensor([0.0, _logit(25.0 / max_ao), 0.0, -2.5]))
        # Sun direction (3) + sun tint (3), one per frame, from the scene-wide 1/32 features.
        self.sun = nn.Linear(c5, 6)
        nn.init.zeros_(self.sun.weight)
        with torch.no_grad():
            self.sun.bias.copy_(torch.tensor([0.3, 0.7, 0.4, 0.0, 0.0, 0.0]))
        self.register_buffer("k_f", _gauss(1.5), persistent=False)
        w = torch.exp(-torch.arange(1, AO_R + 1, dtype=torch.float32) / (AO_R / 3.0))
        k_up = torch.zeros(1, 1, 2 * AO_R + 1, 1)
        k_up[0, 0, :AO_R, 0] = (w / w.sum()).flip(0)                     # rows y-R .. y-1
        self.register_buffer("k_up", k_up, persistent=False)

    @staticmethod
    def _blur(t, k):
        r = k.shape[-1] // 2
        t = F.conv2d(F.pad(t, (r, r, 0, 0), mode="replicate"), k)
        return F.conv2d(F.pad(t, (0, 0, r, r), mode="replicate"), k.transpose(-1, -2))

    def contact_occ(self, zf):
        """h(up(zf) - zf): how much nearer geometry lies just above each pixel (directional AO)."""
        up = F.conv2d(F.pad(zf, (0, 0, AO_R, AO_R), mode="replicate"), self.k_up)
        d = F.relu(up - zf)
        return d * torch.exp(-d / AO_TAU)

    def normals(self, z):
        """Camera-space normals (x right, y up, z towards the viewer) from the z feature."""
        b, _, h, w = z.shape
        depth = torch.exp(-LN_SCALE * (z - 1.0))                         # relative depth (1 = nearest)
        f = (w / 2) / math.tan(math.radians(self.fov) / 2)
        v, u = torch.meshgrid(torch.arange(h, device=z.device, dtype=z.dtype) - h / 2,
                              torch.arange(w, device=z.device, dtype=z.dtype) - w / 2, indexing="ij")
        P = torch.stack([u * depth[:, 0] / f, -v * depth[:, 0] / f, -depth[:, 0]], 1)   # (B,3,H,W)
        Pp = F.pad(P, (1, 1, 1, 1), mode="replicate")
        du = (Pp[:, :, 1:-1, 2:] - Pp[:, :, 1:-1, :-2]) * 0.5
        dv = (Pp[:, :, 2:, 1:-1] - Pp[:, :, :-2, 1:-1]) * 0.5
        n = torch.cross(dv, du, dim=1)
        n = n / (n.norm(dim=1, keepdim=True) + 1e-6)
        return n * torch.where(n[:, 2:3] < 0, -1.0, 1.0)                 # face the camera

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

        raw = self.head_m(g2)
        m = torch.cat([self.max_m * torch.tanh(raw[:, :9]), self.max_o * torch.tanh(raw[:, 9:])], 1)
        mf = F.interpolate(m, size=(h, w), mode="bilinear", align_corners=False)
        dm = mf[:, :9].view(-1, 3, 3, h, w)
        y = x + torch.einsum("bijhw,bjhw->bihw", dm, x) + mf[:, 9:]

        # --- v4: geometry, contact shadows, sun (1/2 resolution) ---
        cat1 = torch.cat([g1, half], 1)
        r4 = self.head_v4(cat1)
        z = torch.sigmoid(r4[:, 0:1])
        k = self.max_ao * torch.sigmoid(r4[:, 1:2])
        a = self.max_sun * torch.sigmoid(r4[:, 3:4])
        zf = self._blur(z, self.k_f)                                       # smoothed geometry: no noisy facets
        near = ((zf - 0.15) / 0.15).clamp(0.0, 1.0)                      # no AO on sky / far background
        ao = torch.exp(-k * self.contact_occ(zf) * near).clamp(0.55, 1.0)
        n = self.normals(zf)
        ae = a * (1.0 - EDGE_K * (zf - z).abs()).clamp(0.0, 1.0)
        s6 = self.sun(f5.mean(dim=(2, 3)))
        l = F.normalize(s6[:, :3], dim=1)
        tint = 0.15 * torch.tanh(s6[:, 3:])
        shade = F.relu((n * l[:, :, None, None]).sum(1, keepdim=True))
        sun = (1.0 + ae * (2.0 * shade - 1.0)) * (1.0 + ae * shade * tint[:, :, None, None])
        light = F.interpolate(ao * sun, size=(h, w), mode="bilinear", align_corners=False)
        y = y * light

        rd = self.head_d(cat1)
        gr = self.max_g * torch.sigmoid(GLOSS_GAIN * rd[:, 4:] - GLOSS_BIAS)
        dg = F.pixel_shuffle(torch.cat([self.max_d * torch.tanh(rd[:, :4]), gr], 1), 2)
        if dg.shape[-2:] != (h, w):
            dg = F.interpolate(dg, size=(h, w), mode="bilinear", align_corners=False)
        d, g = dg[:, 0:1], dg[:, 1:2]
        s = spec_map(x, wide=True)
        base = y + d
        y = (base + g * s).clamp(0.0, 1.0)
        if return_aux:
            return y, {"m": m, "d": d, "g": g, "spec": s, "base": base, "z": z, "ao": ao,
                       "sun": sun, "shade": shade, "a": a, "l": l, "tint": tint, "n": n, "f4": f4}
        return y


if __name__ == "__main__":
    net = PhotoNet4(max_g=2.5)
    x = torch.rand(2, 3, 432, 768)
    y, aux = net(x, return_aux=True)
    print("out", tuple(y.shape), "z", tuple(aux["z"].shape), "ao min %.3f" % aux["ao"].min().item(),
          "sun dir", aux["l"][0].tolist(), "params", sum(p.numel() for p in net.parameters()))
