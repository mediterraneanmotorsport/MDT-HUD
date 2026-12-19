//! Native GPU Post-Processing Engine (`MDT-FX Engine`) for Windows.
//!
//! Captures the game monitor GPU-to-GPU via DXGI Desktop Duplication, runs a
//! custom DirectX 11 HLSL pixel shader (AMD FidelityFX CAS Sharpening, ACES
//! Filmic Tonemapping, 3D `.cube` LUTs, Chromatic Aberration, Speed Radial
//! Blur, Lift/Gamma/Gain, Kerb Micro-Shake, Vignette, Film Grain) and presents
//! to a click-through borderless window positioned strictly BELOW the MDT-HUD
//! overlay and ABOVE Le Mans Ultimate.
//!
//! With Windows.Graphics.Capture (LMU's own window) nothing above the game can feed back,
//! so the FX window and the HUD stay visible to OBS / Discord / recorders. Only the
//! Desktop Duplication fallback marks them `WDA_EXCLUDEFROMCAPTURE` to avoid a feedback loop.

use std::sync::{Arc, Mutex};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeFxParams {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub only_on_track: bool,
    /// Capture with Windows.Graphics.Capture so the FX image and the HUD show in recordings and
    /// streams. Off (default) = DXGI Desktop Duplication: much cheaper, but those windows are
    /// excluded from capture.
    #[serde(default)]
    pub recording_capture: bool,
    /// «Aplicar fuera de LMU (monitor entero)»: the FX (DLSS 5 included) also runs with no LMU
    /// session (the whole monitor when LMU is not open) and stays visible with any application in
    /// front. Off (default): only LMU, hidden when another app covers the game.
    #[serde(default)]
    pub outside_game: bool,
    #[serde(default = "default_one")]
    pub contrast: f32,
    #[serde(default = "default_one")]
    pub saturation: f32,
    #[serde(default)]
    pub vibrance: f32,
    #[serde(default = "default_one")]
    pub brightness: f32,
    #[serde(default)]
    pub exposure: f32,
    #[serde(default)]
    pub warmth: f32,
    #[serde(default)]
    pub tint: f32,
    #[serde(default)]
    pub aces_tonemap: f32,
    #[serde(default)]
    pub cas_sharpen: f32,
    #[serde(default)]
    pub chromatic_aberration: f32,
    #[serde(default)]
    pub speed_blur: f32,
    #[serde(default)]
    pub vignette: f32,
    #[serde(default = "default_true")]
    pub speed_vignette: bool,
    #[serde(default)]
    pub gforce_vignette: bool,
    #[serde(default = "default_true")]
    pub camera_shake: bool,
    #[serde(default)]
    pub film_grain: f32,
    #[serde(default)]
    pub scanlines: f32,
    #[serde(default)]
    pub lut_strength: f32,
    /// 0 = None, 1 = WEC Film, 2 = F1 T-Cam, 3 = Kodak 2383, 4 = GoPro, 5 = Night HDR, 6 = Custom .cube
    #[serde(default)]
    pub lut_preset: u32,
    // --- 9 Pro Realism Shaders (all optional, 0 / false = bypassed) ---
    #[serde(default)]
    pub bloom: f32,
    #[serde(default)]
    pub halation: f32,
    #[serde(default)]
    pub lens_distortion: f32,
    #[serde(default)]
    pub clarity: f32,
    #[serde(default)]
    pub dehaze: f32,
    #[serde(default)]
    pub anamorphic_flare: f32,
    #[serde(default)]
    pub lift: f32,
    #[serde(default = "default_one")]
    pub gamma: f32,
    #[serde(default = "default_one")]
    pub gain: f32,
    #[serde(default)]
    pub auto_exposure: bool,
    #[serde(default)]
    pub gforce_shift: bool,
    #[serde(default)]
    pub rpm_vibration: bool,
    #[serde(default)]
    pub auto_weather_time_fx: bool,
    // --- 7 Lighting & Photorealism Shaders (all optional, 0.0 = bypassed) ---
    #[serde(default)]
    pub agx_tonemap: f32,
    #[serde(default)]
    pub gi_bounce: f32,
    #[serde(default)]
    pub pro_mist: f32,
    #[serde(default)]
    pub local_hdr: f32,
    #[serde(default)]
    pub highlight_rolloff: f32,
    #[serde(default)]
    pub split_shadow_cool: f32,
    #[serde(default)]
    pub split_highlight_warm: f32,
    #[serde(default)]
    pub shadow_depth: f32,
    /// 0.0 = full FX, 0.01..0.99 = vertical split-screen (left = original LMU, right = MDT-FX)
    #[serde(default)]
    pub split_screen: f32,
    #[serde(default = "default_one")]
    pub camera_shake_intensity: f32,
    #[serde(default = "default_one")]
    pub rpm_vibration_intensity: f32,
    // --- 6 Next-Gen Multi-Pass / Temporal HLSL Shaders (#1, #2, #4, #7, #8, #10) ---
    #[serde(default)]
    pub pyramidal_bloom: f32,
    #[serde(default)]
    pub grass_realism: f32,
    #[serde(default)]
    pub sky_realism: f32,
    #[serde(default)]
    pub sun_god_rays: f32,
    #[serde(default)]
    pub film_35mm: f32,
    #[serde(default)]
    pub heat_haze: f32,
    #[serde(default)]
    pub temporal_motion_blur: f32,
    // --- Lumen-Style Multi-Scale Screen-Space GI (W/8 -> W/32 FP16 Radiance Pyramid) ---
    #[serde(default)]
    pub lumen_gi: f32,
    #[serde(default)]
    pub lumen_sky_bounce: f32,
    // --- Pro Color Management: Linear Color Space & Color Gamut Profiles ---
    #[serde(default)]
    pub linear_color_space: bool,
    /// 0 = sRGB Native, 1 = Rec.709 (2.4 Broadcast), 2 = Rec.709 HLG, 3 = DCI-P3, 4 = BT.2020, 5 = ACEScg
    #[serde(default)]
    pub color_space: u32,
    #[serde(default = "default_one")]
    pub color_space_strength: f32,
    #[serde(default)]
    pub taa_antialias: f32,
    /// Single-pass ultra-fast GPU mode (skips heavy multi-pass bloom/radiance/god-rays for max FPS)
    #[serde(default)]
    pub performance_mode: bool,
    // --- Pro Optics & Camera Shaders: FXAA 3.11, Replay DoF, Smooth Iris Auto-Exposure & RealLongExposure ---
    #[serde(default)]
    pub fxaa_antialias: f32,
    #[serde(default)]
    pub cinematic_dof: f32,
    #[serde(default = "default_half")]
    pub dof_focus: f32,
    /// Cinema iris speed for Auto-Exposure: 0.05 (ultra-slow ~4s) .. 1.0 (~1s), default 0.22 (~2.2s, zero flash)
    #[serde(default = "default_ae_speed")]
    pub auto_exposure_speed: f32,
    /// RealLongExposure / Camera Shutter multi-frame accumulation (0 = off, 1 = long broadcast shutter)
    #[serde(default)]
    pub long_exposure: f32,
    // --- Real Broadcast Onboard Optics (WEC / IMSA miniature camera signature) ---
    /// 6-point optical aperture diffraction starburst around bright headlights & sun
    #[serde(default)]
    pub starburst: f32,
    /// Light-reactive polycarbonate windshield & dirty lens scatter (only lights up on sun/headlights)
    #[serde(default)]
    pub dirty_lens: f32,
    /// Real WEC/IMSA broadcast CMOS sensor look (4:2:2 chroma softness, highlight knee, matte charcoal toe)
    #[serde(default)]
    pub broadcast_sensor: f32,
    /// Wet asphalt specular reflections (boosted automatically by live LMU rain telemetry)
    #[serde(default)]
    pub wet_reflections: f32,
    /// 10-bit Blue-Noise Debanding (eliminates sky/sunset/night gradient banding)
    #[serde(default)]
    pub deband: f32,
    // --- ReShade Onboard Pack Shaders (SurfaceBlur, DPX Film, Analog VHS/RF) ---
    /// Edge-preserving Bilateral Surface Blur (SurfaceBlur.fx / BilateralCS.fx)
    #[serde(default)]
    pub surface_blur: f32,
    /// Photochemical DPX Film Color & Contrast (DPX.fx + Broadcast Tint)
    #[serde(default)]
    pub dpx_film: f32,
    /// Analog Broadcast RF / VHS Chroma Bleed & Interlace (VHS_RA.fx / Interlaced.fx)
    #[serde(default)]
    pub vhs_rf: f32,
    // --- ReShade qUINT_lightroom HSL + FilmicPass Bleach + Sepia Broadcast Tint ---
    #[serde(default)]
    pub filmic_bleach: f32,
    #[serde(default)]
    pub sepia_strength: f32,
    #[serde(default = "default_one")]
    pub sepia_r: f32,
    #[serde(default = "default_one")]
    pub sepia_g: f32,
    #[serde(default = "default_one")]
    pub sepia_b: f32,
    #[serde(default)]
    pub lr_red_sat: f32,
    #[serde(default)]
    pub lr_red_exp: f32,
    #[serde(default)]
    pub lr_green_sat: f32,
    #[serde(default)]
    pub lr_green_exp: f32,
    #[serde(default)]
    pub lr_blue_sat: f32,
    #[serde(default)]
    pub lr_blue_exp: f32,
    #[serde(default)]
    pub lr_yellow_sat: f32,
    #[serde(default)]
    pub lr_yellow_exp: f32,
    #[serde(default)]
    pub lr_aqua_hue: f32,
    #[serde(default)]
    pub lr_black_level: f32,
    // --- Realismo IA: own texture + light network (realism_fx.rs), runs first on the raw frame ---
    /// Overall strength, 0 = off (bypassed, no GPU cost), 1 = as trained, up to 2.
    #[serde(default)]
    pub realism_ai: f32,
    /// Light field (contact shadows, volume) multiplier, 0..2.
    #[serde(default = "default_one")]
    pub realism_light: f32,
    /// Detail / texture residual multiplier, 0..2.
    #[serde(default = "default_one")]
    pub realism_texture: f32,
    /// Legacy (internal-resolution presets); ignored, see `realism_scale`.
    #[serde(default)]
    pub realism_quality: u32,
    /// Render scale of the network as a fraction of the screen, 0.15..1.0 (1.0 = full resolution).
    /// 0 = Auto: the scale the models were trained at (network 432 px high, 30 % at 1440p).
    #[serde(default)]
    pub realism_scale: f32,
    /// Temporal stability 0..1 (more = less shimmer in static areas, slower to react).
    #[serde(default = "default_stability")]
    pub realism_stability: f32,
    /// Effect smoothness = guided-filter radius 1..4.
    #[serde(default = "default_smooth")]
    pub realism_smooth: f32,
    /// Strength in shadows / highlights, 0..2.
    #[serde(default = "default_one")]
    pub realism_shadows: f32,
    #[serde(default = "default_one")]
    pub realism_highlights: f32,
    /// Gloss & reflections, native micro detail, light colour (0 additive .. 1 multiplicative), 0..1.
    #[serde(default)]
    pub realism_gloss: f32,
    #[serde(default)]
    pub realism_micro: f32,
    #[serde(default)]
    pub realism_color: f32,
    /// Effect amount on the sky (0..1) and deeper blue sky (0..1).
    #[serde(default = "default_one")]
    pub realism_sky: f32,
    #[serde(default)]
    pub realism_sky_blue: f32,
    /// Camera looks (0..1): soft highlight roll-off, windscreen veil, aerial perspective.
    #[serde(default)]
    pub realism_rolloff: f32,
    #[serde(default)]
    pub realism_veil: f32,
    #[serde(default)]
    pub realism_haze: f32,
    /// Network: 0 = v1 (texture + light), 1 = v2 (colour of light, LightNet).
    #[serde(default)]
    pub realism_model: f32,
    /// Controls matching the DLSS 5 card (see realism_fx.rs RealismSettings).
    #[serde(default = "default_one")]
    pub realism_local_tone: f32,
    #[serde(default = "default_one")]
    pub realism_global_tone: f32,
    #[serde(default = "default_one")]
    pub realism_neural_colour: f32,
    #[serde(default = "default_one")]
    pub realism_passes: f32,
    #[serde(default)]
    pub realism_halo: f32,
    /// 0 off, 1 near-black (default), 2 smooth, 3 deep blacks.
    #[serde(default = "default_one")]
    pub realism_black: f32,
    /// 0 = guided by edges (default), 1 = bilinear.
    #[serde(default)]
    pub realism_upsample: f32,
    /// v3: strength of the learned material reflections (0..2).
    #[serde(default = "default_one")]
    pub realism_reflect: f32,
    /// v4: strength of the direct sun + contact shadows (0..2).
    #[serde(default = "default_one")]
    pub realism_sun: f32,
}

fn default_true() -> bool { true }
fn default_one() -> f32 { 1.0 }
fn default_half() -> f32 { 0.5 }
fn default_stability() -> f32 { 0.85 }
fn default_smooth() -> f32 { 2.0 }
fn default_ae_speed() -> f32 { 0.22 }

impl Default for NativeFxParams {
    fn default() -> Self {
        Self {
            enabled: false,
            only_on_track: true,
            recording_capture: false,
            outside_game: false,
            contrast: 1.0,
            saturation: 1.0,
            vibrance: 0.0,
            brightness: 1.0,
            exposure: 0.0,
            warmth: 0.0,
            tint: 0.0,
            aces_tonemap: 0.0,
            cas_sharpen: 0.0,
            chromatic_aberration: 0.0,
            speed_blur: 0.0,
            vignette: 0.0,
            speed_vignette: true,
            gforce_vignette: false,
            camera_shake: true,
            film_grain: 0.0,
            scanlines: 0.0,
            lut_strength: 0.0,
            lut_preset: 0,
            bloom: 0.0,
            halation: 0.0,
            lens_distortion: 0.0,
            clarity: 0.0,
            dehaze: 0.0,
            anamorphic_flare: 0.0,
            lift: 0.0,
            gamma: 1.0,
            gain: 1.0,
            auto_exposure: false,
            gforce_shift: false,
            rpm_vibration: false,
            auto_weather_time_fx: false,
            agx_tonemap: 0.0,
            gi_bounce: 0.0,
            pro_mist: 0.0,
            local_hdr: 0.0,
            highlight_rolloff: 0.0,
            split_shadow_cool: 0.0,
            split_highlight_warm: 0.0,
            shadow_depth: 0.0,
            split_screen: 0.0,
            camera_shake_intensity: 1.0,
            rpm_vibration_intensity: 1.0,
            pyramidal_bloom: 0.0,
            grass_realism: 0.0,
            sky_realism: 0.0,
            sun_god_rays: 0.0,
            film_35mm: 0.0,
            heat_haze: 0.0,
            temporal_motion_blur: 0.0,
            lumen_gi: 0.0,
            lumen_sky_bounce: 0.0,
            linear_color_space: false,
            color_space: 0,
            color_space_strength: 1.0,
            taa_antialias: 0.0,
            performance_mode: false,
            fxaa_antialias: 0.0,
            cinematic_dof: 0.0,
            dof_focus: 0.5,
            auto_exposure_speed: 0.22,
            long_exposure: 0.0,
            starburst: 0.0,
            dirty_lens: 0.0,
            broadcast_sensor: 0.0,
            wet_reflections: 0.0,
            deband: 0.0,
            surface_blur: 0.0,
            dpx_film: 0.0,
            vhs_rf: 0.0,
            filmic_bleach: 0.0,
            sepia_strength: 0.0,
            sepia_r: 1.0,
            sepia_g: 1.0,
            sepia_b: 1.0,
            lr_red_sat: 0.0,
            lr_red_exp: 0.0,
            lr_green_sat: 0.0,
            lr_green_exp: 0.0,
            lr_blue_sat: 0.0,
            lr_blue_exp: 0.0,
            lr_yellow_sat: 0.0,
            lr_yellow_exp: 0.0,
            lr_aqua_hue: 0.0,
            lr_black_level: 0.0,
            realism_ai: 0.0,
            realism_light: 1.0,
            realism_texture: 1.0,
            realism_quality: 0,
            realism_scale: 0.0,
            realism_stability: 0.85,
            realism_smooth: 2.0,
            realism_shadows: 1.0,
            realism_highlights: 1.0,
            realism_gloss: 0.0,
            realism_micro: 0.0,
            realism_color: 0.0,
            realism_sky: 1.0,
            realism_sky_blue: 0.0,
            realism_rolloff: 0.0,
            realism_veil: 0.0,
            realism_haze: 0.0,
            realism_model: 0.0,
            realism_local_tone: 1.0,
            realism_global_tone: 1.0,
            realism_neural_colour: 1.0,
            realism_passes: 1.0,
            realism_halo: 0.0,
            realism_black: 1.0,
            realism_upsample: 0.0,
            realism_reflect: 1.0,
            realism_sun: 1.0,
        }
    }
}

/// Fields that only tune another effect (strength of a LUT, colour of a sepia, shake intensity,
/// Realismo IA sub-controls...) and change nothing on their own. Anything not listed here counts as
/// an effect: forgetting a field only means the FX keeps running, never that an effect is lost.
const FX_MODIFIER_FIELDS: &[&str] = &[
    "enabled",
    "onlyOnTrack",
    "recordingCapture",
    "outsideGame",
    "lutPreset",
    "cameraShakeIntensity",
    "rpmVibrationIntensity",
    "colorSpaceStrength",
    "performanceMode",
    "dofFocus",
    "autoExposureSpeed",
    "sepiaR",
    "sepiaG",
    "sepiaB",
];

impl NativeFxParams {
    /// True when the FX would show LMU's frame unchanged: every effect at its neutral value. Then
    /// the engine opens no window and captures nothing, so LMU keeps presenting straight to the
    /// screen (a covering FX window made Windows composite every LMU frame).
    pub fn is_idle(&self) -> bool {
        // Neutral = defaults, except the telemetry effects that default to on.
        let neutral = Self { speed_vignette: false, camera_shake: false, ..Self::default() };
        let (Ok(cur), Ok(neu)) = (serde_json::to_value(self), serde_json::to_value(&neutral)) else {
            return false;
        };
        let (Some(cur), Some(neu)) = (cur.as_object(), neu.as_object()) else {
            return false;
        };
        cur.iter().all(|(key, v)| {
            if FX_MODIFIER_FIELDS.contains(&key.as_str()) {
                return true;
            }
            // Realismo IA sub-controls do nothing while its strength (realismAi) is 0.
            if key.starts_with("realism") && key != "realismAi" {
                return true;
            }
            match (v.as_f64(), neu.get(key).and_then(|n| n.as_f64())) {
                (Some(a), Some(b)) => (a - b).abs() < 1e-4,
                _ => Some(v) == neu.get(key),
            }
        })
    }
}

#[cfg(test)]
mod idle_tests {
    use super::NativeFxParams;

    fn neutral() -> NativeFxParams {
        NativeFxParams { enabled: true, speed_vignette: false, camera_shake: false, ..NativeFxParams::default() }
    }

    #[test]
    fn neutral_look_is_idle() {
        assert!(neutral().is_idle());
        // Tuning-only fields change nothing on their own.
        let p = NativeFxParams { lut_preset: 3, realism_light: 1.4, sepia_r: 0.7, camera_shake_intensity: 0.5, ..neutral() };
        assert!(p.is_idle());
        // «Aplicar fuera de LMU» only says where the FX may run, it is no effect.
        assert!(NativeFxParams { outside_game: true, recording_capture: true, ..neutral() }.is_idle());
    }

    #[test]
    fn any_effect_keeps_the_fx_running() {
        assert!(!NativeFxParams { contrast: 1.05, ..neutral() }.is_idle());
        assert!(!NativeFxParams { lumen_gi: 0.3, ..neutral() }.is_idle());
        assert!(!NativeFxParams { realism_ai: 0.5, ..neutral() }.is_idle());
        assert!(!NativeFxParams { color_space: 4, ..neutral() }.is_idle());
        assert!(!NativeFxParams { camera_shake: true, ..neutral() }.is_idle());
        assert!(!NativeFxParams { speed_vignette: true, ..neutral() }.is_idle());
        assert!(!NativeFxParams { split_screen: 0.5, ..neutral() }.is_idle());
        // Defaults have the telemetry effects on: not idle.
        assert!(!NativeFxParams { enabled: true, ..NativeFxParams::default() }.is_idle());
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeFxStatus {
    pub running: bool,
    pub fps: f32,
    pub real_fps: f32,
    pub gen_fps: f32,
    pub fps_1_low: f32,
    pub frame_ms: f32,
    pub frame_ms_max: f32,
    pub turbo_bypass: bool,
    pub fg_multiplier: u8,
    pub latency_boost: bool,
    pub lut_name: String,
    pub lut_size: u32,
    pub last_error: String,
    /// Per-stage timings, only with `MDT_FX_TIMING=1` (see stage_timing.rs).
    pub timing: Option<crate::stage_timing::FxTiming>,
    /// Realismo IA: internal network size while active (e.g. "768x432"), empty when off.
    pub realism_net: String,
    /// Refresh rate of the monitor MDT-FX presents on (Hz), 0 until the pipeline exists.
    #[serde(default)]
    pub monitor_hz: f32,
    /// FX on but with nothing to do (every effect neutral, no DLSS / FG / SR): no window, no capture.
    #[serde(default)]
    pub idle: bool,
    /// Capture in use: "dxgi", "wgc" or empty while the pipeline does not exist.
    #[serde(default)]
    pub capture: String,
}

#[derive(Clone)]
pub struct ParsedCubeLut {
    pub name: String,
    pub size: u32,
    /// RGBA32F flattened (size * size * size * 4 floats)
    pub data: Vec<f32>,
    pub version: u64,
}

pub struct FxEngineHandle {
    pub params: Arc<Mutex<NativeFxParams>>,
    pub lut: Arc<Mutex<Option<ParsedCubeLut>>>,
    pub status: Arc<Mutex<NativeFxStatus>>,
    pub overlay_hwnd: Arc<Mutex<isize>>,
    pub companion_hwnd: Arc<Mutex<isize>>,
    pub recreate_requested: Arc<std::sync::atomic::AtomicBool>,
    pub turbo_bypass: Arc<std::sync::atomic::AtomicBool>,
    pub fg_multiplier: Arc<std::sync::atomic::AtomicU8>,
    pub latency_boost: Arc<std::sync::atomic::AtomicBool>,
    pub base_fps_cap: Arc<std::sync::atomic::AtomicU16>,
    pub amf_opts: Arc<std::sync::atomic::AtomicU32>,
    pub sr_opts: Arc<std::sync::atomic::AtomicU32>,
    /// DLSS 5 on (AMD ASI on our swapchain or the NVIDIA host): the FX must run even with every
    /// effect neutral, because DLSS works on the frame the FX presents.
    pub dlss_active: Arc<std::sync::atomic::AtomicBool>,
}

impl FxEngineHandle {
    pub fn new(shared: Arc<crate::engine::Shared>) -> Self {
        let params = Arc::new(Mutex::new(NativeFxParams::default()));
        let lut: Arc<Mutex<Option<ParsedCubeLut>>> = Arc::new(Mutex::new(None));
        let status = Arc::new(Mutex::new(NativeFxStatus {
            running: false,
            fps: 0.0,
            real_fps: 0.0,
            gen_fps: 0.0,
            fps_1_low: 0.0,
            frame_ms: 0.0,
            frame_ms_max: 0.0,
            turbo_bypass: false,
            fg_multiplier: 1,
            latency_boost: false,
            lut_name: String::new(),
            lut_size: 0,
            timing: None,
            realism_net: String::new(),
            monitor_hz: 0.0,
            last_error: String::new(),
            idle: false,
            capture: String::new(),
        }));
        let overlay_hwnd = Arc::new(Mutex::new(0isize));
        let companion_hwnd = Arc::new(Mutex::new(0isize));
        let recreate_requested = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let turbo_bypass = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let fg_multiplier = Arc::new(std::sync::atomic::AtomicU8::new(1));
        let latency_boost = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let base_fps_cap = Arc::new(std::sync::atomic::AtomicU16::new(0));
        // Packed: [fg_engine:8 | amf_profile:8 | amf_perf_search:8 | amf_hud_prot_x100:8]
        let amf_opts = Arc::new(std::sync::atomic::AtomicU32::new((2 << 8) | (55 << 24)));
        // Packed: [sr_mode:8 | sr_sharp_x100:8]
        let sr_opts = Arc::new(std::sync::atomic::AtomicU32::new(50 << 8));
        let dlss_active = Arc::new(std::sync::atomic::AtomicBool::new(false));

        #[cfg(target_os = "windows")]
        {
            let p = Arc::clone(&params);
            let l = Arc::clone(&lut);
            let s = Arc::clone(&status);
            let h = Arc::clone(&overlay_hwnd);
            let c = Arc::clone(&companion_hwnd);
            let rr = Arc::clone(&recreate_requested);
            let tb = Arc::clone(&turbo_bypass);
            let fgm = Arc::clone(&fg_multiplier);
            let lb = Arc::clone(&latency_boost);
            let cap = Arc::clone(&base_fps_cap);
            let ao = Arc::clone(&amf_opts);
            let sro = Arc::clone(&sr_opts);
            let dl = Arc::clone(&dlss_active);
            let sh = Arc::clone(&shared);
            std::thread::Builder::new()
                .name("mdt-fx-d3d11".into())
                .spawn(move || win_d3d11::run_fx_loop(p, l, s, h, c, rr, tb, fgm, lb, cap, ao, sro, dl, sh))
                .ok();
        }

        Self { params, lut, status, overlay_hwnd, companion_hwnd, recreate_requested, turbo_bypass, fg_multiplier, latency_boost, base_fps_cap, amf_opts, sr_opts, dlss_active }
    }

    pub fn request_recreate(&self) {
        self.recreate_requested.store(true, std::sync::atomic::Ordering::Release);
    }

    pub fn set_turbo_bypass(&self, enabled: bool) {
        self.turbo_bypass.store(enabled, std::sync::atomic::Ordering::Release);
    }

    pub fn set_fg_multiplier(&self, mult: u8) {
        self.fg_multiplier.store(mult.clamp(1, 4), std::sync::atomic::Ordering::Release);
    }

    pub fn set_dlss_active(&self, on: bool) {
        self.dlss_active.store(on, std::sync::atomic::Ordering::Release);
    }

    pub fn set_latency_boost(&self, enabled: bool) {
        self.latency_boost.store(enabled, std::sync::atomic::Ordering::Release);
    }

    pub fn set_base_fps_cap(&self, cap: u16) {
        // 0 = Auto-Hz (monitor_hz - 3) / fg_mult, 999 = Uncapped, 30..=240 = manual base FPS cap
        let v = if cap == 0 || cap == 999 { cap } else { cap.clamp(30, 240) };
        self.base_fps_cap.store(v, std::sync::atomic::Ordering::Release);
    }

    /// `xess_vsync` rides in bit 1 of the perf-search byte (bit 17 of the packed word).
    pub fn set_amf_options(&self, fg_engine: u8, profile: u8, perf_search: bool, hud_protect: f32, xess_vsync: bool) {
        let e = (fg_engine.min(4)) as u32;
        let p = (profile.min(2)) as u32;
        let ps = if perf_search { 1u32 } else { 0u32 } | if xess_vsync { 2u32 } else { 0u32 };
        let hp = (hud_protect.clamp(0.0, 1.0) * 100.0).round() as u32;
        let packed = e | (p << 8) | (ps << 16) | (hp << 24);
        self.amf_opts.store(packed, std::sync::atomic::Ordering::Release);
    }

    pub fn set_sr_options(&self, sr_mode: u8, sharpness: f32) {
        let m = (sr_mode.min(4)) as u32;
        let sh = (sharpness.clamp(0.0, 1.0) * 100.0).round() as u32;
        self.sr_opts.store(m | (sh << 8), std::sync::atomic::Ordering::Release);
    }

    pub fn update_params(&self, next: NativeFxParams) {
        if let Ok(mut g) = self.params.lock() {
            *g = next;
        }
    }

    /// Immediately toggles native FX ON/OFF in Rust (used by global shortcut & Win32 hotkey poller)
    /// and returns the new enabled state so the UI stays 100% in sync without double-toggling.
    pub fn toggle_enabled(&self) -> bool {
        if let Ok(mut g) = self.params.lock() {
            g.enabled = !g.enabled;
            return g.enabled;
        }
        false
    }

    /// Turns native FX ON/OFF directly (wheel button, voice, quick menu), without waiting for the
    /// overlay to push the whole parameter set.
    pub fn set_enabled(&self, on: bool) {
        if let Ok(mut g) = self.params.lock() {
            g.enabled = on;
        }
    }

    pub fn set_overlay_hwnd(&self, hwnd: isize) {
        if let Ok(mut g) = self.overlay_hwnd.lock() {
            *g = hwnd;
        }
    }

    pub fn set_companion_hwnd(&self, hwnd: isize) {
        if let Ok(mut g) = self.companion_hwnd.lock() {
            *g = hwnd;
        }
    }

    pub fn load_cube_lut_text(&self, name: String, content: &str) -> Result<u32, String> {
        let parsed = parse_cube_lut(name, content)?;
        let size = parsed.size;
        let lut_name = parsed.name.clone();
        if let Ok(mut g) = self.lut.lock() {
            let next_ver = g.as_ref().map(|x| x.version + 1).unwrap_or(1);
            *g = Some(ParsedCubeLut { version: next_ver, ..parsed });
        }
        if let Ok(mut st) = self.status.lock() {
            st.lut_name = lut_name;
            st.lut_size = size;
        }
        Ok(size)
    }

    pub fn clear_cube_lut(&self) {
        if let Ok(mut g) = self.lut.lock() {
            *g = None;
        }
        if let Ok(mut st) = self.status.lock() {
            st.lut_name.clear();
            st.lut_size = 0;
        }
    }

    pub fn get_status(&self) -> NativeFxStatus {
        self.status
            .lock()
            .map(|g| g.clone())
            .unwrap_or(NativeFxStatus {
                running: false,
                fps: 0.0,
                real_fps: 0.0,
                gen_fps: 0.0,
                fps_1_low: 0.0,
                frame_ms: 0.0,
                frame_ms_max: 0.0,
                turbo_bypass: false,
                fg_multiplier: 1,
                latency_boost: false,
                lut_name: String::new(),
                lut_size: 0,
                timing: None,
                realism_net: String::new(),
                monitor_hz: 0.0,
                last_error: String::new(),
                idle: false,
                capture: String::new(),
            })
    }
}

/// Parses standard Adobe / DaVinci Resolve `.cube` 3D LUT text into RGBA32F.
pub fn parse_cube_lut(name: String, text: &str) -> Result<ParsedCubeLut, String> {
    let mut size: u32 = 0;
    let mut values: Vec<f32> = Vec::new();
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("LUT_3D_SIZE") {
            size = rest
                .trim()
                .parse::<u32>()
                .map_err(|_| "LUT_3D_SIZE inválido en el archivo .cube".to_string())?;
            if !(2..=65).contains(&size) {
                return Err(format!("Tamaño de LUT 3D no soportado: {size} (esperado 2..65)"));
            }
            values.reserve((size * size * size * 4) as usize);
            continue;
        }
        if line.starts_with("TITLE")
            || line.starts_with("DOMAIN_MIN")
            || line.starts_with("DOMAIN_MAX")
            || line.starts_with("LUT_1D_SIZE")
        {
            continue;
        }
        let mut parts = line.split_whitespace();
        if let (Some(r), Some(g), Some(b)) = (parts.next(), parts.next(), parts.next()) {
            if let (Ok(rf), Ok(gf), Ok(bf)) = (r.parse::<f32>(), g.parse::<f32>(), b.parse::<f32>()) {
                values.push(rf.clamp(0.0, 1.0));
                values.push(gf.clamp(0.0, 1.0));
                values.push(bf.clamp(0.0, 1.0));
                values.push(1.0);
            }
        }
    }
    if size == 0 {
        return Err("No se encontró LUT_3D_SIZE en el archivo .cube".into());
    }
    let expected = (size * size * size * 4) as usize;
    if values.len() != expected {
        return Err(format!(
            "El archivo .cube contiene {} entradas RGB, se esperaban {}",
            values.len() / 4,
            expected / 4
        ));
    }
    Ok(ParsedCubeLut { name, size, data: values, version: 1 })
}

#[cfg(target_os = "windows")]
mod win_d3d11 {
    use super::*;
    use std::ffi::c_void;
    use std::time::{Duration, Instant};

    use windows::core::{s, w, Interface, PCSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
    use windows::Win32::Graphics::Direct3D::{
        D3D_DRIVER_TYPE_HARDWARE, D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST,
    };
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::Dxgi::Common::*;
    use windows::Win32::Graphics::Dxgi::*;
    use windows::Win32::Graphics::Gdi::{
        CombineRgn, CreateRectRgn, DeleteObject, SetWindowRgn, RGN_DIFF,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::*;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct FxCBuffer {
        resolution: [f32; 2],
        time_sec: f32,
        speed_kmh: f32,

        contrast: f32,
        saturation: f32,
        vibrance: f32,
        brightness: f32,

        exposure: f32,
        warmth: f32,
        tint: f32,
        aces_tonemap: f32,

        cas_sharpen: f32,
        chromatic_aberration: f32,
        speed_blur: f32,
        vignette: f32,

        film_grain: f32,
        scanlines: f32,
        lut_strength: f32,
        lut_preset: f32,

        brake_g: f32,
        shake_amt: f32,
        has_custom_lut: f32,
        speed_vignette: f32,

        // Row 7..10 (16-byte aligned)
        bloom: f32,
        halation: f32,
        lens_distortion: f32,
        clarity: f32,

        dehaze: f32,
        anamorphic_flare: f32,
        lift: f32,
        gamma: f32,

        gain: f32,
        auto_exposure: f32,
        g_shift_x: f32,
        g_shift_y: f32,

        // Row 11..12: Lighting & Photorealism (16-byte aligned)
        agx_tonemap: f32,
        gi_bounce: f32,
        pro_mist: f32,
        local_hdr: f32,

        highlight_rolloff: f32,
        split_shadow_cool: f32,
        split_highlight_warm: f32,
        shadow_depth: f32,

        // Row 13: Split-screen & temporally-smoothed auto-exposure + high-freq RPM vib
        split_screen: f32,
        auto_ev_smooth: f32,
        rpm_vib_amt: f32,
        track_temp: f32,

        // Row 14..15: Next-Gen Shaders (16-byte aligned)
        pyramidal_bloom: f32,
        grass_realism: f32,
        sky_realism: f32,
        sun_god_rays: f32,

        film_35mm: f32,
        heat_haze: f32,
        temporal_motion_blur: f32,
        has_prev_frame: f32,

        // Row 16..17: Lumen-Style GI, Color Management, TAA & Performance Mode (16-byte aligned)
        lumen_gi: f32,
        lumen_sky_bounce: f32,
        linear_color_space: f32,
        color_space: f32,

        color_space_strength: f32,
        taa_antialias: f32,
        performance_mode: f32,
        fxaa_antialias: f32,

        // Row 18: Replay DoF & RealLongExposure (16-byte aligned)
        cinematic_dof: f32,
        dof_focus: f32,
        long_exposure: f32,
        has_accum: f32,

        // Row 19..20: Real Broadcast Onboard Optics (16-byte aligned)
        starburst: f32,
        dirty_lens: f32,
        broadcast_sensor: f32,
        wet_reflections: f32,

        deband: f32,
        rain_amount: f32,
        surface_blur: f32,
        dpx_film: f32,

        // Row 21..24: Analog RF + Filmic Bleach + Sepia Tint + qUINT Lightroom HSL (16-byte aligned)
        vhs_rf: f32,
        filmic_bleach: f32,
        sepia_strength: f32,
        sepia_r: f32,

        sepia_g: f32,
        sepia_b: f32,
        lr_red_sat: f32,
        lr_red_exp: f32,

        lr_green_sat: f32,
        lr_green_exp: f32,
        lr_blue_sat: f32,
        lr_blue_exp: f32,

        lr_yellow_sat: f32,
        lr_yellow_exp: f32,
        lr_aqua_hue: f32,
        lr_black_level: f32,
    }

    const FX_SHADER_HLSL: &str = r#"
Texture2D<float4> srcTex : register(t0);
Texture3D<float4> lutTex : register(t1);
Texture2D<float4> bloomTex : register(t2);
Texture2D<float4> prevTex : register(t3);
Texture2D<float4> radTex1 : register(t4);
Texture2D<float4> radTex2 : register(t5);
Texture2D<float4> accumTex : register(t6);
SamplerState linSamp : register(s0);

cbuffer FxParams : register(b0) {
    float2 resolution;
    float time_sec;
    float speed_kmh;

    float contrast;
    float saturation;
    float vibrance;
    float brightness;

    float exposure;
    float warmth;
    float tint;
    float aces_tonemap;

    float cas_sharpen;
    float chromatic_aberration;
    float speed_blur;
    float vignette;

    float film_grain;
    float scanlines;
    float lut_strength;
    float lut_preset;

    float brake_g;
    float shake_amt;
    float has_custom_lut;
    float speed_vignette;

    float bloom;
    float halation;
    float lens_distortion;
    float clarity;

    float dehaze;
    float anamorphic_flare;
    float lift;
    float gamma;

    float gain;
    float auto_exposure;
    float g_shift_x;
    float g_shift_y;

    float agx_tonemap;
    float gi_bounce;
    float pro_mist;
    float local_hdr;

    float highlight_rolloff;
    float split_shadow_cool;
    float split_highlight_warm;
    float shadow_depth;

    float split_screen;
    float auto_ev_smooth;
    float rpm_vib_amt;
    float track_temp;

    float pyramidal_bloom;
    float grass_realism;
    float sky_realism;
    float sun_god_rays;

    float film_35mm;
    float heat_haze;
    float temporal_motion_blur;
    float has_prev_frame;

    float lumen_gi;
    float lumen_sky_bounce;
    float linear_color_space;
    float color_space;

    float color_space_strength;
    float taa_antialias;
    float performance_mode;
    float fxaa_antialias;

    float cinematic_dof;
    float dof_focus;
    float long_exposure;
    float has_accum;

    float starburst;
    float dirty_lens;
    float broadcast_sensor;
    float wet_reflections;

    float deband;
    float rain_amount;
    float surface_blur;
    float dpx_film;

    float vhs_rf;
    float filmic_bleach;
    float sepia_strength;
    float sepia_r;

    float sepia_g;
    float sepia_b;
    float lr_red_sat;
    float lr_red_exp;

    float lr_green_sat;
    float lr_green_exp;
    float lr_blue_sat;
    float lr_blue_exp;

    float lr_yellow_sat;
    float lr_yellow_exp;
    float lr_aqua_hue;
    float lr_black_level;
};

struct VSOut {
    float4 pos : SV_Position;
    float2 uv  : TEXCOORD0;
};

VSOut VSMain(uint id : SV_VertexID) {
    VSOut o;
    float2 uv = float2((id << 1) & 2, id & 2);
    o.uv = uv;
    o.pos = float4(uv * float2(2.0, -2.0) + float2(-1.0, 1.0), 0.0, 1.0);
    return o;
}

float3 AcesFilm(float3 x) {
    float a = 2.51;
    float b = 0.03;
    float c = 2.43;
    float d = 0.59;
    float e = 0.14;
    return saturate((x * (a * x + b)) / (x * (c * x + d) + e));
}

// Exact IEC 61966-2-1 sRGB EOTF (Gamma -> Physical Linear Light)
float3 SrgbToLinear(float3 c) {
    c = max(c, 0.0);
    float3 lo = c / 12.92;
    float3 hi = pow((c + 0.055) / 1.055, 2.4);
    return lerp(lo, hi, step(0.04045, c));
}

// Exact IEC 61966-2-1 sRGB OETF (Physical Linear Light -> Display sRGB)
float3 LinearToSrgb(float3 c) {
    c = max(c, 0.0);
    float3 lo = c * 12.92;
    float3 hi = 1.055 * pow(c, 1.0 / 2.4) - 0.055;
    return saturate(lerp(lo, hi, step(0.0031308, c)));
}

// #1 AgX Filmic Tonemapping (Fixed: operates in true linear light so midtones NEVER wash out to white!)
float3 AgxTonemap(float3 val, bool alreadyLinear) {
    float3x3 agxMat = float3x3(
        0.84247906, 0.07843360, 0.07922375,
        0.04232824, 0.87846864, 0.07916613,
        0.04237565, 0.07843360, 0.87914297
    );
    float3x3 agxMatInv = float3x3(
        1.19687900, -0.09802088, -0.09902974,
       -0.05289685,  1.15190313, -0.09896118,
       -0.05297163, -0.09804345,  1.15107367
    );
    // Convert sRGB -> Linear first when not already in Linear Space!
    float3 lin = alreadyLinear ? max(val, 1e-5) : max(SrgbToLinear(val), 1e-5);
    float3 x = mul(agxMat, lin);
    x = clamp(log2(max(x, 1e-6)), -12.47393, 4.026069);
    x = (x + 12.47393) / 16.5;
    // Official AgX 6th-order sigmoid curve
    float3 x2 = x * x;
    float3 x4 = x2 * x2;
    float3 y = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
    float3 outSrgb = saturate(mul(agxMatInv, saturate(y)));
    // Subtle punchy AgX look (prevents milky blacks while keeping silky highlight desaturation)
    outSrgb = pow(max(outSrgb, 1e-5), 1.08);
    return alreadyLinear ? SrgbToLinear(outSrgb) : saturate(outSrgb);
}

float Hash12(float2 p) {
    float3 p3 = frac(float3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return frac((p3.x + p3.y) * p3.z);
}

// Timothy Lottes FXAA 3.11-style GPU Edge Anti-Aliasing (cleans fences/kerbs/white lines with zero cockpit blur)
float3 ApplyFXAA(float2 uv, float amount) {
    float2 px = 1.0 / max(resolution, float2(1.0, 1.0));
    float3 rgbM  = srcTex.SampleLevel(linSamp, uv, 0).rgb;
    if (amount <= 0.001) return rgbM;
    float3 rgbNW = srcTex.SampleLevel(linSamp, saturate(uv + float2(-px.x, -px.y)), 0).rgb;
    float3 rgbNE = srcTex.SampleLevel(linSamp, saturate(uv + float2( px.x, -px.y)), 0).rgb;
    float3 rgbSW = srcTex.SampleLevel(linSamp, saturate(uv + float2(-px.x,  px.y)), 0).rgb;
    float3 rgbSE = srcTex.SampleLevel(linSamp, saturate(uv + float2( px.x,  px.y)), 0).rgb;

    float3 lumaW = float3(0.299, 0.587, 0.114);
    float lumaNW = dot(rgbNW, lumaW);
    float lumaNE = dot(rgbNE, lumaW);
    float lumaSW = dot(rgbSW, lumaW);
    float lumaSE = dot(rgbSE, lumaW);
    float lumaM  = dot(rgbM,  lumaW);

    float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
    float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
    float range = lumaMax - lumaMin;
    if (range < max(0.0312, lumaMax * 0.10)) return rgbM;

    float2 dir;
    dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
    dir.y =  ((lumaNW + lumaSW) - (lumaNE + lumaSE));
    float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * (0.25 * 0.125), 1.0 / 128.0);
    float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
    dir = clamp(dir * rcpDirMin, float2(-8.0, -8.0), float2(8.0, 8.0)) * px;

    float3 rgbA = 0.5 * (
        srcTex.SampleLevel(linSamp, saturate(uv + dir * (1.0 / 3.0 - 0.5)), 0).rgb +
        srcTex.SampleLevel(linSamp, saturate(uv + dir * (2.0 / 3.0 - 0.5)), 0).rgb
    );
    float3 rgbB = rgbA * 0.5 + 0.25 * (
        srcTex.SampleLevel(linSamp, saturate(uv + dir * -0.5), 0).rgb +
        srcTex.SampleLevel(linSamp, saturate(uv + dir *  0.5), 0).rgb
    );
    float lumaB = dot(rgbB, lumaW);
    float3 fxaaCol = (lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB;
    return lerp(rgbM, fxaaCol, saturate(amount));
}

// AMD FidelityFX CAS-style 5-tap Contrast Adaptive Sharpening
float3 ApplyCAS(float2 uv, float amount) {
    float2 px = 1.0 / max(resolution, float2(1.0, 1.0));
    float3 e = (fxaa_antialias > 0.001) ? ApplyFXAA(uv, fxaa_antialias) : srcTex.SampleLevel(linSamp, uv, 0).rgb;
    if (amount <= 0.001) return e;
    float3 b = srcTex.SampleLevel(linSamp, uv + float2(0.0, -px.y), 0).rgb;
    float3 d = srcTex.SampleLevel(linSamp, uv + float2(-px.x, 0.0), 0).rgb;
    float3 f = srcTex.SampleLevel(linSamp, uv + float2(px.x, 0.0), 0).rgb;
    float3 h = srcTex.SampleLevel(linSamp, uv + float2(0.0, px.y), 0).rgb;

    float3 mn = min(e, min(min(b, d), min(f, h)));
    float3 mx = max(e, max(max(b, d), max(f, h)));
    float3 amp = saturate(min(mn, 1.0 - mx) / max(mx, 0.0001));
    amp = sqrt(amp);
    float peak = -1.0 / lerp(8.0, 5.0, saturate(amount));
    float3 w = amp * peak;
    float3 sharpened = (e + (b + d + f + h) * w) / (1.0 + 4.0 * w);
    return saturate(lerp(e, sharpened, saturate(amount)));
}

float3 ApplyBuiltinLut(float3 c, float preset) {
    int id = (int)(preset + 0.5);
    float luma = dot(c, float3(0.2126, 0.7152, 0.0722));
    if (id == 1) {
        // WEC Le Mans Film
        float3 sh = lerp(c, c * float3(0.92, 0.96, 1.06), saturate(1.0 - luma * 1.4));
        float3 hi = lerp(sh, sh * float3(1.07, 1.02, 0.92), saturate(luma * 1.2 - 0.2));
        return saturate(AcesFilm(hi * 1.08));
    } else if (id == 2) {
        // F1 T-Cam Broadcast
        float3 res = c * float3(0.97, 1.01, 1.05);
        res = pow(saturate(res), 0.96);
        return saturate(lerp(float3(luma, luma, luma), res, 1.08));
    } else if (id == 3) {
        // Kodak 2383 Cinema
        float3 teal = float3(0.88, 1.00, 1.06);
        float3 gold = float3(1.10, 1.01, 0.88);
        float3 graded = c * lerp(teal, gold, smoothstep(0.15, 0.85, luma));
        graded = graded * graded * (3.0 - 2.0 * graded);
        return saturate(lerp(c, graded, 0.78));
    } else if (id == 4) {
        // GoPro Action Visor
        float3 res = pow(saturate(c * 1.06), 1.08);
        return saturate(lerp(float3(luma, luma, luma), res, 1.22));
    } else if (id == 5) {
        // Night HDR Endurance
        float3 res = saturate((c - 0.03) * 1.14);
        res *= float3(0.94, 0.99, 1.08);
        return saturate(res + max(0.0, luma - 0.75) * 0.25);
    } else if (id == 7) {
        // IMSA Real Onboard (Calibrated Road Atlanta: clean charcoal cockpit, removes LMU green cast, natural broadcast palette)
        float3 clean = float3(c.r, c.g * 0.968, c.b * 1.018);
        // Keep blacks rich matte charcoal (0.018 floor) and preserve exposure without washing to white
        float floorLift = 0.018 * (1.0 - smoothstep(0.0, 0.28, luma));
        float3 res = saturate(clean * 0.96 + floorLift);
        float rL = dot(res, float3(0.2126, 0.7152, 0.0722));
        // Soft broadcast CMOS chroma (tames oversaturated game grass/blues/yellows)
        res = lerp(float3(rL, rL, rL), res, 0.76);
        // Subtle cool-slate polycarbonate windshield tint in midtones
        float mid = smoothstep(0.22, 0.78, rL);
        res = saturate(res + float3(0.0, 0.0, mid * 0.014));
        return res;
    }
    return c;
}

// RealLongExposure / Camera Shutter persistent accumulation pass (t0=current, t6=previous accum)
float4 PSAccum(VSOut inp) : SV_Target {
    float3 cur = srcTex.SampleLevel(linSamp, inp.uv, 0).rgb;
    if (has_accum < 0.5 || long_exposure <= 0.001) {
        return float4(cur, 1.0);
    }
    float3 prev = accumTex.SampleLevel(linSamp, inp.uv, 0).rgb;
    // Cinema shutter retention: long_exposure 0.0..1.0 -> 0%..84% smooth exponential exposure trail
    float keep = clamp(long_exposure * 0.84, 0.0, 0.84);
    // Preserve bright headlight / brake-light streaks naturally while avoiding ghosting on dark edges
    float3 blended = lerp(cur, prev, keep);
    return float4(blended, 1.0);
}

// Pass 1 for #1 Multi-Pass Dual-Kawase Pyramidal Bloom: bright-pass extract + 4-tap downsample
float4 PSBloomExtract(VSOut inp) : SV_Target {
    float2 px = 2.0 / max(resolution, float2(1.0, 1.0));
    float3 c = (
        srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(-px.x, -px.y)), 0).rgb +
        srcTex.SampleLevel(linSamp, saturate(inp.uv + float2( px.x, -px.y)), 0).rgb +
        srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(-px.x,  px.y)), 0).rgb +
        srcTex.SampleLevel(linSamp, saturate(inp.uv + float2( px.x,  px.y)), 0).rgb
    ) * 0.25;
    float l = dot(c, float3(0.2126, 0.7152, 0.0722));
    float knee = smoothstep(0.56, 0.88, l);
    return float4(c * knee, 1.0);
}

// Pass 2 for #1 Multi-Pass Dual-Kawase Pyramidal Bloom: wide 9-tap Kawase blur into quarter-res
float4 PSBloomBlur(VSOut inp) : SV_Target {
    float2 px = 4.0 / max(resolution, float2(1.0, 1.0));
    float3 s = srcTex.SampleLevel(linSamp, inp.uv, 0).rgb * 0.22;
    s += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2( px.x,  px.y)), 0).rgb * 0.12;
    s += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(-px.x,  px.y)), 0).rgb * 0.12;
    s += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2( px.x, -px.y)), 0).rgb * 0.12;
    s += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(-px.x, -px.y)), 0).rgb * 0.12;
    s += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2( px.x * 2.0, 0.0)), 0).rgb * 0.075;
    s += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(-px.x * 2.0, 0.0)), 0).rgb * 0.075;
    s += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(0.0,  px.y * 2.0)), 0).rgb * 0.075;
    s += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(0.0, -px.y * 2.0)), 0).rgb * 0.075;
    return float4(s, 1.0);
}

// Lumen-Style Pass A: Linear-light 9-tap radiance downsample into W/8 x H/8
float4 PSRadianceDown(VSOut inp) : SV_Target {
    float2 px = 8.0 / max(resolution, float2(1.0, 1.0));
    float3 acc = float3(0.0, 0.0, 0.0);
    [unroll]
    for (int y = -1; y <= 1; y++) {
        [unroll]
        for (int x = -1; x <= 1; x++) {
            float3 s = srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(x, y) * px), 0).rgb;
            acc += s * s; // approximate linear light energy
        }
    }
    return float4(acc * (1.0 / 9.0), 1.0);
}

// Lumen-Style Pass B: Broad environmental radiance field into W/32 x H/32
float4 PSRadianceWide(VSOut inp) : SV_Target {
    float2 px = 24.0 / max(resolution, float2(1.0, 1.0));
    float3 acc = srcTex.SampleLevel(linSamp, inp.uv, 0).rgb * 0.20;
    acc += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2( px.x,  px.y)), 0).rgb * 0.12;
    acc += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(-px.x,  px.y)), 0).rgb * 0.12;
    acc += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2( px.x, -px.y)), 0).rgb * 0.12;
    acc += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(-px.x, -px.y)), 0).rgb * 0.12;
    acc += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2( px.x * 2.0, 0.0)), 0).rgb * 0.08;
    acc += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(-px.x * 2.0, 0.0)), 0).rgb * 0.08;
    acc += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(0.0,  px.y * 2.0)), 0).rgb * 0.08;
    acc += srcTex.SampleLevel(linSamp, saturate(inp.uv + float2(0.0, -px.y * 2.0)), 0).rgb * 0.08;
    return float4(acc, 1.0);
}

float3 RgbToHsl(float3 c) {
    float mx = max(c.r, max(c.g, c.b));
    float mn = min(c.r, min(c.g, c.b));
    float l = (mx + mn) * 0.5;
    float d = mx - mn;
    float s = (d < 1e-5) ? 0.0 : d / (1.0 - abs(2.0 * l - 1.0));
    float h = 0.0;
    if (d >= 1e-5) {
        if (mx == c.r) h = fmod((c.g - c.b) / d + 6.0, 6.0);
        else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
        else h = (c.r - c.g) / d + 4.0;
        h /= 6.0;
    }
    return float3(h, s, l);
}

float3 HslToRgb(float3 hsl) {
    float c = (1.0 - abs(2.0 * hsl.z - 1.0)) * hsl.y;
    float x = c * (1.0 - abs(fmod(hsl.x * 6.0, 2.0) - 1.0));
    float m = hsl.z - c * 0.5;
    float h6 = hsl.x * 6.0;
    float3 rgb = (h6 < 1.0) ? float3(c, x, 0.0)
               : (h6 < 2.0) ? float3(x, c, 0.0)
               : (h6 < 3.0) ? float3(0.0, c, x)
               : (h6 < 4.0) ? float3(0.0, x, c)
               : (h6 < 5.0) ? float3(x, 0.0, c)
                            : float3(c, 0.0, x);
    return saturate(rgb + m);
}

// Color Space & Gamut Profiles (1=Rec.709 2.4, 2=Rec.709 HLG, 3=DCI-P3, 4=BT.2020, 5=ACEScg)
float3 ApplyColorSpaceProfile(float3 srgbCol, float mode, float strength) {
    int id = (int)round(mode);
    if (id <= 0 || strength <= 0.001) return srgbCol;

    float3 lin = SrgbToLinear(srgbCol);
    float3 mapped = srgbCol;

    if (id == 1) {
        // Rec.709 / BT.1886 Broadcast (pure 2.4 broadcast display response, crisp WEC/IMSA blacks)
        float3 rec = pow(max(lin, 0.0), 1.0 / 2.2);
        float3 bt1886 = pow(max(srgbCol, 0.0), 2.4 / 2.2);
        mapped = saturate(lerp(rec, bt1886, 0.72));
    } else if (id == 2) {
        // Rec.709 HLG (ITU-R BT.2100 Hybrid Log-Gamma onboard broadcast dynamic range)
        float3 e = max(lin * 1.15, 0.0);
        float3 lo = sqrt(3.0 * e);
        float3 hi = 0.17883277 * log(max(12.0 * e - 0.28466892, 1e-5)) + 0.55991073;
        float3 hlg = lerp(lo, hi, step(1.0 / 12.0, e));
        mapped = saturate(lerp(srgbCol, hlg, 0.78));
    } else if (id == 3) {
        // DCI-P3 / Display P3 Wide Cinema Gamut (richer cinema reds & greens with smooth gamut guard)
        float3x3 srgbToP3Expand = float3x3(
             1.2249, -0.2247,  0.0000,
            -0.0420,  1.0419,  0.0000,
            -0.0197, -0.0786,  1.0979
        );
        float3 p3Lin = max(mul(srgbToP3Expand, lin), 0.0);
        // Soft shoulder so expanded primaries never clip harshly on SDR monitors
        p3Lin = p3Lin / (1.0 + max(p3Lin - 0.85, 0.0) * 0.45);
        mapped = LinearToSrgb(lerp(lin, p3Lin, 0.70));
    } else if (id == 4) {
        // ITU-R BT.2020 UHD / HDR Wide Gamut (official CIE 1931 BT.2020 primary expansion + 10-bit OETF)
        float3x3 srgbTo2020Expand = float3x3(
             1.6605, -0.5876, -0.0728,
            -0.1246,  1.1329, -0.0083,
            -0.0182, -0.1006,  1.1187
        );
        float3 wide = max(mul(srgbTo2020Expand, lin), 0.0);
        // Perceptual gamut compression so BT.2020 saturation stays natural and silky
        float3 compressed = wide / (1.0 + wide * 0.22);
        float3 bt2020Lin = lerp(lin, compressed * 1.12, 0.48);
        // BT.2020 OETF transfer
        float3 lo = 4.5 * bt2020Lin;
        float3 hi = 1.0992968 * pow(max(bt2020Lin, 1e-5), 0.45) - 0.0992968;
        mapped = saturate(lerp(lo, hi, step(0.0180539, bt2020Lin)));
    } else if (id == 5) {
        // ACEScg (AP1 Cinema Pipeline: sRGB -> AP1 -> filmic AP1 rolloff -> display)
        float3x3 srgbToAp1 = float3x3(
            0.6131, 0.3395, 0.0474,
            0.0702, 0.9164, 0.0135,
            0.0206, 0.1096, 0.8698
        );
        float3x3 ap1ToSrgb = float3x3(
             1.7051, -0.6218, -0.0833,
            -0.1303,  1.1408, -0.0106,
            -0.0240, -0.1290,  1.1530
        );
        float3 ap1 = max(mul(srgbToAp1, lin * 1.18), 0.0);
        // Filmic RRT-style shoulder inside AP1 working space
        ap1 = (ap1 * (2.51 * ap1 + 0.03)) / (ap1 * (2.43 * ap1 + 0.59) + 0.14);
        float3 outLin = max(mul(ap1ToSrgb, ap1), 0.0);
        mapped = LinearToSrgb(outLin);
    }

    return saturate(lerp(srgbCol, mapped, saturate(strength)));
}

float4 PSMain(VSOut inp) : SV_Target {
    float2 rawUv = inp.uv;
    // Live Split-Screen Antes / Después comparator (left = original LMU, right = MDT-FX)
    if (split_screen > 0.01 && split_screen < 0.99) {
        if (abs(rawUv.x - split_screen) < (1.5 / max(resolution.x, 1.0))) {
            return float4(0.25, 0.65, 1.0, 1.0);
        }
        if (rawUv.x < split_screen) {
            return float4(srcTex.SampleLevel(linSamp, rawUv, 0).rgb, 1.0);
        }
    }

    float2 uv = rawUv;

    // #2 Wide-Angle Barrel (>0 GoPro/Visor) & Telephoto Pincushion (<0 Broadcast) Lens Distortion
    if (abs(lens_distortion) > 0.001) {
        float2 p = uv * 2.0 - 1.0;
        float k = lens_distortion * 0.16;
        float r2 = dot(p, p);
        float zoom = (k > 0.0) ? (1.0 / (1.0 + k * 1.18)) : (1.0 / (1.0 + k * 0.55));
        p = p * (1.0 + k * r2) * zoom;
        uv = saturate(p * 0.5 + 0.5);
    }

    // #9 G-Force Optical Head Shift + Kerb / High-Freq RPM Chassis Vibration
    float shiftMag = abs(g_shift_x) + abs(g_shift_y);
    float totalVib = shake_amt + rpm_vib_amt;
    if (shiftMag > 0.0001 || totalVib > 0.0001) {
        float sx = 0.0;
        float sy = 0.0;
        if (shake_amt > 0.0001) {
            sx += sin(time_sec * 64.0) * shake_amt;
            sy += cos(time_sec * 82.0) * shake_amt * 0.85;
        }
        if (rpm_vib_amt > 0.0001) {
            // Crisp high-frequency engine/rollcage camera mount vibration
            sx += (sin(time_sec * 148.0) * 0.65 + sin(time_sec * 231.0) * 0.35) * rpm_vib_amt;
            sy += (cos(time_sec * 173.0) * 0.65 + cos(time_sec * 269.0) * 0.35) * rpm_vib_amt * 1.15;
        }
        float margin = 1.0 - min(0.04, shiftMag * 0.65 + totalVib * 2.2);
        uv = (uv - 0.5) * margin + 0.5;
        uv = saturate(uv + float2(g_shift_x + sx, g_shift_y + sy));
    }

    float2 centered = uv - 0.5;
    float dist = length(centered);
    float2 px = 1.0 / max(resolution, float2(1.0, 1.0));

    bool perfMode = (performance_mode > 0.5);

    // #8 Hot Asphalt Heat Haze (visible horizon thermal shimmer waves, skipped in Performance Mode)
    if (!perfMode && heat_haze > 0.001) {
        float tempFac = saturate((track_temp - 18.0) / 18.0);
        float horizonBand = smoothstep(0.30, 0.44, uv.y) * (1.0 - smoothstep(0.52, 0.68, uv.y));
        float spdFade = 1.0 - saturate((speed_kmh - 160.0) / 180.0) * 0.55;
        float wave = sin(uv.x * 85.0 + time_sec * 13.0) * cos(uv.y * 110.0 - time_sec * 18.0);
        float amp = heat_haze * max(0.55, tempFac) * horizonBand * spdFade * 0.0052;
        uv = saturate(uv + float2(wave * amp * 0.6, wave * amp));
    }

    // CAS Sharpening + Optional Radial Chromatic Aberration
    float3 col;
    if (chromatic_aberration > 0.001) {
        float2 caOff = centered * (chromatic_aberration * 0.012 * dist);
        float r = ApplyCAS(saturate(uv + caOff), cas_sharpen).r;
        float g = ApplyCAS(uv, cas_sharpen).g;
        float b = ApplyCAS(saturate(uv - caOff), cas_sharpen).b;
        col = float3(r, g, b);
    } else {
        col = ApplyCAS(uv, cas_sharpen);
    }

    // Edge-Preserving Bilateral Surface Blur (SurfaceBlur.fx — removes harsh CG noise while keeping edges crisp!)
    if (!perfMode && surface_blur > 0.001) {
        float2 bStep = px * (1.2 + surface_blur * 1.4);
        float3 bAcc = col;
        float wAcc = 1.0;
        float2 bDirs[8] = {
            float2( 1,  0), float2(-1,  0), float2( 0,  1), float2( 0, -1),
            float2( 1,  1), float2(-1,  1), float2( 1, -1), float2(-1, -1)
        };
        [unroll]
        for (int bi = 0; bi < 8; bi++) {
            float3 s = srcTex.SampleLevel(linSamp, saturate(uv + bDirs[bi] * bStep), 0).rgb;
            float diff = length(s - col);
            // Bilateral range weight: preserves edges > ~0.09 delta
            float w = exp(-diff * diff * 95.0);
            bAcc += s * w;
            wAcc += w;
        }
        col = lerp(col, bAcc / wAcc, saturate(surface_blur * 0.85));
    }

    // Speed Radial Motion Blur (keeps center apex crisp, blurs outer edges > 165 km/h)
    if (speed_blur > 0.001 && speed_kmh > 165.0) {
        float spdFac = saturate((speed_kmh - 165.0) / 155.0);
        float edgeMask = smoothstep(0.22, 0.68, dist);
        float2 dir = centered * (speed_blur * spdFac * edgeMask * 0.038);
        float3 acc = col * 0.4;
        acc += srcTex.SampleLevel(linSamp, saturate(uv - dir * 0.35), 0).rgb * 0.25;
        acc += srcTex.SampleLevel(linSamp, saturate(uv - dir * 0.70), 0).rgb * 0.20;
        acc += srcTex.SampleLevel(linSamp, saturate(uv - dir * 1.00), 0).rgb * 0.15;
        col = acc;
    }

    // #6 Smart Temporal Anti-Aliasing (skipped in Performance Mode)
    if (!perfMode && taa_antialias > 0.001 && has_prev_frame > 0.5) {
        float3 n0 = srcTex.SampleLevel(linSamp, saturate(uv + float2( px.x,  0.0)), 0).rgb;
        float3 n1 = srcTex.SampleLevel(linSamp, saturate(uv + float2(-px.x,  0.0)), 0).rgb;
        float3 n2 = srcTex.SampleLevel(linSamp, saturate(uv + float2( 0.0,  px.y)), 0).rgb;
        float3 n3 = srcTex.SampleLevel(linSamp, saturate(uv + float2( 0.0, -px.y)), 0).rgb;
        float3 minC = min(col, min(min(n0, n1), min(n2, n3)));
        float3 maxC = max(col, max(max(n0, n1), max(n2, n3)));
        float3 prevTaa = clamp(prevTex.SampleLevel(linSamp, uv, 0).rgb, minC, maxC);
        float edgeContrast = length(maxC - minC);
        float taaMask = smoothstep(0.02, 0.22, edgeContrast);
        col = lerp(col, prevTaa, saturate(taa_antialias * taaMask * 0.65));
    }

    // #10 Frame-History Temporal Motion Blur (works in replays & driving, scales smoothly with speed, skipped in Performance Mode)
    if (!perfMode && temporal_motion_blur > 0.001 && has_prev_frame > 0.5) {
        float3 prevCol = prevTex.SampleLevel(linSamp, uv, 0).rgb;
        float diff = length(col - prevCol);
        float spdFac = max(0.42, saturate((speed_kmh - 30.0) / 180.0));
        float motionMask = smoothstep(0.025, 0.20, diff) * smoothstep(0.10, 0.48, dist);
        col = lerp(col, prevCol, saturate(temporal_motion_blur * spdFac * motionMask * 0.68));
    }

    // RealLongExposure / Camera Shutter Motion Blur (persistent GPU exposure accumulation, skipped in Performance Mode)
    if (!perfMode && long_exposure > 0.001 && has_accum > 0.5) {
        float3 accCol = accumTex.SampleLevel(linSamp, uv, 0).rgb;
        col = lerp(col, accCol, saturate(long_exposure * 0.92));
    }

    // Cinematic Replay Depth of Field (12-tap golden-angle photographic bokeh around vertical focus plane)
    if (!perfMode && cinematic_dof > 0.001) {
        float focusDist = abs(uv.y - dof_focus);
        float coc = smoothstep(0.08, 0.42, focusDist) * cinematic_dof;
        if (coc > 0.005) {
            float aspect = resolution.x / max(resolution.y, 1.0);
            float2 radius = float2(coc * 11.0 / max(resolution.x, 1.0), coc * 11.0 / max(resolution.y, 1.0));
            // Preserve aspect-correct circular bokeh
            radius.x *= (1.0 / max(aspect, 0.5)) * 1.4;
            float3 bokehSum = col;
            float wSum = 1.0;
            const float golden = 2.39996323;
            [unroll]
            for (int k = 1; k <= 12; k++) {
                float r = sqrt(float(k) / 12.0);
                float ang = float(k) * golden;
                float2 off = float2(cos(ang), sin(ang)) * r * radius;
                float3 s = srcTex.SampleLevel(linSamp, saturate(uv + off), 0).rgb;
                // Highlight-weighted photographic bokeh
                float sw = 1.0 + max(0.0, dot(s, float3(0.2126, 0.7152, 0.0722)) - 0.72) * 1.6;
                bokehSum += s * sw;
                wSum += sw;
            }
            col = lerp(col, bokehSum / wSum, saturate(coc * 1.35));
        }
    }

    // 🌟 Lumen-Style Multi-Scale Screen-Space GI (skipped in Performance Mode)
    if (!perfMode && (lumen_gi > 0.001 || lumen_sky_bounce > 0.001)) {
        float3 linCol = col * col;
        float3 radMed = radTex1.SampleLevel(linSamp, uv, 0).rgb;
        float3 radWide = radTex2.SampleLevel(linSamp, uv, 0).rgb;
        float3 skyRad = radTex2.SampleLevel(linSamp, float2(uv.x, 0.14), 0).rgb;
        float curL = dot(col, float3(0.2126, 0.7152, 0.0722));
        float shadowW = pow(saturate(1.0 - curL), 1.35);

        if (lumen_gi > 0.001) {
            // Multi-scale colored indirect bounce into shadows & midtones
            float3 indirect = radMed * 0.58 + radWide * 0.42;
            linCol += indirect * (shadowW * lumen_gi * 0.42);
            // Soft indirect contact occlusion where pixel is darker than its local radiance field
            float radL = dot(radMed, float3(0.2126, 0.7152, 0.0722));
            float occ = saturate((radL - curL * curL) * 2.6) * smoothstep(0.42, 0.04, curL);
            linCol *= (1.0 - occ * lumen_gi * 0.34);
        }
        if (lumen_sky_bounce > 0.001) {
            // Live hemispherical sky-light tint from the real upper sky of LMU
            linCol += skyRad * (shadowW * lumen_sky_bounce * 0.26);
        }
        col = saturate(sqrt(max(linCol, 0.0)));
    }

    // #1 Multi-Pass Dual-Kawase Pyramidal Bloom (skipped in Performance Mode)
    if (!perfMode && pyramidal_bloom > 0.001) {
        float3 pyr = bloomTex.SampleLevel(linSamp, uv, 0).rgb;
        col = saturate(col + pyr * (pyramidal_bloom * 0.85));
    }

    // #4 Volumetric Sun God-Rays (10-tap radial sky light shafts, skipped in Performance Mode)
    if (!perfMode && sun_god_rays > 0.001) {
        float2 sunOrigin = float2(0.5, 0.14);
        float2 deltaUv = (uv - sunOrigin) * (1.0 / 10.0) * 0.78;
        float2 sampleUv = uv;
        float decay = 1.0;
        float3 rays = float3(0.0, 0.0, 0.0);
        [unroll]
        for (int r = 0; r < 10; r++) {
            sampleUv -= deltaUv;
            float3 s = srcTex.SampleLevel(linSamp, saturate(sampleUv), 0).rgb;
            float sl = dot(s, float3(0.2126, 0.7152, 0.0722));
            rays += s * smoothstep(0.60, 0.90, sl) * decay;
            decay *= 0.86;
        }
        float upperW = 1.0 - smoothstep(0.55, 0.95, uv.y) * 0.55;
        col = saturate(col + rays * float3(1.06, 0.98, 0.86) * (sun_god_rays * 0.14 * upperW));
    }

    // #3 Clarity (Local Micro-Contrast weighted to midtones for asphalt/cockpit realism)
    if (clarity > 0.001) {
        float2 cOff = px * 4.5;
        float3 blur = (
            srcTex.SampleLevel(linSamp, saturate(uv + float2(cOff.x, cOff.y)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(-cOff.x, cOff.y)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(cOff.x, -cOff.y)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(-cOff.x, -cOff.y)), 0).rgb
        ) * 0.25;
        float l = dot(col, float3(0.2126, 0.7152, 0.0722));
        float midMask = saturate(4.0 * l * (1.0 - l));
        col = saturate(col + (col - blur) * (clarity * 0.68 * midMask));
    }

    // #1 Optical Bloom & Film Halation (skipped in Performance Mode)
    if (!perfMode && (bloom > 0.001 || halation > 0.001)) {
        float2 bOff1 = px * 6.0;
        float2 bOff2 = px * 14.0;
        float3 bSum = float3(0.0, 0.0, 0.0);
        float2 dirs[4] = { float2(1, 0), float2(-1, 0), float2(0, 1), float2(0, -1) };
        [unroll]
        for (int i = 0; i < 4; i++) {
            float3 s1 = srcTex.SampleLevel(linSamp, saturate(uv + dirs[i] * bOff1), 0).rgb;
            float3 s2 = srcTex.SampleLevel(linSamp, saturate(uv + dirs[i] * bOff2), 0).rgb;
            bSum += max(0.0, s1 - 0.70) * 0.65 + max(0.0, s2 - 0.74) * 0.45;
        }
        bSum *= 0.25;
        if (bloom > 0.001) {
            col += bSum * (bloom * 0.95);
        }
        if (halation > 0.001) {
            // Warm red-amber film halation fringe around specular highlights
            col += float3(bSum.r * 1.15, bSum.g * 0.42, bSum.b * 0.14) * (halation * 0.85);
        }
    }

    // #5 Anamorphic Horizontal Lens Flare (skipped in Performance Mode)
    if (!perfMode && anamorphic_flare > 0.001) {
        float3 flare = float3(0.0, 0.0, 0.0);
        [unroll]
        for (int j = 1; j <= 4; j++) {
            float dx = px.x * (float(j) * 16.0);
            float w = 1.0 - float(j) * 0.2;
            float3 flL = max(0.0, srcTex.SampleLevel(linSamp, saturate(uv - float2(dx, 0.0)), 0).rgb - 0.80);
            float3 flR = max(0.0, srcTex.SampleLevel(linSamp, saturate(uv + float2(dx, 0.0)), 0).rgb - 0.80);
            flare += (flL + flR) * w;
        }
        col += flare * float3(0.45, 0.72, 1.15) * (anamorphic_flare * 0.42);
    }

    // Real Broadcast Onboard: 6-Point Optical Aperture Starburst (headlights at night & low sun)
    if (!perfMode && starburst > 0.001) {
        float3 star = float3(0.0, 0.0, 0.0);
        float2 axes[3] = {
            float2(1.0, 0.0),
            float2(0.5, 0.8660254),
            float2(-0.5, 0.8660254)
        };
        [unroll]
        for (int a = 0; a < 3; a++) {
            float2 d = axes[a] * px;
            [unroll]
            for (int st = 1; st <= 4; st++) {
                float stepPx = float(st) * 7.5;
                float w = (1.0 - float(st) * 0.19) * 0.34;
                float3 sP = srcTex.SampleLevel(linSamp, saturate(uv + d * stepPx), 0).rgb;
                float3 sN = srcTex.SampleLevel(linSamp, saturate(uv - d * stepPx), 0).rgb;
                float lP = dot(sP, float3(0.2126, 0.7152, 0.0722));
                float lN = dot(sN, float3(0.2126, 0.7152, 0.0722));
                star += (sP * smoothstep(0.84, 0.99, lP) + sN * smoothstep(0.84, 0.99, lN)) * w;
            }
        }
        col = saturate(col + star * (starburst * 0.48));
    }

    // Real Broadcast Onboard: Light-Reactive Polycarbonate Windshield / Dirty Lens Scatter
    if (!perfMode && dirty_lens > 0.001) {
        // Sample wide ambient glare around this pixel (only bright sun/headlights illuminate windshield dust!)
        float3 glare = (
            srcTex.SampleLevel(linSamp, saturate(uv + float2(px.x * 28.0,  px.y * 22.0)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(-px.x * 28.0, px.y * 22.0)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(px.x * 28.0, -px.y * 22.0)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(-px.x * 28.0, -px.y * 22.0)), 0).rgb
        ) * 0.25;
        float gL = dot(glare, float3(0.2126, 0.7152, 0.0722));
        float lightGate = smoothstep(0.58, 0.92, gL);
        if (lightGate > 0.005) {
            // Procedural multi-scale rubber specks & micro-scratches, kept clear around central racing apex
            float2 cell1 = floor(uv * float2(18.0, 11.0));
            float2 f1 = frac(uv * float2(18.0, 11.0)) - 0.5;
            float rnd1 = Hash12(cell1 + 13.7);
            float speck1 = smoothstep(0.26, 0.03, length(f1)) * step(0.62, rnd1);
            float2 cell2 = floor(uv * float2(42.0, 24.0));
            float2 f2 = frac(uv * float2(42.0, 24.0)) - 0.5;
            float rnd2 = Hash12(cell2 + 71.3);
            float speck2 = smoothstep(0.22, 0.02, length(f2)) * step(0.74, rnd2);
            float haze = 0.25 + speck1 * 0.55 + speck2 * 0.40;
            float apexClear = smoothstep(0.14, 0.50, dist);
            col = saturate(col + glare * (haze * lightGate * apexClear * dirty_lens * 0.34));
        }
    }

    // Real Broadcast Onboard: Wet Asphalt Specular Reflections (boosted by live LMU rain telemetry)
    if (!perfMode && wet_reflections > 0.001) {
        float wetMask = (rain_amount > 0.03) ? saturate(0.35 + rain_amount * 0.85) : 0.35;
        float roadBand = smoothstep(0.50, 0.72, uv.y) * (1.0 - smoothstep(0.84, 0.96, uv.y));
        if (roadBand > 0.005) {
            // Sample vertically above to catch brake lights, headlights & sky reflecting off wet asphalt
            float2 reflUv1 = float2(uv.x, saturate(uv.y - (uv.y - 0.46) * 0.85));
            float2 reflUv2 = float2(uv.x, saturate(uv.y - (uv.y - 0.46) * 1.35));
            float3 r1 = srcTex.SampleLevel(linSamp, reflUv1, 0).rgb;
            float3 r2 = srcTex.SampleLevel(linSamp, reflUv2, 0).rgb;
            float3 refl = r1 * 0.62 + r2 * 0.38;
            float rL = dot(refl, float3(0.2126, 0.7152, 0.0722));
            float curL = dot(col, float3(0.2126, 0.7152, 0.0722));
            // Only darken & reflect on darker asphalt pixels (never wash out bright white cockpit/kerbs)
            float asphaltGate = saturate(1.0 - smoothstep(0.18, 0.52, curL));
            float specGate = smoothstep(0.42, 0.90, rL);
            float strength = wet_reflections * wetMask * roadBand * asphaltGate;
            col = saturate(col * (1.0 - strength * 0.22) + refl * (specGate * strength * 0.52));
        }
    }

    // #2 Screen-Space Global Illumination / Color Bounce & #4 Black Pro-Mist 1/4 (skipped in Performance Mode)
    if (!perfMode && (gi_bounce > 0.001 || pro_mist > 0.001 || local_hdr > 0.001)) {
        float2 wide1 = px * 22.0;
        float2 wide2 = px * 46.0;
        float3 env = (
            srcTex.SampleLevel(linSamp, saturate(uv + float2(wide1.x, wide1.y)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(-wide1.x, wide1.y)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(wide1.x, -wide1.y)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(-wide1.x, -wide1.y)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(wide2.x, 0.0)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(-wide2.x, 0.0)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(0.0, wide2.y)), 0).rgb +
            srcTex.SampleLevel(linSamp, saturate(uv + float2(0.0, -wide2.y)), 0).rgb
        ) * 0.125;

        // #2 GI Color Bounce: gently bounces surrounding light color into darker shadows
        if (gi_bounce > 0.001) {
            float curL = dot(col, float3(0.2126, 0.7152, 0.0722));
            float shadowMask = saturate(1.0 - curL * 1.45);
            col = saturate(col + env * env * shadowMask * (gi_bounce * 0.55));
        }

        // #4 Black Pro-Mist 1/4: silky screen-blended diffusion veil on upper midtones & highs
        if (pro_mist > 0.001) {
            float3 mist = max(0.0, env - 0.38) * 1.35;
            float3 screened = 1.0 - (1.0 - col) * (1.0 - mist * (pro_mist * 0.52));
            col = saturate(screened);
        }

        // #5 Local Tone Mapping / Fake HDR: lifts dark cockpit shadows without blowing bright sky
        if (local_hdr > 0.001) {
            float localL = dot(env, float3(0.2126, 0.7152, 0.0722));
            float curL = dot(col, float3(0.2126, 0.7152, 0.0722));
            float liftAmt = saturate(0.45 - localL) * saturate(1.0 - curL * 1.15);
            float compressAmt = saturate(localL - 0.62) * saturate(curL - 0.55);
            col = saturate(col * (1.0 + liftAmt * local_hdr * 0.85 - compressAmt * local_hdr * 0.32));
        }
    }

    // #4 Atmospheric Dehaze (removes flat washed-out 3D veil)
    if (dehaze > 0.001) {
        float minCh = min(col.r, min(col.g, col.b));
        float hazeEst = saturate(minCh * 0.35);
        col = saturate((col - hazeEst * dehaze * 0.45) / max(0.55, 1.0 - dehaze * 0.22));
    }

    // Optional Linear Color Space Pipeline (EOTF: sRGB -> Physical Linear Light)
    bool useLinear = (linear_color_space > 0.5);
    if (useLinear) {
        col = SrgbToLinear(col);
    }

    // #7 Temporally-Smoothed Camera Sensor Auto-Exposure (computed with EMA inertia in Rust -> ZERO flicker!)
    float autoEv = (auto_exposure > 0.5) ? auto_ev_smooth : 0.0;

    // Exposure & Brightness (in physical stops when Linear Color Space is enabled)
    col *= exp2(exposure + autoEv) * brightness;

    // #6 3-Way Color Balance: Lift (Shadows) / Gamma (Midtones) / Gain (Highlights)
    col = max(col * gain + lift * (1.0 - saturate(col)), 0.0);
    if (!useLinear) {
        col = saturate(col);
    }
    if (abs(gamma - 1.0) > 0.005) {
        col = pow(max(col, 0.0001), 1.0 / max(0.35, gamma));
    }

    // ACES Filmic Tonemapping
    if (aces_tonemap > 0.001) {
        col = lerp(col, AcesFilm(col * (useLinear ? 1.0 : 1.15)), saturate(aces_tonemap));
    }

    // #1 AgX Filmic Tonemapping (fixed: true linear space -> rich contrast & silky highlight roll-off, ZERO white-out!)
    if (agx_tonemap > 0.001) {
        col = lerp(col, AgxTonemap(col, useLinear), saturate(agx_tonemap));
    }

    // #7 Highlight Roll-Off (smooth photographic shoulder above 0.72 luminance)
    if (highlight_rolloff > 0.001) {
        float hl = dot(col, float3(0.2126, 0.7152, 0.0722));
        float thresh = useLinear ? 0.50 : 0.72;
        if (hl > thresh) {
            float excess = hl - thresh;
            float rolled = thresh + (excess / (1.0 + excess * (1.8 * highlight_rolloff + 0.2)));
            col *= (rolled / max(hl, 0.0001));
        }
    }

    // #8 Split Toning of Outdoor Lighting (Cool Sky Shadows + Warm Direct Sunlight Highlights)
    if (split_shadow_cool > 0.001 || split_highlight_warm > 0.001) {
        float sl = dot(col, float3(0.2126, 0.7152, 0.0722));
        float shW = saturate(1.0 - smoothstep(0.05, 0.48, sl));
        float hiW = smoothstep(0.48, 0.92, sl);
        float3 coolTint = float3(0.86, 0.95, 1.14);
        float3 warmTint = float3(1.12, 1.03, 0.88);
        col = lerp(col, col * coolTint, shW * split_shadow_cool * 0.55);
        col = lerp(col, col * warmTint, hiW * split_highlight_warm * 0.55);
        if (!useLinear) col = saturate(col);
    }

    // #9 Micro-Shadow Depth / Contact Occlusion (deepens crevices under cars & kerbs)
    if (shadow_depth > 0.001) {
        float dl = dot(col, float3(0.2126, 0.7152, 0.0722));
        float darkMask = saturate(1.0 - smoothstep(0.02, 0.30, dl));
        col *= (1.0 - darkMask * shadow_depth * 0.42);
    }

    // Color Temperature (Warmth) & Tint
    col.r *= (1.0 + warmth * 0.14);
    col.b *= (1.0 - warmth * 0.14);
    col.g *= (1.0 + tint * 0.10);

    // Return from Physical Linear Light -> Display sRGB (OETF) before display-referred Contrast / HSL / LUTs
    if (useLinear) {
        col = LinearToSrgb(col);
    } else {
        col = saturate(col);
    }

    // Contrast S-Curve around mid-grey
    col = saturate((col - 0.5) * contrast + 0.5);

    // Smart Vibrance + Saturation
    float luma = dot(col, float3(0.2126, 0.7152, 0.0722));
    float maxC = max(col.r, max(col.g, col.b));
    float minC = min(col.r, min(col.g, col.b));
    float curSat = maxC - minC;
    float vibAmt = vibrance * (1.0 - curSat);
    col = saturate(lerp(float3(luma, luma, luma), col, saturation + vibAmt));

    // #2 Selective HSL Realism (tames radioactive sim grass & oversaturated electric skies)
    if (grass_realism > 0.001 || sky_realism > 0.001) {
        float3 hsl = RgbToHsl(col);
        if (grass_realism > 0.001) {
            float gMask = smoothstep(0.13, 0.21, hsl.x) * (1.0 - smoothstep(0.40, 0.48, hsl.x));
            hsl.y *= (1.0 - gMask * grass_realism * 0.54);
            hsl.z *= (1.0 - gMask * grass_realism * 0.16);
            hsl.x = frac(hsl.x - gMask * grass_realism * 0.032 + 1.0);
        }
        if (sky_realism > 0.001) {
            float bMask = smoothstep(0.48, 0.55, hsl.x) * (1.0 - smoothstep(0.67, 0.75, hsl.x));
            hsl.y *= (1.0 - bMask * sky_realism * 0.44);
            hsl.z *= (1.0 - bMask * sky_realism * 0.12);
        }
        col = HslToRgb(hsl);
    }

    // #7 35mm Photochemical Film Emulation (Dye Crosstalk matrix + luminance-aware organic grain)
    if (film_35mm > 0.001) {
        float3x3 dyeMat = float3x3(
            0.94, 0.05, 0.01,
            0.03, 0.93, 0.04,
            0.02, 0.06, 0.92
        );
        float3 filmCol = saturate(mul(dyeMat, col));
        // Subtle film shoulder + shadow toe
        filmCol = saturate(filmCol * 0.96 + 0.02);
        float fl = dot(filmCol, float3(0.2126, 0.7152, 0.0722));
        float grainMask = saturate(1.0 - smoothstep(0.35, 0.88, fl));
        float gNoise = Hash12(uv * resolution + frac(time_sec * 23.7) * 100.0) - 0.5;
        filmCol = saturate(filmCol + gNoise * grainMask * (film_35mm * 0.075));
        col = lerp(col, filmCol, saturate(film_35mm));
    }

    // Photochemical DPX Film Curve (DPX.fx — classic broadcast/cinema RGB separation & contrast)
    if (dpx_film > 0.001) {
        float3 dpx = pow(max(col, 0.0001), float3(1.04, 1.01, 0.97));
        float3 curved = dpx * dpx * (3.0 - 2.0 * dpx);
        dpx = lerp(dpx, curved, 0.32);
        float dL = dot(dpx, float3(0.2126, 0.7152, 0.0722));
        dpx = saturate(lerp(float3(dL, dL, dL), dpx, 1.12));
        col = lerp(col, dpx, saturate(dpx_film * 0.75));
    }

    // qUINT_lightroom.fx Per-Channel HSL Color Grading (Red / Green / Blue / Yellow + Aqua Hue + Black Level)
    float lrActive = abs(lr_red_sat) + abs(lr_red_exp) + abs(lr_green_sat) + abs(lr_green_exp)
                   + abs(lr_blue_sat) + abs(lr_blue_exp) + abs(lr_yellow_sat) + abs(lr_yellow_exp)
                   + abs(lr_aqua_hue) + abs(lr_black_level);
    if (lrActive > 0.001) {
        if (abs(lr_black_level) > 0.001) {
            float bl = clamp(lr_black_level, -0.15, 0.15);
            col = saturate((col - bl) / max(1.0 - bl, 0.1));
        }
        float mx = max(col.r, max(col.g, col.b));
        float mn = min(col.r, min(col.g, col.b));
        float ch = mx - mn;
        if (ch > 0.015) {
            float luma = dot(col, float3(0.2126, 0.7152, 0.0722));
            // Smooth hue weights for Red, Yellow, Green, Aqua, Blue
            float wRed    = saturate((col.r - max(col.g, col.b)) / (ch + 0.001));
            float wGreen  = saturate((col.g - max(col.r, col.b)) / (ch + 0.001));
            float wBlue   = saturate((col.b - max(col.r, col.g)) / (ch + 0.001));
            float wYellow = saturate((min(col.r, col.g) - col.b) / (ch + 0.001));
            float wAqua   = saturate((min(col.g, col.b) - col.r) / (ch + 0.001));

            float satAdj = 1.0 + wRed * lr_red_sat + wGreen * lr_green_sat + wBlue * lr_blue_sat + wYellow * lr_yellow_sat;
            float expAdj = exp2((wRed * lr_red_exp + wGreen * lr_green_exp + wBlue * lr_blue_exp + wYellow * lr_yellow_exp) * 0.45);
            col = saturate(lerp(float3(luma, luma, luma), col, clamp(satAdj, 0.0, 2.0)) * expAdj);

            if (abs(lr_aqua_hue) > 0.001 && wAqua > 0.01) {
                float ah = clamp(lr_aqua_hue, -0.5, 0.5) * wAqua * 0.25;
                col.g = saturate(col.g - ah * 0.5);
                col.b = saturate(col.b + ah * 0.6);
            }
        }
    }

    // FilmicPass.fx Photographic Bleach Bypass (high-contrast silver-retention broadcast look)
    if (filmic_bleach > 0.001) {
        float bl = saturate(filmic_bleach);
        float bL = dot(col, float3(0.2126, 0.7152, 0.0722));
        float3 lum3 = float3(bL, bL, bL);
        float3 branch1 = 2.0 * col * lum3;
        float3 branch2 = 1.0 - 2.0 * (1.0 - col) * (1.0 - lum3);
        float3 bleachCol = lerp(branch1, branch2, smoothstep(0.42, 0.58, bL));
        col = saturate(lerp(col, bleachCol, bl * 0.55));
    }

    // Sepia.fx / RetroTint.fx Broadcast Color Tint
    if (sepia_strength > 0.001) {
        float3 tintRgb = float3(sepia_r, sepia_g, sepia_b);
        float sL = dot(col, float3(0.2126, 0.7152, 0.0722));
        float3 tinted = lerp(col * tintRgb, float3(sL, sL, sL) * tintRgb, 0.45);
        col = saturate(lerp(col, tinted, saturate(sepia_strength)));
    }

    // Color Space / Gamut Profile (Rec.709, HLG, DCI-P3, BT.2020, ACEScg)
    if (color_space > 0.5 && color_space_strength > 0.001) {
        col = ApplyColorSpaceProfile(col, color_space, color_space_strength);
    }

    // Built-in Onboard LUTs (1..5, 7=IMSA Real) or Custom 3D .cube LUT (6)
    if (lut_strength > 0.001) {
        if (abs(lut_preset - 6.0) < 0.5 && has_custom_lut > 0.5) {
            float3 lutCol = lutTex.SampleLevel(linSamp, saturate(col), 0).rgb;
            col = lerp(col, lutCol, saturate(lut_strength));
        } else if (lut_preset > 0.5 && abs(lut_preset - 6.0) >= 0.5) {
            float3 lutCol = ApplyBuiltinLut(col, lut_preset);
            col = lerp(col, lutCol, saturate(lut_strength));
        }
    }

    // Optical Lens Vignette + Dynamic Speed Tunnel
    float spdVig = (speed_vignette > 0.5 && speed_kmh > 190.0)
        ? saturate((speed_kmh - 190.0) / 140.0) * 0.28
        : 0.0;
    float totVig = saturate(vignette + spdVig);
    if (totVig > 0.001) {
        float vigMask = smoothstep(0.35, 0.92, dist * 1.28);
        col *= (1.0 - vigMask * totVig * 0.85);
    }

    // Heavy Braking G-Force Subtle Warm Edge Bloom
    if (brake_g > 0.001) {
        float edge = smoothstep(0.42, 0.85, dist * 1.2);
        col = lerp(col, col + float3(0.38, 0.04, 0.02), edge * brake_g);
    }

    // Subtle Sensor Film Grain
    if (film_grain > 0.001) {
        float n = Hash12(uv * resolution + frac(time_sec * 17.3) * 100.0) - 0.5;
        col = saturate(col + n * film_grain * 0.22);
    }

    // Broadcast / Retro Scanlines
    if (scanlines > 0.001) {
        float sl = sin(uv.y * resolution.y * 3.14159) * 0.5 + 0.5;
        col *= (1.0 - scanlines * 0.35 * sl);
    }

    // Analog Broadcast RF / VHS Signal (VHS_RA.fx / Interlaced.fx — horizontal chroma bleed + subtle RF noise & interlace)
    if (vhs_rf > 0.001) {
        float v = saturate(vhs_rf);
        float bleedPx = (2.5 + v * 5.0) * px.x;
        float3 cL = srcTex.SampleLevel(linSamp, saturate(uv - float2(bleedPx, 0.0)), 0).rgb;
        float3 cR = srcTex.SampleLevel(linSamp, saturate(uv + float2(bleedPx, 0.0)), 0).rgb;
        float yCur = dot(col, float3(0.299, 0.587, 0.114));
        float3 chromaAvg = (cL + cR) * 0.5;
        float yAvg = dot(chromaAvg, float3(0.299, 0.587, 0.114));
        float3 rfCol = saturate(float3(yCur, yCur, yCur) + (chromaAvg - float3(yAvg, yAvg, yAvg)) * 1.15);
        // Subtle 480i/576i broadcast interlace & analog tape noise
        float interlace = (fmod(floor(uv.y * resolution.y * 0.5), 2.0) < 1.0) ? 1.0 : (1.0 - v * 0.10);
        float rfNoise = (Hash12(float2(uv.x * 420.0, floor(uv.y * 240.0) + frac(time_sec * 30.0) * 50.0)) - 0.5) * (v * 0.07);
        col = saturate(lerp(col, rfCol * interlace + rfNoise, v * 0.85));
    }

    // Real WEC/IMSA Broadcast CMOS Sensor Look (4:2:2 chroma softness + matte charcoal toe + smooth broadcast knee)
    if (broadcast_sensor > 0.001) {
        float bs = saturate(broadcast_sensor);
        // 1. Subtle 4:2:2 horizontal chroma softening (keeps luminance 100% razor-sharp!)
        float3 cL = srcTex.SampleLevel(linSamp, saturate(uv - float2(px.x * 1.5, 0.0)), 0).rgb;
        float3 cR = srcTex.SampleLevel(linSamp, saturate(uv + float2(px.x * 1.5, 0.0)), 0).rgb;
        float3 avgNb = (cL + cR) * 0.5;
        float curY = dot(col, float3(0.2126, 0.7152, 0.0722));
        float nbY  = dot(avgNb, float3(0.2126, 0.7152, 0.0722));
        float3 softChroma = saturate(float3(curY, curY, curY) + (avgNb - float3(nbY, nbY, nbY)));
        col = lerp(col, softChroma, bs * 0.24);
        // 2. Matte charcoal black toe (prevents crushed CG #000000 in carbon cockpits)
        float toe = 0.016 * bs * (1.0 - smoothstep(0.0, 0.24, curY));
        col = saturate(col + toe);
        // 3. Broadcast CMOS soft highlight knee (silky bright sky/kerb compression without white-out)
        float hiKnee = smoothstep(0.78, 1.0, curY);
        col = lerp(col, col * float3(0.985, 0.99, 1.0), hiKnee * bs * 0.35);
    }

    // 10-Bit Blue-Noise Debanding (eliminates 8-bit sky/sunset/night gradient banding)
    if (deband > 0.001) {
        float n1 = Hash12(uv * resolution + float2(11.3, 27.9));
        float n2 = Hash12(uv * resolution + float2(53.1, 7.4));
        // Triangular PDF dither (zero mean, visually invisible)
        float tri = (n1 + n2 - 1.0);
        col = saturate(col + tri * (deband * (1.5 / 255.0)));
    }

    return float4(saturate(col), 1.0);
}
"#;

    #[link(name = "winmm")]
    extern "system" {
        fn timeBeginPeriod(u_period: u32) -> u32;
        fn timeEndPeriod(u_period: u32) -> u32;
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct FgCBuffer {
        inv_res: [f32; 2],
        t: f32,
        max_disp: f32,
    }

    /// Native DX11 GPU Optical Flow & Bidirectional Occlusion-Aware Frame Generation (MDT-FG 2x/3x/4x)
    const FG_SHADER_HLSL: &str = r#"
cbuffer FgParams : register(b0) {
    float2 invRes;
    float  t;
    float  maxDisp;
};

Texture2D tPrev : register(t0);
Texture2D tCurr : register(t1);
Texture2D tFlow : register(t2);
SamplerState sLin : register(s0);

struct PSIn {
    float4 pos : SV_POSITION;
    float2 uv  : TEXCOORD0;
};

float Luma(float3 c) { return dot(c, float3(0.299, 0.587, 0.114)); }

// Ultra-Fast 3-tap L-shaped Symmetric Color + Gradient cost (6 taps total -> 17x faster on 1/8 res!)
float BlockCostSym(float2 uv, float2 d, float2 s) {
    float2 u0 = uv - d * 0.5;
    float2 u1 = uv + d * 0.5;
    float3 aC = tPrev.SampleLevel(sLin, u0, 0).rgb;
    float3 bC = tCurr.SampleLevel(sLin, u1, 0).rgb;
    float3 aR = tPrev.SampleLevel(sLin, u0 + float2(s.x, 0), 0).rgb;
    float3 bR = tCurr.SampleLevel(sLin, u1 + float2(s.x, 0), 0).rgb;
    float3 aD = tPrev.SampleLevel(sLin, u0 + float2(0, s.y), 0).rgb;
    float3 bD = tCurr.SampleLevel(sLin, u1 + float2(0, s.y), 0).rgb;

    float3 sumDiff = abs(aC - bC) * 2.0 + abs(aR - bR) + abs(aD - bD);
    float cost = sumDiff.r + sumDiff.g + sumDiff.b;

    float gAx = Luma(aR) - Luma(aC);
    float gAy = Luma(aD) - Luma(aC);
    float gBx = Luma(bR) - Luma(bC);
    float gBy = Luma(bD) - Luma(bC);
    cost += (abs(gAx - gBx) + abs(gAy - gBy)) * 2.5;
    return cost;
}

// Pass 1 (W/8 x H/8, RGBA16F): Ultra-Fast 5-Level Diamond Search Symmetric Optical Flow (~0.12 ms!)
float4 PSFgFlow(PSIn i) : SV_TARGET {
    float2 uv = i.uv;

    float3 pC = tPrev.SampleLevel(sLin, uv, 0).rgb;
    float3 cC = tCurr.SampleLevel(sLin, uv, 0).rgb;
    if (length(cC - pC) < 0.018) return float4(0.0, 0.0, 0.0, 1.0);

    float2 sCoarse = invRes * 8.0;
    float2 sFine = invRes * 3.5;

    float c0Coarse = BlockCostSym(uv, float2(0.0, 0.0), sCoarse);
    float c0Fine = BlockCostSym(uv, float2(0.0, 0.0), sFine);
    if (c0Fine < 0.05 || c0Coarse > 3.2) return float4(0.0, 0.0, 0.0, 1.0);

    static const float2 dirs[4] = {
        float2( 1, 0), float2(-1, 0), float2(0,  1), float2(0, -1)
    };
    static const float2 diags[4] = {
        float2( 1, 1), float2(-1, 1), float2(1, -1), float2(-1,-1)
    };

    float2 best = float2(0.0, 0.0);
    float bestCoarse = c0Coarse * 0.88;
    float2 step = invRes * maxDisp;
    [loop]
    for (int lvl = 0; lvl < 3; lvl++) {
        [loop]
        for (int k = 0; k < 4; k++) {
            float2 cand = best + dirs[k] * step;
            float cost = BlockCostSym(uv, cand, sCoarse);
            if (cost < bestCoarse) { bestCoarse = cost; best = cand; }
        }
        [loop]
        for (int d = 0; d < 4; d++) {
            float2 cand = best + diags[d] * step;
            float cost = BlockCostSym(uv, cand, sCoarse);
            if (cost < bestCoarse) { bestCoarse = cost; best = cand; }
        }
        step *= 0.5;
    }

    float bestCost = BlockCostSym(uv, best, sFine);
    if (c0Fine * 0.88 <= bestCost) {
        best = float2(0.0, 0.0);
        bestCost = c0Fine * 0.88;
    }
    [loop]
    for (int lvl2 = 0; lvl2 < 3; lvl2++) {
        [loop]
        for (int k2 = 0; k2 < 4; k2++) {
            float2 cand = best + dirs[k2] * step;
            float cost = BlockCostSym(uv, cand, sFine);
            if (cost < bestCost) { bestCost = cost; best = cand; }
        }
        step *= 0.5;
    }

    float2 subStep = invRes * 1.5;
    float cL = BlockCostSym(uv, best - float2(subStep.x, 0.0), sFine);
    float cR = BlockCostSym(uv, best + float2(subStep.x, 0.0), sFine);
    float cU = BlockCostSym(uv, best - float2(0.0, subStep.y), sFine);
    float cD = BlockCostSym(uv, best + float2(0.0, subStep.y), sFine);
    float denomX = max(cL + cR - 2.0 * bestCost, 0.002);
    float denomY = max(cU + cD - 2.0 * bestCost, 0.002);
    best += float2(
        clamp(0.5 * (cL - cR) / denomX, -0.5, 0.5),
        clamp(0.5 * (cU - cD) / denomY, -0.5, 0.5)
    ) * subStep;

    float improvement = saturate((c0Fine - bestCost) / max(c0Fine, 0.001));
    float conf = smoothstep(0.14, 0.45, improvement) * (1.0 - smoothstep(0.45, 1.35, bestCost));
    if (conf < 0.03) best = float2(0.0, 0.0);

    return float4(best, conf, 1.0);
}

// Pass 2 (W/8 x H/8, RGBA16F): Static-Aware 3x3 Joint Bilateral + Asphalt Flow Propagation (~0.03 ms!)
float4 PSFgSmooth(PSIn i) : SV_TARGET {
    float2 s = invRes * 10.0;
    float3 prevC = tPrev.SampleLevel(sLin, i.uv, 0).rgb;
    float3 colC = tCurr.SampleLevel(sLin, i.uv, 0).rgb;
    if (length(colC - prevC) < 0.015) return float4(0.0, 0.0, 0.0, 1.0);

    float3 ctr = tFlow.SampleLevel(sLin, i.uv, 0).rgb;
    float2 sumV = float2(0.0, 0.0);
    float sumConf = 0.0;
    float wSum = 0.0;
    [unroll]
    for (int y = -1; y <= 1; y++) {
        [unroll]
        for (int x = -1; x <= 1; x++) {
            float2 nuv = i.uv + float2((float)x, (float)y) * s;
            float3 nb = tFlow.SampleLevel(sLin, nuv, 0).rgb;
            float3 colN = tCurr.SampleLevel(sLin, nuv, 0).rgb;
            float dCol = length(colC - colN);
            float w = exp(-dCol * 12.0) * (0.02 + nb.b * nb.b);
            sumV += nb.rg * w;
            sumConf += nb.b * w;
            wSum += w;
        }
    }
    float2 outV = (wSum > 0.0001) ? (sumV / wSum) : ctr.rg;
    float outC = (wSum > 0.0001) ? saturate(max(ctr.b, sumConf / wSum)) : ctr.b;
    return float4(outV, outC, 1.0);
}

// Pass 3 (Full W x H): Fast 5-tap True-165Hz Bidirectional Interpolation (~0.15 ms!)
float4 PSFgInterp(PSIn i) : SV_TARGET {
    float2 uv = i.uv;
    float3 rawPrev = tPrev.SampleLevel(sLin, uv, 0).rgb;
    float3 rawCurr = tCurr.SampleLevel(sLin, uv, 0).rgb;
    float rawDiff = length(rawCurr - rawPrev);

    float staticProtect = smoothstep(0.012, 0.038, rawDiff);
    if (staticProtect < 0.001) return float4(rawCurr, 1.0);

    float3 fData = tFlow.SampleLevel(sLin, uv, 0).rgb;
    float2 flow = fData.rg;
    float conf = fData.b;

    float2 uv0 = saturate(uv - flow * t);
    float2 uv1 = saturate(uv + flow * (1.0 - t));
    float3 c0 = tPrev.SampleLevel(sLin, uv0, 0).rgb;
    float3 c1 = tCurr.SampleLevel(sLin, uv1, 0).rgb;

    float3 diff = abs(c0 - c1);
    float mismatch = (diff.r + diff.g + diff.b) * 0.3333;
    float agree = 1.0 - smoothstep(0.035, 0.115, mismatch);

    float3 biInterp = lerp(c0, c1, t);
    float sceneCut = smoothstep(0.55, 0.90, rawDiff) * (1.0 - agree);
    float3 safeFallback = lerp(lerp(rawPrev, rawCurr, t), rawCurr, sceneCut);

    float speedPx = length(flow / max(invRes, float2(1e-5, 1e-5)));
    float motionMask = staticProtect * smoothstep(0.4, 1.5, speedPx) * smoothstep(0.06, 0.24, conf) * agree;

    float3 baseCol = lerp(rawCurr, safeFallback, staticProtect * (1.0 - sceneCut) * 0.45);
    float3 outCol = lerp(baseCol, biInterp, motionMask);
    return float4(saturate(outCol), 1.0);
}
"#;

    fn compile_fg_shader(entry: PCSTR, target: PCSTR) -> Result<Vec<u8>, String> {
        unsafe {
            let mut blob = None;
            let mut err_blob = None;
            let res = D3DCompile(
                FG_SHADER_HLSL.as_ptr() as *const c_void,
                FG_SHADER_HLSL.len(),
                None,
                None,
                None,
                entry,
                target,
                0,
                0,
                &mut blob,
                Some(&mut err_blob),
            );
            if let Err(e) = res {
                let msg = err_blob
                    .map(|b| {
                        let ptr = b.GetBufferPointer() as *const u8;
                        let len = b.GetBufferSize();
                        String::from_utf8_lossy(std::slice::from_raw_parts(ptr, len)).into_owned()
                    })
                    .unwrap_or_else(|| format!("{e}"));
                return Err(format!("FG HLSL ({entry:?}): {msg}"));
            }
            let b = blob.ok_or_else(|| "FG D3DCompile blob nulo".to_string())?;
            let ptr = b.GetBufferPointer() as *const u8;
            let len = b.GetBufferSize();
            Ok(std::slice::from_raw_parts(ptr, len).to_vec())
        }
    }

    unsafe extern "system" fn fx_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    fn set_window_capture_excluded(hwnd_raw: isize, exclude: bool) {
        if hwnd_raw == 0 {
            return;
        }
        unsafe {
            let hwnd = HWND(hwnd_raw as *mut c_void);
            let affinity = if exclude { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };
            let _ = SetWindowDisplayAffinity(hwnd, affinity);
        }
    }

    fn create_fx_window(width: i32, height: i32, x: i32, y: i32, exclude_from_capture: bool) -> Result<HWND, String> {
        unsafe {
            let hinst = GetModuleHandleW(None).map_err(|e| format!("GetModuleHandleW: {e}"))?;
            let class_name = w!("MDT_HUD_FX_D3D11_WND");
            let wc = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(fx_wnd_proc),
                hInstance: hinst.into(),
                lpszClassName: class_name,
                ..Default::default()
            };
            let _ = RegisterClassExW(&wc);

            let ex_style = WS_EX_TOPMOST
                | WS_EX_TRANSPARENT
                | WS_EX_LAYERED
                | WS_EX_TOOLWINDOW
                | WS_EX_NOACTIVATE;
            let hwnd = CreateWindowExW(
                ex_style,
                class_name,
                w!("MDT-FX Native GPU"),
                WS_POPUP,
                x,
                y,
                width,
                height,
                None,
                None,
                Some(hinst.into()),
                None,
            )
            .map_err(|e| format!("CreateWindowExW: {e}"))?;

            let _ = SetLayeredWindowAttributes(hwnd, windows::Win32::Foundation::COLORREF(0), 255, LWA_ALPHA);
            if exclude_from_capture {
                let _ = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
            }
            Ok(hwnd)
        }
    }

    fn compile_shader(entry: PCSTR, target: PCSTR) -> Result<Vec<u8>, String> {
        unsafe {
            let mut blob = None;
            let mut err_blob = None;
            let res = D3DCompile(
                FX_SHADER_HLSL.as_ptr() as *const c_void,
                FX_SHADER_HLSL.len(),
                None,
                None,
                None,
                entry,
                target,
                0,
                0,
                &mut blob,
                Some(&mut err_blob),
            );
            if let Err(e) = res {
                let msg = err_blob
                    .map(|b| {
                        let slice = std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize());
                        String::from_utf8_lossy(slice).to_string()
                    })
                    .unwrap_or_else(|| e.to_string());
                return Err(format!("Error compilando shader HLSL: {msg}"));
            }
            let b = blob.ok_or_else(|| "Blob HLSL vacío".to_string())?;
            let slice = std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize());
            Ok(slice.to_vec())
        }
    }

    fn upload_3d_lut(
        device: &ID3D11Device,
        lut: &ParsedCubeLut,
    ) -> Result<ID3D11ShaderResourceView, String> {
        unsafe {
            let desc = D3D11_TEXTURE3D_DESC {
                Width: lut.size,
                Height: lut.size,
                Depth: lut.size,
                MipLevels: 1,
                Format: DXGI_FORMAT_R32G32B32A32_FLOAT,
                Usage: D3D11_USAGE_IMMUTABLE,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                CPUAccessFlags: 0,
                MiscFlags: 0,
            };
            let row_pitch = lut.size * 16;
            let slice_pitch = row_pitch * lut.size;
            let init = D3D11_SUBRESOURCE_DATA {
                pSysMem: lut.data.as_ptr() as *const c_void,
                SysMemPitch: row_pitch,
                SysMemSlicePitch: slice_pitch,
            };
            let mut tex: Option<ID3D11Texture3D> = None;
            device
                .CreateTexture3D(&desc, Some(&init), Some(&mut tex))
                .map_err(|e| format!("CreateTexture3D LUT: {e}"))?;
            let tex = tex.ok_or_else(|| "Texture3D LUT vacía".to_string())?;
            let mut srv: Option<ID3D11ShaderResourceView> = None;
            device
                .CreateShaderResourceView(&tex, None, Some(&mut srv))
                .map_err(|e| format!("CreateSRV LUT: {e}"))?;
            srv.ok_or_else(|| "SRV LUT vacío".to_string())
        }
    }

    fn place_below_overlay(fx_hwnd: HWND, overlay_hwnd_raw: isize, rect: &RECT) {
        unsafe {
            let insert_after = if overlay_hwnd_raw != 0 {
                HWND(overlay_hwnd_raw as *mut c_void)
            } else {
                HWND_TOPMOST
            };
            let _ = SetWindowPos(
                fx_hwnd,
                Some(insert_after),
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }

    /// Dynamically punches a pixel-exact rectangular cutout in the D3D11 FX window
    /// whenever the MDT-HUD Companion app is in the foreground on the same monitor,
    /// so sliders and previews stay 100% crisp & unaffected while LMU renders live FX around it.
    fn sync_companion_cutout(
        fx_hwnd: HWND,
        fx_rect: &RECT,
        comp_hwnd_raw: isize,
        last_cutout: &mut Option<[i32; 4]>,
    ) {
        let mut desired: Option<[i32; 4]> = None;
        if comp_hwnd_raw != 0 {
            unsafe {
                let comp_hwnd = HWND(comp_hwnd_raw as *mut c_void);
                if IsWindowVisible(comp_hwnd).as_bool() && !IsIconic(comp_hwnd).as_bool() {
                    let fg = GetForegroundWindow();
                    let mut fg_pid = 0u32;
                    if !fg.0.is_null() {
                        GetWindowThreadProcessId(fg, Some(&mut fg_pid));
                    }
                    let my_pid = std::process::id();
                    if fg == comp_hwnd || fg_pid == my_pid {
                        let mut cr = RECT::default();
                        if GetWindowRect(comp_hwnd, &mut cr).is_ok() {
                            let w = fx_rect.right - fx_rect.left;
                            let h = fx_rect.bottom - fx_rect.top;
                            let x1 = (cr.left - fx_rect.left).max(0);
                            let y1 = (cr.top - fx_rect.top).max(0);
                            let x2 = (cr.right - fx_rect.left).min(w);
                            let y2 = (cr.bottom - fx_rect.top).min(h);
                            if x2 > x1 && y2 > y1 {
                                desired = Some([x1, y1, x2, y2]);
                            }
                        }
                    }
                }
            }
        }

        if desired != *last_cutout {
            *last_cutout = desired;
            unsafe {
                if let Some([x1, y1, x2, y2]) = desired {
                    let w = fx_rect.right - fx_rect.left;
                    let h = fx_rect.bottom - fx_rect.top;
                    let full = CreateRectRgn(0, 0, w, h);
                    let hole = CreateRectRgn(x1, y1, x2, y2);
                    let _ = CombineRgn(Some(full), Some(full), Some(hole), RGN_DIFF);
                    let _ = DeleteObject(hole.into());
                    // Windows takes ownership of `full` when SetWindowRgn succeeds
                    if SetWindowRgn(fx_hwnd, Some(full), false) == 0 {
                        let _ = DeleteObject(full.into());
                    }
                } else {
                    let _ = SetWindowRgn(fx_hwnd, None, false);
                }
            }
        }
    }

    fn detect_primary_refresh_hz() -> f32 {
        use windows::Win32::Graphics::Gdi::{EnumDisplaySettingsW, DEVMODEW, ENUM_CURRENT_SETTINGS};
        unsafe {
            let mut dm = DEVMODEW {
                dmSize: std::mem::size_of::<DEVMODEW>() as u16,
                ..Default::default()
            };
            if EnumDisplaySettingsW(None, ENUM_CURRENT_SETTINGS, &mut dm).as_bool() && dm.dmDisplayFrequency >= 48 {
                (dm.dmDisplayFrequency as f32).clamp(60.0, 360.0)
            } else {
                144.0
            }
        }
    }

    struct ActivePipeline {
        hwnd: HWND,
        rect: RECT,
        monitor_hz: f32,
        adapter: IDXGIAdapter,
        device: ID3D11Device,
        ctx: ID3D11DeviceContext,
        swapchain: IDXGISwapChain1,
        backbuf: ID3D11Texture2D,
        rtv: ID3D11RenderTargetView,
        // Exactly one of these is Some: WGC window capture (preferred) or Desktop Duplication of output 0.
        dupl: Option<IDXGIOutputDuplication>,
        wgc: Option<crate::wgc_capture::win::WgcCapture>,
        copy_tex: ID3D11Texture2D,
        copy_srv: ID3D11ShaderResourceView,
        // #10 Temporal history texture (previous desktop frame for motion blur)
        prev_tex: ID3D11Texture2D,
        prev_srv: ID3D11ShaderResourceView,
        has_prev_frame: bool,
        // RealLongExposure / Camera Shutter ping-pong accumulation buffers
        accum_rt: [ID3D11RenderTargetView; 2],
        accum_srv: [ID3D11ShaderResourceView; 2],
        accum_idx: usize,
        has_accum: bool,
        ps_accum: ID3D11PixelShader,
        // #1 Multi-pass Dual-Kawase Bloom pyramid (half-res + quarter-res)
        bloom_rt1: ID3D11RenderTargetView,
        bloom_srv1: ID3D11ShaderResourceView,
        bloom_rt2: ID3D11RenderTargetView,
        bloom_srv2: ID3D11ShaderResourceView,
        ps_bloom_extract: ID3D11PixelShader,
        ps_bloom_blur: ID3D11PixelShader,
        // Lumen-Style Multi-Scale GI Radiance Pyramid (W/8 + W/32)
        rad_rt1: ID3D11RenderTargetView,
        rad_srv1: ID3D11ShaderResourceView,
        rad_rt2: ID3D11RenderTargetView,
        rad_srv2: ID3D11ShaderResourceView,
        ps_rad_down: ID3D11PixelShader,
        ps_rad_wide: ID3D11PixelShader,
        vs: ID3D11VertexShader,
        ps: ID3D11PixelShader,
        sampler: ID3D11SamplerState,
        cbuffer: ID3D11Buffer,
        lut_srv: Option<ID3D11ShaderResourceView>,
        lut_ver: u64,
        // Tiny 1x1 staging texel sampler for flicker-free temporally-smoothed Auto-Exposure
        meter_staging: ID3D11Texture2D,
        meter_pending: bool,
        allow_tearing: bool,
        // MDT-FG (Native DX11 GPU Optical Flow 2x/3x/4x Frame Generation)
        fg_prev_tex: ID3D11Texture2D,
        fg_prev_srv: ID3D11ShaderResourceView,
        fg_curr_tex: ID3D11Texture2D,
        fg_curr_srv: ID3D11ShaderResourceView,
        fg_has_prev: bool,
        fg_flow_rt1: ID3D11RenderTargetView,
        fg_flow_srv1: ID3D11ShaderResourceView,
        fg_flow_rt2: ID3D11RenderTargetView,
        fg_flow_srv2: ID3D11ShaderResourceView,
        ps_fg_flow: ID3D11PixelShader,
        ps_fg_smooth: ID3D11PixelShader,
        ps_fg_interp: ID3D11PixelShader,
        fg_cbuffer: ID3D11Buffer,
        // Out-of-process zero-copy VRAM MDT-FG worker
        worker_mode: bool,
        fg_worker: Option<crate::fg_worker::win::FgWorkerHost>,
        // Last applied companion cutout region in local FX window coordinates
        last_cutout: Option<[i32; 4]>,
        // Exact crop offset inside DXGI Desktop Duplication texture for Le Mans Ultimate.exe client RECT
        crop_x: u32,
        crop_y: u32,
        is_full_desktop: bool,
        // LMU window + client RECT this pipeline was built for (None = whole monitor)
        target_rect: Option<RECT>,
        target_hwnd: Option<HWND>,
        // Per-stage GPU timestamps (only with MDT_FX_TIMING=1)
        gpu_timer: Option<crate::stage_timing::win::GpuStageTimer>,
        // Training-data capture (only with MDT_DATASET_DIR)
        dataset: Option<crate::dataset_capture::win::DatasetCapture>,
        // Realismo IA network (created on first use, rebuilt when quality changes)
        realism: Option<crate::realism_fx::win::RealismNet>,
        // Combined mode (v1 + v2): the v1 network, used for its texture only
        realism_tex: Option<crate::realism_fx::win::RealismNet>,
    }

    /// Closes a measured real frame: GPU queries, CPU sample and the 500 ms report in `status`.
    #[allow(clippy::too_many_arguments)]
    fn finish_timed_frame(
        gpu_timer: &mut Option<crate::stage_timing::win::GpuStageTimer>,
        ctx: &ID3D11DeviceContext,
        stats: &mut Option<crate::stage_timing::StageStats>,
        report_at: &mut Instant,
        status: &Arc<Mutex<NativeFxStatus>>,
        backend: &str,
        rect: &RECT,
        acquire_wait_ms: f64,
        capture_latency_ms: f64,
        present_ms: f64,
    ) {
        if let Some(t) = gpu_timer.as_mut() {
            t.end(ctx, true);
        }
        let Some(s) = stats.as_mut() else { return };
        let w = (rect.right - rect.left).max(0) as u32;
        let h = (rect.bottom - rect.top).max(0) as u32;
        s.add_cpu(backend, w, h, acquire_wait_ms, capture_latency_ms, present_ms);
        if report_at.elapsed() >= Duration::from_millis(500) {
            *report_at = Instant::now();
            let r = s.take_report(backend, w, h);
            if let Ok(mut st) = status.lock() {
                st.timing = Some(r);
            }
        }
    }

    /// Whether the (always-on-top) FX window may stay visible: false while another application is
    /// in front and overlaps the game, so Explorer, a browser, etc. are not hidden behind the FX.
    /// LMU itself, every MDT-HUD window (Companion, overlay, FX editor) and apps on another
    /// monitor keep it visible.
    fn fx_focus_ok(fx: HWND, rect: &RECT, lmu: Option<HWND>) -> bool {
        unsafe {
            let fg = GetForegroundWindow();
            if fg.0.is_null() || fg == fx || Some(fg) == lmu || is_lmu_hwnd(fg) {
                return true;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(fg, Some(&mut pid));
            if pid == windows::Win32::System::Threading::GetCurrentProcessId() || same_exe_as_us(pid) {
                return true;
            }
            let mut r = RECT::default();
            if GetWindowRect(fg, &mut r).is_err() {
                return true;
            }
            let ix = r.right.min(rect.right) - r.left.max(rect.left);
            let iy = r.bottom.min(rect.bottom) - r.top.max(rect.top);
            ix <= 0 || iy <= 0
        }
    }

    /// True when `pid` runs our own executable (the out-of-process mdt-fg-worker presenter).
    fn same_exe_as_us(pid: u32) -> bool {
        use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
        let Ok(me) = std::env::current_exe() else { return false };
        unsafe {
            let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
            let _ = windows::Win32::Foundation::CloseHandle(h);
            ok && std::path::PathBuf::from(String::from_utf16_lossy(&buf[..len as usize])) == me
        }
    }

    /// Read-only Win32 helper (0% EAC risk): locates `Le Mans Ultimate.exe`'s visible window,
    /// returns its exact screen-space client `RECT` and whether LMU (or MDT-HUD's own UI) is focused.
    fn is_lmu_hwnd(hwnd: HWND) -> bool {
        unsafe {
            if !IsWindow(Some(hwnd)).as_bool() || !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
                return false;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == 0 {
                return false;
            }
            let Ok(proc_h) = windows::Win32::System::Threading::OpenProcess(
                windows::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION,
                false,
                pid,
            ) else {
                return false;
            };
            let mut buf = [0u16; 260];
            let mut len = buf.len() as u32;
            let ok = windows::Win32::System::Threading::QueryFullProcessImageNameW(
                proc_h,
                windows::Win32::System::Threading::PROCESS_NAME_WIN32,
                windows::core::PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .is_ok();
            let _ = windows::Win32::Foundation::CloseHandle(proc_h);
            if !ok || len == 0 {
                return false;
            }
            let path = String::from_utf16_lossy(&buf[..len as usize]).to_ascii_lowercase();
            path.ends_with("\\le mans ultimate.exe")
        }
    }

    fn get_client_screen_rect(hwnd: HWND) -> Option<RECT> {
        unsafe {
            let mut cr = RECT::default();
            if GetClientRect(hwnd, &mut cr).is_err() {
                return None;
            }
            let w = cr.right - cr.left;
            let h = cr.bottom - cr.top;
            if w < 320 || h < 200 {
                return None;
            }
            let mut tl = windows::Win32::Foundation::POINT { x: cr.left, y: cr.top };
            let mut br = windows::Win32::Foundation::POINT { x: cr.right, y: cr.bottom };
            if !windows::Win32::Graphics::Gdi::ClientToScreen(hwnd, &mut tl).as_bool()
                || !windows::Win32::Graphics::Gdi::ClientToScreen(hwnd, &mut br).as_bool()
            {
                return None;
            }
            Some(RECT { left: tl.x, top: tl.y, right: br.x, bottom: br.y })
        }
    }

    fn query_lmu_window(comp_hwnd: isize, ov_hwnd: isize, cached: &mut Option<HWND>) -> Option<(RECT, bool)> {
        unsafe {
            let fg = GetForegroundWindow();
            if is_lmu_hwnd(fg) {
                // Same minimum as the EnumWindows path: skips LMU's small launcher/loading windows.
                if let Some(r) = get_client_screen_rect(fg) {
                    if (r.right - r.left) >= 640 && (r.bottom - r.top) >= 360 {
                        *cached = Some(fg);
                        return Some((r, true));
                    }
                }
            }
            if let Some(h) = *cached {
                if !is_lmu_hwnd(h) {
                    *cached = None;
                }
            }
            if cached.is_none() {
                unsafe extern "system" fn enum_cb(hwnd: HWND, lp: LPARAM) -> windows::core::BOOL {
                    if is_lmu_hwnd(hwnd) {
                        if let Some(r) = get_client_screen_rect(hwnd) {
                            if (r.right - r.left) >= 640 && (r.bottom - r.top) >= 360 {
                                let out = lp.0 as *mut Option<HWND>;
                                *out = Some(hwnd);
                                return false.into();
                            }
                        }
                    }
                    true.into()
                }
                let mut found: Option<HWND> = None;
                let _ = EnumWindows(Some(enum_cb), LPARAM(&mut found as *mut Option<HWND> as isize));
                *cached = found;
            }
            let lmu_h = (*cached)?;
            let rect = get_client_screen_rect(lmu_h)?;
            // Keep active while user adjusts FX Studio / Overlay on top of visible LMU!
            let is_our_ui = (comp_hwnd != 0 && fg == HWND(comp_hwnd as *mut c_void))
                || (ov_hwnd != 0 && fg == HWND(ov_hwnd as *mut c_void));
            Some((rect, is_our_ui))
        }
    }

    impl ActivePipeline {
        fn create(
            overlay_hwnd_raw: isize,
            companion_hwnd_raw: isize,
            worker_mode: bool,
            fg_mult: u8,
            latency_boost: bool,
            target: Option<(HWND, RECT)>,
            recording_capture: bool,
        ) -> Result<Self, String> {
            unsafe {
                let target_rect = target.map(|(_, r)| r);
                // Never SINGLETHREADED: WGC's free-threaded frame pool touches the device from its own
                // threads, and which capture we use is only known once we see LMU's monitor below.
                let dev_flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
                let mut device: Option<ID3D11Device> = None;
                let mut ctx: Option<ID3D11DeviceContext> = None;
                D3D11CreateDevice(
                    None,
                    D3D_DRIVER_TYPE_HARDWARE,
                    windows::Win32::Foundation::HMODULE::default(),
                    dev_flags,
                    None,
                    D3D11_SDK_VERSION,
                    Some(&mut device),
                    None,
                    Some(&mut ctx),
                )
                .map_err(|e| format!("D3D11CreateDevice: {e}"))?;
                let device = device.ok_or_else(|| "ID3D11Device nulo".to_string())?;
                let ctx = ctx.ok_or_else(|| "ID3D11DeviceContext nulo".to_string())?;

                let dxgi_dev: IDXGIDevice = device.cast().map_err(|e| format!("IDXGIDevice: {e}"))?;
                // Maximum WDDM GPU priority (+7) only for frame generation / super resolution, which
                // must hit every refresh. Plain FX keep the default (0): +7 lets our full-screen copy
                // preempt LMU's own rendering and costs the game its 1 % lows.
                let _ = dxgi_dev.SetGPUThreadPriority(if worker_mode { 7 } else { 0 });
                if let Ok(dxgi_dev1) = dxgi_dev.cast::<IDXGIDevice1>() {
                    let _ = dxgi_dev1.SetMaximumFrameLatency(1);
                }
                let adapter: IDXGIAdapter = dxgi_dev.GetAdapter().map_err(|e| format!("GetAdapter: {e}"))?;
                let output: IDXGIOutput = adapter.EnumOutputs(0).map_err(|e| format!("EnumOutputs(0): {e}"))?;
                let out_desc = output.GetDesc().map_err(|e| format!("Output GetDesc: {e}"))?;
                let desk = out_desc.DesktopCoordinates;

                // Capture choice (measured 2026-12-13, RX 9070 XT, 3440x1440 @ 165 Hz):
                // - DXGI Desktop Duplication (default): FX GPU 1.4 ms/frame against 6.1 ms with WGC,
                //   and a much steadier output. It only sees output 0 and needs our windows excluded
                //   from capture, so the FX image and the HUD do not show in recordings/streams.
                // - Windows.Graphics.Capture: "compatible with recording" option, LMU on another
                //   monitor, or duplication refused (another app duplicating, secure desktop...).
                // MDT_FX_CAPTURE=dxgi|wgc forces one of them (measurements).
                let wgc_possible = target.is_some() && crate::wgc_capture::win::is_supported();
                let lmu_on_output0 = target_rect.map_or(true, |tr| {
                    let iw = (tr.right.min(desk.right) - tr.left.max(desk.left)).max(0) as i64;
                    let ih = (tr.bottom.min(desk.bottom) - tr.top.max(desk.top)).max(0) as i64;
                    let area = ((tr.right - tr.left).max(1) as i64) * ((tr.bottom - tr.top).max(1) as i64);
                    iw * ih * 10 >= area * 9
                });
                // Frame generation / super resolution (worker_mode) always use WGC: it delivers a
                // frame only when LMU presents one, the exact real-frame cadence XeSS-FG / AMF /
                // FSR interpolate from. Desktop Duplication reports a new frame on any desktop
                // update (the worker's own generated presents included), which fed repeated
                // frames and an uneven base rate to the interpolators.
                let prefer_dupl = match std::env::var("MDT_FX_CAPTURE").ok().map(|v| v.to_ascii_lowercase()).as_deref() {
                    Some("dxgi") => true,
                    Some("wgc") => !wgc_possible,
                    _ => !wgc_possible || (!worker_mode && !recording_capture && lmu_on_output0),
                };
                let try_dupl = |device: &ID3D11Device| -> Result<IDXGIOutputDuplication, String> {
                    let output1: IDXGIOutput1 = output.cast().map_err(|e| format!("IDXGIOutput1: {e}"))?;
                    output1.DuplicateOutput(device).map_err(|e| format!("DuplicateOutput (DXGI): {e}"))
                };
                let mut dupl: Option<IDXGIOutputDuplication> = None;
                if prefer_dupl {
                    match try_dupl(&device) {
                        Ok(d) => dupl = Some(d),
                        Err(e) if wgc_possible => eprintln!("[MDT-FX] {e}: uso Windows.Graphics.Capture"),
                        Err(e) => return Err(e),
                    }
                }
                let wgc = match target {
                    Some((lmu_hwnd, lmu_rect)) if dupl.is_none() && wgc_possible => {
                        if let Ok(mt) = ctx.cast::<ID3D11Multithread>() {
                            let _ = mt.SetMultithreadProtected(true);
                        }
                        match crate::wgc_capture::win::WgcCapture::new(&device, lmu_hwnd, &lmu_rect) {
                            Ok(c) => Some(c),
                            Err(e) => {
                                eprintln!("[MDT-FX] WGC no disponible, uso Desktop Duplication: {e}");
                                None
                            }
                        }
                    }
                    _ => None,
                };
                if wgc.is_none() && dupl.is_none() {
                    dupl = Some(try_dupl(&device)?);
                }

                let rect = match (wgc.is_some(), target_rect) {
                    // WGC: the full LMU client area, even when it spans several monitors.
                    (true, Some(tr)) => tr,
                    // Desktop Duplication only sees output 0: if LMU's window is (mostly) on another
                    // monitor, the clamped crop would be a sliver, so fall back to the whole monitor.
                    (false, Some(tr))
                        if tr.right.min(desk.right) - tr.left.max(desk.left) >= 320
                            && tr.bottom.min(desk.bottom) - tr.top.max(desk.top) >= 200 =>
                    {
                        let l = tr.left.max(desk.left).min(desk.right - 16);
                        let t = tr.top.max(desk.top).min(desk.bottom - 16);
                        let r = tr.right.min(desk.right).max(l + 16);
                        let b = tr.bottom.min(desk.bottom).max(t + 16);
                        RECT { left: l, top: t, right: r, bottom: b }
                    }
                    _ => desk,
                };
                let width = (rect.right - rect.left).max(16) as u32;
                let height = (rect.bottom - rect.top).max(16) as u32;
                let crop_x = (rect.left - desk.left).max(0) as u32;
                let crop_y = (rect.top - desk.top).max(0) as u32;
                let desk_w = (desk.right - desk.left).max(1) as u32;
                let desk_h = (desk.bottom - desk.top).max(1) as u32;
                let is_full_desktop = crop_x == 0 && crop_y == 0 && width == desk_w && height == desk_h;

                // WGC only sees LMU's window, so our window can stay visible to recorders/streams.
                let hwnd = create_fx_window(width as i32, height as i32, rect.left, rect.top, wgc.is_none())?;
                if worker_mode {
                    let _ = ShowWindow(hwnd, SW_HIDE);
                } else {
                    place_below_overlay(hwnd, overlay_hwnd_raw, &rect);
                }

                // Prefer CreateDXGIFactory1 so hooked DXGI layers (such as DLSSNR-AMD standalone)
                // cleanly intercept CreateSwapChainForHwnd on MDT-HUD's own external swapchain.
                let factory: IDXGIFactory2 = windows::Win32::Graphics::Dxgi::CreateDXGIFactory1()
                    .or_else(|_| adapter.GetParent())
                    .map_err(|e| format!("IDXGIFactory2: {e}"))?;
                let _ = factory.MakeWindowAssociation(hwnd, DXGI_MWA_NO_ALT_ENTER | DXGI_MWA_NO_WINDOW_CHANGES);

                let (swapchain, allow_tearing) = if worker_mode {
                    // Hidden staging swapchain: DXGI_SWAP_EFFECT_SEQUENTIAL preserves GetBuffer(0)
                    // after Present(0, 0) so we can zero-copy the DLSS-5-enhanced frame to mdt-fg-worker!
                    let seq_desc = DXGI_SWAP_CHAIN_DESC1 {
                        Width: width,
                        Height: height,
                        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                        Stereo: false.into(),
                        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                        BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT | DXGI_USAGE_SHADER_INPUT,
                        BufferCount: 1,
                        Scaling: DXGI_SCALING_STRETCH,
                        SwapEffect: DXGI_SWAP_EFFECT_SEQUENTIAL,
                        AlphaMode: DXGI_ALPHA_MODE_IGNORE,
                        Flags: 0,
                    };
                    let sc = factory
                        .CreateSwapChainForHwnd(&device, hwnd, &seq_desc, None, None)
                        .map_err(|e| format!("CreateSwapChainForHwnd(worker): {e}"))?;
                    (sc, false)
                } else {
                    let mut sc_desc = DXGI_SWAP_CHAIN_DESC1 {
                        Width: width,
                        Height: height,
                        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                        Stereo: false.into(),
                        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                        BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                        BufferCount: 3,
                        Scaling: DXGI_SCALING_STRETCH,
                        SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
                        AlphaMode: DXGI_ALPHA_MODE_IGNORE,
                        Flags: DXGI_SWAP_CHAIN_FLAG_ALLOW_TEARING.0 as u32,
                    };
                    match factory.CreateSwapChainForHwnd(&device, hwnd, &sc_desc, None, None) {
                        Ok(sc) => (sc, true),
                        Err(_) => {
                            sc_desc.Flags = 0;
                            let sc = factory
                                .CreateSwapChainForHwnd(&device, hwnd, &sc_desc, None, None)
                                .map_err(|e| format!("CreateSwapChainForHwnd: {e}"))?;
                            (sc, false)
                        }
                    }
                };

                let fg_worker = if worker_mode {
                    Some(crate::fg_worker::win::FgWorkerHost::spawn(
                        &device,
                        &rect,
                        fg_mult,
                        latency_boost,
                        overlay_hwnd_raw,
                        companion_hwnd_raw,
                        wgc.is_some(),
                    )?)
                } else {
                    None
                };

                let backbuf: ID3D11Texture2D = swapchain
                    .GetBuffer(0)
                    .map_err(|e| format!("SwapChain GetBuffer: {e}"))?;
                let mut rtv: Option<ID3D11RenderTargetView> = None;
                device
                    .CreateRenderTargetView(&backbuf, None, Some(&mut rtv))
                    .map_err(|e| format!("CreateRTV: {e}"))?;
                let rtv = rtv.ok_or_else(|| "RTV nulo".to_string())?;

                // GPU-only copy texture for acquired desktop frames
                let copy_desc = D3D11_TEXTURE2D_DESC {
                    Width: width,
                    Height: height,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_DEFAULT,
                    // RENDER_TARGET: the Realismo IA pass writes its result back into this frame.
                    BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0) as u32,
                    CPUAccessFlags: 0,
                    MiscFlags: 0,
                };
                let mut copy_tex: Option<ID3D11Texture2D> = None;
                device
                    .CreateTexture2D(&copy_desc, None, Some(&mut copy_tex))
                    .map_err(|e| format!("CreateTexture2D copy: {e}"))?;
                let copy_tex = copy_tex.ok_or_else(|| "copy_tex nulo".to_string())?;
                let mut copy_srv: Option<ID3D11ShaderResourceView> = None;
                device
                    .CreateShaderResourceView(&copy_tex, None, Some(&mut copy_srv))
                    .map_err(|e| format!("CreateSRV copy: {e}"))?;
                let copy_srv = copy_srv.ok_or_else(|| "copy_srv nulo".to_string())?;

                // #10 Temporal history texture (previous frame)
                let mut prev_tex: Option<ID3D11Texture2D> = None;
                device
                    .CreateTexture2D(&copy_desc, None, Some(&mut prev_tex))
                    .map_err(|e| format!("CreateTexture2D prev: {e}"))?;
                let prev_tex = prev_tex.ok_or_else(|| "prev_tex nulo".to_string())?;
                let mut prev_srv: Option<ID3D11ShaderResourceView> = None;
                device
                    .CreateShaderResourceView(&prev_tex, None, Some(&mut prev_srv))
                    .map_err(|e| format!("CreateSRV prev: {e}"))?;
                let prev_srv = prev_srv.ok_or_else(|| "prev_srv nulo".to_string())?;

                // #1 Dual-Kawase Pyramidal Bloom RTs (W/2 x H/2 and W/4 x H/4)
                let make_rt = |w: u32, h: u32| -> Result<(ID3D11RenderTargetView, ID3D11ShaderResourceView), String> {
                    let d = D3D11_TEXTURE2D_DESC {
                        Width: w.max(1),
                        Height: h.max(1),
                        MipLevels: 1,
                        ArraySize: 1,
                        Format: DXGI_FORMAT_R16G16B16A16_FLOAT,
                        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                        Usage: D3D11_USAGE_DEFAULT,
                        BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
                        CPUAccessFlags: 0,
                        MiscFlags: 0,
                    };
                    let mut t: Option<ID3D11Texture2D> = None;
                    device.CreateTexture2D(&d, None, Some(&mut t)).map_err(|e| format!("CreateRT tex: {e}"))?;
                    let t = t.ok_or_else(|| "RT tex nulo".to_string())?;
                    let mut r: Option<ID3D11RenderTargetView> = None;
                    device.CreateRenderTargetView(&t, None, Some(&mut r)).map_err(|e| format!("CreateRTV bloom: {e}"))?;
                    let mut s: Option<ID3D11ShaderResourceView> = None;
                    device.CreateShaderResourceView(&t, None, Some(&mut s)).map_err(|e| format!("CreateSRV bloom: {e}"))?;
                    Ok((r.unwrap(), s.unwrap()))
                };
                let (bloom_rt1, bloom_srv1) = make_rt(width / 2, height / 2)?;
                let (bloom_rt2, bloom_srv2) = make_rt(width / 4, height / 4)?;
                let (rad_rt1, rad_srv1) = make_rt(width / 8, height / 8)?;
                let (rad_rt2, rad_srv2) = make_rt(width / 32, height / 32)?;
                let (accum_rt0, accum_srv0) = make_rt(width, height)?;
                let (accum_rt1, accum_srv1) = make_rt(width, height)?;

                // Compile & create HLSL shaders
                let vs_bytes = compile_shader(s!("VSMain"), s!("vs_5_0"))?;
                let ps_bytes = compile_shader(s!("PSMain"), s!("ps_5_0"))?;
                let ps_be_bytes = compile_shader(s!("PSBloomExtract"), s!("ps_5_0"))?;
                let ps_bb_bytes = compile_shader(s!("PSBloomBlur"), s!("ps_5_0"))?;
                let ps_rd_bytes = compile_shader(s!("PSRadianceDown"), s!("ps_5_0"))?;
                let ps_rw_bytes = compile_shader(s!("PSRadianceWide"), s!("ps_5_0"))?;
                let ps_acc_bytes = compile_shader(s!("PSAccum"), s!("ps_5_0"))?;
                let mut vs: Option<ID3D11VertexShader> = None;
                device
                    .CreateVertexShader(&vs_bytes, None, Some(&mut vs))
                    .map_err(|e| format!("CreateVS: {e}"))?;
                let vs = vs.ok_or_else(|| "VS nulo".to_string())?;
                let mut ps: Option<ID3D11PixelShader> = None;
                device
                    .CreatePixelShader(&ps_bytes, None, Some(&mut ps))
                    .map_err(|e| format!("CreatePS: {e}"))?;
                let ps = ps.ok_or_else(|| "PS nulo".to_string())?;
                let mut ps_bloom_extract: Option<ID3D11PixelShader> = None;
                device
                    .CreatePixelShader(&ps_be_bytes, None, Some(&mut ps_bloom_extract))
                    .map_err(|e| format!("CreatePSBloomExtract: {e}"))?;
                let ps_bloom_extract = ps_bloom_extract.ok_or_else(|| "ps_bloom_extract nulo".to_string())?;
                let mut ps_bloom_blur: Option<ID3D11PixelShader> = None;
                device
                    .CreatePixelShader(&ps_bb_bytes, None, Some(&mut ps_bloom_blur))
                    .map_err(|e| format!("CreatePSBloomBlur: {e}"))?;
                let ps_bloom_blur = ps_bloom_blur.ok_or_else(|| "ps_bloom_blur nulo".to_string())?;
                let mut ps_rad_down: Option<ID3D11PixelShader> = None;
                device
                    .CreatePixelShader(&ps_rd_bytes, None, Some(&mut ps_rad_down))
                    .map_err(|e| format!("CreatePSRadDown: {e}"))?;
                let ps_rad_down = ps_rad_down.ok_or_else(|| "ps_rad_down nulo".to_string())?;
                let mut ps_rad_wide: Option<ID3D11PixelShader> = None;
                device
                    .CreatePixelShader(&ps_rw_bytes, None, Some(&mut ps_rad_wide))
                    .map_err(|e| format!("CreatePSRadWide: {e}"))?;
                let ps_rad_wide = ps_rad_wide.ok_or_else(|| "ps_rad_wide nulo".to_string())?;
                let mut ps_accum: Option<ID3D11PixelShader> = None;
                device
                    .CreatePixelShader(&ps_acc_bytes, None, Some(&mut ps_accum))
                    .map_err(|e| format!("CreatePSAccum: {e}"))?;
                let ps_accum = ps_accum.ok_or_else(|| "ps_accum nulo".to_string())?;

                let samp_desc = D3D11_SAMPLER_DESC {
                    Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
                    AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
                    AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
                    AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
                    ComparisonFunc: D3D11_COMPARISON_NEVER,
                    MinLOD: 0.0,
                    MaxLOD: D3D11_FLOAT32_MAX,
                    ..Default::default()
                };
                let mut sampler: Option<ID3D11SamplerState> = None;
                device
                    .CreateSamplerState(&samp_desc, Some(&mut sampler))
                    .map_err(|e| format!("CreateSamplerState: {e}"))?;
                let sampler = sampler.ok_or_else(|| "Sampler nulo".to_string())?;

                let cb_desc = D3D11_BUFFER_DESC {
                    ByteWidth: std::mem::size_of::<FxCBuffer>() as u32,
                    Usage: D3D11_USAGE_DYNAMIC,
                    BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                    CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
                    MiscFlags: 0,
                    StructureByteStride: 0,
                };
                let mut cbuffer: Option<ID3D11Buffer> = None;
                device
                    .CreateBuffer(&cb_desc, None, Some(&mut cbuffer))
                    .map_err(|e| format!("CreateBuffer CB: {e}"))?;
                let cbuffer = cbuffer.ok_or_else(|| "CBuffer nulo".to_string())?;

                // Tiny 16x16 staging texture for flicker-free temporally-smoothed Auto-Exposure metering
                let meter_desc = D3D11_TEXTURE2D_DESC {
                    Width: 16,
                    Height: 16,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_STAGING,
                    BindFlags: 0,
                    CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                    MiscFlags: 0,
                };
                let mut meter_staging: Option<ID3D11Texture2D> = None;
                device
                    .CreateTexture2D(&meter_desc, None, Some(&mut meter_staging))
                    .map_err(|e| format!("CreateTexture2D meter: {e}"))?;
                let meter_staging = meter_staging.ok_or_else(|| "meter_staging nulo".to_string())?;

                // MDT-FG (Native DX11 GPU Optical Flow 2x/3x/4x) textures & shaders
                let mut fg_prev_tex: Option<ID3D11Texture2D> = None;
                device.CreateTexture2D(&copy_desc, None, Some(&mut fg_prev_tex))
                    .map_err(|e| format!("CreateTexture2D fg_prev: {e}"))?;
                let fg_prev_tex = fg_prev_tex.ok_or_else(|| "fg_prev_tex nulo".to_string())?;
                let mut fg_prev_srv: Option<ID3D11ShaderResourceView> = None;
                device.CreateShaderResourceView(&fg_prev_tex, None, Some(&mut fg_prev_srv))
                    .map_err(|e| format!("CreateSRV fg_prev: {e}"))?;
                let fg_prev_srv = fg_prev_srv.ok_or_else(|| "fg_prev_srv nulo".to_string())?;

                let mut fg_curr_tex: Option<ID3D11Texture2D> = None;
                device.CreateTexture2D(&copy_desc, None, Some(&mut fg_curr_tex))
                    .map_err(|e| format!("CreateTexture2D fg_curr: {e}"))?;
                let fg_curr_tex = fg_curr_tex.ok_or_else(|| "fg_curr_tex nulo".to_string())?;
                let mut fg_curr_srv: Option<ID3D11ShaderResourceView> = None;
                device.CreateShaderResourceView(&fg_curr_tex, None, Some(&mut fg_curr_srv))
                    .map_err(|e| format!("CreateSRV fg_curr: {e}"))?;
                let fg_curr_srv = fg_curr_srv.ok_or_else(|| "fg_curr_srv nulo".to_string())?;

                let flow_desc = D3D11_TEXTURE2D_DESC {
                    Width: (width / 8).max(16),
                    Height: (height / 8).max(16),
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_R16G16B16A16_FLOAT,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
                    CPUAccessFlags: 0,
                    MiscFlags: 0,
                };
                let mut fg_flow_t1: Option<ID3D11Texture2D> = None;
                device.CreateTexture2D(&flow_desc, None, Some(&mut fg_flow_t1))
                    .map_err(|e| format!("CreateTexture2D fg_flow1: {e}"))?;
                let fg_flow_t1 = fg_flow_t1.ok_or_else(|| "fg_flow_t1 nulo".to_string())?;
                let mut fg_flow_rt1: Option<ID3D11RenderTargetView> = None;
                device.CreateRenderTargetView(&fg_flow_t1, None, Some(&mut fg_flow_rt1))
                    .map_err(|e| format!("CreateRTV fg_flow1: {e}"))?;
                let fg_flow_rt1 = fg_flow_rt1.ok_or_else(|| "fg_flow_rt1 nulo".to_string())?;
                let mut fg_flow_srv1: Option<ID3D11ShaderResourceView> = None;
                device.CreateShaderResourceView(&fg_flow_t1, None, Some(&mut fg_flow_srv1))
                    .map_err(|e| format!("CreateSRV fg_flow1: {e}"))?;
                let fg_flow_srv1 = fg_flow_srv1.ok_or_else(|| "fg_flow_srv1 nulo".to_string())?;

                let mut fg_flow_t2: Option<ID3D11Texture2D> = None;
                device.CreateTexture2D(&flow_desc, None, Some(&mut fg_flow_t2))
                    .map_err(|e| format!("CreateTexture2D fg_flow2: {e}"))?;
                let fg_flow_t2 = fg_flow_t2.ok_or_else(|| "fg_flow_t2 nulo".to_string())?;
                let mut fg_flow_rt2: Option<ID3D11RenderTargetView> = None;
                device.CreateRenderTargetView(&fg_flow_t2, None, Some(&mut fg_flow_rt2))
                    .map_err(|e| format!("CreateRTV fg_flow2: {e}"))?;
                let fg_flow_rt2 = fg_flow_rt2.ok_or_else(|| "fg_flow_rt2 nulo".to_string())?;
                let mut fg_flow_srv2: Option<ID3D11ShaderResourceView> = None;
                device.CreateShaderResourceView(&fg_flow_t2, None, Some(&mut fg_flow_srv2))
                    .map_err(|e| format!("CreateSRV fg_flow2: {e}"))?;
                let fg_flow_srv2 = fg_flow_srv2.ok_or_else(|| "fg_flow_srv2 nulo".to_string())?;

                let ps_fg_flow_b = compile_fg_shader(s!("PSFgFlow"), s!("ps_5_0"))?;
                let ps_fg_smooth_b = compile_fg_shader(s!("PSFgSmooth"), s!("ps_5_0"))?;
                let ps_fg_interp_b = compile_fg_shader(s!("PSFgInterp"), s!("ps_5_0"))?;
                let mut ps_fg_flow: Option<ID3D11PixelShader> = None;
                device.CreatePixelShader(&ps_fg_flow_b, None, Some(&mut ps_fg_flow))
                    .map_err(|e| format!("CreatePSFgFlow: {e}"))?;
                let ps_fg_flow = ps_fg_flow.ok_or_else(|| "ps_fg_flow nulo".to_string())?;
                let mut ps_fg_smooth: Option<ID3D11PixelShader> = None;
                device.CreatePixelShader(&ps_fg_smooth_b, None, Some(&mut ps_fg_smooth))
                    .map_err(|e| format!("CreatePSFgSmooth: {e}"))?;
                let ps_fg_smooth = ps_fg_smooth.ok_or_else(|| "ps_fg_smooth nulo".to_string())?;
                let mut ps_fg_interp: Option<ID3D11PixelShader> = None;
                device.CreatePixelShader(&ps_fg_interp_b, None, Some(&mut ps_fg_interp))
                    .map_err(|e| format!("CreatePSFgInterp: {e}"))?;
                let ps_fg_interp = ps_fg_interp.ok_or_else(|| "ps_fg_interp nulo".to_string())?;

                let fg_cb_desc = D3D11_BUFFER_DESC {
                    ByteWidth: std::mem::size_of::<FgCBuffer>() as u32,
                    Usage: D3D11_USAGE_DYNAMIC,
                    BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                    CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
                    MiscFlags: 0,
                    StructureByteStride: 0,
                };
                let mut fg_cbuffer: Option<ID3D11Buffer> = None;
                device.CreateBuffer(&fg_cb_desc, None, Some(&mut fg_cbuffer))
                    .map_err(|e| format!("CreateBuffer FgCB: {e}"))?;
                let fg_cbuffer = fg_cbuffer.ok_or_else(|| "fg_cbuffer nulo".to_string())?;

                Ok(Self {
                    hwnd,
                    rect,
                    monitor_hz: detect_primary_refresh_hz(),
                    adapter,
                    device,
                    ctx,
                    swapchain,
                    backbuf,
                    rtv,
                    dupl,
                    wgc,
                    copy_tex,
                    copy_srv,
                    prev_tex,
                    prev_srv,
                    has_prev_frame: false,
                    accum_rt: [accum_rt0, accum_rt1],
                    accum_srv: [accum_srv0, accum_srv1],
                    accum_idx: 0,
                    has_accum: false,
                    ps_accum,
                    bloom_rt1,
                    bloom_srv1,
                    bloom_rt2,
                    bloom_srv2,
                    ps_bloom_extract,
                    ps_bloom_blur,
                    rad_rt1,
                    rad_srv1,
                    rad_rt2,
                    rad_srv2,
                    ps_rad_down,
                    ps_rad_wide,
                    vs,
                    ps,
                    sampler,
                    cbuffer,
                    lut_srv: None,
                    lut_ver: 0,
                    meter_staging,
                    meter_pending: false,
                    allow_tearing,
                    fg_prev_tex,
                    fg_prev_srv,
                    fg_curr_tex,
                    fg_curr_srv,
                    fg_has_prev: false,
                    fg_flow_rt1,
                    fg_flow_srv1,
                    fg_flow_rt2,
                    fg_flow_srv2,
                    ps_fg_flow,
                    ps_fg_smooth,
                    ps_fg_interp,
                    fg_cbuffer,
                    worker_mode,
                    fg_worker,
                    last_cutout: None,
                    crop_x,
                    crop_y,
                    is_full_desktop,
                    target_rect,
                    target_hwnd: target.map(|(h, _)| h),
                    gpu_timer: None,
                    dataset: None,
                    realism: None,
                    realism_tex: None,
                })
            }
        }

        fn destroy(self) {
            unsafe {
                let _ = ShowWindow(self.hwnd, SW_HIDE);
                let _ = DestroyWindow(self.hwnd);
            }
        }
    }

    pub fn run_fx_loop(
        params: Arc<Mutex<NativeFxParams>>,
        lut_store: Arc<Mutex<Option<ParsedCubeLut>>>,
        status: Arc<Mutex<NativeFxStatus>>,
        overlay_hwnd: Arc<Mutex<isize>>,
        companion_hwnd: Arc<Mutex<isize>>,
        recreate_requested: Arc<std::sync::atomic::AtomicBool>,
        turbo_bypass_flag: Arc<std::sync::atomic::AtomicBool>,
        fg_multiplier_flag: Arc<std::sync::atomic::AtomicU8>,
        latency_boost_flag: Arc<std::sync::atomic::AtomicBool>,
        base_fps_cap_flag: Arc<std::sync::atomic::AtomicU16>,
        amf_opts_flag: Arc<std::sync::atomic::AtomicU32>,
        sr_opts_flag: Arc<std::sync::atomic::AtomicU32>,
        dlss_active_flag: Arc<std::sync::atomic::AtomicBool>,
        shared: Arc<crate::engine::Shared>,
    ) {
        let mut pipe: Option<ActivePipeline> = None;
        // DLSS 5 on NVIDIA RTX (nr_nvidia.rs): one host per pipeline, created on demand.
        let mut nvnr: Option<crate::nr_nvidia::win::NvNrRuntime> = None;
        let mut nvnr_failed_gen: u64 = 0;
        let start = Instant::now();
        let mut next_cap_deadline = Instant::now();
        let mut fps_timer = Instant::now();
        let mut last_present = Instant::now();
        let mut last_real_frame = Instant::now();
        let mut real_frame_anchor = Instant::now();
        let mut avg_real_dt_ms = 11.0f32;
        let mut real_dt_hist: [f32; 15] = [11.0; 15];
        let mut real_dt_idx: usize = 0;
        let mut fg_gen_left = 0u8;
        let mut fg_gen_step = 0u8;
        let mut fg_next_gen_at = Instant::now();
        let mut frame_times_ms: Vec<f32> = Vec::with_capacity(128);
        let mut frames = 0u32;
        let mut real_frames = 0u32;
        let mut gen_frames = 0u32;
        let mut z_sync_counter = 0u32;
        // FX window hidden because another application is in front of the game.
        let mut fx_hidden_by_focus = false;
        // Capture option the current pipeline was built with (see NativeFxParams::recording_capture).
        let mut pipe_recording_capture = false;
        let mut smooth_gx = 0.0f32;
        let mut smooth_gy = 0.0f32;
        let mut smooth_auto_ev = 0.0f32;
        let mut target_auto_ev = 0.0f32;
        let mut smooth_luma = 0.42f32;
        let mut meter_tick = 0u32;
        let mut timer_boost_active = false;
        let mut lmu_hwnd_cache: Option<HWND> = None;
        let mut lmu_rect_check = Instant::now();
        // Plan step 2: per-stage timing, off unless MDT_FX_TIMING=1.
        let timing_on = crate::stage_timing::enabled_from_env();
        let qpc_freq = crate::stage_timing::qpc_freq();
        let mut stage_stats = if timing_on { Some(crate::stage_timing::StageStats::new()) } else { None };
        let mut timing_report_at = Instant::now();
        let dataset_cfg = crate::dataset_capture::DatasetConfig::from_env();
        let mut dataset_failed = false;
        // Quality whose network failed to build (shader/device error): not retried until it changes.
        let mut realism_failed_q: Option<u32> = None;
        // Warm the Realismo IA shader cache in the background as soon as the FX starts, so the
        // slider is instant even the very first time (no-op once cached on disk).
        let _ = crate::realism_fx::win::poll_blobs();

        // Elevate FX capture/present thread priority slightly for rock-solid frame pacing
        unsafe {
            let _ = windows::Win32::System::Threading::SetThreadPriority(
                windows::Win32::System::Threading::GetCurrentThread(),
                windows::Win32::System::Threading::THREAD_PRIORITY_ABOVE_NORMAL,
            );
        }

        loop {
            let p = params.lock().map(|g| g.clone()).unwrap_or_default();
            let (in_realtime, speed_kmh, brake, throttle, on_kerb, g_lat, g_long, rpm_frac, tod_sec, raining, track_temp) = {
                let snap = shared.latest.read().ok();
                if let Some(s) = snap {
                    let rt = s.connected && s.in_realtime;
                    let tod = s.session.time_of_day as f32;
                    let rain = s.session.weather.raining as f32;
                    let t_temp = s.session.weather.track_temp as f32;
                    if let Some(pl) = &s.player {
                        let spd = (pl.speed as f32) * 3.6;
                        let kerb = spd > 50.0 && pl.wheels.iter().any(|w| w.surface_type > 0);
                        let rpm_f = if pl.max_rpm > 100.0 {
                            ((pl.rpm / pl.max_rpm) as f32).clamp(0.0, 1.0)
                        } else {
                            0.0
                        };
                        (rt, spd, pl.brake as f32, pl.throttle as f32, kerb, pl.g_lat as f32, pl.g_long as f32, rpm_f, tod, rain, t_temp)
                    } else {
                        (rt, 0.0f32, 0.0f32, 0.0f32, false, 0.0f32, 0.0f32, 0.0f32, tod, rain, t_temp)
                    }
                } else {
                    (false, 0.0f32, 0.0f32, 0.0f32, false, 0.0f32, 0.0f32, 0.0f32, 43200.0f32, 0.0f32, 30.0f32)
                }
            };

            // Nothing to do (every effect neutral, no DLSS / frame generation / super resolution):
            // no FX window and no capture, so LMU keeps presenting straight to the screen.
            let idle = p.enabled
                && p.is_idle()
                && !dlss_active_flag.load(std::sync::atomic::Ordering::Relaxed)
                && fg_multiplier_flag.load(std::sync::atomic::Ordering::Relaxed) < 2
                && (sr_opts_flag.load(std::sync::atomic::Ordering::Relaxed) & 0xFF) == 0;
            if let Ok(mut st) = status.lock() {
                st.idle = idle;
            }
            let should_run = p.enabled && !idle && (!p.only_on_track || in_realtime || p.outside_game);
            let ov_hwnd = overlay_hwnd.lock().map(|g| *g).unwrap_or(0);
            let comp_hwnd = companion_hwnd.lock().map(|g| *g).unwrap_or(0);

            if !should_run {
                nvnr = None;
                if let Some(active) = pipe.take() {
                    active.destroy();
                    set_window_capture_excluded(ov_hwnd, false);
                    if let Ok(mut st) = status.lock() {
                        st.running = false;
                        st.fps = 0.0;
                        st.capture.clear();
                    }
                }
                std::thread::sleep(Duration::from_millis(80));
                continue;
            }

            let fg_mult_now = fg_multiplier_flag.load(std::sync::atomic::Ordering::Relaxed).clamp(1, 4);
            let sr_mode_now = (sr_opts_flag.load(std::sync::atomic::Ordering::Relaxed) & 0xFF) as u8;
            let lat_now = latency_boost_flag.load(std::sync::atomic::Ordering::Relaxed);
            // Always route through our isolated zero-copy worker whenever ANY FrameGen or Super Resolution is enabled!
            let want_worker = fg_mult_now >= 2 || sr_mode_now > 0;

            if recreate_requested.swap(false, std::sync::atomic::Ordering::AcqRel)
                || pipe.as_ref().map(|p| p.worker_mode != want_worker).unwrap_or(false)
                // "Compatible with recording" switched: the capture changes (DXGI <-> WGC).
                || (pipe.is_some() && pipe_recording_capture != p.recording_capture)
            {
                if let Some(active) = pipe.take() {
                    active.destroy();
                }
                fg_gen_left = 0;
            }

            // Rebuild when LMU's window moved/resized (checked every 500 ms). A missing or
            // minimized window keeps the current pipeline instead of flapping to full desktop.
            if pipe.is_some() && lmu_rect_check.elapsed() >= Duration::from_millis(500) {
                lmu_rect_check = Instant::now();
                if let Some((r, _)) = query_lmu_window(comp_hwnd, ov_hwnd, &mut lmu_hwnd_cache) {
                    // A new LMU window (game restarted) also needs a new WGC capture item.
                    if pipe
                        .as_ref()
                        .map(|p| p.target_rect != Some(r) || p.target_hwnd != lmu_hwnd_cache)
                        .unwrap_or(false)
                    {
                        if let Some(active) = pipe.take() {
                            active.destroy();
                        }
                        fg_gen_left = 0;
                    }
                }
            }

            // Initialize D3D11 + DXGI pipeline when activated
            if pipe.is_none() {
                set_window_capture_excluded(ov_hwnd, true);
                let target = query_lmu_window(comp_hwnd, ov_hwnd, &mut lmu_hwnd_cache)
                    .and_then(|(r, _)| lmu_hwnd_cache.map(|h| (h, r)));
                lmu_rect_check = Instant::now();
                pipe_recording_capture = p.recording_capture;
                match ActivePipeline::create(ov_hwnd, comp_hwnd, want_worker, fg_mult_now, lat_now, target, p.recording_capture) {
                    Ok(mut active) => {
                        // WGC captures only LMU's window: the HUD can be recorded/streamed again.
                        if active.wgc.is_some() {
                            set_window_capture_excluded(ov_hwnd, false);
                        }
                        if !active.worker_mode {
                            sync_companion_cutout(active.hwnd, &active.rect, comp_hwnd, &mut active.last_cutout);
                        }
                        let hz = active.monitor_hz;
                        pipe = Some(active);
                        fx_hidden_by_focus = false;
                        let capture = if pipe.as_ref().map_or(false, |a| a.wgc.is_some()) { "wgc" } else { "dxgi" };
                        if let Ok(mut st) = status.lock() {
                            st.running = true;
                            st.monitor_hz = hz;
                            st.capture = capture.to_string();
                            st.last_error.clear();
                        }
                    }
                    Err(err) => {
                        set_window_capture_excluded(ov_hwnd, false);
                        if let Ok(mut st) = status.lock() {
                            st.running = false;
                            st.last_error = err;
                        }
                        std::thread::sleep(Duration::from_millis(600));
                        continue;
                    }
                }
            }

            let active = pipe.as_mut().unwrap();

            // Another application in front of the game (Explorer, browser...): hide the topmost FX
            // window and stop processing until LMU or an MDT-HUD window is focused again.
            // In worker mode (frame generation or super resolution on) the image is presented by
            // the mdt-fg-worker process in its own topmost window: pause it, which hides it.
            // «Aplicar fuera de LMU»: the driver wants it over whatever is in front.
            if !p.outside_game && !fx_focus_ok(active.hwnd, &active.rect, lmu_hwnd_cache) {
                if !fx_hidden_by_focus {
                    if let Some(w) = active.fg_worker.as_ref() {
                        w.set_paused(true);
                    }
                    unsafe {
                        let _ = ShowWindow(active.hwnd, SW_HIDE);
                    }
                    fx_hidden_by_focus = true;
                }
                std::thread::sleep(Duration::from_millis(50));
                continue;
            } else if fx_hidden_by_focus {
                if let Some(w) = active.fg_worker.as_ref() {
                    w.set_paused(false);
                }
                if !active.worker_mode {
                    place_below_overlay(active.hwnd, ov_hwnd, &active.rect);
                }
                fx_hidden_by_focus = false;
            }
            let turbo_bypass = turbo_bypass_flag.load(std::sync::atomic::Ordering::Relaxed);
            let fg_mult = fg_multiplier_flag.load(std::sync::atomic::Ordering::Relaxed).clamp(1, 4);
            let latency_boost = latency_boost_flag.load(std::sync::atomic::Ordering::Relaxed);

            // MDT Low-Latency Boost: dynamically toggle 1ms Windows scheduler resolution + HIGH_PRIORITY_CLASS + THREAD_PRIORITY_HIGHEST.
            // Only with frame generation on: for plain FX it raised the whole MDT-HUD process above
            // LMU (HIGH_PRIORITY_CLASS) with nothing to gain.
            let latency_boost = latency_boost && fg_mult >= 2;
            let want_timer = fg_mult >= 2;
            if want_timer != timer_boost_active {
                unsafe {
                    if want_timer {
                        let _ = timeBeginPeriod(1);
                        if latency_boost {
                            let _ = windows::Win32::System::Threading::SetPriorityClass(
                                windows::Win32::System::Threading::GetCurrentProcess(),
                                windows::Win32::System::Threading::HIGH_PRIORITY_CLASS,
                            );
                        }
                        let _ = windows::Win32::System::Threading::SetThreadPriority(
                            windows::Win32::System::Threading::GetCurrentThread(),
                            if latency_boost {
                                windows::Win32::System::Threading::THREAD_PRIORITY_HIGHEST
                            } else {
                                windows::Win32::System::Threading::THREAD_PRIORITY_ABOVE_NORMAL
                            },
                        );
                    } else {
                        let _ = timeEndPeriod(1);
                        let _ = windows::Win32::System::Threading::SetPriorityClass(
                            windows::Win32::System::Threading::GetCurrentProcess(),
                            windows::Win32::System::Threading::NORMAL_PRIORITY_CLASS,
                        );
                        let _ = windows::Win32::System::Threading::SetThreadPriority(
                            windows::Win32::System::Threading::GetCurrentThread(),
                            windows::Win32::System::Threading::THREAD_PRIORITY_ABOVE_NORMAL,
                        );
                    }
                }
                timer_boost_active = want_timer;
            }

            // Keep the Companion window's hole in the FX window in step with it. Checked every loop:
            // the region is only rebuilt when the window really moved, and every 15th loop (about
            // 3 times a second at a 40 FPS cap) made the window jump while it was dragged.
            z_sync_counter = z_sync_counter.wrapping_add(1);
            if !active.worker_mode {
                sync_companion_cutout(active.hwnd, &active.rect, comp_hwnd, &mut active.last_cutout);
            }

            // Pump Win32 messages for our FX window so Windows never marks it unresponsive
            unsafe {
                let mut msg = MSG::default();
                while PeekMessageW(&mut msg, Some(active.hwnd), 0, 0, PM_REMOVE).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }

            // Periodically verify Z-order without calling SetWindowDisplayAffinity (which flushes DWM capture!)
            if !active.worker_mode && z_sync_counter % 180 == 0 && ov_hwnd != 0 {
                let needs_z = unsafe {
                    let ov = HWND(ov_hwnd as *mut c_void);
                    GetWindow(ov, GW_HWNDNEXT).map(|next| next != active.hwnd).unwrap_or(true)
                };
                if needs_z {
                    place_below_overlay(active.hwnd, ov_hwnd, &active.rect);
                }
            }

            // MDT-FG STRICTLY CHRONOLOGICAL SCHEDULER (0.5 -> 1.0 -> 1.5 -> 2.0 — ZERO backward judder!):
            // Emits remaining frames of the current N-1 -> N interval (ending with the exact real frame N at step == fg_mult)
            // BEFORE calling AcquireNextFrame for N+1!
            if fg_mult >= 2 && fg_gen_left > 0 && active.fg_has_prev {
                let now_w = Instant::now();
                if now_w < fg_next_gen_at {
                    let rem = fg_next_gen_at.duration_since(now_w);
                    if rem > Duration::from_micros(2500) {
                        std::thread::sleep(Duration::from_millis(1));
                    } else {
                        // Sub-0.05ms precision spin-wait eliminates Windows sleep jitter (micro-stutter!)
                        std::hint::spin_loop();
                    }
                    continue;
                }
                let present_flags = if active.allow_tearing { DXGI_PRESENT_ALLOW_TEARING } else { DXGI_PRESENT(0) };
                let is_final_real = fg_gen_left == 1;
                unsafe {
                    if is_final_real {
                        // Final step (t = 1.0): present the exact crisp REAL frame N!
                        active.ctx.CopyResource(&active.backbuf, &active.fg_curr_tex);
                    } else {
                        let w_f = (active.rect.right - active.rect.left).max(1) as f32;
                        let h_f = (active.rect.bottom - active.rect.top).max(1) as f32;
                        let vp_full = D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: w_f, Height: h_f, MinDepth: 0.0, MaxDepth: 1.0 };
                        let t_val = (fg_gen_step as f32) / (fg_mult as f32);
                        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                        if active.ctx.Map(&active.fg_cbuffer, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut mapped)).is_ok() {
                            let cb = FgCBuffer { inv_res: [1.0 / w_f, 1.0 / h_f], t: t_val, max_disp: 18.0 };
                            std::ptr::copy_nonoverlapping(&cb as *const FgCBuffer as *const u8, mapped.pData as *mut u8, std::mem::size_of::<FgCBuffer>());
                            active.ctx.Unmap(&active.fg_cbuffer, 0);
                        }
                        active.ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                        active.ctx.VSSetShader(&active.vs, None);
                        active.ctx.PSSetSamplers(0, Some(&[Some(active.sampler.clone())]));
                        active.ctx.PSSetConstantBuffers(0, Some(&[Some(active.fg_cbuffer.clone())]));
                        active.ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                        active.ctx.RSSetViewports(Some(&[vp_full]));
                        active.ctx.OMSetRenderTargets(Some(&[Some(active.rtv.clone())]), None);
                        active.ctx.PSSetShader(&active.ps_fg_interp, None);
                        active.ctx.PSSetShaderResources(0, Some(&[
                            Some(active.fg_prev_srv.clone()),
                            Some(active.fg_curr_srv.clone()),
                            Some(active.fg_flow_srv2.clone()),
                        ]));
                        active.ctx.Draw(3, 0);
                    }
                    let _ = active.swapchain.Present(0, present_flags);
                    if latency_boost {
                        active.ctx.Flush();
                    }
                }
                fg_gen_left = fg_gen_left.saturating_sub(1);
                fg_gen_step = fg_gen_step.saturating_add(1);
                // 0.94 headroom ensures final real frame ALWAYS lands slightly before next AcquireNextFrame (zero collision stutter!)
                let step_ms = ((avg_real_dt_ms * 0.94) / fg_mult as f32).clamp(1.2, 18.0);
                // Step 1 was emitted at real_frame_anchor (0ms), step 2 at +1*step_ms, ..., final real frame at +(fg_mult-1)*step_ms
                fg_next_gen_at = real_frame_anchor + Duration::from_secs_f32((step_ms * (fg_gen_step.saturating_sub(1)) as f32) / 1000.0);

                let now = Instant::now();
                let dt_ms = (now.duration_since(last_present).as_secs_f32() * 1000.0).clamp(0.5, 500.0);
                last_present = now;
                if frame_times_ms.len() >= 120 { frame_times_ms.remove(0); }
                frame_times_ms.push(dt_ms);
                frames += 1;
                if is_final_real {
                    real_frames += 1;
                } else {
                    gen_frames += 1;
                }

                if fps_timer.elapsed() >= Duration::from_millis(500) {
                    let elapsed = fps_timer.elapsed().as_secs_f32();
                    let fps = frames as f32 / elapsed;
                    let r_fps = real_frames as f32 / elapsed;
                    let g_fps = gen_frames as f32 / elapsed;
                    frames = 0;
                    real_frames = 0;
                    gen_frames = 0;
                    fps_timer = Instant::now();
                    let (avg_ms, max_ms, low1_fps) = if !frame_times_ms.is_empty() {
                        let sum: f32 = frame_times_ms.iter().sum();
                        let avg = sum / frame_times_ms.len() as f32;
                        let mut sorted = frame_times_ms.clone();
                        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                        let max_v = *sorted.last().unwrap_or(&avg);
                        let idx99 = ((sorted.len() as f32 * 0.99) as usize).min(sorted.len() - 1);
                        (avg, max_v, 1000.0 / sorted[idx99].max(0.5))
                    } else {
                        (0.0, 0.0, 0.0)
                    };
                    if let Ok(mut st) = status.lock() {
                        st.fps = (fps * 10.0).round() / 10.0;
                        st.real_fps = (r_fps * 10.0).round() / 10.0;
                        st.gen_fps = (g_fps * 10.0).round() / 10.0;
                        st.fps_1_low = (low1_fps * 10.0).round() / 10.0;
                        st.frame_ms = (avg_ms * 10.0).round() / 10.0;
                        st.frame_ms_max = (max_ms * 10.0).round() / 10.0;
                        st.turbo_bypass = turbo_bypass;
                        st.fg_multiplier = fg_mult;
                        st.latency_boost = latency_boost;
                        st.running = true;
                    }
                }
                continue;
            }

            // Precision Base FPS Stabilizer / LSFG-Style Adaptive VBlank Mode:
            // - base_cap == 0 (Auto, default): NEVER throttle capture! Captures EVERY real LMU frame
            //   (zero 3:2 pulldown!) and runs fg_worker in Hardware VBlank-Locked Adaptive mode (`Present(1,0)`
            //   with exact cross-process QPC motion phase `t`) -> 100% silky 165/144/240 Hz!
            // - base_cap == 999 ("Libre"): uncapped fixed 2x/3x/4x with ALLOW_TEARING
            // - base_cap == 30..=240: manual fixed base FPS cap
            let base_cap = base_fps_cap_flag.load(std::sync::atomic::Ordering::Acquire);
            let amf_now = amf_opts_flag.load(std::sync::atomic::Ordering::Relaxed);
            let fg_engine_now = (amf_now & 0xFF) as u8;
            let is_xess_fg = fg_engine_now == 4 && fg_mult >= 2;
            // Optional V-Sync for XeSS-FG (user switch, off by default): Present(1,0) locks every
            // real and generated frame to a VBlank instead of FreeSync + tearing.
            let xess_vsync = is_xess_fg && ((amf_now >> 17) & 0x1) != 0;
            // Intel XeSS-FG manages its own DX12 swapchain bursts (2x/3x/4x): `Present(1,0)` (VSync)
            // blocks every generated frame on VBlank and collapses 3x/4x FPS. In "Auto" mode,
            // keep FreeSync/tearing (`adaptive_vsync = false`) and cap base FPS to `(Hz - 4) / mult`
            // so total output stays safely inside the FreeSync window (e.g. ~161 FPS on 165 Hz).
            let adaptive_vsync = if is_xess_fg { xess_vsync } else { base_cap == 0 && fg_mult >= 2 };
            // The base FPS cap belongs to frame generation: without it, it only threw away real
            // frames (a 40 cap showed LMU at 40 FPS with every effect off).
            let effective_base_fps: f32 = if fg_mult >= 2 && base_cap >= 30 && base_cap <= 240 {
                base_cap as f32
            } else if is_xess_fg && base_cap == 0 {
                let hz = if active.monitor_hz >= 60.0 { active.monitor_hz } else { 144.0 };
                // With V-Sync the VBlank paces the output, so feed exactly Hz / mult real frames;
                // without it stay 4 FPS under the refresh so FreeSync keeps the whole output.
                let out_hz = if xess_vsync { hz } else { (hz - 4.0).max(56.0) };
                (out_hz / fg_mult as f32).clamp(24.0, 240.0)
            } else {
                0.0
            };
            let target_out_fps_x10: u32 = if effective_base_fps >= 24.0 && fg_mult >= 2 {
                (effective_base_fps * fg_mult as f32 * 10.0).round() as u32
            } else {
                0
            };
            if effective_base_fps >= 24.0 {
                let target_period = Duration::from_secs_f64(1.0 / effective_base_fps as f64);
                let now_c = Instant::now();
                if now_c < next_cap_deadline {
                    let rem = next_cap_deadline.duration_since(now_c);
                    if rem > Duration::from_micros(2200) {
                        std::thread::sleep(Duration::from_millis(1));
                        continue;
                    } else {
                        while Instant::now() < next_cap_deadline {
                            std::hint::spin_loop();
                        }
                    }
                }
                let after = Instant::now();
                if after.duration_since(next_cap_deadline) > target_period {
                    next_cap_deadline = after + target_period;
                } else {
                    next_cap_deadline += target_period;
                }
            } else {
                next_cap_deadline = Instant::now();
            }

            // Acquire next real LMU frame: WGC window capture (any number of monitors) or,
            // as fallback, DXGI Desktop Duplication of output 0.
            // Some(true) = new frame copied, Some(false) = timeout, None = rebuild the pipeline.
            let acq_timeout: u32 = if fg_mult >= 2 { 16 } else { 50 };
            let is_wgc = active.wgc.is_some();
            if timing_on {
                if active.gpu_timer.is_none() {
                    active.gpu_timer = crate::stage_timing::win::GpuStageTimer::new(&active.device).ok();
                }
                if let (Some(t), Some(s)) = (active.gpu_timer.as_mut(), stage_stats.as_mut()) {
                    t.poll(&active.ctx, s);
                }
            }
            let acq_t0_us = crate::fg_worker::win::qpc_now_us();
            let timed_frame_no = stage_stats.as_ref().map(|s| s.next_frame_no()).unwrap_or(0);
            // QPC (us) at which the captured image was presented/composed, 0 = unknown.
            let mut frame_src_us: u64 = 0;
            let acquired: Option<bool> = if let Some(ref wgc) = active.wgc {
                let dst = if turbo_bypass { &active.backbuf } else { &active.copy_tex };
                let gpu_timer = &mut active.gpu_timer;
                let ctx = &active.ctx;
                match wgc.acquire(ctx, dst, acq_timeout, || {
                    if let Some(t) = gpu_timer.as_mut() {
                        t.begin(ctx, timed_frame_no);
                    }
                }) {
                    crate::wgc_capture::win::Acquire::Frame { qpc_us } => {
                        frame_src_us = qpc_us;
                        Some(true)
                    }
                    crate::wgc_capture::win::Acquire::Timeout => Some(false),
                    crate::wgc_capture::win::Acquire::Resized => None,
                }
            } else if let Some(ref dupl) = active.dupl {
            let mut frame_info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut resource: Option<IDXGIResource> = None;
            let acq = unsafe { dupl.AcquireNextFrame(acq_timeout, &mut frame_info, &mut resource) };

            match acq {
                Ok(()) => {
                    let has_new_image = frame_info.LastPresentTime != 0;
                    if has_new_image {
                        frame_src_us = crate::stage_timing::qpc_ticks_to_us(frame_info.LastPresentTime, qpc_freq);
                        if let Some(res) = resource {
                            if let Ok(tex) = res.cast::<ID3D11Texture2D>() {
                                if let Some(t) = active.gpu_timer.as_mut() {
                                    t.begin(&active.ctx, timed_frame_no);
                                }
                                unsafe {
                                    let dst = if turbo_bypass { &active.backbuf } else { &active.copy_tex };
                                    if active.is_full_desktop {
                                        active.ctx.CopyResource(dst, &tex);
                                    } else {
                                        // CopyResource needs identical sizes: crop LMU's client area
                                        // out of the full-monitor duplication texture instead.
                                        let w = (active.rect.right - active.rect.left).max(16) as u32;
                                        let h = (active.rect.bottom - active.rect.top).max(16) as u32;
                                        let src_box = D3D11_BOX {
                                            left: active.crop_x,
                                            top: active.crop_y,
                                            front: 0,
                                            right: active.crop_x + w,
                                            bottom: active.crop_y + h,
                                            back: 1,
                                        };
                                        active.ctx.CopySubresourceRegion(dst, 0, 0, 0, 0, &tex, 0, Some(&src_box));
                                    }
                                }
                            }
                        }
                    }
                    unsafe {
                        let _ = dupl.ReleaseFrame();
                    }
                    Some(has_new_image)
                }
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => Some(false),
                Err(_) => None,
            }
            } else {
                None
            };

            let got_real_frame = match acquired {
                Some(got) => got,
                None => {
                    if let Some(old) = pipe.take() {
                        old.destroy();
                    }
                    fg_gen_left = 0;
                    // WGC resize: rebuild right away. Duplication lost (mode change, UAC...): back off.
                    if !is_wgc {
                        std::thread::sleep(Duration::from_millis(250));
                    }
                    continue;
                }
            };
            if !got_real_frame {
                if let Some(t) = active.gpu_timer.as_mut() {
                    t.end(&active.ctx, false);
                }
                continue;
            }
            let acq_t1_us = crate::fg_worker::win::qpc_now_us();
            let acquire_wait_ms = acq_t1_us.saturating_sub(acq_t0_us) as f64 / 1000.0;
            let capture_latency_ms = if frame_src_us > 0 {
                // Signed on purpose: a negative value means the source timestamp is not "time of present".
                (acq_t1_us as i64 - frame_src_us as i64) as f64 / 1000.0
            } else {
                f64::NAN
            };
            let capture_backend = if is_wgc { "wgc" } else { "dupl" };
            if let Some(t) = active.gpu_timer.as_mut() {
                t.mark(&active.ctx, crate::stage_timing::Mark::Capture);
            }
            // Training-data capture (MDT_DATASET_DIR): raw game frame, before MDT-FX.
            if let Some(cfg) = dataset_cfg.as_ref() {
                let (w, h) = ((active.rect.right - active.rect.left).max(16) as u32, (active.rect.bottom - active.rect.top).max(16) as u32);
                if active.dataset.is_none() && !dataset_failed {
                    match crate::dataset_capture::win::DatasetCapture::new(&active.device, cfg, w, h) {
                        Ok(d) => {
                            eprintln!("[MDT-FX] dataset: grabando en {}", d.session_dir.display());
                            active.dataset = Some(d);
                        }
                        Err(e) => {
                            eprintln!("[MDT-FX] dataset desactivado: {e}");
                            dataset_failed = true;
                        }
                    }
                }
                if let Some(ds) = active.dataset.as_mut() {
                    let src = if turbo_bypass { &active.backbuf } else { &active.copy_tex };
                    ds.on_frame(&active.ctx, src, capture_backend, acq_t1_us, capture_latency_ms, crate::dataset_capture::GameMeta::from_shared(&shared));
                }
            }

            if turbo_bypass {
                // Direct GPU-to-GPU copy already wrote the real frame into active.backbuf
            } else {
            // Realismo IA: own texture + light network on the raw frame, before every other effect.
            if p.realism_ai > 0.001 {
                // Auto (0): the network sees the frame at the scale it was trained at, so it is both
                // the cheapest setting and the intended look; the guided upscale takes it to the screen.
                let disp_h = (active.rect.bottom - active.rect.top).max(16) as f32;
                let q = if p.realism_scale < 0.01 {
                    (crate::realism_fx::TRAIN_NET_H as f32 * 100.0 / disp_h).round().clamp(15.0, 100.0) as u32
                } else {
                    (p.realism_scale * 100.0).round().clamp(15.0, 100.0) as u32
                };
                // 0 = v1, 1 = v2, 2 = combined (v2 light + colour, then v1 texture on top),
                // 3 = v3 PhotoNet (one model: light, colour, texture and material reflections).
                // 4 = v4 (v3 Reflejos + contact shadows + direct sun, realism_photo4.bin).
                use crate::realism_fx::win::{MODEL_DETAIL, MODEL_LIGHT, MODEL_PHOTO, MODEL_PHOTO4};
                let model = p.realism_model.round().clamp(0.0, 4.0) as u32;
                let combined = model == 2;
                let main_model = match model { 0 => MODEL_DETAIL, 3 => MODEL_PHOTO, 4 => MODEL_PHOTO4, _ => MODEL_LIGHT };
                let stale_main = active.realism.as_ref().map_or(true, |n| n.scale_pct != q || n.model != main_model);
                let stale_tex = combined && active.realism_tex.as_ref().map_or(true, |n| n.scale_pct != q);
                // Failure memo per (scale, mode): a v2 error must not block switching back to v1.
                let key = q + 1000 * model;
                if (stale_main || stale_tex) && realism_failed_q != Some(key) {
                    use crate::realism_fx::win::{BlobPoll, RealismNet};
                    // Shaders are built off-thread (first time only, then cached on disk): the FX
                    // keeps running without the effect meanwhile instead of freezing.
                    match crate::realism_fx::win::poll_blobs() {
                        BlobPoll::Pending => {
                            if let Ok(mut st) = status.lock() {
                                if st.realism_net.is_empty() {
                                    st.realism_net = "Preparando shaders (solo la primera vez, ~1 min)…".into();
                                }
                            }
                        }
                        BlobPoll::Failed(e) => {
                            eprintln!("[MDT-FX] Realismo IA desactivado: {e}");
                            if let Ok(mut st) = status.lock() {
                                st.last_error = e;
                                st.realism_net.clear();
                            }
                            realism_failed_q = Some(key);
                        }
                        BlobPoll::Ready(blobs) => {
                            let mut err: Option<String> = None;
                            if stale_main {
                                active.realism = None;
                                match RealismNet::new(&active.device, &active.copy_tex, q, main_model, &blobs) {
                                    Ok(n) => active.realism = Some(n),
                                    Err(e) => err = Some(e),
                                }
                            }
                            if err.is_none() && stale_tex {
                                active.realism_tex = None;
                                match RealismNet::new(&active.device, &active.copy_tex, q, MODEL_DETAIL, &blobs) {
                                    Ok(n) => active.realism_tex = Some(n),
                                    Err(e) => err = Some(e),
                                }
                            }
                            match err {
                                None => {
                                    if let Some(n) = active.realism.as_ref() {
                                        let name = ["v1", "v2 Luz", "v1 + v2", "v3 Foto", "v5 Completo"][model as usize];
                                        eprintln!("[MDT-FX] Realismo IA {name}: red {}x{}", n.net_w, n.net_h);
                                        if let Ok(mut st) = status.lock() {
                                            st.realism_net = format!("{name} · red {}x{} · GPU", n.net_w, n.net_h);
                                        }
                                    }
                                    realism_failed_q = None;
                                }
                                Some(e) => {
                                    eprintln!("[MDT-FX] Realismo IA desactivado: {e}");
                                    if let Ok(mut st) = status.lock() {
                                        st.last_error = e;
                                        st.realism_net.clear();
                                    }
                                    realism_failed_q = Some(key);
                                }
                            }
                        }
                    }
                }
                let ready = active.realism.as_ref().is_some_and(|n| n.scale_pct == q && n.model == main_model)
                    && (!combined || active.realism_tex.as_ref().is_some_and(|n| n.scale_pct == q));
                if ready {
                    let settings = crate::realism_fx::win::RealismSettings {
                        intensity: p.realism_ai.min(2.0),
                        light: p.realism_light.clamp(0.0, 2.0),
                        texture: p.realism_texture.clamp(0.0, 2.0),
                        stability: p.realism_stability.clamp(0.0, 1.0),
                        smooth: p.realism_smooth.round().clamp(1.0, 4.0) as u32,
                        shadows: p.realism_shadows.clamp(0.0, 2.0),
                        highlights: p.realism_highlights.clamp(0.0, 2.0),
                        gloss: p.realism_gloss.clamp(0.0, 1.0),
                        micro: p.realism_micro.clamp(0.0, 1.0),
                        color: p.realism_color.clamp(0.0, 1.0),
                        sky: p.realism_sky.clamp(0.0, 1.0),
                        sky_blue: p.realism_sky_blue.clamp(0.0, 1.0),
                        rolloff: p.realism_rolloff.clamp(0.0, 1.0),
                        veil: p.realism_veil.clamp(0.0, 1.0),
                        haze: p.realism_haze.clamp(0.0, 1.0),
                        guided: p.realism_upsample < 0.5,
                        local_tone: p.realism_local_tone.clamp(0.0, 2.0),
                        global_tone: p.realism_global_tone.clamp(0.0, 2.0),
                        n_colour: p.realism_neural_colour.clamp(0.0, 2.0),
                        halo: p.realism_halo.clamp(0.0, 1.0),
                        passes: p.realism_passes.clamp(1.0, 4.0),
                        black: p.realism_black.round().clamp(0.0, 3.0) as u32,
                        tex_highpass: false,
                        reflect: p.realism_reflect.clamp(0.0, 2.0),
                        sun: p.realism_sun.clamp(0.0, 2.0),
                    };
                    if let (true, Some(n_light), Some(n_tex)) = (combined, active.realism.as_ref(), active.realism_tex.as_ref()) {
                        // 1) v2: light and colour only (its own detail off), no camera looks yet.
                        let light_set = crate::realism_fx::win::RealismSettings {
                            texture: 0.0, gloss: 0.0, micro: 0.0, sky_blue: 0.0, rolloff: 0.0, veil: 0.0, haze: 0.0,
                            ..settings
                        };
                        n_light.run(&active.ctx, &active.copy_tex, &light_set);
                        // 2) v1 on that result: texture only (its grey light off), then the looks once.
                        //    Fine detail only: v1's low frequencies balance its own (now off) light.
                        let tex_set = crate::realism_fx::win::RealismSettings { light: 0.0, tex_highpass: true, ..settings };
                        n_tex.run(&active.ctx, &active.copy_tex, &tex_set);
                    } else if let Some(n) = active.realism.as_ref() {
                        n.run(&active.ctx, &active.copy_tex, &settings);
                    }
                }
                if !combined {
                    if let Some(n) = active.realism_tex.as_ref() {
                        n.reset_history();
                    }
                }
            } else {
                // Off: the networks stay allocated (a few MB) so switching back on is instant,
                // but their temporal history is stale by then.
                for n in [active.realism.as_ref(), active.realism_tex.as_ref()].into_iter().flatten() {
                    n.reset_history();
                }
            }
            // Upload new custom .cube 3D LUT if changed
            if let Ok(g) = lut_store.lock() {
                if let Some(lut) = g.as_ref() {
                    if lut.version != active.lut_ver {
                        if let Ok(srv) = upload_3d_lut(&active.device, lut) {
                            active.lut_srv = Some(srv);
                            active.lut_ver = lut.version;
                        }
                    }
                } else if active.lut_srv.is_some() {
                    active.lut_srv = None;
                    active.lut_ver = 0;
                }
            }

            // Update HLSL Constant Buffer
            let width = (active.rect.right - active.rect.left).max(1) as f32;
            let height = (active.rect.bottom - active.rect.top).max(1) as f32;
            let brake_g = if p.gforce_vignette && brake > 0.65 && speed_kmh > 65.0 {
                ((brake - 0.6) * 0.85).clamp(0.0, 0.45)
            } else {
                0.0
            };
            // Zero-stall async Auto-Exposure metering (reads previous frame's copy with DO_NOT_WAIT, then queues next copy)
            meter_tick = meter_tick.wrapping_add(1);
            if p.auto_exposure && meter_tick % 8 == 0 {
                unsafe {
                    if active.meter_pending {
                        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                        if active.ctx.Map(&active.meter_staging, 0, D3D11_MAP_READ, D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32, Some(&mut mapped)).is_ok() {
                            let mut sum_l = 0.0f32;
                            let pitch = mapped.RowPitch as usize;
                            let base = mapped.pData as *const u8;
                            for row in 0..16usize {
                                let row_ptr = base.add(row * pitch);
                                for col_i in 0..16usize {
                                    let b = *row_ptr.add(col_i * 4) as f32 / 255.0;
                                    let g = *row_ptr.add(col_i * 4 + 1) as f32 / 255.0;
                                    let r = *row_ptr.add(col_i * 4 + 2) as f32 / 255.0;
                                    sum_l += 0.2126 * r + 0.7152 * g + 0.0722 * b;
                                }
                            }
                            active.ctx.Unmap(&active.meter_staging, 0);
                            active.meter_pending = false;
                            let avg_l = sum_l / 256.0;
                            smooth_luma += (avg_l - smooth_luma) * 0.14;
                            let diff = 0.42 - smooth_luma;
                            target_auto_ev = if diff.abs() < 0.05 {
                                0.0
                            } else {
                                let signed = if diff > 0.0 { diff - 0.05 } else { diff + 0.05 };
                                (signed * 0.58).clamp(-0.22, 0.24)
                            };
                        }
                    }
                    if !active.meter_pending {
                        let w_u = (active.rect.right - active.rect.left).max(64) as u32;
                        let h_u = (active.rect.bottom - active.rect.top).max(64) as u32;
                        let box_src = D3D11_BOX {
                            left: (w_u / 2).saturating_sub(8),
                            top: (h_u * 45 / 100).saturating_sub(8),
                            front: 0,
                            right: (w_u / 2).saturating_sub(8) + 16,
                            bottom: (h_u * 45 / 100).saturating_sub(8) + 16,
                            back: 1,
                        };
                        active.ctx.CopySubresourceRegion(&active.meter_staging, 0, 0, 0, 0, &active.copy_tex, 0, Some(&box_src));
                        active.meter_pending = true;
                    }
                }
            } else if !p.auto_exposure {
                target_auto_ev = 0.0;
                active.meter_pending = false;
            }
            // Cinema-grade iris adaptation with strict per-frame slew limiter (ZERO flashes!)
            let iris_speed = p.auto_exposure_speed.clamp(0.05, 1.0);
            let ema_alpha = 0.004 + iris_speed * 0.020;
            let max_step = 0.0005 + iris_speed * 0.0022;
            let raw_delta = (target_auto_ev - smooth_auto_ev) * ema_alpha;
            smooth_auto_ev += raw_delta.clamp(-max_step, max_step);

            let shake_scale = p.camera_shake_intensity.clamp(0.05, 2.5);
            let shake_amt = if p.camera_shake {
                if on_kerb {
                    // Realistic rollcage kerb impact (~2.4 px at 1440p @ 100%, ~1.4 px @ 60%)
                    (0.0017 * shake_scale).clamp(0.0, 0.0048)
                } else if speed_kmh > 275.0 {
                    // Subtle high-speed aero buffeting (~0.7 px at 1440p @ 100%)
                    (0.0005 * shake_scale).clamp(0.0, 0.0016)
                } else {
                    0.0
                }
            } else {
                0.0
            };
            // #9 Realistic fine high-frequency RPM camera-mount vibration (~1.1 px at redline @ 100%, ZERO dizzying bounce)
            let rpm_scale = p.rpm_vibration_intensity.clamp(0.05, 2.5);
            let rpm_vib_amt = if p.rpm_vibration && rpm_frac > 0.45 {
                let rev_curve = ((rpm_frac - 0.45) / 0.55).clamp(0.0, 1.0);
                let load = 0.55 + 0.45 * throttle.clamp(0.0, 1.0);
                let redline_boost = if rpm_frac > 0.86 { 1.30 } else { 1.0 };
                (rev_curve * rev_curve * 0.00085 * load * redline_boost * rpm_scale).clamp(0.0, 0.0028)
            } else {
                0.0
            };
            // #9 G-Force smooth optical shift
            let target_gx = if p.gforce_shift {
                (g_lat * 0.0045).clamp(-0.016, 0.016)
            } else {
                0.0
            };
            let target_gy = if p.gforce_shift {
                (-g_long * 0.0035).clamp(-0.012, 0.012)
            } else {
                0.0
            };
            smooth_gx += (target_gx - smooth_gx) * 0.16;
            smooth_gy += (target_gy - smooth_gy) * 0.16;

            // #10 Auto Day -> Dusk -> Night -> Rain dynamic look adaptation
            let mut eff_warmth = p.warmth;
            let mut eff_contrast = p.contrast;
            let mut eff_bloom = p.bloom;
            let mut eff_flare = p.anamorphic_flare;
            let mut eff_clarity = p.clarity;
            if p.auto_weather_time_fx {
                let is_night = tod_sec >= 73800.0 || tod_sec < 19800.0;
                let is_dusk = (tod_sec >= 66600.0 && tod_sec < 73800.0) || (tod_sec >= 19800.0 && tod_sec < 25200.0);
                if is_night {
                    eff_warmth -= 0.18;
                    eff_contrast += 0.08;
                    eff_bloom = (eff_bloom + 0.25).min(1.0);
                    eff_flare = (eff_flare + 0.18).min(1.0);
                } else if is_dusk {
                    eff_warmth += 0.22;
                    eff_bloom = (eff_bloom + 0.16).min(1.0);
                    eff_flare = (eff_flare + 0.10).min(1.0);
                }
                if raining > 0.06 {
                    let rf = raining.clamp(0.0, 1.0);
                    eff_warmth -= 0.16 * rf;
                    eff_clarity = (eff_clarity + 0.16 * rf).min(1.0);
                    eff_bloom = (eff_bloom + 0.18 * rf).min(1.0);
                }
            }

            let cb = FxCBuffer {
                resolution: [width, height],
                time_sec: start.elapsed().as_secs_f32(),
                speed_kmh,
                contrast: eff_contrast,
                saturation: p.saturation,
                vibrance: p.vibrance,
                brightness: p.brightness,
                exposure: p.exposure,
                warmth: eff_warmth,
                tint: p.tint,
                aces_tonemap: p.aces_tonemap,
                cas_sharpen: p.cas_sharpen,
                chromatic_aberration: p.chromatic_aberration,
                speed_blur: p.speed_blur,
                vignette: p.vignette,
                film_grain: p.film_grain,
                scanlines: p.scanlines,
                lut_strength: p.lut_strength,
                lut_preset: p.lut_preset as f32,
                brake_g,
                shake_amt,
                has_custom_lut: if active.lut_srv.is_some() { 1.0 } else { 0.0 },
                speed_vignette: if p.speed_vignette { 1.0 } else { 0.0 },
                bloom: eff_bloom,
                halation: p.halation,
                lens_distortion: p.lens_distortion,
                clarity: eff_clarity,
                dehaze: p.dehaze,
                anamorphic_flare: eff_flare,
                lift: p.lift,
                gamma: p.gamma,
                gain: p.gain,
                auto_exposure: if p.auto_exposure { 1.0 } else { 0.0 },
                g_shift_x: smooth_gx,
                g_shift_y: smooth_gy,
                agx_tonemap: p.agx_tonemap,
                gi_bounce: p.gi_bounce,
                pro_mist: p.pro_mist,
                local_hdr: p.local_hdr,
                highlight_rolloff: p.highlight_rolloff,
                split_shadow_cool: p.split_shadow_cool,
                split_highlight_warm: p.split_highlight_warm,
                shadow_depth: p.shadow_depth,
                split_screen: p.split_screen,
                auto_ev_smooth: smooth_auto_ev,
                rpm_vib_amt,
                track_temp,
                pyramidal_bloom: p.pyramidal_bloom,
                grass_realism: p.grass_realism,
                sky_realism: p.sky_realism,
                sun_god_rays: p.sun_god_rays,
                film_35mm: p.film_35mm,
                heat_haze: p.heat_haze,
                temporal_motion_blur: p.temporal_motion_blur,
                has_prev_frame: if active.has_prev_frame { 1.0 } else { 0.0 },
                lumen_gi: p.lumen_gi,
                lumen_sky_bounce: p.lumen_sky_bounce,
                linear_color_space: if p.linear_color_space { 1.0 } else { 0.0 },
                color_space: p.color_space as f32,
                color_space_strength: p.color_space_strength,
                taa_antialias: p.taa_antialias,
                performance_mode: if p.performance_mode { 1.0 } else { 0.0 },
                fxaa_antialias: p.fxaa_antialias,
                cinematic_dof: p.cinematic_dof,
                dof_focus: p.dof_focus,
                long_exposure: p.long_exposure,
                has_accum: if active.has_accum { 1.0 } else { 0.0 },
                starburst: p.starburst,
                dirty_lens: p.dirty_lens,
                broadcast_sensor: p.broadcast_sensor,
                wet_reflections: p.wet_reflections,
                deband: p.deband,
                rain_amount: raining.clamp(0.0, 1.0),
                surface_blur: p.surface_blur,
                dpx_film: p.dpx_film,
                vhs_rf: p.vhs_rf,
                filmic_bleach: p.filmic_bleach,
                sepia_strength: p.sepia_strength,
                sepia_r: p.sepia_r,
                sepia_g: p.sepia_g,
                sepia_b: p.sepia_b,
                lr_red_sat: p.lr_red_sat,
                lr_red_exp: p.lr_red_exp,
                lr_green_sat: p.lr_green_sat,
                lr_green_exp: p.lr_green_exp,
                lr_blue_sat: p.lr_blue_sat,
                lr_blue_exp: p.lr_blue_exp,
                lr_yellow_sat: p.lr_yellow_sat,
                lr_yellow_exp: p.lr_yellow_exp,
                lr_aqua_hue: p.lr_aqua_hue,
                lr_black_level: p.lr_black_level,
            };

            unsafe {
                let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                if active
                    .ctx
                    .Map(&active.cbuffer, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut mapped))
                    .is_ok()
                {
                    std::ptr::copy_nonoverlapping(&cb, mapped.pData as *mut FxCBuffer, 1);
                    active.ctx.Unmap(&active.cbuffer, 0);
                }

                active.ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                active.ctx.VSSetShader(&active.vs, None);
                active.ctx.PSSetSamplers(0, Some(&[Some(active.sampler.clone())]));
                active.ctx.PSSetConstantBuffers(0, Some(&[Some(active.cbuffer.clone())]));

                // RealLongExposure / Camera Shutter accumulation pass (skipped in Performance Mode)
                if !p.performance_mode && p.long_exposure > 0.001 {
                    let read_idx = active.accum_idx;
                    let write_idx = 1 - read_idx;
                    let vp_acc = D3D11_VIEWPORT {
                        TopLeftX: 0.0,
                        TopLeftY: 0.0,
                        Width: width,
                        Height: height,
                        MinDepth: 0.0,
                        MaxDepth: 1.0,
                    };
                    active.ctx.PSSetShaderResources(0, Some(&[None, None, None, None, None, None, None]));
                    active.ctx.RSSetViewports(Some(&[vp_acc]));
                    active.ctx.OMSetRenderTargets(Some(&[Some(active.accum_rt[write_idx].clone())]), None);
                    active.ctx.PSSetShader(&active.ps_accum, None);
                    active.ctx.PSSetShaderResources(
                        0,
                        Some(&[
                            Some(active.copy_srv.clone()),
                            None,
                            None,
                            None,
                            None,
                            None,
                            Some(active.accum_srv[read_idx].clone()),
                        ]),
                    );
                    active.ctx.Draw(3, 0);
                    active.accum_idx = write_idx;
                    active.has_accum = true;
                } else {
                    active.has_accum = false;
                }

                // #1 Multi-Pass Dual-Kawase Pyramidal Bloom (skipped in Performance Mode)
                if !p.performance_mode && p.pyramidal_bloom > 0.001 {
                    let vp1 = D3D11_VIEWPORT {
                        TopLeftX: 0.0,
                        TopLeftY: 0.0,
                        Width: (width * 0.5).max(1.0),
                        Height: (height * 0.5).max(1.0),
                        MinDepth: 0.0,
                        MaxDepth: 1.0,
                    };
                    active.ctx.PSSetShaderResources(0, Some(&[None, None, None, None, None, None, None]));
                    active.ctx.RSSetViewports(Some(&[vp1]));
                    active.ctx.OMSetRenderTargets(Some(&[Some(active.bloom_rt1.clone())]), None);
                    active.ctx.PSSetShader(&active.ps_bloom_extract, None);
                    active.ctx.PSSetShaderResources(0, Some(&[Some(active.copy_srv.clone())]));
                    active.ctx.Draw(3, 0);

                    let vp2 = D3D11_VIEWPORT {
                        TopLeftX: 0.0,
                        TopLeftY: 0.0,
                        Width: (width * 0.25).max(1.0),
                        Height: (height * 0.25).max(1.0),
                        MinDepth: 0.0,
                        MaxDepth: 1.0,
                    };
                    active.ctx.PSSetShaderResources(0, Some(&[None, None, None, None, None, None, None]));
                    active.ctx.RSSetViewports(Some(&[vp2]));
                    active.ctx.OMSetRenderTargets(Some(&[Some(active.bloom_rt2.clone())]), None);
                    active.ctx.PSSetShader(&active.ps_bloom_blur, None);
                    active.ctx.PSSetShaderResources(0, Some(&[Some(active.bloom_srv1.clone())]));
                    active.ctx.Draw(3, 0);
                }

                // 🌟 Lumen-Style Multi-Scale Radiance Pyramid (skipped in Performance Mode)
                if !p.performance_mode && (p.lumen_gi > 0.001 || p.lumen_sky_bounce > 0.001) {
                    let vpr1 = D3D11_VIEWPORT {
                        TopLeftX: 0.0,
                        TopLeftY: 0.0,
                        Width: (width / 8.0).max(1.0),
                        Height: (height / 8.0).max(1.0),
                        MinDepth: 0.0,
                        MaxDepth: 1.0,
                    };
                    active.ctx.PSSetShaderResources(0, Some(&[None, None, None, None, None, None, None]));
                    active.ctx.RSSetViewports(Some(&[vpr1]));
                    active.ctx.OMSetRenderTargets(Some(&[Some(active.rad_rt1.clone())]), None);
                    active.ctx.PSSetShader(&active.ps_rad_down, None);
                    active.ctx.PSSetShaderResources(0, Some(&[Some(active.copy_srv.clone())]));
                    active.ctx.Draw(3, 0);

                    let vpr2 = D3D11_VIEWPORT {
                        TopLeftX: 0.0,
                        TopLeftY: 0.0,
                        Width: (width / 32.0).max(1.0),
                        Height: (height / 32.0).max(1.0),
                        MinDepth: 0.0,
                        MaxDepth: 1.0,
                    };
                    active.ctx.PSSetShaderResources(0, Some(&[None, None, None, None, None, None, None]));
                    active.ctx.RSSetViewports(Some(&[vpr2]));
                    active.ctx.OMSetRenderTargets(Some(&[Some(active.rad_rt2.clone())]), None);
                    active.ctx.PSSetShader(&active.ps_rad_wide, None);
                    active.ctx.PSSetShaderResources(0, Some(&[Some(active.rad_srv1.clone())]));
                    active.ctx.Draw(3, 0);
                }

                // Final Main Pass (Single-pass ultra-fast GPU path in Performance Mode!)
                let vp = D3D11_VIEWPORT {
                    TopLeftX: 0.0,
                    TopLeftY: 0.0,
                    Width: width,
                    Height: height,
                    MinDepth: 0.0,
                    MaxDepth: 1.0,
                };
                active.ctx.PSSetShaderResources(0, Some(&[None, None, None, None, None, None, None]));
                active.ctx.RSSetViewports(Some(&[vp]));
                active.ctx.OMSetRenderTargets(Some(&[Some(active.rtv.clone())]), None);
                active.ctx.PSSetShader(&active.ps, None);
                active.ctx.PSSetShaderResources(
                    0,
                    Some(&[
                        Some(active.copy_srv.clone()),
                        active.lut_srv.clone(),
                        Some(active.bloom_srv2.clone()),
                        Some(active.prev_srv.clone()),
                        Some(active.rad_srv1.clone()),
                        Some(active.rad_srv2.clone()),
                        Some(active.accum_srv[active.accum_idx].clone()),
                    ]),
                );
                active.ctx.Draw(3, 0);

                // Save current frame into prev_tex ONLY when Temporal Motion Blur or Smart TAA is active (skipped in Performance Mode)
                if !p.performance_mode && (p.temporal_motion_blur > 0.001 || p.taa_antialias > 0.001) {
                    active.ctx.CopyResource(&active.prev_tex, &active.copy_tex);
                    active.has_prev_frame = true;
                } else {
                    active.has_prev_frame = false;
                }
            }
            } // end if !turbo_bypass
            if let Some(t) = active.gpu_timer.as_mut() {
                t.mark(&active.ctx, crate::stage_timing::Mark::Fx);
            }

            // DLSS 5 Neural Rendering on NVIDIA (user's nvngx_dlssnr.dll): in place on the back buffer,
            // before Present, so MDT-FG and the FG worker get the enhanced frame too.
            crate::nr_nvidia::win::process_frame(
                &mut nvnr,
                &mut nvnr_failed_gen,
                &active.device,
                &active.ctx,
                &active.backbuf,
                (active.rect.right - active.rect.left).max(16) as u32,
                (active.rect.bottom - active.rect.top).max(16) as u32,
            );

            // OUT-OF-PROCESS ZERO-COPY VRAM WORKER PATH (DLSS 5 ON + MDT-FG 2x/3x/4x):
            // 1) Run DLSS 5 Neural Rendering EXACTLY ONCE per real frame on our hidden SEQUENTIAL swapchain.
            // 2) Zero-copy the DLSS-5-enhanced backbuffer into VRAM shared texture -> mdt-fg-worker presents 2x/3x/4x!
            if let Some(ref worker) = active.fg_worker {
                let pres_t0_us = crate::fg_worker::win::qpc_now_us();
                unsafe {
                    let _ = active.swapchain.Present(0, DXGI_PRESENT(0));
                }
                let frame_qpc = crate::fg_worker::win::qpc_now_us();
                let present_ms = frame_qpc.saturating_sub(pres_t0_us) as f64 / 1000.0;
                if let Some(t) = active.gpu_timer.as_mut() {
                    t.mark(&active.ctx, crate::stage_timing::Mark::Present);
                }
                let amf_packed = amf_opts_flag.load(std::sync::atomic::Ordering::Relaxed);
                let fg_eng = (amf_packed & 0xFF) as u8;
                let amf_prof = ((amf_packed >> 8) & 0xFF) as u8;
                let amf_perf = ((amf_packed >> 16) & 0x1) != 0;
                let amf_hud = ((amf_packed >> 24) & 0xFF) as f32 / 100.0;
                let sr_packed = sr_opts_flag.load(std::sync::atomic::Ordering::Relaxed);
                let sr_mode = (sr_packed & 0xFF) as u8;
                let sr_sharp = ((sr_packed >> 8) & 0xFF) as f32 / 100.0;
                worker.push_frame(
                    &active.ctx,
                    &active.backbuf,
                    fg_mult,
                    latency_boost,
                    adaptive_vsync,
                    fg_eng,
                    amf_prof,
                    amf_perf,
                    amf_hud,
                    sr_mode,
                    sr_sharp,
                    target_out_fps_x10,
                    frame_qpc,
                    ov_hwnd,
                    comp_hwnd,
                );
                if let Some(t) = active.gpu_timer.as_mut() {
                    t.mark(&active.ctx, crate::stage_timing::Mark::Handoff);
                }
                finish_timed_frame(
                    &mut active.gpu_timer,
                    &active.ctx,
                    &mut stage_stats,
                    &mut timing_report_at,
                    &status,
                    capture_backend,
                    &active.rect,
                    acquire_wait_ms,
                    capture_latency_ms,
                    present_ms,
                );
                if fps_timer.elapsed() >= Duration::from_millis(500) {
                    fps_timer = Instant::now();
                    let (w_fps, w_real, w_gen, w_low1, w_ms, w_max) = worker.read_stats();
                    if let Ok(mut st) = status.lock() {
                        st.fps = w_fps;
                        st.real_fps = w_real;
                        st.gen_fps = w_gen;
                        st.fps_1_low = w_low1;
                        st.frame_ms = w_ms;
                        st.frame_ms_max = w_max;
                        st.turbo_bypass = turbo_bypass;
                        st.fg_multiplier = fg_mult;
                        st.latency_boost = latency_boost;
                        st.running = true;
                    }
                }
                continue;
            }

            // Track real LMU frame pacing via 15-sample MEDIAN (completely immune to single-frame hiccups!)
            let real_now = Instant::now();
            real_frame_anchor = real_now;
            let real_dt_ms = (real_now.duration_since(last_real_frame).as_secs_f32() * 1000.0).clamp(2.0, 50.0);
            last_real_frame = real_now;
            real_dt_hist[real_dt_idx] = real_dt_ms;
            real_dt_idx = (real_dt_idx + 1) % real_dt_hist.len();
            let mut sorted_dt = real_dt_hist;
            sorted_dt.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let median_dt = sorted_dt[sorted_dt.len() / 2];
            avg_real_dt_ms = avg_real_dt_ms * 0.75 + median_dt * 0.25;

            let present_flags = if active.allow_tearing { DXGI_PRESENT_ALLOW_TEARING } else { DXGI_PRESENT(0) };

            // STRICTLY CHRONOLOGICAL PRESENTATION:
            // - When MDT-FG is OFF (or on the very first frame), present real frame N immediately.
            // - When MDT-FG >= 2 and we have prev (N-1), compute Optical Flow (N-1 -> N) first,
            //   present interpolated t = 1/M IMMEDIATELY (0ms wait!), and schedule remaining steps
            //   ending with exact real frame N (t = 1.0) so motion is ALWAYS monotonic (0.5 -> 1.0 -> 1.5 -> 2.0)!
            let mut presented_generated_here = false;
            let pres_t0_us = crate::fg_worker::win::qpc_now_us();
            unsafe {
                if fg_mult >= 2 {
                    if active.fg_has_prev {
                        active.ctx.CopyResource(&active.fg_prev_tex, &active.fg_curr_tex);
                    }
                    active.ctx.CopyResource(&active.fg_curr_tex, &active.backbuf);

                    if active.fg_has_prev {
                        let w_f = (active.rect.right - active.rect.left).max(1) as f32;
                        let h_f = (active.rect.bottom - active.rect.top).max(1) as f32;
                        let fw = (w_f / 8.0).max(16.0);
                        let fh = (h_f / 8.0).max(16.0);
                        let vp_flow = D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: fw, Height: fh, MinDepth: 0.0, MaxDepth: 1.0 };
                        let vp_full = D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: w_f, Height: h_f, MinDepth: 0.0, MaxDepth: 1.0 };

                        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                        if active.ctx.Map(&active.fg_cbuffer, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut mapped)).is_ok() {
                            let cb = FgCBuffer { inv_res: [1.0 / w_f, 1.0 / h_f], t: 1.0 / (fg_mult as f32), max_disp: 64.0 };
                            std::ptr::copy_nonoverlapping(&cb as *const FgCBuffer as *const u8, mapped.pData as *mut u8, std::mem::size_of::<FgCBuffer>());
                            active.ctx.Unmap(&active.fg_cbuffer, 0);
                        }

                        active.ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                        active.ctx.VSSetShader(&active.vs, None);
                        active.ctx.PSSetSamplers(0, Some(&[Some(active.sampler.clone())]));
                        active.ctx.PSSetConstantBuffers(0, Some(&[Some(active.fg_cbuffer.clone())]));

                        // Pass 1: Coarse-to-Fine Symmetric Optical Flow (N-1 -> N)
                        active.ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                        active.ctx.RSSetViewports(Some(&[vp_flow]));
                        active.ctx.OMSetRenderTargets(Some(&[Some(active.fg_flow_rt1.clone())]), None);
                        active.ctx.PSSetShader(&active.ps_fg_flow, None);
                        active.ctx.PSSetShaderResources(0, Some(&[Some(active.fg_prev_srv.clone()), Some(active.fg_curr_srv.clone())]));
                        active.ctx.Draw(3, 0);

                        // Pass 2: Static-Aware Edge-Preserving Joint Bilateral Flow Smoothing (both tPrev & tCurr bound!)
                        active.ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                        active.ctx.OMSetRenderTargets(Some(&[Some(active.fg_flow_rt2.clone())]), None);
                        active.ctx.PSSetShader(&active.ps_fg_smooth, None);
                        active.ctx.PSSetShaderResources(0, Some(&[Some(active.fg_prev_srv.clone()), Some(active.fg_curr_srv.clone()), Some(active.fg_flow_srv1.clone())]));
                        active.ctx.Draw(3, 0);

                        // Pass 3 (step 1, t = 1/fg_mult): Present first interpolated frame IMMEDIATELY!
                        active.ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                        active.ctx.RSSetViewports(Some(&[vp_full]));
                        active.ctx.OMSetRenderTargets(Some(&[Some(active.rtv.clone())]), None);
                        active.ctx.PSSetShader(&active.ps_fg_interp, None);
                        active.ctx.PSSetShaderResources(0, Some(&[
                            Some(active.fg_prev_srv.clone()),
                            Some(active.fg_curr_srv.clone()),
                            Some(active.fg_flow_srv2.clone()),
                        ]));
                        active.ctx.Draw(3, 0);
                        let _ = active.swapchain.Present(0, present_flags);
                        if latency_boost {
                            active.ctx.Flush();
                        }
                        presented_generated_here = true;

                        // Schedule remaining (fg_mult - 1) steps with 0.94 headroom for zero-collision silky pacing!
                        let step_ms = ((avg_real_dt_ms * 0.94) / fg_mult as f32).clamp(1.2, 18.0);
                        fg_gen_left = fg_mult - 1;
                        fg_gen_step = 2;
                        fg_next_gen_at = real_now + Duration::from_secs_f32(step_ms / 1000.0);
                    } else {
                        let _ = active.swapchain.Present(0, present_flags);
                        if latency_boost {
                            active.ctx.Flush();
                        }
                        fg_gen_left = 0;
                    }
                    active.fg_has_prev = true;
                } else {
                    let _ = active.swapchain.Present(0, present_flags);
                    if latency_boost {
                        active.ctx.Flush();
                    }
                    active.fg_has_prev = false;
                    fg_gen_left = 0;
                }
            }
            // In-process path: the "present" stage includes the FG flow/interp passes before Present.
            if let Some(t) = active.gpu_timer.as_mut() {
                t.mark(&active.ctx, crate::stage_timing::Mark::Present);
            }
            let present_ms = crate::fg_worker::win::qpc_now_us().saturating_sub(pres_t0_us) as f64 / 1000.0;
            finish_timed_frame(
                &mut active.gpu_timer,
                &active.ctx,
                &mut stage_stats,
                &mut timing_report_at,
                &status,
                capture_backend,
                &active.rect,
                acquire_wait_ms,
                capture_latency_ms,
                present_ms,
            );

            let now = Instant::now();
            let dt_ms = (now.duration_since(last_present).as_secs_f32() * 1000.0).clamp(0.5, 500.0);
            last_present = now;
            if frame_times_ms.len() >= 120 {
                frame_times_ms.remove(0);
            }
            frame_times_ms.push(dt_ms);

            frames += 1;
            if presented_generated_here {
                gen_frames += 1;
            } else {
                real_frames += 1;
            }
            if fps_timer.elapsed() >= Duration::from_millis(500) {
                let elapsed = fps_timer.elapsed().as_secs_f32();
                let fps = frames as f32 / elapsed;
                let r_fps = real_frames as f32 / elapsed;
                let g_fps = gen_frames as f32 / elapsed;
                frames = 0;
                real_frames = 0;
                gen_frames = 0;
                fps_timer = Instant::now();

                let (avg_ms, max_ms, low1_fps) = if !frame_times_ms.is_empty() {
                    let sum: f32 = frame_times_ms.iter().sum();
                    let avg = sum / frame_times_ms.len() as f32;
                    let mut sorted = frame_times_ms.clone();
                    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                    let max_v = *sorted.last().unwrap_or(&avg);
                    let idx99 = ((sorted.len() as f32 * 0.99) as usize).min(sorted.len() - 1);
                    let p99_ms = sorted[idx99].max(0.5);
                    (avg, max_v, 1000.0 / p99_ms)
                } else {
                    (0.0, 0.0, 0.0)
                };

                if let Ok(mut st) = status.lock() {
                    st.fps = (fps * 10.0).round() / 10.0;
                    st.real_fps = (r_fps * 10.0).round() / 10.0;
                    st.gen_fps = (g_fps * 10.0).round() / 10.0;
                    st.fps_1_low = (low1_fps * 10.0).round() / 10.0;
                    st.frame_ms = (avg_ms * 10.0).round() / 10.0;
                    st.frame_ms_max = (max_ms * 10.0).round() / 10.0;
                    st.turbo_bypass = turbo_bypass;
                    st.fg_multiplier = fg_mult;
                    st.latency_boost = latency_boost;
                    st.running = true;
                }
            }
        }
    }

    /// Renders a synthetic frame through PSMain on WARP, once neutral and once per effect, and prints
    /// how much each effect changes the image: `cargo test --lib fx_effects_change_the_image -- --ignored --nocapture`.
    #[cfg(test)]
    mod selftest {
        use super::*;
        use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_WARP;

        const FIELDS: [&str; 91] = ["resolution","time_sec","speed_kmh","contrast","saturation","vibrance","brightness","exposure","warmth","tint","aces_tonemap","cas_sharpen","chromatic_aberration","speed_blur","vignette","film_grain","scanlines","lut_strength","lut_preset","brake_g","shake_amt","has_custom_lut","speed_vignette","bloom","halation","lens_distortion","clarity","dehaze","anamorphic_flare","lift","gamma","gain","auto_exposure","g_shift_x","g_shift_y","agx_tonemap","gi_bounce","pro_mist","local_hdr","highlight_rolloff","split_shadow_cool","split_highlight_warm","shadow_depth","split_screen","auto_ev_smooth","rpm_vib_amt","track_temp","pyramidal_bloom","grass_realism","sky_realism","sun_god_rays","film_35mm","heat_haze","temporal_motion_blur","has_prev_frame","lumen_gi","lumen_sky_bounce","linear_color_space","color_space","color_space_strength","taa_antialias","performance_mode","fxaa_antialias","cinematic_dof","dof_focus","long_exposure","has_accum","starburst","dirty_lens","broadcast_sensor","wet_reflections","deband","rain_amount","surface_blur","dpx_film","vhs_rf","filmic_bleach","sepia_strength","sepia_r","sepia_g","sepia_b","lr_red_sat","lr_red_exp","lr_green_sat","lr_green_exp","lr_blue_sat","lr_blue_exp","lr_yellow_sat","lr_yellow_exp","lr_aqua_hue","lr_black_level"];
        const W: u32 = 320;
        const H: u32 = 180;

        /// Float slot of a field (resolution takes two).
        fn slot(name: &str) -> usize {
            let i = FIELDS.iter().position(|f| *f == name).unwrap();
            if i == 0 { 0 } else { i + 1 }
        }

        /// Sky, sun, grass, asphalt with a kerb, saturated blocks: something for every effect to act on.
        fn pattern(shift: i32) -> Vec<u8> {
            let mut px = vec![0u8; (W * H * 4) as usize];
            for y in 0..H as i32 {
                for x in 0..W as i32 {
                    let xs = (x + shift).rem_euclid(W as i32);
                    let (mut r, mut g, mut b) = if y < 70 {
                        (90 + y, 150 + y, 230)
                    } else if y < 100 {
                        (60, 140 + (xs % 7) * 6, 50)
                    } else {
                        let k = 70 + ((xs / 4 + y / 4) % 2) * 12;
                        (k, k, k + 4)
                    };
                    if y > 150 && (xs / 20) % 2 == 0 { (r, g, b) = (220, 30, 30); }
                    let dx = xs - 250; let dy = y - 25;
                    if dx * dx + dy * dy < 120 { (r, g, b) = (255, 250, 230); }
                    if (40..80).contains(&xs) && (110..140).contains(&y) { (r, g, b) = (240, 200, 20); }
                    if (100..140).contains(&xs) && (110..140).contains(&y) { (r, g, b) = (20, 200, 210); }
                    let i = ((y as u32 * W + x as u32) * 4) as usize;
                    px[i] = r.clamp(0, 255) as u8; px[i + 1] = g.clamp(0, 255) as u8; px[i + 2] = b.clamp(0, 255) as u8; px[i + 3] = 255;
                }
            }
            px
        }

        unsafe fn tex2d(dev: &ID3D11Device, data: &[u8]) -> ID3D11ShaderResourceView {
            let desc = D3D11_TEXTURE2D_DESC { Width: W, Height: H, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_R8G8B8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32, ..Default::default() };
            let init = D3D11_SUBRESOURCE_DATA { pSysMem: data.as_ptr() as *const c_void, SysMemPitch: W * 4, SysMemSlicePitch: 0 };
            let mut t = None;
            dev.CreateTexture2D(&desc, Some(&init), Some(&mut t)).unwrap();
            let mut v = None;
            dev.CreateShaderResourceView(&t.unwrap(), None, Some(&mut v)).unwrap();
            v.unwrap()
        }

        #[test]
        #[ignore]
        fn fx_effects_change_the_image() {
            unsafe {
                let mut dev = None; let mut ctx = None;
                D3D11CreateDevice(None, D3D_DRIVER_TYPE_WARP, windows::Win32::Foundation::HMODULE::default(), D3D11_CREATE_DEVICE_FLAG(0), None, D3D11_SDK_VERSION, Some(&mut dev), None, Some(&mut ctx)).unwrap();
                let (dev, ctx): (ID3D11Device, ID3D11DeviceContext) = (dev.unwrap(), ctx.unwrap());
                let vs_b = compile_shader(s!("VSMain"), s!("vs_5_0")).unwrap();
                let ps_b = compile_shader(s!("PSMain"), s!("ps_5_0")).unwrap();
                let mut vs = None; dev.CreateVertexShader(&vs_b, None, Some(&mut vs)).unwrap();
                let mut ps = None; dev.CreatePixelShader(&ps_b, None, Some(&mut ps)).unwrap();
                let src = tex2d(&dev, &pattern(0));
                let prev = tex2d(&dev, &pattern(6));
                // identity 2x2x2 3D LUT
                let lut: Vec<u8> = (0..8).flat_map(|i| [((i & 1) * 255) as u8, (((i >> 1) & 1) * 255) as u8, (((i >> 2) & 1) * 255) as u8, 255]).collect();
                let d3 = D3D11_TEXTURE3D_DESC { Width: 2, Height: 2, Depth: 2, MipLevels: 1, Format: DXGI_FORMAT_R8G8B8A8_UNORM, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32, ..Default::default() };
                let init = D3D11_SUBRESOURCE_DATA { pSysMem: lut.as_ptr() as *const c_void, SysMemPitch: 8, SysMemSlicePitch: 16 };
                let mut t3 = None; dev.CreateTexture3D(&d3, Some(&init), Some(&mut t3)).unwrap();
                let mut lut_srv = None; dev.CreateShaderResourceView(&t3.unwrap(), None, Some(&mut lut_srv)).unwrap();
                let sd = D3D11_SAMPLER_DESC { Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR, AddressU: D3D11_TEXTURE_ADDRESS_CLAMP, AddressV: D3D11_TEXTURE_ADDRESS_CLAMP, AddressW: D3D11_TEXTURE_ADDRESS_CLAMP, MaxLOD: f32::MAX, ..Default::default() };
                let mut samp = None; dev.CreateSamplerState(&sd, Some(&mut samp)).unwrap();
                let rd = D3D11_TEXTURE2D_DESC { Width: W, Height: H, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_R8G8B8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32, ..Default::default() };
                let mut rt = None; dev.CreateTexture2D(&rd, None, Some(&mut rt)).unwrap(); let rt = rt.unwrap();
                let mut rtv = None; dev.CreateRenderTargetView(&rt, None, Some(&mut rtv)).unwrap();
                let sdsc = D3D11_TEXTURE2D_DESC { Usage: D3D11_USAGE_STAGING, BindFlags: 0, CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32, ..rd };
                let mut stg = None; dev.CreateTexture2D(&sdsc, None, Some(&mut stg)).unwrap(); let stg = stg.unwrap();
                let nfl = std::mem::size_of::<FxCBuffer>() / 4;
                let cbd = D3D11_BUFFER_DESC { ByteWidth: (nfl * 4) as u32, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32, ..Default::default() };
                let mut cb = None; dev.CreateBuffer(&cbd, None, Some(&mut cb)).unwrap(); let cb = cb.unwrap();

                let render = |vals: &Vec<f32>| -> Vec<u8> {
                    ctx.UpdateSubresource(&cb, 0, None, vals.as_ptr() as *const c_void, 0, 0);
                    ctx.OMSetRenderTargets(Some(&[rtv.clone()]), None);
                    ctx.RSSetViewports(Some(&[D3D11_VIEWPORT { Width: W as f32, Height: H as f32, MaxDepth: 1.0, ..Default::default() }]));
                    ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                    ctx.VSSetShader(vs.as_ref(), None);
                    ctx.PSSetShader(ps.as_ref(), None);
                    ctx.PSSetConstantBuffers(0, Some(&[Some(cb.clone())]));
                    ctx.PSSetSamplers(0, Some(&[samp.clone()]));
                    ctx.PSSetShaderResources(0, Some(&[Some(src.clone()), lut_srv.clone(), Some(src.clone()), Some(prev.clone()), Some(src.clone()), Some(src.clone()), Some(prev.clone())]));
                    ctx.Draw(3, 0);
                    ctx.CopyResource(&stg, &rt);
                    let mut m = D3D11_MAPPED_SUBRESOURCE::default();
                    ctx.Map(&stg, 0, D3D11_MAP_READ, 0, Some(&mut m)).unwrap();
                    let mut out = vec![0u8; (W * H * 4) as usize];
                    for y in 0..H as usize {
                        std::ptr::copy_nonoverlapping((m.pData as *const u8).add(y * m.RowPitch as usize), out.as_mut_ptr().add(y * W as usize * 4), W as usize * 4);
                    }
                    ctx.Unmap(&stg, 0);
                    out
                };
                // 99th percentile of the per-pixel change: local effects (sun, lens) show here.
                let p99 = |a: &[u8], b: &[u8]| -> f64 {
                    let mut v: Vec<f64> = a.chunks(4).zip(b.chunks(4)).map(|(x, y)| (0..3).map(|c| (x[c] as f64 - y[c] as f64).abs()).sum::<f64>() / 3.0).collect();
                    v.sort_by(|x, y| x.partial_cmp(y).unwrap());
                    v[(v.len() as f64 * 0.99) as usize]
                };
                let diff = |a: &[u8], b: &[u8]| -> f64 {
                    a.iter().zip(b).enumerate().filter(|(i, _)| i % 4 != 3).map(|(_, (x, y))| (*x as f64 - *y as f64).abs()).sum::<f64>() / (W * H * 3) as f64
                };

                let mut base = vec![0f32; nfl];
                base[0] = W as f32; base[1] = H as f32;
                for (k, v) in [("time_sec", 5.0), ("speed_kmh", 0.0), ("contrast", 1.0), ("saturation", 1.0), ("brightness", 1.0), ("gamma", 1.0), ("gain", 1.0), ("sepia_r", 1.0), ("sepia_g", 1.0), ("sepia_b", 1.0), ("color_space_strength", 1.0), ("dof_focus", 0.5), ("track_temp", 30.0), ("has_prev_frame", 1.0), ("has_accum", 1.0)] {
                    base[slot(k)] = v;
                }
                let neutral = render(&base);
                println!("neutro vs entrada: {:.2}", diff(&neutral, &pattern(0)));

                // (effect, extra fields set with it)
                let tests: Vec<(&str, f32, Vec<(&str, f32)>)> = vec![
                    ("contrast", 1.5, vec![]), ("saturation", 1.6, vec![]), ("vibrance", 0.8, vec![]), ("brightness", 1.3, vec![]), ("exposure", 0.5, vec![]),
                    ("warmth", 0.7, vec![]), ("tint", 0.7, vec![]), ("aces_tonemap", 1.0, vec![]), ("cas_sharpen", 1.0, vec![]), ("chromatic_aberration", 1.0, vec![]),
                    ("speed_blur", 1.0, vec![("speed_kmh", 280.0)]), ("vignette", 0.8, vec![]), ("film_grain", 0.35, vec![]), ("scanlines", 0.35, vec![]),
                    ("lut_preset", 1.0, vec![("lut_strength", 1.0)]), ("lut_preset", 2.0, vec![("lut_strength", 1.0)]), ("lut_preset", 3.0, vec![("lut_strength", 1.0)]), ("lut_preset", 4.0, vec![("lut_strength", 1.0)]), ("lut_preset", 5.0, vec![("lut_strength", 1.0)]),
                    ("brake_g", 1.0, vec![]), ("shake_amt", 1.0, vec![]), ("speed_vignette", 1.0, vec![("speed_kmh", 280.0)]),
                    ("bloom", 1.0, vec![]), ("halation", 1.0, vec![]), ("lens_distortion", 1.0, vec![]), ("clarity", 1.0, vec![]), ("dehaze", 1.0, vec![]), ("anamorphic_flare", 1.0, vec![]),
                    ("lift", 0.15, vec![]), ("gamma", 1.3, vec![]), ("gain", 1.3, vec![]), ("auto_exposure", 1.0, vec![("auto_ev_smooth", 1.0)]), ("g_shift_x", 0.5, vec![]),
                    ("agx_tonemap", 1.0, vec![]), ("gi_bounce", 1.0, vec![]), ("pro_mist", 1.0, vec![]), ("local_hdr", 1.0, vec![]), ("highlight_rolloff", 1.0, vec![]),
                    ("split_shadow_cool", 1.0, vec![]), ("split_highlight_warm", 1.0, vec![]), ("shadow_depth", 1.0, vec![]), ("split_screen", 0.5, vec![]),
                    ("rpm_vib_amt", 1.0, vec![]), ("pyramidal_bloom", 1.0, vec![]), ("grass_realism", 1.0, vec![]), ("sky_realism", 1.0, vec![]), ("sun_god_rays", 1.0, vec![]),
                    ("film_35mm", 1.0, vec![]), ("heat_haze", 1.0, vec![("speed_kmh", 120.0)]), ("temporal_motion_blur", 1.0, vec![]), ("lumen_gi", 1.0, vec![]), ("lumen_sky_bounce", 1.0, vec![]),
                    ("linear_color_space", 1.0, vec![]), ("color_space", 1.0, vec![]), ("color_space", 2.0, vec![]), ("taa_antialias", 1.0, vec![]), ("fxaa_antialias", 1.0, vec![]),
                    ("cinematic_dof", 1.0, vec![]), ("long_exposure", 1.0, vec![]), ("starburst", 1.0, vec![]), ("dirty_lens", 1.0, vec![]), ("broadcast_sensor", 1.0, vec![]),
                    ("wet_reflections", 1.0, vec![]), ("deband", 1.0, vec![]), ("rain_amount", 1.0, vec![]), ("surface_blur", 1.0, vec![]), ("dpx_film", 1.0, vec![]), ("vhs_rf", 1.0, vec![]),
                    ("filmic_bleach", 1.0, vec![]), ("sepia_strength", 1.0, vec![("sepia_r", 1.0), ("sepia_g", 0.8), ("sepia_b", 0.6)]),
                    ("lr_red_sat", 0.8, vec![]), ("lr_red_exp", 0.8, vec![]), ("lr_green_sat", 0.8, vec![]), ("lr_green_exp", 0.8, vec![]), ("lr_blue_sat", 0.8, vec![]), ("lr_blue_exp", 0.8, vec![]),
                    ("lr_yellow_sat", 0.8, vec![]), ("lr_yellow_exp", 0.8, vec![]), ("lr_aqua_hue", 0.8, vec![]), ("lr_black_level", 0.15, vec![]),
                ];
                let mut dead = Vec::new();
                for (k, v, extra) in &tests {
                    let mut vals = base.clone();
                    vals[slot(k)] = *v;
                    for (ek, ev) in extra { vals[slot(ek)] = *ev; }
                    let out = render(&vals);
                    let d = diff(&out, &neutral);
                    let pk = p99(&out, &neutral);
                    let mark = if pk < 6.0 { dead.push(format!("{k}={v}")); "  <-- APENAS SE NOTA" } else { "" };
                    println!("{:<24} {:>5} -> media {:>6.2}  p99 {:>6.1}{}", k, v, d, pk, mark);
                }
                println!("\nSIN EFECTO VISIBLE ({}): {}", dead.len(), dead.join(", "));
            }
        }

        /// Renders a real screenshot through the FX shader with a set of values, to compare
        /// presets against reference onboards. MDT_FX_IN = RGBA PNG, MDT_FX_PARAMS = lines
        /// "shader_field=value", MDT_FX_OUT = PNG written. Run with --ignored.
        #[test]
        #[ignore]
        fn fx_preview_on_a_screenshot() {
            let (Ok(inp), Ok(params), Ok(outp)) = (std::env::var("MDT_FX_IN"), std::env::var("MDT_FX_PARAMS"), std::env::var("MDT_FX_OUT")) else {
                return;
            };
            let dec = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(&inp).unwrap()));
            let mut reader = dec.read_info().unwrap();
            let mut buf = vec![0u8; reader.output_buffer_size().unwrap()];
            let info = reader.next_frame(&mut buf).unwrap();
            assert_eq!(info.color_type, png::ColorType::Rgba, "PNG must be RGBA");
            let (w, h) = (info.width, info.height);
            let px = &buf[..(w * h * 4) as usize];
            unsafe {
                let mut dev = None; let mut ctx = None;
                D3D11CreateDevice(None, D3D_DRIVER_TYPE_WARP, windows::Win32::Foundation::HMODULE::default(), D3D11_CREATE_DEVICE_FLAG(0), None, D3D11_SDK_VERSION, Some(&mut dev), None, Some(&mut ctx)).unwrap();
                let (dev, ctx): (ID3D11Device, ID3D11DeviceContext) = (dev.unwrap(), ctx.unwrap());
                let vs_b = compile_shader(s!("VSMain"), s!("vs_5_0")).unwrap();
                let ps_b = compile_shader(s!("PSMain"), s!("ps_5_0")).unwrap();
                let mut vs = None; dev.CreateVertexShader(&vs_b, None, Some(&mut vs)).unwrap();
                let mut ps = None; dev.CreatePixelShader(&ps_b, None, Some(&mut ps)).unwrap();
                let desc = D3D11_TEXTURE2D_DESC { Width: w, Height: h, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_R8G8B8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32, ..Default::default() };
                let init = D3D11_SUBRESOURCE_DATA { pSysMem: px.as_ptr() as *const c_void, SysMemPitch: w * 4, SysMemSlicePitch: 0 };
                let mut t = None; dev.CreateTexture2D(&desc, Some(&init), Some(&mut t)).unwrap();
                let mut src = None; dev.CreateShaderResourceView(&t.unwrap(), None, Some(&mut src)).unwrap(); let src = src.unwrap();
                let lut: Vec<u8> = (0..8).flat_map(|i| [((i & 1) * 255) as u8, (((i >> 1) & 1) * 255) as u8, (((i >> 2) & 1) * 255) as u8, 255]).collect();
                let d3 = D3D11_TEXTURE3D_DESC { Width: 2, Height: 2, Depth: 2, MipLevels: 1, Format: DXGI_FORMAT_R8G8B8A8_UNORM, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32, ..Default::default() };
                let li = D3D11_SUBRESOURCE_DATA { pSysMem: lut.as_ptr() as *const c_void, SysMemPitch: 8, SysMemSlicePitch: 16 };
                let mut t3 = None; dev.CreateTexture3D(&d3, Some(&li), Some(&mut t3)).unwrap();
                let mut lut_srv = None; dev.CreateShaderResourceView(&t3.unwrap(), None, Some(&mut lut_srv)).unwrap();
                let sd = D3D11_SAMPLER_DESC { Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR, AddressU: D3D11_TEXTURE_ADDRESS_CLAMP, AddressV: D3D11_TEXTURE_ADDRESS_CLAMP, AddressW: D3D11_TEXTURE_ADDRESS_CLAMP, MaxLOD: f32::MAX, ..Default::default() };
                let mut samp = None; dev.CreateSamplerState(&sd, Some(&mut samp)).unwrap();
                let rd = D3D11_TEXTURE2D_DESC { BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32, ..desc };
                let mut rt = None; dev.CreateTexture2D(&rd, None, Some(&mut rt)).unwrap(); let rt = rt.unwrap();
                let mut rtv = None; dev.CreateRenderTargetView(&rt, None, Some(&mut rtv)).unwrap();
                let sdsc = D3D11_TEXTURE2D_DESC { Usage: D3D11_USAGE_STAGING, BindFlags: 0, CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32, ..rd };
                let mut stg = None; dev.CreateTexture2D(&sdsc, None, Some(&mut stg)).unwrap(); let stg = stg.unwrap();
                let nfl = std::mem::size_of::<FxCBuffer>() / 4;
                let cbd = D3D11_BUFFER_DESC { ByteWidth: (nfl * 4) as u32, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32, ..Default::default() };
                let mut cb = None; dev.CreateBuffer(&cbd, None, Some(&mut cb)).unwrap(); let cb = cb.unwrap();
                let mut vals = vec![0f32; nfl];
                vals[0] = w as f32; vals[1] = h as f32;
                for (k, v) in [("time_sec", 5.0), ("contrast", 1.0), ("saturation", 1.0), ("brightness", 1.0), ("gamma", 1.0), ("gain", 1.0), ("sepia_r", 1.0), ("sepia_g", 1.0), ("sepia_b", 1.0), ("color_space_strength", 1.0), ("dof_focus", 0.5), ("track_temp", 30.0), ("auto_ev_smooth", 1.0)] {
                    vals[slot(k)] = v;
                }
                for line in std::fs::read_to_string(&params).unwrap().lines() {
                    if let Some((k, v)) = line.split_once('=') {
                        if FIELDS.contains(&k.trim()) {
                            vals[slot(k.trim())] = v.trim().parse().unwrap();
                        }
                    }
                }
                ctx.UpdateSubresource(&cb, 0, None, vals.as_ptr() as *const c_void, 0, 0);
                ctx.OMSetRenderTargets(Some(&[rtv.clone()]), None);
                ctx.RSSetViewports(Some(&[D3D11_VIEWPORT { Width: w as f32, Height: h as f32, MaxDepth: 1.0, ..Default::default() }]));
                ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                ctx.VSSetShader(vs.as_ref(), None);
                ctx.PSSetShader(ps.as_ref(), None);
                ctx.PSSetConstantBuffers(0, Some(&[Some(cb.clone())]));
                ctx.PSSetSamplers(0, Some(&[samp.clone()]));
                ctx.PSSetShaderResources(0, Some(&[Some(src.clone()), lut_srv.clone(), Some(src.clone()), Some(src.clone()), Some(src.clone()), Some(src.clone()), Some(src.clone())]));
                ctx.Draw(3, 0);
                ctx.CopyResource(&stg, &rt);
                let mut m = D3D11_MAPPED_SUBRESOURCE::default();
                ctx.Map(&stg, 0, D3D11_MAP_READ, 0, Some(&mut m)).unwrap();
                let mut out = vec![0u8; (w * h * 4) as usize];
                for y in 0..h as usize {
                    std::ptr::copy_nonoverlapping((m.pData as *const u8).add(y * m.RowPitch as usize), out.as_mut_ptr().add(y * w as usize * 4), w as usize * 4);
                }
                ctx.Unmap(&stg, 0);
                let f = std::fs::File::create(&outp).unwrap();
                let mut enc = png::Encoder::new(std::io::BufWriter::new(f), w, h);
                enc.set_color(png::ColorType::Rgba);
                enc.set_depth(png::BitDepth::Eight);
                enc.write_header().unwrap().write_image_data(&out).unwrap();
            }
        }
    }

}
