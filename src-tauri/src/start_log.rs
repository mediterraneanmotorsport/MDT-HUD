//! Race start log: what Le Mans Ultimate reports around a race start (game phase, start light
//! frame, red lights, yellow state, player and leader position), so the start cues can be checked
//! against a real start. One file per race in `<data>/StartLog`, the last 10 kept.
//!
//! A line on every change of phase / light / yellow, and one per second during the formation lap
//! and countdown (phases 3-4) and the first 20 s of green.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

use crate::model::{SessionKind, Snapshot};

#[derive(Default)]
pub struct StartLog {
    dir: Option<PathBuf>,
    file: Option<std::fs::File>,
    session: (String, i32),
    prev: Option<(u8, u8, u8, i8)>,
    last_line: Option<Instant>,
    green_at: Option<Instant>,
    t0: Option<Instant>,
}

impl StartLog {
    pub fn new(data_dir: Option<PathBuf>) -> Self {
        Self { dir: data_dir.map(|d| d.join("StartLog")), ..Default::default() }
    }

    pub fn update(&mut self, snap: &Snapshot) {
        let s = &snap.session;
        if s.kind != SessionKind::Race || snap.player.is_none() {
            return;
        }
        let key = (s.track.clone(), s.code);
        if key != self.session {
            self.session = key;
            self.file = None;
            self.prev = None;
            self.green_at = None;
            self.t0 = None;
        }
        // Only the start: before green, and the first seconds after it.
        let state = (s.phase, s.start_light, s.num_red_lights, s.yellow_flag_state);
        if s.phase == 5 && self.green_at.is_none() && self.prev.is_some_and(|p| p.0 != 5) {
            self.green_at = Some(Instant::now());
        }
        let in_window = s.phase <= 4 || self.green_at.is_some_and(|g| g.elapsed().as_secs() < 20);
        let changed = self.prev != Some(state);
        let tick = in_window && (3..=5).contains(&s.phase) && self.last_line.is_none_or(|t| t.elapsed().as_secs_f32() >= 1.0);
        if !(changed && (in_window || self.prev.is_some_and(|p| p.0 <= 4)) || tick) {
            self.prev = Some(state);
            return;
        }
        self.prev = Some(state);
        self.last_line = Some(Instant::now());
        let t0 = *self.t0.get_or_insert_with(Instant::now);
        let Some(f) = self.open(&s.track) else { return };
        let p = snap.player.as_ref().unwrap();
        let leader = snap.vehicles.iter().find(|v| v.place == 1);
        let _ = writeln!(
            f,
            "{:>8.2}s et={:>8.2} phase={} startLight={} redLights={} yellow={} | yo: {:>5.1} km/h dist={:>7.1} pits={} | lider: {} {:>5.1} km/h dist={:>7.1} vuelta={}{}",
            t0.elapsed().as_secs_f32(),
            s.current_et,
            s.phase,
            s.start_light,
            s.num_red_lights,
            s.yellow_flag_state,
            p.speed * 3.6,
            p.lap_dist,
            p.in_pits as u8,
            leader.map_or("-", |v| v.driver.as_str()),
            leader.map_or(0.0, |v| v.speed * 3.6),
            leader.map_or(0.0, |v| v.lap_dist),
            leader.map_or(0, |v| v.total_laps),
            if changed { "  <- cambio" } else { "" },
        );
    }

    fn open(&mut self, track: &str) -> Option<&mut std::fs::File> {
        if self.file.is_none() {
            let dir = self.dir.as_ref()?;
            std::fs::create_dir_all(dir).ok()?;
            prune(dir, 9);
            let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let safe: String = track.chars().map(|c| if c.is_alphanumeric() { c } else { '_' }).take(40).collect();
            let mut f = std::fs::File::create(dir.join(format!("salida_{stamp}_{safe}.log"))).ok()?;
            let _ = writeln!(f, "Salida de carrera en {track}. Fases LMU: 3 formación, 4 cuenta atrás, 5 verde, 6 FCY.");
            self.file = Some(f);
        }
        self.file.as_mut()
    }
}

/// Keeps the newest `keep` logs.
fn prune(dir: &Path, keep: usize) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut logs: Vec<PathBuf> = rd.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "log")).collect();
    logs.sort();
    if logs.len() > keep {
        for p in &logs[..logs.len() - keep] {
            let _ = std::fs::remove_file(p);
        }
    }
}
