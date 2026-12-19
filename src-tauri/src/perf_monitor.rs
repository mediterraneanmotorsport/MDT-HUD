//! Live resource use of MDT-HUD and every process it starts, for the «Máximo rendimiento» panel.
//!
//! Sampled only while that panel is open: the page calls `perf_sample` about once a second and
//! `perf_stop` when it closes, which drops the PDH query. One sample = one Toolhelp snapshot
//! (to find our child processes), GetProcessTimes + K32GetProcessMemoryInfo per own process,
//! GetSystemTimes / GlobalMemoryStatusEx for the whole machine, and one PDH query for the GPU
//! counters Windows exposes per process (the ones Task Manager's GPU columns read).
//!
//! Processes are grouped by what they do, from the executable name and the parent chain:
//! - core: lm-overlay.exe itself (telemetry, spotter backend, MDT-FX / DLSS, audio 3D, haptics)
//! - ui: msedgewebview2.exe children (main window + in-game overlay, one GPU process for both)
//! - fg: lm-overlay.exe --mdt-fg-worker (frame generation / super resolution presenter)
//! - voice: python/uv (Qwen3 voice server)
//! - llm: llama-server.exe (MDT IA)
//! - speech: whisper-cli.exe / piper.exe (voice commands, light ONNX voice), short-lived
//! Anything else under our tree goes to "other".

use serde::Serialize;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GroupUsage {
    pub id: String,
    pub label: String,
    pub processes: u32,
    pub threads: u32,
    /// Share of the whole CPU (every core together = 100 %).
    pub cpu_pct: f32,
    /// Working set (what Task Manager calls memory), MB.
    pub ram_mb: f32,
    /// 3D + compute engine utilisation, None when the GPU counters are unavailable.
    pub gpu_pct: Option<f32>,
    /// Dedicated GPU memory (VRAM), MB.
    pub vram_mb: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PerfSnapshot {
    /// MDT-HUD as a whole (every group added up).
    pub app: GroupUsage,
    pub groups: Vec<GroupUsage>,
    pub system_cpu_pct: f32,
    pub system_ram_total_mb: f32,
    pub system_ram_used_mb: f32,
    /// Busiest 3D engine of the machine (what Task Manager shows as GPU use), if available.
    pub system_gpu_pct: Option<f32>,
    pub cores: u32,
    pub gpu_available: bool,
    /// First sample after opening: CPU and GPU are rates and need a previous sample.
    pub warming_up: bool,
}

pub const GROUPS: &[(&str, &str)] = &[
    ("core", "Núcleo de MDT-HUD"),
    ("ui", "Interfaz (ventana y overlay)"),
    ("fg", "Generación de fotogramas"),
    ("voice", "Voz Qwen3"),
    ("llm", "MDT IA"),
    ("speech", "Reconocimiento / voz ligera"),
    ("other", "Otros procesos de MDT-HUD"),
];

/// Group of a process under our tree, from its lower-case executable name.
pub fn group_of(exe: &str, is_self: bool) -> &'static str {
    if is_self {
        return "core";
    }
    match exe {
        "lm-overlay.exe" => "fg",
        "msedgewebview2.exe" => "ui",
        "llama-server.exe" => "llm",
        e if e.starts_with("python") || e == "uv.exe" || e == "uvx.exe" => "voice",
        e if e.starts_with("whisper") || e.starts_with("piper") => "speech",
        _ => "other",
    }
}

#[cfg(windows)]
mod win {
    use super::{group_of, GroupUsage, PerfSnapshot, GROUPS};
    use std::collections::{HashMap, HashSet};
    use std::time::Instant;
    use windows::core::w;
    use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Performance::{
        PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhOpenQueryW,
        PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA,
    };
    use windows::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows::Win32::System::Threading::{
        GetCurrentProcessId, GetProcessTimes, GetSystemTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    fn ft(f: FILETIME) -> u64 {
        ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64
    }

    struct Pdh {
        query: PDH_HQUERY,
        engine: PDH_HCOUNTER,
        memory: PDH_HCOUNTER,
    }

    // PDH handles are plain pointers owned by this sampler, used under its mutex only.
    unsafe impl Send for Pdh {}

    impl Pdh {
        fn open() -> Option<Self> {
            unsafe {
                let mut query = PDH_HQUERY::default();
                if PdhOpenQueryW(None, 0, &mut query) != 0 {
                    return None;
                }
                let mut engine = PDH_HCOUNTER::default();
                let mut memory = PDH_HCOUNTER::default();
                let ok_engine = PdhAddEnglishCounterW(query, w!("\\GPU Engine(*)\\Utilization Percentage"), 0, &mut engine) == 0;
                let ok_memory = PdhAddEnglishCounterW(query, w!("\\GPU Process Memory(*)\\Dedicated Usage"), 0, &mut memory) == 0;
                if !ok_engine {
                    PdhCloseQuery(query);
                    return None;
                }
                if !ok_memory {
                    memory = PDH_HCOUNTER::default();
                }
                Some(Self { query, engine, memory })
            }
        }

        /// (instance name, value) pairs of one wildcard counter.
        fn read(counter: PDH_HCOUNTER) -> Vec<(String, f64)> {
            if counter.is_invalid() {
                return Vec::new();
            }
            unsafe {
                let mut bytes = 0u32;
                let mut count = 0u32;
                let r = PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut bytes, &mut count, None);
                if r != PDH_MORE_DATA || bytes == 0 {
                    return Vec::new();
                }
                // u64 backing store keeps the item array 8-byte aligned.
                let mut buf = vec![0u64; (bytes as usize).div_ceil(8)];
                let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
                if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut bytes, &mut count, Some(items)) != 0 {
                    return Vec::new();
                }
                (0..count as usize)
                    .filter_map(|i| {
                        let it = &*items.add(i);
                        // CStatus 0 = valid; the first collection of a rate counter has no value yet.
                        if it.FmtValue.CStatus != 0 {
                            return None;
                        }
                        let name = it.szName.to_string().ok()?;
                        Some((name, it.FmtValue.Anonymous.doubleValue))
                    })
                    .collect()
            }
        }
    }

    impl Drop for Pdh {
        fn drop(&mut self) {
            unsafe {
                PdhCloseQuery(self.query);
            }
        }
    }

    /// "pid_1234_luid_..." -> 1234.
    fn pid_of_instance(name: &str) -> Option<u32> {
        name.strip_prefix("pid_")?.split('_').next()?.parse().ok()
    }

    pub struct Sampler {
        last_cpu: HashMap<u32, u64>,
        last_wall: Option<Instant>,
        last_sys: Option<(u64, u64)>,
        pdh: Option<Pdh>,
        pdh_tried: bool,
    }

    impl Sampler {
        pub fn new() -> Self {
            Self { last_cpu: HashMap::new(), last_wall: None, last_sys: None, pdh: None, pdh_tried: false }
        }

        /// Our process and all its descendants: pid -> (exe lower-case, threads).
        fn own_tree() -> HashMap<u32, (String, u32)> {
            let me = unsafe { GetCurrentProcessId() };
            let mut all: Vec<(u32, u32, u32, String)> = Vec::new();
            unsafe {
                let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                    return HashMap::new();
                };
                let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
                if Process32FirstW(snap, &mut e).is_ok() {
                    loop {
                        let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
                        let exe = String::from_utf16_lossy(&e.szExeFile[..len]).to_ascii_lowercase();
                        all.push((e.th32ProcessID, e.th32ParentProcessID, e.cntThreads, exe));
                        if Process32NextW(snap, &mut e).is_err() {
                            break;
                        }
                    }
                }
                let _ = CloseHandle(snap);
            }
            let mut children: HashMap<u32, Vec<usize>> = HashMap::new();
            for (i, p) in all.iter().enumerate() {
                if p.0 != p.1 {
                    children.entry(p.1).or_default().push(i);
                }
            }
            let mut out = HashMap::new();
            let mut seen = HashSet::new();
            let mut stack = vec![me];
            while let Some(pid) = stack.pop() {
                if !seen.insert(pid) {
                    continue;
                }
                if let Some(p) = all.iter().find(|p| p.0 == pid) {
                    out.insert(pid, (p.3.clone(), p.2));
                }
                if let Some(kids) = children.get(&pid) {
                    for &i in kids {
                        stack.push(all[i].0);
                    }
                }
            }
            out
        }

        pub fn sample(&mut self) -> PerfSnapshot {
            let me = unsafe { GetCurrentProcessId() };
            let cores = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1).max(1);
            let now = Instant::now();
            let wall_100ns = self.last_wall.map(|t| now.duration_since(t).as_nanos() as f64 / 100.0);
            let warming_up = self.last_wall.is_none();
            self.last_wall = Some(now);

            // GPU counters (collected once per sample; rates need two collections).
            if self.pdh.is_none() && !self.pdh_tried {
                self.pdh_tried = true;
                self.pdh = Pdh::open();
            }
            let mut gpu_by_pid: HashMap<u32, f64> = HashMap::new();
            let mut vram_by_pid: HashMap<u32, f64> = HashMap::new();
            let mut busiest_engine_total: Option<f64> = None;
            if let Some(p) = self.pdh.as_ref() {
                if unsafe { PdhCollectQueryData(p.query) } == 0 {
                    // Machine-wide: per engine instance (luid+engine) summed over processes; the
                    // busiest engine is what Task Manager reports as overall GPU use.
                    let mut per_engine: HashMap<String, f64> = HashMap::new();
                    for (name, v) in Pdh::read(p.engine) {
                        let lname = name.to_ascii_lowercase();
                        if let Some(pid) = pid_of_instance(&lname) {
                            if lname.contains("engtype_3d") || lname.contains("engtype_compute") {
                                *gpu_by_pid.entry(pid).or_default() += v;
                            }
                        }
                        if let Some(idx) = lname.find("_luid_") {
                            *per_engine.entry(lname[idx..].to_string()).or_default() += v;
                        }
                    }
                    busiest_engine_total = per_engine.values().cloned().fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.max(v))));
                    for (name, v) in Pdh::read(p.memory) {
                        if let Some(pid) = pid_of_instance(&name.to_ascii_lowercase()) {
                            *vram_by_pid.entry(pid).or_default() += v;
                        }
                    }
                }
            }
            let gpu_available = self.pdh.is_some();

            let tree = Self::own_tree();
            let mut groups: HashMap<&'static str, GroupUsage> = HashMap::new();
            let mut cpu_now: HashMap<u32, u64> = HashMap::new();
            for (&pid, (exe, threads)) in &tree {
                let gid = group_of(exe, pid == me);
                let g = groups.entry(gid).or_insert_with(|| GroupUsage {
                    id: gid.to_string(),
                    label: GROUPS.iter().find(|(id, _)| *id == gid).map(|(_, l)| l.to_string()).unwrap_or_default(),
                    gpu_pct: gpu_available.then_some(0.0),
                    vram_mb: gpu_available.then_some(0.0),
                    ..Default::default()
                });
                g.processes += 1;
                g.threads += threads;
                unsafe {
                    let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                        continue;
                    };
                    let (mut c, mut e, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
                    if GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u).is_ok() {
                        let t = ft(k) + ft(u);
                        cpu_now.insert(pid, t);
                        if let (Some(prev), Some(wall)) = (self.last_cpu.get(&pid), wall_100ns) {
                            if wall > 0.0 {
                                g.cpu_pct += (t.saturating_sub(*prev) as f64 / wall / cores as f64 * 100.0) as f32;
                            }
                        }
                    }
                    let mut mem = PROCESS_MEMORY_COUNTERS { cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32, ..Default::default() };
                    if K32GetProcessMemoryInfo(h, &mut mem, mem.cb).as_bool() {
                        g.ram_mb += mem.WorkingSetSize as f32 / 1_048_576.0;
                    }
                    let _ = CloseHandle(HANDLE(h.0));
                }
                if let Some(v) = gpu_by_pid.get(&pid) {
                    if let Some(gp) = g.gpu_pct.as_mut() {
                        *gp += *v as f32;
                    }
                }
                if let Some(v) = vram_by_pid.get(&pid) {
                    if let Some(vm) = g.vram_mb.as_mut() {
                        *vm += (*v / 1_048_576.0) as f32;
                    }
                }
            }
            self.last_cpu = cpu_now;

            // Whole machine.
            let mut system_cpu_pct = 0.0f32;
            unsafe {
                let (mut idle, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default());
                if GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).is_ok() {
                    // Kernel time includes idle time.
                    let total = ft(kernel) + ft(user);
                    let idle = ft(idle);
                    if let Some((pt, pi)) = self.last_sys {
                        let dt = total.saturating_sub(pt) as f64;
                        if dt > 0.0 {
                            system_cpu_pct = ((1.0 - idle.saturating_sub(pi) as f64 / dt) * 100.0).clamp(0.0, 100.0) as f32;
                        }
                    }
                    self.last_sys = Some((total, idle));
                }
            }
            let mut ms = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
            let (ram_total, ram_used) = if unsafe { GlobalMemoryStatusEx(&mut ms) }.is_ok() {
                let total = ms.ullTotalPhys as f32 / 1_048_576.0;
                (total, total - ms.ullAvailPhys as f32 / 1_048_576.0)
            } else {
                (0.0, 0.0)
            };

            // Stable order, clamp the engine sums (several engines can add past 100 %).
            let mut list: Vec<GroupUsage> = GROUPS
                .iter()
                .filter_map(|(id, _)| groups.remove(id))
                .map(|mut g| {
                    g.gpu_pct = g.gpu_pct.map(|v| v.min(100.0));
                    g
                })
                .collect();
            list.sort_by_key(|g| GROUPS.iter().position(|(id, _)| *id == g.id).unwrap_or(99));
            let mut app = GroupUsage {
                id: "app".into(),
                label: "MDT-HUD (total)".into(),
                gpu_pct: gpu_available.then_some(0.0),
                vram_mb: gpu_available.then_some(0.0),
                ..Default::default()
            };
            for g in &list {
                app.processes += g.processes;
                app.threads += g.threads;
                app.cpu_pct += g.cpu_pct;
                app.ram_mb += g.ram_mb;
                if let (Some(a), Some(v)) = (app.gpu_pct.as_mut(), g.gpu_pct) {
                    *a += v;
                }
                if let (Some(a), Some(v)) = (app.vram_mb.as_mut(), g.vram_mb) {
                    *a += v;
                }
            }
            app.gpu_pct = app.gpu_pct.map(|v| v.min(100.0));

            PerfSnapshot {
                app,
                groups: list,
                system_cpu_pct,
                system_ram_total_mb: ram_total,
                system_ram_used_mb: ram_used,
                system_gpu_pct: busiest_engine_total.map(|v| v.min(100.0) as f32),
                cores,
                gpu_available,
                warming_up,
            }
        }
    }
}

#[cfg(windows)]
static SAMPLER: std::sync::Mutex<Option<win::Sampler>> = std::sync::Mutex::new(None);

/// One sample of MDT-HUD's resource use. Starts the sampler on first call.
#[tauri::command]
pub fn perf_sample() -> Result<PerfSnapshot, String> {
    #[cfg(windows)]
    {
        let mut guard = SAMPLER.lock().map_err(|_| "monitor bloqueado".to_string())?;
        let s = guard.get_or_insert_with(win::Sampler::new);
        Ok(s.sample())
    }
    #[cfg(not(windows))]
    {
        Err("La monitorización de rendimiento solo está disponible en Windows.".into())
    }
}

/// Stops sampling and releases the GPU counter query (panel closed).
#[tauri::command]
pub fn perf_stop() {
    #[cfg(windows)]
    if let Ok(mut guard) = SAMPLER.lock() {
        *guard = None;
    }
}

#[cfg(test)]
mod tests {
    use super::group_of;

    #[test]
    fn groups_by_executable() {
        assert_eq!(group_of("lm-overlay.exe", true), "core");
        assert_eq!(group_of("lm-overlay.exe", false), "fg");
        assert_eq!(group_of("msedgewebview2.exe", false), "ui");
        assert_eq!(group_of("llama-server.exe", false), "llm");
        assert_eq!(group_of("python.exe", false), "voice");
        assert_eq!(group_of("whisper-cli.exe", false), "speech");
        assert_eq!(group_of("notepad.exe", false), "other");
    }

    #[cfg(windows)]
    #[test]
    fn samples_this_process() {
        let mut s = super::win::Sampler::new();
        let _ = s.sample();
        let snap = s.sample();
        assert!(snap.app.processes >= 1);
        assert!(snap.app.ram_mb > 1.0);
        assert!(snap.system_ram_total_mb > 1000.0);
        assert!(snap.groups.iter().any(|g| g.id == "core"));
    }
}

#[cfg(all(test, windows))]
mod probe {
    /// Manual check: `cargo test --lib perf_monitor::probe -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn print_snapshot() {
        let mut s = super::win::Sampler::new();
        let _ = s.sample();
        std::thread::sleep(std::time::Duration::from_millis(1000));
        println!("{}", serde_json::to_string_pretty(&s.sample()).unwrap());
    }
}
