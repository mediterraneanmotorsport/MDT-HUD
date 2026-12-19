//! Flags from LMU's REST API, next to the shared memory. In a practice with a local yellow the
//! shared memory showed one sector ([1,11,11]) and kept it, while `/rest/watch/sessionInfo` said
//! YELLOW in all three and the game showed the flag: the API is the one to trust, so both are
//! combined (a sector is yellow if either says so). The player's blue flag comes from the
//! standings (`flag`: "BLUE"). Polled twice a second, away from the telemetry loop, like damage.rs.

use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::engine::Shared;
use crate::model::{Snapshot, Source};

const SESSION_URL: &str = "http://127.0.0.1:6397/rest/watch/sessionInfo";
const STANDINGS_URL: &str = "http://127.0.0.1:6397/rest/watch/standings";
const MAX_AGE: Duration = Duration::from_secs(2);

pub struct Reading {
    received: Instant,
    /// Yellow per sector in track order S1, S2, S3.
    sector_yellow: [bool; 3],
    player_blue: bool,
}

impl Reading {
    pub fn apply(&self, s: &mut Snapshot) {
        if s.source != Source::Lmu || !s.connected || self.received.elapsed() >= MAX_AGE {
            return;
        }
        for (have, rest) in s.session.sector_yellow.iter_mut().zip(self.sector_yellow) {
            *have = *have || rest;
        }
        if self.player_blue {
            if let Some(me) = s.vehicles.iter_mut().find(|v| v.is_player) {
                me.flag = 6;
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionInfo {
    #[serde(default)]
    sector_flag: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Standing {
    #[serde(default)]
    player: bool,
    #[serde(default)]
    flag: String,
}

/// The API's `sectorFlag` is the game's array as is: index 0 is S3, then S1, S2 (as in the shared
/// memory, see lmu::sector_yellow).
fn sectors(info: &SessionInfo) -> [bool; 3] {
    let yellow = |i: usize| info.sector_flag.get(i).is_some_and(|f| f.eq_ignore_ascii_case("YELLOW"));
    [yellow(1), yellow(2), yellow(0)]
}

fn player_blue(standings: &[Standing]) -> bool {
    standings.iter().any(|v| v.player && v.flag.eq_ignore_ascii_case("BLUE"))
}

pub fn spawn(shared: Arc<Shared>) {
    thread::Builder::new()
        .name("rest-flags".into())
        .spawn(move || {
            if rustls::crypto::CryptoProvider::get_default().is_none() {
                let _ = rustls::crypto::ring::default_provider().install_default();
            }
            // Loopback only. Do not follow redirects or use system proxies.
            let Ok(client) = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_millis(750))
                .build()
            else {
                return;
            };
            let get = |url: &str| {
                tauri::async_runtime::block_on(async { client.get(url).send().await.ok()?.error_for_status().ok()?.text().await.ok() })
            };
            loop {
                let live = shared.latest.read().ok().is_some_and(|s| s.source == Source::Lmu && s.connected);
                let reading = if live {
                    get(SESSION_URL).and_then(|text| serde_json::from_str::<SessionInfo>(&text).ok()).map(|info| Reading {
                        received: Instant::now(),
                        sector_yellow: sectors(&info),
                        player_blue: get(STANDINGS_URL)
                            .and_then(|t| serde_json::from_str::<Vec<Standing>>(&t).ok())
                            .is_some_and(|s| player_blue(&s)),
                    })
                } else {
                    None
                };
                if let Ok(mut slot) = shared.rest_flags.write() {
                    *slot = reading;
                }
                thread::sleep(Duration::from_millis(500));
            }
        })
        .expect("spawn rest flags reader");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_sector_yellows_in_track_order() {
        let info: SessionInfo = serde_json::from_str(r#"{"sectorFlag":["YELLOW","UNKNOWN","UNKNOWN"],"yellowFlagState":"NONE"}"#).unwrap();
        assert_eq!(sectors(&info), [false, false, true]);
        let all: SessionInfo = serde_json::from_str(r#"{"sectorFlag":["YELLOW","YELLOW","YELLOW"]}"#).unwrap();
        assert_eq!(sectors(&all), [true, true, true]);
        let none: SessionInfo = serde_json::from_str("{}").unwrap();
        assert_eq!(sectors(&none), [false, false, false]);
    }

    #[test]
    fn blue_only_for_the_player() {
        let s: Vec<Standing> = serde_json::from_str(r#"[{"player":false,"flag":"BLUE"},{"player":true,"flag":"GREEN"}]"#).unwrap();
        assert!(!player_blue(&s));
        let s: Vec<Standing> = serde_json::from_str(r#"[{"player":true,"flag":"BLUE"}]"#).unwrap();
        assert!(player_blue(&s));
    }
}
