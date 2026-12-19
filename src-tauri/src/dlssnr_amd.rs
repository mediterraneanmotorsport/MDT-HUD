//! External integration of `DLSSNR-AMD` (NVIDIA DLSS 5 Neural Rendering on AMD RDNA4/RDNA3 via Vulkan ACO)
//! inside MDT-HUD's own DirectX 11 post-processing host (`fx_engine.rs`).
//!
//! 100% external — ZERO files in Le Mans Ultimate's directory and ZERO DLL injection into the game.
//! `dlssnr-amd.asi` hooks ONLY `MDT-HUD.exe`'s own `IDXGISwapChain::Present`, running DLSS 5 NR on the
//! captured frame before presentation while the HUD overlay stays razor-sharp above it.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DlssNrConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_model")]
    pub model: String,
    /// 0 = Quality, 1 = Balanced, 2 = Performance, 3 = Ultra Performance
    #[serde(default = "default_opt_layers")]
    pub optimized_layers: u8,
    /// 0.0 ..= 2.0
    #[serde(default = "default_one")]
    pub intensity: f32,
    /// 0 = Standard, 1 = Natural, 2 = Cinematic
    #[serde(default)]
    pub style: u8,
    /// 0.0 ..= 2.0
    #[serde(default = "default_one")]
    pub local_tone: f32,
    /// 0.0 ..= 2.0
    #[serde(default = "default_one")]
    pub local_structure: f32,
    /// 0.33 ..= 1.0
    #[serde(default = "default_one")]
    pub resolution_scale: f32,
    /// 0 = auto (edge-aware), 1 = edge-aware, 2 = classic, 3 = edge-aware + area downscale (best for SDR)
    #[serde(default = "default_look_upsample")]
    pub look_upsample: u8,
    /// 1 ..= 4
    #[serde(default = "default_passes")]
    pub passes: u8,
    /// "switch" | "always" | "cost" | "off"
    #[serde(default = "default_osd")]
    pub osd: String,
    /// When true, bypasses MDT-FX HLSL pixel shader completely (<0.1ms direct GPU copy into SwapChain for max FPS)
    #[serde(default = "default_true")]
    pub turbo_bypass: bool,
    /// When true, uses [wilsjo2] SpatialCompression (foveated auto: full sharpness in center, compressed edges)
    #[serde(default)]
    pub foveated_219: bool,
    // --- Fast Passes (1x network cost, multi-pass look!) ---
    #[serde(default)]
    pub fast_passes: bool,
    /// 1.0 ..= 6.0 (equivalent legacy passes strength at 1x GPU cost)
    #[serde(default = "default_fast_passes_str")]
    pub fast_passes_strength: f32,
    /// 0.0 ..= 2.0 (fine detail amplification in fast extrapolation)
    #[serde(default)]
    pub fast_passes_fine: f32,
    #[serde(default = "default_true")]
    pub fast_passes_halo_limit: bool,
    // --- Zero-cost Neural Look fine-tuning (NRLookMode = 1) ---
    #[serde(default)]
    pub look_mode: bool,
    /// 0.0 ..= 2.0 (fine texture/asphalt/carbon detail)
    #[serde(default = "default_one")]
    pub look_detail: f32,
    /// 0.0 ..= 2.0 (broad global lighting change)
    #[serde(default = "default_one")]
    pub look_tone: f32,
    /// 0.0 ..= 2.0 (neural color shift)
    #[serde(default = "default_one")]
    pub look_colour: f32,
    /// 0.0 ..= 2.0 (effect in shadows / cockpit)
    #[serde(default = "default_one")]
    pub look_shadows: f32,
    /// 0.0 ..= 2.0 (effect in highlights / sky / headlights)
    #[serde(default = "default_one")]
    pub look_highlights: f32,
    /// 0.0 ..= 1.0 (reduces dark halos around bright cars/kerbs)
    #[serde(default)]
    pub look_halo: f32,
    /// 0 = near-black only, 1 = all areas (deep blacks), 2 = smooth transition
    #[serde(default)]
    pub sdr_black_restore: u8,
    /// true = NVIDIA default per-frame noise, false = fixed seed (less distant asphalt shimmer)
    #[serde(default = "default_true")]
    pub noise_every_frame: bool,
    /// Native DX11 GPU Optical Flow Multi-Frame Generation: 1 = OFF, 2 = 2x, 3 = 3x, 4 = 4x
    #[serde(default = "default_passes")]
    pub fg_multiplier: u8,
    /// Windows 1ms timer + THREAD_PRIORITY_HIGHEST + zero-queue GPU Flush (MDT Low-Latency Boost)
    #[serde(default = "default_true")]
    pub latency_boost: bool,
    /// Built-in precision Base FPS Stabilizer/Limiter (0 = Auto-Hz, 999 = Libre, or 60/72/80/90/120)
    #[serde(default)]
    pub base_fps_cap: u16,
    /// MDT-FG Engine: 0 = FFX Piramidal DX11, 1 = AMD AMF FRC Hardware (amfrt64.dll)
    #[serde(default)]
    pub fg_engine: u8,
    /// AMD AMF FRC Profile: 0 = Low, 1 = High, 2 = Super (recommended on RX 9070 XT / 1440p+)
    #[serde(default = "default_amf_profile")]
    pub amf_profile: u8,
    /// AMD AMF FRC MV search mode: false = Native (sharpest), true = Performance
    #[serde(default)]
    pub amf_perf_search: bool,
    /// Static Cockpit/HUD native-res protection for AMD AMF FRC (0.0..=1.0, default 0.55)
    #[serde(default = "default_amf_hud_protect")]
    pub amf_hud_protect: f32,
    /// Intel XeSS-FG: present with V-Sync (Present(1,0)) instead of FreeSync + tearing. Off by default.
    #[serde(default)]
    pub xess_vsync: bool,
    /// Super Resolution mode: 0 = OFF, 1 = AMD VideoSR 1.1 (AMF), 2 = AMD FSR 1.0 (AMF), 3 = NVIDIA NIS / CAS
    #[serde(default)]
    pub sr_mode: u8,
    /// Super Resolution sharpness (0.0..=1.0, default 0.50)
    #[serde(default = "default_sr_sharpness")]
    pub sr_sharpness: f32,
    /// NVIDIA: path of the user's nvngx_dlssnr.dll.
    #[serde(default)]
    pub nvidia_dll_path: String,
    /// NVIDIA: -1 auto, 0 original model, 1 community quality, 2 community performance.
    #[serde(default = "default_nv_preset")]
    pub nvidia_preset: i32,
    /// NVIDIA: run the network 1 frame in N (1, 2 or 3).
    #[serde(default = "default_nv_interval")]
    pub nvidia_interval: i32,
}

fn default_amf_profile() -> u8 {
    2
}
fn default_amf_hud_protect() -> f32 {
    0.55
}
fn default_sr_sharpness() -> f32 {
    0.50
}

fn default_fast_passes_str() -> f32 {
    2.2
}

fn default_nv_interval() -> i32 {
    1
}

fn default_nv_preset() -> i32 {
    -1
}

/// True for the RTX tiers that run DLSS 5 through nr_nvidia.rs instead of DLSSNR-AMD.
pub fn is_nvidia_tier(tier: &str) -> bool {
    tier.starts_with("nvidia")
}

fn default_true() -> bool {
    true
}

fn default_model() -> String {
    "CC_SMALL_FP8".to_string()
}
fn default_opt_layers() -> u8 {
    3
}
fn default_one() -> f32 {
    1.0
}
fn default_look_upsample() -> u8 {
    3
}
fn default_passes() -> u8 {
    1
}
fn default_osd() -> String {
    "switch".to_string()
}

impl Default for DlssNrConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            model: default_model(),
            optimized_layers: default_opt_layers(),
            intensity: 1.0,
            style: 0,
            local_tone: 1.0,
            local_structure: 1.0,
            resolution_scale: 0.58,
            look_upsample: 3,
            passes: 1,
            osd: default_osd(),
            turbo_bypass: true,
            foveated_219: false,
            fast_passes: false,
            fast_passes_strength: 2.2,
            fast_passes_fine: 0.35,
            fast_passes_halo_limit: true,
            look_mode: false,
            look_detail: 1.0,
            look_tone: 1.0,
            look_colour: 1.0,
            look_shadows: 1.0,
            look_highlights: 1.0,
            look_halo: 0.0,
            sdr_black_restore: 0,
            noise_every_frame: true,
            fg_multiplier: 1,
            latency_boost: true,
            base_fps_cap: 0,
            fg_engine: 0,
            amf_profile: 2,
            amf_perf_search: false,
            amf_hud_protect: 0.55,
            xess_vsync: false,
            sr_mode: 0,
            sr_sharpness: 0.50,
            nvidia_dll_path: String::new(),
            nvidia_preset: -1,
            nvidia_interval: 1,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DlssNrStatus {
    pub installed: bool,
    pub loaded: bool,
    pub enabled: bool,
    pub install_dir: String,
    pub available_models: Vec<String>,
    pub detected_package_dir: Option<String>,
    pub detected_nvngx_dll: Option<String>,
    pub gpu_ms: f32,
    pub last_log_lines: Vec<String>,
    pub last_error: String,
    /// Graphics adapters found (DXGI), e.g. "NVIDIA GeForce RTX 3070".
    pub gpu_names: Vec<String>,
    /// "nvidia50" | "nvidia40" | "nvidia30" | "nvidia20" (NVIDIA path) | "rdna4" | "rdna3" (DLSSNR-AMD)
    /// | "unsupported" | "unknown".
    pub gpu_support: String,
    /// DLSS 5 on NVIDIA (our host + the user's nvngx_dlssnr.dll).
    pub nvidia: crate::nr_nvidia::NvNrStatus,
}

static ASI_LOADED: AtomicBool = AtomicBool::new(false);
static ASI_LOAD_RESULT: OnceLock<Result<(), String>> = OnceLock::new();
static LAST_ERROR: OnceLock<Mutex<String>> = OnceLock::new();
static CURRENT_ENABLED: AtomicBool = AtomicBool::new(false);
static GPU_INFO: OnceLock<(Vec<String>, String)> = OnceLock::new();

/// Which DLSSNR-AMD tier a GPU name falls in. Only AMD RDNA4 (RX 9000) and RDNA3 (RX 7000, Radeon
/// 700M / 800M / 8000S) are supported by the package; NVIDIA, Intel and older Radeons are not.
fn classify_gpu(vendor: u32, name: &str) -> &'static str {
    let n = name.to_lowercase();
    if vendor == 0x10de {
        // NVIDIA: DLSS 5 through the user's nvngx_dlssnr.dll (nr_nvidia.rs). RTX only.
        return if n.contains("rtx 50") || n.contains("rtx pro") {
            "nvidia50"
        } else if n.contains("rtx 40") || n.contains(" ada") {
            "nvidia40"
        } else if n.contains("rtx 30") || n.contains("rtx a") {
            "nvidia30"
        } else if n.contains("rtx 20") || n.contains("titan rtx") || n.contains("quadro rtx") {
            "nvidia20"
        } else {
            "unsupported"
        };
    }
    if vendor != 0x1002 {
        return "unsupported";
    }
    if n.contains("rx 9") || n.contains("ai pro r9") {
        "rdna4"
    } else if n.contains("rx 7") || n.contains("radeon 7") || n.contains("radeon 8") || n.contains("pro w7") {
        "rdna3"
    } else {
        "unsupported"
    }
}

/// Lists the real adapters (skips Microsoft Basic Render) and returns the best DLSSNR-AMD tier.
pub fn gpu_info() -> (Vec<String>, String) {
    GPU_INFO
        .get_or_init(|| {
            let mut names = Vec::new();
            let mut best = "unknown";
            #[cfg(target_os = "windows")]
            unsafe {
                use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};
                if let Ok(f) = CreateDXGIFactory1::<IDXGIFactory1>() {
                    let mut i = 0;
                    while let Ok(a) = f.EnumAdapters1(i) {
                        i += 1;
                        let Ok(d) = a.GetDesc1() else { continue };
                        if d.VendorId == 0x1414 {
                            continue;
                        }
                        let end = d.Description.iter().position(|&c| c == 0).unwrap_or(d.Description.len());
                        let name = String::from_utf16_lossy(&d.Description[..end]).trim().to_string();
                        let tier = classify_gpu(d.VendorId, &name);
                        // A discrete RTX wins over an AMD iGPU: LMU and MDT-FX run on it.
                        let rank = |t: &str| match t {
                            "nvidia50" => 7,
                            "nvidia40" => 6,
                            "nvidia30" => 5,
                            "nvidia20" => 4,
                            "rdna4" => 3,
                            "rdna3" => 2,
                            "unsupported" => 1,
                            _ => 0,
                        };
                        best = if rank(tier) > rank(best) { tier } else { best };
                        if !names.contains(&name) {
                            names.push(name);
                        }
                    }
                }
            }
            (names, best.to_string())
        })
        .clone()
}

/// Error text when DLSS 5 cannot run on this PC, or None when the GPU is supported (or unknown).
pub fn unsupported_gpu_message() -> Option<String> {
    let (names, tier) = gpu_info();
    if tier != "unsupported" {
        return None;
    }
    Some(format!(
        "DLSS 5 funciona en NVIDIA RTX 20/30/40/50 y en AMD Radeon RX 9000 / RX 7000. Tu tarjeta ({}) no es compatible. MDT-FX, MDT-FG y MDT-SR sí funcionan.",
        if names.is_empty() { "desconocida".to_string() } else { names.join(", ") }
    ))
}

fn set_last_error(msg: impl Into<String>) {
    let lock = LAST_ERROR.get_or_init(|| Mutex::new(String::new()));
    if let Ok(mut g) = lock.lock() {
        *g = msg.into();
    }
}

fn get_last_error() -> String {
    LAST_ERROR
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

/// Directory beside `MDT-HUD.exe` where `dlssnr-amd.asi` resolves `dlssnr-amd.ini` and `dlssnr-amd\`.
pub fn install_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn is_loaded() -> bool {
    ASI_LOADED.load(Ordering::Relaxed)
}

pub fn is_enabled() -> bool {
    CURRENT_ENABLED.load(Ordering::Relaxed)
}

pub fn available_models_in(base: &Path) -> Vec<String> {
    let sub = base.join("dlssnr-amd");
    let mut out = Vec::new();
    let checks = [
        ("CC_SMALL_FP8", "CC_SMALL_FP8.bin"),
        ("CC_SMALL_FP8_OPTIMIZED", "CC_SMALL_FP8_OPTIMIZED.bin"),
        ("CC_SILVER_AARDWOLD", "CC_SILVER_AARDWOLD.bin"),
        ("CC_SILVER_AARDWOLD_OPTIMIZED", "CC_SILVER_AARDWOLD_OPTIMIZED.bin"),
    ];
    for (name, file) in checks {
        if sub.join(file).is_file() {
            out.push(name.to_string());
        }
    }
    out
}

pub fn is_installed_in(base: &Path) -> bool {
    base.join("dlssnr-amd.asi").is_file()
        && base.join("dlssnr-amd.ini").is_file()
        && base.join("dlssnr-amd").is_dir()
        && !available_models_in(base).is_empty()
}

fn user_search_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let p = PathBuf::from(profile);
        roots.push(p.join("Downloads"));
        roots.push(p.join("Desktop"));
        roots.push(p.join("Documents"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(d1) = exe.parent() {
            roots.push(d1.to_path_buf());
            if let Some(d2) = d1.parent() {
                roots.push(d2.to_path_buf());
            }
        }
    }
    roots
}

fn find_pkg_asi(dir: &Path) -> Option<PathBuf> {
    let v01 = dir.join("optiscaler").join("asi").join("dlssnr-amd.asi");
    if v01.is_file() {
        return Some(v01);
    }
    let legacy = dir.join("standalone").join("dlssnr-amd.asi");
    if legacy.is_file() {
        return Some(legacy);
    }
    None
}

/// Auto-detects an unpacked `DLSSNR-AMD-Vulkan-Windows-*` package folder on the user's machine.
pub fn detect_package_dir() -> Option<PathBuf> {
    for root in user_search_roots() {
        if find_pkg_asi(&root).is_some() && root.join("dlssnr-amd").is_dir() {
            return Some(root);
        }
        if let Ok(entries) = fs::read_dir(&root) {
            let mut candidates: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.is_dir() && find_pkg_asi(p).is_some() && p.join("dlssnr-amd").is_dir()
                })
                .collect();
            candidates.sort();
            if let Some(best) = candidates.pop() {
                return Some(best);
            }
        }
    }
    None
}

/// Auto-detects `nvngx_dlssnr.dll` in Downloads / Desktop / package folder.
pub fn detect_nvngx_dll(pkg_dir: Option<&Path>) -> Option<PathBuf> {
    let mut dirs = user_search_roots();
    if let Some(p) = pkg_dir {
        dirs.insert(0, p.to_path_buf());
    }
    for dir in dirs {
        let direct = dir.join("nvngx_dlssnr.dll");
        if direct.is_file() {
            return Some(direct);
        }
        // Check one level deep for extracted folders containing nvngx_dlssnr.dll
        if let Ok(entries) = fs::read_dir(&dir) {
            for e in entries.flatten() {
                let p = e.path();
                if p.is_dir() {
                    let nested = p.join("nvngx_dlssnr.dll");
                    if nested.is_file() {
                        return Some(nested);
                    }
                }
            }
        }
    }
    None
}

fn read_last_log_lines(base: &Path, max_lines: usize) -> Vec<String> {
    let log_path = base.join("dlssnr-amd.log");
    let Ok(text) = fs::read_to_string(log_path) else {
        return Vec::new();
    };
    let lines: Vec<String> = text
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .map(|l| l.to_string())
        .collect();
    if lines.len() > max_lines {
        lines[lines.len() - max_lines..].to_vec()
    } else {
        lines
    }
}

fn parse_latest_gpu_ms(lines: &[String]) -> f32 {
    for line in lines.iter().rev() {
        if let Some(pos) = line.find("GPU avg ") {
            let rest = &line[pos + 8..];
            if let Some(num) = rest.split_whitespace().next() {
                if let Ok(v) = num.parse::<f32>() {
                    return (v * 100.0).round() / 100.0;
                }
            }
        }
        if let Some(pos) = line.find("ms (network ") {
            let before = line[..pos].trim_end();
            if let Some(num) = before.split_whitespace().last() {
                if let Ok(v) = num.parse::<f32>() {
                    return (v * 100.0).round() / 100.0;
                }
            }
        }
    }
    0.0
}

pub fn get_status() -> DlssNrStatus {
    let dir = install_dir();
    let models = available_models_in(&dir);
    let installed = is_installed_in(&dir);
    let pkg = detect_package_dir();
    let dll = detect_nvngx_dll(pkg.as_deref());
    let log_lines = read_last_log_lines(&dir, 14);
    let gpu_ms = parse_latest_gpu_ms(&log_lines);
    let (gpu_names, gpu_support) = gpu_info();
    let nvidia = crate::nr_nvidia::status();
    DlssNrStatus {
        installed,
        loaded: is_loaded(),
        // On NVIDIA "enabled" means our host is really running (the perf HUD reads this).
        enabled: CURRENT_ENABLED.load(Ordering::Relaxed) || nvidia.running,
        install_dir: dir.to_string_lossy().to_string(),
        available_models: models,
        detected_package_dir: pkg.map(|p| p.to_string_lossy().to_string()),
        detected_nvngx_dll: dll.map(|p| p.to_string_lossy().to_string()),
        gpu_ms: if nvidia.running { (nvidia.gpu_ms * 100.0).round() / 100.0 } else { gpu_ms },
        last_log_lines: log_lines,
        last_error: get_last_error(),
        gpu_names,
        gpu_support,
        nvidia,
    }
}

/// Recursively copies a directory tree.
fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst)
        .map_err(|e| format!("No se pudo crear {}: {e}", dst.display()))?;
    for entry in fs::read_dir(src)
        .map_err(|e| format!("No se pudo leer {}: {e}", src.display()))?
    {
        let entry = entry.map_err(|e| format!("Error leyendo entrada: {e}"))?;
        let sp = entry.path();
        let dp = dst.join(entry.file_name());
        if sp.is_dir() {
            copy_dir_recursive(&sp, &dp)?;
        } else if sp.is_file() {
            fs::copy(&sp, &dp)
                .map_err(|e| format!("Error copiando {} -> {}: {e}", sp.display(), dp.display()))?;
        }
    }
    Ok(())
}

/// Applies a `NRXDIFF1` XOR delta file onto a `NRMODEL1` model pack (matching `install.ps1`'s `New-ExperimentalWeights`).
fn apply_nrxdiff_delta(base_pack_path: &Path, delta_path: &Path, out_path: &Path) -> Result<(), String> {
    let mut pack = fs::read(base_pack_path)
        .map_err(|e| format!("Error leyendo {}: {e}", base_pack_path.display()))?;
    if pack.len() < 16 || &pack[0..8] != b"NRMODEL1" {
        return Err(format!("{} no es un paquete NRMODEL1 válido", base_pack_path.display()));
    }
    let count_pack = u32::from_le_bytes(pack[8..12].try_into().unwrap()) as usize;
    let mut index: HashMap<String, (u64, u64)> = HashMap::with_capacity(count_pack);
    let mut at = 16usize;
    for _ in 0..count_pack {
        if at + 4 > pack.len() {
            return Err("Índice NRMODEL1 truncado".into());
        }
        let n = u32::from_le_bytes(pack[at..at + 4].try_into().unwrap()) as usize;
        let name = String::from_utf8(pack[at + 4..at + 4 + n].to_vec())
            .map_err(|_| "Nombre UTF-8 inválido en NRMODEL1".to_string())?;
        let off = u64::from_le_bytes(pack[at + 4 + n..at + 12 + n].try_into().unwrap());
        let sz = u64::from_le_bytes(pack[at + 12 + n..at + 20 + n].try_into().unwrap());
        index.insert(name, (off, sz));
        at += 4 + n + 16;
    }
    let index_end = at;

    let d = fs::read(delta_path)
        .map_err(|e| format!("Error leyendo delta {}: {e}", delta_path.display()))?;
    if d.len() < 12 || &d[0..8] != b"NRXDIFF1" {
        return Err(format!("{} no es un archivo NRXDIFF1 válido", delta_path.display()));
    }
    let count = u32::from_le_bytes(d[8..12].try_into().unwrap()) as usize;

    // Check if any entry in delta is newly added (needs untouched original bytes).
    let mut needs_orig = false;
    let mut scan = 12usize;
    for _ in 0..count {
        let n = u32::from_le_bytes(d[scan..scan + 4].try_into().unwrap()) as usize;
        let name = std::str::from_utf8(&d[scan + 4..scan + 4 + n]).unwrap_or("");
        if !index.contains_key(name) {
            needs_orig = true;
            break;
        }
        let sz = u64::from_le_bytes(d[scan + 4 + n..scan + 12 + n].try_into().unwrap()) as usize;
        scan += 4 + n + 8 + sz;
    }
    let orig = if needs_orig { Some(pack.clone()) } else { None };

    let mut added: Vec<(String, Vec<u8>)> = Vec::new();
    let mut dat = 12usize;
    for _ in 0..count {
        let n = u32::from_le_bytes(d[dat..dat + 4].try_into().unwrap()) as usize;
        let name = String::from_utf8(d[dat + 4..dat + 4 + n].to_vec())
            .map_err(|_| "Nombre UTF-8 inválido en delta".to_string())?;
        let size = u64::from_le_bytes(d[dat + 4 + n..dat + 12 + n].try_into().unwrap()) as usize;
        dat += 4 + n + 8;

        if let Some(&(off, sz)) = index.get(&name) {
            if sz as usize != size {
                return Err(format!("Tamaño incompatible para {name}"));
            }
            let off = off as usize;
            for i in 0..size {
                pack[off + i] ^= d[dat + i];
            }
        } else {
            let base_name = name.split_once('/').map(|(_, b)| b).unwrap_or("");
            let &(boff, bsz) = index
                .get(base_name)
                .ok_or_else(|| format!("Entrada base '{base_name}' no encontrada para '{name}'"))?;
            if bsz as usize != size {
                return Err(format!("Tamaño base incompatible para {name}"));
            }
            let orig_bytes = orig.as_ref().unwrap();
            let boff = boff as usize;
            let mut bytes = vec![0u8; size];
            for i in 0..size {
                bytes[i] = orig_bytes[boff + i] ^ d[dat + i];
            }
            added.push((name, bytes));
        }
        dat += size;
    }

    if !added.is_empty() {
        let grow: usize = added.iter().map(|(name, _)| 4 + name.len() + 16).sum();
        let total_size = pack.len() + grow + added.iter().map(|(_, b)| b.len()).sum::<usize>();
        let mut out = Vec::with_capacity(total_size);
        out.extend_from_slice(&pack[0..8]);
        out.extend_from_slice(&((count_pack + added.len()) as u32).to_le_bytes());
        out.extend_from_slice(&pack[12..16]);

        let mut p = 16usize;
        for _ in 0..count_pack {
            let n = u32::from_le_bytes(pack[p..p + 4].try_into().unwrap()) as usize;
            out.extend_from_slice(&pack[p..p + 4 + n]);
            let old_off = u64::from_le_bytes(pack[p + 4 + n..p + 12 + n].try_into().unwrap());
            let old_sz = u64::from_le_bytes(pack[p + 12 + n..p + 20 + n].try_into().unwrap());
            out.extend_from_slice(&(old_off + grow as u64).to_le_bytes());
            out.extend_from_slice(&old_sz.to_le_bytes());
            p += 4 + n + 16;
        }
        let mut end = (pack.len() + grow) as u64;
        for (name, bytes) in &added {
            let nb = name.as_bytes();
            out.extend_from_slice(&(nb.len() as u32).to_le_bytes());
            out.extend_from_slice(nb);
            out.extend_from_slice(&end.to_le_bytes());
            out.extend_from_slice(&(bytes.len() as u64).to_le_bytes());
            end += bytes.len() as u64;
        }
        out.extend_from_slice(&pack[index_end..]);
        for (_, bytes) in &added {
            out.extend_from_slice(bytes);
        }
        fs::write(out_path, &out)
            .map_err(|e| format!("Error escribiendo {}: {e}", out_path.display()))?;
    } else {
        fs::write(out_path, &pack)
            .map_err(|e| format!("Error escribiendo {}: {e}", out_path.display()))?;
    }
    Ok(())
}

/// Installs the `DLSSNR-AMD` standalone runtime beside `MDT-HUD.exe` and extracts/builds all 4 neural models
/// from the user's `nvngx_dlssnr.dll` (or pre-extracted `.bin` files inside the package).
pub fn install_runtime(
    package_dir_opt: Option<String>,
    nvngx_dll_opt: Option<String>,
) -> Result<DlssNrStatus, String> {
    if let Some(msg) = unsupported_gpu_message() {
        return Err(msg);
    }
    let pkg_dir = match package_dir_opt.filter(|s| !s.trim().is_empty()) {
        Some(p) => PathBuf::from(p.trim()),
        None => detect_package_dir().ok_or_else(|| {
            "No se encontró la carpeta DLSSNR-AMD-Vulkan-Windows-* en Descargas. Indica su ruta manualmente.".to_string()
        })?,
    };
    let standalone_asi = find_pkg_asi(&pkg_dir).ok_or_else(|| {
        format!(
            "La carpeta {} no contiene optiscaler\\asi\\dlssnr-amd.asi ni standalone\\dlssnr-amd.asi",
            pkg_dir.display()
        )
    })?;
    let pkg_shaders = pkg_dir.join("dlssnr-amd");
    if !pkg_shaders.is_dir() {
        return Err(format!(
            "La carpeta {} no contiene el subdirectorio dlssnr-amd\\",
            pkg_dir.display()
        ));
    }

    let dst = install_dir();
    let dst_sub = dst.join("dlssnr-amd");

    // 1. Copy runtime files beside MDT-HUD.exe
    // On Windows, a currently loaded DLL/ASI cannot be overwritten in-place (os error 32),
    // but it CAN be renamed aside (.old) so the new version installs cleanly and loads on next restart!
    let dst_asi = dst.join("dlssnr-amd.asi");
    let old_asi = dst.join("dlssnr-amd.asi.old");
    let _ = fs::remove_file(&old_asi);
    if let Err(first_err) = fs::copy(&standalone_asi, &dst_asi) {
        if dst_asi.is_file() && fs::rename(&dst_asi, &old_asi).is_ok() {
            fs::copy(&standalone_asi, &dst_asi).map_err(|e| {
                format!(
                    "Error copiando dlssnr-amd.asi tras renombrar el anterior: {e}"
                )
            })?;
        } else {
            return Err(format!(
                "Error copiando dlssnr-amd.asi (¿permisos de escritura en {}?): {first_err}",
                dst.display()
            ));
        }
    }
    copy_dir_recursive(&pkg_shaders, &dst_sub)?;

    if let Some(asi_dir) = standalone_asi.parent() {
        let probe_src = asi_dir.join("nr_present_probe.exe");
        if probe_src.is_file() {
            let _ = fs::copy(&probe_src, dst_sub.join("nr_present_probe.exe"));
        }
    }

    // 2. Copy INI template (0.1.0+: ini\dlssnr-amd-optiscaler-renodx.ini; legacy: ini\dlssnr-amd-standalone.ini)
    let ini_v01 = pkg_dir.join("ini").join("dlssnr-amd-optiscaler-renodx.ini");
    let ini_legacy = pkg_dir.join("ini").join("dlssnr-amd-standalone.ini");
    let ini_src = if ini_v01.is_file() { ini_v01 } else { ini_legacy };
    let ini_dst = dst.join("dlssnr-amd.ini");
    if ini_src.is_file() {
        let raw = fs::read_to_string(&ini_src)
            .map_err(|e| format!("Error leyendo {}: {e}", ini_src.display()))?;
        let patched = patch_ini_text(&raw, &[
            ("RenoDX", "NeuralUplift", "0".to_string()),
            ("Network", "OSD", "switch".to_string()),
            ("Network", "Residency", "minimal".to_string()),
            ("Network", "Style Grade Acceleration", "1".to_string()),
        ]);
        fs::write(&ini_dst, &patched)
            .map_err(|e| format!("Error escribiendo dlssnr-amd.ini: {e}"))?;
        let _ = fs::write(dst_sub.join("dlssnr-amd.default.ini"), &patched);
    }

    // 3. Extract weights from nvngx_dlssnr.dll if models are missing
    let silver_bin = dst_sub.join("CC_SILVER_AARDWOLD.bin");
    let small_bin = dst_sub.join("CC_SMALL_FP8.bin");
    if !silver_bin.is_file() || !small_bin.is_file() {
        let dll_path = match nvngx_dll_opt.filter(|s| !s.trim().is_empty()) {
            Some(p) => PathBuf::from(p.trim()),
            None => detect_nvngx_dll(Some(&pkg_dir)).ok_or_else(|| {
                "No se encontró nvngx_dlssnr.dll en Descargas. Selecciona tu archivo nvngx_dlssnr.dll (310.9.16 o 310.8.0).".to_string()
            })?,
        };
        if !dll_path.is_file() {
            return Err(format!("No existe el archivo {}", dll_path.display()));
        }
        let extractor = pkg_dir.join("model-tools").join("dlssnr_extract_model.exe");
        if !extractor.is_file() {
            return Err(format!("Falta {}", extractor.display()));
        }

        let mut cmd = std::process::Command::new(&extractor);
        cmd.arg(&dll_path).arg(&dst_sub);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let out = cmd
            .output()
            .map_err(|e| format!("Error ejecutando dlssnr_extract_model.exe: {e}"))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let stdout = String::from_utf8_lossy(&out.stdout);
            return Err(format!(
                "dlssnr_extract_model.exe falló: {} {}",
                stderr.trim(),
                stdout.trim()
            ));
        }
    }

    // 4. Generate CC_SMALL_FP8_OPTIMIZED.bin + INT4 + INT4_SINK (1440p/3440x1440!) if delta exists
    let int4_gen = pkg_dir.join("model-tools").join("dlssnr-int4-weights.exe");
    let run_int4 = |args: &[&std::ffi::OsStr]| {
        if !int4_gen.is_file() {
            return;
        }
        let mut cmd = std::process::Command::new(&int4_gen);
        cmd.args(args);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let _ = cmd.output();
    };

    let small_opt_delta = pkg_dir.join("CC_SMALL_FP8_OPTIMIZED").join("CC_SMALL_FP8_OPTIMIZED.delta");
    let small_opt_bin = dst_sub.join("CC_SMALL_FP8_OPTIMIZED.bin");
    if small_bin.is_file() && small_opt_delta.is_file() {
        if apply_nrxdiff_delta(&small_bin, &small_opt_delta, &small_opt_bin).is_ok() {
            let small_int4_data = pkg_dir.join("dlssnr-amd").join("CC_SMALL_FP8_OPTIMIZED-ultra");
            if small_int4_data.is_dir() {
                let int4_out = dst_sub.join("CC_SMALL_FP8_OPTIMIZED_INT4.bin");
                let sink_out = dst_sub.join("CC_SMALL_FP8_OPTIMIZED_INT4_SINK.bin");
                run_int4(&[
                    std::ffi::OsStr::new("--network"),
                    std::ffi::OsStr::new("CC_SMALL_FP8_OPTIMIZED"),
                    small_opt_bin.as_os_str(),
                    small_int4_data.as_os_str(),
                    int4_out.as_os_str(),
                ]);
                run_int4(&[
                    std::ffi::OsStr::new("--network"),
                    std::ffi::OsStr::new("CC_SMALL_FP8_OPTIMIZED"),
                    std::ffi::OsStr::new("--sink"),
                    small_opt_bin.as_os_str(),
                    small_int4_data.as_os_str(),
                    sink_out.as_os_str(),
                ]);
            }
        }
    }

    // 5. Generate CC_SILVER_AARDWOLD_OPTIMIZED.bin + INT4 layers if delta & generator exist
    let silver_opt_delta_v01 = pkg_dir.join("CC_SILVER_AARDWOLD_OPTIMIZED").join("CC_SILVER_AARDWOLD_OPTIMIZED.delta");
    let silver_opt_delta_old = pkg_dir.join("optimized").join("dlssnr-optimized.delta");
    let opt_delta = if silver_opt_delta_v01.is_file() { silver_opt_delta_v01 } else { silver_opt_delta_old };
    let opt_bin = dst_sub.join("CC_SILVER_AARDWOLD_OPTIMIZED.bin");
    if silver_bin.is_file() && opt_delta.is_file() {
        if apply_nrxdiff_delta(&silver_bin, &opt_delta, &opt_bin).is_ok() {
            let d_v01 = pkg_dir.join("dlssnr-amd").join("CC_SILVER_AARDWOLD_OPTIMIZED-ultra");
            let d_old = pkg_dir.join("dlssnr-amd").join("int4-ultra");
            let int4_data = if d_v01.is_dir() { d_v01 } else { d_old };
            if int4_data.is_dir() {
                let silver_int4_out = dst_sub.join("CC_SILVER_AARDWOLD_OPTIMIZED_INT4.bin");
                run_int4(&[
                    opt_bin.as_os_str(),
                    int4_data.as_os_str(),
                    silver_int4_out.as_os_str(),
                ]);
            }
        }
    }

    set_last_error("");
    Ok(get_status())
}

/// Patches specific `(Section, Key, Value)` entries in an INI string while preserving all comments and order.
fn patch_ini_text(raw: &str, updates: &[(&str, &str, String)]) -> String {
    let mut section = String::new();
    let mut out_lines: Vec<String> = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            section = trimmed[1..trimmed.len() - 1].trim().to_string();
            out_lines.push(line.to_string());
            continue;
        }
        if !trimmed.is_empty() && !trimmed.starts_with(';') && !trimmed.starts_with('#') {
            if let Some((k, _)) = line.split_once('=') {
                let key_trim = k.trim();
                if let Some((_, _, new_val)) = updates
                    .iter()
                    .find(|(sec, key, _)| sec.eq_ignore_ascii_case(&section) && key.eq_ignore_ascii_case(key_trim))
                {
                    out_lines.push(format!("{key_trim} = {new_val}"));
                    continue;
                }
            }
        }
        out_lines.push(line.to_string());
    }
    let mut joined = out_lines.join("\r\n");
    joined.push_str("\r\n");
    joined
}

/// Returns adaptive `(SpatialCenterX, SpatialCenterY, SpatialWorkX, SpatialWorkY)` tuned for the
/// user's actual display aspect ratio (16:9, 21:9 ultrawide, or 32:9 / triple-screen).
fn adaptive_foveated_params() -> (&'static str, &'static str, &'static str, &'static str) {
    #[cfg(target_os = "windows")]
    let aspect = unsafe {
        let w = windows::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
            windows::Win32::UI::WindowsAndMessaging::SM_CXSCREEN,
        ) as f32;
        let h = windows::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
            windows::Win32::UI::WindowsAndMessaging::SM_CYSCREEN,
        )
        .max(1) as f32;
        w / h
    };
    #[cfg(not(target_os = "windows"))]
    let aspect = 16.0 / 9.0;

    if aspect >= 2.9 {
        // 32:9 Super-Ultrawide / Triple Screen: full HD center monitor, heavy peripheral compression (~56% fewer pixels)
        ("40", "78", "52", "84")
    } else if aspect >= 2.0 {
        // 21:9 Ultrawide: full HD center windshield, compressed A-pillars/sides (~46% fewer pixels)
        ("56", "76", "66", "82")
    } else {
        // 16:9 / 16:10 Standard: gentle peripheral compression preserving cockpit clarity (~38% fewer pixels)
        ("72", "74", "78", "80")
    }
}

/// Writes live DLSS 5 NR settings into `dlssnr-amd.ini` (hot-reloaded automatically by `dlssnr-amd.asi`).
pub fn write_ini_config(cfg: &DlssNrConfig) -> Result<(), String> {
    let dir = install_dir();
    let ini_path = dir.join("dlssnr-amd.ini");
    if !ini_path.is_file() {
        return Err("dlssnr-amd.ini no existe. Instala DLSSNR-AMD primero.".into());
    }
    let raw = fs::read_to_string(&ini_path)
        .map_err(|e| format!("Error leyendo dlssnr-amd.ini: {e}"))?;

    let valid_model = match cfg.model.as_str() {
        "CC_SMALL_FP8"
        | "CC_SMALL_FP8_OPTIMIZED"
        | "CC_SILVER_AARDWOLD"
        | "CC_SILVER_AARDWOLD_OPTIMIZED" => cfg.model.clone(),
        // Transparently migrate legacy config name to 0.1.0's CC_SMALL_FP8_OPTIMIZED
        "CC_SMALL_FP8_EXPERIMENTAL" => "CC_SMALL_FP8_OPTIMIZED".to_string(),
        _ => "CC_SMALL_FP8_OPTIMIZED".to_string(),
    };
    let osd = match cfg.osd.as_str() {
        "switch" | "always" | "cost" | "off" => cfg.osd.clone(),
        _ => "switch".to_string(),
    };
    let (sc_x, sc_y, sw_x, sw_y) = adaptive_foveated_params();
    let layers_str = cfg.optimized_layers.min(3).to_string();

    let updates = [
        ("Network", "Model", valid_model),
        ("Network", "Residency", "minimal".to_string()),
        ("Network", "Style Grade Acceleration", "1".to_string()),
        ("Network", "OSD", osd),
        // DLSSNR-AMD 0.1.0+: per-network Layers sections (Quality=0..1, Performance=2, Ultra Performance INT4=3)
        ("CC_SMALL_FP8_OPTIMIZED", "Layers", layers_str.clone()),
        ("CC_SILVER_AARDWOLD_OPTIMIZED", "Layers", layers_str),
        ("D3D12Passthrough", "Enabled", "1".to_string()),
        ("RenoDX", "Enabled", if cfg.foveated_219 { "0" } else { "1" }.to_string()),
        ("RenoDX", "NeuralUplift", if cfg.enabled { "1" } else { "0" }.to_string()),
        ("RenoDX", "NRHookPoint", "2".to_string()),
        ("RenoDX", "NRIntensity", format!("{:.2}", cfg.intensity.clamp(0.0, 2.0))),
        ("RenoDX", "NRStyle", cfg.style.min(2).to_string()),
        ("RenoDX", "NRLocalTone", format!("{:.2}", cfg.local_tone.clamp(0.0, 2.0))),
        ("RenoDX", "NRLocalStructure", format!("{:.2}", cfg.local_structure.clamp(0.0, 2.0))),
        ("RenoDX", "NRResolutionScale", format!("{:.2}", cfg.resolution_scale.clamp(0.33, 1.0))),
        ("RenoDX", "NRLookUpsample", cfg.look_upsample.min(3).to_string()),
        ("RenoDX", "NRPassesMode", if cfg.fast_passes { "fast" } else { "legacy" }.to_string()),
        ("RenoDX", "NRFastMethod", "1".to_string()),
        ("RenoDX", "NRFastExtrapolationPasses", format!("{:.2}", cfg.fast_passes_strength.clamp(1.0, 6.0))),
        ("RenoDX", "NRFastExtrapolationFine", format!("{:.2}", cfg.fast_passes_fine.clamp(0.0, 2.0))),
        ("RenoDX", "NRFastExtrapolationHaloLimit", if cfg.fast_passes_halo_limit { "1" } else { "0" }.to_string()),
        ("RenoDX", "NRPasses", cfg.passes.clamp(1, 4).to_string()),
        ("RenoDX", "NRNoiseEveryFrame", if cfg.noise_every_frame { "1" } else { "0" }.to_string()),
        ("RenoDX", "NRLookMode", if cfg.look_mode { "1" } else { "0" }.to_string()),
        ("RenoDX", "NRLookDetail", format!("{:.2}", cfg.look_detail.clamp(0.0, 2.0))),
        ("RenoDX", "NRLookTone", format!("{:.2}", cfg.look_tone.clamp(0.0, 2.0))),
        ("RenoDX", "NRLookColour", format!("{:.2}", cfg.look_colour.clamp(0.0, 2.0))),
        ("RenoDX", "NRLookShadows", format!("{:.2}", cfg.look_shadows.clamp(0.0, 2.0))),
        ("RenoDX", "NRLookHighlights", format!("{:.2}", cfg.look_highlights.clamp(0.0, 2.0))),
        ("RenoDX", "NRLookHalo", format!("{:.2}", cfg.look_halo.clamp(0.0, 1.0))),
        ("RenoDX", "NRSdrBlackRestore", cfg.sdr_black_restore.min(2).to_string()),
        // Adaptive Foveated Spatial Compression (auto-tuned for 16:9 / 21:9 / 32:9 & triples)
        ("wilsjo2", "Intensity", format!("{:.2}", cfg.intensity.clamp(0.0, 2.0))),
        ("wilsjo2", "Style", cfg.style.min(2).to_string()),
        ("wilsjo2", "LocalTone", format!("{:.2}", cfg.local_tone.clamp(0.0, 2.0))),
        ("wilsjo2", "LocalStructure", format!("{:.2}", cfg.local_structure.clamp(0.0, 2.0))),
        ("wilsjo2", "Passes", cfg.passes.clamp(1, 3).to_string()),
        ("wilsjo2", "WorkingScale", format!("{:.2}", cfg.resolution_scale.clamp(0.33, 1.0))),
        ("wilsjo2", "Transfer", if cfg.look_upsample == 2 { "0" } else { "1" }.to_string()),
        ("wilsjo2", "SpatialCompression", if cfg.foveated_219 { "true" } else { "false" }.to_string()),
        ("wilsjo2", "SpatialCenterX", sc_x.to_string()),
        ("wilsjo2", "SpatialCenterY", sc_y.to_string()),
        ("wilsjo2", "SpatialWorkX", sw_x.to_string()),
        ("wilsjo2", "SpatialWorkY", sw_y.to_string()),
    ];

    let patched = patch_ini_text(&raw, &updates);
    fs::write(&ini_path, patched)
        .map_err(|e| format!("Error guardando dlssnr-amd.ini: {e}"))?;
    CURRENT_ENABLED.store(cfg.enabled, Ordering::Relaxed);
    Ok(())
}

/// Loads `dlssnr-amd.asi` into `MDT-HUD.exe` (once per process) and calls `InitializeASI()`.
/// Returns `Ok(true)` if it was just loaded on this call (meaning `fx_engine` should recreate its swapchain),
/// or `Ok(false)` if it was already loaded earlier.
pub fn ensure_asi_loaded() -> Result<bool, String> {
    if ASI_LOADED.load(Ordering::Relaxed) {
        return Ok(false);
    }

    #[cfg(not(target_os = "windows"))]
    {
        return Err("DLSSNR-AMD solo está disponible en Windows.".into());
    }

    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows::core::{PCSTR, PCWSTR};
        use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

        let dir = install_dir();
        let asi_path = dir.join("dlssnr-amd.asi");
        if !asi_path.is_file() {
            let err = format!("No se encontró {}. Ejecuta la instalación primero.", asi_path.display());
            set_last_error(&err);
            return Err(err);
        }

        let res = ASI_LOAD_RESULT.get_or_init(|| unsafe {
            // Ensure system dxgi.dll is loaded in MDT-HUD.exe BEFORE InitializeASI() runs hook_game_dxgi().
            let dxgi_w: Vec<u16> = OsStr::new("dxgi.dll")
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let _ = LoadLibraryW(PCWSTR(dxgi_w.as_ptr()));

            let asi_w: Vec<u16> = asi_path
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let hmod = LoadLibraryW(PCWSTR(asi_w.as_ptr()))
                .map_err(|e| format!("LoadLibraryW(dlssnr-amd.asi) falló: {e}"))?;

            let proc = GetProcAddress(hmod, PCSTR(b"InitializeASI\0".as_ptr()))
                .ok_or_else(|| "dlssnr-amd.asi no exporta InitializeASI".to_string())?;
            let init_fn: extern "C" fn() = std::mem::transmute(proc);
            init_fn();
            ASI_LOADED.store(true, Ordering::Relaxed);
            Ok(())
        });

        match res {
            Ok(()) => {
                set_last_error("");
                Ok(true)
            }
            Err(e) => {
                set_last_error(e);
                Err(e.clone())
            }
        }
    }
}

#[cfg(test)]
mod gpu_tests {
    use super::classify_gpu;

    #[test]
    fn gpu_tiers() {
        assert_eq!(classify_gpu(0x10de, "NVIDIA GeForce RTX 3070"), "nvidia30");
        assert_eq!(classify_gpu(0x10de, "NVIDIA GeForce RTX 4060 Laptop GPU"), "nvidia40");
        assert_eq!(classify_gpu(0x10de, "NVIDIA GeForce RTX 5090"), "nvidia50");
        assert_eq!(classify_gpu(0x10de, "NVIDIA GeForce RTX 2080 Ti"), "nvidia20");
        assert_eq!(classify_gpu(0x10de, "NVIDIA GeForce GTX 1660 SUPER"), "unsupported");
        assert_eq!(classify_gpu(0x8086, "Intel(R) Arc(TM) B580 Graphics"), "unsupported");
        assert_eq!(classify_gpu(0x1002, "AMD Radeon RX 9070 XT"), "rdna4");
        assert_eq!(classify_gpu(0x1002, "AMD Radeon RX 7800 XT"), "rdna3");
        assert_eq!(classify_gpu(0x1002, "AMD Radeon 780M Graphics"), "rdna3");
        assert_eq!(classify_gpu(0x1002, "AMD Radeon RX 6800 XT"), "unsupported");
        assert_eq!(classify_gpu(0x1002, "AMD Radeon(TM) Graphics"), "unsupported");
    }
}
