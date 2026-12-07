//! Rust wrapper for `veyra_dx12_bridge.cpp` — AMD FidelityFX FSR 4.0 ML / FSR 3.1 (FG + SR)
//! running via zero-copy DX11↔DX12 NT shared handles inside `--mdt-fg-worker`.

#[cfg(target_os = "windows")]
pub mod win {
    use std::ffi::{c_char, c_void, CStr};
    use std::os::windows::ffi::OsStrExt;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use windows::Win32::Foundation::HANDLE;

    extern "C" {
        fn mdt_fsr_dx12_create(
            runtime_dir: *const u16,
            shared_color_in_handle: *mut c_void,
            shared_motion_in_handle: *mut c_void,
            shared_color_out_handle: *mut c_void,
            width: u32,
            height: u32,
            want_ml_fg: i32,
            ver_buf: *mut c_char,
            ver_cap: u32,
            err_buf: *mut c_char,
            err_cap: u32,
        ) -> *mut c_void;
        fn mdt_fsr_dx12_dispatch(
            handle: *mut c_void,
            run_sr: i32,
            run_fg: i32,
            elapsed_ms: f32,
            sr_sharpness: f32,
        ) -> i32;
        fn mdt_fsr_dx12_destroy(handle: *mut c_void);
        fn mdt_xess_fg_create(
            runtime_dir: *const u16,
            hwnd: *mut c_void,
            shared_color_in_handle: *mut c_void,
            shared_motion_in_handle: *mut c_void,
            width: u32,
            height: u32,
            requested_mult: u32,
            low_latency: i32,
            out_max_mult: *mut u32,
            err_buf: *mut c_char,
            err_cap: u32,
        ) -> *mut c_void;
        fn mdt_xess_fg_present(
            handle: *mut c_void,
            elapsed_ms: f32,
            use_vsync: i32,
        ) -> i32;
        fn mdt_xess_fg_destroy(handle: *mut c_void);
    }

    /// Folders that may hold NeuralFX/: next to the exe and up to 3 levels above (dev runs from
    /// target/<profile>), the installer's resource folder (bundle "../NeuralFX" is installed as
    /// _up_/NeuralFX) and the working directory.
    fn neuralfx_roots() -> Vec<PathBuf> {
        let mut roots: Vec<PathBuf> = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                roots.push(dir.join("_up_"));
                roots.push(dir.join("resources").join("_up_"));
                roots.extend(dir.ancestors().take(4).map(PathBuf::from));
            }
        }
        if let Ok(cwd) = std::env::current_dir() {
            roots.extend(cwd.ancestors().take(2).map(PathBuf::from));
        }
        roots.into_iter().map(|r| r.join("NeuralFX").join("runtimes")).collect()
    }

    static DISPATCH_US: AtomicU64 = AtomicU64::new(0);
    static DISPATCH_MAX_US: AtomicU64 = AtomicU64::new(0);
    static DISPATCH_N: AtomicU64 = AtomicU64::new(0);

    /// (mean ms, worst ms, count) of FSR dispatches since the last call.
    pub fn take_dispatch_stats() -> (f32, f32, u64) {
        let us = DISPATCH_US.swap(0, Ordering::Relaxed);
        let mx = DISPATCH_MAX_US.swap(0, Ordering::Relaxed);
        let n = DISPATCH_N.swap(0, Ordering::Relaxed);
        (if n > 0 { us as f32 / n as f32 / 1000.0 } else { 0.0 }, mx as f32 / 1000.0, n)
    }

    pub fn find_fidelityfx_dir() -> Option<PathBuf> {
        neuralfx_roots()
            .into_iter()
            .map(|r| r.join("amd").join("fidelityfx"))
            .find(|p| p.join("amd_fidelityfx_loader_dx12.dll").is_file())
    }

    pub struct FsrDx12Engine {
        handle: *mut c_void,
        pub want_ml: bool,
        pub version_info: String,
    }

    impl FsrDx12Engine {
        pub fn try_new(
            color_in_h: HANDLE,
            motion_in_h: HANDLE,
            color_out_h: HANDLE,
            width: u32,
            height: u32,
            want_ml_fg: bool,
        ) -> Result<Self, String> {
            let dir = find_fidelityfx_dir().ok_or_else(|| {
                "No se encontró NeuralFX/runtimes/amd/fidelityfx/amd_fidelityfx_loader_dx12.dll".to_string()
            })?;
            let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
            let mut ver_buf = [0u8; 160];
            let mut err_buf = [0u8; 256];
            let handle = unsafe {
                mdt_fsr_dx12_create(
                    wide.as_ptr(),
                    color_in_h.0,
                    motion_in_h.0,
                    color_out_h.0,
                    width,
                    height,
                    if want_ml_fg { 1 } else { 0 },
                    ver_buf.as_mut_ptr() as *mut c_char,
                    ver_buf.len() as u32,
                    err_buf.as_mut_ptr() as *mut c_char,
                    err_buf.len() as u32,
                )
            };
            if handle.is_null() {
                let msg = unsafe { CStr::from_ptr(err_buf.as_ptr() as *const c_char) }
                    .to_string_lossy()
                    .into_owned();
                return Err(if msg.is_empty() {
                    "FSR DX12 no se pudo inicializar".to_string()
                } else {
                    msg
                });
            }
            let version_info = unsafe { CStr::from_ptr(ver_buf.as_ptr() as *const c_char) }
                .to_string_lossy()
                .into_owned();
            Ok(Self {
                handle,
                want_ml: want_ml_fg,
                version_info,
            })
        }

        /// Blocking: returns once the DX12 GPU work is done, so the wall time is the real cost
        /// on the present thread (accumulated for the worker's console report).
        pub fn dispatch(&mut self, run_sr: bool, run_fg: bool, elapsed_ms: f32, sr_sharpness: f32) -> bool {
            let t0 = std::time::Instant::now();
            let ok = unsafe {
                mdt_fsr_dx12_dispatch(
                    self.handle,
                    if run_sr { 1 } else { 0 },
                    if run_fg { 1 } else { 0 },
                    elapsed_ms,
                    sr_sharpness.clamp(0.0, 1.0),
                ) > 0
            };
            let us = t0.elapsed().as_micros() as u64;
            DISPATCH_US.fetch_add(us, Ordering::Relaxed);
            DISPATCH_MAX_US.fetch_max(us, Ordering::Relaxed);
            DISPATCH_N.fetch_add(1, Ordering::Relaxed);
            ok
        }
    }

    impl Drop for FsrDx12Engine {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe { mdt_fsr_dx12_destroy(self.handle) };
                self.handle = std::ptr::null_mut();
            }
        }
    }

    pub fn find_xess_dir() -> Option<PathBuf> {
        neuralfx_roots()
            .into_iter()
            .map(|r| r.join("intel").join("xess"))
            .find(|p| p.join("libxess_fg.dll").is_file() && p.join("libxell.dll").is_file())
    }

    pub struct XessFgEngine {
        handle: *mut c_void,
        pub requested_mult: u8,
        pub max_mult: u8,
    }

    impl XessFgEngine {
        pub fn try_new(
            hwnd: *mut c_void,
            color_in_h: HANDLE,
            motion_in_h: HANDLE,
            width: u32,
            height: u32,
            requested_mult: u8,
            low_latency: bool,
        ) -> Result<Self, String> {
            let dir = find_xess_dir().ok_or_else(|| {
                "No se encontraron NeuralFX/runtimes/intel/xess/libxess_fg.dll y libxell.dll".to_string()
            })?;
            let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
            let mut max_mult = 2u32;
            let mut err_buf = [0u8; 256];
            let handle = unsafe {
                mdt_xess_fg_create(
                    wide.as_ptr(),
                    hwnd,
                    color_in_h.0,
                    motion_in_h.0,
                    width,
                    height,
                    requested_mult.clamp(2, 4) as u32,
                    if low_latency { 1 } else { 0 },
                    &mut max_mult,
                    err_buf.as_mut_ptr() as *mut c_char,
                    err_buf.len() as u32,
                )
            };
            if handle.is_null() {
                let msg = unsafe { CStr::from_ptr(err_buf.as_ptr() as *const c_char) }
                    .to_string_lossy()
                    .into_owned();
                return Err(if msg.is_empty() {
                    "Intel XeSS-FG no se pudo inicializar".to_string()
                } else {
                    msg
                });
            }
            Ok(Self {
                handle,
                requested_mult: requested_mult.clamp(2, 4),
                max_mult: (max_mult as u8).clamp(2, 4),
            })
        }

        /// Presents 1 real frame through XeSS-FG SwapChain and returns total frames presented (e.g. 2/3/4).
        pub fn present(&mut self, elapsed_ms: f32, use_vsync: bool) -> u32 {
            let t0 = std::time::Instant::now();
            let n = unsafe { mdt_xess_fg_present(self.handle, elapsed_ms, if use_vsync { 1 } else { 0 }) };
            let us = t0.elapsed().as_micros() as u64;
            DISPATCH_US.fetch_add(us, Ordering::Relaxed);
            DISPATCH_MAX_US.fetch_max(us, Ordering::Relaxed);
            DISPATCH_N.fetch_add(1, Ordering::Relaxed);
            if n > 0 { n as u32 } else { 0 }
        }
    }

    impl Drop for XessFgEngine {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe { mdt_xess_fg_destroy(self.handle) };
                self.handle = std::ptr::null_mut();
            }
        }
    }
}
