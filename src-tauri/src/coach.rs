//! Lap coach: compares a lap with the driver's best lap on the same track and car, finds the corner
//! where most time went, and says why (braking earlier, slower at the apex, later on the throttle).
//!
//! Corners are the braking zones of the best lap: each zone runs from a little before one braking
//! point to a little before the next, so it holds the braking, the apex and the exit.

use serde::Serialize;
use tauri::State;

use crate::db::LapTrace;
use crate::AppState;

/// Brake pedal above this is braking.
const BRAKE_ON: f32 = 0.25;
/// Throttle above this is back to full power after the corner.
const THROTTLE_ON: f32 = 0.9;
/// A zone starts this far before its braking point.
const LEAD_M: f32 = 40.0;
/// Two braking points closer than this are the same corner.
const MIN_GAP_M: f32 = 120.0;
/// Losses below this are noise.
const MIN_LOSS_S: f64 = 0.08;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ZoneLoss {
    /// Braking zone number along the lap, from 1.
    pub index: usize,
    pub zones: usize,
    /// Seconds lost in the zone.
    pub loss: f64,
    /// Metres the driver braked earlier than on the best lap (negative = later).
    pub brake_earlier_m: Option<f64>,
    /// km/h slower at the slowest point (negative = faster).
    pub min_speed_slower_kmh: Option<f64>,
    /// Metres later back on full throttle (negative = earlier).
    pub throttle_later_m: Option<f64>,
    /// Lap distance where the zone starts (m).
    pub at_m: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoachReport {
    pub lap_id: i64,
    pub lap_time: f64,
    pub best_time: f64,
    /// Zone with the biggest loss, if any is above noise.
    pub worst: Option<ZoneLoss>,
}

/// A trace with distance strictly increasing, for time-at-distance lookups.
struct Line<'a> {
    tr: &'a LapTrace,
    idx: Vec<usize>,
}

impl<'a> Line<'a> {
    fn new(tr: &'a LapTrace) -> Self {
        let mut idx = Vec::with_capacity(tr.len());
        for i in 0..tr.len() {
            if idx.last().is_none_or(|&j: &usize| tr.d[i] > tr.d[j]) {
                idx.push(i);
            }
        }
        Self { tr, idx }
    }

    fn d(&self, k: usize) -> f32 {
        self.tr.d[self.idx[k]]
    }

    fn end(&self) -> f32 {
        self.idx.last().map_or(0.0, |&i| self.tr.d[i])
    }

    /// Time into the lap at distance `dist`, interpolated.
    fn time_at(&self, dist: f32) -> Option<f64> {
        if self.idx.len() < 2 || dist < self.d(0) || dist > self.end() {
            return None;
        }
        let k = self.idx.partition_point(|&i| self.tr.d[i] < dist).max(1);
        let (i0, i1) = (self.idx[k - 1], self.idx[k]);
        let (d0, d1) = (self.tr.d[i0], self.tr.d[i1]);
        let f = if d1 > d0 { (dist - d0) / (d1 - d0) } else { 0.0 };
        Some((self.tr.t[i0] + (self.tr.t[i1] - self.tr.t[i0]) * f) as f64)
    }

    /// Samples in [from, to).
    fn window(&self, from: f32, to: f32) -> impl Iterator<Item = usize> + '_ {
        self.idx.iter().copied().filter(move |&i| self.tr.d[i] >= from && self.tr.d[i] < to)
    }

    fn brake_point(&self, from: f32, to: f32) -> Option<f32> {
        self.window(from, to).find(|&i| self.tr.brake[i] > BRAKE_ON).map(|i| self.tr.d[i])
    }

    /// Slowest point in the window: (distance, speed m/s).
    fn min_speed(&self, from: f32, to: f32) -> Option<(f32, f32)> {
        self.window(from, to)
            .map(|i| (self.tr.d[i], self.tr.speed[i]))
            .min_by(|a, b| a.1.total_cmp(&b.1))
    }

    fn throttle_point(&self, from: f32, to: f32) -> Option<f32> {
        self.window(from, to).find(|&i| self.tr.throttle[i] > THROTTLE_ON).map(|i| self.tr.d[i])
    }
}

/// Braking points of a lap (start of each braking zone), at least `MIN_GAP_M` apart.
fn braking_points(line: &Line) -> Vec<f32> {
    let mut out: Vec<f32> = Vec::new();
    let mut braking = false;
    for &i in &line.idx {
        let on = line.tr.brake[i] > BRAKE_ON;
        if on && !braking && out.last().is_none_or(|&last| line.tr.d[i] - last > MIN_GAP_M) {
            out.push(line.tr.d[i]);
        }
        braking = on;
    }
    out
}

/// The zone where `lap` lost most against `best`, with what the driver did differently there.
pub fn worst_zone(lap: &LapTrace, best: &LapTrace) -> Option<ZoneLoss> {
    let (l, b) = (Line::new(lap), Line::new(best));
    if l.idx.len() < 20 || b.idx.len() < 20 {
        return None;
    }
    let end = l.end().min(b.end());
    let starts: Vec<f32> = braking_points(&b).into_iter().map(|p| (p - LEAD_M).max(0.0)).filter(|&s| s < end).collect();
    if starts.is_empty() {
        return None;
    }
    let zones = starts.len();
    let mut worst: Option<ZoneLoss> = None;
    for (k, &from) in starts.iter().enumerate() {
        let to = starts.get(k + 1).copied().unwrap_or(end);
        let (Some(l0), Some(l1), Some(b0), Some(b1)) = (l.time_at(from), l.time_at(to), b.time_at(from), b.time_at(to)) else {
            continue;
        };
        let loss = (l1 - l0) - (b1 - b0);
        if loss < MIN_LOSS_S || worst.as_ref().is_some_and(|w| w.loss >= loss) {
            continue;
        }
        let brake = match (l.brake_point(from, to), b.brake_point(from, to)) {
            (Some(x), Some(y)) => Some((y - x) as f64),
            _ => None,
        };
        let (lmin, bmin) = (l.min_speed(from, to), b.min_speed(from, to));
        let min_speed = match (lmin, bmin) {
            (Some(x), Some(y)) => Some(((y.1 - x.1) * 3.6) as f64),
            _ => None,
        };
        let throttle = match (lmin, bmin) {
            (Some(x), Some(y)) => match (l.throttle_point(x.0, to), b.throttle_point(y.0, to)) {
                (Some(a), Some(c)) => Some((a - c) as f64),
                _ => None,
            },
            _ => None,
        };
        worst = Some(ZoneLoss {
            index: k + 1,
            zones,
            loss,
            brake_earlier_m: brake,
            min_speed_slower_kmh: min_speed,
            throttle_later_m: throttle,
            at_m: from as f64,
        });
    }
    worst
}

/// Coaching for the last clean lap on this track and car against the best other one.
/// With `fresh_only`, only a lap recorded in the last 20 s (the one just finished).
#[tauri::command]
pub fn lap_coach(state: State<AppState>, fresh_only: Option<bool>) -> Result<Option<CoachReport>, String> {
    let snap = state.shared.latest.read().map(|s| s.clone()).unwrap_or_default();
    let Some(p) = snap.player.as_ref() else { return Ok(None) };
    let track = snap.session.track.clone();
    let car = crate::recorder::car_key(p);
    let laps = state.db.recent_clean_laps(&track, &car, 1).map_err(|e| e.to_string())?;
    let Some(last) = laps.first() else { return Ok(None) };
    if fresh_only.unwrap_or(false) {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64);
        if now - last.recorded_at > 20 {
            return Ok(None);
        }
    }
    let best = state
        .db
        .list_track_laps(&track, Some(&car), true, 2)
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|l| l.id != last.id);
    let Some(best) = best else { return Ok(None) };
    let lap_trace = state.db.lap_trace(last.id).map_err(|e| e.to_string())?;
    let best_trace = state.db.lap_trace(best.id).map_err(|e| e.to_string())?;
    Ok(Some(CoachReport {
        lap_id: last.id,
        lap_time: last.lap_time,
        best_time: best.lap_time,
        worst: if last.lap_time > best.lap_time { worst_zone(&lap_trace, &best_trace) } else { None },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 3 km lap at 10 Hz with three corners: braking at `brakes`, slowest `min_kmh` there, back
    /// on throttle `exit_m` after the slowest point. Times are integrated from the speeds.
    fn lap(brakes: [f32; 3], min_kmh: [f32; 3], exit_m: f32) -> LapTrace {
        let mut tr = LapTrace::default();
        let (mut d, mut t) = (0.0f32, 0.0f32);
        let corner = |d: f32| (0..3).find(|&k| d >= brakes[k] && d < brakes[k] + 150.0 + exit_m);
        while d < 3000.0 {
            let (speed, brake, throttle) = match corner(d) {
                Some(k) => {
                    let into = d - brakes[k];
                    let min = min_kmh[k] / 3.6;
                    if into < 100.0 {
                        (70.0 - (70.0 - min) * into / 100.0, 0.9, 0.0)
                    } else if into < 100.0 + exit_m {
                        (min, 0.0, 0.4)
                    } else {
                        (min + (70.0 - min) * (into - 100.0 - exit_m) / 50.0, 0.0, 1.0)
                    }
                }
                None => (70.0, 0.0, 1.0),
            };
            tr.t.push(t);
            tr.d.push(d);
            tr.speed.push(speed);
            tr.brake.push(brake);
            tr.throttle.push(throttle);
            let step = speed * 0.1;
            d += step;
            t += 0.1;
        }
        tr
    }

    #[test]
    fn finds_the_corner_and_the_reason() {
        let best = lap([500.0, 1400.0, 2300.0], [90.0, 120.0, 80.0], 30.0);
        // Second corner: brakes 25 m earlier and is 10 km/h slower at the apex.
        let mine = lap([500.0, 1375.0, 2300.0], [90.0, 110.0, 80.0], 30.0);
        let w = worst_zone(&mine, &best).expect("a losing zone");
        assert_eq!(w.index, 2);
        assert_eq!(w.zones, 3);
        assert!(w.loss > 0.1, "loss {}", w.loss);
        let brake = w.brake_earlier_m.unwrap();
        assert!((20.0..=30.0).contains(&brake), "brake {brake}");
        let slower = w.min_speed_slower_kmh.unwrap();
        assert!((8.0..=12.0).contains(&slower), "slower {slower}");
    }

    #[test]
    fn later_on_the_throttle() {
        let best = lap([500.0, 1400.0, 2300.0], [90.0, 120.0, 80.0], 30.0);
        let mine = lap([500.0, 1400.0, 2300.0], [90.0, 120.0, 80.0], 30.0);
        assert!(worst_zone(&mine, &best).is_none(), "the same lap loses nothing");
        let late = lap([500.0, 1400.0, 2300.0], [90.0, 120.0, 80.0], 60.0);
        let w = worst_zone(&late, &best).expect("losing zone");
        let th = w.throttle_later_m.unwrap();
        assert!((25.0..=35.0).contains(&th), "throttle {th}");
    }
}

#[cfg(test)]
mod live_tests {
    use super::*;

    /// On the real lap database: each track/car with 2+ clean laps, the second-best against the best.
    /// `cargo test --lib coach::live_tests -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_laps() {
        let path = std::path::PathBuf::from(std::env::var("APPDATA").unwrap()).join("MDT-HUD").join("laps.db");
        let db = crate::db::Db::open(&path).expect("db");
        let filters = db.filters().expect("filters");
        let mut shown = 0;
        for track in &filters.tracks {
            for car in &filters.cars {
                let laps = db.list_track_laps(track, Some(car), true, 2).unwrap_or_default();
                if laps.len() < 2 {
                    continue;
                }
                let (best, other) = (&laps[0], &laps[1]);
                let w = worst_zone(&db.lap_trace(other.id).unwrap(), &db.lap_trace(best.id).unwrap());
                println!("{track} · {car}: {:.3} vs {:.3} → {w:?}", other.lap_time, best.lap_time);
                shown += 1;
                if shown >= 6 {
                    return;
                }
            }
        }
    }
}
