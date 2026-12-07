//! "Realismo IA" pass of MDT-FX: the own DetailNet (training/look/detail_model.py) running as
//! DX11 compute shaders on the FX device, right after capture and before every other effect.
//!
//! The network only predicts two single-channel fields, applied equally to R, G and B so hue is
//! kept by construction:
//!   * light field `log_s` at 1/4 of the internal resolution (contact shadows, volume),
//!   * detail residual `d` at the internal resolution (micro-contrast, texture).
//! The network's result at the internal resolution, `x * exp(I*L*log_s) + I*T*d` (I/L/T = the
//! Intensity, Light and Texture sliders), is not upsampled directly (that looked soft and drew
//! double edges at 1440p): its luminance change is fitted locally as `A * lum(x) + B` (guided
//! filter) and A, B are applied to the full-resolution frame, which keeps its native sharpness.
//!
//! Synchronous on the same queue (no CPU round-trip, no frame of lag), cs_5_0 so it runs on every
//! GPU the FX supports. Weights: `assets/realism_detail.bin`, written by
//! training/look/export_runtime.py from a run trained on own/CC-licensed real footage only
//! (never DLSS 5 output).

/// Largest internal network size in pixels. The whole activation arena (~34 floats per pixel)
/// must fit one D3D11 buffer view (2^27 elements): this allows 100 % of 2560x1440; wider setups
/// (ultrawide / triple screen) get their render scale lowered automatically.
pub const MAX_NET_PIXELS: u64 = 3_800_000;

pub const WEIGHTS: &[u8] = include_bytes!("../assets/realism_detail.bin");

/// v2 "LightNet" (training/look/light_model.py): per-region 3x3 colour matrix + offset at 1/4 of the
/// internal resolution (smooth, applied HDRNet-style to the full-resolution pixel) + luma detail.
/// Without the depth engine the depth input is a constant 0.5 (the model is trained with depth
/// dropout for that). ~43 floats per internal pixel -> smaller cap than v1.
pub const LIGHT_WEIGHTS: &[u8] = include_bytes!("../assets/realism_light.bin");
pub const MAX_NET_PIXELS_LIGHT: u64 = 3_000_000;

/// (Cout, Cin) of every 3x3 conv of LightNet, state_dict order (export_runtime.py LIGHT_ORDER).
const LAYERS_LIGHT: [(u32, u32); 15] = [
    (32, 4), (48, 32), (64, 48), (96, 64),           // e1..e4
    (96, 96), (96, 96), (96, 96), (96, 96), (96, 96), (96, 96), // mid.0..2 a/b
    (64, 96 + 64), (48, 64 + 48), (32, 48 + 32),     // d3, d2, d1
    (12, 48), (4, 32 + 3),                           // head_m, head_d
];

pub struct LightWeights {
    pub floats: Vec<f32>,
    pub offs: Vec<(u32, u32)>,
    pub max_m: f32,
    pub max_o: f32,
    pub max_d: f32,
}

fn layer_offsets(layers: &[(u32, u32)], n: usize, name: &str) -> Result<Vec<(u32, u32)>, String> {
    let mut offs = Vec::with_capacity(layers.len());
    let mut o = 0u32;
    for &(cout, cin) in layers {
        let w = o;
        o += cout * cin * 9;
        offs.push((w, o));
        o += cout;
    }
    if o as usize != n {
        return Err(format!("{name}: {n} floats, se esperaban {o}"));
    }
    Ok(offs)
}

/// MDTLN1 blob: magic, 4 x u32 channels, 3 x f32 bounds, u32 count, floats.
pub fn parse_light_weights(blob: &[u8]) -> Result<LightWeights, String> {
    if blob.len() < 40 || &blob[..6] != b"MDTLN1" {
        return Err("realism_light.bin: cabecera no válida (se espera MDTLN1)".into());
    }
    let u = |o: usize| u32::from_le_bytes([blob[o], blob[o + 1], blob[o + 2], blob[o + 3]]);
    let f = |o: usize| f32::from_le_bytes([blob[o], blob[o + 1], blob[o + 2], blob[o + 3]]);
    if [u(8), u(12), u(16), u(20)] != [32, 48, 64, 96] {
        return Err("realism_light.bin: arquitectura distinta (canales)".into());
    }
    let n = u(36) as usize;
    if blob.len() != 40 + n * 4 {
        return Err("realism_light.bin: tamaño incorrecto".into());
    }
    let floats: Vec<f32> = blob[40..].chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let offs = layer_offsets(&LAYERS_LIGHT, n, "realism_light.bin")?;
    Ok(LightWeights { floats, offs, max_m: f(24), max_o: f(28), max_d: f(32) })
}

/// v3 "PhotoNet" (training/look/photo_model.py): ONE model for light + colour of light (as v2),
/// texture and a learned material gloss map g that scales the input's own local highlights.
/// Encoder down to 1/32 for scene-wide (global illumination) context. No depth input.
pub const PHOTO_WEIGHTS: &[u8] = include_bytes!("../assets/realism_photo.bin");
pub const MAX_NET_PIXELS_PHOTO: u64 = 3_000_000;

/// (Cout, Cin) of every 3x3 conv of PhotoNet, state_dict order (export_runtime.py PHOTO_ORDER).
const LAYERS_PHOTO: [(u32, u32); 17] = [
    (32, 3), (48, 32), (64, 48), (96, 64),           // e1..e4
    (96, 96), (96, 96),                              // m4 a/b (1/16)
    (128, 96),                                       // e5 (1/32)
    (128, 128), (128, 128), (128, 128), (128, 128),  // mid.0..1 a/b
    (96, 128 + 96), (64, 96 + 64), (48, 64 + 48), (32, 48 + 32), // d4, d3, d2, d1
    (12, 48), (8, 32 + 3),                           // head_m, head_d (texture, gloss) x shuffle
];

pub struct PhotoWeights {
    pub floats: Vec<f32>,
    pub offs: Vec<(u32, u32)>,
    pub max_m: f32,
    pub max_o: f32,
    pub max_d: f32,
    pub max_g: f32,
    /// MDTPN2 (v3 Reflejos): gloss g = max_g * sigmoid(8 r - 4) >= 0 and the wide (2 + 6 px)
    /// highlight ring; MDTPN1: signed g = max_g * tanh(r), 2 px ring.
    pub gloss_pos: bool,
}

/// MDTPN1 / MDTPN2 blob: magic, 5 x u32 channels, 4 x f32 bounds, u32 count, floats.
pub fn parse_photo_weights(blob: &[u8]) -> Result<PhotoWeights, String> {
    if blob.len() < 48 || (&blob[..6] != b"MDTPN1" && &blob[..6] != b"MDTPN2") {
        return Err("realism_photo.bin: cabecera no válida (se espera MDTPN1/MDTPN2)".into());
    }
    let gloss_pos = &blob[..6] == b"MDTPN2";
    let u = |o: usize| u32::from_le_bytes([blob[o], blob[o + 1], blob[o + 2], blob[o + 3]]);
    let f = |o: usize| f32::from_le_bytes([blob[o], blob[o + 1], blob[o + 2], blob[o + 3]]);
    if [u(8), u(12), u(16), u(20), u(24)] != [32, 48, 64, 96, 128] {
        return Err("realism_photo.bin: arquitectura distinta (canales)".into());
    }
    let n = u(44) as usize;
    if blob.len() != 48 + n * 4 {
        return Err("realism_photo.bin: tamaño incorrecto".into());
    }
    let floats: Vec<f32> = blob[48..].chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let offs = layer_offsets(&LAYERS_PHOTO, n, "realism_photo.bin")?;
    Ok(PhotoWeights { floats, offs, max_m: f(28), max_o: f(32), max_d: f(36), max_g: f(40), gloss_pos })
}

/// v4 (photo4_model.py PhotoNet4): v3 Reflejos + geometry head, contact shadows and direct sun.
/// Blob MDTPN4: the MDTPN2 layout + head_v4 conv (4, 32 + 3) + sun Linear(128 -> 6), then a
/// 3 x f32 trailer (max_ao, max_sun, fov). Installed next to v3 as its own asset.
pub const PHOTO4_WEIGHTS: &[u8] = include_bytes!("../assets/realism_photo4.bin");

pub struct Photo4Weights {
    pub base: PhotoWeights,
    pub max_ao: f32,
    pub max_sun: f32,
    pub fov: f32,
    /// head_v4 (weight, bias) and sun (weight, bias) offsets in `base.floats`; fov is appended
    /// to the floats at `fov_off` (the v4 light pass reads it from the weight buffer).
    pub head_v4: (u32, u32),
    pub sun: (u32, u32),
    pub fov_off: u32,
}

pub fn parse_photo4_weights(blob: &[u8]) -> Result<Photo4Weights, String> {
    if blob.len() < 60 || &blob[..6] != b"MDTPN4" {
        return Err("realism_photo4.bin: cabecera no válida (se espera MDTPN4)".into());
    }
    let u = |o: usize| u32::from_le_bytes([blob[o], blob[o + 1], blob[o + 2], blob[o + 3]]);
    let f = |o: usize| f32::from_le_bytes([blob[o], blob[o + 1], blob[o + 2], blob[o + 3]]);
    if [u(8), u(12), u(16), u(20), u(24)] != [32, 48, 64, 96, 128] {
        return Err("realism_photo4.bin: arquitectura distinta (canales)".into());
    }
    let n = u(44) as usize;
    if blob.len() != 48 + n * 4 + 12 {
        return Err("realism_photo4.bin: tamaño incorrecto".into());
    }
    let mut floats: Vec<f32> = blob[48..48 + n * 4].chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let t = 48 + n * 4;
    let (max_ao, max_sun, fov) = (f(t), f(t + 4), f(t + 8));
    // Base layers, then head_v4 and the sun linear.
    let mut offs = Vec::with_capacity(LAYERS_PHOTO.len());
    let mut o = 0u32;
    for (cout, cin) in LAYERS_PHOTO.iter().copied().chain(std::iter::once((4, 32 + 3))) {
        let w = o;
        o += cout * cin * 9;
        offs.push((w, o));
        o += cout;
    }
    let head_v4 = *offs.last().unwrap();
    let sun = (o, o + 6 * 128);
    o += 6 * 128 + 6;
    if o as usize != n {
        return Err(format!("realism_photo4.bin: {n} floats, se esperaban {o}"));
    }
    let fov_off = floats.len() as u32;
    floats.push(fov);
    Ok(Photo4Weights {
        base: PhotoWeights { floats, offs, max_m: f(28), max_o: f(32), max_d: f(36), max_g: f(40), gloss_pos: true },
        max_ao, max_sun, fov, head_v4, sun, fov_off,
    })
}

/// (Cout, Cin) of every 3x3 conv in state_dict order; must match export_runtime.py ORDER.
const LAYERS: [(u32, u32); 13] = [
    (24, 3), (32, 24), (48, 32), (64, 48),           // e1..e4
    (64, 64), (64, 64), (64, 64), (64, 64),          // mid.0.a/b, mid.1.a/b
    (48, 64 + 48), (32, 48 + 32), (24, 32 + 24),     // d3, d2, d1
    (1, 32), (4, 24 + 3),                            // head_s, head_d
];

/// Parses the weight blob: returns the floats and each layer's (weight offset, bias offset).
pub fn parse_weights(blob: &[u8]) -> Result<(Vec<f32>, Vec<(u32, u32)>), String> {
    // MDTRL2 = replicate-padded network (MDTRL1 used zero padding and is not accepted any more).
    if blob.len() < 28 || &blob[..6] != b"MDTRL2" {
        return Err("realism_detail.bin: cabecera no válida (se espera MDTRL2)".into());
    }
    let u = |o: usize| u32::from_le_bytes([blob[o], blob[o + 1], blob[o + 2], blob[o + 3]]);
    if [u(8), u(12), u(16), u(20)] != [24, 32, 48, 64] {
        return Err("realism_detail.bin: arquitectura distinta (canales)".into());
    }
    let n = u(24) as usize;
    if blob.len() != 28 + n * 4 {
        return Err("realism_detail.bin: tamaño incorrecto".into());
    }
    let floats: Vec<f32> = blob[28..].chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let mut offs = Vec::with_capacity(LAYERS.len());
    let mut o = 0u32;
    for (cout, cin) in LAYERS {
        let w = o;
        o += cout * cin * 9;
        offs.push((w, o));
        o += cout;
    }
    if o as usize != n {
        return Err(format!("realism_detail.bin: {n} floats, se esperaban {o}"));
    }
    Ok((floats, offs))
}

/// Internal network size for a display of `disp_w` x `disp_h` at `scale_pct` % of it (25..100):
/// both sides multiples of 16 (four 2x downsamples), capped at MAX_NET_PIXELS.
pub fn net_dims(disp_w: u32, disp_h: u32, scale_pct: u32) -> (u32, u32) {
    net_dims_cap(disp_w, disp_h, scale_pct, MAX_NET_PIXELS)
}

/// Height of the LMU frames both models were trained on (768x432, training/look/train_look.py).
pub const TRAIN_NET_H: u32 = 432;

pub fn net_dims_cap(disp_w: u32, disp_h: u32, scale_pct: u32, cap: u64) -> (u32, u32) {
    let mut f = scale_pct.clamp(15, 100) as f64 / 100.0;
    let px = disp_w as f64 * disp_h as f64 * f * f;
    if px > cap as f64 {
        f *= (cap as f64 / px).sqrt();
    }
    let r16 = |v: f64| (((v / 16.0).floor() as u32) * 16).max(64);
    (r16(disp_w as f64 * f), r16(disp_h as f64 * f))
}

pub const HLSL: &str = r#"
cbuffer NetCB : register(b0) {
    uint aW; uint aH; uint aC; uint aOff;
    uint bW; uint bH; uint bC; uint bOff;
    uint inW; uint inH; uint unused0; uint stride;
    uint oW; uint oH; uint oC; uint oOff;
    uint wOff; uint biasOff; uint act; uint resOff;
    float actScale; uint shuffle; uint srcW; uint srcH;
    float kLight; float kTex; float gfEps; uint gfR;
    uint histOff; uint prevIOff; uint outIOff; uint hasHist;
};
StructuredBuffer<float> Wt : register(t0);
Texture2D<float4> Src : register(t1);
RWStructuredBuffer<float> Buf : register(u0);
// Temporal history (A, B, 2 lum planes): own buffer, persists between frames (cs_gf_temporal only).
RWStructuredBuffer<float> Hist : register(u1);
// v2 only: the final light field (12 ch -> 3 RGBA fp16 slices) and the detail plane as textures, so
// the full-resolution apply pass uses 4 hardware-filtered fetches instead of 52 buffer loads.
// MOut slice 3 / DOut .y = luminance of the network input at that resolution: the guides of the
// edge-aware upscales in ps_apply_light.
RWTexture2DArray<float4> MOut : register(u2);
RWTexture2D<float4> DOut : register(u3);

#define NONE 0xFFFFFFFF

// Exact area resample of the captured frame (srcW x srcH) to the network input (oW x oH), RGB planes.
[numthreads(8, 8, 1)]
void cs_prep(uint3 id : SV_DispatchThreadID) {
    if (id.x >= oW || id.y >= oH) return;
    float fx = float(srcW) / float(oW), fy = float(srcH) / float(oH);
    float x0 = id.x * fx, x1 = x0 + fx, y0 = id.y * fy, y1 = y0 + fy;
    float3 s = 0; float ws = 0;
    uint ty1 = min((uint)ceil(y1), srcH), tx1 = min((uint)ceil(x1), srcW);
    for (uint ty = (uint)y0; ty < ty1; ty++) {
        float wy = min(y1, ty + 1.0) - max(y0, (float)ty);
        for (uint tx = (uint)x0; tx < tx1; tx++) {
            float w = wy * (min(x1, tx + 1.0) - max(x0, (float)tx));
            s += Src.Load(int3(tx, ty, 0)).rgb * w;
            ws += w;
        }
    }
    s /= max(ws, 1e-6);
    uint p = id.y * oW + id.x, plane = oW * oH;
    Buf[oOff + p] = s.r; Buf[oOff + plane + p] = s.g; Buf[oOff + 2 * plane + p] = s.b;
    // v2: 4th input plane = depth; constant 0.5 without the depth engine (trained with dropout).
    if (aC == 4) Buf[oOff + 3 * plane + p] = 0.5;
}

// 2x antialiased bilinear downsample (== F.interpolate(..., antialias=True) at scale 0.5):
// taps 1/8 3/8 3/8 1/8 at 2i-1..2i+2 per axis, renormalised at the borders.
[numthreads(8, 8, 1)]
void cs_half(uint3 id : SV_DispatchThreadID) {
    if (id.x >= oW || id.y >= oH) return;
    const float k[4] = { 0.125, 0.375, 0.375, 0.125 };
    uint inPlane = aW * aH, plane = oW * oH;
    uint nc = aC == 0 ? 3 : aC;
    for (uint c = 0; c < nc; c++) {
        float s = 0, ws = 0;
        for (int j = 0; j < 4; j++) {
            int yy = int(id.y) * 2 - 1 + j;
            if (yy < 0 || yy >= int(aH)) continue;
            for (int i = 0; i < 4; i++) {
                int xx = int(id.x) * 2 - 1 + i;
                if (xx < 0 || xx >= int(aW)) continue;
                float w = k[j] * k[i];
                s += Buf[aOff + c * inPlane + yy * aW + xx] * w;
                ws += w;
            }
        }
        Buf[oOff + c * plane + id.y * oW + id.x] = s / ws;
    }
}

// Bilinear upsample (align_corners=False, like F.interpolate) of aC planes aW x aH -> oW x oH.
[numthreads(8, 8, 1)]
void cs_up(uint3 id : SV_DispatchThreadID) {
    if (id.x >= oW || id.y >= oH) return;
    float sx = max(0.0, (id.x + 0.5) * float(aW) / float(oW) - 0.5);
    float sy = max(0.0, (id.y + 0.5) * float(aH) / float(oH) - 0.5);
    uint x0 = min((uint)sx, aW - 1), y0 = min((uint)sy, aH - 1);
    uint x1 = min(x0 + 1, aW - 1), y1 = min(y0 + 1, aH - 1);
    float wx = sx - x0, wy = sy - y0;
    uint ip = aW * aH, op = oW * oH, o = id.y * oW + id.x;
    for (uint c = 0; c < aC; c++) {
        uint base = aOff + c * ip;
        float v = lerp(lerp(Buf[base + y0 * aW + x0], Buf[base + y0 * aW + x1], wx),
                       lerp(Buf[base + y1 * aW + x0], Buf[base + y1 * aW + x1], wx), wy);
        Buf[oOff + c * op + o] = v;
    }
}

// 3x3 conv, replicate padding 1, input = concat(A, B) both at inW x inH. Each thread computes PX
// horizontally adjacent output pixels x CO output channels (SV_GroupID.y picks the channel
// block); the block's weights are staged once in groupshared memory, each loaded input row
// segment feeds PX * 3 taps. CO and STRIDE are compile-time (#define prefix) so every array
// index below is constant and stays in registers.
#ifndef CO
#define CO 8
#endif
#ifndef STRIDE
#define STRIDE 1
#endif
#define PX 4
#define COLS ((PX - 1) * STRIDE + 3)
// Same groupshared size for both variants (32 KB limit of cs_5_0): CO 4 takes twice the inputs.
#if CO == 8
#define MAX_CIN 112
#else
#define MAX_CIN 224
#endif
#define TG 256
groupshared float sw[CO * MAX_CIN * 9];

void conv_plane(uint base, uint plane, uint W, uint ci, uint oy, int ix0, inout float acc[CO][PX]) {
    [unroll] for (uint ky = 0; ky < 3; ky++) {
        // Replicate padding (PyTorch padding_mode="replicate"): clamp to the edge, never zeros.
        int iy = clamp(int(oy * STRIDE + ky) - 1, 0, int(inH) - 1);
        uint row = base + ci * plane + iy * W;
        float r[COLS];
        [unroll] for (uint c = 0; c < COLS; c++) {
            r[c] = Buf[row + clamp(ix0 + int(c), 0, int(inW) - 1)];
        }
        [unroll] for (uint kx = 0; kx < 3; kx++) {
            uint wi = ci * 9 + ky * 3 + kx;
            [unroll] for (uint k = 0; k < CO; k++) {
                float wv = sw[k * ((aC + bC) * 9) + wi];
                [unroll] for (uint px = 0; px < PX; px++) acc[k][px] += wv * r[px * STRIDE + kx];
            }
        }
    }
}

[numthreads(TG, 1, 1)]
void cs_conv(uint3 gid : SV_GroupID, uint gi : SV_GroupIndex) {
    uint Cin = aC + bC;
    uint nW = Cin * 9;
    uint co0 = gid.y * CO;
    for (uint i = gi; i < CO * nW; i += TG) {
        uint k = i / nW;
        sw[i] = (co0 + k < oC) ? Wt[wOff + co0 * nW + i] : 0.0;
    }
    GroupMemoryBarrierWithGroupSync();

    uint tilesX = (oW + PX - 1) / PX;
    uint t = gid.x * TG + gi;
    if (t >= tilesX * oH) return;
    uint oy = t / tilesX;
    uint ox0 = (t - oy * tilesX) * PX;
    int ix0 = int(ox0 * STRIDE) - 1;

    float acc[CO][PX];
    [unroll] for (uint k0 = 0; k0 < CO; k0++) {
        float bv = (co0 + k0 < oC) ? Wt[biasOff + co0 + k0] : 0.0;
        [unroll] for (uint p0 = 0; p0 < PX; p0++) acc[k0][p0] = bv;
    }
    for (uint ci = 0; ci < aC; ci++) conv_plane(aOff, aW * aH, aW, ci, oy, ix0, acc);
    // B planes: weight index continues after A's channels.
    for (uint cj = 0; cj < bC; cj++) conv_plane(bOff - aC * bW * bH, bW * bH, bW, aC + cj, oy, ix0, acc);

    uint npix = oW * oH;
    [unroll] for (uint q = 0; q < CO; q++) {
        uint c = co0 + q;
        if (c >= oC) continue;
        [unroll] for (uint px = 0; px < PX; px++) {
            uint ox = ox0 + px;
            if (ox >= oW) continue;
            float v = acc[q][px];
            if (act == 1) v = v > 0 ? v : 0.2 * v;
            else if (act == 2) v = actScale * tanh(v);
            else if (act == 3) v = (c < 9 ? actScale : gfEps) * tanh(v);   // v2 head_m: matrix | offset
            else if (act == 4) v = (c < 4 ? actScale : gfEps) * tanh(v);   // v3 head_d: texture | gloss
            else if (act == 5) v = c < 4 ? actScale * tanh(v) : gfEps / (1.0 + exp(4.0 - 8.0 * v));   // v3 Reflejos: gloss >= 0
            else if (act == 6) v = (c == 0 ? 1.0 : (c < 3 ? actScale : gfEps)) / (1.0 + exp(-v));   // v4 head: z | k_ao | sun a
            uint pp = oy * oW + ox;
            if (shuffle) {
                // PixelShuffle(2): channel c -> plane c / 4, sub-pixel ((c % 4) / 2, c % 2) of 2x larger planes
                uint pl = c / 4, s4 = c % 4, dy = s4 / 2, dx = s4 % 2;
                Buf[oOff + pl * 4 * npix + (2 * oy + dy) * (2 * oW) + 2 * ox + dx] = v;
            } else {
                if (resOff != NONE) v += Buf[resOff + c * npix + pp];
                Buf[oOff + c * npix + pp] = v;
            }
        }
    }
}

// ---- Full-resolution application (guided filter, He et al. 2013 / fast guided upsampling) ----
// The network runs at the internal resolution. Upsampling its fields directly looked soft and
// drew double edges at 1440p, so instead the network's effect on luminance is fitted locally as
// lum(out) = A * lum(in) + B at the internal resolution and A, B are applied to the full-res
// frame: the effect keeps the sharpness of the original image.
float lumw(float3 c) { return dot(c, float3(0.2126, 0.7152, 0.0722)); }

float bil_buf(uint off, uint w, uint h, float sx, float sy) {
    sx = max(0.0, sx); sy = max(0.0, sy);
    uint x0 = min((uint)sx, w - 1), y0 = min((uint)sy, h - 1);
    uint x1 = min(x0 + 1, w - 1), y1 = min(y0 + 1, h - 1);
    float fx = sx - x0, fy = sy - y0;
    return lerp(lerp(Buf[off + y0 * w + x0], Buf[off + y0 * w + x1], fx),
                lerp(Buf[off + y1 * w + x0], Buf[off + y1 * w + x1], fx), fy);
}

// Stats at the internal resolution: I = lum(x), p = lum(x * exp(kLight * log_s) + kTex * d),
// I*p, I*I. aOff = X planes, bOff = d plane, resOff = log_s plane (inW x inH = 1/4 res).
// wOff != NONE (combined v1 + v2 mode, texture only): d minus its 1/8-res blur (wOff, srcW x srcH),
// i.e. only the fine detail; its low frequencies balance v1's own light and would wash the image.
[numthreads(8, 8, 1)]
void cs_gf_stats(uint3 id : SV_DispatchThreadID) {
    if (id.x >= oW || id.y >= oH) return;
    uint plane = oW * oH, p = id.y * oW + id.x;
    float3 x = float3(Buf[aOff + p], Buf[aOff + plane + p], Buf[aOff + 2 * plane + p]);
    float ls = bil_buf(resOff, inW, inH, (id.x + 0.5) * float(inW) / float(oW) - 0.5, (id.y + 0.5) * float(inH) / float(oH) - 0.5);
    float I = lumw(x);
    float dv = Buf[bOff + p];
    if (wOff != NONE)
        dv -= bil_buf(wOff, srcW, srcH, (id.x + 0.5) * float(srcW) / float(oW) - 0.5, (id.y + 0.5) * float(srcH) / float(oH) - 0.5);
    float pv = I * exp(kLight * ls) + kTex * dv;
    Buf[oOff + p] = I;
    Buf[oOff + plane + p] = pv;
    Buf[oOff + 2 * plane + p] = I * pv;
    Buf[oOff + 3 * plane + p] = I * I;
}

// Box means (radius gfR, clamped borders) of the 4 stats -> A, B planes.
[numthreads(8, 8, 1)]
void cs_gf_ab(uint3 id : SV_DispatchThreadID) {
    if (id.x >= oW || id.y >= oH) return;
    uint plane = oW * oH;
    float4 m = 0;
    int r = int(gfR);
    for (int dy = -r; dy <= r; dy++) {
        uint yy = (uint)clamp(int(id.y) + dy, 0, int(oH) - 1);
        for (int dx = -r; dx <= r; dx++) {
            uint q = yy * oW + (uint)clamp(int(id.x) + dx, 0, int(oW) - 1);
            m += float4(Buf[aOff + q], Buf[aOff + plane + q], Buf[aOff + 2 * plane + q], Buf[aOff + 3 * plane + q]);
        }
    }
    m /= float((2 * r + 1) * (2 * r + 1));
    float A = (m.z - m.x * m.y) / (m.w - m.x * m.x + gfEps);
    float B = m.y - A * m.x;
    uint p = id.y * oW + id.x;
    Buf[oOff + p] = A;
    Buf[oOff + plane + p] = B;
}

// Box means of A, B (same radius) -> final coefficients.
[numthreads(8, 8, 1)]
void cs_gf_smooth(uint3 id : SV_DispatchThreadID) {
    if (id.x >= oW || id.y >= oH) return;
    uint plane = oW * oH;
    float2 m = 0;
    int r = int(gfR);
    for (int dy = -r; dy <= r; dy++) {
        uint yy = (uint)clamp(int(id.y) + dy, 0, int(oH) - 1);
        for (int dx = -r; dx <= r; dx++) {
            uint q = yy * oW + (uint)clamp(int(id.x) + dx, 0, int(oW) - 1);
            m += float2(Buf[aOff + q], Buf[aOff + plane + q]);
        }
    }
    m /= float((2 * r + 1) * (2 * r + 1));
    uint p = id.y * oW + id.x;
    Buf[oOff + p] = m.x;
    Buf[oOff + plane + p] = m.y;
}

// Temporal stabilisation of A, B (2026-12-05): blend with the previous frame's coefficients where
// the image did not change (cockpit, sky, buildings), follow instantly where it did. alpha =
// clamp(actScale + gfEps * mean|dI|, actScale, 1) over a (2*gfR+1)^2 window. aOff = new A,B
// (updated in place), bOff = current lum plane; in the Hist buffer: histOff = A,B and prevIOff /
// outIOff = ping-pong lum planes (read previous, write current: no read/write race).
[numthreads(8, 8, 1)]
void cs_gf_temporal(uint3 id : SV_DispatchThreadID) {
    if (id.x >= oW || id.y >= oH) return;
    uint plane = oW * oH, p = id.y * oW + id.x;
    float A = Buf[aOff + p], B = Buf[aOff + plane + p];
    if (hasHist != 0) {
        float m = 0;
        int r = int(gfR);
        for (int dy = -r; dy <= r; dy++) {
            uint yy = (uint)clamp(int(id.y) + dy, 0, int(oH) - 1);
            for (int dx = -r; dx <= r; dx++) {
                uint q = yy * oW + (uint)clamp(int(id.x) + dx, 0, int(oW) - 1);
                m += abs(Buf[bOff + q] - Hist[prevIOff + q]);
            }
        }
        m /= float((2 * r + 1) * (2 * r + 1));
        float a = clamp(actScale + gfEps * m, actScale, 1.0);
        A = lerp(Hist[histOff + p], A, a);
        B = lerp(Hist[histOff + plane + p], B, a);
    }
    Buf[aOff + p] = A;
    Buf[aOff + plane + p] = B;
    Hist[histOff + p] = A;
    Hist[histOff + plane + p] = B;
    Hist[outIOff + p] = Buf[bOff + p];
}

// v2 temporal stabilisation of the 12-channel light field (oW x oH = 1/4 res, aOff), same rule as
// cs_gf_temporal: alpha = clamp(actScale + gfEps * |dI|, actScale, 1) with I = luminance of the
// 2x2 block of the half-res input (bOff, inW x inH). Hist: histOff = 12 planes, prev/out lum.
[numthreads(8, 8, 1)]
void cs_mtemp(uint3 id : SV_DispatchThreadID) {
    if (id.x >= oW || id.y >= oH) return;
    uint plane = oW * oH, p = id.y * oW + id.x, ip = inW * inH;
    float I = 0;
    [unroll] for (uint j = 0; j < 2; j++) {
        [unroll] for (uint i = 0; i < 2; i++) {
            uint q = min(id.y * 2 + j, inH - 1) * inW + min(id.x * 2 + i, inW - 1);
            I += lumw(float3(Buf[bOff + q], Buf[bOff + ip + q], Buf[bOff + 2 * ip + q]));
        }
    }
    I *= 0.25;
    float a = 1.0;
    if (hasHist != 0) a = clamp(actScale + gfEps * abs(I - Hist[prevIOff + p]), actScale, 1.0);
    for (uint c = 0; c < 12; c++) {
        float v = Buf[aOff + c * plane + p];
        if (hasHist != 0) v = lerp(Hist[histOff + c * plane + p], v, a);
        Buf[aOff + c * plane + p] = v;
        Hist[histOff + c * plane + p] = v;
    }
    Hist[outIOff + p] = I;
    [unroll] for (uint sl = 0; sl < 3; sl++) {
        MOut[uint3(id.xy, sl)] = float4(Buf[aOff + (4 * sl) * plane + p], Buf[aOff + (4 * sl + 1) * plane + p],
                                        Buf[aOff + (4 * sl + 2) * plane + p], Buf[aOff + (4 * sl + 3) * plane + p]);
    }
    MOut[uint3(id.xy, 3)] = float4(I, I, I, I);   // guide of the anti-halo upscale
}

// v2/v3: detail plane (aOff, oW x oH) -> fp16 texture (.x), plus the luminance of the network
// input x (bOff, same size) as the upscale guide (.y). v3 (resOff = gloss plane g): .z = material
// reflections g * spec, spec = the input's luminance above its ring mean at the internal resolution,
// clamped to [0, 0.12] (photo_model.spec_map, replicate borders).
static const int2 RING8[8] = { int2(-2, 0), int2(2, 0), int2(0, -2), int2(0, 2), int2(-1, -1), int2(1, -1), int2(-1, 1), int2(1, 1) };
float lum_x(uint off, uint plane, int2 q) {
    uint p = uint(clamp(q.y, 0, int(oH) - 1)) * oW + uint(clamp(q.x, 0, int(oW) - 1));
    return lumw(float3(Buf[off + p], Buf[off + plane + p], Buf[off + 2 * plane + p]));
}
[numthreads(8, 8, 1)]
void cs_dtex(uint3 id : SV_DispatchThreadID) {
    if (id.x >= oW || id.y >= oH) return;
    uint p = id.y * oW + id.x, plane = oW * oH;
    float L = lum_x(bOff, plane, int2(id.xy));
    float gs = 0;
    if (resOff != NONE) {
        float ring = 0;
        [unroll] for (int k = 0; k < 8; k++) ring += lum_x(bOff, plane, int2(id.xy) + RING8[k]);
        if (gfR == 1) {   // v3 Reflejos (MDTPN2): + the same ring at 6 px, mean of 16 taps
            [unroll] for (int k2 = 0; k2 < 8; k2++) ring += lum_x(bOff, plane, int2(id.xy) + 3 * RING8[k2]);
            ring *= 0.5;
        }
        gs = Buf[resOff + p] * clamp(L - ring / 8.0, 0.0, 0.12);
    }
    DOut[id.xy] = float4(Buf[aOff + p], L, gs, 0);
}

// ---- v4 (photo4_model.py): geometry, contact shadows, direct sun -------------------------------
// Light factor of v4 (RGB at 1/2 internal res): y = y_light * L + d + g * spec. L = AO * SUN.
RWTexture2D<float4> LOut : register(u4);

// Separable Gaussian of one plane (aOff -> oOff, oW x oH), replicate borders, sigma = actScale,
// radius gfR = ceil(3 sigma), shuffle = 0 horizontal / 1 vertical (== PhotoNet4._blur).
[numthreads(8, 8, 1)]
void cs_blur1d(uint3 id : SV_DispatchThreadID) {
    if (id.x >= oW || id.y >= oH) return;
    int r = int(gfR);
    float s = 0, ws = 0;
    for (int k = -r; k <= r; k++) {
        float w = exp(-float(k * k) / (2.0 * actScale * actScale));
        int2 q = int2(id.xy) + (shuffle == 0 ? int2(k, 0) : int2(0, k));
        q = clamp(q, int2(0, 0), int2(oW - 1, oH - 1));
        s += w * Buf[aOff + q.y * oW + q.x];
        ws += w;
    }
    Buf[oOff + id.y * oW + id.x] = s / ws;
}

// Sun direction + tint, one per frame: mean of the 1/32 features (aC planes of aW x aH at aOff),
// then Linear(aC -> 6) (weights wOff, bias biasOff). Out: oOff[0..2] = l (unit), [3..5] = tint.
// Temporal: blended with the previous frame (Hist[histOff..+6]) by actScale when hasHist.
groupshared float sv_mean[128];
groupshared float sv_out[6];
[numthreads(128, 1, 1)]
void cs_sunvec(uint gi : SV_GroupIndex) {
    uint n = aW * aH;
    if (gi < aC) {
        float s = 0;
        for (uint i = 0; i < n; i++) s += Buf[aOff + gi * n + i];
        sv_mean[gi] = s / float(n);
    }
    GroupMemoryBarrierWithGroupSync();
    if (gi < 6) {
        float s = Wt[biasOff + gi];
        for (uint c = 0; c < aC; c++) s += Wt[wOff + gi * aC + c] * sv_mean[c];
        sv_out[gi] = s;
    }
    GroupMemoryBarrierWithGroupSync();
    if (gi == 0) {
        float3 l = float3(sv_out[0], sv_out[1], sv_out[2]);
        l /= max(length(l), 1e-12);
        float3 t = 0.15 * tanh(float3(sv_out[3], sv_out[4], sv_out[5]));
        if (hasHist != 0) {
            float3 lp = float3(Hist[histOff], Hist[histOff + 1], Hist[histOff + 2]);
            float3 tp = float3(Hist[histOff + 3], Hist[histOff + 4], Hist[histOff + 5]);
            l = normalize(lerp(lp, l, actScale));
            t = lerp(tp, t, actScale);
        }
        Buf[oOff] = l.x; Buf[oOff + 1] = l.y; Buf[oOff + 2] = l.z;
        Buf[oOff + 3] = t.x; Buf[oOff + 4] = t.y; Buf[oOff + 5] = t.z;
        Hist[histOff] = l.x; Hist[histOff + 1] = l.y; Hist[histOff + 2] = l.z;
        Hist[histOff + 3] = t.x; Hist[histOff + 4] = t.y; Hist[histOff + 5] = t.z;
    }
}

// Camera-space position of pixel q from the fine-blurred z plane (bOff, oW x oH): x right, y up,
// camera looks down -z; depth relative (z feature = 1 + log10(disparity) / 4).
float3 v4_pos(int2 q, float f) {
    q = clamp(q, int2(0, 0), int2(oW - 1, oH - 1));
    float D = exp(-9.210340372 * (Buf[bOff + q.y * oW + q.x] - 1.0));
    float u = float(q.x) - float(oW) * 0.5, v = float(q.y) - float(oH) * 0.5;
    return float3(u * D / f, -v * D / f, -D);
}

// aOff = head_v4 output (z, k, -, a), bOff = zf = blur_1.5(z), srcW = sun vector offset (l, tint),
// Wt[biasOff] = horizontal FOV (deg, from the blob). Directional contact shadows (PhotoNet4.
// contact_occ): up = weighted mean of zf over the 12 pixels above (decay 4, replicate top),
// h(d) = d exp(-d / 0.06); sun masked on depth edges e = clamp(1 - 30 |zf - z|).
// Temporal (hasHist): blend with Hist[histOff] (3 planes) by clamp(actScale + gfEps |dI|), I = lum
// of the half-res input (wOff, 3 planes) vs Hist[histOff + 3 planes].
[numthreads(8, 8, 1)]
void cs_v4light(uint3 id : SV_DispatchThreadID) {
    if (id.x >= oW || id.y >= oH) return;
    uint P = oW * oH, p = id.y * oW + id.x;
    float z = Buf[aOff + p], k = Buf[aOff + P + p], a = Buf[aOff + 3 * P + p];
    float zf = Buf[bOff + p];
    float nearv = saturate((zf - 0.15) / 0.15);
    float up = 0, wsum = 0;
    [unroll] for (int j = 1; j <= 12; j++) {
        float wj = exp(-float(j) / 4.0);
        up += wj * Buf[bOff + uint(max(int(id.y) - j, 0)) * oW + id.x];
        wsum += wj;
    }
    float dd = max(up / wsum - zf, 0.0);
    float ao = clamp(exp(-k * dd * exp(-dd / 0.06) * nearv), 0.55, 1.0);
    a *= saturate(1.0 - 30.0 * abs(zf - z));
    float f = (float(oW) * 0.5) / tan(radians(Wt[biasOff]) * 0.5);
    int2 q = int2(id.xy);
    float3 du = (v4_pos(q + int2(1, 0), f) - v4_pos(q - int2(1, 0), f)) * 0.5;
    float3 dv = (v4_pos(q + int2(0, 1), f) - v4_pos(q - int2(0, 1), f)) * 0.5;
    float3 n = cross(dv, du);
    n /= (length(n) + 1e-6);
    if (n.z < 0) n = -n;
    float3 l = float3(Buf[srcW], Buf[srcW + 1], Buf[srcW + 2]);
    float3 t = float3(Buf[srcW + 3], Buf[srcW + 4], Buf[srcW + 5]);
    float shade = max(dot(n, l), 0.0);
    float3 L = ao * (1.0 + a * (2.0 * shade - 1.0)) * (1.0 + a * shade * t);
    float I = lumw(float3(Buf[wOff + p], Buf[wOff + P + p], Buf[wOff + 2 * P + p]));
    if (hasHist != 0) {
        float al = clamp(actScale + gfEps * abs(I - Hist[histOff + 3 * P + p]), actScale, 1.0);
        L = lerp(float3(Hist[histOff + p], Hist[histOff + P + p], Hist[histOff + 2 * P + p]), L, al);
    }
    Hist[histOff + p] = L.x; Hist[histOff + P + p] = L.y; Hist[histOff + 2 * P + p] = L.z;
    Hist[histOff + 3 * P + p] = I;
    LOut[id.xy] = float4(L, 1);
}

cbuffer ApplyCB : register(b0) {
    uint abW; uint abH; uint abOff; uint pad0;
    uint outW; uint outH; uint blackMode; uint pad2;
    float shadowAmt; float highAmt; float gloss; float micro;
    float colorMode; float skyAmt; float skyBlue; float localTone;
    uint blurW; uint blurH; uint blurOff; float rolloff;
    float veil; float haze; float globalTone; float nColour;
    uint dW; uint dH; uint dOff; float kM;
    float kO; float kD; float guide; float passes;
    float halo; float meanLod; float kS; float kV4;
};
StructuredBuffer<float> NetOut : register(t0);
Texture2D<float4> Orig : register(t1);
Texture2DArray<float4> MTex : register(t2);
Texture2D<float4> DTex : register(t3);
Texture2D<float4> L4Tex : register(t4);   // v4: light factor (AO x sun, RGB) at 1/2 internal res
SamplerState Lin : register(s0);

float sample_plane(uint off, uint w, uint h, float2 uv) {
    float sx = max(0.0, uv.x * w - 0.5), sy = max(0.0, uv.y * h - 0.5);
    uint x0 = min((uint)sx, w - 1), y0 = min((uint)sy, h - 1);
    uint x1 = min(x0 + 1, w - 1), y1 = min(y0 + 1, h - 1);
    float fx = sx - x0, fy = sy - y0;
    float a = lerp(NetOut[off + y0 * w + x0], NetOut[off + y0 * w + x1], fx);
    float b = lerp(NetOut[off + y1 * w + x0], NetOut[off + y1 * w + x1], fx);
    return lerp(a, b, fy);
}

float4 vs_full(uint vid : SV_VertexID) : SV_Position {
    float2 t = float2((vid << 1) & 2, vid & 2);
    return float4(t * float2(2, -2) + float2(-1, 1), 0, 1);
}

static const int2 HP_TAPS[8] = { int2(-2, 0), int2(2, 0), int2(0, -2), int2(0, 2), int2(-1, -1), int2(1, -1), int2(-1, 1), int2(1, 1) };

// Local mean luminance around px (8 taps, 2 px) at native resolution.
float local_lum(int2 px) {
    float Lb = 0;
    int2 lim = int2(outW - 1, outH - 1);
    [unroll] for (int k = 0; k < 8; k++) Lb += lumw(Orig.Load(int3(clamp(px + HP_TAPS[k], int2(0, 0), lim), 0)).rgb);
    return Lb / 8.0;
}

// Native-resolution high-pass of the luminance.
float high_pass(int2 px, float Lf) {
    return clamp(Lf - local_lum(px), -0.12, 0.12);
}

// Sky: upper part of the frame, bright, clearly bluish (not white walls), smooth.
float sky_mask(float3 c, float Lf, float2 uv, float hp) {
    return saturate((c.b - max(c.r, c.g)) * 10.0 - 0.1) * smoothstep(0.35, 0.6, Lf)
         * (1.0 - smoothstep(0.3, 0.6, uv.y)) * saturate(1.0 - abs(hp) * 40.0);
}

float3 looks(float3 y, float2 uv, float sky);

// Black restore (as DLSS 5 "Restauración de negros"): the effect may darken but never lifts the
// blacks. 1 = only near-black, 2 = smooth transition, 3 = deep blacks (up to dark greys).
float3 black_restore(float3 delta, float L) {
    if (blackMode == 0) return delta;
    float lim = blackMode == 1 ? 0.05 : (blackMode == 2 ? 0.12 : 0.25);
    return max(delta, 0.0) * smoothstep(0.0, lim, L) + min(delta, 0.0);
}

float4 ps_apply(float4 pos : SV_Position) : SV_Target {
    int2 px = int2(pos.xy);
    float4 c = Orig.Load(int3(px, 0));
    float2 uv = pos.xy / float2(outW, outH);
    float A = sample_plane(abOff, abW, abH, uv);
    float B = sample_plane(abOff + abW * abH, abW, abH, uv);
    float Lf = lumw(c.rgb);
    float dL = (A * Lf + B - Lf) * passes;

    // Tonal split: separate strength in shadows and highlights.
    dL *= lerp(shadowAmt, highAmt, smoothstep(0.15, 0.75, Lf));
    dL = black_restore(float3(dL, dL, dL), Lf).x;

    // Native-resolution high-pass: micro detail + gloss on bright surfaces.
    float hp = high_pass(px, Lf);
    float sky = sky_mask(c.rgb, Lf, uv, hp);

    // Only low-amplitude texture is boosted: strong edges (tree line against the sky, sign
    // borders) are left alone so micro detail / gloss never draw halos.
    float texOnly = saturate(1.0 - abs(hp) / 0.05);
    float hpGain = (micro * 0.8 + gloss * 1.6 * smoothstep(0.5, 0.9, Lf)) * (1.0 - sky) * texOnly;
    dL = dL * lerp(1.0, skyAmt, sky) + hp * hpGain;

    // Light colour: additive (same change on R,G,B) or multiplicative (keeps saturation).
    float3 y = lerp(c.rgb + dL, c.rgb * ((Lf + dL) / max(Lf, 0.02)), colorMode);
    return float4(saturate(looks(y, uv, sky)), c.a);
}

// Edge-aware upscale of the low-resolution network outputs (2026-12-05), the reason the network
// can run at its training scale (30 %) without soft halos: a joint-bilateral upsample. The 4
// bilinear taps are each weighted by how close the tap's low-res luminance (the guide stored next
// to the field) is to the luminance here, so a correction computed for the bright outside
// does not bleed onto the dark dash next to it (and vice versa). guide = 1 / sigma^2, 0 = bilinear.
static const int2 UP_TAPS[4] = { int2(0, 0), int2(1, 0), int2(0, 1), int2(1, 1) };

void up_weights(float2 uv, uint w, uint h, out int2 p0, out float4 wb) {
    float2 s = uv * float2(w, h) - 0.5;
    float2 b = floor(s), f = s - b;
    p0 = int2(b);
    wb = float4((1 - f.x) * (1 - f.y), f.x * (1 - f.y), (1 - f.x) * f.y, f.x * f.y);
}

float range_w(float gLow, float L) {
    float dl = gLow - L;
    return exp(-dl * dl * guide) + 1e-3;   // floor: falls back to bilinear when no tap matches
}

// v2: y = x + kM * (M - I) x + kO * o + kD * d, M/o from the smooth 1/4-res field (MTex, 12
// channels), d = luma detail at the internal resolution (DTex .x, guide .y). Then the same
// controls as v1.
float4 ps_apply_light(float4 pos : SV_Position) : SV_Target {
    int2 px = int2(pos.xy);
    float4 c = Orig.Load(int3(px, 0));
    float2 uv = pos.xy / float2(outW, outH);
    float3 x = c.rgb;
    float Lf = lumw(x);
    float Lloc = local_lum(px);
    float Lg = 0.5 * (Lf + Lloc);   // guide: this pixel, steadied by its neighbourhood (texture noise)

    // The network's own output is reproduced exactly as trained: M/o bilinear from 1/4 res to the
    // internal-resolution pixel centres (hardware filter, = F.interpolate), d per internal pixel.
    // Only the last step, internal resolution -> screen, is the guided upscale, with the
    // luminance of the network input at each internal pixel as guide (at 100 % it is a no-op).
    float4 m0 = 0, m1 = 0, m2 = 0;   // M row 0 | M[1][0] ; M[1][1..2] | M[2][0..1] ; M[2][2] | offset rgb
    float d = 0, gs = 0;
    float3 lt = 1;   // v4 light factor
    {
        int2 p0; float4 wb;
        if (kV4 > 0) lt = 0;
        up_weights(uv, dW, dH, p0, wb);
        int2 lim = int2(dW - 1, dH - 1);
        float2 inv = 1.0 / float2(dW, dH);
        float ws = 0;
        [unroll] for (int k = 0; k < 4; k++) {
            int2 q = clamp(p0 + UP_TAPS[k], int2(0, 0), lim);
            float4 t = DTex.Load(int3(q, 0));
            float w = wb[k] * range_w(t.y, Lg);
            float2 uq = (float2(q) + 0.5) * inv;
            m0 += w * MTex.SampleLevel(Lin, float3(uq, 0), 0);
            m1 += w * MTex.SampleLevel(Lin, float3(uq, 1), 0);
            m2 += w * MTex.SampleLevel(Lin, float3(uq, 2), 0);
            d += w * t.x;
            gs += w * t.z;
            if (kV4 > 0) lt += w * L4Tex.SampleLevel(Lin, uq, 0).rgb;
            ws += w;
        }
        m0 /= ws; m1 /= ws; m2 /= ws; d /= ws; gs /= ws;
        if (kV4 > 0) lt /= ws;
    }
    // Anti-halo (DLSS 5 "Anti-Halo"): the light field lives at 1/4 of the internal resolution and,
    // as trained, is interpolated bilinearly across edges: dark/bright rims around cars, kerbs and
    // the windscreen frame. halo > 0 blends in a guided upscale of that 4x step too (guide = the
    // field-resolution luminance in slice 3), so each side of an edge keeps its own light.
    if (halo > 0.001) {
        int2 p0; float4 wb;
        up_weights(uv, abW, abH, p0, wb);
        int2 lim = int2(abW - 1, abH - 1);
        float4 g0 = 0, g1 = 0, g2 = 0;
        float ws = 0;
        [unroll] for (int k = 0; k < 4; k++) {
            int2 q = clamp(p0 + UP_TAPS[k], int2(0, 0), lim);
            float w = wb[k] * range_w(MTex.Load(int4(q, 3, 0)).r, Lg);
            g0 += w * MTex.Load(int4(q, 0, 0));
            g1 += w * MTex.Load(int4(q, 1, 0));
            g2 += w * MTex.Load(int4(q, 2, 0));
            ws += w;
        }
        m0 = lerp(m0, g0 / ws, halo); m1 = lerp(m1, g1 / ws, halo); m2 = lerp(m2, g2 / ws, halo);
    }
    // Global lighting / local tone (DLSS 5 "Iluminación global" / "Tono local"): the field is split
    // into its frame mean (top mip of MTex) and the regional deviation from it.
    if (abs(localTone - 1.0) > 0.001 || abs(globalTone - 1.0) > 0.001) {
        float4 a0 = MTex.SampleLevel(Lin, float3(0.5, 0.5, 0), meanLod);
        float4 a1 = MTex.SampleLevel(Lin, float3(0.5, 0.5, 1), meanLod);
        float4 a2 = MTex.SampleLevel(Lin, float3(0.5, 0.5, 2), meanLod);
        m0 = a0 * globalTone + (m0 - a0) * localTone;
        m1 = a1 * globalTone + (m1 - a1) * localTone;
        m2 = a2 * globalTone + (m2 - a2) * localTone;
    }
    float3 dm = float3(dot(m0.xyz, x), dot(float3(m0.w, m1.x, m1.y), x), dot(float3(m1.z, m1.w, m2.x), x));
    float3 delta = kM * dm + kO * m2.yzw + kD * d + kS * gs;   // gs: v3 material reflections
    // v4: y = (x + dm + o) * L + d + g spec  ->  extra (x + dm + o) (L - 1), scaled by the user.
    if (kV4 > 0) delta += (x + kM * dm + kO * m2.yzw) * (lt - 1.0) * kV4;
    // Neural colour (DLSS 5 "Color Neural"): scales only the colour part of the change, the
    // brightness part stays.
    float dl = lumw(delta);
    delta = (dl + nColour * (delta - dl)) * passes;   // passes: DLSS 5 "Fast Passes" (extrapolation)
    delta *= lerp(shadowAmt, highAmt, smoothstep(0.15, 0.75, Lf));
    delta = black_restore(delta, Lf);
    float hp = clamp(Lf - Lloc, -0.12, 0.12);
    float sky = sky_mask(x, Lf, uv, hp);
    float texOnly = saturate(1.0 - abs(hp) / 0.05);
    float hpGain = (micro * 0.8 + gloss * 1.6 * smoothstep(0.5, 0.9, Lf)) * (1.0 - sky) * texOnly;
    float3 y = x + delta * lerp(1.0, skyAmt, sky) + hp * hpGain;
    return float4(saturate(looks(y, uv, sky)), c.a);
}

// Shared tail of both apply shaders: bluer sky + camera looks.
float3 looks(float3 y, float2 uv, float sky) {
    // Deeper, bluer sky.
    if (skyBlue > 0.001 && sky > 0.001) {
        float Ly = lumw(y);
        float3 s = Ly + (y - Ly) * (1.0 + 0.7 * skyBlue);
        s = lerp(s, s * float3(0.94, 0.99, 1.07), skyBlue);
        y = lerp(y, s, sky);
    }

    // Camera-like looks taken from real driver's-eye onboards (2026-12-05). They need the local
    // average colour: a 1/64-res blur of the frame (cs_half chain), bilinear.
    if (veil > 0.001 || haze > 0.001) {
        uint bp = blurW * blurH;
        float3 Cb = float3(sample_plane(blurOff, blurW, blurH, uv),
                           sample_plane(blurOff + bp, blurW, blurH, uv),
                           sample_plane(blurOff + 2 * bp, blurW, blurH, uv));
        float Lb2 = lumw(Cb);
        // Windscreen veil: what is seen through the glass (bright surroundings in a cockpit view)
        // has less contrast than the cabin, plus a faint grey glare of the dash on the glass.
        // Bottom of the frame (wheel, gloves, dash) is never "through the glass".
        float outside = smoothstep(0.3, 0.55, Lb2) * (1.0 - smoothstep(0.5, 0.72, uv.y));
        float v = veil * outside;
        y = lerp(y, Cb, 0.2 * v);
        y += v * 0.035 * (1.0 - y);
        // Aerial perspective: the band just below the sky (far trees, hills, grandstands) loses
        // contrast and saturation and turns blue-grey. Heuristic until runtime depth is wired.
        float band = smoothstep(0.08, 0.3, uv.y) * (1.0 - smoothstep(0.42, 0.6, uv.y));
        float far = haze * band * smoothstep(0.12, 0.25, Lb2) * (1.0 - sky);
        float Lh = lumw(y);
        float3 hz = lerp(float3(Lh, Lh, Lh), y, 1.0 - 0.35 * far);
        hz = lerp(hz, max(Lb2, 0.45) * float3(0.86, 0.93, 1.06), 0.16 * far);
        y = lerp(y, hz, saturate(far * 2.0));
    }
    // Soft highlight roll-off: bright areas approach white gradually (camera shoulder) and lose
    // saturation instead of clipping hard.
    if (rolloff > 0.001) {
        float L = lumw(y), knee = lerp(0.95, 0.6, rolloff);
        if (L > knee) {
            float t = (L - knee) / (1.0 - knee);
            float Ln = knee + (1.0 - knee) * t / (1.0 + 0.6 * rolloff * t);
            y *= Ln / max(L, 1e-3);
            y = lerp(y, float3(Ln, Ln, Ln), 0.35 * rolloff * t);
        }
    }
    return y;
}
"#;

#[cfg(target_os = "windows")]
pub mod win {
    use super::*;
    use std::ffi::c_void;
    use windows::core::{s, PCSTR};
    use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
    use windows::Win32::Graphics::Direct3D::D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST;
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::Dxgi::Common::*;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct NetCB {
        a_w: u32, a_h: u32, a_c: u32, a_off: u32,
        b_w: u32, b_h: u32, b_c: u32, b_off: u32,
        in_w: u32, in_h: u32, up_a: u32, stride: u32,
        o_w: u32, o_h: u32, o_c: u32, o_off: u32,
        w_off: u32, bias_off: u32, act: u32, res_off: u32,
        act_scale: f32, shuffle: u32, src_w: u32, src_h: u32,
        k_light: f32, k_tex: f32, gf_eps: f32, gf_r: u32,
        hist_off: u32, prev_i_off: u32, out_i_off: u32, has_hist: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct ApplyCB {
        ab_w: u32, ab_h: u32, ab_off: u32, _p0: u32,
        out_w: u32, out_h: u32, black_mode: u32, _p2: u32,
        shadow_amt: f32, high_amt: f32, gloss: f32, micro: f32,
        color_mode: f32, sky_amt: f32, sky_blue: f32, local_tone: f32,
        blur_w: u32, blur_h: u32, blur_off: u32, rolloff: f32,
        veil: f32, haze: f32, global_tone: f32, n_colour: f32,
        d_w: u32, d_h: u32, d_off: u32, k_m: f32,
        k_o: f32, k_d: f32, guide: f32, passes: f32,
        halo: f32, mean_lod: f32, k_s: f32, k_v4: f32,
    }

    /// Every user control of the pass (FX Studio "Realismo IA" card).
    #[derive(Clone, Copy, Debug)]
    pub struct RealismSettings {
        pub intensity: f32,
        pub light: f32,
        pub texture: f32,
        /// 0 = no temporal smoothing .. 1 = maximum (new-frame weight 1 - 0.9 * s in static areas).
        pub stability: f32,
        /// Guided-filter radius in internal pixels (1..4): larger = smoother, less shimmer.
        pub smooth: u32,
        pub shadows: f32,
        pub highlights: f32,
        pub gloss: f32,
        pub micro: f32,
        pub color: f32,
        pub sky: f32,
        pub sky_blue: f32,
        /// Soft highlight roll-off (0..1), windscreen veil (0..1), aerial perspective / haze (0..1).
        pub rolloff: f32,
        pub veil: f32,
        pub haze: f32,
        /// v2: edge-aware (luminance-guided) upscale of the network output; false = bilinear.
        pub guided: bool,
        /// Controls matching the DLSS 5 card. v2: local tone / global lighting (0..2: regional
        /// deviation of the light field vs its frame mean), neural colour (0..2: colour part of
        /// the change), anti-halo (0..1: guided upscale of the 1/4-res light field too).
        /// Both: passes (1..4: extrapolation of the change), black restore (0 off, 1 near-black,
        /// 2 smooth, 3 deep).
        pub local_tone: f32,
        pub global_tone: f32,
        pub n_colour: f32,
        pub halo: f32,
        pub passes: f32,
        pub black: u32,
        /// v1 only: texture = fine detail only (combined v1 + v2 mode, where v2 does the light).
        pub tex_highpass: bool,
        /// v3: strength of the learned material reflections (0..2).
        pub reflect: f32,
        /// v4: strength of the direct sun + contact shadows (0..2).
        pub sun: f32,
    }

    /// Range weight of the guided upscale: exp(-dL^2 / sigma^2), sigma = 0.08 in luminance.
    const GUIDE_INV_SIGMA2: f32 = 1.0 / (0.08 * 0.08);

    impl Default for RealismSettings {
        fn default() -> Self {
            Self { intensity: 1.0, light: 1.0, texture: 1.0, stability: 0.85, smooth: 2, shadows: 1.0, highlights: 1.0, gloss: 0.0, micro: 0.0, color: 0.0, sky: 1.0, sky_blue: 0.0, rolloff: 0.0, veil: 0.0, haze: 0.0, guided: true, local_tone: 1.0, global_tone: 1.0, n_colour: 1.0, halo: 0.0, passes: 1.0, black: 0, tex_highpass: false, reflect: 1.0, sun: 1.0 }
        }
    }

    const NONE: u32 = u32::MAX;
    /// Guided filter window radius (internal-res pixels) and regularisation.
    const GF_R: u32 = 2;
    const GF_EPS: f32 = 1e-4;
    /// Temporal blend: minimum weight of the new frame and its growth with local image change
    /// (flicker_eval.py: -20..-28 % flicker in static areas, effect strength unchanged).
    const TEMP_BASE: f32 = 0.25;
    const TEMP_GAIN: f32 = 10.0;

    #[derive(Clone, Copy)]
    enum Kind { Prep, Half, Up, Conv { narrow: bool, stride2: bool }, GfStats, GfAb, GfSmooth, GfTemporal, MTemp, DTex, Blur1d, SunVec, V4Light }

    /// 0 = v1 DetailNet (texture + grey light field), 1 = v2 LightNet (colour of light + detail).
    pub const MODEL_DETAIL: u32 = 0;
    pub const MODEL_LIGHT: u32 = 1;
    pub const MODEL_PHOTO: u32 = 2;
    /// v4 phase 1 (realism_photo4.bin): v3 Reflejos + contact shadows + direct sun.
    pub const MODEL_PHOTO4: u32 = 3;

    struct Pass {
        kind: Kind,
        cb: NetCB,
        groups: (u32, u32),
    }

    pub struct RealismNet {
        pub net_w: u32,
        pub net_h: u32,
        pub scale_pct: u32,
        pub model: u32,
        disp_w: u32,
        disp_h: u32,
        buf: ID3D11Buffer,
        buf_uav: ID3D11UnorderedAccessView,
        hist_uav: ID3D11UnorderedAccessView,
        buf_srv: ID3D11ShaderResourceView,
        wt_srv: ID3D11ShaderResourceView,
        cs_prep: ID3D11ComputeShader,
        cs_half: ID3D11ComputeShader,
        cs_up: ID3D11ComputeShader,
        cs_gf: [ID3D11ComputeShader; 4],
        /// [narrow (CO 4) * 2 + stride2]
        cs_conv: [ID3D11ComputeShader; 4],
        cs_mtemp: ID3D11ComputeShader,
        cs_dtex: ID3D11ComputeShader,
        cs_blur1d: ID3D11ComputeShader,
        cs_sunvec: ID3D11ComputeShader,
        cs_v4light: ID3D11ComputeShader,
        /// v2: light field / detail textures (UAV written by cs_mtemp / cs_dtex, SRV read by the apply).
        light_tex: Option<LightTex>,
        vs: ID3D11VertexShader,
        ps: ID3D11PixelShader,
        ps_light: ID3D11PixelShader,
        net_cb: ID3D11Buffer,
        apply_cb: ID3D11Buffer,
        src_tex: ID3D11Texture2D,
        src_srv: ID3D11ShaderResourceView,
        dst_rtv: ID3D11RenderTargetView,
        passes: Vec<Pass>,
        ls: (u32, u32, u32),
        d: (u32, u32, u32),
        ab: (u32, u32, u32),
        /// Coarse blur of the frame (w, h, offset): local average colour for veil / haze.
        blur: (u32, u32, u32),
        /// Lum ping-pong planes for the temporal pass and which one holds the previous frame.
        lum_planes: [u32; 2],
        /// v1: 1/8-res blur of d (texture-only mode of the combined v1 + v2); NONE for v2.
        d_lo: u32,
        parity: std::cell::Cell<usize>,
        has_hist: std::cell::Cell<bool>,
    }

    /// `prefix` is prepended to the HLSL (e.g. "#define CO 4\n" for the narrow conv variant).
    fn compile(entry: PCSTR, target: PCSTR, prefix: &str) -> Result<Vec<u8>, String> {
        unsafe {
            let mut blob = None;
            let mut err = None;
            let src = format!("{prefix}{HLSL}");
            let r = D3DCompile(src.as_ptr() as *const c_void, src.len(), None, None, None, entry, target,
                1 << 15 /* D3DCOMPILE_OPTIMIZATION_LEVEL3 */, 0, &mut blob, Some(&mut err));
            if let Err(e) = r {
                let msg = err
                    .map(|b| String::from_utf8_lossy(std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize())).to_string())
                    .unwrap_or_else(|| e.to_string());
                return Err(format!("Realismo IA, shader {}: {msg}", entry.to_string().unwrap_or_default()));
            }
            let b = blob.ok_or("Realismo IA: blob nulo")?;
            Ok(std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize()).to_vec())
        }
    }

    /// Compiled bytecode of every shader. FXC needs ~60 s for the unrolled conv variants, so this
    /// is built once in a background thread (variants in parallel) and cached on disk; the FX
    /// thread never waits for it (see `poll_blobs`).
    pub struct Blobs {
        prep: Vec<u8>,
        half: Vec<u8>,
        up: Vec<u8>,
        gf: [Vec<u8>; 4],
        /// [narrow (CO 4) * 2 + stride2]
        conv: [Vec<u8>; 4],
        vs: Vec<u8>,
        ps: Vec<u8>,
        mtemp: Vec<u8>,
        ps_light: Vec<u8>,
        dtex: Vec<u8>,
        blur1d: Vec<u8>,
        sunvec: Vec<u8>,
        v4light: Vec<u8>,
    }

    const CONV_DEFINES: [&str; 4] = [
        "#define CO 8\n#define STRIDE 1\n",
        "#define CO 8\n#define STRIDE 2\n",
        "#define CO 4\n#define STRIDE 1\n",
        "#define CO 4\n#define STRIDE 2\n",
    ];

    fn cache_file() -> Option<std::path::PathBuf> {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        HLSL.hash(&mut h);
        CONV_DEFINES.hash(&mut h);
        let dir = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("MDT-HUD").join("realism_cache");
        Some(dir.join(format!("shaders_{:016x}.bin", h.finish())))
    }

    impl Blobs {
        fn all(&self) -> Vec<&Vec<u8>> {
            let mut v = vec![&self.prep, &self.half, &self.up];
            v.extend(self.gf.iter());
            v.extend(self.conv.iter());
            v.push(&self.vs);
            v.push(&self.ps);
            v.push(&self.mtemp);
            v.push(&self.ps_light);
            v.push(&self.dtex);
            v.push(&self.blur1d);
            v.push(&self.sunvec);
            v.push(&self.v4light);
            v
        }

        fn from_cache(path: &std::path::Path) -> Option<Self> {
            let b = std::fs::read(path).ok()?;
            let mut parts = Vec::new();
            let mut o = 0usize;
            while o + 4 <= b.len() {
                let n = u32::from_le_bytes(b[o..o + 4].try_into().ok()?) as usize;
                o += 4;
                parts.push(b.get(o..o + n)?.to_vec());
                o += n;
            }
            if parts.len() != 19 {
                return None;
            }
            let mut it = parts.into_iter();
            let mut next = || it.next().unwrap();
            Some(Self { prep: next(), half: next(), up: next(), gf: [next(), next(), next(), next()], conv: [next(), next(), next(), next()], vs: next(), ps: next(), mtemp: next(), ps_light: next(), dtex: next(), blur1d: next(), sunvec: next(), v4light: next() })
        }

        fn to_cache(&self, path: &std::path::Path) {
            let mut out = Vec::new();
            for p in self.all() {
                out.extend_from_slice(&(p.len() as u32).to_le_bytes());
                out.extend_from_slice(p);
            }
            if let Some(dir) = path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let tmp = path.with_extension("tmp");
            if std::fs::write(&tmp, out).is_ok() {
                let _ = std::fs::rename(&tmp, path);
            }
        }

        /// Disk cache, else compile (conv variants on 4 threads) and store.
        pub fn load_or_compile() -> Result<Self, String> {
            let cache = cache_file();
            if let Some(b) = cache.as_deref().and_then(Self::from_cache) {
                return Ok(b);
            }
            let conv: Vec<Result<Vec<u8>, String>> = std::thread::scope(|sc| {
                let hs: Vec<_> = CONV_DEFINES.iter().map(|d| sc.spawn(move || compile(s!("cs_conv"), s!("cs_5_0"), d))).collect();
                hs.into_iter().map(|h| h.join().unwrap_or_else(|_| Err("Realismo IA: hilo de compilación".into()))).collect()
            });
            let mut conv = conv.into_iter();
            let mut c = || conv.next().unwrap();
            let b = Self {
                prep: compile(s!("cs_prep"), s!("cs_5_0"), "")?,
                half: compile(s!("cs_half"), s!("cs_5_0"), "")?,
                up: compile(s!("cs_up"), s!("cs_5_0"), "")?,
                gf: [
                    compile(s!("cs_gf_stats"), s!("cs_5_0"), "")?,
                    compile(s!("cs_gf_ab"), s!("cs_5_0"), "")?,
                    compile(s!("cs_gf_smooth"), s!("cs_5_0"), "")?,
                    compile(s!("cs_gf_temporal"), s!("cs_5_0"), "")?,
                ],
                conv: [c()?, c()?, c()?, c()?],
                vs: compile(s!("vs_full"), s!("vs_5_0"), "")?,
                ps: compile(s!("ps_apply"), s!("ps_5_0"), "")?,
                mtemp: compile(s!("cs_mtemp"), s!("cs_5_0"), "")?,
                ps_light: compile(s!("ps_apply_light"), s!("ps_5_0"), "")?,
                dtex: compile(s!("cs_dtex"), s!("cs_5_0"), "")?,
                blur1d: compile(s!("cs_blur1d"), s!("cs_5_0"), "")?,
                sunvec: compile(s!("cs_sunvec"), s!("cs_5_0"), "")?,
                v4light: compile(s!("cs_v4light"), s!("cs_5_0"), "")?,
            };
            if let Some(p) = cache.as_deref() {
                b.to_cache(p);
            }
            Ok(b)
        }
    }

    pub enum BlobPoll {
        Pending,
        Ready(std::sync::Arc<Blobs>),
        Failed(String),
    }

    static BLOBS: std::sync::OnceLock<std::sync::Mutex<Option<Result<std::sync::Arc<Blobs>, String>>>> = std::sync::OnceLock::new();

    /// Non-blocking: starts the background build on first call, then reports its state.
    pub fn poll_blobs() -> BlobPoll {
        let mut started = false;
        let cell = BLOBS.get_or_init(|| {
            started = true;
            std::sync::Mutex::new(None)
        });
        if started {
            std::thread::Builder::new()
                .name("mdt-realism-shaders".into())
                .spawn(|| {
                    let r = Blobs::load_or_compile().map(std::sync::Arc::new);
                    if let Some(c) = BLOBS.get() {
                        if let Ok(mut g) = c.lock() {
                            *g = Some(r);
                        }
                    }
                })
                .ok();
        }
        match cell.lock().ok().and_then(|g| g.clone()) {
            None => BlobPoll::Pending,
            Some(Ok(b)) => BlobPoll::Ready(b),
            Some(Err(e)) => BlobPoll::Failed(e),
        }
    }

    fn structured(device: &ID3D11Device, n: u32, init: Option<&[f32]>, uav: bool) -> Result<ID3D11Buffer, String> {
        let desc = D3D11_BUFFER_DESC {
            ByteWidth: n * 4,
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | if uav { D3D11_BIND_UNORDERED_ACCESS.0 } else { 0 }) as u32,
            CPUAccessFlags: 0,
            MiscFlags: D3D11_RESOURCE_MISC_BUFFER_STRUCTURED.0 as u32,
            StructureByteStride: 4,
        };
        let data = init.map(|d| D3D11_SUBRESOURCE_DATA { pSysMem: d.as_ptr() as *const c_void, SysMemPitch: 0, SysMemSlicePitch: 0 });
        let mut b = None;
        unsafe {
            device
                .CreateBuffer(&desc, data.as_ref().map(|d| d as *const _), Some(&mut b))
                .map_err(|e| format!("Realismo IA CreateBuffer: {e}"))?;
        }
        b.ok_or_else(|| "Realismo IA: buffer nulo".into())
    }

    fn dyn_cb<T>(device: &ID3D11Device) -> Result<ID3D11Buffer, String> {
        let desc = D3D11_BUFFER_DESC {
            ByteWidth: std::mem::size_of::<T>() as u32,
            Usage: D3D11_USAGE_DYNAMIC,
            BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
            CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
            MiscFlags: 0,
            StructureByteStride: 0,
        };
        let mut b = None;
        unsafe { device.CreateBuffer(&desc, None, Some(&mut b)).map_err(|e| format!("Realismo IA cbuffer: {e}"))? };
        b.ok_or_else(|| "Realismo IA: cbuffer nulo".into())
    }

    unsafe fn upload<T: Copy>(ctx: &ID3D11DeviceContext, buf: &ID3D11Buffer, v: &T) {
        let mut m = D3D11_MAPPED_SUBRESOURCE::default();
        if ctx.Map(buf, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut m)).is_ok() {
            std::ptr::copy_nonoverlapping(v, m.pData as *mut T, 1);
            ctx.Unmap(buf, 0);
        }
    }

    impl RealismNet {
        /// `target` is the captured frame texture (BGRA8, needs RENDER_TARGET binding): the
        /// pass reads a copy of it and writes the result back into it.
        pub fn new(device: &ID3D11Device, target: &ID3D11Texture2D, scale_pct: u32, model: u32, blobs: &Blobs) -> Result<Self, String> {
            // v2 and v3 both use the light-field textures and ps_apply_light.
            let light = model == MODEL_LIGHT || model == MODEL_PHOTO || model == MODEL_PHOTO4;
            let mut v4: Option<V4Info> = None;
            let (floats, offs, bounds, max_g, gloss_pos) = match model {
                MODEL_PHOTO4 => {
                    let pw = parse_photo4_weights(PHOTO4_WEIGHTS)?;
                    v4 = Some(V4Info { max_ao: pw.max_ao, max_sun: pw.max_sun, sun: pw.sun, fov_off: pw.fov_off });
                    let b = pw.base;
                    (b.floats, b.offs, (b.max_m, b.max_o, b.max_d), b.max_g, true)
                }
                MODEL_LIGHT => {
                    let lw = parse_light_weights(LIGHT_WEIGHTS)?;
                    (lw.floats, lw.offs, (lw.max_m, lw.max_o, lw.max_d), 0.0, false)
                }
                MODEL_PHOTO => {
                    let pw = parse_photo_weights(PHOTO_WEIGHTS)?;
                    (pw.floats, pw.offs, (pw.max_m, pw.max_o, pw.max_d), pw.max_g, pw.gloss_pos)
                }
                _ => {
                    let (f, o) = parse_weights(WEIGHTS)?;
                    (f, o, (0.0, 0.0, 0.0), 0.0, false)
                }
            };
            let mut td = D3D11_TEXTURE2D_DESC::default();
            unsafe { target.GetDesc(&mut td) };
            let (disp_w, disp_h) = (td.Width, td.Height);
            let cap = match model { MODEL_LIGHT => MAX_NET_PIXELS_LIGHT, MODEL_PHOTO | MODEL_PHOTO4 => MAX_NET_PIXELS_PHOTO, _ => MAX_NET_PIXELS };
            let (w, h) = net_dims_cap(disp_w, disp_h, scale_pct, cap);
            let plan = match model {
                MODEL_LIGHT => plan_light(w, h, disp_w, disp_h, &offs, bounds),
                MODEL_PHOTO | MODEL_PHOTO4 => plan_photo(w, h, disp_w, disp_h, &offs, bounds, max_g, gloss_pos, v4.as_ref()),
                _ => plan_detail(w, h, disp_w, disp_h, &offs),
            };
            if plan.total as u64 >= 1u64 << 27 {
                return Err(format!("Realismo IA: red {w}x{h} demasiado grande para un buffer"));
            }
            unsafe {
                let buf = structured(device, plan.total, None, true)?;
                let hist_buf = structured(device, plan.hist_len, None, true)?;
                let mut hist_uav = None;
                device.CreateUnorderedAccessView(&hist_buf, None, Some(&mut hist_uav)).map_err(|e| format!("Realismo IA UAV historial: {e}"))?;
                let mut buf_uav = None;
                device.CreateUnorderedAccessView(&buf, None, Some(&mut buf_uav)).map_err(|e| format!("Realismo IA UAV: {e}"))?;
                let mut buf_srv = None;
                device.CreateShaderResourceView(&buf, None, Some(&mut buf_srv)).map_err(|e| format!("Realismo IA SRV: {e}"))?;
                let wt = structured(device, floats.len() as u32, Some(&floats), false)?;
                let mut wt_srv = None;
                device.CreateShaderResourceView(&wt, None, Some(&mut wt_srv)).map_err(|e| format!("Realismo IA SRV pesos: {e}"))?;

                let mk_cs = |b: &Vec<u8>| -> Result<ID3D11ComputeShader, String> {
                    let mut cs = None;
                    device.CreateComputeShader(b, None, Some(&mut cs)).map_err(|e| format!("Realismo IA CS: {e}"))?;
                    cs.ok_or_else(|| "Realismo IA: CS nulo".into())
                };
                let mk_ps = |b: &Vec<u8>| -> Result<ID3D11PixelShader, String> {
                    let mut ps = None;
                    device.CreatePixelShader(b, None, Some(&mut ps)).map_err(|e| format!("Realismo IA PS: {e}"))?;
                    ps.ok_or_else(|| "Realismo IA: PS nulo".into())
                };
                let mut vs = None;
                device.CreateVertexShader(&blobs.vs, None, Some(&mut vs)).map_err(|e| format!("Realismo IA VS: {e}"))?;

                let src_desc = D3D11_TEXTURE2D_DESC {
                    Width: disp_w, Height: disp_h, MipLevels: 1, ArraySize: 1, Format: td.Format,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32, CPUAccessFlags: 0, MiscFlags: 0,
                };
                let mut src_tex = None;
                device.CreateTexture2D(&src_desc, None, Some(&mut src_tex)).map_err(|e| format!("Realismo IA src: {e}"))?;
                let src_tex: ID3D11Texture2D = src_tex.ok_or("Realismo IA: src nulo")?;
                let mut src_srv = None;
                device.CreateShaderResourceView(&src_tex, None, Some(&mut src_srv)).map_err(|e| format!("Realismo IA src SRV: {e}"))?;
                let mut dst_rtv = None;
                device.CreateRenderTargetView(target, None, Some(&mut dst_rtv)).map_err(|e| format!("Realismo IA RTV: {e}"))?;

                Ok(Self {
                    net_w: w,
                    net_h: h,
                    scale_pct,
                    model,
                    disp_w,
                    disp_h,
                    buf,
                    buf_uav: buf_uav.ok_or("Realismo IA: UAV nulo")?,
                    hist_uav: hist_uav.ok_or("Realismo IA: UAV historial nulo")?,
                    buf_srv: buf_srv.ok_or("Realismo IA: SRV nulo")?,
                    wt_srv: wt_srv.ok_or("Realismo IA: SRV pesos nulo")?,
                    cs_prep: mk_cs(&blobs.prep)?,
                    cs_half: mk_cs(&blobs.half)?,
                    cs_up: mk_cs(&blobs.up)?,
                    cs_gf: [mk_cs(&blobs.gf[0])?, mk_cs(&blobs.gf[1])?, mk_cs(&blobs.gf[2])?, mk_cs(&blobs.gf[3])?],
                    cs_conv: [mk_cs(&blobs.conv[0])?, mk_cs(&blobs.conv[1])?, mk_cs(&blobs.conv[2])?, mk_cs(&blobs.conv[3])?],
                    cs_mtemp: mk_cs(&blobs.mtemp)?,
                    cs_dtex: mk_cs(&blobs.dtex)?,
                    cs_blur1d: mk_cs(&blobs.blur1d)?,
                    cs_sunvec: mk_cs(&blobs.sunvec)?,
                    cs_v4light: mk_cs(&blobs.v4light)?,
                    light_tex: if light { Some(light_textures(device, plan.ab.0, plan.ab.1, plan.d.0, plan.d.1, plan.l4)?) } else { None },
                    vs: vs.ok_or("Realismo IA: VS nulo")?,
                    ps: mk_ps(&blobs.ps)?,
                    ps_light: mk_ps(&blobs.ps_light)?,
                    net_cb: dyn_cb::<NetCB>(device)?,
                    apply_cb: dyn_cb::<ApplyCB>(device)?,
                    src_tex,
                    src_srv: src_srv.ok_or("Realismo IA: src SRV nulo")?,
                    dst_rtv: dst_rtv.ok_or("Realismo IA: RTV nulo")?,
                    passes: plan.passes,
                    ls: plan.ls,
                    d: plan.d,
                    ab: plan.ab,
                    blur: plan.blur,
                    lum_planes: plan.lum_planes,
                    d_lo: plan.d_lo,
                    parity: std::cell::Cell::new(0),
                    has_hist: std::cell::Cell::new(false),
                })
            }
        }
    }

    struct LightTex {
        m_uav: ID3D11UnorderedAccessView,
        m_srv: ID3D11ShaderResourceView,
        d_uav: ID3D11UnorderedAccessView,
        d_srv: ID3D11ShaderResourceView,
        sampler: ID3D11SamplerState,
        /// v4: light factor texture (1/2 internal res).
        l4: Option<(ID3D11UnorderedAccessView, ID3D11ShaderResourceView)>,
    }

    unsafe fn light_textures(device: &ID3D11Device, mw: u32, mh: u32, dw: u32, dh: u32, l4: (u32, u32)) -> Result<LightTex, String> {
        // `mips`: full chain + GenerateMips (light field: the top mip is its frame mean).
        let tex = |w: u32, h: u32, arr: u32, fmt: DXGI_FORMAT, mips: bool| -> Result<ID3D11Texture2D, String> {
            let rt = if mips { D3D11_BIND_RENDER_TARGET.0 } else { 0 };
            let d = D3D11_TEXTURE2D_DESC {
                Width: w, Height: h, MipLevels: if mips { 0 } else { 1 }, ArraySize: arr, Format: fmt,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_DEFAULT,
                BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_UNORDERED_ACCESS.0 | rt) as u32, CPUAccessFlags: 0,
                MiscFlags: if mips { D3D11_RESOURCE_MISC_GENERATE_MIPS.0 as u32 } else { 0 },
            };
            let mut t = None;
            device.CreateTexture2D(&d, None, Some(&mut t)).map_err(|e| format!("Realismo IA tex v2: {e}"))?;
            t.ok_or_else(|| "Realismo IA: tex v2 nula".into())
        };
        let mt = tex(mw, mh, 4, DXGI_FORMAT_R16G16B16A16_FLOAT, true)?;
        let dt = tex(dw, dh, 1, DXGI_FORMAT_R16G16B16A16_FLOAT, false)?;
        let (mut m_uav, mut m_srv, mut d_uav, mut d_srv) = (None, None, None, None);
        device.CreateUnorderedAccessView(&mt, None, Some(&mut m_uav)).map_err(|e| e.to_string())?;
        device.CreateShaderResourceView(&mt, None, Some(&mut m_srv)).map_err(|e| e.to_string())?;
        device.CreateUnorderedAccessView(&dt, None, Some(&mut d_uav)).map_err(|e| e.to_string())?;
        device.CreateShaderResourceView(&dt, None, Some(&mut d_srv)).map_err(|e| e.to_string())?;
        let sd = D3D11_SAMPLER_DESC {
            Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
            AddressU: D3D11_TEXTURE_ADDRESS_CLAMP, AddressV: D3D11_TEXTURE_ADDRESS_CLAMP, AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
            MipLODBias: 0.0, MaxAnisotropy: 1, ComparisonFunc: D3D11_COMPARISON_NEVER, BorderColor: [0.0; 4], MinLOD: 0.0, MaxLOD: f32::MAX,
        };
        let mut sampler = None;
        device.CreateSamplerState(&sd, Some(&mut sampler)).map_err(|e| e.to_string())?;
        let l4 = if l4.0 > 0 {
            let lt = tex(l4.0, l4.1, 1, DXGI_FORMAT_R16G16B16A16_FLOAT, false)?;
            let (mut u, mut v) = (None, None);
            device.CreateUnorderedAccessView(&lt, None, Some(&mut u)).map_err(|e| e.to_string())?;
            device.CreateShaderResourceView(&lt, None, Some(&mut v)).map_err(|e| e.to_string())?;
            Some((u.ok_or("UAV v4 nulo")?, v.ok_or("SRV v4 nulo")?))
        } else {
            None
        };
        Ok(LightTex {
            l4,
            m_uav: m_uav.ok_or("UAV v2 nulo")?,
            m_srv: m_srv.ok_or("SRV v2 nulo")?,
            d_uav: d_uav.ok_or("UAV v2 nulo")?,
            d_srv: d_srv.ok_or("SRV v2 nulo")?,
            sampler: sampler.ok_or("sampler nulo")?,
        })
    }

    /// Buffer layout + pass list of one network at internal size w x h.
    struct Plan {
        passes: Vec<Pass>,
        total: u32,
        hist_len: u32,
        ls: (u32, u32, u32),
        d: (u32, u32, u32),
        ab: (u32, u32, u32),
        blur: (u32, u32, u32),
        lum_planes: [u32; 2],
        d_lo: u32,
        /// v4 light factor texture size (0, 0 = none).
        l4: (u32, u32),
    }

    /// v4 parameters of plan_photo (Photo4Weights).
    struct V4Info {
        max_ao: f32,
        max_sun: f32,
        sun: (u32, u32),
        fov_off: u32,
    }

    /// 3x3 conv pass. A and B are both at the conv input resolution `inp`.
    #[allow(clippy::too_many_arguments)]
    fn conv_pass(offs: &[(u32, u32)], layer: usize, a: (u32, u32, u32, u32), b: Option<(u32, u32, u32, u32)>,
                 inp: (u32, u32), stride: u32, out: (u32, u32, u32, u32), act: u32, scale: f32, res: u32, shuffle: bool) -> Pass {
        let (b_w, b_h, b_c, b_off) = b.unwrap_or((0, 0, 0, 0));
        let cb = NetCB {
            a_w: a.0, a_h: a.1, a_c: a.2, a_off: a.3,
            b_w, b_h, b_c, b_off,
            in_w: inp.0, in_h: inp.1, up_a: 0, stride,
            o_w: out.0, o_h: out.1, o_c: out.2, o_off: out.3,
            w_off: offs[layer].0, bias_off: offs[layer].1, act, res_off: res,
            act_scale: scale, shuffle: shuffle as u32, src_w: 0, src_h: 0,
            k_light: 0.0, k_tex: 0.0, gf_eps: 0.0, gf_r: 0,
            hist_off: 0, prev_i_off: 0, out_i_off: 0, has_hist: 0,
        };
        // Small planes: 4 channels per thread for more parallelism; wide inputs (> 112 channels)
        // need the CO 4 variant to fit the 32 KB of groupshared weights. Each thread = 4 pixels in x.
        let narrow = out.0 * out.1 < 8192 || a.2 + b_c > 112;
        let co = if narrow { 4 } else { 8 };
        let tiles = out.0.div_ceil(4) * out.1;
        Pass { kind: Kind::Conv { narrow, stride2: stride == 2 }, cb, groups: (tiles.div_ceil(256), out.2.div_ceil(co)) }
    }

    fn up_pass(a: (u32, u32, u32, u32), out: (u32, u32, u32)) -> Pass {
        Pass {
            kind: Kind::Up,
            cb: NetCB { a_w: a.0, a_h: a.1, a_c: a.2, a_off: a.3, o_w: out.0, o_h: out.1, o_off: out.2, ..Default::default() },
            groups: (out.0.div_ceil(8), out.1.div_ceil(8)),
        }
    }

    fn half_pass(a: (u32, u32, u32), c: u32, out: (u32, u32, u32)) -> Pass {
        Pass {
            kind: Kind::Half,
            cb: NetCB { a_w: a.0, a_h: a.1, a_c: c, a_off: a.2, o_w: out.0, o_h: out.1, o_off: out.2, ..Default::default() },
            groups: (out.0.div_ceil(8), out.1.div_ceil(8)),
        }
    }

    /// Blur chain for the apply pass (local average colour): `half` -> 1/4 .. 1/32 (3 ch each).
    fn blur_chain(passes: &mut Vec<Pass>, alloc: &mut dyn FnMut(u32, u32, u32) -> u32, half: (u32, u32, u32)) -> (u32, u32, u32) {
        let (mut cw, mut ch, mut coff) = half;
        for _ in 0..4 {
            let (nw, nh) = ((cw / 2).max(1), (ch / 2).max(1));
            let o = alloc(3, nw, nh);
            passes.push(half_pass((cw, ch, coff), 0, (nw, nh, o)));
            (cw, ch, coff) = (nw, nh, o);
        }
        (cw, ch, coff)
    }

    /// v2 LightNet. Activation arena with g1 aliased onto the encoder planes that are dead by d1
    /// (f2 .. up2), head_m runs before d1 so g2 is free too.
    fn plan_light(w: u32, h: u32, disp_w: u32, disp_h: u32, offs: &[(u32, u32)], bounds: (f32, f32, f32)) -> Plan {
        let (w2, h2, w4, h4, w8, h8, w16, h16) = (w / 2, h / 2, w / 4, h / 4, w / 8, h / 8, w / 16, h / 16);
        let mut top = 0u32;
        let mut alloc = |c: u32, ww: u32, hh: u32| { let o = top; top += c * ww * hh; o };
        let x = alloc(4, w, h);
        let half = alloc(4, w2, h2);
        let f1 = alloc(32, w2, h2);
        let f2 = alloc(48, w4, h4);
        let f3 = alloc(64, w8, h8);
        let e4 = alloc(96, w16, h16);
        let t = alloc(96, w16, h16);
        let m1 = alloc(96, w16, h16);
        let m2 = alloc(96, w16, h16);
        let m3 = alloc(96, w16, h16);
        let up3 = alloc(96, w8, h8);
        let g3 = alloc(64, w8, h8);
        let up2 = alloc(64, w4, h4);
        let g2 = alloc(48, w4, h4);
        let mf = alloc(12, w4, h4);
        let up1 = alloc(48, w2, h2);
        let d = alloc(1, w, h);
        // g1 (32 x w2 x h2) over f2 .. up2 when it fits, else its own region.
        // f2 .. up2 are contiguous and end where g2 starts.
        let g1 = if g2 - f2 >= 32 * w2 * h2 { f2 } else { alloc(32, w2, h2) };
        let mut passes = vec![
            Pass { kind: Kind::Prep, cb: NetCB { a_c: 4, o_w: w, o_h: h, o_off: x, src_w: disp_w, src_h: disp_h, ..Default::default() }, groups: (w.div_ceil(8), h.div_ceil(8)) },
            half_pass((w, h, x), 4, (w2, h2, half)),
        ];
        let blur = blur_chain(&mut passes, &mut alloc, (w2, h2, half));
        let total = top;
        let lk = 1;
        let c = |l, a, b, i, s, o, act, sc, r, sh| conv_pass(offs, l, a, b, i, s, o, act, sc, r, sh);
        passes.push(c(0, (w2, h2, 4, half), None, (w2, h2), 1, (w2, h2, 32, f1), lk, 0.0, NONE, false));
        passes.push(c(1, (w2, h2, 32, f1), None, (w2, h2), 2, (w4, h4, 48, f2), lk, 0.0, NONE, false));
        passes.push(c(2, (w4, h4, 48, f2), None, (w4, h4), 2, (w8, h8, 64, f3), lk, 0.0, NONE, false));
        passes.push(c(3, (w8, h8, 64, f3), None, (w8, h8), 2, (w16, h16, 96, e4), lk, 0.0, NONE, false));
        // mid: 3 ResBlocks x + b(leaky(a(x)))
        let mut prev = e4;
        for (i, out) in [m1, m2, m3].into_iter().enumerate() {
            passes.push(c(4 + 2 * i, (w16, h16, 96, prev), None, (w16, h16), 1, (w16, h16, 96, t), lk, 0.0, NONE, false));
            passes.push(c(5 + 2 * i, (w16, h16, 96, t), None, (w16, h16), 1, (w16, h16, 96, out), 0, 0.0, prev, false));
            prev = out;
        }
        passes.push(up_pass((w16, h16, 96, m3), (w8, h8, up3)));
        passes.push(c(10, (w8, h8, 96, up3), Some((w8, h8, 64, f3)), (w8, h8), 1, (w8, h8, 64, g3), lk, 0.0, NONE, false));
        passes.push(up_pass((w8, h8, 64, g3), (w4, h4, up2)));
        passes.push(c(11, (w4, h4, 64, up2), Some((w4, h4, 48, f2)), (w4, h4), 1, (w4, h4, 48, g2), lk, 0.0, NONE, false));
        // head_m (matrix | offset, bounded by tanh) before d1: g1 overwrites the encoder planes.
        let mut hm = c(13, (w4, h4, 48, g2), None, (w4, h4), 1, (w4, h4, 12, mf), 3, bounds.0, NONE, false);
        hm.cb.gf_eps = bounds.1;
        passes.push(hm);
        passes.push(up_pass((w4, h4, 48, g2), (w2, h2, up1)));
        passes.push(c(12, (w2, h2, 48, up1), Some((w2, h2, 32, f1)), (w2, h2), 1, (w2, h2, 32, g1), lk, 0.0, NONE, false));
        passes.push(c(14, (w2, h2, 32, g1), Some((w2, h2, 3, half)), (w2, h2), 1, (w2, h2, 4, d), 2, bounds.2, NONE, true));
        // Temporal stabilisation of the light field (Hist: 12 planes + 2 lum planes at 1/4 res).
        let p4 = w4 * h4;
        passes.push(Pass {
            kind: Kind::MTemp,
            cb: NetCB { a_off: mf, b_off: half, in_w: w2, in_h: h2, o_w: w4, o_h: h4, hist_off: 0, act_scale: TEMP_BASE, gf_eps: TEMP_GAIN * 2.0, ..Default::default() },
            groups: (w4.div_ceil(8), h4.div_ceil(8)),
        });
        passes.push(Pass { kind: Kind::DTex, cb: NetCB { a_off: d, b_off: x, res_off: NONE, o_w: w, o_h: h, ..Default::default() }, groups: (w.div_ceil(8), h.div_ceil(8)) });
        Plan { passes, total, hist_len: 14 * p4, ls: (0, 0, 0), d: (w, h, d), ab: (w4, h4, mf), blur, lum_planes: [12 * p4, 13 * p4], d_lo: NONE, l4: (0, 0) }
    }

    /// v3 PhotoNet: v2's layout plus the 1/16 ResBlock, the 1/32 level (sizes rounded up like a
    /// stride-2 conv: 27 -> 14) and the (texture, gloss) head. g1 aliases the encoder planes that
    /// are dead by d1 (f2 .. up2), as in v2.
    #[allow(clippy::too_many_arguments)]
    #[allow(clippy::too_many_arguments)]
    fn plan_photo(w: u32, h: u32, disp_w: u32, disp_h: u32, offs: &[(u32, u32)], bounds: (f32, f32, f32), max_g: f32, gloss_pos: bool, v4: Option<&V4Info>) -> Plan {
        let (w2, h2, w4, h4, w8, h8, w16, h16) = (w / 2, h / 2, w / 4, h / 4, w / 8, h / 8, w / 16, h / 16);
        let (w32, h32) = (w16.div_ceil(2), h16.div_ceil(2));
        let mut top = 0u32;
        let mut alloc = |c: u32, ww: u32, hh: u32| { let o = top; top += c * ww * hh; o };
        let x = alloc(3, w, h);
        let half = alloc(3, w2, h2);
        let f1 = alloc(32, w2, h2);
        let f2 = alloc(48, w4, h4);
        let f3 = alloc(64, w8, h8);
        let e4 = alloc(96, w16, h16);
        let t16 = alloc(96, w16, h16);
        let m4 = alloc(96, w16, h16);
        let e5 = alloc(128, w32, h32);
        let t32 = alloc(128, w32, h32);
        let m1 = alloc(128, w32, h32);
        let m2 = alloc(128, w32, h32);
        let up4 = alloc(128, w16, h16);
        let g4 = alloc(96, w16, h16);
        let up3 = alloc(96, w8, h8);
        let g3 = alloc(64, w8, h8);
        let up2 = alloc(64, w4, h4);
        let g2 = alloc(48, w4, h4);
        let mf = alloc(12, w4, h4);
        let up1 = alloc(48, w2, h2);
        let dg = alloc(2, w, h); // plane 0 = texture d, plane 1 = gloss g
        let g1 = if g2 - f2 >= 32 * w2 * h2 { f2 } else { alloc(32, w2, h2) };
        // v4: head output (z, k_fine, k_wide, a), z blurs (fine, wide, scratch), sun vector.
        let (v4raw, zbf, ztmp, sunv) = if v4.is_some() {
            (alloc(4, w2, h2), alloc(1, w2, h2), alloc(1, w2, h2), alloc(8, 1, 1))
        } else {
            (NONE, NONE, NONE, NONE)
        };
        let mut passes = vec![
            Pass { kind: Kind::Prep, cb: NetCB { a_c: 3, o_w: w, o_h: h, o_off: x, src_w: disp_w, src_h: disp_h, ..Default::default() }, groups: (w.div_ceil(8), h.div_ceil(8)) },
            half_pass((w, h, x), 3, (w2, h2, half)),
        ];
        let blur = blur_chain(&mut passes, &mut alloc, (w2, h2, half));
        let total = top;
        let lk = 1;
        let c = |l, a, b, i, s, o, act, sc, r, sh| conv_pass(offs, l, a, b, i, s, o, act, sc, r, sh);
        passes.push(c(0, (w2, h2, 3, half), None, (w2, h2), 1, (w2, h2, 32, f1), lk, 0.0, NONE, false));
        passes.push(c(1, (w2, h2, 32, f1), None, (w2, h2), 2, (w4, h4, 48, f2), lk, 0.0, NONE, false));
        passes.push(c(2, (w4, h4, 48, f2), None, (w4, h4), 2, (w8, h8, 64, f3), lk, 0.0, NONE, false));
        passes.push(c(3, (w8, h8, 64, f3), None, (w8, h8), 2, (w16, h16, 96, e4), lk, 0.0, NONE, false));
        passes.push(c(4, (w16, h16, 96, e4), None, (w16, h16), 1, (w16, h16, 96, t16), lk, 0.0, NONE, false));
        passes.push(c(5, (w16, h16, 96, t16), None, (w16, h16), 1, (w16, h16, 96, m4), 0, 0.0, e4, false));
        passes.push(c(6, (w16, h16, 96, m4), None, (w16, h16), 2, (w32, h32, 128, e5), lk, 0.0, NONE, false));
        let mut prev = e5;
        for (i, out) in [m1, m2].into_iter().enumerate() {
            passes.push(c(7 + 2 * i, (w32, h32, 128, prev), None, (w32, h32), 1, (w32, h32, 128, t32), lk, 0.0, NONE, false));
            passes.push(c(8 + 2 * i, (w32, h32, 128, t32), None, (w32, h32), 1, (w32, h32, 128, out), 0, 0.0, prev, false));
            prev = out;
        }
        let p4 = w4 * h4;
        let (p2, hist_sun, hist_l4) = (w2 * h2, 14 * p4, 14 * p4 + 8);
        if let Some(v) = v4 {
            // Sun direction + tint from the mean of the 1/32 features (before g1 reuses this memory).
            passes.push(Pass {
                kind: Kind::SunVec,
                cb: NetCB { a_w: w32, a_h: h32, a_c: 128, a_off: m2, w_off: v.sun.0, bias_off: v.sun.1, o_off: sunv, hist_off: hist_sun, ..Default::default() },
                groups: (1, 1),
            });
        }
        passes.push(up_pass((w32, h32, 128, m2), (w16, h16, up4)));
        passes.push(c(11, (w16, h16, 128, up4), Some((w16, h16, 96, m4)), (w16, h16), 1, (w16, h16, 96, g4), lk, 0.0, NONE, false));
        passes.push(up_pass((w16, h16, 96, g4), (w8, h8, up3)));
        passes.push(c(12, (w8, h8, 96, up3), Some((w8, h8, 64, f3)), (w8, h8), 1, (w8, h8, 64, g3), lk, 0.0, NONE, false));
        passes.push(up_pass((w8, h8, 64, g3), (w4, h4, up2)));
        passes.push(c(13, (w4, h4, 64, up2), Some((w4, h4, 48, f2)), (w4, h4), 1, (w4, h4, 48, g2), lk, 0.0, NONE, false));
        let mut hm = c(15, (w4, h4, 48, g2), None, (w4, h4), 1, (w4, h4, 12, mf), 3, bounds.0, NONE, false);
        hm.cb.gf_eps = bounds.1;
        passes.push(hm);
        passes.push(up_pass((w4, h4, 48, g2), (w2, h2, up1)));
        passes.push(c(14, (w2, h2, 48, up1), Some((w2, h2, 32, f1)), (w2, h2), 1, (w2, h2, 32, g1), lk, 0.0, NONE, false));
        let mut hd = c(16, (w2, h2, 32, g1), Some((w2, h2, 3, half)), (w2, h2), 1, (w2, h2, 8, dg), if gloss_pos { 5 } else { 4 }, bounds.2, NONE, true);
        hd.cb.gf_eps = max_g;
        passes.push(hd);
        if let Some(v) = v4 {
            let mut hv = c(17, (w2, h2, 32, g1), Some((w2, h2, 3, half)), (w2, h2), 1, (w2, h2, 4, v4raw), 6, v.max_ao, NONE, false);
            hv.cb.gf_eps = v.max_sun;
            passes.push(hv);
            let g8 = (w2.div_ceil(8), h2.div_ceil(8));
            // Separable Gaussian of z (PhotoNet4.k_f sigma 1.5 r 5), replicate borders.
            for (sigma, r, out) in [(1.5f32, 5u32, zbf)] {
                passes.push(Pass { kind: Kind::Blur1d, cb: NetCB { a_off: v4raw, o_off: ztmp, o_w: w2, o_h: h2, act_scale: sigma, gf_r: r, shuffle: 0, ..Default::default() }, groups: g8 });
                passes.push(Pass { kind: Kind::Blur1d, cb: NetCB { a_off: ztmp, o_off: out, o_w: w2, o_h: h2, act_scale: sigma, gf_r: r, shuffle: 1, ..Default::default() }, groups: g8 });
            }
            passes.push(Pass {
                kind: Kind::V4Light,
                cb: NetCB { a_off: v4raw, b_off: zbf, src_w: sunv, w_off: half, bias_off: v.fov_off, o_w: w2, o_h: h2, hist_off: hist_l4, gf_eps: TEMP_GAIN * 2.0, ..Default::default() },
                groups: g8,
            });
        }
        passes.push(Pass {
            kind: Kind::MTemp,
            cb: NetCB { a_off: mf, b_off: half, in_w: w2, in_h: h2, o_w: w4, o_h: h4, hist_off: 0, act_scale: TEMP_BASE, gf_eps: TEMP_GAIN * 2.0, ..Default::default() },
            groups: (w4.div_ceil(8), h4.div_ceil(8)),
        });
        passes.push(Pass { kind: Kind::DTex, cb: NetCB { a_off: dg, b_off: x, res_off: dg + w * h, o_w: w, o_h: h, gf_r: gloss_pos as u32, ..Default::default() }, groups: (w.div_ceil(8), h.div_ceil(8)) });
        let (hist_len, l4) = if v4.is_some() { (hist_l4 + 4 * p2, (w2, h2)) } else { (14 * p4, (0, 0)) };
        Plan { passes, total, hist_len, ls: (0, 0, 0), d: (w, h, dg), ab: (w4, h4, mf), blur, lum_planes: [12 * p4, 13 * p4], d_lo: NONE, l4 }
    }

    /// v1 DetailNet (unchanged layout, see the history of this file).
    fn plan_detail(w: u32, h: u32, disp_w: u32, disp_h: u32, offs: &[(u32, u32)]) -> Plan {
        {
            let (w2, h2, w4, h4, w8, h8, w16, h16) = (w / 2, h / 2, w / 4, h / 4, w / 8, h / 8, w / 16, h / 16);

            // Activation arena: [C][H][W] planes, one region per tensor.
            let mut top = 0u32;
            let mut alloc = |c: u32, ww: u32, hh: u32| { let o = top; top += c * ww * hh; o };
            let x = alloc(3, w, h);
            let half = alloc(3, w2, h2);
            let f1 = alloc(24, w2, h2);
            let f2 = alloc(32, w4, h4);
            let f3 = alloc(48, w8, h8);
            let e4 = alloc(64, w16, h16);
            let t = alloc(64, w16, h16);
            let m1 = alloc(64, w16, h16);
            let m2 = alloc(64, w16, h16);
            let g3 = alloc(48, w8, h8);
            let g2 = alloc(32, w4, h4);
            let g1 = alloc(24, w2, h2);
            let ls = alloc(1, w4, h4);
            let d = alloc(1, w, h);
            // Decoder inputs upsampled once (cs_up) instead of per conv tap.
            let up3 = alloc(64, w8, h8);
            let up2 = alloc(48, w4, h4);
            let up1 = alloc(32, w2, h2);
            let mut top2 = top;
            let mut alloc2 = |c: u32, ww: u32, hh: u32| { let o = top2; top2 += c * ww * hh; o };
            // Temporal history in its own buffer (persists between frames): A, B + 2 lum planes.
            let hist = 0u32;
            let (lum_a, lum_b) = (2 * w * h, 3 * w * h);
            // Guided-filter planes (stats I, p, I*p, I*I; A/B; smoothed A/B = 8 full planes) reuse
            // up1 (32 half planes = 8 full planes), which is dead once d1 has run.
            let gfs = up1;
            let gfab = up1 + 4 * w * h;
            let gfab2 = up1 + 6 * w * h;

            let conv = |layer: usize, a: (u32, u32, u32, u32), b: Option<(u32, u32, u32, u32)>,
                        inp: (u32, u32), stride: u32, out: (u32, u32, u32, u32), act: u32, scale: f32,
                        res: u32, shuffle: bool| conv_pass(offs, layer, a, b, inp, stride, out, act, scale, res, shuffle);
            let up = up_pass;
            let leaky = 1;
            let mut passes = vec![
                Pass { kind: Kind::Prep, cb: NetCB { o_w: w, o_h: h, o_off: x, src_w: disp_w, src_h: disp_h, ..Default::default() }, groups: (w.div_ceil(8), h.div_ceil(8)) },
                Pass { kind: Kind::Half, cb: NetCB { a_w: w, a_h: h, a_off: x, o_w: w2, o_h: h2, o_off: half, ..Default::default() }, groups: (w2.div_ceil(8), h2.div_ceil(8)) },
            ];
            let blur = blur_chain(&mut passes, &mut alloc2, (w2, h2, half));
            // 1/2, 1/4, 1/8 of d: its low frequencies, removed in the texture-only (combined) mode.
            let (d2p, d4p, d8p) = (alloc2(1, w2, h2), alloc2(1, w4, h4), alloc2(1, w8, h8));
            let total = top2;
            passes.push(conv(0, (w2, h2, 3, half), None, (w2, h2), 1, (w2, h2, 24, f1), leaky, 0.0, NONE, false));
            passes.push(conv(1, (w2, h2, 24, f1), None, (w2, h2), 2, (w4, h4, 32, f2), leaky, 0.0, NONE, false));
            passes.push(conv(2, (w4, h4, 32, f2), None, (w4, h4), 2, (w8, h8, 48, f3), leaky, 0.0, NONE, false));
            passes.push(conv(3, (w8, h8, 48, f3), None, (w8, h8), 2, (w16, h16, 64, e4), leaky, 0.0, NONE, false));
            passes.push(conv(4, (w16, h16, 64, e4), None, (w16, h16), 1, (w16, h16, 64, t), leaky, 0.0, NONE, false));
            passes.push(conv(5, (w16, h16, 64, t), None, (w16, h16), 1, (w16, h16, 64, m1), 0, 0.0, e4, false));
            passes.push(conv(6, (w16, h16, 64, m1), None, (w16, h16), 1, (w16, h16, 64, t), leaky, 0.0, NONE, false));
            passes.push(conv(7, (w16, h16, 64, t), None, (w16, h16), 1, (w16, h16, 64, m2), 0, 0.0, m1, false));
            passes.push(up((w16, h16, 64, m2), (w8, h8, up3)));
            passes.push(conv(8, (w8, h8, 64, up3), Some((w8, h8, 48, f3)), (w8, h8), 1, (w8, h8, 48, g3), leaky, 0.0, NONE, false));
            passes.push(up((w8, h8, 48, g3), (w4, h4, up2)));
            passes.push(conv(9, (w4, h4, 48, up2), Some((w4, h4, 32, f2)), (w4, h4), 1, (w4, h4, 32, g2), leaky, 0.0, NONE, false));
            passes.push(up((w4, h4, 32, g2), (w2, h2, up1)));
            passes.push(conv(10, (w2, h2, 32, up1), Some((w2, h2, 24, f1)), (w2, h2), 1, (w2, h2, 24, g1), leaky, 0.0, NONE, false));
            passes.push(conv(11, (w4, h4, 32, g2), None, (w4, h4), 1, (w4, h4, 1, ls), 2, 0.3, NONE, false));
            passes.push(conv(12, (w2, h2, 24, g1), Some((w2, h2, 3, half)), (w2, h2), 1, (w2, h2, 4, d), 2, 0.08, NONE, true));
            passes.push(half_pass((w, h, d), 1, (w2, h2, d2p)));
            passes.push(half_pass((w2, h2, d2p), 1, (w4, h4, d4p)));
            passes.push(half_pass((w4, h4, d4p), 1, (w8, h8, d8p)));
            let gfc = |a_off: u32, o_off: u32| NetCB { a_off, o_w: w, o_h: h, o_off, gf_eps: GF_EPS, gf_r: GF_R, ..Default::default() };
            let g8 = (w.div_ceil(8), h.div_ceil(8));
            passes.push(Pass { kind: Kind::GfStats, cb: NetCB { b_off: d, in_w: w4, in_h: h4, res_off: ls, w_off: NONE, src_w: w8, src_h: h8, ..gfc(x, gfs) }, groups: g8 });
            passes.push(Pass { kind: Kind::GfAb, cb: gfc(gfs, gfab), groups: g8 });
            passes.push(Pass { kind: Kind::GfSmooth, cb: gfc(gfab, gfab2), groups: g8 });
            passes.push(Pass {
                kind: Kind::GfTemporal,
                cb: NetCB { a_off: gfab2, b_off: gfs, o_w: w, o_h: h, hist_off: hist, act_scale: TEMP_BASE, gf_eps: TEMP_GAIN, gf_r: 2, ..Default::default() },
                groups: g8,
            });

            Plan { passes, total, hist_len: 4 * w * h, ls: (w4, h4, ls), d: (w, h, d), ab: (w, h, gfab2), blur, lum_planes: [lum_a, lum_b], d_lo: d8p, l4: (0, 0) }
        }
    }

    impl RealismNet {
        fn shader(&self, k: Kind) -> &ID3D11ComputeShader {
            match k {
                Kind::Prep => &self.cs_prep,
                Kind::Half => &self.cs_half,
                Kind::Up => &self.cs_up,
                Kind::GfStats => &self.cs_gf[0],
                Kind::GfAb => &self.cs_gf[1],
                Kind::GfSmooth => &self.cs_gf[2],
                Kind::GfTemporal => &self.cs_gf[3],
                Kind::MTemp => &self.cs_mtemp,
                Kind::DTex => &self.cs_dtex,
                Kind::Blur1d => &self.cs_blur1d,
                Kind::SunVec => &self.cs_sunvec,
                Kind::V4Light => &self.cs_v4light,
                Kind::Conv { narrow, stride2 } => &self.cs_conv[narrow as usize * 2 + stride2 as usize],
            }
        }

        unsafe fn bind_cs(&self, ctx: &ID3D11DeviceContext) {
            let mut uavs = vec![Some(self.buf_uav.clone()), Some(self.hist_uav.clone())];
            if let Some(lt) = &self.light_tex {
                uavs.push(Some(lt.m_uav.clone()));
                uavs.push(Some(lt.d_uav.clone()));
                if let Some((u, _)) = &lt.l4 {
                    uavs.push(Some(u.clone()));
                }
            }
            ctx.CSSetUnorderedAccessViews(0, uavs.len() as u32, Some(uavs.as_ptr()), None);
            ctx.CSSetShaderResources(0, Some(&[Some(self.wt_srv.clone()), Some(self.src_srv.clone())]));
            ctx.CSSetConstantBuffers(0, Some(&[Some(self.net_cb.clone())]));
        }

        unsafe fn unbind_cs(&self, ctx: &ID3D11DeviceContext) {
            let none: [Option<ID3D11UnorderedAccessView>; 5] = [None, None, None, None, None];
            ctx.CSSetUnorderedAccessViews(0, 5, Some(none.as_ptr()), None);
            ctx.CSSetShaderResources(0, Some(&[None, None]));
            ctx.CSSetShader(None::<&ID3D11ComputeShader>, None);
        }

        /// Forget the temporal history (effect switched off and on again, scene cut).
        pub fn reset_history(&self) {
            self.has_hist.set(false);
        }

        pub fn matches(&self, target_w: u32, target_h: u32, scale_pct: u32, model: u32) -> bool {
            self.disp_w == target_w && self.disp_h == target_h && self.scale_pct == scale_pct && self.model == model
        }

        /// Runs the network on `target` and writes the result back into it.
        /// Leaves CS slots unbound; the caller re-binds its own VS/PS/RT/viewport afterwards.
        pub fn run(&self, ctx: &ID3D11DeviceContext, target: &ID3D11Texture2D, st: &RealismSettings) {
            let (intensity, light, texture) = (st.intensity, st.light, st.texture);
            unsafe {
                ctx.CopyResource(&self.src_tex, target);
                ctx.OMSetRenderTargets(None, None);
                self.bind_cs(ctx);
                for p in &self.passes {
                    let cs = self.shader(p.kind);
                    ctx.CSSetShader(cs, None);
                    let mut cb = p.cb;
                    cb.k_light = intensity * light;
                    cb.k_tex = intensity * texture;
                    if matches!(p.kind, Kind::GfAb | Kind::GfSmooth) {
                        cb.gf_r = st.smooth.clamp(1, 4);
                    }
                    if matches!(p.kind, Kind::GfStats) && st.tex_highpass {
                        cb.w_off = self.d_lo;
                    }
                    if matches!(p.kind, Kind::SunVec | Kind::V4Light) {
                        cb.act_scale = (1.0 - 0.9 * st.stability.clamp(0.0, 1.0)).clamp(0.1, 1.0);
                        cb.has_hist = self.has_hist.get() as u32;
                    }
                    if matches!(p.kind, Kind::GfTemporal | Kind::MTemp) {
                        cb.act_scale = (1.0 - 0.9 * st.stability.clamp(0.0, 1.0)).clamp(0.1, 1.0);
                        let par = self.parity.get();
                        cb.prev_i_off = self.lum_planes[par];
                        cb.out_i_off = self.lum_planes[1 - par];
                        cb.has_hist = self.has_hist.get() as u32;
                    }
                    upload(ctx, &self.net_cb, &cb);
                    ctx.Dispatch(p.groups.0, p.groups.1, 1);
                }
                self.unbind_cs(ctx);
                // v2 global lighting / local tone: mips of the light field (top = frame mean).
                if let Some(lt) = &self.light_tex {
                    if (st.local_tone - 1.0).abs() > 0.001 || (st.global_tone - 1.0).abs() > 0.001 {
                        ctx.GenerateMips(&lt.m_srv);
                    }
                }
                self.parity.set(1 - self.parity.get());
                self.has_hist.set(true);

                let acb = ApplyCB {
                    ab_w: self.ab.0, ab_h: self.ab.1, ab_off: self.ab.2, _p0: 0,
                    out_w: self.disp_w, out_h: self.disp_h, black_mode: st.black.min(3), _p2: 0,
                    shadow_amt: st.shadows, high_amt: st.highlights, gloss: st.gloss, micro: st.micro,
                    color_mode: st.color.clamp(0.0, 1.0), sky_amt: st.sky, sky_blue: st.sky_blue, local_tone: st.local_tone,
                    blur_w: self.blur.0, blur_h: self.blur.1, blur_off: self.blur.2, rolloff: st.rolloff,
                    // Above 100 % only the brightness part of the change is extrapolated: the colour
                    // part stays at 1x of what was trained (user 2026-12-06: magenta at high
                    // intensity = the per-region colour matrix and the sun tint pushed past training).
                    veil: st.veil, haze: st.haze, global_tone: st.global_tone,
                    n_colour: st.n_colour / (intensity * if self.model == MODEL_PHOTO4 { light.max(st.sun.clamp(0.0, 2.0)) } else { light }).max(1.0),
                    d_w: self.d.0, d_h: self.d.1, d_off: self.d.2,
                    k_m: intensity * light, k_o: intensity * light, k_d: intensity * texture, guide: if st.guided { GUIDE_INV_SIGMA2 } else { 0.0 },
                    passes: st.passes.clamp(1.0, 4.0),
                    halo: st.halo.clamp(0.0, 1.0),
                    // Top mip of the light field = its frame mean (global lighting).
                    mean_lod: (31 - self.ab.0.max(self.ab.1).max(1).leading_zeros()) as f32,
                    k_s: intensity * st.reflect,
                    k_v4: if self.model == MODEL_PHOTO4 { intensity * st.sun.clamp(0.0, 2.0) } else { 0.0 },
                };
                upload(ctx, &self.apply_cb, &acb);
                let vp = D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: self.disp_w as f32, Height: self.disp_h as f32, MinDepth: 0.0, MaxDepth: 1.0 };
                ctx.RSSetViewports(Some(&[vp]));
                ctx.OMSetRenderTargets(Some(&[Some(self.dst_rtv.clone())]), None);
                ctx.IASetInputLayout(None);
                ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                ctx.VSSetShader(&self.vs, None);
                ctx.PSSetShader(if self.model != MODEL_DETAIL { &self.ps_light } else { &self.ps }, None);
                ctx.PSSetConstantBuffers(0, Some(&[Some(self.apply_cb.clone())]));
                if let Some(lt) = &self.light_tex {
                    ctx.PSSetShaderResources(0, Some(&[Some(self.buf_srv.clone()), Some(self.src_srv.clone()), Some(lt.m_srv.clone()), Some(lt.d_srv.clone()),
                        lt.l4.as_ref().map(|(_, v)| v.clone())]));
                    ctx.PSSetSamplers(0, Some(&[Some(lt.sampler.clone())]));
                } else {
                    ctx.PSSetShaderResources(0, Some(&[Some(self.buf_srv.clone()), Some(self.src_srv.clone())]));
                }
                ctx.Draw(3, 0);
                ctx.PSSetShaderResources(0, Some(&[None, None, None, None, None]));
                ctx.OMSetRenderTargets(None, None);
            }
        }

        /// Per-pass GPU time in ms (self-test only): timestamps between dispatches, averaged over `runs`.
        fn profile(&self, device: &ID3D11Device, ctx: &ID3D11DeviceContext, target: &ID3D11Texture2D, runs: u32) -> Result<Vec<(String, f64)>, String> {
            unsafe {
                let qd = |t: D3D11_QUERY| D3D11_QUERY_DESC { Query: t, MiscFlags: 0 };
                let mut sums = vec![0f64; self.passes.len() + 2];
                for _ in 0..runs {
                    let mut dq = None;
                    device.CreateQuery(&qd(D3D11_QUERY_TIMESTAMP_DISJOINT), Some(&mut dq)).map_err(|e| e.to_string())?;
                    let dq = dq.unwrap();
                    let mut ts = Vec::new();
                    for _ in 0..self.passes.len() + 2 {
                        let mut q = None;
                        device.CreateQuery(&qd(D3D11_QUERY_TIMESTAMP), Some(&mut q)).map_err(|e| e.to_string())?;
                        ts.push(q.unwrap());
                    }
                    ctx.Begin(&dq);
                    ctx.End(&ts[0]);
                    ctx.CopyResource(&self.src_tex, target);
                    ctx.End(&ts[1]);
                    self.bind_cs(ctx);
                    for (i, p) in self.passes.iter().enumerate() {
                        let cs = self.shader(p.kind);
                        ctx.CSSetShader(cs, None);
                        upload(ctx, &self.net_cb, &p.cb);
                        ctx.Dispatch(p.groups.0, p.groups.1, 1);
                        ctx.End(&ts[i + 2]);
                    }
                    self.unbind_cs(ctx);
                    ctx.End(&dq);
                    ctx.Flush();
                    let mut dj = D3D11_QUERY_DATA_TIMESTAMP_DISJOINT::default();
                    wait_query(ctx, &dq, &mut dj);
                    let mut prev = 0u64;
                    for (i, q) in ts.iter().enumerate() {
                        let mut v = 0u64;
                        wait_query(ctx, q, &mut v);
                        if i > 0 {
                            sums[i - 1] += (v - prev) as f64 / dj.Frequency as f64 * 1000.0;
                        }
                        prev = v;
                    }
                }
                let names_v2 = ["copia", "prep", "half", "blur1", "blur2", "blur3", "blur4", "e1", "e2", "e3", "e4", "m0a", "m0b", "m1a", "m1b", "m2a", "m2b", "up3", "d3", "up2", "d2", "head_m", "up1", "d1", "head_d", "m_temporal", "d_tex"];
                let names_v1 = ["copia", "prep", "half", "blur1", "blur2", "blur3", "blur4", "e1", "e2", "e3", "e4", "m0a", "m0b", "m1a", "m1b", "up3", "d3", "up2", "d2", "up1", "d1", "head_s", "head_d", "d/2", "d/4", "d/8", "gf_stats", "gf_ab", "gf_smooth", "gf_temporal"];
                let names_v3 = ["copia", "prep", "half", "blur1", "blur2", "blur3", "blur4", "e1", "e2", "e3", "e4", "m4a", "m4b", "e5", "m0a", "m0b", "m1a", "m1b", "up4", "d4", "up3", "d3", "up2", "d2", "head_m", "up1", "d1", "head_d", "m_temporal", "d_tex"];
                let names_v4 = ["copia", "prep", "half", "blur1", "blur2", "blur3", "blur4", "e1", "e2", "e3", "e4", "m4a", "m4b", "e5", "m0a", "m0b", "m1a", "m1b", "sol", "up4", "d4", "up3", "d3", "up2", "d2", "head_m", "up1", "d1", "head_d", "head_v4", "z_fina_h", "z_fina_v", "luz_v4", "m_temporal", "d_tex"];
                let names: &[&str] = match self.model { MODEL_LIGHT => &names_v2, MODEL_PHOTO => &names_v3, MODEL_PHOTO4 => &names_v4, _ => &names_v1 };
                Ok(sums.iter().enumerate().take(self.passes.len() + 1).map(|(i, v)| (names.get(i).unwrap_or(&"?").to_string(), v / runs as f64)).collect())
            }
        }

        /// Copies `n` floats starting at `off` of the activation arena to the CPU (self-test only).
        fn read_floats(&self, device: &ID3D11Device, ctx: &ID3D11DeviceContext, off: u32, n: u32) -> Result<Vec<f32>, String> {
            unsafe {
                let desc = D3D11_BUFFER_DESC {
                    ByteWidth: n * 4, Usage: D3D11_USAGE_STAGING, BindFlags: 0,
                    CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32, MiscFlags: 0, StructureByteStride: 0,
                };
                let mut st = None;
                device.CreateBuffer(&desc, None, Some(&mut st)).map_err(|e| e.to_string())?;
                let st: ID3D11Buffer = st.ok_or("staging nulo")?;
                let bx = D3D11_BOX { left: off * 4, top: 0, front: 0, right: (off + n) * 4, bottom: 1, back: 1 };
                ctx.CopySubresourceRegion(&st, 0, 0, 0, 0, &self.buf, 0, Some(&bx));
                let mut m = D3D11_MAPPED_SUBRESOURCE::default();
                ctx.Map(&st, 0, D3D11_MAP_READ, 0, Some(&mut m)).map_err(|e| e.to_string())?;
                let v = std::slice::from_raw_parts(m.pData as *const f32, n as usize).to_vec();
                ctx.Unmap(&st, 0);
                Ok(v)
            }
        }
    }

    /// Blocking GetData (self-test only): the windows crate maps S_FALSE ("not ready") to Ok, so
    /// the HRESULT is read through the vtable, as in stage_timing.rs.
    unsafe fn wait_query<T>(ctx: &ID3D11DeviceContext, q: &ID3D11Query, out: &mut T) {
        use windows::core::Interface;
        loop {
            let hr = (Interface::vtable(ctx).GetData)(Interface::as_raw(ctx), Interface::as_raw(q),
                out as *mut T as *mut c_void, std::mem::size_of::<T>() as u32, 0);
            if hr.0 == 0 {
                return;
            }
            std::thread::yield_now();
        }
    }

    /// One frame of the effect: a single network, or the combined mode (v2 light + colour without
    /// its detail and looks, then v1 texture only plus the looks), exactly as fx_engine.rs runs it.
    fn run_mode(net: &RealismNet, tex_net: Option<&RealismNet>, ctx: &ID3D11DeviceContext, target: &ID3D11Texture2D, st: &RealismSettings) {
        match tex_net {
            Some(t) => {
                net.run(ctx, target, &RealismSettings { texture: 0.0, gloss: 0.0, micro: 0.0, sky_blue: 0.0, rolloff: 0.0, veil: 0.0, haze: 0.0, ..*st });
                t.run(ctx, target, &RealismSettings { light: 0.0, tex_highpass: true, ..*st });
            }
            None => net.run(ctx, target, st),
        }
    }

    /// `lm-overlay.exe --realism-selftest <input.png> <out_dir>`: runs the pass on a PNG whose size
    /// equals the network input (as written by export_runtime.py --ref) and dumps log_s, d and the
    /// output image so they can be compared with PyTorch; also reports the GPU time per run.
    pub fn selftest(input: &std::path::Path, out_dir: &std::path::Path) -> Result<String, String> {
        use windows::Win32::Foundation::HMODULE;
        use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
        let dec = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(input).map_err(|e| e.to_string())?));
        let mut rd = dec.read_info().map_err(|e| e.to_string())?;
        let mut pix = vec![0u8; rd.output_buffer_size().ok_or("png: tamaño desconocido")?];
        let info = rd.next_frame(&mut pix).map_err(|e| e.to_string())?;
        let (w, h) = (info.width, info.height);
        let ch = match info.color_type { png::ColorType::Rgb => 3, png::ColorType::Rgba => 4, c => return Err(format!("png {c:?} no soportado")) };
        let mut bgra = vec![255u8; (w * h * 4) as usize];
        for i in 0..(w * h) as usize {
            bgra[i * 4] = pix[i * ch + 2];
            bgra[i * 4 + 1] = pix[i * ch + 1];
            bgra[i * 4 + 2] = pix[i * ch];
        }
        unsafe {
            let mut device = None;
            let mut ctx = None;
            D3D11CreateDevice(None, D3D_DRIVER_TYPE_HARDWARE, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None,
                D3D11_SDK_VERSION, Some(&mut device), None, Some(&mut ctx)).map_err(|e| format!("D3D11CreateDevice: {e}"))?;
            let device: ID3D11Device = device.ok_or("device nulo")?;
            let ctx: ID3D11DeviceContext = ctx.ok_or("ctx nulo")?;
            let td = D3D11_TEXTURE2D_DESC {
                Width: w, Height: h, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_DEFAULT,
                BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0) as u32, CPUAccessFlags: 0, MiscFlags: 0,
            };
            let init = D3D11_SUBRESOURCE_DATA { pSysMem: bgra.as_ptr() as *const c_void, SysMemPitch: w * 4, SysMemSlicePitch: 0 };
            let mut tex = None;
            device.CreateTexture2D(&td, Some(&init), Some(&mut tex)).map_err(|e| e.to_string())?;
            let tex: ID3D11Texture2D = tex.ok_or("tex nula")?;
            let t0 = std::time::Instant::now();
            let blobs = Blobs::load_or_compile()?;
            let compile_s = t0.elapsed().as_secs_f32();
            // MDT_REALISM_PCT=<25..100> + any image size: full-frame run at I=L=T=2 (visual check only).
            let q_env = std::env::var("MDT_REALISM_PCT").ok().and_then(|v| v.parse::<u32>().ok());
            // MDT_REALISM_MODEL=1: the v2 LightNet (compare with export_runtime.py --model light --ref).
            let model = std::env::var("MDT_REALISM_MODEL").ok().and_then(|v| v.parse::<u32>().ok()).unwrap_or(MODEL_DETAIL);
            // MDT_REALISM_MODEL=2: combined mode as in fx_engine.rs (v2 light, then v1 texture).
            let combined = model == 2;
            // MDT_REALISM_MODEL=3: the v3 PhotoNet (export_runtime.py --model photo --ref).
            // MDT_REALISM_MODEL=4: the v4 PhotoNet4 (export_runtime.py --model photo4 --ref).
            let model = if combined { MODEL_LIGHT } else if model == 3 { MODEL_PHOTO } else if model == 4 { MODEL_PHOTO4 } else { model };
            let net = RealismNet::new(&device, &tex, q_env.unwrap_or(100), model, &blobs)?;
            let tex_net = if combined { Some(RealismNet::new(&device, &tex, q_env.unwrap_or(100), MODEL_DETAIL, &blobs)?) } else { None };
            if q_env.is_none() && (net.net_w, net.net_h) != (w, h) {
                return Err(format!("la imagen debe medir {}x{} (es {w}x{h})", net.net_w, net.net_h));
            }
            let k = if q_env.is_some() { 2.0 } else { 1.0 };
            // MDT_REALISM_LOOKS=<rolloff>,<veil>,<haze>: visual check of the camera looks at I=L=T=1.
            let looks: Vec<f32> = std::env::var("MDT_REALISM_LOOKS").ok()
                .map(|v| v.split(',').filter_map(|x| x.trim().parse().ok()).collect()).unwrap_or_default();
            let mut set = RealismSettings { intensity: k, light: k, texture: k, stability: 0.0, ..Default::default() };
            if looks.len() == 3 {
                set = RealismSettings { stability: 0.0, rolloff: looks[0], veil: looks[1], haze: looks[2], ..Default::default() };
            }
            // MDT_REALISM_GUIDED=0: plain bilinear upscale of the v2 output (A/B of the guided upscale).
            set.guided = std::env::var("MDT_REALISM_GUIDED").map_or(true, |v| v != "0");
            // MDT_REALISM_FINE=<local>,<global>,<colour>,<passes>,<halo>,<black>: DLSS 5-style controls.
            let fine: Vec<f32> = std::env::var("MDT_REALISM_FINE").ok()
                .map(|v| v.split(',').filter_map(|x| x.trim().parse().ok()).collect()).unwrap_or_default();
            if fine.len() == 6 {
                (set.local_tone, set.global_tone, set.n_colour, set.passes, set.halo, set.black) =
                    (fine[0], fine[1], fine[2], fine[3], fine[4], fine[5] as u32);
            }
            run_mode(&net, tex_net.as_ref(), &ctx, &tex, &set);

            std::fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
            let dump = |name: &str, v: &[f32]| -> Result<(), String> {
                let bytes: Vec<u8> = v.iter().flat_map(|f| f.to_le_bytes()).collect();
                std::fs::write(out_dir.join(name), bytes).map_err(|e| e.to_string())
            };
            if model == MODEL_DETAIL {
                dump("log_s_gpu.f32", &net.read_floats(&device, &ctx, net.ls.2, net.ls.0 * net.ls.1)?)?;
            }
            dump("d_gpu.f32", &net.read_floats(&device, &ctx, net.d.2, net.d.0 * net.d.1)?)?;

            let sd = D3D11_TEXTURE2D_DESC { Usage: D3D11_USAGE_STAGING, BindFlags: 0, CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32, ..td };
            let mut st = None;
            device.CreateTexture2D(&sd, None, Some(&mut st)).map_err(|e| e.to_string())?;
            let st: ID3D11Texture2D = st.ok_or("staging nula")?;
            ctx.CopyResource(&st, &tex);
            let mut m = D3D11_MAPPED_SUBRESOURCE::default();
            ctx.Map(&st, 0, D3D11_MAP_READ, 0, Some(&mut m)).map_err(|e| e.to_string())?;
            let mut rgb = vec![0u8; (w * h * 3) as usize];
            for y in 0..h as usize {
                let row = std::slice::from_raw_parts((m.pData as *const u8).add(y * m.RowPitch as usize), (w * 4) as usize);
                for x in 0..w as usize {
                    rgb[(y * w as usize + x) * 3] = row[x * 4 + 2];
                    rgb[(y * w as usize + x) * 3 + 1] = row[x * 4 + 1];
                    rgb[(y * w as usize + x) * 3 + 2] = row[x * 4];
                }
            }
            ctx.Unmap(&st, 0);
            std::fs::write(out_dir.join("y_gpu_rgb8.raw"), &rgb).map_err(|e| e.to_string())?;

            // GPU cost per render scale at 2560x1440 (timestamp queries around 20 runs).
            let mut report = format!("shaders: {compile_s:.1} s (caché en %LOCALAPPDATA%\\MDT-HUD\\realism_cache)\n");
            // MDT_REALISM_NOBENCH=1: output only (quality comparisons over many frames).
            if std::env::var("MDT_REALISM_NOBENCH").is_ok() {
                return Ok(report);
            }
            let big = D3D11_TEXTURE2D_DESC { Width: 2560, Height: 1440, ..td };
            let mut bt = None;
            device.CreateTexture2D(&big, None, Some(&mut bt)).map_err(|e| e.to_string())?;
            let bt: ID3D11Texture2D = bt.ok_or("tex grande nula")?;
            let bench_set = RealismSettings { guided: set.guided, ..Default::default() };
            for q in [30u32, 50, 75, 100] {
                let n = RealismNet::new(&device, &bt, q, model, &blobs)?;
                let n_tex = if combined { Some(RealismNet::new(&device, &bt, q, MODEL_DETAIL, &blobs)?) } else { None };
                let qd = |t: D3D11_QUERY| D3D11_QUERY_DESC { Query: t, MiscFlags: 0 };
                let (mut dq, mut t0, mut t1) = (None, None, None);
                device.CreateQuery(&qd(D3D11_QUERY_TIMESTAMP_DISJOINT), Some(&mut dq)).map_err(|e| e.to_string())?;
                device.CreateQuery(&qd(D3D11_QUERY_TIMESTAMP), Some(&mut t0)).map_err(|e| e.to_string())?;
                device.CreateQuery(&qd(D3D11_QUERY_TIMESTAMP), Some(&mut t1)).map_err(|e| e.to_string())?;
                let (dq, t0, t1) = (dq.unwrap(), t0.unwrap(), t1.unwrap());
                for _ in 0..10 {
                    run_mode(&n, n_tex.as_ref(), &ctx, &bt, &bench_set); // warm-up (GPU clocks)
                }
                ctx.Begin(&dq);
                ctx.End(&t0);
                const RUNS: u32 = 20;
                for _ in 0..RUNS {
                    run_mode(&n, n_tex.as_ref(), &ctx, &bt, &bench_set);
                }
                ctx.End(&t1);
                ctx.End(&dq);
                ctx.Flush();
                let mut dj = D3D11_QUERY_DATA_TIMESTAMP_DISJOINT::default();
                wait_query(&ctx, &dq, &mut dj);
                let get = |q: &ID3D11Query| -> u64 {
                    let mut v = 0u64;
                    wait_query(&ctx, q, &mut v);
                    v
                };
                let (a, b) = (get(&t0), get(&t1));
                let ms = (b - a) as f64 / dj.Frequency as f64 * 1000.0 / RUNS as f64;
                report += &format!("escala {q}% (red {}x{}): {:.2} ms/frame a 2560x1440\n", n.net_w, n.net_h, ms);
                if q == 30 {
                    for (name, t) in n.profile(&device, &ctx, &bt, 10)? {
                        report += &format!("    {name:7} {t:.3} ms\n");
                    }
                }
            }
            Ok(report)
        }
    }
}
