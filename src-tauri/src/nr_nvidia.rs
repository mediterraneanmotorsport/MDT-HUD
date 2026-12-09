//! DLSS 5 Neural Rendering on NVIDIA RTX, through our own host DLL `NvNr/nvngx.dll_mdtnr.dll`
//! (cpp/nvnr_host.cpp) and the user's `nvngx_dlssnr.dll`.
//!
//! MDT-HUD never ships NVIDIA's DLL nor a modified one: the user picks the file. RTX 50 runs NVIDIA's
//! original; RTX 20/30/40 need a community build that has kernels for their architecture.
//! The host runs on the frame MDT-FX is about to present, so nothing touches Le Mans Ultimate.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// What the FX loop needs to (re)create and drive the NR host.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NvNrSettings {
    pub dll_path: String,
    /// NR resolution relative to the screen (0.25 ..= 1.0).
    pub scale: f32,
    /// DLSSNR.Hint.Render.Preset: 0 NVIDIA original, 1 community quality model, 2 community performance model.
    pub preset: i32,
    pub style: i32,
    pub intensity: f32,
    pub local_tone: f32,
    pub local_structure: f32,
    /// Run the network 1 frame in N (1 every frame, 2 half rate, 3 third rate); the rest reuse its result.
    #[serde(default = "one")]
    pub interval: i32,
}

fn one() -> i32 {
    1
}

static SETTINGS: Mutex<Option<NvNrSettings>> = Mutex::new(None);
/// Bumped whenever something that needs a new host (DLL, scale, preset) changes.
static GENERATION: AtomicU64 = AtomicU64::new(1);
static STATUS: Mutex<NvNrStatus> = Mutex::new(NvNrStatus { running: false, gpu_ms: 0.0, network_ms: 0.0, last_error: String::new() });

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NvNrStatus {
    pub running: bool,
    /// Whole stage (downscale + network + upsample), GPU ms per frame.
    pub gpu_ms: f32,
    pub network_ms: f32,
    pub last_error: String,
}

/// Appends a line to %APPDATA%MDT-HUDNvNrmdt-dlss5-nvidia.log (the same file the host DLL writes), so
/// testers always have a log, even when DLSS 5 never starts.
pub fn log_line(msg: &str) {
    use std::io::Write;
    let Some(dir) = std::env::var_os("APPDATA").map(|a| std::path::PathBuf::from(a).join("MDT-HUD").join("NvNr")) else { return };
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("mdt-dlss5-nvidia.log")) {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let _ = writeln!(f, "[app {secs}] {msg}");
    }
}

/// Shown in the DLSS 5 card when DLSS 5 is on but cannot start for a reason outside the host.
pub fn set_error(msg: &str) {
    if let Ok(mut st) = STATUS.lock() {
        st.running = false;
        st.last_error = msg.to_string();
    }
}

/// `None` turns DLSS 5 on NVIDIA off.
pub fn configure(next: Option<NvNrSettings>) {
    let mut cur = SETTINGS.lock().unwrap_or_else(|e| e.into_inner());
    let rebuild = match (&*cur, &next) {
        (Some(a), Some(b)) => a.dll_path != b.dll_path || a.scale != b.scale || a.preset != b.preset,
        (None, None) => false,
        _ => true,
    };
    // The interval is a per-frame control (no new host), but testers' logs must show it.
    if let (Some(a), Some(b)) = (&*cur, &next) {
        if !rebuild && a.interval != b.interval {
            log_line(&format!("red 1 de cada {}", b.interval));
        }
    }
    if rebuild {
        match &next {
            Some(s) => log_line(&format!(
                "activado: dll={} escala={:.2} preset={} host={} (red 1 de cada {})",
                s.dll_path,
                s.scale,
                s.preset,
                host_dll_path().map(|p| p.display().to_string()).unwrap_or_else(|| "NO ENCONTRADO".into()),
                s.interval
            )),
            None => log_line("desactivado"),
        }
    }
    *cur = next;
    if rebuild {
        GENERATION.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut st) = STATUS.lock() {
            st.last_error.clear();
        }
    }
}

pub fn status() -> NvNrStatus {
    STATUS.lock().map(|s| s.clone()).unwrap_or_default()
}

pub fn host_dll_path() -> Option<std::path::PathBuf> {
    if let Some(p) = std::env::var_os("MDTNR_HOST_DLL").map(std::path::PathBuf::from).filter(|p| p.is_file()) {
        return Some(p);
    }
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    [dir.join("NvNr").join("nvngx.dll_mdtnr.dll"), dir.join("nvngx.dll_mdtnr.dll")]
        .into_iter()
        .find(|p| p.is_file())
}

#[cfg(target_os = "windows")]
pub mod win {
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{Interface, PCSTR, PCWSTR};
    use windows::Win32::Foundation::HMODULE;
    use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D};
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

    #[repr(C)]
    struct Controls {
        style: i32,
        intensity: f32,
        local_tone: f32,
        local_structure: f32,
        reset: i32,
        interval: i32,
    }

    type SetLogFn = unsafe extern "C" fn(*const u16);
    type LastErrorFn = unsafe extern "C" fn(*mut u8, i32) -> i32;
    type CreateFn = unsafe extern "C" fn(*mut c_void, *const u16, *const u16, u32, u32, f32, i32) -> *mut c_void;
    type ProcessFn = unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void, *const Controls) -> i32;
    type TimingsFn = unsafe extern "C" fn(*mut c_void, *mut f32, *mut f32);
    type DestroyFn = unsafe extern "C" fn(*mut c_void);

    struct Api {
        set_log: SetLogFn,
        last_error: LastErrorFn,
        create: CreateFn,
        process: ProcessFn,
        timings: TimingsFn,
        destroy: DestroyFn,
    }

    fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn api() -> Result<&'static Api, String> {
        static API: std::sync::OnceLock<Result<Api, String>> = std::sync::OnceLock::new();
        API.get_or_init(|| unsafe {
            let path = host_dll_path().ok_or("Falta NvNr\\nvngx.dll_mdtnr.dll junto a MDT-HUD (reinstala la app)")?;
            let w = wide(path.as_os_str());
            let lib: HMODULE = LoadLibraryW(PCWSTR(w.as_ptr())).map_err(|e| format!("No se pudo cargar el host DLSS 5: {e}"))?;
            macro_rules! f {
                ($name:literal) => {
                    std::mem::transmute(
                        GetProcAddress(lib, PCSTR(concat!($name, "\0").as_ptr())).ok_or(concat!("Falta ", $name))?,
                    )
                };
            }
            Ok(Api {
                set_log: f!("mdtnr_set_log"),
                last_error: f!("mdtnr_last_error"),
                create: f!("mdtnr_create"),
                process: f!("mdtnr_process"),
                timings: f!("mdtnr_timings"),
                destroy: f!("mdtnr_destroy"),
            })
        })
        .as_ref()
        .map_err(|e| e.clone())
    }

    fn last_error(api: &Api) -> String {
        let mut buf = [0u8; 512];
        unsafe { (api.last_error)(buf.as_mut_ptr(), buf.len() as i32) };
        let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
        String::from_utf8_lossy(&buf[..end]).to_string()
    }

    fn set_status(f: impl FnOnce(&mut NvNrStatus)) {
        if let Ok(mut st) = STATUS.lock() {
            f(&mut st);
        }
    }

    /// One NR host bound to one MDT-FX pipeline (device + back buffer size).
    pub struct NvNrRuntime {
        ctx: *mut c_void,
        generation: u64,
        backbuf_key: usize,
        width: u32,
        height: u32,
        frames: u64,
    }

    /// GPU scheduling priority of the whole MDT-HUD process (D3D11 + our D3D12 device). Windows boosts the
    /// foreground window (LMU) on the GPU, so NR waited behind the game and gained 10-15 FPS as soon as
    /// MDT-HUD was focused. HIGH keeps NR ahead of a NORMAL game without needing admin rights.
    /// Returns the NTSTATUS (0 = applied).
    fn set_gpu_priority(high: bool) -> i32 {
        use windows::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows::Win32::System::Threading::GetCurrentProcess;
        type SetClassFn = unsafe extern "system" fn(windows::Win32::Foundation::HANDLE, i32) -> i32;
        // D3DKMT_SCHEDULINGPRIORITYCLASS: 2 NORMAL, 4 HIGH.
        unsafe {
            let gdi = match GetModuleHandleW(windows::core::w!("gdi32.dll")) {
                Ok(m) => m,
                Err(_) => match LoadLibraryW(windows::core::w!("gdi32.dll")) {
                    Ok(m) => m,
                    Err(_) => return -1,
                },
            };
            let Some(f) = GetProcAddress(gdi, PCSTR(b"D3DKMTSetProcessSchedulingPriorityClass ".as_ptr())) else {
                return -2;
            };
            let f: SetClassFn = std::mem::transmute(f);
            f(GetCurrentProcess(), if high { 4 } else { 2 })
        }
    }

    impl Drop for NvNrRuntime {
        fn drop(&mut self) {
            if let Ok(api) = api() {
                unsafe { (api.destroy)(self.ctx) };
            }
            let st = set_gpu_priority(false);
            super::log_line(&format!("prioridad GPU normal (0x{st:08X})"));
            set_status(|s| s.running = false);
        }
    }

    /// Called by the FX loop once per real frame, after MDT-FX wrote `backbuf` and before Present.
    /// Keeps `slot` in sync with the settings; a failed create is not retried until settings change.
    pub fn process_frame(
        slot: &mut Option<NvNrRuntime>,
        failed_generation: &mut u64,
        device: &ID3D11Device,
        ctx: &ID3D11DeviceContext,
        backbuf: &ID3D11Texture2D,
        width: u32,
        height: u32,
    ) {
        let settings = SETTINGS.lock().ok().and_then(|g| g.clone());
        let Some(settings) = settings else {
            *slot = None;
            return;
        };
        let generation = GENERATION.load(Ordering::Acquire);
        let key = backbuf.as_raw() as usize;
        if slot
            .as_ref()
            .is_some_and(|r| r.generation != generation || r.backbuf_key != key || r.width != width || r.height != height)
        {
            *slot = None;
        }
        if slot.is_none() {
            if *failed_generation == generation {
                return;
            }
            let api = match api() {
                Ok(a) => a,
                Err(e) => {
                    *failed_generation = generation;
                    super::log_line(&format!("ERROR host: {e}"));
                    set_status(|s| s.last_error = e);
                    return;
                }
            };
            let data_dir = dirs_data().unwrap_or_else(std::env::temp_dir);
            let _ = std::fs::create_dir_all(&data_dir);
            let log = wide(data_dir.join("mdt-dlss5-nvidia.log").as_os_str());
            let dll = wide(std::ffi::OsStr::new(&settings.dll_path));
            let dir = wide(data_dir.as_os_str());
            let created = unsafe {
                (api.set_log)(log.as_ptr());
                (api.create)(
                    device.as_raw(),
                    dll.as_ptr(),
                    dir.as_ptr(),
                    width,
                    height,
                    settings.scale.clamp(0.25, 1.0),
                    settings.preset,
                )
            };
            if created.is_null() {
                *failed_generation = generation;
                let err = last_error(api);
                eprintln!("[DLSS5-NV] {err}");
                set_status(|s| {
                    s.running = false;
                    s.last_error = err;
                });
                return;
            }
            let prio = set_gpu_priority(true);
            super::log_line(&format!("prioridad GPU alta para MDT-HUD (0x{prio:08X}, 0 = aplicada)"));
            *slot = Some(NvNrRuntime { ctx: created, generation, backbuf_key: key, width, height, frames: 0 });
            set_status(|s| {
                s.running = true;
                s.last_error.clear();
            });
        }
        let Some(rt) = slot.as_mut() else { return };
        let Ok(api) = api() else { return };
        let ctrl = Controls {
            style: settings.style,
            intensity: settings.intensity,
            local_tone: settings.local_tone,
            local_structure: settings.local_structure,
            reset: 0,
            interval: settings.interval.clamp(1, 3),
        };
        let ok = unsafe { (api.process)(rt.ctx, ctx.as_raw(), backbuf.as_raw(), &ctrl) };
        if ok == 0 {
            let err = last_error(api);
            *failed_generation = generation;
            *slot = None;
            set_status(|s| {
                s.running = false;
                s.last_error = err;
            });
            return;
        }
        rt.frames += 1;
        if rt.frames % 30 == 0 {
            let (mut total, mut net) = (0f32, 0f32);
            unsafe { (api.timings)(rt.ctx, &mut total, &mut net) };
            set_status(|s| {
                s.gpu_ms = total;
                s.network_ms = net;
            });
        }
    }

    fn dirs_data() -> Option<std::path::PathBuf> {
        std::env::var_os("APPDATA").map(|a| std::path::PathBuf::from(a).join("MDT-HUD").join("NvNr"))
    }
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;
    use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};

    /// Runs the host DLL in its test mode (no NVIDIA DLL) on this PC's GPU and checks the frame
    /// round-trips D3D11 -> D3D12 -> D3D11: mode 1 must give the input back, mode 2 (network output
    /// zero) must darken it. Run: `cargo test --lib nvnr_host_plumbing -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn nvnr_host_plumbing() {
        let dll = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("NvNr").join("nvngx.dll_mdtnr.dll");
        assert!(dll.is_file(), "build first: {}", dll.display());
        std::env::set_var("MDTNR_HOST_DLL", &dll);
        let (w, h) = (640u32, 360u32);
        unsafe {
            let mut dev = None;
            let mut ctx = None;
            D3D11CreateDevice(None, D3D_DRIVER_TYPE_HARDWARE, windows::Win32::Foundation::HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut dev), None, Some(&mut ctx)).unwrap();
            let (dev, ctx): (ID3D11Device, ID3D11DeviceContext) = (dev.unwrap(), ctx.unwrap());
            let mut px = vec![0u8; (w * h * 4) as usize];
            for y in 0..h { for x in 0..w {
                let i = ((y * w + x) * 4) as usize;
                px[i] = (x * 255 / w) as u8; px[i + 1] = (y * 255 / h) as u8; px[i + 2] = 180; px[i + 3] = 255;
            }}
            let mk = |usage, bind, cpu| D3D11_TEXTURE2D_DESC { Width: w, Height: h, MipLevels: 1, ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: usage, BindFlags: bind, CPUAccessFlags: cpu, MiscFlags: 0 };
            let init = D3D11_SUBRESOURCE_DATA { pSysMem: px.as_ptr() as _, SysMemPitch: w * 4, SysMemSlicePitch: 0 };
            let mut src = None;
            dev.CreateTexture2D(&mk(D3D11_USAGE_DEFAULT, (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0) as u32, 0), Some(&init), Some(&mut src)).unwrap();
            let src = src.unwrap();
            let mut staging = None;
            dev.CreateTexture2D(&mk(D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ.0 as u32), None, Some(&mut staging)).unwrap();
            let staging = staging.unwrap();
            let read = |t: &ID3D11Texture2D| -> Vec<u8> {
                ctx.CopyResource(&staging, t);
                let mut m = D3D11_MAPPED_SUBRESOURCE::default();
                ctx.Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut m)).unwrap();
                let mut out = vec![0u8; (w * h * 4) as usize];
                for y in 0..h as usize {
                    std::ptr::copy_nonoverlapping((m.pData as *const u8).add(y * m.RowPitch as usize), out.as_mut_ptr().add(y * w as usize * 4), w as usize * 4);
                }
                ctx.Unmap(&staging, 0);
                out
            };
            for (mode, scale, interval) in [(1, 1.0f32, 1), (1, 0.5, 2), (1, 0.5, 3), (2, 0.5, 1)] {
                std::env::set_var("MDTNR_PASSTHROUGH", mode.to_string());
                configure(Some(NvNrSettings { dll_path: "test".into(), scale, preset: 0, style: 0, intensity: 1.0, local_tone: 1.0, local_structure: 1.0, interval }));
                // Reset the texture to the pattern, run 3 frames, read back.
                ctx.UpdateSubresource(&src, 0, None, px.as_ptr() as _, w * 4, 0);
                let mut slot = None;
                let mut failed = 0u64;
                for _ in 0..7 {
                    ctx.UpdateSubresource(&src, 0, None, px.as_ptr() as _, w * 4, 0);
                    win::process_frame(&mut slot, &mut failed, &dev, &ctx, &src, w, h);
                }
                let st = status();
                assert!(slot.is_some(), "host failed: {}", st.last_error);
                let out = read(&src);
                let mean_diff = out.iter().zip(&px).map(|(a, b)| (*a as i32 - *b as i32).abs() as f64).sum::<f64>() / out.len() as f64;
                let mean_out = out.iter().map(|&v| v as f64).sum::<f64>() / out.len() as f64;
                println!("mode {mode} scale {scale} interval {interval}: mean |out-in| {mean_diff:.2}, mean out {mean_out:.1}, gpu {:.3} ms", st.gpu_ms);
                if mode == 1 { assert!(mean_diff < 1.5, "output should equal input"); }
                else { assert!(mean_diff > 40.0, "zero network output should change the frame"); }
                drop(slot);
            }
            configure(None);
        }
    }
}
