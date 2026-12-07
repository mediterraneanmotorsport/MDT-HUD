//! Training-data capture for the own upscaler (plan: "pares propios", never DLSS 5 output).
//!
//! Records short clips of consecutive RAW LMU frames (before MDT-FX, without the HUD) plus
//! per-frame game metadata, so pairs can be built offline in two ways:
//!   A) synthetic: native/supersampled frames, low-res made by our own degradation;
//!   B) real: the same LMU replay played twice (low-res window, then native/supersampled),
//!      frames matched by game time and checked with the car position/yaw.
//!
//! Enable with environment variables before launching MDT-HUD:
//!   MDT_DATASET_DIR=<folder>     required; output root
//!   MDT_DATASET_TAG=<text>       optional pass label, e.g. "low" / "native" (default "cap")
//!   MDT_DATASET_CLIP=<n>         consecutive frames per clip (default 5, 1..=32)
//!   MDT_DATASET_INTERVAL=<sec>   seconds between clip starts (default 2.0)
//!
//! Output: <dir>/<tag>_<w>x<h>_<unix time>/clip_NNNNNN/fKK.png (RGB8) + frames.jsonl.
//! Capture never blocks the FX loop: GPU readback uses a ring of staging textures mapped with
//! DO_NOT_WAIT, PNGs are written on a worker thread, and frames are dropped (and logged as
//! dropped) when the ring or the disk queue is full.

use std::path::PathBuf;
use std::time::Instant;

pub struct DatasetConfig {
    pub dir: PathBuf,
    pub tag: String,
    pub clip_len: u32,
    pub interval_s: f32,
}

impl DatasetConfig {
    pub fn from_env() -> Option<Self> {
        let dir = std::env::var("MDT_DATASET_DIR").ok().filter(|s| !s.trim().is_empty())?;
        let tag: String = std::env::var("MDT_DATASET_TAG")
            .unwrap_or_else(|_| "cap".into())
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        Some(Self {
            dir: PathBuf::from(dir.trim()),
            tag: if tag.is_empty() { "cap".into() } else { tag },
            clip_len: std::env::var("MDT_DATASET_CLIP").ok().and_then(|v| v.parse().ok()).unwrap_or(5).clamp(1, 32),
            interval_s: std::env::var("MDT_DATASET_INTERVAL")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(2.0f32)
                .max(0.0),
        })
    }
}

/// Per-frame metadata written as one JSON line.
#[derive(Debug, Clone, serde::Serialize)]
pub struct FrameMeta {
    pub clip: u64,
    pub idx: u32,
    pub file: String,
    /// "ok" | "dropped_gpu" (no free staging texture) | "dropped_disk" (writer queue full)
    pub status: &'static str,
    pub width: u32,
    pub height: u32,
    pub backend: &'static str,
    /// QPC (us) when we received the frame, and capture latency (ms, may be NaN/negative for WGC).
    pub qpc_us: u64,
    pub capture_latency_ms: f64,
    pub game: Option<GameMeta>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct GameMeta {
    pub in_realtime: bool,
    pub track: String,
    pub session_et: f64,
    pub time_of_day: f64,
    pub raining: f64,
    pub vehicle: Option<String>,
    pub player_et: Option<f64>,
    pub lap: Option<i32>,
    pub lap_dist: Option<f64>,
    pub speed_ms: Option<f64>,
    pub pos: Option<[f64; 3]>,
    pub yaw: Option<f64>,
}

impl GameMeta {
    pub fn from_shared(shared: &crate::engine::Shared) -> Option<Self> {
        let s = shared.latest.read().ok()?;
        let p = s.player.as_ref();
        Some(Self {
            in_realtime: s.in_realtime,
            track: s.session.track.clone(),
            session_et: s.session.current_et,
            time_of_day: s.session.time_of_day,
            raining: s.session.weather.raining,
            vehicle: p.map(|p| p.vehicle_name.clone()),
            player_et: p.map(|p| p.elapsed_time),
            lap: p.map(|p| p.lap_number),
            lap_dist: p.map(|p| p.lap_dist),
            speed_ms: p.map(|p| p.speed),
            pos: p.map(|p| p.pos),
            yaw: p.map(|p| p.yaw),
        })
    }
}

/// Decides which real frames belong to a clip (pure logic, no GPU).
struct ClipScheduler {
    clip_len: u32,
    interval_s: f32,
    next_clip_at: Option<Instant>,
    clip: u64,
    idx_in_clip: u32,
    active: bool,
}

impl ClipScheduler {
    fn new(clip_len: u32, interval_s: f32) -> Self {
        Self { clip_len, interval_s, next_clip_at: None, clip: 0, idx_in_clip: 0, active: false }
    }

    /// For each real frame: Some((clip, idx)) if this frame must be recorded.
    fn on_frame(&mut self, now: Instant) -> Option<(u64, u32)> {
        if !self.active {
            if self.next_clip_at.is_some_and(|t| now < t) {
                return None;
            }
            self.active = true;
            self.clip += 1;
            self.idx_in_clip = 0;
            self.next_clip_at = Some(now + std::time::Duration::from_secs_f32(self.interval_s));
        }
        let out = (self.clip, self.idx_in_clip);
        self.idx_in_clip += 1;
        if self.idx_in_clip >= self.clip_len {
            self.active = false;
        }
        Some(out)
    }
}

enum WriterMsg {
    /// Tight BGRA8 rows, converted to RGB on the writer thread.
    Frame { bgra: Vec<u8>, meta: FrameMeta },
    Meta(FrameMeta),
}

#[cfg(target_os = "windows")]
pub mod win {
    use super::*;
    use std::io::Write;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc::{channel, Receiver, Sender};
    use std::sync::{Arc, Mutex};
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::Dxgi::Common::*;

    const RING: usize = 6;
    /// Max frames (~11 MB each at 1440p) waiting for the PNG writer.
    const DISK_QUEUE: usize = 24;
    /// PNG writer threads (~330 ms/frame each in debug builds at 1440p, much less in release).
    const WRITERS: usize = 3;

    struct Pending {
        meta: FrameMeta,
    }

    pub struct DatasetCapture {
        width: u32,
        height: u32,
        staging: Vec<ID3D11Texture2D>,
        pending: Vec<Option<Pending>>,
        sched: ClipScheduler,
        tx: Option<Sender<WriterMsg>>,
        in_flight: Arc<AtomicUsize>,
        // Detached on drop: a pipeline rebuild never waits for pending PNG writes.
        _writers: Vec<std::thread::JoinHandle<()>>,
        pub session_dir: PathBuf,
    }

    impl DatasetCapture {
        pub fn new(device: &ID3D11Device, cfg: &DatasetConfig, width: u32, height: u32) -> Result<Self, String> {
            let unix = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let session_dir = cfg.dir.join(format!("{}_{}x{}_{}", cfg.tag, width, height, unix));
            std::fs::create_dir_all(&session_dir).map_err(|e| format!("dataset dir {}: {e}", session_dir.display()))?;

            let desc = D3D11_TEXTURE2D_DESC {
                Width: width,
                Height: height,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_STAGING,
                BindFlags: 0,
                CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                MiscFlags: 0,
            };
            let mut staging = Vec::with_capacity(RING);
            for _ in 0..RING {
                let mut t: Option<ID3D11Texture2D> = None;
                unsafe { device.CreateTexture2D(&desc, None, Some(&mut t)) }
                    .map_err(|e| format!("dataset staging: {e}"))?;
                staging.push(t.ok_or("dataset staging nula")?);
            }

            let (tx, rx) = channel::<WriterMsg>();
            let in_flight = Arc::new(AtomicUsize::new(0));
            let in_flight_w = in_flight.clone();
            let rx = Arc::new(Mutex::new(rx));
            let jsonl = Arc::new(Mutex::new(
                std::fs::OpenOptions::new().create(true).append(true).open(session_dir.join("frames.jsonl")).ok(),
            ));
            let mut writers = Vec::with_capacity(WRITERS);
            for n in 0..WRITERS {
                let (dir, rx, jsonl, in_flight_w) = (session_dir.clone(), rx.clone(), jsonl.clone(), in_flight_w.clone());
                writers.push(
                    std::thread::Builder::new()
                        .name(format!("mdt-dataset-writer-{n}"))
                        .spawn(move || writer_loop(dir, rx, jsonl, in_flight_w))
                        .map_err(|e| format!("dataset writer: {e}"))?,
                );
            }

            Ok(Self {
                width,
                height,
                staging,
                pending: (0..RING).map(|_| None).collect(),
                sched: ClipScheduler::new(cfg.clip_len, cfg.interval_s),
                tx: Some(tx),
                in_flight,
                _writers: writers,
                session_dir,
            })
        }

        /// Call once per real captured frame, with `src` holding the raw game image.
        #[allow(clippy::too_many_arguments)]
        pub fn on_frame(
            &mut self,
            ctx: &ID3D11DeviceContext,
            src: &ID3D11Texture2D,
            backend: &'static str,
            qpc_us: u64,
            capture_latency_ms: f64,
            game: Option<GameMeta>,
        ) {
            self.poll(ctx);
            let Some((clip, idx)) = self.sched.on_frame(Instant::now()) else { return };
            let mut meta = FrameMeta {
                clip,
                idx,
                file: format!("clip_{clip:06}/f{idx:02}.png"),
                status: "ok",
                width: self.width,
                height: self.height,
                backend,
                qpc_us,
                capture_latency_ms,
                game,
            };
            match self.pending.iter().position(|p| p.is_none()) {
                Some(slot) => {
                    unsafe { ctx.CopyResource(&self.staging[slot], src) };
                    self.pending[slot] = Some(Pending { meta });
                }
                None => {
                    meta.status = "dropped_gpu";
                    meta.file.clear();
                    self.send(WriterMsg::Meta(meta));
                }
            }
        }

        /// Reads back every staging texture the GPU has finished, without waiting.
        pub fn poll(&mut self, ctx: &ID3D11DeviceContext) {
            // Oldest clip/idx first keeps the jsonl roughly ordered.
            let mut order: Vec<usize> = (0..RING).filter(|&i| self.pending[i].is_some()).collect();
            order.sort_by_key(|&i| self.pending[i].as_ref().map(|p| (p.meta.clip, p.meta.idx)));
            for i in order {
                let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                let ok = unsafe {
                    ctx.Map(&self.staging[i], 0, D3D11_MAP_READ, D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32, Some(&mut mapped))
                }
                .is_ok();
                if !ok {
                    continue; // still drawing
                }
                // FX thread: only tight row memcpy (BGRA). BGRA->RGB happens on the writer thread,
                // a per-pixel loop here costs tens of ms in debug builds and stalls the FX loop.
                let (w, h) = (self.width as usize, self.height as usize);
                let mut bgra = vec![0u8; w * h * 4];
                unsafe {
                    let base = mapped.pData as *const u8;
                    for y in 0..h {
                        let row = std::slice::from_raw_parts(base.add(y * mapped.RowPitch as usize), w * 4);
                        bgra[y * w * 4..(y + 1) * w * 4].copy_from_slice(row);
                    }
                    ctx.Unmap(&self.staging[i], 0);
                }
                if let Some(p) = self.pending[i].take() {
                    self.send(WriterMsg::Frame { bgra, meta: p.meta });
                }
            }
        }

        /// Never blocks: images are bounded by `in_flight`, metadata lines always go through.
        fn send(&mut self, msg: WriterMsg) {
            let Some(tx) = self.tx.as_ref() else { return };
            let msg = match msg {
                WriterMsg::Frame { mut meta, bgra } => {
                    if self.in_flight.load(Ordering::Acquire) >= DISK_QUEUE {
                        // Disk too slow: keep a record so the trainer can discard incomplete clips.
                        meta.status = "dropped_disk";
                        meta.file.clear();
                        WriterMsg::Meta(meta)
                    } else {
                        self.in_flight.fetch_add(1, Ordering::AcqRel);
                        WriterMsg::Frame { meta, bgra }
                    }
                }
                m => m,
            };
            if tx.send(msg).is_err() {
                self.tx = None;
            }
        }
    }

    impl Drop for DatasetCapture {
        fn drop(&mut self) {
            // Closing the channel lets the writer flush what it has and exit on its own;
            // not joined, so a pipeline rebuild never waits for pending PNG writes.
            self.tx = None;

        }
    }

    /// One of `WRITERS` threads sharing the queue and the jsonl file.
    fn writer_loop(
        dir: PathBuf,
        rx: Arc<Mutex<Receiver<WriterMsg>>>,
        jsonl: Arc<Mutex<Option<std::fs::File>>>,
        in_flight: Arc<AtomicUsize>,
    ) {
        loop {
            let msg = match rx.lock() {
                Ok(r) => match r.recv() {
                    Ok(m) => m,
                    Err(_) => break, // channel closed
                },
                Err(_) => break,
            };
            let meta = match msg {
                WriterMsg::Meta(m) => m,
                WriterMsg::Frame { bgra, mut meta } => {
                    let path = dir.join(&meta.file);
                    if let Some(parent) = path.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    let rgb = bgra_to_rgb(&bgra);
                    drop(bgra);
                    if write_png(&path, meta.width, meta.height, &rgb).is_err() {
                        meta.status = "dropped_disk";
                        meta.file.clear();
                    }
                    drop(rgb);
                    in_flight.fetch_sub(1, Ordering::AcqRel);
                    meta
                }
            };
            if let (Ok(line), Ok(mut guard)) = (serde_json::to_string(&meta), jsonl.lock()) {
                if let Some(f) = guard.as_mut() {
                    let _ = writeln!(f, "{line}");
                }
            }
        }
    }

    fn bgra_to_rgb(bgra: &[u8]) -> Vec<u8> {
        let mut rgb = Vec::with_capacity(bgra.len() / 4 * 3);
        for px in bgra.chunks_exact(4) {
            rgb.extend_from_slice(&[px[2], px[1], px[0]]);
        }
        rgb
    }

    fn write_png(path: &std::path::Path, w: u32, h: u32, rgb: &[u8]) -> Result<(), String> {
        let file = std::fs::File::create(path).map_err(|e| e.to_string())?;
        let mut enc = png::Encoder::new(std::io::BufWriter::new(file), w, h);
        enc.set_color(png::ColorType::Rgb);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Fast);
        let mut writer = enc.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(rgb).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::ClipScheduler;
    use std::time::{Duration, Instant};

    #[test]
    fn clips_are_consecutive_and_spaced() {
        let mut s = ClipScheduler::new(3, 1.0);
        let t0 = Instant::now();
        let ms = |m: u64| t0 + Duration::from_millis(m);
        // First clip starts immediately: 3 consecutive frames.
        assert_eq!(s.on_frame(ms(0)), Some((1, 0)));
        assert_eq!(s.on_frame(ms(16)), Some((1, 1)));
        assert_eq!(s.on_frame(ms(33)), Some((1, 2)));
        // Then nothing until 1 s after the clip started.
        assert_eq!(s.on_frame(ms(50)), None);
        assert_eq!(s.on_frame(ms(999)), None);
        assert_eq!(s.on_frame(ms(1000)), Some((2, 0)));
    }
}
