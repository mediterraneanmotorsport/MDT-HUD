//! Per-stage timing of the MDT-FX chain (plan step 2: "medir antes de optimizar").
//!
//! Off by default. Enable with the environment variable `MDT_FX_TIMING=1`: the FX loop then
//! records D3D11 GPU timestamps per stage plus CPU/QPC times, publishes 500 ms averages in
//! `NativeFxStatus.timing`, and appends one CSV row per measured frame to `mdt-fx-timing.csv`
//! beside the executable.
//!
//! GPU queries use a ring of `RING` frames read back with `D3D11_ASYNC_GETDATA_DONOTFLUSH`, so
//! measuring never stalls the pipeline. Work the DLSSNR-AMD ASI runs on its own Vulkan device is
//! NOT on this timeline: only its CPU time inside `Present` (cpu_present_ms) and the D3D11 work
//! it enqueues show up here; its network/route split comes from its own log.

use serde::Serialize;

pub fn enabled_from_env() -> bool {
    matches!(std::env::var("MDT_FX_TIMING").as_deref(), Ok("1") | Ok("true") | Ok("on"))
}

/// Averages over the last reporting window (~500 ms).
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FxTiming {
    pub capture_backend: String,
    pub width: u32,
    pub height: u32,
    /// Frames with complete GPU data in the window.
    pub gpu_frames: u32,
    pub gpu_capture_ms: f32,
    pub gpu_fx_ms: f32,
    /// D3D11 work from the end of FX to after Present (in-process FG passes, ASI copies).
    pub gpu_present_ms: f32,
    pub gpu_handoff_ms: f32,
    pub gpu_total_ms: f32,
    /// Real frames captured in the window.
    pub cpu_frames: u32,
    pub cpu_acquire_wait_ms: f32,
    /// Time from when the frame was presented/composed (DWM/WGC QPC) to when we got it.
    pub capture_latency_ms: f32,
    pub capture_latency_max_ms: f32,
    /// CPU time inside our Present call (includes the DLSSNR-AMD hook when loaded).
    pub cpu_present_ms: f32,
}

pub fn qpc_freq() -> u64 {
    extern "system" {
        fn QueryPerformanceFrequency(lp: *mut i64) -> i32;
    }
    let mut f: i64 = 0;
    unsafe {
        QueryPerformanceFrequency(&mut f);
    }
    f.max(1) as u64
}

pub fn qpc_ticks_to_us(ticks: i64, freq: u64) -> u64 {
    ((ticks.max(0) as u128 * 1_000_000u128) / freq as u128) as u64
}

/// GPU marks in frame order. Stage n = mark[n] - mark[n-1].
#[derive(Clone, Copy)]
pub enum Mark {
    Start = 0,
    Capture = 1,
    Fx = 2,
    Present = 3,
    Handoff = 4,
}
pub const MARKS: usize = 5;

/// Accumulates per-frame samples and turns them into `FxTiming` averages + CSV rows.
pub struct StageStats {
    gpu_n: u32,
    gpu_sum: [f64; MARKS],
    cpu_n: u32,
    acquire_sum: f64,
    lat_sum: f64,
    lat_n: u32,
    lat_max: f64,
    present_sum: f64,
    csv: Option<std::fs::File>,
    frame_no: u64,
}

impl StageStats {
    pub fn new() -> Self {
        let csv = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("mdt-fx-timing.csv")))
            .and_then(|path| {
                use std::io::Write;
                let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).ok()?;
                let _ = writeln!(
                    f,
                    "kind,frame,backend,width,height,acquire_wait_ms,capture_latency_ms,cpu_present_ms,gpu_capture_ms,gpu_fx_ms,gpu_present_ms,gpu_handoff_ms,gpu_total_ms"
                );
                Some(f)
            });
        Self {
            gpu_n: 0,
            gpu_sum: [0.0; MARKS],
            cpu_n: 0,
            acquire_sum: 0.0,
            lat_sum: 0.0,
            lat_n: 0,
            lat_max: 0.0,
            present_sum: 0.0,
            csv,
            frame_no: 0,
        }
    }

    pub fn add_cpu(&mut self, backend: &str, w: u32, h: u32, acquire_wait_ms: f64, capture_latency_ms: f64, present_ms: f64) {
        self.cpu_n += 1;
        self.acquire_sum += acquire_wait_ms;
        if capture_latency_ms.is_finite() {
            self.lat_sum += capture_latency_ms;
            self.lat_n += 1;
        }
        self.lat_max = self.lat_max.max(capture_latency_ms);
        self.present_sum += present_ms;
        self.frame_no += 1;
        if let Some(f) = self.csv.as_mut() {
            use std::io::Write;
            let _ = writeln!(
                f,
                "cpu,{},{backend},{w},{h},{acquire_wait_ms:.3},{capture_latency_ms:.3},{present_ms:.3},,,,,",
                self.frame_no
            );
        }
    }

    /// Number the next `add_cpu` row will get (used to label GPU samples, read back frames later).
    pub fn next_frame_no(&self) -> u64 {
        self.frame_no + 1
    }

    /// `stages[n]` = ms of stage n (index 0 unused, kept so indices match `Mark`); NaN = not measured.
    pub fn add_gpu(&mut self, frame: u64, stages: [f64; MARKS], total: f64) {
        self.gpu_n += 1;
        for i in 1..MARKS {
            if stages[i].is_finite() {
                self.gpu_sum[i] += stages[i];
            }
        }
        self.gpu_sum[0] += total;
        if let Some(f) = self.csv.as_mut() {
            use std::io::Write;
            let c = |v: f64| if v.is_finite() { format!("{v:.3}") } else { String::new() };
            let _ = writeln!(
                f,
                "gpu,{},,,,,,,{},{},{},{},{total:.3}",
                frame,
                c(stages[1]),
                c(stages[2]),
                c(stages[3]),
                c(stages[4])
            );
        }
    }

    /// Returns the window's averages and resets the accumulators.
    pub fn take_report(&mut self, backend: &str, w: u32, h: u32) -> FxTiming {
        let g = self.gpu_n.max(1) as f64;
        let c = self.cpu_n.max(1) as f64;
        let r = FxTiming {
            capture_backend: backend.to_string(),
            width: w,
            height: h,
            gpu_frames: self.gpu_n,
            gpu_capture_ms: (self.gpu_sum[1] / g) as f32,
            gpu_fx_ms: (self.gpu_sum[2] / g) as f32,
            gpu_present_ms: (self.gpu_sum[3] / g) as f32,
            gpu_handoff_ms: (self.gpu_sum[4] / g) as f32,
            gpu_total_ms: (self.gpu_sum[0] / g) as f32,
            cpu_frames: self.cpu_n,
            cpu_acquire_wait_ms: (self.acquire_sum / c) as f32,
            capture_latency_ms: (self.lat_sum / self.lat_n.max(1) as f64) as f32,
            capture_latency_max_ms: self.lat_max as f32,
            cpu_present_ms: (self.present_sum / c) as f32,
        };
        let csv = self.csv.take();
        let frame_no = self.frame_no;
        *self = Self { csv, frame_no, ..Self::empty() };
        r
    }

    fn empty() -> Self {
        Self {
            gpu_n: 0,
            gpu_sum: [0.0; MARKS],
            cpu_n: 0,
            acquire_sum: 0.0,
            lat_sum: 0.0,
            lat_n: 0,
            lat_max: 0.0,
            present_sum: 0.0,
            csv: None,
            frame_no: 0,
        }
    }
}

#[cfg(target_os = "windows")]
pub mod win {
    use super::{Mark, StageStats, MARKS};
    use std::ffi::c_void;
    use windows::core::Interface;
    use windows::Win32::Graphics::Direct3D11::*;

    const RING: usize = 4;

    struct Slot {
        disjoint: ID3D11Query,
        ts: [ID3D11Query; MARKS],
        written: [bool; MARKS],
        pending: bool,
        frame: u64,
    }

    /// D3D11 timestamp queries for one device/context, `RING` frames in flight.
    pub struct GpuStageTimer {
        slots: Vec<Slot>,
        cur: usize,
        open: bool,
    }

    impl GpuStageTimer {
        pub fn new(device: &ID3D11Device) -> Result<Self, String> {
            let mk = |q: D3D11_QUERY| -> Result<ID3D11Query, String> {
                let desc = D3D11_QUERY_DESC { Query: q, MiscFlags: 0 };
                let mut out: Option<ID3D11Query> = None;
                unsafe { device.CreateQuery(&desc, Some(&mut out)) }.map_err(|e| format!("CreateQuery: {e}"))?;
                out.ok_or_else(|| "query nula".to_string())
            };
            let mut slots = Vec::with_capacity(RING);
            for _ in 0..RING {
                slots.push(Slot {
                    disjoint: mk(D3D11_QUERY_TIMESTAMP_DISJOINT)?,
                    ts: [
                        mk(D3D11_QUERY_TIMESTAMP)?,
                        mk(D3D11_QUERY_TIMESTAMP)?,
                        mk(D3D11_QUERY_TIMESTAMP)?,
                        mk(D3D11_QUERY_TIMESTAMP)?,
                        mk(D3D11_QUERY_TIMESTAMP)?,
                    ],
                    written: [false; MARKS],
                    pending: false,
                    frame: 0,
                });
            }
            Ok(Self { slots, cur: 0, open: false })
        }

        /// Non-blocking GetData: Some(()) when the data is ready (S_OK), None when not yet (S_FALSE) or on error.
        unsafe fn get<T>(ctx: &ID3D11DeviceContext, q: &ID3D11Query, out: &mut T) -> Option<()> {
            let hr = (Interface::vtable(ctx).GetData)(
                Interface::as_raw(ctx),
                Interface::as_raw(q),
                out as *mut T as *mut c_void,
                std::mem::size_of::<T>() as u32,
                D3D11_ASYNC_GETDATA_DONOTFLUSH.0 as u32,
            );
            if hr.0 == 0 { Some(()) } else { None }
        }

        /// Starts a frame. Returns false (and the frame is not measured) if the GPU is still
        /// `RING` frames behind on this slot.
        /// `frame` = number the CPU row of this frame will get (`StageStats::next_frame_no`).
        pub fn begin(&mut self, ctx: &ID3D11DeviceContext, frame: u64) -> bool {
            let slot = &mut self.slots[self.cur];
            if slot.pending {
                self.open = false;
                return false;
            }
            slot.written = [false; MARKS];
            slot.frame = frame;
            unsafe {
                ctx.Begin(&slot.disjoint);
                ctx.End(&slot.ts[Mark::Start as usize]);
            }
            slot.written[Mark::Start as usize] = true;
            self.open = true;
            true
        }

        pub fn mark(&mut self, ctx: &ID3D11DeviceContext, m: Mark) {
            if !self.open {
                return;
            }
            let slot = &mut self.slots[self.cur];
            unsafe { ctx.End(&slot.ts[m as usize]) };
            slot.written[m as usize] = true;
        }

        /// Closes the frame; `keep = false` discards it (e.g. capture timeout).
        pub fn end(&mut self, ctx: &ID3D11DeviceContext, keep: bool) {
            if !self.open {
                return;
            }
            let slot = &mut self.slots[self.cur];
            unsafe { ctx.End(&slot.disjoint) };
            slot.pending = keep;
            self.open = false;
            if keep {
                self.cur = (self.cur + 1) % RING;
            }
        }

        /// Reads every finished frame into `stats` without waiting.
        pub fn poll(&mut self, ctx: &ID3D11DeviceContext, stats: &mut StageStats) {
            for k in 0..RING {
                // Oldest first.
                let i = (self.cur + k) % RING;
                let slot = &mut self.slots[i];
                if !slot.pending {
                    continue;
                }
                let mut dj = D3D11_QUERY_DATA_TIMESTAMP_DISJOINT::default();
                if unsafe { Self::get(ctx, &slot.disjoint, &mut dj) }.is_none() {
                    break; // later slots are newer: not ready either
                }
                slot.pending = false;
                if dj.Disjoint.as_bool() || dj.Frequency == 0 {
                    continue;
                }
                let mut t = [0u64; MARKS];
                let mut ok = true;
                for m in 0..MARKS {
                    if slot.written[m] && unsafe { Self::get(ctx, &slot.ts[m], &mut t[m]) }.is_none() {
                        ok = false;
                    }
                }
                if !ok {
                    continue;
                }
                let to_ms = |a: u64, b: u64| (b.saturating_sub(a)) as f64 * 1000.0 / dj.Frequency as f64;
                let mut stages = [f64::NAN; MARKS];
                let mut prev = 0usize;
                let mut last = 0usize;
                for m in 1..MARKS {
                    if slot.written[m] {
                        stages[m] = to_ms(t[prev], t[m]);
                        prev = m;
                        last = m;
                    }
                }
                stats.add_gpu(slot.frame, stages, to_ms(t[0], t[last]));
            }
        }
    }
}
