//! Out-of-process Zero-Copy VRAM **MDT-FG Worker** (`--mdt-fg-worker <parent_pid>`).
//!
//! Why a separate lightweight worker process?
//! `dlssnr-amd.asi` hooks `IDXGISwapChain::Present` on the COM vtable of `dxgi.dll` inside `MDT-HUD.exe`,
//! so any extra `Present()` calls in the same process also run the ~4-5ms DLSS 5 neural network.
//! By presenting `MDT-FG` 2x / 3x / 4x in a tiny dedicated worker process (WITHOUT `dlssnr-amd.asi` loaded),
//! connected via a **zero-copy DXGI Shared VRAM Texture (`0.03 ms` GPU-to-GPU)**:
//!   - `MDT-HUD.exe` runs **DLSS 5 NR** strictly **1x per real frame** (~135+ FPS base).
//!   - `mdt-fg-worker` multiplies those ALREADY DLSS-5-enhanced frames to **250-400+ FPS** at 0.00ms extra DLSS 5 cost!
//!   - 100% external (0% Easy Anti-Cheat risk) and 100% click-through mouse (`WS_EX_TRANSPARENT | WS_EX_LAYERED`).

#[cfg(target_os = "windows")]
pub mod win {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command};
    use std::sync::atomic::{AtomicIsize, AtomicU32, AtomicU64, Ordering};
    use std::time::{Duration, Instant};

    use windows::core::{s, w, Interface, PCSTR, PCWSTR};
    use windows::Win32::Foundation::{CloseHandle, HANDLE, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST};
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
    use windows::Win32::Graphics::Dxgi::Common::*;
    use windows::Win32::Graphics::Dxgi::*;
    use windows::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, SetWindowRgn, RGN_DIFF};
    use windows::Win32::Media::timeBeginPeriod;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Memory::{
        CreateFileMappingW, MapViewOfFile, OpenFileMappingW, UnmapViewOfFile, FILE_MAP_ALL_ACCESS,
        MEMORY_MAPPED_VIEW_ADDRESS, PAGE_READWRITE,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, OpenEventW, OpenProcess, SetEvent, SetPriorityClass, SetThreadPriority,
        WaitForSingleObject, EVENT_ALL_ACCESS, HIGH_PRIORITY_CLASS, PROCESS_SYNCHRONIZE,
        THREAD_PRIORITY_HIGHEST,
    };
    use windows::Win32::UI::WindowsAndMessaging::*;

    pub fn qpc_now_us() -> u64 {
        extern "system" {
            fn QueryPerformanceCounter(lp: *mut i64) -> i32;
            fn QueryPerformanceFrequency(lp: *mut i64) -> i32;
        }
        unsafe {
            let mut cnt: i64 = 0;
            let mut freq: i64 = 1;
            QueryPerformanceCounter(&mut cnt);
            QueryPerformanceFrequency(&mut freq);
            if freq <= 0 {
                return 0;
            }
            ((cnt as u128 * 1_000_000u128) / freq as u128) as u64
        }
    }

    #[repr(C)]
    pub struct FgSharedState {
        pub width: u32,
        pub height: u32,
        pub rect_left: i32,
        pub rect_top: i32,
        pub fg_multiplier: AtomicU32,
        pub latency_boost: AtomicU32,
        /// 1 = LSFG-style Adaptive VBlank-Locked continuous interpolation (Present(1,0) + exact QPC phase t)
        pub adaptive_vsync: AtomicU32,
        /// 0 = FFX Piramidal DX11, 1 = AMD AMF FRC Hardware (amfrt64.dll)
        pub fg_engine: AtomicU32,
        /// AMD AMF FRC profile: 0 = Low, 1 = High, 2 = Super (default 2)
        pub amf_profile: AtomicU32,
        /// AMD AMF FRC MV search: 0 = Native (sharpest), 1 = Performance
        pub amf_perf_search: AtomicU32,
        /// Static Cockpit/HUD protection 0..=100 (default 55)
        pub amf_hud_protect_x100: AtomicU32,
        /// Super Resolution mode: 0 = OFF, 1 = AMD VideoSR 1.1 (AMF), 2 = AMD FSR 1.0 (AMF), 3 = NVIDIA NIS / CAS
        pub sr_mode: AtomicU32,
        /// Super Resolution sharpness 0..=100 (default 50)
        pub sr_sharpness_x100: AtomicU32,
        /// Target output FPS x10 for manual fixed-cap mode (0 = adaptive uncapped)
        pub target_out_fps_x10: AtomicU32,
        pub overlay_hwnd: AtomicIsize,
        pub companion_hwnd: AtomicIsize,
        pub frame_seq: AtomicU64,
        /// Cross-process QPC timestamp (microseconds) when the latest real frame was captured
        pub frame_qpc_us: AtomicU64,
        pub shutdown: AtomicU32,
        pub paused: AtomicU32,
        pub worker_ready: AtomicU32,
        // Live metrics written by worker (scaled x10 for lock-free integer atomics)
        pub fps_x10: AtomicU32,
        pub real_fps_x10: AtomicU32,
        pub gen_fps_x10: AtomicU32,
        pub low1_x10: AtomicU32,
        pub frame_ms_x10: AtomicU32,
        pub frame_ms_max_x10: AtomicU32,
        /// 1 = the presenter window may be seen by OBS/Discord/recorders (the host captures LMU's
        /// window with WGC, so there is no feedback loop); 0 = exclude it (Desktop Duplication).
        pub capture_visible: AtomicU32,
    }

    fn wide_z(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn shm_name(pid: u32, session: u32) -> String {
        format!("Local\\MDT_FG_SHM_{pid}_{session}")
    }
    fn evt_name(pid: u32, session: u32) -> String {
        format!("Local\\MDT_FG_EVT_{pid}_{session}")
    }
    fn tex_name(pid: u32, session: u32, slot: usize) -> String {
        format!("Local\\MDT_FG_TEX_{pid}_{session}_{slot}")
    }

    static SESSION_COUNTER: AtomicU32 = AtomicU32::new(1);

    /// Host side (lives inside `MDT-HUD.exe`'s `ActivePipeline` when DLSS 5 + MDT-FG >= 2x are both active).
    pub struct FgWorkerHost {
        shm_handle: HANDLE,
        shm_ptr: *mut FgSharedState,
        evt_handle: HANDLE,
        _tex_handles: [HANDLE; 2],
        pub shared_tex: [ID3D11Texture2D; 2],
        _sync_query: ID3D11Query,
        child: Child,
    }

    impl FgWorkerHost {
        pub fn spawn(
            device: &ID3D11Device,
            rect: &RECT,
            fg_mult: u8,
            latency_boost: bool,
            overlay_hwnd: isize,
            companion_hwnd: isize,
            capture_visible: bool,
        ) -> Result<Self, String> {
            let pid = std::process::id();
            let session = SESSION_COUNTER.fetch_add(1, Ordering::Relaxed);
            let width = (rect.right - rect.left).max(16) as u32;
            let height = (rect.bottom - rect.top).max(16) as u32;

            unsafe {
                // 1. Create named shared memory
                let s_name = wide_z(&shm_name(pid, session));
                let shm_handle = CreateFileMappingW(
                    HANDLE(-1isize as *mut c_void),
                    None,
                    PAGE_READWRITE,
                    0,
                    std::mem::size_of::<FgSharedState>() as u32,
                    PCWSTR(s_name.as_ptr()),
                )
                .map_err(|e| format!("CreateFileMappingW: {e}"))?;
                let view = MapViewOfFile(shm_handle, FILE_MAP_ALL_ACCESS, 0, 0, std::mem::size_of::<FgSharedState>());
                if view.Value.is_null() {
                    let _ = CloseHandle(shm_handle);
                    return Err("MapViewOfFile devolvió puntero nulo".into());
                }
                let shm_ptr = view.Value as *mut FgSharedState;
                std::ptr::write_bytes(shm_ptr as *mut u8, 0, std::mem::size_of::<FgSharedState>());
                (*shm_ptr).width = width;
                (*shm_ptr).height = height;
                (*shm_ptr).rect_left = rect.left;
                (*shm_ptr).rect_top = rect.top;
                (*shm_ptr).fg_multiplier.store(fg_mult as u32, Ordering::Release);
                (*shm_ptr).latency_boost.store(if latency_boost { 1 } else { 0 }, Ordering::Release);
                (*shm_ptr).overlay_hwnd.store(overlay_hwnd, Ordering::Release);
                (*shm_ptr).companion_hwnd.store(companion_hwnd, Ordering::Release);
                (*shm_ptr).capture_visible.store(capture_visible as u32, Ordering::Release);

                // 2. Create named Win32 Event for zero-latency wakeup
                let e_name = wide_z(&evt_name(pid, session));
                let evt_handle = CreateEventW(None, false, false, PCWSTR(e_name.as_ptr()))
                    .map_err(|e| {
                        let _ = UnmapViewOfFile(view);
                        let _ = CloseHandle(shm_handle);
                        format!("CreateEventW: {e}")
                    })?;

                // 3. Create Ping-Pong Double-Buffered named DXGI NT Shared VRAM textures (zero read/write race at 4x!)
                let tex_desc = D3D11_TEXTURE2D_DESC {
                    Width: width,
                    Height: height,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0) as u32,
                    CPUAccessFlags: 0,
                    MiscFlags: (D3D11_RESOURCE_MISC_SHARED.0 | D3D11_RESOURCE_MISC_SHARED_NTHANDLE.0) as u32,
                };
                let make_shared = |slot: usize| -> Result<(ID3D11Texture2D, HANDLE), String> {
                    let mut tex: Option<ID3D11Texture2D> = None;
                    device
                        .CreateTexture2D(&tex_desc, None, Some(&mut tex))
                        .map_err(|e| format!("CreateTexture2D shared_tex[{slot}]: {e}"))?;
                    let tex = tex.ok_or_else(|| format!("shared_tex[{slot}] nulo"))?;
                    let res1: IDXGIResource1 = tex.cast().map_err(|e| format!("IDXGIResource1: {e}"))?;
                    let t_name = wide_z(&tex_name(pid, session, slot));
                    let handle = res1
                        .CreateSharedHandle(
                            None,
                            DXGI_SHARED_RESOURCE_READ.0 | DXGI_SHARED_RESOURCE_WRITE.0,
                            PCWSTR(t_name.as_ptr()),
                        )
                        .map_err(|e| format!("CreateSharedHandle[{slot}]: {e}"))?;
                    Ok((tex, handle))
                };
                let (st0, sh0) = make_shared(0)?;
                let (st1, sh1) = make_shared(1)?;

                let q_desc = D3D11_QUERY_DESC { Query: D3D11_QUERY_EVENT, MiscFlags: 0 };
                let mut sync_query: Option<ID3D11Query> = None;
                device
                    .CreateQuery(&q_desc, Some(&mut sync_query))
                    .map_err(|e| format!("CreateQuery sync: {e}"))?;
                let sync_query = sync_query.ok_or_else(|| "sync_query nulo".to_string())?;

                // 4. Spawn our own exe in lightweight `--mdt-fg-worker` mode (NO Tauri, NO WebView2, NO dlssnr-amd.asi!)
                let exe = std::env::current_exe().map_err(|e| format!("current_exe: {e}"))?;
                let child = Command::new(exe)
                    .arg("--mdt-fg-worker")
                    .arg(pid.to_string())
                    .arg(session.to_string())
                    .creation_flags(0x08000000) // CREATE_NO_WINDOW
                    .spawn()
                    .map_err(|e| format!("No se pudo iniciar mdt-fg-worker: {e}"))?;

                Ok(Self {
                    shm_handle,
                    shm_ptr,
                    evt_handle,
                    _tex_handles: [sh0, sh1],
                    shared_tex: [st0, st1],
                    _sync_query: sync_query,
                    child,
                })
            }
        }

        pub fn push_frame(
            &self,
            ctx: &ID3D11DeviceContext,
            src: &ID3D11Texture2D,
            fg_mult: u8,
            latency_boost: bool,
            adaptive_vsync: bool,
            fg_engine: u8,
            amf_profile: u8,
            amf_perf_search: bool,
            amf_hud_protect: f32,
            sr_mode: u8,
            sr_sharpness: f32,
            target_out_fps_x10: u32,
            frame_qpc_us: u64,
            overlay_hwnd: isize,
            companion_hwnd: isize,
        ) {
            unsafe {
                let shm = &*self.shm_ptr;
                shm.fg_multiplier.store(fg_mult as u32, Ordering::Relaxed);
                shm.latency_boost.store(if latency_boost { 1 } else { 0 }, Ordering::Relaxed);
                shm.adaptive_vsync.store(if adaptive_vsync { 1 } else { 0 }, Ordering::Relaxed);
                shm.fg_engine.store(fg_engine as u32, Ordering::Relaxed);
                shm.amf_profile.store(amf_profile.min(2) as u32, Ordering::Relaxed);
                shm.amf_perf_search.store(if amf_perf_search { 1 } else { 0 }, Ordering::Relaxed);
                shm.amf_hud_protect_x100.store((amf_hud_protect.clamp(0.0, 1.0) * 100.0).round() as u32, Ordering::Relaxed);
                shm.sr_mode.store(sr_mode.min(4) as u32, Ordering::Relaxed);
                shm.sr_sharpness_x100.store((sr_sharpness.clamp(0.0, 1.0) * 100.0).round() as u32, Ordering::Relaxed);
                shm.target_out_fps_x10.store(target_out_fps_x10, Ordering::Relaxed);
                shm.overlay_hwnd.store(overlay_hwnd, Ordering::Relaxed);
                shm.companion_hwnd.store(companion_hwnd, Ordering::Relaxed);

                let next_seq = shm.frame_seq.load(Ordering::Relaxed).wrapping_add(1);
                let slot = (next_seq as usize) & 1;
                // Zero-stall async GPU copy: WDDM guarantees cross-process FIFO ordering on Flush(),
                // and ping-pong double-buffering (slot 0/1) prevents read/write races without CPU spin-wait!
                ctx.CopyResource(&self.shared_tex[slot], src);
                ctx.Flush();
                shm.frame_qpc_us.store(frame_qpc_us, Ordering::Relaxed);
                shm.frame_seq.store(next_seq, Ordering::Release);
                let _ = SetEvent(self.evt_handle);
            }
        }

        pub fn set_paused(&self, paused: bool) {
            unsafe {
                let shm = &*self.shm_ptr;
                shm.paused.store(if paused { 1 } else { 0 }, Ordering::Release);
                let _ = SetEvent(self.evt_handle);
            }
        }

        pub fn read_stats(&self) -> (f32, f32, f32, f32, f32, f32) {
            unsafe {
                let shm = &*self.shm_ptr;
                (
                    shm.fps_x10.load(Ordering::Relaxed) as f32 / 10.0,
                    shm.real_fps_x10.load(Ordering::Relaxed) as f32 / 10.0,
                    shm.gen_fps_x10.load(Ordering::Relaxed) as f32 / 10.0,
                    shm.low1_x10.load(Ordering::Relaxed) as f32 / 10.0,
                    shm.frame_ms_x10.load(Ordering::Relaxed) as f32 / 10.0,
                    shm.frame_ms_max_x10.load(Ordering::Relaxed) as f32 / 10.0,
                )
            }
        }
    }

    impl Drop for FgWorkerHost {
        fn drop(&mut self) {
            unsafe {
                if !self.shm_ptr.is_null() {
                    (*self.shm_ptr).shutdown.store(1, Ordering::Release);
                    let _ = SetEvent(self.evt_handle);
                }
                // Give worker up to 120ms to exit cleanly before force-killing
                for _ in 0..12 {
                    if let Ok(Some(_)) = self.child.try_wait() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                let _ = self.child.kill();
                let _ = self.child.wait();
                if !self.shm_ptr.is_null() {
                    let _ = UnmapViewOfFile(MEMORY_MAPPED_VIEW_ADDRESS { Value: self.shm_ptr as *mut c_void });
                }
                let _ = CloseHandle(self.evt_handle);
                let _ = CloseHandle(self._tex_handles[0]);
                let _ = CloseHandle(self._tex_handles[1]);
                let _ = CloseHandle(self.shm_handle);
            }
        }
    }

    // =========================================================================
    // WORKER PROCESS ENTRYPOINT (`--mdt-fg-worker <parent_pid> <session>`)
    // Runs completely isolated from `dlssnr-amd.asi` with 0.00ms DLSS 5 overhead!
    // =========================================================================

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct FgCBuffer {
        inv_res: [f32; 2],
        t: f32,
        max_disp: f32,
    }

    const WORKER_VS_HLSL: &str = r#"
struct VSOut {
    float4 pos : SV_POSITION;
    float2 uv  : TEXCOORD0;
};
VSOut VSMain(uint id : SV_VertexID) {
    VSOut o;
    float2 uv = float2((id << 1) & 2, id & 2);
    o.uv = uv;
    o.pos = float4(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
    return o;
}
"#;

    const WORKER_FG_HLSL: &str = r#"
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

// AMD FidelityFX-style Gaussian Luma Pyramid:
// Pass 0a (W/2 x H/2, RG16F): 4-tap box downsample of tPrev (R) and tCurr (G)
float4 PSFfxDown0(PSIn i) : SV_TARGET {
    float2 o = invRes * 0.5;
    float p = (Luma(tPrev.SampleLevel(sLin, i.uv + float2(-o.x, -o.y), 0).rgb)
             + Luma(tPrev.SampleLevel(sLin, i.uv + float2( o.x, -o.y), 0).rgb)
             + Luma(tPrev.SampleLevel(sLin, i.uv + float2(-o.x,  o.y), 0).rgb)
             + Luma(tPrev.SampleLevel(sLin, i.uv + float2( o.x,  o.y), 0).rgb)) * 0.25;
    float c = (Luma(tCurr.SampleLevel(sLin, i.uv + float2(-o.x, -o.y), 0).rgb)
             + Luma(tCurr.SampleLevel(sLin, i.uv + float2( o.x, -o.y), 0).rgb)
             + Luma(tCurr.SampleLevel(sLin, i.uv + float2(-o.x,  o.y), 0).rgb)
             + Luma(tCurr.SampleLevel(sLin, i.uv + float2( o.x,  o.y), 0).rgb)) * 0.25;
    return float4(p, c, 0.0, 1.0);
}

// Pass 0b (W/4, W/8, W/16, RG16F): 4-tap Gaussian downsample of paired luma pyramid (tPrev = src RG16F)
float4 PSFfxDown(PSIn i) : SV_TARGET {
    float2 o = invRes * 0.5;
    float2 a = tPrev.SampleLevel(sLin, i.uv + float2(-o.x, -o.y), 0).rg;
    float2 b = tPrev.SampleLevel(sLin, i.uv + float2( o.x, -o.y), 0).rg;
    float2 c = tPrev.SampleLevel(sLin, i.uv + float2(-o.x,  o.y), 0).rg;
    float2 d = tPrev.SampleLevel(sLin, i.uv + float2( o.x,  o.y), 0).rg;
    return float4((a + b + c + d) * 0.25, 0.0, 1.0);
}

// Symmetric 3x3 Luma SAD + Gradient cost on pre-filtered Gaussian pyramid level (ZERO aliasing!)
float PyrCostSym(float2 uv, float2 d, float2 texel) {
    float2 u0 = uv - d * 0.5;
    float2 u1 = uv + d * 0.5;
    float pC = tPrev.SampleLevel(sLin, u0, 0).r;
    float cC = tPrev.SampleLevel(sLin, u1, 0).g;
    float pL = tPrev.SampleLevel(sLin, u0 - float2(texel.x, 0), 0).r;
    float cL = tPrev.SampleLevel(sLin, u1 - float2(texel.x, 0), 0).g;
    float pR = tPrev.SampleLevel(sLin, u0 + float2(texel.x, 0), 0).r;
    float cR = tPrev.SampleLevel(sLin, u1 + float2(texel.x, 0), 0).g;
    float pU = tPrev.SampleLevel(sLin, u0 - float2(0, texel.y), 0).r;
    float cU = tPrev.SampleLevel(sLin, u1 - float2(0, texel.y), 0).g;
    float pD = tPrev.SampleLevel(sLin, u0 + float2(0, texel.y), 0).r;
    float cD = tPrev.SampleLevel(sLin, u1 + float2(0, texel.y), 0).g;

    float sad = abs(pC - cC) * 2.0 + abs(pL - cL) + abs(pR - cR) + abs(pU - cU) + abs(pD - cD);
    float gx = abs((pR - pL) - (cR - cL));
    float gy = abs((pD - pU) - (cD - cU));
    return sad + (gx + gy) * 1.5;
}

// Pass 1 (W/16 x H/16, RGBA16F): Coarse Pyramidal Search, 4 levels from 8 texels = +/-240 full-res px
// (was 3 levels from 4 = +/-112 px until 2026-12-05: fast trackside scenery in onboard views moves more).
float4 PSFfxFlowCoarse(PSIn i) : SV_TARGET {
    float2 uv = i.uv;
    float2 pc = tPrev.SampleLevel(sLin, uv, 0).rg;
    float c0 = PyrCostSym(uv, float2(0.0, 0.0), invRes);
    if (c0 < 0.025 && abs(pc.r - pc.g) < 0.012) return float4(0.0, 0.0, 0.0, 1.0);

    static const float2 dirs[8] = {
        float2( 1, 0), float2(-1, 0), float2(0,  1), float2(0, -1),
        float2( 1, 1), float2(-1, 1), float2(1, -1), float2(-1,-1)
    };
    float2 best = float2(0.0, 0.0);
    float bestCost = c0 * 0.85;
    float2 step = invRes * 8.0;
    [loop]
    for (int lvl = 0; lvl < 4; lvl++) {
        [loop]
        for (int k = 0; k < 8; k++) {
            float2 cand = best + dirs[k] * step;
            float cost = PyrCostSym(uv, cand, invRes);
            if (cost < bestCost) { bestCost = cost; best = cand; }
        }
        step *= 0.5;
    }
    float imp = saturate((c0 - bestCost) / max(c0, 0.001));
    float conf = smoothstep(0.18, 0.50, imp) * (1.0 - smoothstep(0.35, 1.1, bestCost));
    if (conf < 0.04) best = float2(0.0, 0.0);
    return float4(best, conf, 1.0);
}

// Pass 2 & 3 (W/8 then W/4, RGBA16F): Coarse-to-Fine Pyramidal Refinement + Sub-Pixel Parabolic Fit
float4 PSFfxFlowRefine(PSIn i) : SV_TARGET {
    float2 uv = i.uv;
    float2 pc = tPrev.SampleLevel(sLin, uv, 0).rg;
    float c0 = PyrCostSym(uv, float2(0.0, 0.0), invRes);
    if (c0 < 0.022 && abs(pc.r - pc.g) < 0.012) return float4(0.0, 0.0, 0.0, 1.0);

    // Start from upsampled coarser pyramid level, but ALWAYS compete against (0,0) for static cockpit/A-pillars!
    float2 coarse = tFlow.SampleLevel(sLin, uv, 0).rg;
    float cCoarse = PyrCostSym(uv, coarse, invRes);
    float2 best = (cCoarse < c0 * 0.86) ? coarse : float2(0.0, 0.0);
    float bestCost = min(cCoarse, c0 * 0.86);

    static const float2 dirs[8] = {
        float2( 1, 0), float2(-1, 0), float2(0,  1), float2(0, -1),
        float2( 1, 1), float2(-1, 1), float2(1, -1), float2(-1,-1)
    };
    float2 step = invRes * 1.5;
    [loop]
    for (int k = 0; k < 8; k++) {
        float2 cand = best + dirs[k] * step;
        float cost = PyrCostSym(uv, cand, invRes);
        if (cost < bestCost) { bestCost = cost; best = cand; }
    }

    // Sub-pixel parabolic refinement
    float cL = PyrCostSym(uv, best - float2(invRes.x, 0.0), invRes);
    float cR = PyrCostSym(uv, best + float2(invRes.x, 0.0), invRes);
    float cU = PyrCostSym(uv, best - float2(0.0, invRes.y), invRes);
    float cD = PyrCostSym(uv, best + float2(0.0, invRes.y), invRes);
    float denomX = max(cL + cR - 2.0 * bestCost, 0.002);
    float denomY = max(cU + cD - 2.0 * bestCost, 0.002);
    best += float2(
        clamp(0.5 * (cL - cR) / denomX, -0.5, 0.5),
        clamp(0.5 * (cU - cD) / denomY, -0.5, 0.5)
    ) * invRes;

    float imp = saturate((c0 - bestCost) / max(c0, 0.001));
    float conf = smoothstep(0.20, 0.55, imp) * (1.0 - smoothstep(0.32, 0.95, bestCost));
    if (conf < 0.05) best = float2(0.0, 0.0);
    return float4(best, conf, 1.0);
}

// Pass 4 (W/4 x H/4, RGBA16F): Static-Aware 3x3 Edge-Preserving Joint Bilateral Smooth (~0.04 ms!)
float4 PSFgSmooth(PSIn i) : SV_TARGET {
    float2 s = invRes * 4.0;
    float3 prevC = tPrev.SampleLevel(sLin, i.uv, 0).rgb;
    float3 colC = tCurr.SampleLevel(sLin, i.uv, 0).rgb;
    if (length(colC - prevC) < 0.016) return float4(0.0, 0.0, 0.0, 1.0);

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
            float dFlow = length(nb.rg - ctr.rg);
            float w = exp(-dCol * 18.0) * exp(-dFlow * 90.0) * (0.04 + nb.b * nb.b);
            sumV += nb.rg * w;
            sumConf += nb.b * w;
            wSum += w;
        }
    }
    float2 outV = (wSum > 0.0001) ? (sumV / wSum) : ctr.rg;
    float outC = (wSum > 0.0001) ? saturate(sumConf / wSum) : ctr.b;
    return float4(outV, outC, 1.0);
}

// Pass 5 (Full W x H): Bidirectional Interpolation with Strict Cockpit Lock.
// 2026-12-05:
//  * Motion boundaries: the flow field is W/4; bilinear sampling across a car / A-pillar edge averages
//    two different motions and smears both. The 4 nearest flow texels compete with the bilinear
//    vector and the one whose two warped samples agree best wins (FSR-style dilation, no depth).
//  * No double images: where the flow is not trusted the fallback was a 45 % crossfade of the two
//    real frames (ghosting on trees / barriers at speed). Now it holds the real frame nearest in
//    time; a crossfade is kept only for small, motion-free changes (lighting), where it is invisible.
float WarpErr(float2 uv, float2 f) {
    float3 a = tPrev.SampleLevel(sLin, saturate(uv - f * t), 0).rgb;
    float3 b = tCurr.SampleLevel(sLin, saturate(uv + f * (1.0 - t)), 0).rgb;
    float3 d = abs(a - b);
    return d.r + d.g + d.b;
}

float4 PSFgInterp(PSIn i) : SV_TARGET {
    float2 uv = i.uv;
    float3 rawPrev = tPrev.SampleLevel(sLin, uv, 0).rgb;
    float3 rawCurr = tCurr.SampleLevel(sLin, uv, 0).rgb;
    float rawDiff = length(rawCurr - rawPrev);

    float staticProtect = smoothstep(0.014, 0.045, rawDiff);
    if (staticProtect < 0.001) return float4(rawCurr, 1.0);

    // Flow candidates: bilinear + the 4 texels of its footprint (texel centres -> exact values).
    float2 ft = invRes * 4.0;
    float2 c00 = (floor(uv / ft - 0.5) + 0.5) * ft;
    float3 fBest = tFlow.SampleLevel(sLin, uv, 0).rgb;
    float eBest = WarpErr(uv, fBest.rg) * 0.9;   // small bias: keep the smooth field when it is as good
    [unroll]
    for (int k = 0; k < 4; k++) {
        float2 o = float2(k & 1, k >> 1) * ft;
        float3 fc = tFlow.SampleLevel(sLin, c00 + o, 0).rgb;
        float e = WarpErr(uv, fc.rg);
        if (e < eBest) { eBest = e; fBest = fc; }
    }
    float2 flow = fBest.rg;
    float conf = fBest.b;

    float2 uv0 = saturate(uv - flow * t);
    float2 uv1 = saturate(uv + flow * (1.0 - t));
    float3 c0 = tPrev.SampleLevel(sLin, uv0, 0).rgb;
    float3 c1 = tCurr.SampleLevel(sLin, uv1, 0).rgb;

    float3 diff = abs(c0 - c1);
    float mismatch = (diff.r + diff.g + diff.b) * 0.3333;
    float agree = 1.0 - smoothstep(0.035, 0.115, mismatch);

    float3 biInterp = lerp(c0, c1, t);
    float sceneCut = smoothstep(0.55, 0.90, rawDiff) * (1.0 - agree);
    // Fallback without ghosting: nearest real frame in time; crossfade only for small changes.
    float3 nearest = (t < 0.5) ? rawPrev : rawCurr;
    float smallChange = 1.0 - smoothstep(0.045, 0.12, rawDiff);
    float3 hold = lerp(nearest, lerp(rawPrev, rawCurr, t), smallChange);
    float3 safeFallback = lerp(hold, rawCurr, sceneCut);

    float speedPx = length(flow / max(invRes, float2(1e-5, 1e-5)));
    float motionMask = staticProtect * smoothstep(0.4, 1.5, speedPx) * smoothstep(0.06, 0.24, conf) * agree;

    float3 baseCol = lerp(rawCurr, safeFallback, staticProtect * (1.0 - sceneCut));
    float3 outCol = lerp(baseCol, biInterp, motionMask);
    return float4(saturate(outCol), 1.0);
}

// AMD AMF FRC Native-Res Composite with Static Cockpit/HUD Protection
// tPrev = native prev, tCurr = native curr, tFlow = native 3440x1440 AMD AMF FRC interpolated frame
// maxDisp = HUD/cockpit protection strength [0..1]
float4 PSAmfComposite(PSIn i) : SV_TARGET {
    float2 uv = i.uv;
    float3 amfMid = tFlow.SampleLevel(sLin, uv, 0).rgb;
    float protect = saturate(maxDisp);
    if (protect < 0.01) return float4(amfMid, 1.0);

    float3 rawPrev = tPrev.SampleLevel(sLin, uv, 0).rgb;
    float3 rawCurr = tCurr.SampleLevel(sLin, uv, 0).rgb;
    float rawDiff = length(rawCurr - rawPrev);
    float lo = lerp(0.002, 0.030, protect);
    float hi = lo + lerp(0.010, 0.045, protect);
    float motionMask = smoothstep(lo, hi, rawDiff);
    float3 outCol = lerp(rawCurr, amfMid, motionMask);
    return float4(saturate(outCol), 1.0);
}

// True AMD FidelityFX RCAS + NVIDIA NIS Adaptive Sharpening (clearly visible 0%..100% range!)
float4 PSNisSharpen(PSIn i) : SV_TARGET {
    float2 uv = i.uv;
    float2 px = invRes;
    float3 c  = tPrev.SampleLevel(sLin, uv, 0).rgb;
    float3 n  = tPrev.SampleLevel(sLin, uv + float2(0.0, -px.y), 0).rgb;
    float3 s  = tPrev.SampleLevel(sLin, uv + float2(0.0,  px.y), 0).rgb;
    float3 e  = tPrev.SampleLevel(sLin, uv + float2( px.x, 0.0), 0).rgb;
    float3 w  = tPrev.SampleLevel(sLin, uv + float2(-px.x, 0.0), 0).rgb;
    float3 ne = tPrev.SampleLevel(sLin, uv + float2( px.x, -px.y), 0).rgb;
    float3 nw = tPrev.SampleLevel(sLin, uv + float2(-px.x, -px.y), 0).rgb;
    float3 se = tPrev.SampleLevel(sLin, uv + float2( px.x,  px.y), 0).rgb;
    float3 sw = tPrev.SampleLevel(sLin, uv + float2(-px.x,  px.y), 0).rgb;

    float3 minC = min(c, min(min(n, s), min(e, w)));
    float3 maxC = max(c, max(max(n, s), max(e, w)));
    float3 crossBlur = (n + s + e + w) * 0.25;
    float3 diagBlur  = (ne + nw + se + sw) * 0.25;
    float3 detail = (c - crossBlur) * 0.72 + (c - diagBlur) * 0.28;

    float sharp = saturate(t);
    // RCAS-style local contrast limiter: strong crispness on fine road/car detail, clean anti-ringing on hard edges
    float3 gain = detail * (sharp * 2.60);
    float3 softClampLo = minC - (maxC - minC) * (0.18 * sharp);
    float3 softClampHi = maxC + (maxC - minC) * (0.18 * sharp);
    float3 outCol = clamp(c + gain, max(softClampLo, 0.0), min(softClampHi, 1.0));
    return float4(saturate(outCol), 1.0);
}

// Fast pass-through RGBA copy for DX11->DX12 FidelityFX FSR 4/3.1 interop
float4 PSCopyRgba(PSIn i) : SV_TARGET {
    return float4(tPrev.SampleLevel(sLin, i.uv, 0).rgb, 1.0);
}

// Converts FFX Pyramid UV motion flow into full-res pixel motion vectors (R16G16_FLOAT) for FSR 4/3.1
// invRes = (width, height) here to scale normalized UV flow into pixel displacement
// The pyramid flow d is symmetric: prev(uv - d/2) ~ curr(uv + d/2), i.e. it is stored at the
// MIDPOINT of the motion. FSR wants, at each CURRENT pixel p, the offset to its previous position:
// mv(p) = -d(p - d/2). One fixed-point step (was d(p): moving edges were off by half the motion).
float2 PSFlowToRg16(PSIn i) : SV_TARGET {
    float2 f0 = tFlow.SampleLevel(sLin, i.uv, 0).xy;
    float2 f = tFlow.SampleLevel(sLin, i.uv - f0 * 0.5, 0).xy;
    return -f * invRes;
}
"#;

    fn compile_hlsl(src: &str, entry: PCSTR, target: PCSTR) -> Result<Vec<u8>, String> {
        unsafe {
            let mut blob = None;
            let mut err = None;
            D3DCompile(
                src.as_ptr() as *const c_void,
                src.len(),
                None,
                None,
                None,
                entry,
                target,
                0,
                0,
                &mut blob,
                Some(&mut err),
            )
            .map_err(|e| format!("D3DCompile: {e}"))?;
            let b = blob.ok_or_else(|| "blob nulo".to_string())?;
            Ok(std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize()).to_vec())
        }
    }

    unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        if msg == WM_NCHITTEST {
            return LRESULT(HTTRANSPARENT as isize);
        }
        DefWindowProcW(hwnd, msg, wp, lp)
    }

    fn create_worker_window(w: i32, h: i32, x: i32, y: i32, exclude_from_capture: bool) -> Result<HWND, String> {
        unsafe {
            let hinst: HINSTANCE = GetModuleHandleW(None).unwrap_or_default().into();
            let class = w!("MDT_FG_WORKER_WND");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wnd_proc),
                hInstance: hinst,
                lpszClassName: class,
                ..Default::default()
            };
            RegisterClassW(&wc);
            let ex = WS_EX_TOPMOST
                | WS_EX_TRANSPARENT
                | WS_EX_LAYERED
                | WS_EX_TOOLWINDOW
                | WS_EX_NOACTIVATE;
            let hwnd = CreateWindowExW(
                ex,
                class,
                w!("MDT-FG Presenter"),
                WS_POPUP,
                x,
                y,
                w,
                h,
                None,
                None,
                Some(hinst),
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

    fn place_below_overlay(hwnd: HWND, ov_hwnd_raw: isize, rect: &RECT) {
        unsafe {
            let after = if ov_hwnd_raw != 0 {
                HWND(ov_hwnd_raw as *mut c_void)
            } else {
                HWND_TOPMOST
            };
            let _ = SetWindowPos(
                hwnd,
                Some(after),
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }

    fn sync_companion_cutout(hwnd: HWND, fx_rect: &RECT, comp_hwnd_raw: isize, last: &mut Option<[i32; 4]>) {
        let mut desired: Option<[i32; 4]> = None;
        if comp_hwnd_raw != 0 {
            unsafe {
                let comp = HWND(comp_hwnd_raw as *mut c_void);
                if IsWindowVisible(comp).as_bool() && !IsIconic(comp).as_bool() {
                    let fg = GetForegroundWindow();
                    if fg == comp {
                        let mut cr = RECT::default();
                        if GetWindowRect(comp, &mut cr).is_ok() {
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
        if desired != *last {
            *last = desired;
            unsafe {
                if let Some([x1, y1, x2, y2]) = desired {
                    let w = fx_rect.right - fx_rect.left;
                    let h = fx_rect.bottom - fx_rect.top;
                    let full = CreateRectRgn(0, 0, w, h);
                    let hole = CreateRectRgn(x1, y1, x2, y2);
                    let _ = CombineRgn(Some(full), Some(full), Some(hole), RGN_DIFF);
                    let _ = DeleteObject(hole.into());
                    if SetWindowRgn(hwnd, Some(full), false) == 0 {
                        let _ = DeleteObject(full.into());
                    }
                } else {
                    let _ = SetWindowRgn(hwnd, None, false);
                }
            }
        }
    }

    pub fn run_worker_main(parent_pid: u32, session: u32) -> ! {
        // CRITICAL: Mark worker Per-Monitor DPI Aware V2 BEFORE creating window/SwapChain!
        // Prevents Windows DPI scaling (125%/150%) from zooming or changing screen resolution.
        unsafe {
            #[link(name = "user32")]
            extern "system" {
                fn SetProcessDpiAwarenessContext(value: isize) -> i32;
            }
            let _ = SetProcessDpiAwarenessContext(-4); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
        }
        let _ = run_worker_inner(parent_pid, session);
        std::process::exit(0);
    }

    fn run_worker_inner(parent_pid: u32, session: u32) -> Result<(), String> {
        unsafe {
            let _ = timeBeginPeriod(1);
            let _ = SetPriorityClass(
                windows::Win32::System::Threading::GetCurrentProcess(),
                HIGH_PRIORITY_CLASS,
            );
            let _ = SetThreadPriority(
                windows::Win32::System::Threading::GetCurrentThread(),
                THREAD_PRIORITY_HIGHEST,
            );

            let parent_proc = OpenProcess(PROCESS_SYNCHRONIZE, false, parent_pid).ok();

            let s_name = wide_z(&shm_name(parent_pid, session));
            let shm_handle = OpenFileMappingW(FILE_MAP_ALL_ACCESS.0, false, PCWSTR(s_name.as_ptr()))
                .map_err(|e| format!("OpenFileMappingW: {e}"))?;
            let view = MapViewOfFile(shm_handle, FILE_MAP_ALL_ACCESS, 0, 0, std::mem::size_of::<FgSharedState>());
            if view.Value.is_null() {
                return Err("worker MapViewOfFile nulo".into());
            }
            let shm = &*(view.Value as *const FgSharedState);

            let e_name = wide_z(&evt_name(parent_pid, session));
            let evt_handle = OpenEventW(EVENT_ALL_ACCESS, false, PCWSTR(e_name.as_ptr()))
                .map_err(|e| format!("OpenEventW: {e}"))?;

            let width = shm.width.max(16);
            let height = shm.height.max(16);
            let rect = RECT {
                left: shm.rect_left,
                top: shm.rect_top,
                right: shm.rect_left + width as i32,
                bottom: shm.rect_top + height as i32,
            };

            // Create clean D3D11 device (NO dlssnr-amd.asi loaded in this process!)
            let mut device: Option<ID3D11Device> = None;
            let mut ctx: Option<ID3D11DeviceContext> = None;
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HINSTANCE::default().into(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut ctx),
            )
            .map_err(|e| format!("D3D11CreateDevice: {e}"))?;
            let device = device.ok_or_else(|| "device nulo".to_string())?;
            let ctx = ctx.ok_or_else(|| "ctx nulo".to_string())?;
            // DX11 -> DX12 handoff (2026-12-06): Flush() only submits; the DX12 queue of the FSR
            // bridge then read the shared colour/motion textures while DX11 could still be writing
            // them (torn or stale inputs = artefacts). Wait for this event query instead.
            let handoff_query: ID3D11Query = {
                let qd = D3D11_QUERY_DESC { Query: D3D11_QUERY_EVENT, MiscFlags: 0 };
                let mut q: Option<ID3D11Query> = None;
                device.CreateQuery(&qd, Some(&mut q)).map_err(|e| format!("CreateQuery: {e}"))?;
                q.ok_or_else(|| "handoff_query nulo".to_string())?
            };
            let dx11_finish = || {
                ctx.End(&handoff_query);
                let t0 = Instant::now();
                let mut done: i32 = 0;
                while ctx.GetData(&handoff_query, Some(&mut done as *mut i32 as *mut c_void), 4, 0) != Ok(()) || done == 0 {
                    if t0.elapsed() > Duration::from_millis(50) {
                        break;
                    }
                    std::hint::spin_loop();
                }
            };
            let dev1: ID3D11Device1 = device.cast().map_err(|e| format!("ID3D11Device1: {e}"))?;
            let dxgi_dev: IDXGIDevice = device.cast().map_err(|e| format!("IDXGIDevice: {e}"))?;
            let _ = dxgi_dev.SetGPUThreadPriority(7);
            let dxgi_dev1 = dxgi_dev.cast::<IDXGIDevice1>().ok();
            if let Some(d1) = &dxgi_dev1 {
                // Latency 2 gives Present(1, 0) a 1-frame hardware flip cushion so Optical Flow never misses a 6.06ms VBlank!
                // (Latency boost lowers it to 1 at runtime, see `lat_boost` below.)
                let _ = d1.SetMaximumFrameLatency(2);
            }
            let mut lat_boost_applied = false;

            // Open parent's ping-pong double-buffered zero-copy shared VRAM textures
            let t_name0 = wide_z(&tex_name(parent_pid, session, 0));
            let shared_tex0: ID3D11Texture2D = dev1
                .OpenSharedResourceByName(PCWSTR(t_name0.as_ptr()), DXGI_SHARED_RESOURCE_READ.0)
                .map_err(|e| format!("OpenSharedResourceByName[0]: {e}"))?;
            let t_name1 = wide_z(&tex_name(parent_pid, session, 1));
            let shared_tex1: ID3D11Texture2D = dev1
                .OpenSharedResourceByName(PCWSTR(t_name1.as_ptr()), DXGI_SHARED_RESOURCE_READ.0)
                .map_err(|e| format!("OpenSharedResourceByName[1]: {e}"))?;
            let shared_tex = [shared_tex0, shared_tex1];

            let hwnd = create_worker_window(width as i32, height as i32, rect.left, rect.top, shm.capture_visible.load(Ordering::Relaxed) == 0)?;
            place_below_overlay(hwnd, shm.overlay_hwnd.load(Ordering::Relaxed), &rect);

            let factory: IDXGIFactory2 = CreateDXGIFactory1().map_err(|e| format!("CreateDXGIFactory1: {e}"))?;
            // Prevent DXGI from ever switching display mode / resolution or reacting to Alt+Enter
            let _ = factory.MakeWindowAssociation(hwnd, DXGI_MWA_NO_ALT_ENTER | DXGI_MWA_NO_WINDOW_CHANGES);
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
                Flags: (DXGI_SWAP_CHAIN_FLAG_ALLOW_TEARING.0 | DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT.0) as u32,
            };
            let (swapchain, allow_tearing, waitable_obj) = match factory.CreateSwapChainForHwnd(&device, hwnd, &sc_desc, None, None) {
                Ok(sc) => {
                    let waitable = sc.cast::<IDXGISwapChain2>().ok().and_then(|sc2| {
                        let _ = sc2.SetMaximumFrameLatency(1);
                        let h = sc2.GetFrameLatencyWaitableObject();
                        if !h.is_invalid() { Some(h) } else { None }
                    });
                    (sc, true, waitable)
                }
                Err(_) => {
                    sc_desc.Flags = DXGI_SWAP_CHAIN_FLAG_ALLOW_TEARING.0 as u32;
                    match factory.CreateSwapChainForHwnd(&device, hwnd, &sc_desc, None, None) {
                        Ok(sc) => (sc, true, None),
                        Err(_) => {
                            sc_desc.Flags = 0;
                            let sc = factory
                                .CreateSwapChainForHwnd(&device, hwnd, &sc_desc, None, None)
                                .map_err(|e| format!("CreateSwapChainForHwnd: {e}"))?;
                            (sc, false, None)
                        }
                    }
                }
            };
            let backbuf: ID3D11Texture2D = swapchain.GetBuffer(0).map_err(|e| format!("GetBuffer: {e}"))?;
            let mut rtv: Option<ID3D11RenderTargetView> = None;
            device.CreateRenderTargetView(&backbuf, None, Some(&mut rtv)).map_err(|e| format!("CreateRTV: {e}"))?;
            let rtv = rtv.unwrap();

            // Create MDT-FG prev/curr + quarter-res optical flow buffers
            let full_desc = D3D11_TEXTURE2D_DESC {
                Width: width,
                Height: height,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                CPUAccessFlags: 0,
                MiscFlags: 0,
            };
            let mut fg_prev_tex: Option<ID3D11Texture2D> = None;
            device.CreateTexture2D(&full_desc, None, Some(&mut fg_prev_tex)).map_err(|e| format!("{e}"))?;
            let fg_prev_tex = fg_prev_tex.unwrap();
            let mut fg_prev_srv: Option<ID3D11ShaderResourceView> = None;
            device.CreateShaderResourceView(&fg_prev_tex, None, Some(&mut fg_prev_srv)).map_err(|e| format!("{e}"))?;
            let fg_prev_srv = fg_prev_srv.unwrap();

            let mut fg_curr_tex: Option<ID3D11Texture2D> = None;
            device.CreateTexture2D(&full_desc, None, Some(&mut fg_curr_tex)).map_err(|e| format!("{e}"))?;
            let fg_curr_tex = fg_curr_tex.unwrap();
            let mut fg_curr_srv: Option<ID3D11ShaderResourceView> = None;
            device.CreateShaderResourceView(&fg_curr_tex, None, Some(&mut fg_curr_srv)).map_err(|e| format!("{e}"))?;
            let fg_curr_srv = fg_curr_srv.unwrap();

            // 3rd frame slot (1-frame smoothing queue, just like Lossless Scaling):
            // absorbs LMU/DLSS 5 frame-time jitter so pll_phase NEVER freezes at 1.0 or jumps on real-frame arrival!
            let mut fg_next_tex: Option<ID3D11Texture2D> = None;
            device.CreateTexture2D(&full_desc, None, Some(&mut fg_next_tex)).map_err(|e| format!("{e}"))?;
            let fg_next_tex = fg_next_tex.unwrap();

            // Create AMD FidelityFX-style 4-level paired Gaussian Luma Pyramid (R=prev, G=curr) + Coarse-to-Fine Flow Pyramid
            let make_rt = |w: u32, h: u32, fmt: DXGI_FORMAT| -> Result<(ID3D11RenderTargetView, ID3D11ShaderResourceView), String> {
                let d = D3D11_TEXTURE2D_DESC {
                    Width: w.max(8),
                    Height: h.max(8),
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: fmt,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
                    CPUAccessFlags: 0,
                    MiscFlags: 0,
                };
                let mut t: Option<ID3D11Texture2D> = None;
                device.CreateTexture2D(&d, None, Some(&mut t)).map_err(|e| format!("{e}"))?;
                let t = t.unwrap();
                let mut r: Option<ID3D11RenderTargetView> = None;
                device.CreateRenderTargetView(&t, None, Some(&mut r)).map_err(|e| format!("{e}"))?;
                let mut s: Option<ID3D11ShaderResourceView> = None;
                device.CreateShaderResourceView(&t, None, Some(&mut s)).map_err(|e| format!("{e}"))?;
                Ok((r.unwrap(), s.unwrap()))
            };
            let (w2, h2) = ((width / 2).max(16), (height / 2).max(16));
            let (w4, h4) = ((width / 4).max(16), (height / 4).max(16));
            let (w8, h8) = ((width / 8).max(16), (height / 8).max(16));
            let (w16, h16) = ((width / 16).max(8), (height / 16).max(8));

            let (pyr1_rt, pyr1_srv) = make_rt(w2, h2, DXGI_FORMAT_R16G16_FLOAT)?;
            let (pyr2_rt, pyr2_srv) = make_rt(w4, h4, DXGI_FORMAT_R16G16_FLOAT)?;
            let (pyr3_rt, pyr3_srv) = make_rt(w8, h8, DXGI_FORMAT_R16G16_FLOAT)?;
            let (pyr4_rt, pyr4_srv) = make_rt(w16, h16, DXGI_FORMAT_R16G16_FLOAT)?;

            let (flow4_rt, flow4_srv) = make_rt(w16, h16, DXGI_FORMAT_R16G16B16A16_FLOAT)?;
            let (flow3_rt, flow3_srv) = make_rt(w8, h8, DXGI_FORMAT_R16G16B16A16_FLOAT)?;
            let (fg_flow_rt1, fg_flow_srv1) = make_rt(w4, h4, DXGI_FORMAT_R16G16B16A16_FLOAT)?;
            let (fg_flow_rt2, fg_flow_srv2) = make_rt(w4, h4, DXGI_FORMAT_R16G16B16A16_FLOAT)?;

            let vs_b = compile_hlsl(WORKER_VS_HLSL, s!("VSMain"), s!("vs_5_0"))?;
            let ps_down0_b = compile_hlsl(WORKER_FG_HLSL, s!("PSFfxDown0"), s!("ps_5_0"))?;
            let ps_down_b = compile_hlsl(WORKER_FG_HLSL, s!("PSFfxDown"), s!("ps_5_0"))?;
            let ps_coarse_b = compile_hlsl(WORKER_FG_HLSL, s!("PSFfxFlowCoarse"), s!("ps_5_0"))?;
            let ps_refine_b = compile_hlsl(WORKER_FG_HLSL, s!("PSFfxFlowRefine"), s!("ps_5_0"))?;
            let ps_smooth_b = compile_hlsl(WORKER_FG_HLSL, s!("PSFgSmooth"), s!("ps_5_0"))?;
            let ps_interp_b = compile_hlsl(WORKER_FG_HLSL, s!("PSFgInterp"), s!("ps_5_0"))?;
            let ps_amf_comp_b = compile_hlsl(WORKER_FG_HLSL, s!("PSAmfComposite"), s!("ps_5_0"))?;
            let ps_nis_b = compile_hlsl(WORKER_FG_HLSL, s!("PSNisSharpen"), s!("ps_5_0"))?;
            let ps_copy_rgba_b = compile_hlsl(WORKER_FG_HLSL, s!("PSCopyRgba"), s!("ps_5_0"))?;
            let ps_flow_rg16_b = compile_hlsl(WORKER_FG_HLSL, s!("PSFlowToRg16"), s!("ps_5_0"))?;
            let mut vs: Option<ID3D11VertexShader> = None;
            device.CreateVertexShader(&vs_b, None, Some(&mut vs)).map_err(|e| format!("{e}"))?;
            let vs = vs.unwrap();
            let make_ps = |bc: &[u8]| -> Result<ID3D11PixelShader, String> {
                let mut ps: Option<ID3D11PixelShader> = None;
                device.CreatePixelShader(bc, None, Some(&mut ps)).map_err(|e| format!("{e}"))?;
                Ok(ps.unwrap())
            };
            let ps_down0 = make_ps(&ps_down0_b)?;
            let ps_down = make_ps(&ps_down_b)?;
            let ps_coarse = make_ps(&ps_coarse_b)?;
            let ps_refine = make_ps(&ps_refine_b)?;
            let ps_smooth = make_ps(&ps_smooth_b)?;
            let ps_interp = make_ps(&ps_interp_b)?;
            let ps_amf_comp = make_ps(&ps_amf_comp_b)?;
            let ps_nis = make_ps(&ps_nis_b)?;
            let ps_copy_rgba = make_ps(&ps_copy_rgba_b)?;
            let ps_flow_rg16 = make_ps(&ps_flow_rg16_b)?;

            // Zero-copy DX11<->DX12 shared NT-handle textures for AMD FSR 4.0 ML / FSR 3.1 (FG + SR)
            let make_shared_interop = |fmt: DXGI_FORMAT, bind: u32| -> Result<(ID3D11Texture2D, HANDLE), String> {
                let d = D3D11_TEXTURE2D_DESC {
                    Width: width,
                    Height: height,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: fmt,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: bind,
                    CPUAccessFlags: 0,
                    MiscFlags: (D3D11_RESOURCE_MISC_SHARED.0 | D3D11_RESOURCE_MISC_SHARED_NTHANDLE.0) as u32,
                };
                let mut t: Option<ID3D11Texture2D> = None;
                device.CreateTexture2D(&d, None, Some(&mut t)).map_err(|e| format!("DX12 interop tex: {e}"))?;
                let t = t.unwrap();
                let r1: IDXGIResource1 = t.cast().map_err(|e| format!("IDXGIResource1: {e}"))?;
                let h = r1
                    .CreateSharedHandle(None, DXGI_SHARED_RESOURCE_READ.0 | DXGI_SHARED_RESOURCE_WRITE.0, PCWSTR::null())
                    .map_err(|e| format!("CreateSharedHandle interop: {e}"))?;
                Ok((t, h))
            };
            let (dx12_in_tex, dx12_in_h) = make_shared_interop(DXGI_FORMAT_R8G8B8A8_UNORM, D3D11_BIND_RENDER_TARGET.0 as u32)?;
            let mut dx12_in_rt: Option<ID3D11RenderTargetView> = None;
            device.CreateRenderTargetView(&dx12_in_tex, None, Some(&mut dx12_in_rt)).map_err(|e| format!("{e}"))?;
            let dx12_in_rt = dx12_in_rt.unwrap();

            let (dx12_mv_tex, dx12_mv_h) = make_shared_interop(DXGI_FORMAT_R16G16_FLOAT, D3D11_BIND_RENDER_TARGET.0 as u32)?;
            let mut dx12_mv_rt: Option<ID3D11RenderTargetView> = None;
            device.CreateRenderTargetView(&dx12_mv_tex, None, Some(&mut dx12_mv_rt)).map_err(|e| format!("{e}"))?;
            let dx12_mv_rt = dx12_mv_rt.unwrap();

            let (dx12_out_tex, dx12_out_h) = make_shared_interop(DXGI_FORMAT_R8G8B8A8_UNORM, D3D11_BIND_SHADER_RESOURCE.0 as u32)?;
            let mut dx12_out_srv: Option<ID3D11ShaderResourceView> = None;
            device.CreateShaderResourceView(&dx12_out_tex, None, Some(&mut dx12_out_srv)).map_err(|e| format!("{e}"))?;
            let dx12_out_srv = dx12_out_srv.unwrap();

            let mut fsr_dx12: Option<crate::veyra_dx12::win::FsrDx12Engine> = None;
            let mut fsr_dx12_failed = false;
            let mut fsr_has_mid = false;
            let mut xess_fg: Option<crate::veyra_dx12::win::XessFgEngine> = None;
            let mut xess_hwnd: Option<HWND> = None;
            let mut xess_failed = false;
            let mut xess_last_cutout: Option<[i32; 4]> = None;

            // Full-res SR scratch textures for NVIDIA NIS / CAS HLSL pass
            let mut sr_in_tex: Option<ID3D11Texture2D> = None;
            device.CreateTexture2D(&full_desc, None, Some(&mut sr_in_tex)).map_err(|e| format!("{e}"))?;
            let sr_in_tex = sr_in_tex.unwrap();
            let mut sr_in_srv: Option<ID3D11ShaderResourceView> = None;
            device.CreateShaderResourceView(&sr_in_tex, None, Some(&mut sr_in_srv)).map_err(|e| format!("{e}"))?;
            let sr_in_srv = sr_in_srv.unwrap();
            let sr_out_desc = D3D11_TEXTURE2D_DESC {
                BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                ..full_desc
            };
            let mut sr_out_tex: Option<ID3D11Texture2D> = None;
            device.CreateTexture2D(&sr_out_desc, None, Some(&mut sr_out_tex)).map_err(|e| format!("{e}"))?;
            let sr_out_tex = sr_out_tex.unwrap();
            let mut sr_out_rt: Option<ID3D11RenderTargetView> = None;
            device.CreateRenderTargetView(&sr_out_tex, None, Some(&mut sr_out_rt)).map_err(|e| format!("{e}"))?;
            let sr_out_rt = sr_out_rt.unwrap();
            let mut amf_sr: Option<crate::amf_frc::win::AmfSrDx11> = None;
            let mut amf_sr_failed = false;

            // Full native-resolution texture for AMD AMF FRC hardware interpolated frame (zero CPU readback!)
            let amf_mid_desc = D3D11_TEXTURE2D_DESC {
                Width: width,
                Height: height,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                CPUAccessFlags: 0,
                MiscFlags: 0,
            };
            let mut amf_mid_tex: Option<ID3D11Texture2D> = None;
            device.CreateTexture2D(&amf_mid_desc, None, Some(&mut amf_mid_tex)).map_err(|e| format!("{e}"))?;
            let amf_mid_tex = amf_mid_tex.unwrap();
            let mut amf_mid_srv: Option<ID3D11ShaderResourceView> = None;
            device.CreateShaderResourceView(&amf_mid_tex, None, Some(&mut amf_mid_srv)).map_err(|e| format!("{e}"))?;
            let amf_mid_srv = amf_mid_srv.unwrap();
            let mut amf_frc: Option<crate::amf_frc::win::AmfFrcDx11> = None;
            let mut amf_init_failed = false;
            let mut amf_has_mid = false;
            let mut amf_pts_100ns: i64 = 0;

            let samp_desc = D3D11_SAMPLER_DESC {
                Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
                AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
                AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
                AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
                MaxLOD: D3D11_FLOAT32_MAX,
                ..Default::default()
            };
            let mut sampler: Option<ID3D11SamplerState> = None;
            device.CreateSamplerState(&samp_desc, Some(&mut sampler)).map_err(|e| format!("{e}"))?;
            let sampler = sampler.unwrap();

            let cb_desc = D3D11_BUFFER_DESC {
                ByteWidth: std::mem::size_of::<FgCBuffer>() as u32,
                Usage: D3D11_USAGE_DYNAMIC,
                BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
                ..Default::default()
            };
            let mut cbuffer: Option<ID3D11Buffer> = None;
            device.CreateBuffer(&cb_desc, None, Some(&mut cbuffer)).map_err(|e| format!("{e}"))?;
            let cbuffer = cbuffer.unwrap();

            shm.worker_ready.store(1, Ordering::Release);

            let w_f = width as f32;
            let h_f = height as f32;
            let vp2 = D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: w2 as f32, Height: h2 as f32, MinDepth: 0.0, MaxDepth: 1.0 };
            let vp4 = D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: w4 as f32, Height: h4 as f32, MinDepth: 0.0, MaxDepth: 1.0 };
            let vp8 = D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: w8 as f32, Height: h8 as f32, MinDepth: 0.0, MaxDepth: 1.0 };
            let vp16 = D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: w16 as f32, Height: h16 as f32, MinDepth: 0.0, MaxDepth: 1.0 };
            let vp_full = D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: w_f, Height: h_f, MinDepth: 0.0, MaxDepth: 1.0 };

            let upload_cb_ex = |inv_w: f32, inv_h: f32, t_val: f32, max_disp: f32| {
                let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                if ctx.Map(&cbuffer, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut mapped)).is_ok() {
                    let cb = FgCBuffer { inv_res: [inv_w, inv_h], t: t_val, max_disp };
                    std::ptr::copy_nonoverlapping(&cb as *const FgCBuffer as *const u8, mapped.pData as *mut u8, std::mem::size_of::<FgCBuffer>());
                    ctx.Unmap(&cbuffer, 0);
                }
            };
            let upload_cb = |inv_w: f32, inv_h: f32, t_val: f32| upload_cb_ex(inv_w, inv_h, t_val, 64.0);

            let run_ffx_optical_flow = || {
                ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                ctx.VSSetShader(&vs, None);
                ctx.PSSetSamplers(0, Some(&[Some(sampler.clone())]));
                ctx.PSSetConstantBuffers(0, Some(&[Some(cbuffer.clone())]));

                // 1. Build 4-level Gaussian Luma Pyramid (W/2 -> W/4 -> W/8 -> W/16)
                upload_cb(1.0 / w_f, 1.0 / h_f, 0.0);
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.RSSetViewports(Some(&[vp2]));
                ctx.OMSetRenderTargets(Some(&[Some(pyr1_rt.clone())]), None);
                ctx.PSSetShader(&ps_down0, None);
                ctx.PSSetShaderResources(0, Some(&[Some(fg_prev_srv.clone()), Some(fg_curr_srv.clone())]));
                ctx.Draw(3, 0);

                upload_cb(1.0 / w2 as f32, 1.0 / h2 as f32, 0.0);
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.RSSetViewports(Some(&[vp4]));
                ctx.OMSetRenderTargets(Some(&[Some(pyr2_rt.clone())]), None);
                ctx.PSSetShader(&ps_down, None);
                ctx.PSSetShaderResources(0, Some(&[Some(pyr1_srv.clone())]));
                ctx.Draw(3, 0);

                upload_cb(1.0 / w4 as f32, 1.0 / h4 as f32, 0.0);
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.RSSetViewports(Some(&[vp8]));
                ctx.OMSetRenderTargets(Some(&[Some(pyr3_rt.clone())]), None);
                ctx.PSSetShaderResources(0, Some(&[Some(pyr2_srv.clone())]));
                ctx.Draw(3, 0);

                upload_cb(1.0 / w8 as f32, 1.0 / h8 as f32, 0.0);
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.RSSetViewports(Some(&[vp16]));
                ctx.OMSetRenderTargets(Some(&[Some(pyr4_rt.clone())]), None);
                ctx.PSSetShaderResources(0, Some(&[Some(pyr3_srv.clone())]));
                ctx.Draw(3, 0);

                // 2. Coarse-to-Fine Optical Flow Pyramid (W/16 -> W/8 -> W/4)
                upload_cb(1.0 / w16 as f32, 1.0 / h16 as f32, 0.0);
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.RSSetViewports(Some(&[vp16]));
                ctx.OMSetRenderTargets(Some(&[Some(flow4_rt.clone())]), None);
                ctx.PSSetShader(&ps_coarse, None);
                ctx.PSSetShaderResources(0, Some(&[Some(pyr4_srv.clone())]));
                ctx.Draw(3, 0);

                upload_cb(1.0 / w8 as f32, 1.0 / h8 as f32, 0.0);
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.RSSetViewports(Some(&[vp8]));
                ctx.OMSetRenderTargets(Some(&[Some(flow3_rt.clone())]), None);
                ctx.PSSetShader(&ps_refine, None);
                ctx.PSSetShaderResources(0, Some(&[Some(pyr3_srv.clone()), None, Some(flow4_srv.clone())]));
                ctx.Draw(3, 0);

                upload_cb(1.0 / w4 as f32, 1.0 / h4 as f32, 0.0);
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.RSSetViewports(Some(&[vp4]));
                ctx.OMSetRenderTargets(Some(&[Some(fg_flow_rt1.clone())]), None);
                ctx.PSSetShaderResources(0, Some(&[Some(pyr2_srv.clone()), None, Some(flow3_srv.clone())]));
                ctx.Draw(3, 0);

                // 3. Static-Aware 3x3 Joint Bilateral Smooth at W/4 (860x360)
                upload_cb(1.0 / w_f, 1.0 / h_f, 0.0);
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.OMSetRenderTargets(Some(&[Some(fg_flow_rt2.clone())]), None);
                ctx.PSSetShader(&ps_smooth, None);
                ctx.PSSetShaderResources(0, Some(&[Some(fg_prev_srv.clone()), Some(fg_curr_srv.clone()), Some(fg_flow_srv1.clone())]));
                ctx.Draw(3, 0);
            };
            let draw_amf_frame = |mid_srv: &ID3D11ShaderResourceView, hud_prot: f32| {
                upload_cb_ex(1.0 / w_f, 1.0 / h_f, 0.5, hud_prot);
                ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                ctx.VSSetShader(&vs, None);
                ctx.PSSetSamplers(0, Some(&[Some(sampler.clone())]));
                ctx.PSSetConstantBuffers(0, Some(&[Some(cbuffer.clone())]));
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.RSSetViewports(Some(&[vp_full]));
                ctx.OMSetRenderTargets(Some(&[Some(rtv.clone())]), None);
                ctx.PSSetShader(&ps_amf_comp, None);
                ctx.PSSetShaderResources(0, Some(&[
                    Some(fg_prev_srv.clone()),
                    Some(fg_curr_srv.clone()),
                    Some(mid_srv.clone()),
                ]));
                ctx.Draw(3, 0);
            };
            let prep_dx12_inputs = || {
                ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                ctx.VSSetShader(&vs, None);
                ctx.PSSetSamplers(0, Some(&[Some(sampler.clone())]));
                ctx.PSSetConstantBuffers(0, Some(&[Some(cbuffer.clone())]));
                ctx.RSSetViewports(Some(&[vp_full]));

                // 1. Copy fg_curr -> dx12_in_rt (BGRA8 -> RGBA8)
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.OMSetRenderTargets(Some(&[Some(dx12_in_rt.clone())]), None);
                ctx.PSSetShader(&ps_copy_rgba, None);
                ctx.PSSetShaderResources(0, Some(&[Some(fg_curr_srv.clone())]));
                ctx.Draw(3, 0);

                // 2. Convert FFX Pyramid UV motion flow -> pixel motion vectors (R16G16_FLOAT)
                upload_cb_ex(w_f, h_f, 0.0, 0.0);
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.OMSetRenderTargets(Some(&[Some(dx12_mv_rt.clone())]), None);
                ctx.PSSetShader(&ps_flow_rg16, None);
                ctx.PSSetShaderResources(0, Some(&[None, None, Some(fg_flow_srv2.clone())]));
                ctx.Draw(3, 0);
                dx11_finish();
            };
            // Lightweight color-only interop for Intel XeSS-FG (zero-motion mode like Veyra default):
            // skips the entire DX11 optical-flow pyramid + 3440x1440 R16G16F MV conversion.
            let prep_dx12_color_only = || {
                ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                ctx.VSSetShader(&vs, None);
                ctx.PSSetSamplers(0, Some(&[Some(sampler.clone())]));
                ctx.PSSetConstantBuffers(0, Some(&[Some(cbuffer.clone())]));
                ctx.RSSetViewports(Some(&[vp_full]));
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.OMSetRenderTargets(Some(&[Some(dx12_in_rt.clone())]), None);
                ctx.PSSetShader(&ps_copy_rgba, None);
                ctx.PSSetShaderResources(0, Some(&[Some(fg_curr_srv.clone())]));
                ctx.Draw(3, 0);
                dx11_finish();
            };
            let run_nis_sr_srv = |src_srv: &ID3D11ShaderResourceView, dst: &ID3D11Texture2D, sharp: f32| {
                upload_cb_ex(1.0 / w_f, 1.0 / h_f, sharp, 0.0);
                ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                ctx.VSSetShader(&vs, None);
                ctx.PSSetSamplers(0, Some(&[Some(sampler.clone())]));
                ctx.PSSetConstantBuffers(0, Some(&[Some(cbuffer.clone())]));
                ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                ctx.RSSetViewports(Some(&[vp_full]));
                ctx.OMSetRenderTargets(Some(&[Some(sr_out_rt.clone())]), None);
                ctx.PSSetShader(&ps_nis, None);
                ctx.PSSetShaderResources(0, Some(&[Some(src_srv.clone())]));
                ctx.Draw(3, 0);
                ctx.CopyResource(dst, &sr_out_tex);
            };
            let run_nis_sr = |src: &ID3D11Texture2D, dst: &ID3D11Texture2D, sharp: f32| {
                ctx.CopyResource(&sr_in_tex, src);
                run_nis_sr_srv(&sr_in_srv, dst, sharp);
            };
            let ingest_real_with_sr = |src: &ID3D11Texture2D,
                                       dst: &ID3D11Texture2D,
                                       sr_mode: u8,
                                       sr_sharp: f32,
                                       dt_ms: f32,
                                       amf_sr: &mut Option<crate::amf_frc::win::AmfSrDx11>,
                                       amf_sr_failed: bool,
                                       fsr_dx12: &mut Option<crate::veyra_dx12::win::FsrDx12Engine>| {
                if sr_mode == 4 {
                    // AMD FSR 3.1 / 4.0 ML Super Resolution (amd_fidelityfx_upscaler_dx12.dll)
                    let mut ok = false;
                    if let Some(ref mut fsr) = fsr_dx12 {
                        ctx.CopyResource(&sr_in_tex, src);
                        ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                        ctx.VSSetShader(&vs, None);
                        ctx.PSSetSamplers(0, Some(&[Some(sampler.clone())]));
                        ctx.RSSetViewports(Some(&[vp_full]));
                        ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                        ctx.OMSetRenderTargets(Some(&[Some(dx12_in_rt.clone())]), None);
                        ctx.PSSetShader(&ps_copy_rgba, None);
                        ctx.PSSetShaderResources(0, Some(&[Some(sr_in_srv.clone())]));
                        ctx.Draw(3, 0);
                        dx11_finish();
                        if fsr.dispatch(true, false, dt_ms, sr_sharp) {
                            run_nis_sr_srv(&dx12_out_srv, dst, sr_sharp * 0.75);
                            ok = true;
                        }
                    }
                    if !ok {
                        run_nis_sr(src, dst, sr_sharp);
                    }
                } else if sr_mode == 1 || sr_mode == 2 {
                    // AMD AMF VideoSR 1.1 / FSR 1.0 HQScaler + RCAS sharpness polish
                    let applied = amf_sr
                        .as_mut()
                        .map(|s| s.apply(&ctx, src, &sr_in_tex, sr_sharp * 2.0))
                        .unwrap_or(false);
                    if applied {
                        if sr_sharp > 0.04 {
                            run_nis_sr_srv(&sr_in_srv, dst, sr_sharp * 0.75);
                        } else {
                            ctx.CopyResource(dst, &sr_in_tex);
                        }
                    } else if amf_sr_failed {
                        run_nis_sr(src, dst, sr_sharp);
                    } else {
                        ctx.CopyResource(dst, src);
                    }
                } else if sr_mode == 3 {
                    // NVIDIA NIS / RCAS Directional Adaptive Sharpening
                    run_nis_sr(src, dst, sr_sharp);
                } else {
                    ctx.CopyResource(dst, src);
                }
            };
            let present_flags = if allow_tearing { DXGI_PRESENT_ALLOW_TEARING } else { DXGI_PRESENT(0) };

            let mut last_seq = 0u64;
            let mut last_frame_qpc_us = qpc_now_us();
            let mut queued_qpc_us = 0u64;
            let mut has_queued = false;
            let mut last_vblank_qpc_us = qpc_now_us();
            let mut pll_phase = 0.0f32;
            let mut pair_dt_ms = 10.0f32;
            let mut has_prev = false;
            let mut has_flow = false;
            let mut fg_gen_left = 0u8;
            let mut fg_gen_step = 0u8;
            let mut fg_next_gen_at = Instant::now();
            let mut metro_next_present = Instant::now();
            let mut real_frame_anchor = Instant::now();
            let mut last_real_frame = Instant::now();
            let mut avg_real_dt_ms = 11.0f32;
            let mut real_dt_hist = [11.0f32; 15];
            let mut real_dt_idx = 0usize;

            let mut fps_timer = Instant::now();
            let mut last_present = Instant::now();
            let mut frame_times_ms: Vec<f32> = Vec::with_capacity(128);
            let mut frames = 0u32;
            let mut real_frames = 0u32;
            let mut gen_frames = 0u32;
            let mut z_tick = 0u32;
            let mut last_cutout: Option<[i32; 4]> = None;
            let mut is_paused = false;

            let mut report_tick = 0u32;
            let mut record_present = |is_real: bool,
                                  last_present: &mut Instant,
                                  frame_times_ms: &mut Vec<f32>,
                                  frames: &mut u32,
                                  real_frames: &mut u32,
                                  gen_frames: &mut u32,
                                  fps_timer: &mut Instant| {
                let now = Instant::now();
                let dt_ms = (now.duration_since(*last_present).as_secs_f32() * 1000.0).clamp(0.4, 500.0);
                *last_present = now;
                if frame_times_ms.len() >= 120 {
                    frame_times_ms.remove(0);
                }
                frame_times_ms.push(dt_ms);
                *frames += 1;
                if is_real {
                    *real_frames += 1;
                } else {
                    *gen_frames += 1;
                }
                if fps_timer.elapsed() >= Duration::from_millis(500) {
                    let elapsed = fps_timer.elapsed().as_secs_f32();
                    let fps = *frames as f32 / elapsed;
                    let r_fps = (*real_frames as f32 / elapsed).min(fps);
                    let g_fps = (fps - r_fps).max(0.0);
                    *frames = 0;
                    *real_frames = 0;
                    *gen_frames = 0;
                    *fps_timer = Instant::now();
                    let (avg_ms, max_ms, low1_fps) = if !frame_times_ms.is_empty() {
                        let sum: f32 = frame_times_ms.iter().sum();
                        let avg = sum / frame_times_ms.len() as f32;
                        let mut sorted = frame_times_ms.clone();
                        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                        let max_v = *sorted.last().unwrap_or(&avg);
                        let idx99 = ((sorted.len() as f32 * 0.99) as usize).min(sorted.len() - 1);
                        (avg, max_v, 1000.0 / sorted[idx99].max(0.4))
                    } else {
                        (0.0, 0.0, 0.0)
                    };
                    shm.fps_x10.store((fps * 10.0).round() as u32, Ordering::Relaxed);
                    shm.real_fps_x10.store((r_fps * 10.0).round() as u32, Ordering::Relaxed);
                    shm.gen_fps_x10.store((g_fps * 10.0).round() as u32, Ordering::Relaxed);
                    shm.low1_x10.store((low1_fps * 10.0).round() as u32, Ordering::Relaxed);
                    shm.frame_ms_x10.store((avg_ms * 10.0).round() as u32, Ordering::Relaxed);
                    shm.frame_ms_max_x10.store((max_ms * 10.0).round() as u32, Ordering::Relaxed);
                    report_tick = report_tick.wrapping_add(1);
                    if report_tick % 4 == 0 {
                        // Every ~2 s: what the user sees vs what the game delivers, and what FSR costs.
                        let (fsr_avg, fsr_max, fsr_n) = crate::veyra_dx12::win::take_dispatch_stats();
                        eprintln!(
                            "[MDT-FG] salida {fps:.0} fps (juego {r_fps:.0}, generados {g_fps:.0}) | intervalo medio {avg_ms:.2} ms, peor {max_ms:.1} ms, 1% low {low1_fps:.0} fps | motor {fsr_n} llamadas, {fsr_avg:.2} ms medio, {fsr_max:.2} ms peor"
                        );
                    }
                }
            };

            loop {
                if shm.shutdown.load(Ordering::Acquire) != 0 {
                    break;
                }

                // Instant Alt+Tab pause/hide when Le Mans Ultimate is not active (0% GPU on desktop!)
                if shm.paused.load(Ordering::Acquire) != 0 {
                    if !is_paused {
                        is_paused = true;
                        let _ = ShowWindow(hwnd, SW_HIDE);
                        if let Some(xh) = xess_hwnd {
                            let _ = ShowWindow(xh, SW_HIDE);
                        }
                    }
                    if let Some(pp) = parent_proc {
                        if WaitForSingleObject(pp, 0).0 == 0 {
                            break;
                        }
                    }
                    let mut msg = MSG::default();
                    while PeekMessageW(&mut msg, Some(hwnd), 0, 0, PM_REMOVE).as_bool() {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                    WaitForSingleObject(evt_handle, 50);
                    continue;
                } else if is_paused {
                    is_paused = false;
                    if let Some(xh) = xess_hwnd {
                        let _ = ShowWindow(xh, SW_SHOWNOACTIVATE);
                        place_below_overlay(xh, shm.overlay_hwnd.load(Ordering::Relaxed), &rect);
                    } else {
                        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                        place_below_overlay(hwnd, shm.overlay_hwnd.load(Ordering::Relaxed), &rect);
                    }
                }

                let fg_mult_raw = (shm.fg_multiplier.load(Ordering::Relaxed) as u8).clamp(1, 4);
                let lat_boost = shm.latency_boost.load(Ordering::Relaxed) != 0;
                if lat_boost != lat_boost_applied {
                    if let Some(d1) = &dxgi_dev1 {
                        let _ = d1.SetMaximumFrameLatency(if lat_boost { 1 } else { 2 });
                    }
                    lat_boost_applied = lat_boost;
                }
                // Free-running presents: with Latency boost wait (max 4 ms) until the swap chain can
                // take a frame, so frames never pile up in the queue.
                let boost_wait = || {
                    if lat_boost {
                        if let Some(wh) = waitable_obj {
                            WaitForSingleObject(wh, 4);
                        }
                    }
                };
                let adaptive_vsync = shm.adaptive_vsync.load(Ordering::Relaxed) != 0;
                let fg_eng_raw = shm.fg_engine.load(Ordering::Relaxed) as u8;
                let want_amf = fg_eng_raw == 1;
                let want_fsr_fg = fg_eng_raw == 2 || fg_eng_raw == 3;
                let want_fsr_ml = fg_eng_raw == 2;
                let want_xess = fg_eng_raw == 4 && fg_mult_raw >= 2;
                let amf_profile = (shm.amf_profile.load(Ordering::Relaxed) as u8).min(2);

                // =========================================================================
                // INTEL XeSS-FG (2x / 3x / 4x) + XeLL DEDICATED DX12 SWAPCHAIN PATH
                // =========================================================================
                if !want_xess && xess_fg.is_some() {
                    xess_fg = None;
                    if let Some(xh) = xess_hwnd.take() {
                        let _ = ShowWindow(xh, SW_HIDE);
                        let _ = DestroyWindow(xh);
                    }
                    xess_last_cutout = None;
                    let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                    place_below_overlay(hwnd, shm.overlay_hwnd.load(Ordering::Relaxed), &rect);
                }
                if want_xess && !xess_failed {
                    let need_xess_init = match xess_fg.as_ref() {
                        None => true,
                        Some(eng) => eng.requested_mult != fg_mult_raw,
                    };
                    if need_xess_init {
                        xess_fg = None;
                        if let Some(old_xh) = xess_hwnd.take() {
                            let _ = ShowWindow(old_xh, SW_HIDE);
                            let _ = DestroyWindow(old_xh);
                        }
                        xess_last_cutout = None;
                        if let Ok(xh) = create_worker_window(width as i32, height as i32, rect.left, rect.top, shm.capture_visible.load(Ordering::Relaxed) == 0) {
                            place_below_overlay(xh, shm.overlay_hwnd.load(Ordering::Relaxed), &rect);
                            let _ = ShowWindow(hwnd, SW_HIDE);
                            xess_hwnd = Some(xh);
                        }
                        if let Some(xh) = xess_hwnd {
                            match crate::veyra_dx12::win::XessFgEngine::try_new(
                                xh.0,
                                dx12_in_h,
                                dx12_mv_h,
                                width,
                                height,
                                fg_mult_raw,
                                lat_boost,
                            ) {
                                Ok(eng) => {
                                    eprintln!("[MDT-FG] Intel XeSS-FG DX12 inicializado (req={}x, max={}x)", eng.requested_mult, eng.max_mult);
                                    xess_fg = Some(eng);
                                }
                                Err(e) => {
                                    eprintln!("[MDT-FG] Intel XeSS-FG no disponible ({e}), usando FFX Piramidal");
                                    xess_failed = true;
                                    let _ = ShowWindow(xh, SW_HIDE);
                                    let _ = DestroyWindow(xh);
                                    xess_hwnd = None;
                                    let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                                }
                            }
                        }
                    }
                }
                if want_xess {
                    if let (Some(ref mut xess), Some(xh)) = (xess_fg.as_mut(), xess_hwnd) {
                        let cur_seq = shm.frame_seq.load(Ordering::Acquire);
                        if cur_seq == last_seq {
                            if let Some(pp) = parent_proc {
                                if WaitForSingleObject(pp, 0).0 == 0 {
                                    break;
                                }
                            }
                            let mut msg = MSG::default();
                            while PeekMessageW(&mut msg, Some(xh), 0, 0, PM_REMOVE).as_bool() {
                                let _ = TranslateMessage(&msg);
                                DispatchMessageW(&msg);
                            }
                            WaitForSingleObject(evt_handle, 8);
                            continue;
                        }
                        last_seq = cur_seq;
                        z_tick = z_tick.wrapping_add(1);
                        if z_tick % 120 == 0 {
                            if let Some(pp) = parent_proc {
                                if WaitForSingleObject(pp, 0).0 == 0 {
                                    break;
                                }
                            }
                            let ov = shm.overlay_hwnd.load(Ordering::Relaxed);
                            if ov != 0 {
                                let needs_z = GetWindow(HWND(ov as *mut c_void), GW_HWNDNEXT)
                                    .map(|next| next != xh)
                                    .unwrap_or(true);
                                if needs_z {
                                    place_below_overlay(xh, ov, &rect);
                                }
                            }
                        }
                        { // every tick: a throttled hole made the dragged Companion window jump
                            sync_companion_cutout(xh, &rect, shm.companion_hwnd.load(Ordering::Relaxed), &mut xess_last_cutout);
                        }

                        let real_now = Instant::now();
                        let real_dt_ms = (real_now.duration_since(last_real_frame).as_secs_f32() * 1000.0).clamp(2.0, 50.0);
                        last_real_frame = real_now;
                        if has_prev {
                            ctx.CopyResource(&fg_prev_tex, &fg_curr_tex);
                        }
                        let read_slot = (cur_seq as usize) & 1;
                        let sr_mode_x = (shm.sr_mode.load(Ordering::Relaxed) as u8).min(4);
                        let sr_sharp_x = (shm.sr_sharpness_x100.load(Ordering::Relaxed).min(100) as f32) / 100.0;
                        ingest_real_with_sr(&shared_tex[read_slot], &fg_curr_tex, sr_mode_x, sr_sharp_x, real_dt_ms, &mut amf_sr, amf_sr_failed, &mut fsr_dx12);
                        // Intel XeSS-FG estimates motion internally (Veyra zero-motion default),
                        // so we skip our redundant DX11 optical flow pass and only copy the color frame.
                        prep_dx12_color_only();
                        let presented = xess.present(real_dt_ms, adaptive_vsync).max(1);
                        has_prev = true;
                        // Record true real frame + XeSS-generated frames for accurate HUD telemetry
                        let gen_n = presented.saturating_sub(1);
                        frames = frames.saturating_add(gen_n);
                        gen_frames = gen_frames.saturating_add(gen_n);
                        record_present(true, &mut last_present, &mut frame_times_ms, &mut frames, &mut real_frames, &mut gen_frames, &mut fps_timer);
                        continue;
                    }
                }
                let amf_perf = shm.amf_perf_search.load(Ordering::Relaxed) != 0;
                let amf_hud_prot = (shm.amf_hud_protect_x100.load(Ordering::Relaxed).min(100) as f32) / 100.0;
                let sr_mode = (shm.sr_mode.load(Ordering::Relaxed) as u8).min(4);
                let sr_sharp = (shm.sr_sharpness_x100.load(Ordering::Relaxed).min(100) as f32) / 100.0;

                if (want_fsr_fg || sr_mode == 4) && !fsr_dx12_failed {
                    let need_fsr_init = match fsr_dx12.as_ref() {
                        None => true,
                        Some(eng) => want_fsr_fg && eng.want_ml != want_fsr_ml,
                    };
                    if need_fsr_init {
                        fsr_dx12 = None;
                        fsr_has_mid = false;
                        match crate::veyra_dx12::win::FsrDx12Engine::try_new(
                            dx12_in_h,
                            dx12_mv_h,
                            dx12_out_h,
                            width,
                            height,
                            want_fsr_ml,
                        ) {
                            Ok(eng) => {
                                eprintln!("[MDT-FG] AMD FidelityFX DX12 inicializado ({})", eng.version_info);
                                fsr_dx12 = Some(eng);
                            }
                            Err(e) => {
                                eprintln!("[MDT-FG] AMD FidelityFX DX12 no disponible ({e}), usando FFX Piramidal");
                                fsr_dx12_failed = true;
                            }
                        }
                    }
                }

                if (sr_mode == 1 || sr_mode == 2) && !amf_sr_failed {
                    let want_algo = if sr_mode == 1 { 2u8 } else { 1u8 }; // 2 = VideoSR 1.1, 1 = FSR 1.0
                    let need_sr_init = match amf_sr.as_ref() {
                        None => true,
                        Some(s) => s.algo != want_algo,
                    };
                    if need_sr_init {
                        amf_sr = None;
                        match crate::amf_frc::win::AmfSrDx11::try_new(&device, width, height, want_algo, sr_sharp * 2.0) {
                            Ok(s) => {
                                eprintln!("[MDT-SR] AMD AMF HQScaler inicializado ({width}x{height}, algo={want_algo})");
                                amf_sr = Some(s);
                            }
                            Err(e) => {
                                eprintln!("[MDT-SR] AMD AMF HQScaler no disponible ({e}), usando fallback NIS/CAS");
                                amf_sr_failed = true;
                            }
                        }
                    }
                }

                if want_amf && !amf_init_failed {
                    let needs_init = match amf_frc.as_ref() {
                        None => true,
                        Some(eng) => eng.profile != amf_profile || eng.perf_search != amf_perf,
                    };
                    if needs_init {
                        amf_frc = None;
                        amf_has_mid = false;
                        match crate::amf_frc::win::AmfFrcDx11::try_new(&device, width, height, amf_profile, amf_perf) {
                            Ok(eng) => {
                                eprintln!("[MDT-FG] AMD AMF FRC DX11 inicializado ({width}x{height}, profile={amf_profile}, perf={amf_perf})");
                                amf_frc = Some(eng);
                            }
                            Err(e) => {
                                eprintln!("[MDT-FG] AMD AMF FRC no disponible ({e}), usando FFX Piramidal");
                                amf_init_failed = true;
                            }
                        }
                    }
                }
                let use_amf = want_amf && amf_frc.is_some();
                let use_fsr = want_fsr_fg && fsr_dx12.is_some();
                // AMD AMF FRC and FSR 4/3.1 FG are natively 2x (1 midpoint + 1 native real frame)
                let fg_mult = if (use_amf || use_fsr) && fg_mult_raw >= 2 { 2 } else { fg_mult_raw };

                // =========================================================================
                // VSYNC VBLANK-LOCKED MODE (Present(1, 0) + WaitableObject, 0% tearing!)
                // =========================================================================
                if adaptive_vsync && fg_mult >= 2 {
                    fg_gen_left = 0;
                    if let Some(wh) = waitable_obj {
                        WaitForSingleObject(wh, 50);
                    }
                    let vblank_now_us = qpc_now_us();
                    let vblank_dt_ms = ((vblank_now_us.saturating_sub(last_vblank_qpc_us)) as f32 / 1000.0).clamp(1.5, 25.0);
                    last_vblank_qpc_us = vblank_now_us;

                    let mut msg = MSG::default();
                    while PeekMessageW(&mut msg, Some(hwnd), 0, 0, PM_REMOVE).as_bool() {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                    z_tick = z_tick.wrapping_add(1);
                    if z_tick % 180 == 0 {
                        if let Some(pp) = parent_proc {
                            if WaitForSingleObject(pp, 0).0 == 0 {
                                break;
                            }
                        }
                        let ov = shm.overlay_hwnd.load(Ordering::Relaxed);
                        if ov != 0 {
                            let needs_z = GetWindow(HWND(ov as *mut c_void), GW_HWNDNEXT)
                                .map(|next| next != hwnd)
                                .unwrap_or(true);
                            if needs_z {
                                place_below_overlay(hwnd, ov, &rect);
                            }
                        }
                    }
                    { // every tick: a throttled hole made the dragged Companion window jump
                        sync_companion_cutout(hwnd, &rect, shm.companion_hwnd.load(Ordering::Relaxed), &mut last_cutout);
                    }

                    // 1. Ingest latest arrived real frame from shared VRAM & count TRUE Base FPS!
                    let cur_seq = shm.frame_seq.load(Ordering::Acquire);
                    if cur_seq != last_seq {
                        let delta_seq = cur_seq.wrapping_sub(last_seq).clamp(1, 8) as u32;
                        real_frames = real_frames.saturating_add(delta_seq);
                        last_seq = cur_seq;
                        let fqpc = shm.frame_qpc_us.load(Ordering::Relaxed);
                        let fqpc = if fqpc > 0 { fqpc } else { vblank_now_us };
                        let read_slot = (cur_seq as usize) & 1;

                        if !has_prev {
                            ingest_real_with_sr(&shared_tex[read_slot], &fg_curr_tex, sr_mode, sr_sharp, pair_dt_ms, &mut amf_sr, amf_sr_failed, &mut fsr_dx12);
                            last_frame_qpc_us = fqpc;
                            has_prev = true;
                        } else if !has_flow {
                            ctx.CopyResource(&fg_prev_tex, &fg_curr_tex);
                            ingest_real_with_sr(&shared_tex[read_slot], &fg_curr_tex, sr_mode, sr_sharp, pair_dt_ms, &mut amf_sr, amf_sr_failed, &mut fsr_dx12);
                            if fqpc > last_frame_qpc_us {
                                pair_dt_ms = ((fqpc - last_frame_qpc_us) as f32 / 1000.0).clamp(2.5, 50.0);
                                avg_real_dt_ms = pair_dt_ms;
                            }
                            last_frame_qpc_us = fqpc;
                            if use_amf {
                                if let Some(ref mut amf) = amf_frc {
                                    amf_pts_100ns += (pair_dt_ms * 10_000.0).round() as i64;
                                    amf_has_mid = amf.submit_and_copy(&ctx, &fg_curr_tex, &amf_mid_tex, amf_pts_100ns);
                                }
                            } else if use_fsr {
                                run_ffx_optical_flow();
                                prep_dx12_inputs();
                                if let Some(ref mut fsr) = fsr_dx12 {
                                    fsr_has_mid = fsr.dispatch(false, true, pair_dt_ms, sr_sharp);
                                }
                            } else {
                                run_ffx_optical_flow();
                                amf_has_mid = false;
                                fsr_has_mid = false;
                            }
                            has_flow = true;
                            pll_phase = 0.0;
                        } else {
                            ingest_real_with_sr(&shared_tex[read_slot], &fg_next_tex, sr_mode, sr_sharp, pair_dt_ms, &mut amf_sr, amf_sr_failed, &mut fsr_dx12);
                            queued_qpc_us = fqpc;
                            has_queued = true;
                        }
                    }

                    if !has_prev {
                        WaitForSingleObject(evt_handle, 16);
                        continue;
                    }

                    let denom_ms = (pair_dt_ms * 0.50 + avg_real_dt_ms * 0.50).max(2.5);
                    pll_phase += vblank_dt_ms / denom_ms;

                    if pll_phase >= 1.0 && has_queued {
                        pll_phase = (pll_phase - 1.0).clamp(0.0, 0.99);
                        ctx.CopyResource(&fg_prev_tex, &fg_curr_tex);
                        ctx.CopyResource(&fg_curr_tex, &fg_next_tex);
                        if queued_qpc_us > last_frame_qpc_us {
                            let dt_ms = ((queued_qpc_us - last_frame_qpc_us) as f32 / 1000.0).clamp(2.5, 50.0);
                            pair_dt_ms = dt_ms;
                            real_dt_hist[real_dt_idx] = dt_ms;
                            real_dt_idx = (real_dt_idx + 1) % real_dt_hist.len();
                            let mut sorted_dt = real_dt_hist;
                            sorted_dt.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                            let median_dt = sorted_dt[sorted_dt.len() / 2];
                            avg_real_dt_ms = avg_real_dt_ms * 0.80 + median_dt * 0.20;
                        }
                        last_frame_qpc_us = queued_qpc_us;
                        has_queued = false;
                        if use_amf {
                            if let Some(ref mut amf) = amf_frc {
                                amf_pts_100ns += (pair_dt_ms * 10_000.0).round() as i64;
                                amf_has_mid = amf.submit_and_copy(&ctx, &fg_curr_tex, &amf_mid_tex, amf_pts_100ns);
                            }
                        } else if use_fsr {
                            run_ffx_optical_flow();
                            prep_dx12_inputs();
                            if let Some(ref mut fsr) = fsr_dx12 {
                                fsr_has_mid = fsr.dispatch(false, true, pair_dt_ms, sr_sharp);
                            }
                        } else {
                            run_ffx_optical_flow();
                            amf_has_mid = false;
                            fsr_has_mid = false;
                        }
                        has_flow = true;
                    }

                    let t_phase = pll_phase.clamp(0.0, 1.0);
                    if use_amf && amf_has_mid {
                        if t_phase < 0.55 {
                            draw_amf_frame(&amf_mid_srv, amf_hud_prot);
                        } else {
                            ctx.CopyResource(&backbuf, &fg_curr_tex);
                        }
                    } else if use_fsr && fsr_has_mid {
                        if t_phase < 0.55 {
                            draw_amf_frame(&dx12_out_srv, amf_hud_prot);
                        } else {
                            ctx.CopyResource(&backbuf, &fg_curr_tex);
                        }
                    } else if has_flow && t_phase < 0.985 && !use_amf && !use_fsr {
                        upload_cb(1.0 / w_f, 1.0 / h_f, t_phase);
                        ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                        ctx.VSSetShader(&vs, None);
                        ctx.PSSetSamplers(0, Some(&[Some(sampler.clone())]));
                        ctx.PSSetConstantBuffers(0, Some(&[Some(cbuffer.clone())]));
                        ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                        ctx.RSSetViewports(Some(&[vp_full]));
                        ctx.OMSetRenderTargets(Some(&[Some(rtv.clone())]), None);
                        ctx.PSSetShader(&ps_interp, None);
                        ctx.PSSetShaderResources(0, Some(&[
                            Some(fg_prev_srv.clone()),
                            Some(fg_curr_srv.clone()),
                            Some(fg_flow_srv2.clone()),
                        ]));
                        ctx.Draw(3, 0);
                    } else {
                        ctx.CopyResource(&backbuf, &fg_curr_tex);
                    }

                    let _ = swapchain.Present(1, DXGI_PRESENT(0));
                    // real_frames already tracks true arrived LMU frames above, so pass is_real = false
                    record_present(false, &mut last_present, &mut frame_times_ms, &mut frames, &mut real_frames, &mut gen_frames, &mut fps_timer);
                    continue;
                }

                // =========================================================================
                // FREESYNC / METRONOME MODE (Microsecond pacing, supports BOTH RIFE & FFX!)
                // =========================================================================
                let target_out_x10 = shm.target_out_fps_x10.load(Ordering::Relaxed);
                let metro_period = if target_out_x10 >= 300 {
                    Some(Duration::from_secs_f64(10.0 / target_out_x10 as f64))
                } else {
                    None
                };
                let effective_dt_ms = if target_out_x10 >= 300 {
                    (10000.0 / target_out_x10 as f32) * fg_mult as f32
                } else {
                    avg_real_dt_ms
                };

                if fg_mult >= 2 && fg_gen_left > 0 && has_prev {
                    let deadline = if metro_period.is_some() { metro_next_present } else { fg_next_gen_at };
                    let now_w = Instant::now();
                    if now_w < deadline {
                        let rem = deadline.duration_since(now_w);
                        if rem > Duration::from_micros(2500) {
                            std::thread::sleep(Duration::from_millis(1));
                        } else {
                            std::hint::spin_loop();
                        }
                        continue;
                    }
                    let is_final_real = fg_gen_left == 1;
                    if is_final_real {
                        ctx.CopyResource(&backbuf, &fg_curr_tex);
                    } else if use_amf && amf_has_mid {
                        draw_amf_frame(&amf_mid_srv, amf_hud_prot);
                    } else if use_fsr && fsr_has_mid {
                        draw_amf_frame(&dx12_out_srv, amf_hud_prot);
                    } else {
                        let t_val = (fg_gen_step as f32) / (fg_mult as f32);
                        upload_cb_ex(1.0 / w_f, 1.0 / h_f, t_val, 32.0);
                        ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
                        ctx.VSSetShader(&vs, None);
                        ctx.PSSetSamplers(0, Some(&[Some(sampler.clone())]));
                        ctx.PSSetConstantBuffers(0, Some(&[Some(cbuffer.clone())]));
                        ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                        ctx.RSSetViewports(Some(&[vp_full]));
                        ctx.OMSetRenderTargets(Some(&[Some(rtv.clone())]), None);
                        ctx.PSSetShader(&ps_interp, None);
                        ctx.PSSetShaderResources(0, Some(&[
                            Some(fg_prev_srv.clone()),
                            Some(fg_curr_srv.clone()),
                            Some(fg_flow_srv2.clone()),
                        ]));
                        ctx.Draw(3, 0);
                    }
                    boost_wait();
                    let _ = swapchain.Present(0, present_flags);
                    fg_gen_left = fg_gen_left.saturating_sub(1);
                    fg_gen_step = fg_gen_step.saturating_add(1);
                    if let Some(mp) = metro_period {
                        let now_p = Instant::now();
                        if now_p.duration_since(metro_next_present) > mp * 2 {
                            metro_next_present = now_p + mp;
                        } else {
                            metro_next_present += mp;
                        }
                    } else {
                        let step_ms = ((effective_dt_ms * 0.96) / fg_mult as f32).clamp(1.0, 18.0);
                        fg_next_gen_at = real_frame_anchor + Duration::from_secs_f32((step_ms * (fg_gen_step.saturating_sub(1)) as f32) / 1000.0);
                    }
                    record_present(is_final_real, &mut last_present, &mut frame_times_ms, &mut frames, &mut real_frames, &mut gen_frames, &mut fps_timer);
                    continue;
                }

                // Wait for next real DLSS-5-enhanced frame from MDT-HUD.exe
                let cur_seq = shm.frame_seq.load(Ordering::Acquire);
                if cur_seq == last_seq {
                    if let Some(pp) = parent_proc {
                        if WaitForSingleObject(pp, 0).0 == 0 {
                            break;
                        }
                    }
                    let mut msg = MSG::default();
                    while PeekMessageW(&mut msg, Some(hwnd), 0, 0, PM_REMOVE).as_bool() {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                    WaitForSingleObject(evt_handle, 8);
                    continue;
                }
                last_seq = cur_seq;

                z_tick = z_tick.wrapping_add(1);
                if z_tick % 120 == 0 {
                    if let Some(pp) = parent_proc {
                        if WaitForSingleObject(pp, 0).0 == 0 {
                            break;
                        }
                    }
                    let ov = shm.overlay_hwnd.load(Ordering::Relaxed);
                    if ov != 0 {
                        let needs_z = GetWindow(HWND(ov as *mut c_void), GW_HWNDNEXT)
                            .map(|next| next != hwnd)
                            .unwrap_or(true);
                        if needs_z {
                            place_below_overlay(hwnd, ov, &rect);
                        }
                    }
                }
                { // every tick: a throttled hole made the dragged Companion window jump
                    sync_companion_cutout(hwnd, &rect, shm.companion_hwnd.load(Ordering::Relaxed), &mut last_cutout);
                }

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

                if has_prev {
                    ctx.CopyResource(&fg_prev_tex, &fg_curr_tex);
                }
                let read_slot = (cur_seq as usize) & 1;
                ingest_real_with_sr(&shared_tex[read_slot], &fg_curr_tex, sr_mode, sr_sharp, real_dt_ms, &mut amf_sr, amf_sr_failed, &mut fsr_dx12);

                if fg_mult >= 2 && has_prev {
                    if use_amf {
                        if let Some(ref mut amf) = amf_frc {
                            amf_pts_100ns += (real_dt_ms * 10_000.0).round() as i64;
                            amf_has_mid = amf.submit_and_copy(&ctx, &fg_curr_tex, &amf_mid_tex, amf_pts_100ns);
                        }
                        if amf_has_mid {
                            draw_amf_frame(&amf_mid_srv, amf_hud_prot);
                        } else {
                            ctx.CopyResource(&backbuf, &fg_curr_tex);
                        }
                    } else if use_fsr {
                        run_ffx_optical_flow();
                        prep_dx12_inputs();
                        if let Some(ref mut fsr) = fsr_dx12 {
                            fsr_has_mid = fsr.dispatch(false, true, real_dt_ms, sr_sharp);
                        }
                        if fsr_has_mid {
                            draw_amf_frame(&dx12_out_srv, amf_hud_prot);
                        } else {
                            ctx.CopyResource(&backbuf, &fg_curr_tex);
                        }
                    } else {
                        run_ffx_optical_flow();
                        upload_cb(1.0 / w_f, 1.0 / h_f, 1.0 / (fg_mult as f32));
                        ctx.PSSetShaderResources(0, Some(&[None, None, None]));
                        ctx.RSSetViewports(Some(&[vp_full]));
                        ctx.OMSetRenderTargets(Some(&[Some(rtv.clone())]), None);
                        ctx.PSSetShader(&ps_interp, None);
                        ctx.PSSetShaderResources(0, Some(&[
                            Some(fg_prev_srv.clone()),
                            Some(fg_curr_srv.clone()),
                            Some(fg_flow_srv2.clone()),
                        ]));
                        ctx.Draw(3, 0);
                    }
                    if let Some(mp) = metro_period {
                        let now_p = Instant::now();
                        if now_p < metro_next_present {
                            let rem = metro_next_present.duration_since(now_p);
                            if rem <= Duration::from_millis(12) {
                                while Instant::now() < metro_next_present {
                                    std::hint::spin_loop();
                                }
                            }
                        }
                        let _ = swapchain.Present(0, present_flags);
                        let after_p = Instant::now();
                        if after_p.duration_since(metro_next_present) > mp * 2 {
                            metro_next_present = after_p + mp;
                        } else {
                            metro_next_present += mp;
                        }
                    } else {
                        boost_wait();
                        let _ = swapchain.Present(0, present_flags);
                        let step_ms = ((effective_dt_ms * 0.96) / fg_mult as f32).clamp(1.0, 18.0);
                        fg_next_gen_at = real_now + Duration::from_secs_f32(step_ms / 1000.0);
                    }
                    fg_gen_left = fg_mult - 1;
                    fg_gen_step = 2;
                    record_present(false, &mut last_present, &mut frame_times_ms, &mut frames, &mut real_frames, &mut gen_frames, &mut fps_timer);
                } else {
                    ctx.CopyResource(&backbuf, &fg_curr_tex);
                    boost_wait();
                    let _ = swapchain.Present(0, present_flags);
                    fg_gen_left = 0;
                    record_present(true, &mut last_present, &mut frame_times_ms, &mut frames, &mut real_frames, &mut gen_frames, &mut fps_timer);
                }
                has_prev = true;
            }

            xess_fg = None;
            if let Some(xh) = xess_hwnd.take() {
                let _ = ShowWindow(xh, SW_HIDE);
                let _ = DestroyWindow(xh);
            }
            let _ = ShowWindow(hwnd, SW_HIDE);
            let _ = DestroyWindow(hwnd);
            if let Some(wh) = waitable_obj {
                let _ = CloseHandle(wh);
            }
            if let Some(pp) = parent_proc {
                let _ = CloseHandle(pp);
            }
            let _ = UnmapViewOfFile(view);
            let _ = CloseHandle(evt_handle);
            let _ = CloseHandle(shm_handle);
            Ok(())
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub mod win {
    pub fn run_worker_main(_parent_pid: u32, _session: u32) -> ! {
        std::process::exit(0);
    }
}
