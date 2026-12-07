//! LMU's pit menu and HUD through the game's own local REST API (the one its UI uses), so the
//! overlay can show and change the pit stop while driving, and hide LMU's MFD.
//!
//! The menu is passed through as JSON: each entry has `"PMC Value"` (stable id), `name`,
//! `currentSetting` (index into `settings`) and `settings[].text` (already localised by the game).

use std::time::Duration;

use serde_json::Value;

const BASE: &str = "http://127.0.0.1:6397/rest";

/// "TIRES:" is not a setting of its own: the game derives it from the four wheels ("Mixed Tires"
/// when they differ), so changing it means changing these four.
const TIRES: i64 = 8;
const WHEELS: [i64; 4] = [13, 14, 15, 16];

fn client() -> Result<reqwest::Client, String> {
    // reqwest is built without a default TLS provider (see Cargo.toml); same guard as elsewhere.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        .timeout(Duration::from_millis(1500))
        .build()
        .map_err(|e| e.to_string())
}

pub(crate) async fn get_json(path: &str) -> Result<Value, String> {
    let resp = client()?
        .get(format!("{BASE}{path}"))
        .send()
        .await
        .map_err(|_| "LMU no responde (¿juego cerrado o fuera de sesión?)".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("LMU respondió HTTP {}", resp.status().as_u16()));
    }
    resp.json().await.map_err(|e| format!("Respuesta de LMU no válida: {e}"))
}

async fn post(path: &str, body: Option<String>) -> Result<(), String> {
    // Always with a body and its length: LMU's server waits ~5 s and answers 400 to a bodyless
    // POST without Content-Length (the toggle may or may not have happened by then).
    let body = body.unwrap_or_default();
    let req = client()?
        .post(format!("{BASE}{path}"))
        .header("Content-Type", "application/json")
        .header("Content-Length", body.len().to_string())
        .body(body);
    let resp = req.send().await.map_err(|_| "LMU no responde".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("LMU respondió HTTP {}", resp.status().as_u16()));
    }
    Ok(())
}

fn pmc(entry: &Value) -> Option<i64> {
    entry.get("PMC Value").and_then(Value::as_i64)
}

fn option_count(entry: &Value) -> usize {
    entry.get("settings").and_then(Value::as_array).map_or(0, Vec::len)
}

fn option_text(entry: &Value, index: usize) -> &str {
    entry
        .get("settings")
        .and_then(|s| s.get(index))
        .and_then(|s| s.get("text"))
        .and_then(Value::as_str)
        .unwrap_or("")
}

/// Options the player may pick: not "INVALID", and not the derived "Mixed Tires" summary.
fn selectable(entry: &Value, index: usize) -> bool {
    let text = option_text(entry, index).trim();
    !text.is_empty() && !text.eq_ignore_ascii_case("INVALID") && !(pmc(entry) == Some(TIRES) && text.eq_ignore_ascii_case("Mixed Tires"))
}

/// Applies `setting` to entry `pmc_value` in `menu`. Returns false if there is no such entry or
/// the option cannot be selected.
fn apply(menu: &mut Value, pmc_value: i64, setting: usize) -> bool {
    let Some(items) = menu.as_array_mut() else { return false };
    let Some(entry) = items.iter().find(|e| pmc(e) == Some(pmc_value)) else { return false };
    if setting >= option_count(entry) || !selectable(entry, setting) {
        return false;
    }
    let targets: Vec<i64> = if pmc_value == TIRES { WHEELS.to_vec() } else { vec![pmc_value] };
    let mut changed = false;
    for item in items.iter_mut() {
        if pmc(item).is_some_and(|v| targets.contains(&v)) && setting < option_count(item) {
            item["currentSetting"] = Value::from(setting as u64);
            changed = true;
        }
    }
    if pmc_value == TIRES {
        if let Some(t) = items.iter_mut().find(|e| pmc(e) == Some(TIRES)) {
            t["currentSetting"] = Value::from(setting as u64);
        }
    }
    changed
}

/// Next selectable option from `current` in direction `step` (+1/-1), not wrapping around.
fn step_from(entry: &Value, current: usize, step: i64) -> Option<usize> {
    let n = option_count(entry) as i64;
    let mut i = current as i64 + step;
    while (0..n).contains(&i) {
        if selectable(entry, i as usize) {
            return Some(i as usize);
        }
        i += step;
    }
    None
}

#[tauri::command]
pub async fn lmu_pit_menu() -> Result<Value, String> {
    get_json("/garage/PitMenu/receivePitMenu").await
}

/// Sets one pit menu entry to option `setting`, or moves it `step` options (+1/-1) from its
/// current value. Reads the live menu first so nothing else the player changed is overwritten.
/// Returns the menu as the game reports it afterwards.
#[tauri::command]
pub async fn lmu_pit_menu_set(pmc_value: i64, setting: Option<i64>, step: Option<i64>) -> Result<Value, String> {
    let mut menu = get_json("/garage/PitMenu/receivePitMenu").await?;
    let entry = menu
        .as_array()
        .and_then(|items| items.iter().find(|e| pmc(e) == Some(pmc_value)))
        .ok_or_else(|| format!("El menú de boxes no tiene la opción {pmc_value}"))?
        .clone();
    let current = entry.get("currentSetting").and_then(Value::as_u64).unwrap_or(0) as usize;
    let target = match (setting, step) {
        (Some(s), _) if s >= 0 => Some(s as usize),
        (_, Some(d)) if d != 0 => step_from(&entry, current, d.signum()),
        _ => None,
    };
    let Some(target) = target else {
        return Ok(menu); // already at the end of the list: nothing to do
    };
    if target == current && pmc_value != TIRES {
        return Ok(menu);
    }
    if !apply(&mut menu, pmc_value, target) {
        return Err("Esa opción no se puede elegir en este coche.".into());
    }
    post("/garage/PitMenu/loadPitMenu", Some(menu.to_string())).await?;
    get_json("/garage/PitMenu/receivePitMenu").await
}

/// Several changes in one write (voice "organise the stop"): `[[pmc, setting], ...]`.
#[tauri::command]
pub async fn lmu_pit_menu_apply(changes: Vec<(i64, i64)>) -> Result<Value, String> {
    let mut menu = get_json("/garage/PitMenu/receivePitMenu").await?;
    let mut rejected = Vec::new();
    for (pmc_value, setting) in changes {
        if setting < 0 || !apply(&mut menu, pmc_value, setting as usize) {
            rejected.push(pmc_value);
        }
    }
    post("/garage/PitMenu/loadPitMenu", Some(menu.to_string())).await?;
    let after = get_json("/garage/PitMenu/receivePitMenu").await?;
    if rejected.is_empty() {
        Ok(after)
    } else {
        Err(format!("Opciones no aplicables: {rejected:?}"))
    }
}

/// LMU's control assignments (`allControls.directInput.Input` maps each action to a device and
/// button id), to spot buttons both LMU and MDT act on.
#[tauri::command]
pub async fn lmu_controls() -> Result<Value, String> {
    get_json("/options/UIScreen/Controls").await
}

/// Time the game estimates for the stop as configured (seconds per item and `total`).
#[tauri::command]
pub async fn lmu_pitstop_estimate() -> Result<Value, String> {
    get_json("/strategy/pitstop-estimate").await
}

/// Shows or hides one of LMU's HUD components (`mfd`, `speedo`, `timing`, `trackMap`, `chat`).
/// The game only offers a toggle, so it reads the state first and toggles only when it differs.
#[tauri::command]
pub async fn lmu_hud_set(component: String, visible: bool) -> Result<bool, String> {
    if !component.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Componente no válido".into());
    }
    let hud = get_json("/hud").await?;
    let current = hud
        .get(&component)
        .and_then(Value::as_bool)
        .ok_or_else(|| format!("LMU no tiene el componente de HUD '{component}'"))?;
    if current != visible {
        post(&format!("/hud/toggle/{component}"), None).await?;
    }
    Ok(visible)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn menu() -> Value {
        let tyre = |pmc: i64| {
            json!({"PMC Value": pmc, "currentSetting": 0, "name": "T", "settings": [
                {"text": "Sin cambios"}, {"text": "Nuevo Medio "}, {"text": "Nuevo Duro "}, {"text": "INVALID"}, {"text": "Nuevo Mojado"}]})
        };
        json!([
            {"PMC Value": 6, "currentSetting": 100, "name": "VIRTUAL ENERGY:", "settings": (0..=100).map(|i| json!({"text": format!("{i}%")})).collect::<Vec<_>>()},
            {"PMC Value": 8, "currentSetting": 0, "name": "TIRES:", "settings": [
                {"text": "Sin cambios"}, {"text": "Nuevo Medio "}, {"text": "Nuevo Duro "}, {"text": "INVALID"}, {"text": "Nuevo Mojado"}, {"text": "Mixed Tires"}]},
            tyre(13), tyre(14), tyre(15), tyre(16),
        ])
    }

    fn setting(m: &Value, pmc_value: i64) -> u64 {
        m.as_array().unwrap().iter().find(|e| pmc(e) == Some(pmc_value)).unwrap()["currentSetting"].as_u64().unwrap()
    }

    #[test]
    fn tires_sets_all_four_wheels() {
        let mut m = menu();
        assert!(apply(&mut m, TIRES, 2));
        for w in WHEELS {
            assert_eq!(setting(&m, w), 2);
        }
        assert_eq!(setting(&m, TIRES), 2);
    }

    #[test]
    fn invalid_and_mixed_are_skipped() {
        let m = menu();
        let tires = m.as_array().unwrap().iter().find(|e| pmc(e) == Some(TIRES)).unwrap();
        assert_eq!(step_from(tires, 2, 1), Some(4)); // over INVALID
        assert_eq!(step_from(tires, 4, 1), None); // Mixed Tires is not selectable
        let mut m2 = menu();
        assert!(!apply(&mut m2, TIRES, 3));
        assert!(!apply(&mut m2, TIRES, 5));
    }

    /// Against a running LMU session (practice): `cargo test --lib lmu_pit -- --ignored`.
    /// Moves Virtual Energy one step and back, and hides and shows the MFD; leaves both as found.
    #[test]
    #[ignore]
    fn live_lmu_round_trip() {
        tauri::async_runtime::block_on(async {
            let before = lmu_pit_menu().await.expect("menu");
            let ve = |m: &Value| setting(m, 6);
            let start = ve(&before);
            let down = lmu_pit_menu_set(6, None, Some(-1)).await.expect("step down");
            assert_eq!(ve(&down), start.saturating_sub(1));
            let back = lmu_pit_menu_set(6, Some(start as i64), None).await.expect("restore");
            assert_eq!(ve(&back), start);

            let t = std::time::Instant::now();
            assert_eq!(lmu_hud_set("mfd".into(), false).await, Ok(false));
            assert_eq!(get_json("/hud").await.unwrap()["mfd"], Value::Bool(false));
            assert_eq!(lmu_hud_set("mfd".into(), true).await, Ok(true));
            assert_eq!(get_json("/hud").await.unwrap()["mfd"], Value::Bool(true));
            assert!(t.elapsed() < Duration::from_secs(2), "HUD toggles took {:?}", t.elapsed());
        });
    }

    /// Against a running LMU session (practice): applies a voice plan ("60 de energía, cuatro
    /// ruedas de medio y cambia frenos") in one write, checks it, and puts the original menu back.
    #[test]
    #[ignore]
    fn live_voice_plan_round_trip() {
        tauri::async_runtime::block_on(async {
            let before = lmu_pit_menu().await.expect("menu");
            let after = lmu_pit_menu_apply(vec![(6, 60), (TIRES, 1), (35, 1)]).await.expect("apply");
            assert_eq!(setting(&after, 6), 60);
            for w in WHEELS {
                assert_eq!(setting(&after, w), 1);
            }
            assert_eq!(setting(&after, 35), 1);

            post("/garage/PitMenu/loadPitMenu", Some(before.to_string())).await.expect("restore");
            let restored = lmu_pit_menu().await.expect("menu");
            for id in [6, TIRES, 35, 13, 14, 15, 16] {
                assert_eq!(setting(&restored, id), setting(&before, id), "entry {id} not restored");
            }
        });
    }

    /// Does writing a garage value (`POST /garage/VM_TRACTIONCONTROLMAP`) change the car on track?
    /// Compares the live TC in shared memory before and after, then restores the garage value.
    #[test]
    #[ignore]
    fn live_garage_value_reaches_car() {
        use crate::lmu::{layout, shm::LmuSharedMemory};
        let live = || {
            let mem = LmuSharedMemory::open().expect("LMU shared memory");
            let mut buf = vec![0u8; layout::TOTAL_SIZE];
            assert!(mem.copy_into(&mut buf));
            let p = crate::lmu::parse(&buf, None).player.expect("player on track");
            (p.tc, p.motor_map, p.migration)
        };
        tauri::async_runtime::block_on(async {
            let ov = get_json("/garage/UIScreen/CarSetupOverview").await.unwrap();
            let garage = ov["carSetup"]["garageValues"]["VM_TRACTIONCONTROLMAP"]["value"].as_i64().unwrap();
            let before = live();
            println!("garaje TC {garage} · en pista (tc, motor, migración) {before:?}");
            let target = if garage > 0 { garage - 1 } else { garage + 1 };
            post("/garage/VM_TRACTIONCONTROLMAP", Some(format!("{{\"value\":{target}}}"))).await.unwrap();
            tokio::time::sleep(Duration::from_millis(500)).await;
            let ov2 = get_json("/garage/UIScreen/CarSetupOverview").await.unwrap();
            println!(
                "tras escribir {target}: garaje {} · en pista {:?}",
                ov2["carSetup"]["garageValues"]["VM_TRACTIONCONTROLMAP"]["stringValue"],
                live()
            );
            post("/garage/VM_TRACTIONCONTROLMAP", Some(format!("{{\"value\":{garage}}}"))).await.unwrap();
            tokio::time::sleep(Duration::from_millis(300)).await;
            let ov3 = get_json("/garage/UIScreen/CarSetupOverview").await.unwrap();
            println!("restaurado: garaje {} · en pista {:?}", ov3["carSetup"]["garageValues"]["VM_TRACTIONCONTROLMAP"]["value"], live());
        });
    }

    #[test]
    fn steps_stop_at_the_ends() {
        let m = menu();
        let ve = m.as_array().unwrap().iter().find(|e| pmc(e) == Some(6)).unwrap();
        assert_eq!(step_from(ve, 100, 1), None);
        assert_eq!(step_from(ve, 100, -1), Some(99));
        assert_eq!(step_from(ve, 0, -1), None);
    }
}
