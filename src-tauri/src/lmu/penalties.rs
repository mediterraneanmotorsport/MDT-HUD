//! Penalty details for every car. Shared memory only has a per-car count, but
//! the game writes each penalty it hands out to its trace log
//! (`UserData/Log/trace_*.txt`), including those for remote cars online:
//!
//! `score.cpp 1372: Local penalty et=1385.6 0 10 0 0 "Speeding In Pitlane"`
//!
//! The line has no driver, so it is matched to the car whose count went up at
//! the same session time.

use std::collections::{HashMap, VecDeque};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::model::{Penalty, PenaltyKind, RaceControlKind, RaceControlMsg, Snapshot};

/// How long a race control message stays in the snapshot.
const RC_SHOW_FOR: Duration = Duration::from_secs(8);

/// Max session-time difference between a log line and a count change.
const MATCH_WINDOW: f64 = 5.0;
/// Log lines that matched no car within this long are dropped.
const EVENT_TTL: f64 = 60.0;
const POLL_EVERY: Duration = Duration::from_millis(500);
const RESCAN_EVERY: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq)]
struct Event {
    et: f64,
    penalty: Penalty,
}

/// One unserved penalty: when the count went up (unknown for penalties the
/// car already had when first seen) and its details once matched.
struct Slot {
    added_et: Option<f64>,
    penalty: Option<Penalty>,
}

#[derive(Default)]
pub struct PenaltyTracker {
    log: TraceLog,
    events: Vec<Event>,
    cars: HashMap<i32, VecDeque<Slot>>,
    session: Option<(i32, f64)>,
    race_control: VecDeque<(Instant, RaceControlMsg)>,
    rc_seq: u64,
}

/// Something LMU's trace log says, for any car (penalties) or for the player (track limits).
#[derive(Debug, Clone, PartialEq)]
enum Line {
    Penalty(Event),
    Rc(RaceControlKind, f64, String, String),
}

impl PenaltyTracker {
    /// Fills `Vehicle::penalties` from the trace log next to the game that owns `hwnd`.
    pub fn update(&mut self, snap: &mut Snapshot, hwnd: u64) {
        let et = snap.session.current_et;
        let code = snap.session.code;
        // A new session restarts the clock: forget everything from the old one.
        if self.session.is_some_and(|(c, last)| c != code || et + 1.0 < last) {
            self.events.clear();
            self.cars.clear();
        }
        self.session = Some((code, et));

        for line in self.log.poll(hwnd) {
            match line {
                Line::Penalty(e) => self.events.push(e),
                Line::Rc(kind, value, reason, detail) => {
                    self.rc_seq += 1;
                    let msg = RaceControlMsg { seq: self.rc_seq, kind, value, reason, detail };
                    self.race_control.push_back((Instant::now(), msg));
                }
            }
        }
        while self.race_control.front().is_some_and(|(t, _)| t.elapsed() > RC_SHOW_FOR) {
            self.race_control.pop_front();
        }
        snap.race_control = self.race_control.iter().map(|(_, m)| m.clone()).collect();
        self.events.retain(|e| e.et > et - EVENT_TTL);

        let first_seen = self.cars.is_empty();
        for v in &mut snap.vehicles {
            let count = v.num_penalties.max(0) as usize;
            let slots = self.cars.entry(v.id).or_default();
            // Served penalties come off the front.
            while slots.len() > count {
                slots.pop_front();
            }
            while slots.len() < count {
                let added_et = (!first_seen && et > 0.0).then_some(et);
                slots.push_back(Slot { added_et, penalty: None });
            }
            for slot in slots.iter_mut().filter(|s| s.penalty.is_none()) {
                let Some(added) = slot.added_et else { continue };
                let best = self
                    .events
                    .iter()
                    .enumerate()
                    .filter(|(_, e)| (e.et - added).abs() <= MATCH_WINDOW)
                    .min_by(|(_, a), (_, b)| (a.et - added).abs().total_cmp(&(b.et - added).abs()))
                    .map(|(i, _)| i);
                if let Some(i) = best {
                    slot.penalty = Some(self.events.remove(i).penalty);
                }
            }
            v.penalties = slots.iter().filter_map(|s| s.penalty.clone()).collect();
        }
    }
}

/// Follows the newest trace file, returning only lines written after it was first opened.
#[derive(Default)]
struct TraceLog {
    hwnd: u64,
    dir: Option<PathBuf>,
    path: Option<PathBuf>,
    offset: u64,
    partial: Vec<u8>,
    last_poll: Option<Instant>,
    last_scan: Option<Instant>,
    /// The track limits event the next "WarnPts" line belongs to ("Back On Track"...).
    tl_context: Option<String>,
}

impl TraceLog {
    fn poll(&mut self, hwnd: u64) -> Vec<Line> {
        if self.last_poll.is_some_and(|t| t.elapsed() < POLL_EVERY) {
            return Vec::new();
        }
        self.last_poll = Some(Instant::now());
        if hwnd != self.hwnd {
            self.hwnd = hwnd;
            self.dir = super::shm::process_dir(hwnd).map(|d| d.join("UserData").join("Log"));
            self.last_scan = None;
        }
        if self.last_scan.is_none_or(|t| t.elapsed() >= RESCAN_EVERY) {
            self.last_scan = Some(Instant::now());
            let newest = self.dir.as_deref().and_then(newest_trace);
            if newest != self.path {
                // Start at the end: earlier lines belong to sessions we can't match against.
                self.offset = newest.as_deref().and_then(|p| p.metadata().ok()).map_or(0, |m| m.len());
                self.partial.clear();
                self.path = newest;
            }
        }
        let Some(path) = &self.path else { return Vec::new() };
        let Ok(mut file) = File::open(path) else { return Vec::new() };
        let len = file.metadata().map_or(0, |m| m.len());
        if len < self.offset {
            self.offset = 0;
            self.partial.clear();
        }
        if len == self.offset || file.seek(SeekFrom::Start(self.offset)).is_err() {
            return Vec::new();
        }
        let mut data = std::mem::take(&mut self.partial);
        let Ok(read) = file.read_to_end(&mut data) else { return Vec::new() };
        self.offset += read as u64;
        // Keep an unfinished last line for the next poll.
        let complete = data.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
        self.partial = data.split_off(complete);
        let text = String::from_utf8_lossy(&data).into_owned();
        let mut out = Vec::new();
        for line in text.lines() {
            if let Some(e) = parse_line(line) {
                out.push(Line::Penalty(e));
            } else if let Some(rc) = parse_track_limits(line, &mut self.tl_context) {
                out.push(rc);
            }
        }
        out
    }
}

fn newest_trace(dir: &Path) -> Option<PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .filter(|e| {
            let name = e.file_name().to_string_lossy().to_ascii_lowercase();
            name.starts_with("trace_") && name.ends_with(".txt")
        })
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .max_by_key(|(modified, _)| *modified)
        .map(|(_, path)| path)
}

/// Parses `... Local penalty et=980.6 0 10 0 0 "Exiting Pits Under Red"`.
/// "Queued local penalty" lines (during formation) are skipped: the game logs
/// "Local penalty" again when it actually hands the penalty out.
fn parse_line(line: &str) -> Option<Event> {
    let rest = line.split_once(": Local penalty et=")?.1;
    let (fields, reason) = rest.split_once('"')?;
    let reason = reason.trim_end().trim_end_matches('"');
    let mut fields = fields.split_whitespace();
    let et: f64 = fields.next()?.parse().ok()?;
    let kind = match fields.next()?.parse::<i32>().ok()? {
        0 => PenaltyKind::StopGo,
        1 => PenaltyKind::DriveThrough,
        3 => PenaltyKind::TimePenalty,
        _ => PenaltyKind::Other,
    };
    let seconds = fields.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    Some(Event {
        et,
        penalty: Penalty {
            kind,
            seconds: if matches!(kind, PenaltyKind::StopGo | PenaltyKind::TimePenalty) { seconds } else { 0 },
            reason: reason.to_string(),
        },
    })
}

/// The player's track limits lines (LMU only logs them for the local car). One excursion:
///
/// `Track Limits: Off Track WP: 466 ...`                    -> evaluating
/// `Track Limits: Back On Track; Lap: 1 LapDist: 2054.90`   then
/// `Track Limits: WarnPts: 0.25 Pts: 0.14 ET: 0.94 PlaceDiff: 0.00 TimeSkipped: -0.15 ...` -> state
/// `Track Limits: No Track Cut; ...` + its WarnPts line     -> clear (green)
/// `Track Limits: Warning; Lap: 8 LapDist: 484.09`          -> warning given
/// `Track Limits Illegal Pass 20 Time Penalty`              -> penalty
fn parse_track_limits(line: &str, context: &mut Option<String>) -> Option<Line> {
    let rc = |k: RaceControlKind, v: f64| Some(Line::Rc(k, v, String::new(), String::new()));
    let rest = line.split_once("Track Limits")?.1;
    if let Some(r) = rest.strip_prefix(" Illegal Pass ") {
        let secs: f64 = r.split_whitespace().next()?.parse().ok()?;
        let detail = if r.contains("Time Penalty") { "timePenalty" } else if r.contains("Drive") { "driveThrough" } else { "stopGo" };
        return Some(Line::Rc(RaceControlKind::Penalty, secs, "Illegal Pass".into(), detail.into()));
    }
    let rest = rest.strip_prefix(": ")?;
    if rest.starts_with("Warning;") {
        return rc(RaceControlKind::TrackLimitsWarning, 0.0);
    }
    if rest.starts_with("Off Track WP") {
        *context = None;
        return rc(RaceControlKind::TlEvaluating, 0.0);
    }
    if let Some(r) = rest.strip_prefix("WarnPts: ") {
        let field = |name: &str| -> Option<f64> { r.split_once(name)?.1.split_whitespace().next()?.parse().ok() };
        let pts = field("Pts: ").unwrap_or(0.0);
        let places = field("PlaceDiff: ").unwrap_or(0.0);
        return match context.take().as_deref() {
            Some("Back On Track") | Some("Off Track Again") => {
                if places >= 0.5 {
                    rc(RaceControlKind::GiveBackPlaces, places.round())
                } else {
                    rc(RaceControlKind::TlState, (pts * 100.0).round() / 100.0)
                }
            }
            Some("No Track Cut") => rc(RaceControlKind::TlClear, (pts * 100.0).round() / 100.0),
            _ => None,
        };
    }
    // "Back On Track; Lap: ...", "Off Track Again; ...", "No Track Cut; ..."
    *context = rest.split(';').next().map(|s| s.trim().to_string());
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Vehicle;

    fn event(et: f64, kind: PenaltyKind, seconds: i32, reason: &str) -> Event {
        Event { et, penalty: Penalty { kind, seconds, reason: reason.into() } }
    }

    #[test]
    fn parses_log_lines() {
        assert_eq!(
            parse_line(r#"3913.39s score.cpp    1372: Local penalty et=1385.6 0 10 0 0 "Speeding In Pitlane""#),
            Some(event(1385.6, PenaltyKind::StopGo, 10, "Speeding In Pitlane"))
        );
        assert_eq!(
            parse_line(r#"1871.89s score.cpp    1372: Local penalty et=132.9 1 0 0 0 "Speeding""#),
            Some(event(132.9, PenaltyKind::DriveThrough, 0, "Speeding"))
        );
        assert_eq!(parse_line(r#"1819.89s score.cpp    1368: Queued local penalty et=80.9 1 0 0 0 "Speeding""#), None);
        assert_eq!(parse_line("5056.17s CoherentReso  383: OnHTTPResourceRequest failed"), None);
    }

    fn snap(et: f64, counts: &[(i32, i16)]) -> Snapshot {
        let mut s = Snapshot::default();
        s.session.current_et = et;
        s.vehicles = counts.iter().map(|&(id, n)| Vehicle { id, num_penalties: n, ..Default::default() }).collect();
        s
    }

    #[test]
    fn matches_events_to_cars_by_session_time() {
        let mut t = PenaltyTracker::default();
        t.update(&mut snap(100.0, &[(1, 0), (2, 0)]), 0);

        // Car 2 gets a penalty; the log line arrives a moment later.
        let mut s = snap(132.9, &[(1, 0), (2, 1)]);
        t.update(&mut s, 0);
        assert!(s.vehicles[1].penalties.is_empty());
        t.events.push(event(132.9, PenaltyKind::DriveThrough, 0, "Speeding"));
        let mut s = snap(133.4, &[(1, 0), (2, 1)]);
        t.update(&mut s, 0);
        assert!(s.vehicles[0].penalties.is_empty());
        assert_eq!(s.vehicles[1].penalties[0].reason, "Speeding");

        // Served: the detail goes with it.
        let mut s = snap(200.0, &[(1, 0), (2, 0)]);
        t.update(&mut s, 0);
        assert!(s.vehicles[1].penalties.is_empty());
    }

    #[test]
    fn ignores_penalties_from_before_tracking_started() {
        let mut t = PenaltyTracker::default();
        t.events.push(event(50.0, PenaltyKind::StopGo, 10, "Speeding In Pitlane"));
        let mut s = snap(52.0, &[(1, 1)]);
        t.update(&mut s, 0);
        assert!(s.vehicles[0].penalties.is_empty());
    }

    #[test]
    fn new_session_drops_old_events() {
        let mut t = PenaltyTracker::default();
        t.update(&mut snap(900.0, &[(1, 0)]), 0);
        t.events.push(event(120.0, PenaltyKind::StopGo, 10, "Old"));
        t.update(&mut snap(10.0, &[(1, 0)]), 0);
        let mut s = snap(120.0, &[(1, 1)]);
        t.update(&mut s, 0);
        assert!(s.vehicles[0].penalties.is_empty());
    }

    #[test]
    fn track_limits_lines_from_a_real_race() {
        let mut ctx = None;
        let mut run = |l: &str| parse_track_limits(l, &mut ctx);
        let rc = |k, v| Some(Line::Rc(k, v, String::new(), String::new()));
        // Lifted: evaluating, small advantage, then cleared (green).
        assert_eq!(run("756.21s score.cpp    4195: Track Limits: Off Track WP: 450 TimeIntoLap: 31.70 SpeedDiff: 2.03"), rc(RaceControlKind::TlEvaluating, 0.0));
        assert_eq!(run("756.64s score.cpp    4882: Track Limits: Back On Track; Lap: 2 LapDist: 1987.77"), None);
        assert_eq!(run("756.64s score.cpp     650: Track Limits: WarnPts: 0.25 Pts: 0.18 ET: 0.42 PlaceDiff: 0.00 TimeSkipped: 0.06"), rc(RaceControlKind::TlState, 0.18));
        run("758.73s score.cpp    4522: Track Limits: Off Track Again; Lap: 2 LapDist: 2064.30");
        assert_eq!(run("758.73s score.cpp     650: Track Limits: WarnPts: 0.00 Pts: 0.09 ET: 2.52 PlaceDiff: 0.00 TimeSkipped: -0.33"), rc(RaceControlKind::TlState, 0.09));
        run("761.82s score.cpp    4107: Track Limits: No Track Cut; Lap: 2 LapDist: 2171.09");
        assert_eq!(run("761.82s score.cpp     650: Track Limits: WarnPts: 0.00 Pts: -0.64 ET: 5.60 PlaceDiff: 0.00 TimeSkipped: -1.26"), rc(RaceControlKind::TlClear, -0.64));
        // Did not lift: warning.
        assert_eq!(run("830.90s score.cpp    4076: Track Limits: Warning; Lap: 3 LapDist: 2069.06"), rc(RaceControlKind::TrackLimitsWarning, 0.0));
        assert_eq!(run("830.90s score.cpp     650: Track Limits: WarnPts: 0.25 Pts: 0.17 ET: 3.28 PlaceDiff: 0.00 TimeSkipped: 0.19"), None);
        // Passed 5 cars off track.
        run("2247.12s score.cpp    4882: Track Limits: Back On Track; Lap: 1 LapDist: 2054.90");
        assert_eq!(run("2247.12s score.cpp     650: Track Limits: WarnPts: 5.25 Pts: 5.01 ET: 0.26 PlaceDiff: 5.00 TimeSkipped: -0.02"), rc(RaceControlKind::GiveBackPlaces, 5.0));
        assert_eq!(
            run("2277.15s score.cpp    3999: Track Limits Illegal Pass 20 Time Penalty"),
            Some(Line::Rc(RaceControlKind::Penalty, 20.0, "Illegal Pass".into(), "timePenalty".into()))
        );
    }

    #[test]
    fn time_penalty_keeps_its_seconds() {
        assert_eq!(
            parse_line(r#"2277.15s score.cpp    1401: Local penalty et=316.2 3 20 0 0 "Illegal Pass""#),
            Some(event(316.2, PenaltyKind::TimePenalty, 20, "Illegal Pass"))
        );
    }
}