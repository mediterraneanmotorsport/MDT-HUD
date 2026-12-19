//! Seat haptics: Next Level Racing HF8 / HF8 Pro over USB serial, eight motors driven from the
//! telemetry (engine, shifts, ABS/TC, kerbs, bumps, lock-ups and wheelspin, slides, impacts,
//! lateral load, pit limiter, and the spotter's "car left/right").
//!
//! Protocol (community-documented, as implemented by Buttplug, BSD-3): USB CDC serial at 115200
//! 8N1; `M<motor><intensity>\r`, motor 0-7, intensity 0-255; `P\r` answers `E<scale>,A<audio>`.
//! Motors: 0 right thigh, 1 left thigh, 2 right buttock, 3 left buttock, 4 right back, 5 left back,
//! 6 right shoulder, 7 left shoulder.
//!
//! `feed` runs on the telemetry thread and only stores inputs; a haptics thread renders the effects
//! at 100 Hz and writes the motors that changed (at most 50 updates a second each).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::model::Snapshot;

pub const MOTORS: usize = 8;
const R_THIGH: usize = 0;
const L_THIGH: usize = 1;
const R_BUTT: usize = 2;
const L_BUTT: usize = 3;
const R_BACK: usize = 4;
const L_BACK: usize = 5;
const R_SHOULDER: usize = 6;
const L_SHOULDER: usize = 7;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HapticsConfig {
    pub enabled: bool,
    /// "COM5"; empty = none.
    pub port: String,
    /// 0..1 overall.
    pub master: f32,
    pub engine: f32,
    pub shift: f32,
    pub abs: f32,
    pub tc: f32,
    pub kerbs: f32,
    pub road: f32,
    pub slip: f32,
    pub slide: f32,
    pub impact: f32,
    pub g_force: f32,
    pub limiter: f32,
    pub spotter: f32,
    /// Zone gains: thighs, buttocks, back, shoulders.
    pub zones: [f32; 4],
}

impl Default for HapticsConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            port: String::new(),
            master: 0.8,
            engine: 0.35,
            shift: 0.8,
            abs: 0.7,
            tc: 0.6,
            kerbs: 0.8,
            road: 0.5,
            slip: 0.7,
            slide: 0.5,
            impact: 1.0,
            g_force: 0.4,
            limiter: 0.4,
            spotter: 0.7,
            zones: [1.0, 1.0, 1.0, 1.0],
        }
    }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HapticsStatus {
    pub connected: bool,
    pub port: String,
    pub error: String,
    /// Last values sent, 0..255, motors 0-7.
    pub motors: [u8; MOTORS],
    pub testing: bool,
}

static CONFIG: RwLock<Option<HapticsConfig>> = RwLock::new(None);
static STATUS: Mutex<Option<HapticsStatus>> = Mutex::new(None);
static INPUT: Mutex<Option<Inputs>> = Mutex::new(None);
static EVENTS: Mutex<Vec<(Event, Instant)>> = Mutex::new(Vec::new());
static STARTED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Copy, PartialEq)]
enum Event {
    Shift,
    Impact(f32),
    SpotterLeft,
    SpotterRight,
    /// Motor test: one motor after another.
    Test,
}

/// What the effects need from one telemetry frame.
#[derive(Debug, Clone, Default)]
struct Inputs {
    at: Option<Instant>,
    active: bool,
    speed: f64,
    rpm_frac: f64,
    abs: bool,
    tc: bool,
    limiter: bool,
    brake: f64,
    throttle: f64,
    g_lat: f64,
    /// FL, FR, RL, RR.
    kerb: [bool; 4],
    susp_vel: [f64; 4],
    long_slip: [f64; 4],
    lat_slip: [f64; 4],
}

/// Feeds one telemetry frame (telemetry thread). Cheap: stores inputs and edge events.
pub fn feed(snap: &Snapshot) {
    if !STARTED.load(Ordering::Relaxed) {
        return;
    }
    static PREV: Mutex<Option<(i32, f64, [f64; 4], Instant)>> = Mutex::new(None);
    let Some(p) = snap.player.as_ref() else {
        if let Ok(mut i) = INPUT.lock() {
            *i = Some(Inputs::default());
        }
        return;
    };
    let now = Instant::now();
    let mut prev = PREV.lock().unwrap_or_else(|e| e.into_inner());
    let defl = [0, 1, 2, 3].map(|i| p.wheels[i].susp_deflection);
    let mut susp_vel = [0.0; 4];
    if let Some((gear, impact_et, prev_defl, at)) = *prev {
        let dt = (now - at).as_secs_f64();
        if dt > 0.001 && dt < 0.2 {
            for i in 0..4 {
                susp_vel[i] = (defl[i] - prev_defl[i]) / dt;
            }
        }
        if p.gear != gear && p.gear > 0 && gear >= 0 && snap.in_realtime {
            push(Event::Shift);
        }
        if p.last_impact_et > impact_et + 0.01 && p.last_impact_magnitude > 300.0 && snap.in_realtime {
            push(Event::Impact(((p.last_impact_magnitude / 6000.0) as f32).clamp(0.35, 1.0)));
        }
    }
    *prev = Some((p.gear, p.last_impact_et, defl, now));
    let me_garage = snap.vehicles.iter().find(|v| v.is_player).is_some_and(|v| v.in_garage);
    let inputs = Inputs {
        at: Some(now),
        active: snap.in_realtime && !me_garage && p.ignition > 0,
        speed: p.speed,
        rpm_frac: if p.max_rpm > 0.0 { (p.rpm / p.max_rpm).clamp(0.0, 1.0) } else { 0.0 },
        abs: p.abs_active,
        tc: p.tc_active,
        limiter: p.speed_limiter,
        brake: p.brake,
        throttle: p.throttle,
        g_lat: p.g_lat,
        kerb: [0, 1, 2, 3].map(|i| p.wheels[i].surface_type == 5),
        susp_vel,
        long_slip: [0, 1, 2, 3].map(|i| p.wheels[i].long_patch_vel),
        lat_slip: [0, 1, 2, 3].map(|i| p.wheels[i].lat_patch_vel),
    };
    if let Ok(mut i) = INPUT.lock() {
        *i = Some(inputs);
    }
}

fn push(e: Event) {
    if let Ok(mut q) = EVENTS.lock() {
        q.retain(|(_, at)| at.elapsed() < Duration::from_secs(5));
        q.push((e, Instant::now()));
    }
}

/// Square pulse: on half of each period.
fn pulse(t: f64, hz: f64) -> f32 {
    if (t * hz).fract() < 0.5 {
        1.0
    } else {
        0.0
    }
}

/// The eight motor levels (0..1) for this instant.
fn render(cfg: &HapticsConfig, i: &Inputs, events: &[(Event, Instant)], t: f64) -> [f32; MOTORS] {
    let mut m = [[0f32; 4]; MOTORS]; // up to 4 contributions per motor, combined below
    let mut add = |motor: usize, v: f32| {
        let v = v.clamp(0.0, 1.0);
        let slot = &mut m[motor];
        if let Some(min) = slot.iter_mut().min_by(|a, b| a.total_cmp(b)) {
            if v > *min {
                *min = v;
            }
        }
    };
    let fresh = i.at.is_some_and(|a| a.elapsed() < Duration::from_millis(500));
    if fresh && i.active {
        let moving = (i.speed / 15.0).clamp(0.0, 1.0) as f32;
        // Engine: a steady hum rising with the revs; a stutter at the limiter.
        if cfg.engine > 0.0 && i.rpm_frac > 0.05 {
            let r = i.rpm_frac as f32;
            let mut v = cfg.engine * 0.35 * (0.3 + 0.7 * r * r);
            if r > 0.97 {
                v *= 0.6 + 0.8 * pulse(t, 9.0);
            }
            for k in [R_BUTT, L_BUTT, R_BACK, L_BACK] {
                add(k, v);
            }
        }
        // ABS: fast pulses in the thighs (the brake pedal leg).
        if i.abs && cfg.abs > 0.0 {
            let v = cfg.abs * 0.85 * pulse(t, 12.0);
            add(R_THIGH, v);
            add(L_THIGH, v);
        }
        // TC cutting: pulses low in the back.
        if i.tc && cfg.tc > 0.0 {
            let v = cfg.tc * 0.7 * pulse(t, 10.0);
            add(R_BUTT, v);
            add(L_BUTT, v);
        }
        // Kerbs: rattle on the side and end of the car that is on them.
        if cfg.kerbs > 0.0 && i.speed > 5.0 {
            let rattle = 0.55 + 0.45 * pulse(t, 20.0);
            let v = cfg.kerbs * rattle * moving;
            let [fl, fr, rl, rr] = i.kerb;
            if fl {
                add(L_THIGH, v);
            }
            if fr {
                add(R_THIGH, v);
            }
            if rl {
                add(L_BUTT, v);
            }
            if rr {
                add(R_BUTT, v);
            }
        }
        // Bumps: suspension speed beyond what the road normally does.
        if cfg.road > 0.0 && i.speed > 3.0 {
            let b = |vel: f64| (((vel.abs() - 0.06) * 2.5).clamp(0.0, 1.0)) as f32 * cfg.road;
            let [fl, fr, rl, rr] = i.susp_vel;
            add(L_THIGH, b(fl));
            add(R_THIGH, b(fr));
            add(L_BUTT, b(rl));
            add(R_BUTT, b(rr));
        }
        // Lock-ups (front, braking) and wheelspin (rear, throttle): patch sliding along the tyre.
        if cfg.slip > 0.0 && i.speed > 4.0 {
            let s = |v: f64| (((v.abs() - 2.0) / 6.0).clamp(0.0, 1.0)) as f32;
            let flicker = 0.6 + 0.4 * pulse(t, 15.0);
            if i.brake > 0.15 {
                add(L_THIGH, cfg.slip * s(i.long_slip[0]) * flicker);
                add(R_THIGH, cfg.slip * s(i.long_slip[1]) * flicker);
            }
            if i.throttle > 0.25 {
                add(L_BUTT, cfg.slip * s(i.long_slip[2]) * flicker);
                add(R_BUTT, cfg.slip * s(i.long_slip[3]) * flicker);
            }
        }
        // Slides: rear stepping out felt in the back, front washing wide in the thighs.
        if cfg.slide > 0.0 && i.speed > 8.0 {
            let s = |v: f64| (((v.abs() - 1.5) / 4.0).clamp(0.0, 1.0)) as f32 * cfg.slide * 0.7;
            let rear = s(i.lat_slip[2]).max(s(i.lat_slip[3]));
            let front = s(i.lat_slip[0]).max(s(i.lat_slip[1]));
            add(R_BACK, rear);
            add(L_BACK, rear);
            add(R_THIGH, front * 0.7);
            add(L_THIGH, front * 0.7);
        }
        // Lateral load: a light push on the outside of the turn.
        if cfg.g_force > 0.0 && i.speed > 10.0 {
            let g = ((i.g_lat.abs() - 0.4) / 2.0).clamp(0.0, 1.0) as f32 * cfg.g_force * 0.5;
            // g_lat > 0: acceleration to the car's right (turning right): body pressed to the left.
            let (back, thigh) = if i.g_lat > 0.0 { (L_BACK, L_THIGH) } else { (R_BACK, R_THIGH) };
            add(back, g);
            add(thigh, g * 0.6);
        }
        // Pit limiter: a slow reminder.
        if i.limiter && cfg.limiter > 0.0 {
            let v = cfg.limiter * 0.45 * pulse(t, 2.0);
            add(R_BUTT, v);
            add(L_BUTT, v);
        }
    }
    for (e, at) in events {
        let age = at.elapsed().as_secs_f32();
        match *e {
            Event::Shift if age < 0.09 && fresh && i.active => {
                for k in [R_BUTT, L_BUTT, R_BACK, L_BACK] {
                    add(k, cfg.shift);
                }
            }
            Event::Impact(mag) if age < 0.18 => {
                for k in 0..MOTORS {
                    add(k, cfg.impact * mag);
                }
            }
            Event::SpotterLeft | Event::SpotterRight if age < 0.6 => {
                let on = (age / 0.2).fract() < 0.6; // three taps
                let k = if *e == Event::SpotterLeft { L_SHOULDER } else { R_SHOULDER };
                if on {
                    add(k, cfg.spotter);
                    add(k - 2, cfg.spotter * 0.5);
                }
            }
            Event::Test if age < 4.0 => {
                let k = (age / 0.5) as usize;
                if k < MOTORS {
                    add(k, 0.6);
                }
            }
            _ => {}
        }
    }
    let zone = |k: usize| cfg.zones[k / 2];
    let mut out = [0f32; MOTORS];
    for k in 0..MOTORS {
        let mut c = m[k];
        c.sort_by(|a, b| b.total_cmp(a));
        // The strongest effect, plus a little of the others.
        let v = c[0] + 0.3 * (c[1] + c[2] + c[3]);
        let test = events.iter().any(|(e, at)| *e == Event::Test && at.elapsed().as_secs_f32() < 4.0);
        out[k] = (v.min(1.0) * if test { 1.0 } else { cfg.master * zone(k) }).clamp(0.0, 1.0);
    }
    out
}

/// Starts the haptics thread (once).
pub fn start() {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = std::thread::Builder::new().name("haptics".into()).spawn(run);
}

fn set_status(f: impl FnOnce(&mut HapticsStatus)) {
    let mut s = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    f(s.get_or_insert_with(HapticsStatus::default));
}

fn run() {
    let t0 = Instant::now();
    let mut port: Option<(String, serial::Port)> = None;
    let mut sent = [0u8; MOTORS];
    let mut sent_at = [Instant::now(); MOTORS];
    let mut retry_at = Instant::now();
    let mut idle = false;
    loop {
        // 100 Hz while driving the motors; 4 Hz while off (enough to notice it being switched on).
        std::thread::sleep(Duration::from_millis(if idle { 250 } else { 10 }));
        let cfg = CONFIG.read().ok().and_then(|c| c.clone()).unwrap_or_default();
        let events: Vec<(Event, Instant)> = EVENTS.lock().map(|q| q.clone()).unwrap_or_default();
        let testing = events.iter().any(|(e, at)| *e == Event::Test && at.elapsed().as_secs_f32() < 4.0);
        let want = (cfg.enabled || testing) && !cfg.port.is_empty();
        idle = !want;
        // Open / close / reopen the port.
        if !want || port.as_ref().is_some_and(|(n, _)| *n != cfg.port) {
            if let Some((_, mut p)) = port.take() {
                for k in 0..MOTORS {
                    let _ = p.write(format!("M{k}0\r").as_bytes());
                }
            }
            sent = [0; MOTORS];
            set_status(|s| {
                s.connected = false;
                s.motors = [0; MOTORS];
                s.testing = false;
            });
        }
        if !want {
            continue;
        }
        if port.is_none() {
            if Instant::now() < retry_at {
                continue;
            }
            match serial::Port::open(&cfg.port, 115_200) {
                Ok(p) => {
                    port = Some((cfg.port.clone(), p));
                    sent = [255; MOTORS]; // force a first write of every motor
                    set_status(|s| {
                        s.connected = true;
                        s.port = cfg.port.clone();
                        s.error.clear();
                    });
                }
                Err(e) => {
                    retry_at = Instant::now() + Duration::from_secs(3);
                    set_status(|s| {
                        s.connected = false;
                        s.error = e;
                    });
                    continue;
                }
            }
        }
        let inputs = INPUT.lock().ok().and_then(|i| i.clone()).unwrap_or_default();
        let levels = render(&cfg, &inputs, &events, t0.elapsed().as_secs_f64());
        let Some((_, p)) = port.as_mut() else { continue };
        let mut failed = None;
        for k in 0..MOTORS {
            let v = (levels[k] * 255.0).round() as u8;
            let due = sent_at[k].elapsed() >= Duration::from_millis(20);
            let changed = v.abs_diff(sent[k]) >= 3 || (v == 0 && sent[k] != 0);
            // Also refresh now and then, in case a write was lost.
            let refresh = sent_at[k].elapsed() >= Duration::from_millis(500);
            if (changed && due) || refresh {
                if let Err(e) = p.write(format!("M{k}{v}\r").as_bytes()) {
                    failed = Some(e);
                    break;
                }
                sent[k] = v;
                sent_at[k] = Instant::now();
            }
        }
        if let Some(e) = failed {
            port = None;
            retry_at = Instant::now() + Duration::from_secs(2);
            set_status(|s| {
                s.connected = false;
                s.error = format!("Se perdió la conexión con el HF8: {e}");
            });
            continue;
        }
        set_status(|s| {
            s.motors = sent.map(|v| if v == 255 && !s.connected { 0 } else { v });
            s.testing = testing;
        });
    }
}

// ---- Commands ---------------------------------------------------------------------------------

#[tauri::command]
pub fn haptics_config(config: HapticsConfig) -> HapticsStatus {
    start();
    if let Ok(mut c) = CONFIG.write() {
        *c = Some(config);
    }
    haptics_status()
}

#[tauri::command]
pub fn haptics_status() -> HapticsStatus {
    STATUS.lock().ok().and_then(|s| s.clone()).unwrap_or_default()
}

/// One motor after another (0..7), 0.5 s each, to check the port and the layout.
#[tauri::command]
pub fn haptics_test() {
    start();
    push(Event::Test);
}

/// The spotter's "car on the left / right", felt in that shoulder.
#[tauri::command]
pub fn haptics_event(kind: String) {
    match kind.as_str() {
        "left" => push(Event::SpotterLeft),
        "right" => push(Event::SpotterRight),
        _ => {}
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialPortInfo {
    pub port: String,
    pub name: String,
    pub hardware_id: String,
}

#[tauri::command]
pub fn haptics_ports() -> Vec<SerialPortInfo> {
    serial::list()
}

// ---- Serial port (Win32) ----------------------------------------------------------------------

#[cfg(windows)]
mod serial {
    use super::SerialPortInfo;
    use windows::core::PCWSTR;
    use windows::Win32::Devices::Communication::{
        GetCommState, SetCommState, SetCommTimeouts, COMMTIMEOUTS, DCB, NOPARITY, ONESTOPBIT,
    };
    use windows::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE};
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, WriteFile, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_MODE, OPEN_EXISTING,
    };

    pub struct Port(HANDLE);
    // The handle is only used from the haptics thread.
    unsafe impl Send for Port {}

    impl Port {
        pub fn open(name: &str, baud: u32) -> Result<Self, String> {
            let path: Vec<u16> = format!("\\\\.\\{name}").encode_utf16().chain(Some(0)).collect();
            let h = unsafe {
                CreateFileW(
                    PCWSTR(path.as_ptr()),
                    (GENERIC_READ | GENERIC_WRITE).0,
                    FILE_SHARE_MODE(0),
                    None,
                    OPEN_EXISTING,
                    FILE_ATTRIBUTE_NORMAL,
                    None,
                )
            }
            .map_err(|e| format!("No se pudo abrir {name} (¿lo usa otro programa, como SimHub o HFS?): {e}"))?;
            let port = Port(h);
            let mut dcb = DCB { DCBlength: std::mem::size_of::<DCB>() as u32, ..Default::default() };
            unsafe { GetCommState(h, &mut dcb) }.map_err(|e| format!("{name}: {e}"))?;
            dcb.BaudRate = baud;
            dcb.ByteSize = 8;
            dcb.Parity = NOPARITY;
            dcb.StopBits = ONESTOPBIT;
            // fBinary (bit 0), DTR and RTS on (bits 4-5 and 12-13 = 1): USB CDC devices often
            // ignore data until the host asserts DTR. Everything else off.
            dcb._bitfield = 1 | (1 << 4) | (1 << 12);
            unsafe { SetCommState(h, &dcb) }.map_err(|e| format!("{name}: {e}"))?;
            let to = COMMTIMEOUTS {
                ReadIntervalTimeout: u32::MAX,
                ReadTotalTimeoutMultiplier: 0,
                ReadTotalTimeoutConstant: 0,
                WriteTotalTimeoutMultiplier: 0,
                WriteTotalTimeoutConstant: 50,
            };
            unsafe { SetCommTimeouts(h, &to) }.map_err(|e| format!("{name}: {e}"))?;
            Ok(port)
        }

        pub fn write(&mut self, bytes: &[u8]) -> Result<(), String> {
            let mut n = 0u32;
            unsafe { WriteFile(self.0, Some(bytes), Some(&mut n), None) }.map_err(|e| e.to_string())?;
            if n as usize != bytes.len() {
                return Err("escritura incompleta".into());
            }
            Ok(())
        }
    }

    impl Drop for Port {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    /// Serial ports with their device names ("Dispositivo serie USB (COM5)") and hardware ids.
    pub fn list() -> Vec<SerialPortInfo> {
        use windows::Win32::Devices::DeviceAndDriverInstallation::{
            SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDevsW,
            SetupDiGetDeviceRegistryPropertyW, DIGCF_PRESENT, GUID_DEVCLASS_PORTS, SPDRP_FRIENDLYNAME,
            SPDRP_HARDWAREID, SP_DEVINFO_DATA,
        };
        let mut out = Vec::new();
        unsafe {
            let Ok(set) = SetupDiGetClassDevsW(Some(&GUID_DEVCLASS_PORTS), PCWSTR::null(), None, DIGCF_PRESENT) else {
                return out;
            };
            let prop = |data: &SP_DEVINFO_DATA, which| -> String {
                let mut buf = [0u8; 1024];
                if SetupDiGetDeviceRegistryPropertyW(set, data, which, None, Some(&mut buf), None).is_err() {
                    return String::new();
                }
                let wide: Vec<u16> = buf.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|&c| c != 0).collect();
                String::from_utf16_lossy(&wide)
            };
            for i in 0.. {
                let mut data = SP_DEVINFO_DATA { cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32, ..Default::default() };
                if SetupDiEnumDeviceInfo(set, i, &mut data).is_err() {
                    break;
                }
                let name = prop(&data, SPDRP_FRIENDLYNAME);
                let Some(port) = name.rsplit_once("(COM").and_then(|(_, r)| r.split_once(')')).map(|(n, _)| format!("COM{n}")) else {
                    continue;
                };
                out.push(SerialPortInfo { port, name, hardware_id: prop(&data, SPDRP_HARDWAREID) });
            }
            let _ = SetupDiDestroyDeviceInfoList(set);
        }
        out.sort_by_key(|p| p.port.trim_start_matches("COM").parse::<u32>().unwrap_or(0));
        out
    }
}

#[cfg(not(windows))]
mod serial {
    use super::SerialPortInfo;
    pub struct Port;
    impl Port {
        pub fn open(_: &str, _: u32) -> Result<Self, String> {
            Err("Solo en Windows".into())
        }
        pub fn write(&mut self, _: &[u8]) -> Result<(), String> {
            Err("Solo en Windows".into())
        }
    }
    pub fn list() -> Vec<SerialPortInfo> {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn effects_land_on_the_right_motors() {
        let cfg = HapticsConfig { master: 1.0, ..Default::default() };
        let base = Inputs { at: Some(Instant::now()), active: true, speed: 40.0, ..Default::default() };
        // Nothing happening: all quiet.
        assert!(render(&cfg, &base, &[], 0.0).iter().all(|v| *v == 0.0));
        // Left wheels on a kerb: left thigh and buttock only.
        let kerb = Inputs { kerb: [true, false, true, false], ..base.clone() };
        let m = render(&cfg, &kerb, &[], 0.0);
        assert!(m[L_THIGH] > 0.3 && m[L_BUTT] > 0.3);
        assert_eq!(m[R_THIGH], 0.0);
        assert_eq!(m[R_BUTT], 0.0);
        // ABS pulses in the thighs.
        let abs = Inputs { abs: true, ..base.clone() };
        assert!(render(&cfg, &abs, &[], 0.0)[R_THIGH] > 0.5);
        assert_eq!(render(&cfg, &abs, &[], 0.05)[R_THIGH], 0.0);
        // Spotter left: left shoulder.
        let ev = [(Event::SpotterLeft, Instant::now())];
        let m = render(&cfg, &base, &ev, 0.0);
        assert!(m[L_SHOULDER] > 0.5 && m[R_SHOULDER] == 0.0);
        // Not in the car: nothing but events.
        let off = Inputs { active: false, abs: true, ..base };
        assert!(render(&cfg, &off, &[], 0.0).iter().all(|v| *v == 0.0));
        // Zone gain mutes the shoulders.
        let quiet = HapticsConfig { zones: [1.0, 1.0, 1.0, 0.0], ..cfg };
        assert_eq!(render(&quiet, &Inputs { active: true, ..Default::default() }, &ev, 0.0)[L_SHOULDER], 0.0);
    }

    #[test]
    fn lists_ports_without_panicking() {
        for p in haptics_ports() {
            println!("{} | {} | {}", p.port, p.name, p.hardware_id);
            assert!(p.port.starts_with("COM"));
        }
    }
}
