use std::sync::atomic::Ordering;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::db::{Filters, LapRecord, LapTrace, PersonalBest, SessionSummary, TrackMap, UploadState};
use crate::engine::PreviewSim;
use crate::model::Snapshot;
use crate::online::{BoardSummary, Leaderboard, LeaderboardQuery, Me};
use crate::schedule::Schedule;
use crate::AppState;

pub type CmdResult<T> = Result<T, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    demo: bool,
    edit_mode: bool,
    overlay_visible: bool,
    game_focused: bool,
    data_dir: String,
    experimental_linux: bool,
}

#[tauri::command]
pub fn get_snapshot(state: State<AppState>) -> Snapshot {
    state.shared.latest.read().map(|s| s.clone()).unwrap_or_default()
}

#[tauri::command]
pub fn get_status(state: State<AppState>) -> Status {
    Status {
        demo: state.shared.demo.load(Ordering::Acquire),
        edit_mode: state.edit_mode.load(Ordering::Acquire),
        overlay_visible: state.overlay_visible.load(Ordering::Acquire),
        game_focused: state.shared.game_focused.load(Ordering::Acquire),
        data_dir: state.data_dir.display().to_string(),
        experimental_linux: cfg!(target_os = "linux"),
    }
}

#[derive(serde::Serialize)]
pub struct LatestRelease {
    version: String,
    notes: String,
}

/// Latest published GitHub release. Used where the app cannot update itself
/// (Linux package managers) to tell the user a newer version exists.
#[tauri::command]
pub async fn latest_release() -> Result<LatestRelease, String> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder()
        .user_agent(concat!("MDT-HUD/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let text = client
        .get("https://api.github.com/repos/mediterraneanmotorsport/MDT-HUD/releases/latest")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Could not reach GitHub: {e}"))?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let version = json["tag_name"]
        .as_str()
        .map(|t| t.trim_start_matches('v').to_owned())
        .filter(|v| !v.is_empty())
        .ok_or("The latest release has no version")?;
    Ok(LatestRelease { version, notes: json["body"].as_str().unwrap_or_default().to_owned() })
}

/// Layout and widget settings. The frontend owns the schema; the backend
/// persists it as opaque JSON.
#[tauri::command]
pub fn get_config(state: State<AppState>) -> Value {
    std::fs::read_to_string(&state.config_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null)
}

#[tauri::command]
pub fn save_config(app: AppHandle, state: State<AppState>, config: Value) -> CmdResult<()> {
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    std::fs::write(&state.config_path, text).map_err(|e| e.to_string())?;
    if let Ok(mut st) = state.mobile.lock() {
        st.app_config = Some(config.clone());
        if let Ok(meta) = std::fs::metadata(&state.config_path) {
            st.app_config_mtime = meta.modified().ok();
        }
        if let Some(t) = config.pointer("/general/theme").and_then(Value::as_str) {
            if t != "custom" {
                st.mobile_theme = Some(t.to_string());
            }
        }
        st.config_seq += 1;
    }
    if let Some(hz) = config.pointer("/general/updateHz").and_then(Value::as_u64) {
        state.shared.emit_hz.store(hz as u32, Ordering::Relaxed);
    }
    {
        let mut updated_sc = false;
        let mut next_sc = state
            .configured_shortcuts
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        if let Some(sc_val) = config.pointer("/general/shortcuts") {
            if let Ok(mut parsed_sc) = serde_json::from_value::<crate::AppShortcuts>(sc_val.clone()) {
                parsed_sc.fx_toggle = next_sc.fx_toggle.clone();
                next_sc = parsed_sc;
                updated_sc = true;
            }
        }
        if let Some(tk) = config
            .pointer("/general/onboardFx/toggleKey")
            .and_then(Value::as_str)
            .map(|s| s.trim())
        {
            let desired = if tk.is_empty() { "F9" } else { tk };
            if next_sc.fx_toggle != desired {
                next_sc.fx_toggle = desired.to_string();
                updated_sc = true;
            }
        }
        if updated_sc {
            if let Ok(mut lock) = state.configured_shortcuts.lock() {
                *lock = next_sc.clone();
            }
            crate::update_global_shortcuts(&app, &next_sc);
        }
    }
    let monitor = config.pointer("/general/monitor").and_then(Value::as_str).unwrap_or_default();
    let moved = *state.overlay_monitor.lock().unwrap_or_else(|e| e.into_inner()) != monitor;
    if moved {
        crate::place_overlay(&app, monitor).map_err(|e| e.to_string())?;
    }
    if state.overlay_visible.load(Ordering::Acquire) {
        if let Some(overlay) = app.get_webview_window("overlay") {
            let _ = overlay.show();
            let _ = overlay.set_always_on_top(true);
        }
    }
    app.emit("config-changed", &config).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_mobile_network_info() -> crate::mobile_server::MobileNetworkInfo {
    crate::mobile_server::get_network_info()
}

#[tauri::command]
pub fn open_mobile_firewall() -> CmdResult<bool> {
    crate::mobile_server::open_firewall_port()
}

pub fn apply_edit_mode(app: &AppHandle, enabled: bool) {
    let state = app.state::<AppState>();
    state.edit_mode.store(enabled, Ordering::Release);
    if let Some(overlay) = app.get_webview_window("overlay") {
        let broadcast = state.shared.broadcast_mode.load(Ordering::Acquire);
        let fx_ed = state.fx_editor_mode.load(Ordering::Acquire);
        let quick = state.quick_menu_mode.load(Ordering::Acquire);
        let _ = overlay.set_ignore_cursor_events(!enabled && !fx_ed && !quick && !broadcast);
        let mon = state.overlay_monitor.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if mon == "__all__" {
            // Span across all monitors ONLY if the user explicitly configured "__all__"
            if let Some((pos, size)) = crate::get_all_monitors_bounds(app) {
                let _ = overlay.set_position(pos);
                let _ = overlay.set_size(size);
            }
        } else {
            // Stay strictly on the chosen monitor (Primary); NEVER hijack or block other displays!
            let _ = crate::place_overlay(app, &mon);
        }
        if enabled {
            let _ = overlay.show();
            let _ = overlay.set_focus();
        }
    }
    let _ = app.emit("edit-mode", enabled);
}

pub fn apply_fx_editor_mode(app: &AppHandle, enabled: bool) {
    let state = app.state::<AppState>();
    state.fx_editor_mode.store(enabled, Ordering::Release);
    if let Some(overlay) = app.get_webview_window("overlay") {
        let broadcast = state.shared.broadcast_mode.load(Ordering::Acquire);
        let edit = state.edit_mode.load(Ordering::Acquire);
        let quick = state.quick_menu_mode.load(Ordering::Acquire);
        let _ = overlay.set_ignore_cursor_events(!enabled && !edit && !quick && !broadcast);
        if enabled {
            let _ = overlay.show();
            let _ = overlay.set_focus();
        }
    }
    let _ = app.emit("fx-editor-mode", enabled);
}

/// Opens or closes the in-game quick settings menu: the overlay takes clicks and keys while it is open.
pub fn apply_quick_menu_mode(app: &AppHandle, enabled: bool) {
    let state = app.state::<AppState>();
    state.quick_menu_mode.store(enabled, Ordering::Release);
    if let Some(overlay) = app.get_webview_window("overlay") {
        let broadcast = state.shared.broadcast_mode.load(Ordering::Acquire);
        let edit = state.edit_mode.load(Ordering::Acquire);
        let fx_ed = state.fx_editor_mode.load(Ordering::Acquire);
        let _ = overlay.set_ignore_cursor_events(!enabled && !edit && !fx_ed && !broadcast);
        if enabled {
            let _ = overlay.show();
            let _ = overlay.set_focus();
        }
    }
    let _ = app.emit("quick-menu-mode", enabled);
}

#[tauri::command]
pub fn set_quick_menu_mode(app: AppHandle, enabled: bool) {
    apply_quick_menu_mode(&app, enabled);
}

#[tauri::command]
pub fn set_fx_editor_mode(app: AppHandle, enabled: bool) {
    apply_fx_editor_mode(&app, enabled);
}

pub fn apply_overlay_visible(app: &AppHandle, visible: bool) {
    let state = app.state::<AppState>();
    state.overlay_visible.store(visible, Ordering::Release);
    if let Some(overlay) = app.get_webview_window("overlay") {
        let _ = if visible { overlay.show() } else { overlay.hide() };
    }
    let _ = app.emit("overlay-visible", visible);
}

#[tauri::command]
pub fn set_edit_mode(app: AppHandle, enabled: bool) {
    apply_edit_mode(&app, enabled);
}

#[tauri::command]
pub fn set_overlay_visible(app: AppHandle, visible: bool) {
    apply_overlay_visible(&app, visible);
}

#[tauri::command]
pub fn set_demo_mode(app: AppHandle, state: State<AppState>, enabled: bool) {
    state.shared.demo.store(enabled, Ordering::Release);
    let _ = app.emit("demo-mode", enabled);
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    /// Id stored in `general.monitor`.
    name: String,
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    primary: bool,
    scale_factor: f64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OverlayLayoutInfo {
    pub is_multi_monitor: bool,
    pub primary_offset_x: i32,
    pub primary_offset_y: i32,
    pub primary_width: u32,
    pub primary_height: u32,
    pub bounds_x: i32,
    pub bounds_y: i32,
    pub bounds_width: u32,
    pub bounds_height: u32,
    pub scale_factor: f64,
}

/// Connected monitors the overlay can be placed on.
#[tauri::command]
pub fn list_monitors(app: AppHandle) -> CmdResult<Vec<MonitorInfo>> {
    let primary = app.primary_monitor().map_err(|e| e.to_string())?.and_then(|m| m.name().cloned());
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    Ok(monitors
        .into_iter()
        .filter_map(|m| {
            let name = m.name()?.clone();
            Some(MonitorInfo {
                primary: primary.as_ref() == Some(&name),
                width: m.size().width,
                height: m.size().height,
                x: m.position().x,
                y: m.position().y,
                scale_factor: m.scale_factor(),
                name,
            })
        })
        .collect())
}

#[tauri::command]
pub fn get_overlay_layout(app: AppHandle, state: State<'_, AppState>) -> CmdResult<OverlayLayoutInfo> {
    let mon = state.overlay_monitor.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let is_multi = mon == "__all__";
    let window = app.get_webview_window("overlay");
    let scale_factor = window.as_ref().and_then(|w| w.scale_factor().ok()).unwrap_or(1.0);

    let primary = app.primary_monitor().ok().flatten();
    let (p_x, p_y, p_w, p_h) = primary
        .map(|m| (m.position().x, m.position().y, m.size().width, m.size().height))
        .unwrap_or((0, 0, 1920, 1080));

    if is_multi {
        if let Some((pos, size)) = crate::get_all_monitors_bounds(&app) {
            let offset_x = p_x - pos.x;
            let offset_y = p_y - pos.y;
            return Ok(OverlayLayoutInfo {
                is_multi_monitor: true,
                primary_offset_x: offset_x,
                primary_offset_y: offset_y,
                primary_width: p_w,
                primary_height: p_h,
                bounds_x: pos.x,
                bounds_y: pos.y,
                bounds_width: size.width,
                bounds_height: size.height,
                scale_factor,
            });
        }
    }

    Ok(OverlayLayoutInfo {
        is_multi_monitor: false,
        primary_offset_x: 0,
        primary_offset_y: 0,
        primary_width: p_w,
        primary_height: p_h,
        bounds_x: p_x,
        bounds_y: p_y,
        bounds_width: p_w,
        bounds_height: p_h,
        scale_factor,
    })
}

/// Next frame of the companion's preview-only demo data (see `PreviewSim`).
#[tauri::command]
pub async fn get_preview_snapshot(state: State<'_, AppState>) -> CmdResult<Snapshot> {
    let mut preview = state.preview.lock().unwrap_or_else(|e| e.into_inner());
    Ok(preview.get_or_insert_with(|| PreviewSim::new(state.db.clone())).next())
}

#[tauri::command]
pub fn list_sessions(
    state: State<AppState>,
    track: Option<String>,
    car: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> CmdResult<Vec<SessionSummary>> {
    state.db.list_sessions(track.as_deref(), car.as_deref(), limit.unwrap_or(100), offset.unwrap_or(0))
}

#[tauri::command]
pub fn list_laps(state: State<AppState>, session_id: i64) -> CmdResult<Vec<LapRecord>> {
    state.db.list_laps(session_id)
}

#[tauri::command]
pub fn list_track_laps(
    state: State<AppState>,
    track: String,
    car: Option<String>,
    valid_only: Option<bool>,
    limit: Option<i64>,
) -> CmdResult<Vec<LapRecord>> {
    state.db.list_track_laps(&track, car.as_deref(), valid_only.unwrap_or(false), limit.unwrap_or(200))
}

#[tauri::command]
pub fn get_lap_trace(state: State<AppState>, lap_id: i64) -> CmdResult<LapTrace> {
    state.db.lap_trace(lap_id)
}

#[tauri::command]
pub fn personal_bests(state: State<AppState>) -> CmdResult<Vec<PersonalBest>> {
    state.db.personal_bests()
}

#[tauri::command]
pub fn get_filters(state: State<AppState>) -> CmdResult<Filters> {
    state.db.filters()
}

#[tauri::command]
pub fn get_track_map(state: State<AppState>, track: String) -> CmdResult<Option<TrackMap>> {
    state.db.track_map(&track)
}

#[tauri::command]
pub fn delete_lap(state: State<AppState>, lap_id: i64) -> CmdResult<()> {
    state.db.delete_lap(lap_id)?;
    state.shared.reload_reference.store(true, Ordering::Release);
    Ok(())
}

#[tauri::command]
pub fn delete_session(state: State<AppState>, session_id: i64) -> CmdResult<()> {
    state.db.delete_session(session_id)?;
    state.shared.reload_reference.store(true, Ordering::Release);
    Ok(())
}

#[tauri::command]
pub async fn daily_races(state: State<'_, AppState>, force: bool) -> CmdResult<Schedule> {
    crate::schedule::daily_races(&state.data_dir, force).await
}

#[tauri::command]
pub async fn online_register(state: State<'_, AppState>, display_name: Option<String>) -> CmdResult<Me> {
    crate::online::register(&state.data_dir, display_name).await
}

#[tauri::command]
pub async fn online_me(state: State<'_, AppState>) -> CmdResult<Me> {
    crate::online::me(&state.data_dir).await
}

#[tauri::command]
pub async fn online_set_display_name(state: State<'_, AppState>, display_name: Option<String>) -> CmdResult<Me> {
    crate::online::set_display_name(&state.data_dir, display_name).await
}

#[tauri::command]
pub async fn online_delete_data(app: AppHandle, state: State<'_, AppState>) -> CmdResult<()> {
    crate::online::delete_data(&state.data_dir).await?;
    state.db.clear_uploads()?;
    let _ = app.emit("lap-uploads-changed", ());
    Ok(())
}

/// Queues laps for the online rankings. Returns how many qualified.
#[tauri::command]
pub fn upload_laps(app: AppHandle, state: State<AppState>, lap_ids: Vec<i64>) -> CmdResult<usize> {
    let settings = crate::online::require_enabled(&state.config_path)?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let queued = state.db.enqueue_uploads(&lap_ids, settings.anonymous, now)?;
    if queued > 0 {
        state.uploads.notify_one();
        let _ = app.emit("lap-uploads-changed", ());
    }
    Ok(queued)
}

#[tauri::command]
pub fn lap_upload_states(state: State<AppState>) -> CmdResult<Vec<UploadState>> {
    state.db.upload_states()
}

/// Removes a lap from the online rankings (and forgets a queued upload).
#[tauri::command]
pub async fn remove_lap_upload(app: AppHandle, state: State<'_, AppState>, lap_id: i64) -> CmdResult<()> {
    if let Some(remote_id) = state.db.upload_remote_id(lap_id)? {
        crate::online::delete_lap(&state.data_dir, &remote_id).await?;
    }
    state.db.remove_upload(lap_id)?;
    let _ = app.emit("lap-uploads-changed", lap_id);
    Ok(())
}

#[tauri::command]
pub async fn leaderboard(state: State<'_, AppState>, query: LeaderboardQuery) -> CmdResult<Leaderboard> {
    crate::online::require_enabled(&state.config_path)?;
    crate::online::leaderboard(&query).await
}

#[tauri::command]
pub async fn leaderboard_boards(state: State<'_, AppState>) -> CmdResult<Vec<BoardSummary>> {
    crate::online::require_enabled(&state.config_path)?;
    crate::online::boards().await
}

/// Telemetry of a ranked lap from the online leaderboards.
#[tauri::command]
pub async fn ranked_lap_trace(state: State<'_, AppState>, remote_id: String) -> CmdResult<LapTrace> {
    crate::online::require_enabled(&state.config_path)?;
    crate::online::ranked_lap_trace(&remote_id).await
}

use std::path::{Path, PathBuf};

fn copy_dir_recursive(src: &Path, dst: &Path) {
    if !src.exists() || !src.is_dir() {
        return;
    }
    let _ = std::fs::create_dir_all(dst);
    if let Ok(entries) = std::fs::read_dir(src) {
        for entry in entries.flatten() {
            let path = entry.path();
            let dest = dst.join(entry.file_name());
            if path.is_dir() {
                copy_dir_recursive(&path, &dest);
            } else if path.is_file() {
                let should_copy = match std::fs::metadata(&dest) {
                    Ok(dm) => {
                        if let Ok(sm) = std::fs::metadata(&path) {
                            sm.len() != dm.len()
                        } else {
                            false
                        }
                    }
                    Err(_) => true,
                };
                if should_copy {
                    let _ = std::fs::copy(&path, &dest);
                }
            }
        }
    }
}

/// Copies new/modified files and removes orphan files from dst that no longer exist in src.
pub fn sync_dir_recursive(src: &Path, dst: &Path) {
    if !src.exists() {
        return;
    }
    copy_dir_recursive(src, dst);

    if let Ok(entries) = std::fs::read_dir(dst) {
        for entry in entries.flatten() {
            let dest_path = entry.path();
            let src_path = src.join(entry.file_name());
            if !src_path.exists() {
                if dest_path.is_file() {
                    let _ = std::fs::remove_file(&dest_path);
                } else if dest_path.is_dir() {
                    let _ = std::fs::remove_dir_all(&dest_path);
                }
            } else if dest_path.is_dir() && src_path.is_dir() {
                sync_dir_recursive(&src_path, &dest_path);
            }
        }
    }
}

/// Recursively deletes any legacy audio file named Audio*.wav or starting with "audio"
pub fn purge_legacy_audio_files(dir: &Path) {
    if !dir.exists() {
        return;
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                purge_legacy_audio_files(&path);
            } else if path.is_file() {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if name.starts_with("audio") && (name.ends_with(".wav") || name.ends_with(".mp3") || name.ends_with(".ogg")) {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }
}

pub fn ensure_spotter_profiles(data_dir: &Path) {
    let spotter_dir = data_dir.join("Perfil");
    let _ = std::fs::create_dir_all(&spotter_dir);

    // Clean up any legacy Audio*.wav in the user's Perfil folder
    purge_legacy_audio_files(&spotter_dir);

    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|p| p.to_path_buf()));
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(ref ed) = exe_dir {
        // Tauri v2 NSIS bundle resource structures
        candidates.push(ed.join("resources").join("_up_").join("public").join("Perfil"));
        candidates.push(ed.join("resources").join("_up_").join("Perfil"));
        candidates.push(ed.join("resources").join("public").join("Perfil"));
        candidates.push(ed.join("resources").join("Perfil"));
        candidates.push(ed.join("_up_").join("public").join("Perfil"));
        candidates.push(ed.join("_up_").join("Perfil"));
        candidates.push(ed.join("public").join("Perfil"));
        candidates.push(ed.join("Perfil"));
    }
    // Development and local paths
    candidates.push(PathBuf::from("public/Perfil"));
    candidates.push(PathBuf::from("../public/Perfil"));
    candidates.push(PathBuf::from("Perfil"));
    candidates.push(PathBuf::from("../Perfil"));

    // Also check parent AppData (for dev builds to inherit from main AppData)
    if let Some(parent) = data_dir.parent() {
        candidates.push(parent.join("Perfil"));
    }

    for src in candidates {
        if src.is_dir() && (src.join("Sara").is_dir() || src.join("Antonio").is_dir()) {
            for built_in in ["Sara", "Antonio"] {
                let src_prof = src.join(built_in);
                let dst_prof = spotter_dir.join(built_in);
                if src_prof.is_dir() {
                    sync_dir_recursive(&src_prof, &dst_prof);
                }
            }
            copy_dir_recursive(&src, &spotter_dir);
            break;
        }
    }

    let readme_path = spotter_dir.join("LEEME_VOCES_SPOTTER.txt");
    if !readme_path.exists() {
        let _ = std::fs::write(
            readme_path,
            "MDT-HUD · Perfiles de Voz para Spotter e Ingeniero de Pista\n\nAquí puedes añadir nuevos perfiles de voz o sustituir audios .wav.\nCrea una subcarpeta con el nombre de la voz (ej: Perfil/MiVoz/) y dentro subcarpetas de eventos (ej: yellow_flag, blue_flag, pit_limiter, low_fuel, box_this_lap, tc_up, etc.) con archivos 1.wav, 2.wav..."
        );
    }

    // Ensure Sound folder (Spotter alert and Batalla) is available in data_dir
    let sound_dir = data_dir.join("Sound");
    let _ = std::fs::create_dir_all(&sound_dir);
    let mut sound_candidates: Vec<PathBuf> = Vec::new();
    if let Some(ref ed) = exe_dir {
        sound_candidates.push(ed.join("resources").join("_up_").join("public").join("Sound"));
        sound_candidates.push(ed.join("resources").join("_up_").join("Sound"));
        sound_candidates.push(ed.join("resources").join("public").join("Sound"));
        sound_candidates.push(ed.join("resources").join("Sound"));
        sound_candidates.push(ed.join("_up_").join("public").join("Sound"));
        sound_candidates.push(ed.join("_up_").join("Sound"));
        sound_candidates.push(ed.join("public").join("Sound"));
        sound_candidates.push(ed.join("Sound"));
    }
    sound_candidates.push(PathBuf::from("public/Sound"));
    sound_candidates.push(PathBuf::from("../public/Sound"));
    sound_candidates.push(PathBuf::from("Sound"));
    sound_candidates.push(PathBuf::from("../Sound"));
    if let Some(parent) = data_dir.parent() {
        sound_candidates.push(parent.join("Sound"));
    }
    for src in sound_candidates {
        if src.is_dir() && (src.join("Batalla").is_dir() || src.join("Spotter alert").is_dir()) {
            copy_dir_recursive(&src, &sound_dir);
            break;
        }
    }

    // Voices (Piper .onnx) and the depth model the installer ships: the app reads them from the data
    // folder, next to what the user installs or adds there. Only missing files are copied, so the
    // user's own files are never replaced. In the background: the depth model is ~100 MB.
    if let Some(ed) = exe_dir {
        let data_dir = data_dir.to_path_buf();
        std::thread::spawn(move || {
            for name in ["VocesONNX", "AiDepth"] {
                for src in [ed.join("_up_").join(name), ed.join("resources").join("_up_").join(name)] {
                    if src.is_dir() {
                        copy_missing_files(&src, &data_dir.join(name));
                        break;
                    }
                }
            }
        });
    }
}

/// Copies the files of `src` that `dst` does not have yet (through a temp name, so a half-copied
/// file is never left under the real name).
fn copy_missing_files(src: &Path, dst: &Path) {
    let Ok(entries) = std::fs::read_dir(src) else { return };
    let _ = std::fs::create_dir_all(dst);
    for entry in entries.flatten() {
        let path = entry.path();
        let dest = dst.join(entry.file_name());
        if path.is_dir() {
            copy_missing_files(&path, &dest);
        } else if path.is_file() && !dest.exists() {
            let tmp = dest.with_extension("mdt-copy");
            if std::fs::copy(&path, &tmp).is_ok() {
                let _ = std::fs::rename(&tmp, &dest);
            } else {
                let _ = std::fs::remove_file(&tmp);
            }
        }
    }
}

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push_str("%20"),
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

pub fn scan_spotter_manifest(spotter_dir: &Path) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    if let Ok(entries) = std::fs::read_dir(spotter_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let profile_name = entry.file_name().to_string_lossy().to_string();
            let mut events_map = serde_json::Map::new();

            if let Ok(ev_entries) = std::fs::read_dir(&path) {
                for ev_entry in ev_entries.flatten() {
                    let ev_path = ev_entry.path();
                    if !ev_path.is_dir() {
                        continue;
                    }
                    let event_name = ev_entry.file_name().to_string_lossy().to_string();
                    let mut file_urls = Vec::new();

                    if let Ok(files) = std::fs::read_dir(&ev_path) {
                        for f in files.flatten() {
                            let fp = f.path();
                            if fp.is_file() {
                                let fname = f.file_name().to_string_lossy().to_string();
                                let fname_lower = fname.to_lowercase();
                                if fname_lower.starts_with("audio") {
                                    let _ = std::fs::remove_file(&fp);
                                    continue;
                                }
                                if fname_lower.ends_with(".wav") || fname_lower.ends_with(".mp3") || fname_lower.ends_with(".ogg") {
                                    let url = format!(
                                        "/Perfil/{}/{}/{}",
                                        percent_encode(&profile_name),
                                        percent_encode(&event_name),
                                        percent_encode(&fname)
                                    );
                                    file_urls.push(serde_json::Value::String(url));
                                }
                            }
                        }
                    }
                    let norm = event_name.to_lowercase().trim().to_string();
                    events_map.insert(event_name.clone(), serde_json::Value::Array(file_urls.clone()));
                    if norm != event_name {
                        events_map.insert(norm, serde_json::Value::Array(file_urls));
                    }
                }
            }
            map.insert(profile_name, serde_json::Value::Object(events_map));
        }
    }
    serde_json::Value::Object(map)
}

/// Sends HTTP PUT /rest/watch/focus/{slot_id} to LMU's local REST server at 127.0.0.1:6397.
/// Uses a direct, synchronous TCP connection with explicit Content-Length: 0 and timeout to avoid CORS,
/// chunked transfer issues, and async runtime dependencies.
pub fn lmu_rest_focus(slot_id: i64) -> bool {
    use std::io::{Read, Write};
    use std::net::{TcpStream, ToSocketAddrs};
    use std::time::Duration;

    let targets = ["127.0.0.1:6397", "localhost:6397"];
    for target in targets {
        if let Ok(addrs) = target.to_socket_addrs() {
            for addr in addrs {
                if let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(800)) {
                    let _ = stream.set_read_timeout(Some(Duration::from_millis(1500)));
                    let _ = stream.set_write_timeout(Some(Duration::from_millis(1000)));

                    let http_request = format!(
                        "PUT /rest/watch/focus/{slot_id} HTTP/1.1\r\n\
                         Host: {target}\r\n\
                         User-Agent: MDT-HUD/1.0.4\r\n\
                         Accept: application/json\r\n\
                         Content-Length: 0\r\n\
                         Connection: close\r\n\
                         \r\n"
                    );

                    if stream.write_all(http_request.as_bytes()).is_ok() {
                        let mut resp_buf = [0u8; 1024];
                        if let Ok(n) = stream.read(&mut resp_buf) {
                            let resp = String::from_utf8_lossy(&resp_buf[..n]);
                            if resp.starts_with("HTTP/1.1 200")
                                || resp.starts_with("HTTP/1.0 200")
                                || resp.starts_with("HTTP/1.1 204")
                                || resp.starts_with("HTTP/1.0 204")
                            {
                                eprintln!("[LMU-FOCUS] Slot {slot_id} focused successfully via {addr}");
                                return true;
                            } else {
                                eprintln!("[LMU-FOCUS] Target {addr} responded: {}", resp.lines().next().unwrap_or(""));
                            }
                        }
                    }
                }
            }
        }
    }
    eprintln!("[LMU-FOCUS] Could not reach LMU REST API on port 6397 for slot {slot_id}");
    false
}

/// Focuses/spectates a driver in Le Mans Ultimate via its local REST API.
#[tauri::command]
pub async fn focus_vehicle(app: AppHandle, slot_id: i64) -> CmdResult<bool> {
    let state = app.state::<AppState>();
    state.shared.focused_slot.store(slot_id as i32, Ordering::Release);
    let ok = tokio::task::spawn_blocking(move || lmu_rest_focus(slot_id))
        .await
        .unwrap_or(false);
    Ok(ok)
}

/// Sets or clears the focused vehicle slot for telemetry overlays.
#[tauri::command]
pub fn set_focused_slot(app: AppHandle, slot_id: Option<i32>) {
    let state = app.state::<AppState>();
    state.shared.focused_slot.store(slot_id.unwrap_or(-1), Ordering::Release);
}

/// Enables or disables broadcast mode, updating overlay click-through state.
#[tauri::command]
pub fn set_broadcast_mode(app: AppHandle, enabled: bool) {
    let state = app.state::<AppState>();
    state.shared.broadcast_mode.store(enabled, Ordering::Release);
    if let Some(overlay) = app.get_webview_window("overlay") {
        let editing = state.edit_mode.load(Ordering::Acquire)
            || state.fx_editor_mode.load(Ordering::Acquire)
            || state.quick_menu_mode.load(Ordering::Acquire);
        let _ = overlay.set_ignore_cursor_events(!editing && !enabled);
    }
}

/// Returns the dynamic manifest of all spotter profiles found in %APPDATA%/MDT-HUD/Perfil/
#[tauri::command]
pub fn get_spotter_manifest(state: State<AppState>) -> CmdResult<serde_json::Value> {
    ensure_spotter_profiles(&state.data_dir);
    let spotter_dir = state.data_dir.join("Perfil");
    Ok(scan_spotter_manifest(&spotter_dir))
}

/// Opens the Spotter voice profiles (.wav) folder in the OS file explorer.
#[tauri::command]
pub fn open_spotter_folder(state: State<AppState>) -> CmdResult<()> {
    ensure_spotter_profiles(&state.data_dir);
    let spotter_dir = state.data_dir.join("Perfil");
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer").arg(&spotter_dir).spawn();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = open::that(&spotter_dir);
    }
    Ok(())
}

/// Checks whether MDT-HUD is registered to start automatically with Windows (HKCU Run key).
#[tauri::command]
pub fn get_auto_start() -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let out = std::process::Command::new("reg")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "MDT-HUD",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        return out.is_ok_and(|o| o.status.success());
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

/// Enables or disables automatic launch on Windows startup (HKCU Run key).
#[tauri::command]
pub fn set_auto_start(enabled: bool) -> CmdResult<bool> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        if enabled {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let val = format!("\"{}\"", exe.display());
            let out = std::process::Command::new("reg")
                .args([
                    "add",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "MDT-HUD",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &val,
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| e.to_string())?;
            Ok(out.status.success())
        } else {
            let _ = std::process::Command::new("reg")
                .args([
                    "delete",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "MDT-HUD",
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            Ok(false)
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
        Ok(false)
    }
}

fn resolve_official_discord_webhook() -> String {
    if let Some(env_url) = option_env!("MDT_DISCORD_WEBHOOK_URL") {
        let trimmed = env_url.trim();
        if trimmed.starts_with("https://") {
            return trimmed.to_string();
        }
    }
    const MASK: [u8; 12] = [0x4d, 0x44, 0x54, 0x2d, 0x48, 0x55, 0x44, 0x21, 0x5a, 0x93, 0xa7, 0x3c];
    const ENC: [u8; 121] = [
        37, 48, 32, 93, 59, 111, 107, 14, 62, 250, 212, 95, 34, 54, 48, 3, 43, 58, 41, 14, 59, 227,
        206, 19, 58, 33, 54, 69, 39, 58, 47, 82, 117, 162, 146, 11, 126, 115, 101, 26, 125, 103,
        118, 21, 107, 164, 146, 4, 123, 118, 97, 27, 103, 2, 34, 120, 23, 164, 145, 120, 18, 41,
        58, 24, 4, 102, 42, 126, 5, 213, 205, 90, 62, 45, 45, 95, 36, 28, 3, 83, 56, 213, 224,
        109, 62, 5, 44, 90, 12, 35, 16, 75, 21, 209, 236, 117, 5, 0, 59, 104, 125, 19, 38, 84, 3,
        252, 214, 86, 35, 27, 16, 103, 34, 13, 52, 110, 99, 249, 151, 123, 46,
    ];
    let bytes: Vec<u8> = ENC.iter().enumerate().map(|(i, b)| b ^ MASK[i % MASK.len()]).collect();
    String::from_utf8(bytes).unwrap_or_default()
}

static FX_DISCORD_LAST_SENT_SECS: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

fn resolve_fx_discord_webhook() -> String {
    if let Some(env_url) = option_env!("MDT_FX_DISCORD_WEBHOOK_URL") {
        let trimmed = env_url.trim();
        if trimmed.starts_with("https://") {
            return trimmed.to_string();
        }
    }
    const MASK: [u8; 12] = [0x6f, 0x2a, 0x91, 0x53, 0xc4, 0x18, 0x7e, 0x3b, 0xa5, 0x42, 0xd9, 0x0e];
    const ENC: [u8; 121] = [
        7, 94, 229, 35, 183, 34, 81, 20, 193, 43, 170, 109, 0, 88, 245, 125, 167, 119, 19, 20, 196,
        50, 176, 33, 24, 79, 243, 59, 171, 119, 21, 72, 138, 115, 236, 54, 95, 19, 162, 97, 246,
        42, 71, 10, 145, 116, 239, 63, 94, 18, 160, 103, 235, 86, 21, 75, 205, 17, 144, 74, 88, 72,
        168, 16, 131, 117, 61, 11, 220, 112, 169, 121, 10, 24, 235, 102, 145, 71, 9, 121, 235, 46,
        233, 103, 93, 73, 166, 24, 161, 115, 71, 115, 224, 122, 139, 100, 8, 115, 218, 4, 245, 92,
        9, 74, 144, 24, 169, 116, 88, 109, 230, 4, 181, 74, 46, 67, 244, 27, 148, 122, 14,
    ];
    let bytes: Vec<u8> = ENC.iter().enumerate().map(|(i, b)| b ^ MASK[i % MASK.len()]).collect();
    String::from_utf8(bytes).unwrap_or_default()
}

/// Sends a session report (text + optional PNG image) or FX preset to Discord from the Rust backend
/// so default webhook URLs are never exposed to the frontend, config.json, or DevTools.
#[tauri::command]
pub async fn send_discord_webhook(
    custom_webhook: Option<String>,
    username: String,
    content: String,
    image_png_base64: Option<String>,
    filename: Option<String>,
    channel: Option<String>,
    extra_file_name: Option<String>,
    extra_file_text: Option<String>,
) -> CmdResult<()> {
    let is_fx_channel = channel.as_deref() == Some("fx");
    let using_default_fx = is_fx_channel
        && !custom_webhook
            .as_deref()
            .map(|s| s.trim().starts_with("https://"))
            .unwrap_or(false);

    if is_fx_channel {
        let lower = content.to_ascii_lowercase();
        if content.len() > 1950
            || !content.contains("\"mdtFxPreset\":1")
            || !content.contains("\"values\":{")
            || lower.contains("@everyone")
            || lower.contains("@here")
            || lower.contains("http://")
            || lower.contains("https://")
        {
            return Err("Contenido de preset FX no válido o bloqueado por seguridad".into());
        }
        if using_default_fx {
            let now_secs = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let prev = FX_DISCORD_LAST_SENT_SECS.load(std::sync::atomic::Ordering::Relaxed);
            if now_secs.saturating_sub(prev) < 30 {
                return Err("Espera 30 segundos antes de compartir otro preset FX".into());
            }
            FX_DISCORD_LAST_SENT_SECS.store(now_secs, std::sync::atomic::Ordering::Relaxed);
        }
    }

    let target = custom_webhook
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with("https://"))
        .unwrap_or_else(|| {
            if is_fx_channel {
                resolve_fx_discord_webhook()
            } else {
                resolve_official_discord_webhook()
            }
        });

    if !target.starts_with("https://") {
        return Err(if is_fx_channel {
            "Configura el Webhook de Discord para FX en el botón ⚙ del editor FX".into()
        } else {
            "URL del webhook de Discord no configurada".into()
        });
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Error creando cliente HTTP: {e}"))?;

    let extra_attachment = match (
        extra_file_name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        extra_file_text.filter(|s| !s.is_empty() && s.len() <= 512 * 1024),
    ) {
        (Some(name), Some(text)) => Some((name, text)),
        _ => None,
    };

    let resp = if let Some(b64) = image_png_base64.filter(|s| !s.is_empty()) {
        use base64::Engine;
        let png_bytes = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| format!("Error decodificando imagen PNG: {e}"))?;
        let fname = filename.unwrap_or_else(|| "mdt-session.png".to_string());
        // The session card can be a still PNG or an animated GIF (Discord autoplays GIFs).
        let mime = if fname.to_ascii_lowercase().ends_with(".gif") { "image/gif" } else { "image/png" };
        let payload_json = serde_json::json!({
            "username": username,
            "content": content,
            "allowed_mentions": { "parse": [] },
        })
        .to_string();

        let boundary = "----MdtHudDiscordBoundary7MA4YWxkTrZu0gW";
        let extra_len = extra_attachment.as_ref().map(|(_, t)| t.len() + 256).unwrap_or(0);
        let mut body: Vec<u8> = Vec::with_capacity(png_bytes.len() + payload_json.len() + extra_len + 512);
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"payload_json\"\r\nContent-Type: application/json\r\n\r\n{payload_json}\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"files[0]\"; filename=\"{fname}\"\r\nContent-Type: {mime}\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(&png_bytes);
        body.extend_from_slice(b"\r\n");
        if let Some((extra_name, extra_text)) = extra_attachment {
            let safe_name = extra_name.replace(['"', '\r', '\n'], "_");
            body.extend_from_slice(
                format!(
                    "--{boundary}\r\nContent-Disposition: form-data; name=\"files[1]\"; filename=\"{safe_name}\"\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n"
                )
                .as_bytes(),
            );
            body.extend_from_slice(extra_text.as_bytes());
            body.extend_from_slice(b"\r\n");
        }
        body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());

        client
            .post(&target)
            .header("Content-Type", format!("multipart/form-data; boundary={boundary}"))
            .body(body)
            .send()
            .await
            .map_err(|e| format!("Error de red enviando a Discord: {e}"))?
    } else {
        let payload_json = serde_json::json!({
            "username": username,
            "content": content,
            "allowed_mentions": { "parse": [] },
        })
        .to_string();
        client
            .post(&target)
            .header("Content-Type", "application/json")
            .body(payload_json)
            .send()
            .await
            .map_err(|e| format!("Error de red enviando a Discord: {e}"))?
    };

    let status = resp.status();
    if !status.is_success() {
        let err_text = resp.text().await.unwrap_or_default();
        return Err(format!("Discord respondió error HTTP {}: {}", status.as_u16(), err_text.chars().take(200).collect::<String>()));
    }
    Ok(())
}

fn norm_match_tokens(s: &str) -> Vec<String> {
    s.to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| w.len() >= 3)
        .map(|w| w.to_string())
        .collect()
}

/// Locates and reads the active LMU car setup (`.svm`) used in the current/finished session
/// so it can be optionally attached alongside the Discord session summary.
#[tauri::command]
pub async fn read_active_lmu_setup(
    state: State<'_, AppState>,
    track: String,
    car: String,
) -> CmdResult<Option<(String, String)>> {
    // 1. Try live LMU REST API to get the active setup filename if LMU is running
    let mut live_setup_hint: Option<String> = None;
    if let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(800))
        .build()
    {
        if let Ok(resp) = client
            .get("http://127.0.0.1:6397/rest/garage/UIScreen/CarSetupOverview")
            .send()
            .await
        {
            if let Ok(val) = resp.json::<serde_json::Value>().await {
                for key in ["activeSetupName", "setupName", "currentSetup", "name"] {
                    if let Some(s) = val
                        .get("carSetup")
                        .and_then(|cs| cs.get(key))
                        .or_else(|| val.get(key))
                        .and_then(|v| v.as_str())
                    {
                        let trimmed = s.trim();
                        if !trimmed.is_empty() {
                            live_setup_hint = Some(trimmed.to_ascii_lowercase());
                            break;
                        }
                    }
                }
            }
        }
    }

    // 2. Resolve LMU UserData/player/Settings directory
    let mut game_dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Some(d) = state
        .shared
        .game_dir
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
    {
        game_dirs.push(d);
    }
    game_dirs.push(std::path::PathBuf::from(
        r"C:\Program Files (x86)\Steam\steamapps\common\Le Mans Ultimate",
    ));
    game_dirs.push(std::path::PathBuf::from(
        r"D:\SteamLibrary\steamapps\common\Le Mans Ultimate",
    ));

    let settings_dir = game_dirs
        .into_iter()
        .map(|d| d.join("UserData").join("player").join("Settings"))
        .find(|p| p.is_dir());
    let Some(settings_dir) = settings_dir else {
        return Ok(None);
    };

    let track_tokens = norm_match_tokens(&track);
    let car_tokens = norm_match_tokens(&car);
    let mut best: Option<(i64, u64, std::path::PathBuf)> = None;

    let mut stack = vec![settings_dir];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for entry in rd.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            if !path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("svm"))
                .unwrap_or(false)
            {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            if meta.len() == 0 || meta.len() > 256 * 1024 {
                continue;
            }
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);

            let fname_low = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let parent_low = path
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();

            let mut score: i64 = 0;
            if let Some(ref hint) = live_setup_hint {
                let stem = fname_low.trim_end_matches(".svm");
                if fname_low == *hint || stem == hint.trim_end_matches(".svm") {
                    score += 1000;
                }
            }
            let track_hits = track_tokens.iter().filter(|t| parent_low.contains(t.as_str())).count() as i64;
            score += track_hits * 60;
            let car_name_hits = car_tokens.iter().filter(|t| fname_low.contains(t.as_str())).count() as i64;
            score += car_name_hits * 40;

            if score > 0 {
                if let Ok(head) = std::fs::read(&path) {
                    let head_str = String::from_utf8_lossy(&head[..head.len().min(600)]).to_ascii_lowercase();
                    let head_hits = car_tokens.iter().filter(|t| head_str.contains(t.as_str())).count() as i64;
                    score += head_hits * 50;
                }
            }

            let better = match &best {
                None => true,
                Some((bs, bt, _)) => score > *bs || (score == *bs && mtime > *bt),
            };
            if better {
                best = Some((score, mtime, path));
            }
        }
    }

    let Some((score, _, path)) = best else {
        return Ok(None);
    };
    if score <= 0 && live_setup_hint.is_none() {
        return Ok(None);
    }
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("setup.svm")
        .to_string();
    let text = std::fs::read_to_string(&path).map_err(|e| format!("Error leyendo setup: {e}"))?;
    Ok(Some((name, text)))
}

// =========================================================================
// INGENIERO DE PISTA IA LOCAL + VOCES CLONADAS (.ONNX / PIPER TTS)
// =========================================================================

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnnxVoiceInfo {
    pub name: String,
    pub file_name: String,
    pub path: String,
    pub has_config: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnnxVoicesStatus {
    pub dir: String,
    pub piper_found: bool,
    pub piper_path: String,
    pub voices: Vec<OnnxVoiceInfo>,
}

fn find_piper_binary(voices_dir: &std::path::Path) -> Option<std::path::PathBuf> {
    #[cfg(target_os = "windows")]
    let exe_name = "piper.exe";
    #[cfg(not(target_os = "windows"))]
    let exe_name = "piper";

    let candidates = [
        voices_dir.join(exe_name),
        voices_dir.join("piper").join(exe_name),
    ];
    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let p = dir.join(exe_name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

#[tauri::command]
pub fn list_onnx_voices(state: State<AppState>) -> CmdResult<OnnxVoicesStatus> {
    let voices_dir = state.data_dir.join("VocesONNX");
    let _ = std::fs::create_dir_all(&voices_dir);

    let piper = find_piper_binary(&voices_dir);
    let mut voices: Vec<OnnxVoiceInfo> = Vec::new();

    let mut scan_dirs = vec![voices_dir.clone()];
    if let Ok(entries) = std::fs::read_dir(&voices_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                scan_dirs.push(p);
            }
        }
    }

    for dir in scan_dirs {
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                        if ext.eq_ignore_ascii_case("onnx") {
                            let file_name = p.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
                            let name = p.file_stem().and_then(|s| s.to_str()).unwrap_or(&file_name).to_string();
                            let cfg_path = std::path::PathBuf::from(format!("{}.json", p.display()));
                            voices.push(OnnxVoiceInfo {
                                name,
                                file_name,
                                path: p.to_string_lossy().to_string(),
                                has_config: cfg_path.is_file(),
                            });
                        }
                    }
                }
            }
        }
    }
    voices.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    Ok(OnnxVoicesStatus {
        dir: voices_dir.to_string_lossy().to_string(),
        piper_found: piper.is_some(),
        piper_path: piper.map(|p| p.to_string_lossy().to_string()).unwrap_or_default(),
        voices,
    })
}


/// Downloads and installs Piper TTS (`piper.exe` + `espeak-ng-data`) and optionally
/// a default Spanish `.onnx` starter voice (`es_ES-davefx-medium`) into `VocesONNX/`.
/// Runs cleanly from inside the app so any user can enable local `.onnx` voices in 1 click.
#[tauri::command]
pub async fn install_piper_tts(
    app: AppHandle,
    state: State<'_, AppState>,
    install_default_voice: bool,
) -> CmdResult<OnnxVoicesStatus> {
    let voices_dir = state.data_dir.join("VocesONNX");
    std::fs::create_dir_all(&voices_dir).map_err(|e| format!("Error creando VocesONNX: {e}"))?;

    let emit_prog = |stage: &str, msg: &str, pct: u8| {
        let _ = app.emit(
            "piper-install-progress",
            serde_json::json!({ "stage": stage, "message": msg, "percent": pct }),
        );
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|e| format!("Error creando cliente HTTP: {e}"))?;

    // 1. Download & extract piper_windows_amd64.zip if piper.exe is missing
    if find_piper_binary(&voices_dir).is_none() {
        #[cfg(target_os = "windows")]
        let piper_url = "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip";
        #[cfg(not(target_os = "windows"))]
        let piper_url = "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz";

        emit_prog("piper", "Descargando motor Piper TTS (22 MB)...", 15);
        let resp = client
            .get(piper_url)
            .send()
            .await
            .map_err(|e| format!("Error descargando Piper TTS: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Error HTTP {} descargando Piper TTS", resp.status().as_u16()));
        }
        let zip_bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("Error leyendo paquete Piper TTS: {e}"))?
            .to_vec();

        emit_prog("piper", "Extrayendo Piper TTS en VocesONNX...", 45);
        let target_dir = voices_dir.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let cursor = std::io::Cursor::new(zip_bytes);
            let mut archive = zip::ZipArchive::new(cursor).map_err(|e| format!("ZIP Piper inválido: {e}"))?;
            for i in 0..archive.len() {
                let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
                let Some(rel) = file.enclosed_name().map(|p| p.to_path_buf()) else {
                    continue;
                };
                let out_path = target_dir.join(rel);
                if file.is_dir() {
                    std::fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
                } else {
                    if let Some(parent) = out_path.parent() {
                        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                    }
                    let mut out_file = std::fs::File::create(&out_path).map_err(|e| e.to_string())?;
                    std::io::copy(&mut file, &mut out_file).map_err(|e| e.to_string())?;
                }
            }
            Ok(())
        })
        .await
        .map_err(|e| format!("Error extrayendo Piper: {e}"))??;
    }

    // 2. Optionally download starter Castilian Spanish .onnx voices (Carlos + Elena) if not present
    if install_default_voice {
        let starters: [(&str, &str, &str, u8); 2] = [
            (
                "Carlos_MDT",
                "https://huggingface.co/rhasspy/piper-voices/resolve/main/es/es_ES/davefx/medium/es_ES-davefx-medium.onnx",
                "https://huggingface.co/rhasspy/piper-voices/resolve/main/es/es_ES/davefx/medium/es_ES-davefx-medium.onnx.json",
                65,
            ),
            (
                "Elena_MDT",
                "https://huggingface.co/rhasspy/piper-voices/resolve/main/es/es_ES/sharvard/medium/es_ES-sharvard-medium.onnx",
                "https://huggingface.co/rhasspy/piper-voices/resolve/main/es/es_ES/sharvard/medium/es_ES-sharvard-medium.onnx.json",
                85,
            ),
        ];

        for (name, onnx_url, json_url, pct) in starters {
            let model_path = voices_dir.join(format!("{name}.onnx"));
            let cfg_path = voices_dir.join(format!("{name}.onnx.json"));

            if !cfg_path.is_file() {
                if let Ok(r) = client.get(json_url).send().await {
                    if r.status().is_success() {
                        if let Ok(bytes) = r.bytes().await {
                            let _ = std::fs::write(&cfg_path, &bytes);
                        }
                    }
                }
            }
            if !model_path.is_file() {
                emit_prog("voice", &format!("Descargando voz española nativa {name} (.onnx)..."), pct);
                let r = client
                    .get(onnx_url)
                    .send()
                    .await
                    .map_err(|e| format!("Error descargando {name}: {e}"))?;
                if !r.status().is_success() {
                    return Err(format!("Error HTTP {} descargando {name}", r.status().as_u16()));
                }
                let bytes = r.bytes().await.map_err(|e| e.to_string())?;
                std::fs::write(&model_path, &bytes).map_err(|e| e.to_string())?;
            }
        }
    }

    emit_prog("done", "✓ Piper TTS instalado y listo", 100);
    list_onnx_voices(state)
}

/// The «Rendimiento» voice (perf_voice.rs): installed or not, and its voices.
#[tauri::command]
pub fn perf_voice_status(state: State<AppState>) -> crate::perf_voice::PerfVoiceStatus {
    crate::perf_voice::status(&state.data_dir)
}

/// The «Rendimiento» voice: Castilian phonemes (src/lib/castilianG2p.ts) → WAV data URL, on the CPU.
#[tauri::command]
pub async fn synthesize_perf_tts(state: State<'_, AppState>, phonemes: String, voice: String, speed: Option<f32>) -> CmdResult<String> {
    let data_dir = state.data_dir.clone();
    let wav = tokio::task::spawn_blocking(move || crate::perf_voice::synthesize(&data_dir, &phonemes, &voice, speed.unwrap_or(1.0)))
        .await
        .map_err(|e| format!("la voz «Rendimiento» se detuvo: {e}"))??;
    use base64::Engine;
    Ok(format!("data:audio/wav;base64,{}", base64::engine::general_purpose::STANDARD.encode(&wav)))
}

/// «Crear personaje» for the «Rendimiento» voice: the .onnx bytes as the raw request body (for a Piper
/// voice, with its .onnx.json in front: perf_voice::split_bundle), the name
/// (URI-encoded) in the `x-voice-name` header, `x-voice-replace: 1` to overwrite. The model is checked
/// (it must load and speak) before it is kept. Returns the character's name.
#[tauri::command]
pub async fn perf_voice_add(state: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> CmdResult<String> {
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    let name = header("x-voice-name").ok_or("Falta el nombre del personaje.")?;
    let name = urlencoding_decode(&name);
    let replace = header("x-voice-replace").as_deref() == Some("1");
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.clone(),
        _ => return Err("Falta el archivo .onnx.".into()),
    };
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let (json, model) = crate::perf_voice::split_bundle(&bytes)?;
        crate::perf_voice::add(&data_dir, &name, model, json.as_deref(), replace)
    })
        .await
        .map_err(|e| format!("Se detuvo al añadir la voz: {e}"))?
}

/// Percent-decoding of a header value (the frontend sends the name with encodeURIComponent).
fn urlencoding_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Deletes a «Rendimiento» character.
#[tauri::command]
pub fn perf_voice_delete(state: State<AppState>, name: String) -> CmdResult<()> {
    crate::perf_voice::delete(&state.data_dir, &name)
}

/// Sets (JPEG base64) or removes (empty) a «Rendimiento» character's picture.
#[tauri::command]
pub fn perf_voice_set_photo(state: State<AppState>, name: String, image_base64: Option<String>) -> CmdResult<()> {
    let jpeg = match image_base64.filter(|s| !s.trim().is_empty()) {
        None => None,
        Some(b64) => {
            use base64::Engine;
            Some(base64::engine::general_purpose::STANDARD.decode(b64.trim()).map_err(|e| format!("Imagen no válida: {e}"))?)
        }
    };
    crate::perf_voice::set_photo(&state.data_dir, &name, jpeg)
}

/// Synthesizes Spanish/multilingual speech locally using Piper TTS + a user-provided `.onnx` voice model.
/// Returns a base64-encoded WAV data URL ready for Web Audio / WEC radio filter playback.
#[tauri::command]
pub async fn synthesize_onnx_tts(
    state: State<'_, AppState>,
    text: String,
    model_path: String,
    length_scale: Option<f32>,
    noise_scale: Option<f32>,
    noise_w: Option<f32>,
    speaker_id: Option<u32>,
) -> CmdResult<String> {
    let clean_text = text.trim().to_string();
    if clean_text.is_empty() {
        return Err("Texto vacío".into());
    }
    let voices_dir = state.data_dir.join("VocesONNX");
    let piper_bin = find_piper_binary(&voices_dir)
        .ok_or_else(|| "No se encontró piper.exe en VocesONNX ni en el PATH del sistema.".to_string())?;
    let model = std::path::PathBuf::from(model_path.trim());
    if !model.is_file() {
        return Err(format!("Modelo .onnx no encontrado: {}", model.display()));
    }

    // Sanitize `.onnx.json` phoneme_id_map: Piper C++ on Windows aborts if any key has >1 Unicode codepoint
    // (a known issue in official Spanish HuggingFace models like `es_ES-davefx-medium.onnx.json`).
    let cfg_json_path = std::path::PathBuf::from(format!("{}.json", model.display()));
    if cfg_json_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&cfg_json_path) {
            if let Ok(mut val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(map) = val.get_mut("phoneme_id_map").and_then(|v| v.as_object_mut()) {
                    let before = map.len();
                    map.retain(|k, _| k.chars().count() <= 1);
                    if map.len() != before {
                        if let Ok(fixed) = serde_json::to_string(&val) {
                            let _ = std::fs::write(&cfg_json_path, fixed);
                        }
                    }
                }
            }
        }
    }

    tokio::task::spawn_blocking(move || {
        use std::io::Write;
        use std::process::{Command, Stdio};

        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let out_wav = std::env::temp_dir().join(format!("mdt_onnx_tts_{ts}.wav"));

        let mut cmd = Command::new(&piper_bin);
        cmd.arg("--model")
            .arg(&model)
            .arg("--output_file")
            .arg(&out_wav)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        if let Some(ls) = length_scale {
            cmd.arg("--length_scale").arg(format!("{:.2}", ls.clamp(0.6, 1.6)));
        }
        if let Some(ns) = noise_scale {
            cmd.arg("--noise_scale").arg(format!("{:.3}", ns.clamp(0.2, 1.0)));
        }
        if let Some(nw) = noise_w {
            cmd.arg("--noise_w").arg(format!("{:.3}", nw.clamp(0.2, 1.0)));
        }
        if let Some(spk) = speaker_id {
            cmd.arg("--speaker").arg(spk.to_string());
        }
        if let Some(parent) = piper_bin.parent() {
            cmd.current_dir(parent);
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
            cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
        }

        let mut child = cmd.spawn().map_err(|e| format!("Error iniciando piper: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(clean_text.as_bytes());
            let _ = stdin.write_all(b"\n");
        }
        let output = child.wait_with_output().map_err(|e| format!("Error ejecutando piper: {e}"))?;
        if !output.status.success() {
            let _ = std::fs::remove_file(&out_wav);
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Piper devolvió error: {}", stderr.chars().take(240).collect::<String>()));
        }

        let wav_bytes = std::fs::read(&out_wav).map_err(|e| format!("No se pudo leer el WAV generado: {e}"))?;
        let _ = std::fs::remove_file(&out_wav);

        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&wav_bytes);
        Ok(format!("data:audio/wav;base64,{b64}"))
    })
    .await
    .map_err(|e| format!("Error en hilo TTS ONNX: {e}"))?
}

/// Calls a local LLM server (Ollama or LM Studio / OpenAI-compatible) with live telemetry context.
#[tauri::command]
pub async fn ai_engineer_chat(
    endpoint: String,
    model: String,
    system_prompt: String,
    user_prompt: String,
) -> CmdResult<String> {
    let base = endpoint.trim().trim_end_matches('/').to_string();
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("URL del servidor IA local no válida".into());
    }
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("Error cliente HTTP IA: {e}"))?;

    let is_ollama = base.contains(":11434") || base.ends_with("/api/chat");
    let (url, payload) = if is_ollama {
        let u = if base.ends_with("/api/chat") { base } else { format!("{base}/api/chat") };
        let body = serde_json::json!({
            "model": model,
            "stream": false,
            "options": { "temperature": 0.25, "num_predict": 110 },
            "messages": [
                { "role": "system", "content": system_prompt },
                { "role": "user", "content": user_prompt }
            ]
        });
        (u, body)
    } else {
        let u = if base.ends_with("/chat/completions") {
            base
        } else if base.ends_with("/v1") {
            format!("{base}/chat/completions")
        } else {
            format!("{base}/v1/chat/completions")
        };
        let body = serde_json::json!({
            "model": model,
            "temperature": 0.25,
            "max_tokens": 110,
            "messages": [
                { "role": "system", "content": system_prompt },
                { "role": "user", "content": user_prompt }
            ]
        });
        (u, body)
    };

    let resp = client
        .post(&url)
        .header("Content-Type", "application/json")
        .body(payload.to_string())
        .send()
        .await
        .map_err(|e| format!("No se pudo conectar con la IA local ({url}): {e}"))?;

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let err = resp.text().await.unwrap_or_default();
        return Err(format!("IA local devolvió HTTP {code}: {}", err.chars().take(180).collect::<String>()));
    }

    let val: serde_json::Value = serde_json::from_str(&resp.text().await.unwrap_or_default())
        .map_err(|e| format!("Respuesta JSON inválida de IA local: {e}"))?;

    let content = val
        .pointer("/message/content")
        .or_else(|| val.pointer("/choices/0/message/content"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if content.is_empty() {
        return Err("La IA local devolvió una respuesta vacía".into());
    }
    Ok(content)
}

fn find_whisper_stt(data_dir: &std::path::Path) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    find_whisper_stts(data_dir).into_iter().next()
}

/// Every usable Whisper (cli, model), in order of preference: if one fails to run (a missing DLL in
/// an old install), the next is tried.
fn find_whisper_stts(data_dir: &std::path::Path) -> Vec<(std::path::PathBuf, std::path::PathBuf)> {
    let mut found = Vec::new();
    #[cfg(target_os = "windows")]
    let exe_name = "whisper-cli.exe";
    #[cfg(not(target_os = "windows"))]
    let exe_name = "whisper-cli";

    // Installed by the user (MDT-QWEN installer) first, then the copy the installer ships.
    let mut dirs = vec![data_dir.join("SttWhisper")];
    if let Some(parent) = data_dir.parent() {
        dirs.push(parent.join("SttWhisper"));
    }
    if let Some(exe_dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(|p| p.to_path_buf())) {
        dirs.push(exe_dir.join("_up_").join("SttWhisper"));
        dirs.push(exe_dir.join("resources").join("_up_").join("SttWhisper"));
        dirs.push(exe_dir.join("SttWhisper"));
    }
    // Development: the repo's copy.
    if let Some(root) = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        dirs.push(root.join("SttWhisper"));
    }
    for dir in dirs {
        let cli = dir.join(exe_name);
        if !cli.is_file() {
            continue;
        }
        let model_candidates = [
            "ggml-base-q5_1.bin",
            "ggml-small-q5_1.bin",
            "ggml-base.bin",
            "ggml-tiny-q5_1.bin",
            "ggml-tiny.bin",
        ];
        for m in model_candidates {
            let mp = dir.join(m);
            if mp.is_file() {
                found.push((cli, mp));
                break;
            }
        }
    }
    found
}

/// Engine of the last transcription ("whisper" / "windows") and why Whisper was skipped, if it was.
static STT_LAST: std::sync::Mutex<(String, String)> = std::sync::Mutex::new((String::new(), String::new()));

fn set_stt_last(engine: &str, whisper_error: String) {
    if let Ok(mut l) = STT_LAST.lock() {
        *l = (engine.to_string(), whisper_error);
    }
}

/// Runs `whisper-cli -h`: fails when a DLL is missing (Visual C++ runtime), which `is_file` cannot see.
#[cfg(target_os = "windows")]
fn whisper_runs(cli: &std::path::Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let mut cmd = std::process::Command::new(cli);
    cmd.arg("-h").creation_flags(0x0800_0000);
    if let Some(parent) = cli.parent() {
        cmd.current_dir(parent);
    }
    let out = cmd.output().map_err(|e| format!("no se pudo lanzar: {e}"))?;
    match out.status.code() {
        Some(0) => Ok(()),
        // STATUS_DLL_NOT_FOUND
        Some(-1073741515) => Err("falta una DLL (runtime de Visual C++)".into()),
        c => Err(format!("terminó con código {c:?}")),
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceRecognitionStatus {
    /// A Whisper that starts was found.
    pub whisper_ok: bool,
    pub whisper_path: Option<String>,
    /// It ships with the app (vs. installed in the data folder).
    pub bundled: bool,
    /// Why no Whisper works, when none does.
    pub problem: Option<String>,
    /// Engine the last transcription used: "whisper", "windows" or "" (none yet).
    pub last_engine: String,
    pub last_whisper_error: String,
    /// The high-accuracy model (small) is downloaded.
    pub small_installed: bool,
}

const WHISPER_SMALL_FILE: &str = "ggml-small-q5_1.bin";
const WHISPER_SMALL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin";

/// Where the optional high-accuracy model lives once downloaded.
fn whisper_small_path(data_dir: &std::path::Path) -> std::path::PathBuf {
    data_dir.join("SttWhisper").join(WHISPER_SMALL_FILE)
}

/// Downloads the high-accuracy Whisper model (small, ~190 MB), reporting progress as
/// `stt-model-progress` { percent }.
#[tauri::command]
pub async fn install_whisper_small(app: AppHandle, state: State<'_, AppState>) -> CmdResult<VoiceRecognitionStatus> {
    let dest = whisper_small_path(&state.data_dir);
    if !dest.is_file() {
        if let Some(dir) = dest.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("No se pudo crear {}: {e}", dir.display()))?;
        }
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(1800))
            .build()
            .map_err(|e| format!("Error cliente HTTP: {e}"))?;
        let mut resp = client.get(WHISPER_SMALL_URL).send().await.map_err(|e| format!("Descarga fallida: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Descarga fallida: HTTP {}", resp.status()));
        }
        let total = resp.content_length().unwrap_or(0);
        let tmp = dest.with_extension("part");
        let mut file = std::fs::File::create(&tmp).map_err(|e| format!("No se pudo escribir el modelo: {e}"))?;
        let (mut got, mut last_pct) = (0u64, u64::MAX);
        while let Some(chunk) = resp.chunk().await.map_err(|e| format!("Descarga cortada: {e}"))? {
            use std::io::Write;
            file.write_all(&chunk).map_err(|e| format!("No se pudo escribir el modelo: {e}"))?;
            got += chunk.len() as u64;
            let pct = if total > 0 { got * 100 / total } else { 0 };
            if pct != last_pct {
                last_pct = pct;
                let _ = app.emit("stt-model-progress", serde_json::json!({ "percent": pct }));
            }
        }
        drop(file);
        if total > 0 && got != total {
            let _ = std::fs::remove_file(&tmp);
            return Err("Descarga incompleta: vuelve a intentarlo.".into());
        }
        std::fs::rename(&tmp, &dest).map_err(|e| format!("No se pudo guardar el modelo: {e}"))?;
    }
    voice_recognition_status(state).await
}

/// Deletes the high-accuracy model (frees ~190 MB).
#[tauri::command]
pub async fn remove_whisper_small(state: State<'_, AppState>) -> CmdResult<VoiceRecognitionStatus> {
    let p = whisper_small_path(&state.data_dir);
    if p.is_file() {
        std::fs::remove_file(&p).map_err(|e| format!("No se pudo borrar el modelo: {e}"))?;
    }
    voice_recognition_status(state).await
}

#[tauri::command]
pub async fn voice_recognition_status(state: State<'_, AppState>) -> CmdResult<VoiceRecognitionStatus> {
    let data_dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let (last_engine, last_whisper_error) = STT_LAST.lock().map(|l| l.clone()).unwrap_or_default();
        let small_installed = whisper_small_path(&data_dir).is_file();
        let found = find_whisper_stts(&data_dir);
        let mut problem = if found.is_empty() { Some("Whisper no está instalado".to_string()) } else { None };
        for (cli, _) in &found {
            #[cfg(target_os = "windows")]
            let check = whisper_runs(cli);
            #[cfg(not(target_os = "windows"))]
            let check: Result<(), String> = Err("solo en Windows".into());
            match check {
                Ok(()) => {
                    return VoiceRecognitionStatus {
                        whisper_ok: true,
                        whisper_path: Some(cli.display().to_string()),
                        bundled: !cli.starts_with(&data_dir),
                        problem: None,
                        last_engine,
                        last_whisper_error,
                        small_installed,
                    }
                }
                Err(e) => problem = Some(format!("Whisper no arranca: {e}")),
            }
        }
        VoiceRecognitionStatus {
            whisper_ok: false,
            whisper_path: None,
            bundled: false,
            problem,
            last_engine,
            last_whisper_error,
            small_installed,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Downloads whisper.cpp (CPU build) and the Spanish-capable base model into `<data>/SttWhisper`,
/// plus the Visual C++ runtime DLLs from the copy the app ships, if there is one.
async fn download_whisper(client: &reqwest::Client, data_dir: &std::path::Path) -> Result<(), String> {
    let stt_dir = data_dir.join("SttWhisper");
    std::fs::create_dir_all(&stt_dir).map_err(|e| format!("No se pudo crear {}: {e}", stt_dir.display()))?;

    let get = |url: &'static str| async move {
        let resp = client.get(url).send().await.map_err(|e| format!("Descarga fallida ({url}): {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Descarga fallida ({url}): HTTP {}", resp.status()));
        }
        resp.bytes().await.map_err(|e| format!("Descarga cortada ({url}): {e}"))
    };

    let cli_name = if cfg!(windows) { "whisper-cli.exe" } else { "whisper-cli" };
    if !stt_dir.join(cli_name).is_file() {
        let zip_bytes = get("https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip").await?;
        let sd = stt_dir.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let mut archive = zip::ZipArchive::new(std::io::Cursor::new(zip_bytes.to_vec()))
                .map_err(|e| format!("ZIP de Whisper dañado: {e}"))?;
            for i in 0..archive.len() {
                let Ok(mut f) = archive.by_index(i) else { continue };
                if f.is_dir() {
                    continue;
                }
                let Some(fname) = f.enclosed_name().and_then(|p| p.file_name().map(|s| s.to_owned())) else { continue };
                // Only what whisper-cli needs.
                let n = fname.to_string_lossy().to_lowercase();
                if !(n == "whisper-cli.exe" || n == "whisper.dll" || n.starts_with("ggml")) {
                    continue;
                }
                let mut of = std::fs::File::create(sd.join(&fname)).map_err(|e| format!("No se pudo escribir {n}: {e}"))?;
                std::io::copy(&mut f, &mut of).map_err(|e| format!("No se pudo escribir {n}: {e}"))?;
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;
    }

    let model_dest = stt_dir.join("ggml-base-q5_1.bin");
    if !model_dest.is_file() {
        let bytes = get("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin").await?;
        let tmp = model_dest.with_extension("part");
        std::fs::write(&tmp, &bytes).map_err(|e| format!("No se pudo guardar el modelo: {e}"))?;
        std::fs::rename(&tmp, &model_dest).map_err(|e| format!("No se pudo guardar el modelo: {e}"))?;
    }

    // The release zip needs the Visual C++ runtime: take it from the app's own copy when there is one.
    if let Some(exe_dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(|p| p.to_path_buf())) {
        for bundled in [exe_dir.join("_up_").join("SttWhisper"), exe_dir.join("resources").join("_up_").join("SttWhisper")] {
            for dll in ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "vcomp140.dll"] {
                let (src, dst) = (bundled.join(dll), stt_dir.join(dll));
                if src.is_file() && !dst.is_file() {
                    let _ = std::fs::copy(&src, &dst);
                }
            }
        }
    }
    Ok(())
}

/// "Instalar reconocimiento de voz": Whisper only (no Python), then checks that it starts.
#[tauri::command]
pub async fn install_whisper(state: State<'_, AppState>) -> CmdResult<VoiceRecognitionStatus> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|e| format!("Error cliente HTTP: {e}"))?;
    download_whisper(&client, &state.data_dir).await?;
    voice_recognition_status(state).await
}

/// Captures a single spoken Spanish voice command from a recorded WAV (app-selected mic)
/// using local offline `whisper.cpp` (high-accuracy Spanish neural STT) with automatic
/// fallback to Windows native `System.Speech.Recognition`.
#[tauri::command]
pub async fn listen_voice_command(
    state: State<'_, AppState>,
    timeout_secs: Option<u32>,
    wav_base64: Option<String>,
    stt_model: Option<String>,
    stt_prompt: Option<String>,
) -> CmdResult<String> {
    let secs = timeout_secs.unwrap_or(6).clamp(3, 12);
    // Words to expect now (names, rivals, the pit assistant's answers), from the app. ASCII only:
    // Windows hands the argument to whisper-cli in the ANSI code page, the accented letters arrived
    // as invalid UTF-8 and came back in the text ("neum\u{fffd}ticos").
    let prompt: String = stt_prompt
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii() && !c.is_ascii_control())
        .take(600)
        .collect::<String>()
        .trim()
        .to_string();
    let prompt = if prompt.is_empty() {
        "Ingeniero de pista de simracing: neumaticos, gomas, gasolina, energia virtual, boxes, vuelta rapida, posicion, lider, frenos, lluvia, danos, sanciones, ritmo, limites de pista.".to_string()
    } else {
        prompt
    };
    let data_dir = state.data_dir.clone();
    // "small": the larger model, if the user downloaded it; otherwise the one next to each whisper-cli.
    let small = (stt_model.as_deref() == Some("small")).then(|| whisper_small_path(&data_dir)).filter(|p| p.is_file());

    #[cfg(target_os = "windows")]
    {
        tokio::task::spawn_blocking(move || {
            use std::os::windows::process::CommandExt;
            use std::process::Command;

            let mut tmp_wav: Option<std::path::PathBuf> = None;
            if let Some(b64) = wav_base64.filter(|s| !s.trim().is_empty()) {
                use base64::Engine;
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(b64.trim())
                    .map_err(|e| format!("Error decodificando WAV del micrófono: {e}"))?;
                let ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_nanos())
                    .unwrap_or(0);
                let p = std::env::temp_dir().join(format!("mdt_mic_ptt_{ts}.wav"));
                std::fs::write(&p, &bytes).map_err(|e| format!("Error guardando WAV temporal: {e}"))?;
                tmp_wav = Some(p);
            }

            // Priority 1: Local offline Whisper.cpp (fast & accurate natural Spanish STT on CPU)
            let whispers = if tmp_wav.is_some() { find_whisper_stts(&data_dir) } else { Vec::new() };
            let mut whisper_error =
                if whispers.is_empty() { "Whisper no está instalado".to_string() } else { String::new() };
            for (whisper_cli, whisper_model) in whispers {
                let Some(ref wav_path) = tmp_wav else { break };
                let whisper_model = small.clone().unwrap_or(whisper_model);
                let whisper_threads = (std::thread::available_parallelism().map(|n| n.get()).unwrap_or(8) / 2)
                    .clamp(2, 4)
                    .to_string();
                let mut cmd = Command::new(&whisper_cli);
                cmd.args([
                    "-m",
                    &whisper_model.to_string_lossy(),
                    "-l",
                    "es",
                    "-f",
                    &wav_path.to_string_lossy(),
                    "--no-timestamps",
                    "-nt",
                    "-np",
                    "-t",
                    &whisper_threads,
                    "--prompt",
                    &prompt,
                ])
                // Below-normal priority + capped threads so Whisper never steals CPU frames from LMU.
                .creation_flags(0x0800_0000 | 0x0000_4000);
                if let Some(parent) = whisper_cli.parent() {
                    cmd.current_dir(parent);
                }
                if let Ok(out) = cmd.output() {
                    if out.status.success() {
                        let _ = std::fs::remove_file(wav_path);
                        let raw = String::from_utf8_lossy(&out.stdout);
                        let cleaned: String = raw
                            .lines()
                            .map(|l| l.trim())
                            .filter(|l| {
                                !l.is_empty()
                                    && !l.contains("[BLANK_AUDIO]")
                                    && !l.starts_with('[')
                                    && !l.starts_with('(')
                            })
                            .collect::<Vec<_>>()
                            .join(" ")
                            .trim()
                            .to_string();
                        set_stt_last("whisper", String::new());
                        return Ok(cleaned);
                    }
                    whisper_error = format!("{} terminó con {}", whisper_cli.display(), out.status);
                } else {
                    whisper_error = format!("no se pudo lanzar {}", whisper_cli.display());
                }
                eprintln!("[voz] {whisper_error}");
            }

            // Priority 2: Fallback to Windows native System.Speech.Recognition (es-ES)
            set_stt_last("windows", whisper_error);
            let input_setup = if let Some(ref p) = tmp_wav {
                let escaped = p.to_string_lossy().replace('\'', "''");
                format!("$rec.SetInputToWaveFile('{escaped}')\n$res = $rec.Recognize()")
            } else {
                format!(
                    "$rec.SetInputToDefaultAudioDevice()\n$rec.InitialSilenceTimeout = [TimeSpan]::FromSeconds({secs})\n$rec.BabbleTimeout = [TimeSpan]::FromSeconds(4)\n$rec.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(650)\n$res = $rec.Recognize([TimeSpan]::FromSeconds({secs}))"
                )
            };

            let ps_script = format!(
                r#"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$rec = $null
try {{
  $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine([System.Globalization.CultureInfo]::GetCultureInfo('es-ES'))
}} catch {{
  $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine
}}
$dict = New-Object System.Speech.Recognition.DictationGrammar
$rec.LoadGrammar($dict)
$choices = New-Object System.Speech.Recognition.Choices @(
  'cuál es el tiempo más rápido de la sesión',
  'vuelta rápida',
  'mejor tiempo',
  'mi mejor vuelta',
  'mi última vuelta',
  'mi ritmo',
  'cuánto queda',
  'cuántas vueltas quedan',
  'tiempo restante',
  'combustible',
  'cuánta gasolina tengo',
  'energía virtual',
  'cuándo paro en boxes',
  'estrategia',
  'cómo van los neumáticos',
  'cómo van las gomas',
  'desgaste de ruedas',
  'temperatura de frenos',
  'frenos',
  'posición',
  'quién va primero',
  'quién va líder',
  'a cuánto estoy del de delante',
  'quién viene detrás',
  'sanciones',
  'penalizaciones',
  'límites de pista',
  'banderas',
  'daños del coche',
  'cómo está el coche',
  'va a llover',
  'qué tiempo hace',
  'temperatura de pista',
  'informe de carrera',
  'resumen'
)
$gb = New-Object System.Speech.Recognition.GrammarBuilder
$gb.Culture = $rec.RecognizerInfo.Culture
$gb.Append($choices)
$g = New-Object System.Speech.Recognition.Grammar($gb)
$rec.LoadGrammar($g)
{input_setup}
if ($res -and $res.Text) {{
  Write-Output $res.Text
}}
$rec.Dispose()"#
            );

            let out = Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &ps_script])
                .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
                .output()
                .map_err(|e| format!("Error iniciando micrófono Windows: {e}"))?;

            if let Some(p) = tmp_wav {
                let _ = std::fs::remove_file(p);
            }

            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr);
                return Err(format!("Error reconocimiento de voz Windows: {}", err.chars().take(200).collect::<String>()));
            }
            let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
            Ok(text)
        })
        .await
        .map_err(|e| format!("Error hilo micrófono: {e}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (secs, wav_base64, data_dir);
        Err("Reconocimiento de voz nativo solo disponible en Windows".into())
    }
}

// =========================================================================
// APEXPIT: VOZ LOCAL (Qwen3-TTS 0.6B clonada · qwentts.cpp + Vulkan · Q6_K)
// =========================================================================

const QWEN3_SERVER_SCRIPT: &str = include_str!("../qwen3_tts_server.py");
const QWEN3_DEFAULT_ENDPOINT: &str = "http://127.0.0.1:18421";

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Qwen3VoiceProfile {
    pub name: String,
    pub dir: String,
    pub audio_file: String,
    pub has_audio: bool,
    pub has_transcript: bool,
    pub preloaded: bool,
    /// The voice's picture (`foto.jpg` in its folder) as a data URL, if it has one.
    pub photo: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Qwen3VoicesStatus {
    pub dir: String,
    pub endpoint: String,
    pub venv_found: bool,
    pub whisper_found: bool,
    pub server_running: bool,
    pub server_ready: bool,
    pub server_loading: bool,
    pub backend: String,
    pub gpu: String,
    pub dtype: String,
    pub model: String,
    pub error: String,
    pub cache_files: u32,
    pub cache_bytes: u64,
    pub profiles: Vec<Qwen3VoiceProfile>,
}

/// ApexPit, the voice engine (qwentts.cpp + Vulkan, see qwen3_tts_server.py): its programs ship with
/// the app in `ApexPit/bin`, found like SttWhisper (installed copy, then the repo in development).
pub(crate) fn find_apexpit_bin() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "windows")]
    let exe_name = "tts-server.exe";
    #[cfg(not(target_os = "windows"))]
    let exe_name = "tts-server";
    let mut dirs = Vec::new();
    if let Some(exe_dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(|p| p.to_path_buf())) {
        dirs.push(exe_dir.join("_up_").join("ApexPit").join("bin"));
        dirs.push(exe_dir.join("resources").join("_up_").join("ApexPit").join("bin"));
        dirs.push(exe_dir.join("ApexPit").join("bin"));
    }
    if let Some(root) = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        dirs.push(root.join("ApexPit").join("bin"));
    }
    dirs.into_iter().find(|d| d.join(exe_name).is_file())
}

fn resolve_qwen3_voices_dir(data_dir: &std::path::Path) -> std::path::PathBuf {
    // 1. Inside the project root (`<project>/VocesMDTQwen`) during development or if present
    if let Some(project_root) = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        if project_root.is_dir() {
            return project_root.join("VocesMDTQwen");
        }
    }
    // 2. Alongside the executable (`<exe_dir>/VocesMDTQwen`) for portable/installed builds
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            let candidate = exe_dir.join("VocesMDTQwen");
            if candidate.is_dir() || std::fs::create_dir_all(&candidate).is_ok() {
                return candidate;
            }
        }
    }
    // 3. Fallback if exe directory is read-only (e.g. Program Files)
    data_dir.join("VocesMDTQwen")
}

fn ensure_qwen3_voices_dir(data_dir: &std::path::Path) -> std::path::PathBuf {
    let dir = resolve_qwen3_voices_dir(data_dir);
    let _ = std::fs::create_dir_all(&dir);

    // No empty starter folders: the base voices (Sara, Clara, Carlos) arrive with their samples and
    // the driver's own voices are made with the wizard.
    let readme = dir.join("README.txt");
    if !readme.is_file() {
        let _ = std::fs::write(
            &readme,
            "=== MDT-HUD · VOCES DE REFERENCIA QWEN3-TTS 0.6B (CUDA / ROCm · FP16) ===\r\n\
             \r\n\
             Cada subcarpeta dentro de VocesMDTQwen es un perfil/voz distinto (ej: Sara, Clara, Carlos).\r\n\
             Puedes crear todas las subcarpetas que quieras.\r\n\
             \r\n\
             Dentro de cada carpeta de perfil coloca:\r\n\
               1. ref.wav  (audio limpio de 5 a 15 segundos de la voz que quieres clonar; también vale .mp3 o .flac)\r\n\
               2. ref.txt  (OPCIONAL pero recomendado: transcripción exacta de lo que dice ref.wav para máxima fidelidad)\r\n\
             \r\n\
             Al iniciar Qwen3-TTS 0.6B desde MDT-HUD, todos los perfiles se precargan automáticamente en VRAM\r\n\
             (en FP16 sobre CUDA o ROCm) para responder con latencia mínima.\r\n",
        );
    }

    dir
}

const VOICE_PHOTO: &str = "foto.jpg";
/// Pictures come already cropped and scaled by the app (256 px JPEG): anything far bigger is refused.
const VOICE_PHOTO_MAX_BYTES: usize = 1024 * 1024;

/// A voice's folder, only when `name` is a plain folder name that exists in the voices folder (never
/// a path, never the engine's or the installer's folders).
fn plain_voice_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.starts_with("__")
        && !name.contains(['/', '\\', ':'])
        && name != "ApexPit"
        && name != "bin"
}

fn voice_profile_dir(data_dir: &std::path::Path, name: &str) -> Result<std::path::PathBuf, String> {
    let name = name.trim();
    if !plain_voice_name(name) {
        return Err("Nombre de voz no válido.".into());
    }
    let voices_dir = resolve_qwen3_voices_dir(data_dir);
    let dir = voices_dir.join(name);
    if !dir.is_dir() || dir.parent() != Some(voices_dir.as_path()) {
        return Err(format!("No existe la voz «{name}»."));
    }
    Ok(dir)
}

/// Saves (or, with no image, removes) the picture of a voice. `image_base64`: JPEG bytes.
#[tauri::command]
pub fn set_qwen3_voice_photo(state: State<AppState>, profile_name: String, image_base64: Option<String>) -> CmdResult<()> {
    let dir = voice_profile_dir(&state.data_dir, &profile_name)?;
    let path = dir.join(VOICE_PHOTO);
    match image_base64.filter(|s| !s.trim().is_empty()) {
        None => {
            let _ = std::fs::remove_file(&path);
            Ok(())
        }
        Some(b64) => {
            use base64::Engine;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64.trim())
                .map_err(|e| format!("Imagen no válida: {e}"))?;
            if bytes.len() > VOICE_PHOTO_MAX_BYTES || !bytes.starts_with(&[0xFF, 0xD8]) {
                return Err("Imagen no válida.".into());
            }
            std::fs::write(&path, bytes).map_err(|e| format!("No se pudo guardar la foto: {e}"))
        }
    }
}

/// Deletes a voice: its folder (reference audio, text, picture and the phrases made with it).
#[tauri::command]
pub fn delete_qwen3_voice(state: State<AppState>, profile_name: String) -> CmdResult<()> {
    let dir = voice_profile_dir(&state.data_dir, &profile_name)?;
    std::fs::remove_dir_all(&dir).map_err(|e| format!("No se pudo borrar la voz: {e}"))
}

fn scan_qwen3_profiles(
    voices_dir: &std::path::Path,
    preloaded_set: &std::collections::HashSet<String>,
) -> Vec<Qwen3VoiceProfile> {
    let exts = ["wav", "mp3", "flac", "ogg", "m4a"];
    let mut profiles = Vec::new();
    if let Ok(entries) = std::fs::read_dir(voices_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
            if name.is_empty() || name.starts_with('.') || name.starts_with("__") || name == "ApexPit" || name == "bin" {
                continue;
            }
            let mut audio_file = String::new();
            for cand in ["ref.wav", "ref.flac", "ref.mp3", "ref.ogg"] {
                if p.join(cand).is_file() {
                    audio_file = cand.to_string();
                    break;
                }
            }
            if audio_file.is_empty() {
                if let Ok(sub) = std::fs::read_dir(&p) {
                    let mut files: Vec<std::path::PathBuf> = sub.flatten().map(|e| e.path()).collect();
                    files.sort();
                    for f in files {
                        if f.is_file() {
                            if let Some(ext) = f.extension().and_then(|e| e.to_str()) {
                                if exts.iter().any(|x| x.eq_ignore_ascii_case(ext)) {
                                    audio_file = f.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
                                    break;
                                }
                            }
                        }
                    }
                }
            }
            let has_transcript = p
                .join("ref.txt")
                .is_file()
                && std::fs::read_to_string(p.join("ref.txt"))
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false);
            let preloaded = preloaded_set.contains(&name);
            let photo = std::fs::read(p.join(VOICE_PHOTO)).ok().map(|b| {
                use base64::Engine;
                format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(b))
            });
            profiles.push(Qwen3VoiceProfile {
                photo,
                name,
                dir: p.to_string_lossy().to_string(),
                has_audio: !audio_file.is_empty(),
                audio_file,
                has_transcript,
                preloaded,
            });
        }
    }
    profiles.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    profiles
}

#[tauri::command]
pub async fn list_qwen3_voices(
    state: State<'_, AppState>,
    endpoint: Option<String>,
) -> CmdResult<Qwen3VoicesStatus> {
    let voices_dir = ensure_qwen3_voices_dir(&state.data_dir);
    migrate_voice_cache_packs(&voices_dir);
    let base = endpoint
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .unwrap_or_else(|| QWEN3_DEFAULT_ENDPOINT.to_string());

    let mut server_running = false;
    let mut server_ready = false;
    let mut server_loading = false;
    let mut backend = String::new();
    let mut gpu = String::new();
    let mut dtype = String::new();
    let mut model = "Qwen/Qwen3-TTS-12Hz-0.6B-Base".to_string();
    let mut error = String::new();
    let mut preloaded_set = std::collections::HashSet::new();

    if let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(800))
        .build()
    {
        if let Ok(resp) = client.get(format!("{base}/health")).send().await {
            if resp.status().is_success() {
                server_running = true;
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    server_ready = val.get("ready").and_then(|v| v.as_bool()).unwrap_or(false);
                    server_loading = val.get("loading").and_then(|v| v.as_bool()).unwrap_or(false);
                    backend = val.get("backend").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    gpu = val.get("gpu").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    dtype = val.get("dtype").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    if let Some(m) = val.get("model").and_then(|v| v.as_str()) {
                        model = m.to_string();
                    }
                    error = val.get("error").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    if let Some(arr) = val.get("cachedPrompts").and_then(|v| v.as_array()) {
                        for item in arr {
                            if let Some(s) = item.as_str() {
                                preloaded_set.insert(s.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    let profiles = scan_qwen3_profiles(&voices_dir, &preloaded_set);
    let mut cache_files: u32 = 0;
    let mut cache_bytes: u64 = 0;
    if let Ok(entries) = std::fs::read_dir(&voices_dir) {
        for entry in entries.flatten() {
            let cache_dir = entry.path().join(".cache");
            if cache_dir.is_dir() {
                if let Ok(files) = std::fs::read_dir(&cache_dir) {
                    for f in files.flatten() {
                        if let Ok(meta) = f.metadata() {
                            if meta.is_file() {
                                cache_files += 1;
                                cache_bytes += meta.len();
                            }
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    // "Installed" = Python for the server plus ApexPit's models (an older install has only the venv).
    let venv_found = voices_dir.join(".venv").join("Scripts").join("python.exe").is_file() && apexpit_models_ready(&voices_dir);
    #[cfg(not(target_os = "windows"))]
    let venv_found = voices_dir.join(".venv").join("bin").join("python").is_file() && apexpit_models_ready(&voices_dir);
    let whisper_found = find_whisper_stt(&state.data_dir).is_some();

    Ok(Qwen3VoicesStatus {
        dir: voices_dir.to_string_lossy().to_string(),
        endpoint: base,
        venv_found,
        whisper_found,
        server_running,
        server_ready,
        server_loading,
        backend,
        gpu,
        dtype,
        model,
        error,
        cache_files,
        cache_bytes,
        profiles,
    })
}


#[tauri::command]
pub async fn start_qwen3_tts_server(
    state: State<'_, AppState>,
    python_path: Option<String>,
    device: Option<String>,
    dtype: Option<String>,
    model_id: Option<String>,
    endpoint: Option<String>,
) -> CmdResult<Qwen3VoicesStatus> {
    let voices_dir = ensure_qwen3_voices_dir(&state.data_dir);
    let script_path = voices_dir.join("qwen3_tts_server.py");
    std::fs::write(&script_path, QWEN3_SERVER_SCRIPT)
        .map_err(|e| format!("No se pudo escribir qwen3_tts_server.py: {e}"))?;

    let base = endpoint
        .clone()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .unwrap_or_else(|| QWEN3_DEFAULT_ENDPOINT.to_string());

    // If already running, trigger /reload so any newly added reference audios are preloaded in VRAM
    if let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
    {
        if let Ok(r) = client.get(format!("{base}/health")).send().await {
            if r.status().is_success() {
                use sha2::Digest;
                let ours: String = sha2::Sha256::digest(QWEN3_SERVER_SCRIPT.as_bytes())
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>()[..16]
                    .to_string();
                let theirs = r
                    .json::<serde_json::Value>()
                    .await
                    .ok()
                    .and_then(|v| v.get("scriptSha").and_then(|s| s.as_str()).map(str::to_owned))
                    .unwrap_or_default();
                // Reuse it only if this app started it (it dies with the app) or it is not on this
                // PC. A local one left by an earlier run would outlive MDT-HUD again.
                if theirs == ours && (qwen3_child_alive() || !is_local_endpoint(&base)) {
                    let _ = client.post(format!("{base}/reload")).send().await;
                    return list_qwen3_voices(state, Some(base)).await;
                }
                // A server from an older MDT-HUD or an earlier run is still running: stop it so the
                // one started below runs this version and is tied to this app.
                let _ = client.post(format!("{base}/shutdown")).send().await;
                for _ in 0..20 {
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                    if client.get(format!("{base}/health")).send().await.is_err() {
                        break;
                    }
                }
            }
        }
    }

    let port: u16 = base
        .rsplit(':')
        .next()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(18421);

    let py = python_path
        .map(|s| s.trim().trim_matches('"').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            #[cfg(target_os = "windows")]
            let local_venv = voices_dir.join(".venv").join("Scripts").join("python.exe");
            #[cfg(not(target_os = "windows"))]
            let local_venv = voices_dir.join(".venv").join("bin").join("python");
            if local_venv.is_file() {
                local_venv.to_string_lossy().to_string()
            } else {
                "python".to_string()
            }
        });

    let dev = device.unwrap_or_else(|| "auto".to_string());
    let dt = dtype.unwrap_or_else(|| "fp16".to_string());
    let mdl = model_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Qwen/Qwen3-TTS-12Hz-0.6B-Base".to_string());

    let log_path = voices_dir.join("qwen3_server.log");
    let log_file = std::fs::File::create(&log_path).ok();
    let log_err = log_file.as_ref().and_then(|f| f.try_clone().ok());

    let mut cmd = std::process::Command::new(&py);
    cmd.arg(&script_path)
        .arg("--voices-dir")
        .arg(&voices_dir)
        .arg("--model")
        .arg(&mdl)
        .arg("--device")
        .arg(&dev)
        .arg("--dtype")
        .arg(&dt)
        .arg("--port")
        .arg(port.to_string())
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONUTF8", "1");
    if let Some(bin) = find_apexpit_bin() {
        cmd.arg("--apexpit-bin").arg(bin);
    }

    if let Some(f) = log_file {
        cmd.stdout(std::process::Stdio::from(f));
    }
    if let Some(f) = log_err {
        cmd.stderr(std::process::Stdio::from(f));
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW | CREATE_SUSPENDED: it joins the app's job before running (see below).
        cmd.creation_flags(0x0800_0000 | 0x0000_0004);
    }

    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "No se pudo iniciar Python ('{py}'): {e}. Pulsa «Instalar ApexPit» en Ajustes."
        )
    })?;
    // Tie the server (and the interpreter the venv's python.exe launches) to MDT-HUD: Windows
    // kills it whenever the app ends, closed normally, crashed or killed from the Task Manager.
    #[cfg(target_os = "windows")]
    {
        crate::llm_local::kill_with_app(&child);
        crate::llm_local::resume_suspended(child.id());
    }

    // Give the HTTP server 900ms to bind; if Python exited immediately (e.g. WindowsApps stub or missing module), surface log!
    tokio::time::sleep(std::time::Duration::from_millis(900)).await;
    if let Ok(Some(exit_status)) = child.try_wait() {
        let log_txt = std::fs::read_to_string(&log_path).unwrap_or_default();
        let snippet: String = log_txt.trim().chars().take(320).collect();
        return Err(format!(
            "El proceso Python terminó al iniciar (código {:?}): {}",
            exit_status.code(),
            if snippet.is_empty() {
                "Pulsa «Instalar ApexPit» en Ajustes para preparar la voz."
            } else {
                &snippet
            }
        ));
    }
    *QWEN3_CHILD.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);
    list_qwen3_voices(state, Some(base)).await
}

/// The Qwen3-TTS server this app started, if any.
static QWEN3_CHILD: std::sync::Mutex<Option<std::process::Child>> = std::sync::Mutex::new(None);

fn qwen3_child_alive() -> bool {
    let mut g = QWEN3_CHILD.lock().unwrap_or_else(|e| e.into_inner());
    match g.as_mut().map(|c| c.try_wait()) {
        Some(Ok(None)) => true,
        Some(_) => {
            *g = None;
            false
        }
        None => false,
    }
}

fn is_local_endpoint(base: &str) -> bool {
    let rest = base.split("://").nth(1).unwrap_or("").to_ascii_lowercase();
    ["127.0.0.1", "localhost", "0.0.0.0", "[::1]"].iter().any(|h| {
        rest.strip_prefix(h).is_some_and(|after| after.is_empty() || after.starts_with([':', '/']))
    })
}

#[cfg(test)]
mod qwen3_tests {
    use super::is_local_endpoint;

    #[test]
    fn local_endpoints() {
        assert!(is_local_endpoint("http://127.0.0.1:18421"));
        assert!(is_local_endpoint("http://localhost:18421"));
        assert!(is_local_endpoint("http://[::1]:18421"));
        assert!(!is_local_endpoint("http://192.168.1.20:18421"));
        assert!(!is_local_endpoint("http://localhost.example.com:18421"));
    }
}

#[tauri::command]
pub async fn stop_qwen3_tts_server(endpoint: Option<String>) -> CmdResult<()> {
    let base = endpoint
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .unwrap_or_else(|| QWEN3_DEFAULT_ENDPOINT.to_string());
    if let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
    {
        let _ = client.post(format!("{base}/shutdown")).send().await;
    }
    Ok(())
}

/// Deletes all cached `.wav` files in `VocesMDTQwen/<Profile>/.cache/` and asks the live server (if running) to clear its RAM cache.
#[tauri::command]
pub async fn clear_qwen3_cache(state: State<'_, AppState>, endpoint: Option<String>) -> CmdResult<u32> {
    let voices_dir = ensure_qwen3_voices_dir(&state.data_dir);
    let mut removed: u32 = 0;

    if let Ok(entries) = std::fs::read_dir(&voices_dir) {
        for entry in entries.flatten() {
            let cache_dir = entry.path().join(".cache");
            if cache_dir.is_dir() {
                if let Ok(files) = std::fs::read_dir(&cache_dir) {
                    for f in files.flatten() {
                        if f.path().is_file() && std::fs::remove_file(f.path()).is_ok() {
                            removed += 1;
                        }
                    }
                }
                let _ = std::fs::remove_dir(&cache_dir);
            }
        }
    }

    let base = endpoint
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .unwrap_or_else(|| QWEN3_DEFAULT_ENDPOINT.to_string());
    if let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
    {
        let _ = client.post(format!("{base}/reload")).send().await;
    }

    Ok(removed)
}

#[tauri::command]
pub async fn synthesize_qwen3_tts(
    state: State<'_, AppState>,
    text: String,
    profile: String,
    endpoint: Option<String>,
    language: Option<String>,
    background: Option<bool>,
) -> CmdResult<String> {
    let clean = text.trim().to_string();
    if clean.is_empty() {
        return Err("Texto vacío".into());
    }
    // A phrase that came generated inside an imported voice pack plays as is, server or not.
    let prof_dir = resolve_qwen3_voices_dir(&state.data_dir).join(profile.trim());
    if let Some(ogg) = imported_voice_phrase(&prof_dir, &clean) {
        use base64::Engine;
        return Ok(format!("data:audio/ogg;base64,{}", base64::engine::general_purpose::STANDARD.encode(ogg)));
    }
    let base = endpoint
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .unwrap_or_else(|| QWEN3_DEFAULT_ENDPOINT.to_string());

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| format!("Error del cliente HTTP de ApexPit: {e}"))?;

    let payload = serde_json::json!({
        "text": clean,
        "profile": profile,
        "language": language.unwrap_or_else(|| "Spanish".to_string()),
        // Pre-caching: the server lets any live spotter/PTT phrase go first.
        "background": background.unwrap_or(false),
    });

    let resp = client
        .post(format!("{base}/synthesize"))
        .header("Content-Type", "application/json")
        .body(payload.to_string())
        .send()
        .await
        .map_err(|e| format!("ApexPit no responde en {base} ({e}). Inícialo en Ajustes."))?;

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let err = resp.text().await.unwrap_or_default();
        return Err(format!("ApexPit: error HTTP {code}: {}", err.chars().take(240).collect::<String>()));
    }

    let wav_bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Error leyendo el audio de ApexPit: {e}"))?;

    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&wav_bytes);
    Ok(format!("data:audio/wav;base64,{b64}"))
}

/// Streams a Qwen3-TTS phrase to the webview while it is generated: `{"event":"start","sampleRate"}`,
/// then `{"event":"pcm","data":<base64 PCM s16le mono>}` per piece, then `{"event":"end"}`.
/// Resolves once the whole phrase has been forwarded. If the channel can no longer deliver (window
/// closed), the HTTP connection is dropped and the server stops generating. An interrupted phrase
/// still finishes and lands in the server cache.
#[tauri::command]
pub async fn stream_qwen3_tts(
    text: String,
    profile: String,
    endpoint: Option<String>,
    language: Option<String>,
    stream_id: Option<u64>,
    on_event: tauri::ipc::Channel<serde_json::Value>,
) -> CmdResult<()> {
    use base64::Engine;
    // Cancellable: a phrase nobody will play any more (interrupted, too late) closes its connection,
    // so the server stops generating it instead of making the next phrases wait behind it.
    let cancel = std::sync::Arc::new(tokio::sync::Notify::new());
    if let Some(id) = stream_id {
        qwen_streams().lock().unwrap_or_else(|e| e.into_inner()).insert(id, cancel.clone());
    }
    struct Unregister(Option<u64>);
    impl Drop for Unregister {
        fn drop(&mut self) {
            if let Some(id) = self.0 {
                qwen_streams().lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            }
        }
    }
    let _unregister = Unregister(stream_id);

    let clean = text.trim().to_string();
    if clean.is_empty() {
        return Err("Texto vacío".into());
    }
    let base = endpoint
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .unwrap_or_else(|| QWEN3_DEFAULT_ENDPOINT.to_string());
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| format!("Error del cliente HTTP de ApexPit: {e}"))?;
    let payload = serde_json::json!({
        "text": clean,
        "profile": profile,
        "language": language.unwrap_or_else(|| "Spanish".to_string()),
    });
    let send = client
        .post(format!("{base}/synthesize_stream"))
        .header("Content-Type", "application/json")
        .body(payload.to_string())
        .send();
    let mut resp = tokio::select! {
        r = send => r.map_err(|e| format!("ApexPit no responde en {base} ({e}). Inícialo en Ajustes."))?,
        _ = cancel.notified() => return Ok(()),
    };
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let err = resp.text().await.unwrap_or_default();
        return Err(format!("ApexPit: error HTTP {code}: {}", err.chars().take(240).collect::<String>()));
    }
    let sample_rate: u32 = resp
        .headers()
        .get("x-sample-rate")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .unwrap_or(24000);
    on_event
        .send(serde_json::json!({ "event": "start", "sampleRate": sample_rate }))
        .map_err(|e| e.to_string())?;

    // Network pieces can split a 16-bit sample: carry the odd byte over to the next one.
    let mut carry: Option<u8> = None;
    loop {
        let bytes = tokio::select! {
            r = resp.chunk() => match r.map_err(|e| format!("Error leyendo el audio de ApexPit: {e}"))? {
                Some(b) => b,
                None => break,
            },
            _ = cancel.notified() => return Ok(()),
        };
        let mut buf = Vec::with_capacity(bytes.len() + 1);
        buf.extend(carry.take());
        buf.extend_from_slice(&bytes);
        if buf.len() % 2 == 1 {
            carry = buf.pop();
        }
        if buf.is_empty() {
            continue;
        }
        let data = base64::engine::general_purpose::STANDARD.encode(&buf);
        // Webview gone or channel dropped: stop reading, which closes the connection.
        on_event
            .send(serde_json::json!({ "event": "pcm", "data": data }))
            .map_err(|e| e.to_string())?;
    }
    let _ = on_event.send(serde_json::json!({ "event": "end" }));
    Ok(())
}

fn qwen_streams() -> &'static std::sync::Mutex<std::collections::HashMap<u64, std::sync::Arc<tokio::sync::Notify>>> {
    static STREAMS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<u64, std::sync::Arc<tokio::sync::Notify>>>> =
        std::sync::OnceLock::new();
    STREAMS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// Stops a Qwen3-TTS stream started with `stream_qwen3_tts` (its phrase will not be played).
#[tauri::command]
pub fn cancel_qwen3_stream(stream_id: u64) {
    if let Some(n) = qwen_streams().lock().unwrap_or_else(|e| e.into_inner()).get(&stream_id) {
        n.notify_one();
    }
}

/// 1-Click Automatic Installer for MDT-QWEN (uv + Python 3.12 + PyTorch CUDA/ROCm + qwen-tts + soundfile)
/// AND local offline Whisper.cpp Spanish STT if not installed yet!
const APEXPIT_GGUF_BASE: &str = "https://huggingface.co/Serveurperso/Qwen3-TTS-GGUF/resolve/main";
pub(crate) const APEXPIT_TALKER: &str = "qwen-talker-0.6b-base-Q6_K.gguf";
pub(crate) const APEXPIT_CODEC: &str = "qwen-tokenizer-12hz-Q8_0.gguf";

/// Where the installer puts ApexPit's models (the server looks there).
pub(crate) fn apexpit_models_dir(voices_dir: &std::path::Path) -> std::path::PathBuf {
    voices_dir.join("ApexPit").join("models")
}

pub(crate) fn apexpit_models_ready(voices_dir: &std::path::Path) -> bool {
    let dir = apexpit_models_dir(voices_dir);
    dir.join(APEXPIT_TALKER).is_file() && dir.join(APEXPIT_CODEC).is_file()
}

/// Streams a download to `dest` (through `dest.part`), reporting (done, total) bytes.
async fn download_to_file(
    client: &reqwest::Client,
    url: &str,
    dest: &std::path::Path,
    mut on_progress: impl FnMut(u64, u64),
) -> Result<(), String> {
    use std::io::Write;
    let mut resp = client.get(url).send().await.map_err(|e| format!("Descarga fallida ({url}): {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Descarga fallida ({url}): HTTP {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);
    let part = dest.with_extension("part");
    let mut file = std::fs::File::create(&part).map_err(|e| format!("No se pudo crear {}: {e}", part.display()))?;
    let mut done: u64 = 0;
    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("Descarga cortada ({url}): {e}"))? {
        file.write_all(&chunk).map_err(|e| format!("No se pudo escribir {}: {e}", part.display()))?;
        done += chunk.len() as u64;
        on_progress(done, total);
    }
    file.flush().map_err(|e| e.to_string())?;
    drop(file);
    if total > 0 && done != total {
        let _ = std::fs::remove_file(&part);
        return Err(format!("Descarga incompleta ({url}): {done} de {total} bytes"));
    }
    std::fs::rename(&part, dest).map_err(|e| format!("No se pudo guardar {}: {e}", dest.display()))
}

async fn install_apexpit_models(
    client: &reqwest::Client,
    voices_dir: &std::path::Path,
    emit_prog: &impl Fn(&str, &str, u8),
) -> Result<(), String> {
    let dir = apexpit_models_dir(voices_dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("No se pudo crear {}: {e}", dir.display()))?;
    let mb = |b: u64| b / 1_048_576;

    let codec = dir.join(APEXPIT_CODEC);
    if !codec.is_file() {
        let mut last = u64::MAX;
        download_to_file(client, &format!("{APEXPIT_GGUF_BASE}/{APEXPIT_CODEC}"), &codec, |d, t| {
            if mb(d) / 10 != last {
                last = mb(d) / 10;
                let pct = if t > 0 { 35 + (d * 10 / t) as u8 } else { 35 };
                emit_prog("models", &format!("Descargando el códec de ApexPit: {} de {} MB...", mb(d), mb(t)), pct);
            }
        })
        .await?;
    }

    let talker = dir.join(APEXPIT_TALKER);
    if !talker.is_file() {
        let bf16_name = "qwen-talker-0.6b-base-BF16.gguf";
        let bf16 = dir.join(bf16_name);
        if !bf16.is_file() {
            let mut last = u64::MAX;
            download_to_file(client, &format!("{APEXPIT_GGUF_BASE}/{bf16_name}"), &bf16, |d, t| {
                if mb(d) / 20 != last {
                    last = mb(d) / 20;
                    let pct = if t > 0 { 45 + (d * 35 / t) as u8 } else { 45 };
                    emit_prog("models", &format!("Descargando el modelo de voz: {} de {} MB...", mb(d), mb(t)), pct);
                }
            })
            .await?;
        }
        emit_prog("models", "Preparando el modelo de voz (compresión a 6 bits)...", 82);
        let bin = find_apexpit_bin().ok_or("No se encuentran los programas de ApexPit: reinstala MDT-HUD.")?;
        let (bf, out) = (bf16.clone(), talker.clone());
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            #[cfg(target_os = "windows")]
            let exe = bin.join("quantize.exe");
            #[cfg(not(target_os = "windows"))]
            let exe = bin.join("quantize");
            let tmp = out.with_extension("part");
            let mut cmd = std::process::Command::new(&exe);
            cmd.arg(&bf).arg(&tmp).arg("Q6_K").current_dir(&bin);
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            let res = cmd.output().map_err(|e| format!("No se pudo comprimir el modelo: {e}"))?;
            if !res.status.success() || !tmp.is_file() {
                let _ = std::fs::remove_file(&tmp);
                return Err(format!(
                    "No se pudo comprimir el modelo: {}",
                    String::from_utf8_lossy(&res.stderr).chars().take(240).collect::<String>()
                ));
            }
            std::fs::rename(&tmp, &out).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(&bf);
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;
    }
    Ok(())
}

#[tauri::command]
pub async fn install_mdt_qwen(
    app: AppHandle,
    state: State<'_, AppState>,
    gpu_pref: Option<String>,
    endpoint: Option<String>,
) -> CmdResult<Qwen3VoicesStatus> {
    let voices_dir = ensure_qwen3_voices_dir(&state.data_dir);
    let data_dir = state.data_dir.clone();

    let emit_prog = |stage: &str, msg: &str, pct: u8| {
        let _ = app.emit(
            "mdt-qwen-install-progress",
            serde_json::json!({ "stage": stage, "message": msg, "percent": pct }),
        );
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|e| format!("Error cliente HTTP: {e}"))?;

    // ApexPit runs on any GPU through Vulkan: no vendor-specific install any more.
    let _ = gpu_pref;

    // 2. Locate or download standalone `uv.exe` into VocesMDTQwen/bin/uv.exe (no shell restart needed!)
    let bin_dir = voices_dir.join("bin");
    let _ = std::fs::create_dir_all(&bin_dir);
    #[cfg(target_os = "windows")]
    let local_uv = bin_dir.join("uv.exe");
    #[cfg(not(target_os = "windows"))]
    let local_uv = bin_dir.join("uv");

    let mut uv_bin: Option<std::path::PathBuf> = None;
    if local_uv.is_file() {
        uv_bin = Some(local_uv.clone());
    } else if let Ok(path_var) = std::env::var("PATH") {
        #[cfg(target_os = "windows")]
        let uv_name = "uv.exe";
        #[cfg(not(target_os = "windows"))]
        let uv_name = "uv";
        for d in std::env::split_paths(&path_var) {
            let p = d.join(uv_name);
            if p.is_file() {
                uv_bin = Some(p);
                break;
            }
        }
    }
    #[cfg(target_os = "windows")]
    if uv_bin.is_none() {
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            let winget_uv = std::path::PathBuf::from(local_app)
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join("uv.exe");
            if winget_uv.is_file() {
                uv_bin = Some(winget_uv);
            }
        }
    }

    let uv_path = if let Some(p) = uv_bin {
        p
    } else {
        emit_prog("uv", "Descargando gestor Python ultrarrápido (uv)...", 12);
        #[cfg(target_os = "windows")]
        let uv_url = "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip";
        #[cfg(not(target_os = "windows"))]
        let uv_url = "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-unknown-linux-gnu.tar.gz";

        let resp = client
            .get(uv_url)
            .send()
            .await
            .map_err(|e| format!("Error descargando uv: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Error HTTP {} descargando uv", resp.status().as_u16()));
        }
        let bytes = resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
        let target_bin = bin_dir.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))
                .map_err(|e| format!("ZIP uv inválido: {e}"))?;
            for i in 0..archive.len() {
                let mut f = archive.by_index(i).map_err(|e| e.to_string())?;
                if let Some(name) = f.enclosed_name().and_then(|p| p.file_name().map(|s| s.to_owned())) {
                    let out = target_bin.join(name);
                    if !f.is_dir() {
                        let mut of = std::fs::File::create(&out).map_err(|e| e.to_string())?;
                        std::io::copy(&mut f, &mut of).map_err(|e| e.to_string())?;
                    }
                }
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;
        local_uv
    };

    // 3. Create VocesMDTQwen/.venv (Python 3.12)
    let venv_dir = voices_dir.join(".venv");
    #[cfg(target_os = "windows")]
    let venv_py = venv_dir.join("Scripts").join("python.exe");
    #[cfg(not(target_os = "windows"))]
    let venv_py = venv_dir.join("bin").join("python");

    if !venv_py.is_file() {
        emit_prog("venv", "Creando entorno Python 3.12 en VocesMDTQwen/.venv...", 25);
        let uv_c = uv_path.clone();
        let vd = venv_dir.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let mut cmd = std::process::Command::new(&uv_c);
            cmd.args(["venv", &vd.to_string_lossy(), "--python", "3.12"]);
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            let out = cmd.output().map_err(|e| format!("Error creando .venv: {e}"))?;
            if !out.status.success() {
                return Err(format!(
                    "uv venv falló: {}",
                    String::from_utf8_lossy(&out.stderr).chars().take(240).collect::<String>()
                ));
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;
    }

    // 4. The server needs only numpy + soundfile (reads the voices, writes the WAVs and packs).
    emit_prog("python", "Instalando numpy y soundfile (unos 40 MB)...", 30);
    {
        let uv_c = uv_path.clone();
        let py_c = venv_py.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let mut cmd = std::process::Command::new(&uv_c);
            cmd.args(["pip", "install", "--python", &py_c.to_string_lossy(), "numpy", "soundfile"]);
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            let out = cmd.output().map_err(|e| format!("Error instalando numpy/soundfile: {e}"))?;
            if !out.status.success() {
                return Err(format!(
                    "Error instalando numpy/soundfile: {}",
                    String::from_utf8_lossy(&out.stderr).chars().take(260).collect::<String>()
                ));
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;
    }

    // 5. ApexPit models (Qwen3-TTS 0.6B Base, Apache-2.0, GGUF): the talker comes in BF16 and is
    //    quantized here to Q6_K (the smallest that still ends its phrases), the codec in Q8_0.
    install_apexpit_models(&client, &voices_dir, &emit_prog).await?;

    // 6. Install local offline Whisper.cpp Spanish STT if missing
    if find_whisper_stt(&data_dir).is_none() {
        emit_prog("whisper", "Instalando Whisper STT español offline (68 MB)...", 88);
        let _ = download_whisper(&client, &data_dir).await;
    }

    emit_prog("done", "✓ ApexPit + Whisper STT instalados y listos", 100);
    list_qwen3_voices(state, endpoint).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Qwen3VoiceBundle {
    pub profile_name: String,
    pub audio_file: String,
    pub audio_base64: String,
    pub ref_text: String,
}

/// Reads a profile's `ref.wav` (or `.mp3`/`.flac`) + optional `ref.txt` as base64 so it can be exported inside a portable `.mdtvoice.json` pack.
#[tauri::command]
pub fn read_qwen3_voice_bundle(state: State<AppState>, profile_name: String) -> CmdResult<Qwen3VoiceBundle> {
    let clean_name: String = profile_name
        .trim()
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-' || *c == ' ')
        .collect();
    if clean_name.is_empty() {
        return Err("Nombre de perfil no válido".into());
    }
    let voices_dir = ensure_qwen3_voices_dir(&state.data_dir);
    let prof_dir = voices_dir.join(&clean_name);
    if !prof_dir.is_dir() {
        return Err(format!("No existe la carpeta de voz VocesMDTQwen/{clean_name}"));
    }

    let mut audio_path: Option<std::path::PathBuf> = None;
    for cand in ["ref.wav", "ref.flac", "ref.mp3", "ref.ogg"] {
        let p = prof_dir.join(cand);
        if p.is_file() {
            audio_path = Some(p);
            break;
        }
    }
    if audio_path.is_none() {
        if let Ok(entries) = std::fs::read_dir(&prof_dir) {
            for e in entries.flatten() {
                let p = e.path();
                if p.is_file() {
                    if let Some(ext) = p.extension().and_then(|s| s.to_str()) {
                        if ["wav", "mp3", "flac", "ogg", "m4a"].iter().any(|x| x.eq_ignore_ascii_case(ext)) {
                            audio_path = Some(p);
                            break;
                        }
                    }
                }
            }
        }
    }
    let audio_p = audio_path.ok_or_else(|| format!("La carpeta VocesMDTQwen/{clean_name} no contiene ningún audio de referencia."))?;
    let bytes = std::fs::read(&audio_p).map_err(|e| format!("Error leyendo audio de referencia: {e}"))?;
    use base64::Engine;
    let audio_base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let audio_file = audio_p.file_name().and_then(|s| s.to_str()).unwrap_or("ref.wav").to_string();
    let ref_text = std::fs::read_to_string(prof_dir.join("ref.txt")).unwrap_or_default().trim().to_string();

    Ok(Qwen3VoiceBundle {
        profile_name: clean_name,
        audio_file,
        audio_base64,
        ref_text,
    })
}

/// Writes an imported voice bundle (`ref.wav` + optional `ref.txt`) into `VocesMDTQwen/<profile_name>/`.
#[tauri::command]
pub fn write_qwen3_voice_bundle(
    state: State<AppState>,
    profile_name: String,
    audio_file: String,
    audio_base64: String,
    ref_text: Option<String>,
    cache_pack: Option<serde_json::Value>,
) -> CmdResult<String> {
    let clean_name: String = profile_name
        .trim()
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-' || *c == ' ')
        .collect();
    if clean_name.is_empty() {
        return Err("Nombre de perfil no válido".into());
    }
    let clean_file: String = audio_file
        .trim()
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-' || *c == '.')
        .collect();
    let final_file = if clean_file.is_empty() { "ref.wav".to_string() } else { clean_file };

    let voices_dir = ensure_qwen3_voices_dir(&state.data_dir);
    let prof_dir = voices_dir.join(&clean_name);
    std::fs::create_dir_all(&prof_dir).map_err(|e| format!("Error creando carpeta de perfil: {e}"))?;

    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(audio_base64.trim())
        .map_err(|e| format!("Error decodificando audio del paquete: {e}"))?;
    std::fs::write(prof_dir.join(&final_file), &bytes)
        .map_err(|e| format!("Error guardando audio importado: {e}"))?;

    if let Some(txt) = ref_text.filter(|s| !s.trim().is_empty()) {
        let _ = std::fs::write(prof_dir.join("ref.txt"), txt.trim());
    }
    // Phrases already generated with this voice (Ogg/Opus + text): saved as audio files in
    // `frases/`, which the app plays without the Qwen server and the server files into its cache.
    if let Some(pack) = cache_pack {
        unpack_voice_phrases(&prof_dir, &pack)?;
    }
    Ok(clean_name)
}

const VOICE_PHRASES_DIR: &str = "frases";
const VOICE_PHRASES_INDEX: &str = "index.json";

fn voice_phrase_file(text: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(text.trim().as_bytes());
    let hex: String = digest.iter().take(10).map(|b| format!("{b:02x}")).collect();
    format!("{hex}.ogg")
}

/// Writes the `items` of a voice pack (`{text, ogg}`, Ogg/Opus in base64) into
/// `<profile>/frases/<hash>.ogg`, with `frases/index.json` mapping each text to its file.
fn unpack_voice_phrases(prof_dir: &std::path::Path, pack: &serde_json::Value) -> Result<usize, String> {
    use base64::Engine;
    let Some(items) = pack.get("items").and_then(|i| i.as_array()).filter(|i| !i.is_empty()) else {
        return Ok(0);
    };
    let dir = prof_dir.join(VOICE_PHRASES_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Error creando {}: {e}", dir.display()))?;
    let index_path = dir.join(VOICE_PHRASES_INDEX);
    let mut index: serde_json::Map<String, serde_json::Value> = std::fs::read_to_string(&index_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let mut written = 0;
    for item in items {
        let (Some(text), Some(ogg)) = (item.get("text").and_then(|t| t.as_str()), item.get("ogg").and_then(|o| o.as_str())) else {
            continue;
        };
        let text = text.trim();
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(ogg.trim()) else { continue };
        if text.is_empty() || bytes.is_empty() {
            continue;
        }
        let file = voice_phrase_file(text);
        std::fs::write(dir.join(&file), &bytes).map_err(|e| format!("Error guardando audio de frase: {e}"))?;
        index.insert(text.to_string(), serde_json::Value::String(file));
        written += 1;
    }
    std::fs::write(&index_path, serde_json::to_string_pretty(&index).unwrap_or_default())
        .map_err(|e| format!("Error guardando {}: {e}", index_path.display()))?;
    Ok(written)
}

/// Packs imported before the phrases were unpacked left `<profile>/cache_pack.json`: unpack them.
fn migrate_voice_cache_packs(voices_dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(voices_dir) else { return };
    for entry in entries.flatten() {
        let pack_path = entry.path().join("cache_pack.json");
        if !pack_path.is_file() {
            continue;
        }
        let Ok(pack) = std::fs::read_to_string(&pack_path).map_err(|_| ()).and_then(|s| serde_json::from_str::<serde_json::Value>(&s).map_err(|_| ())) else {
            continue;
        };
        match unpack_voice_phrases(&entry.path(), &pack) {
            Ok(_) => {
                let _ = std::fs::remove_file(&pack_path);
            }
            Err(e) => eprintln!("[voz] no se pudo desempaquetar {}: {e}", pack_path.display()),
        }
    }
}

/// How a phrase is matched when it is not written exactly the same: no markdown, single spaces,
/// lower case (the key of the ElevenLabs packs, `packKey` in elevenPack.ts).
fn voice_phrase_key(text: &str) -> String {
    let plain: String = text.chars().filter(|c| !matches!(c, '*' | '_' | '`' | '#')).collect();
    plain.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// The recorded audio of this phrase for a profile, if its `frases/` folder has it. An entry is
/// one file or a list of takes (one is picked at random).
fn imported_voice_phrase(prof_dir: &std::path::Path, text: &str) -> Option<Vec<u8>> {
    let dir = prof_dir.join(VOICE_PHRASES_DIR);
    let index: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join(VOICE_PHRASES_INDEX)).ok()?).ok()?;
    let index = index.as_object()?;
    let entry = index.get(text.trim()).or_else(|| {
        let key = voice_phrase_key(text);
        index.iter().find(|(t, _)| voice_phrase_key(t) == key).map(|(_, v)| v)
    })?;
    let file = match entry {
        serde_json::Value::Array(takes) if !takes.is_empty() => {
            let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
            takes[nanos as usize % takes.len()].as_str()?
        }
        other => other.as_str()?,
    };
    if file.contains(['/', '\\']) || file.contains("..") {
        return None;
    }
    std::fs::read(dir.join(file)).ok()
}

/// The recorded audio (data URL) of the first of `texts` that the profile has in `frases/`, or
/// null: lets the app play a voice's recorded phrases without the server, streaming or not.
#[tauri::command]
pub fn qwen3_voice_phrase(state: State<'_, AppState>, profile: String, texts: Vec<String>) -> Option<String> {
    use base64::Engine;
    let name = profile.trim();
    if name.is_empty() || name.contains(['/', '\\']) || name.contains("..") {
        return None;
    }
    let prof_dir = resolve_qwen3_voices_dir(&state.data_dir).join(name);
    let audio = texts.iter().find_map(|t| imported_voice_phrase(&prof_dir, t))?;
    let mime = if audio.starts_with(b"OggS") { "audio/ogg" } else if audio.starts_with(b"RIFF") { "audio/wav" } else { "audio/mpeg" };
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(audio)))
}

/// Asks the running Qwen server for the cached audio of `texts` with this voice (Ogg/Opus, base64),
/// to travel inside a `.mdtvoice.json` pack.
#[tauri::command]
pub async fn export_qwen3_cache(
    profile_name: String,
    texts: Vec<String>,
    endpoint: Option<String>,
) -> CmdResult<serde_json::Value> {
    let base = endpoint
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .unwrap_or_else(|| QWEN3_DEFAULT_ENDPOINT.to_string());
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(180))
        .build()
        .map_err(|e| format!("Error del cliente HTTP de ApexPit: {e}"))?;
    let payload = serde_json::json!({ "profile": profile_name, "language": "Spanish", "texts": texts });
    let resp = client
        .post(format!("{base}/export_cache"))
        .header("Content-Type", "application/json")
        .body(payload.to_string())
        .send()
        .await
        .map_err(|e| format!("ApexPit no responde en {base} ({e})."))?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let err = resp.text().await.unwrap_or_default();
        return Err(format!("ApexPit: error HTTP {code}: {}", err.chars().take(240).collect::<String>()));
    }
    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Respuesta de ApexPit no válida: {e}"))
}

#[tauri::command]
pub fn update_native_fx(
    state: State<'_, AppState>,
    params: crate::fx_engine::NativeFxParams,
) {
    state.fx.update_params(params);
}

/// Opens %APPDATA%\MDT-HUD\RadioLog in the file explorer (Radio → «Abrir el registro»).
#[tauri::command]
pub fn open_radio_log_folder(state: State<'_, AppState>) -> CmdResult<String> {
    let dir = state.data_dir.join("RadioLog");
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer").arg(&dir).spawn();
    }
    Ok(dir.to_string_lossy().into_owned())
}

/// One radio exchange (what the driver said, how MDT IA read it, the answer) appended to
/// %APPDATA%\MDT-HUD\RadioLog\radio_<day>.log, to find the questions it does not understand.
/// Keeps the last 15 days.
#[tauri::command]
pub fn radio_log_append(state: State<'_, AppState>, day: String, line: String) {
    use std::io::Write;
    let day: String = day.chars().filter(|c| c.is_ascii_digit() || *c == '-').take(10).collect();
    if day.is_empty() {
        return;
    }
    let dir = state.data_dir.join("RadioLog");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let path = dir.join(format!("radio_{day}.log"));
    let new_file = !path.exists();
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{}", line.replace(['\r', '\n'], " "));
    }
    if new_file {
        let mut logs: Vec<_> = std::fs::read_dir(&dir)
            .map(|r| r.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "log")).collect())
            .unwrap_or_default();
        logs.sort();
        while logs.len() > 15 {
            let _ = std::fs::remove_file(logs.remove(0));
        }
    }
}

/// FX ON/OFF from a wheel button, the voice or a menu: reaches the engine even while the overlay is hidden.
#[tauri::command]
pub fn fx_set_enabled(state: State<'_, AppState>, enabled: bool) {
    state.fx.set_enabled(enabled);
}

#[tauri::command]
pub fn get_native_fx_status(
    state: State<'_, AppState>,
) -> crate::fx_engine::NativeFxStatus {
    state.fx.get_status()
}

#[tauri::command]
pub fn load_native_fx_lut(
    state: State<'_, AppState>,
    name: String,
    content: String,
) -> CmdResult<u32> {
    state.fx.load_cube_lut_text(name, &content)
}

#[tauri::command]
pub fn clear_native_fx_lut(state: State<'_, AppState>) {
    state.fx.clear_cube_lut();
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FxCubeLutEntry {
    pub name: String,
    pub path: String,
}

fn find_fx_presets_dirs(data_dir: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut push_unique = |p: PathBuf| {
        if let Ok(canon) = std::fs::canonicalize(&p) {
            if !dirs.contains(&canon) {
                dirs.push(canon);
            }
        } else if p.is_dir() && !dirs.contains(&p) {
            dirs.push(p);
        }
    };

    // 1. User app data folder (create if absent so user always has a writable folder)
    let app_presets = data_dir.join("MDT-FX-Presets");
    let _ = std::fs::create_dir_all(&app_presets);
    push_unique(app_presets);

    // 2. Next to current working directory & up to 2 parent folders (dev/portable builds)
    if let Ok(mut cur) = std::env::current_dir() {
        for _ in 0..3 {
            let cand = cur.join("MDT-FX-Presets");
            if cand.is_dir() {
                push_unique(cand);
            }
            if !cur.pop() {
                break;
            }
        }
    }

    // 3. Next to executable & parent
    if let Ok(exe) = std::env::current_exe() {
        if let Some(mut cur) = exe.parent().map(|p| p.to_path_buf()) {
            for _ in 0..3 {
                let cand = cur.join("MDT-FX-Presets");
                if cand.is_dir() {
                    push_unique(cand);
                }
                if !cur.pop() {
                    break;
                }
            }
        }
    }

    dirs
}

#[tauri::command]
pub fn list_fx_cube_luts(state: State<'_, AppState>) -> Vec<FxCubeLutEntry> {
    let mut out: Vec<FxCubeLutEntry> = Vec::new();
    let mut seen_names = std::collections::HashSet::<String>::new();

    for dir in find_fx_presets_dirs(&state.data_dir) {
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                if p.is_file() {
                    if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                        if ext.eq_ignore_ascii_case("cube") {
                            let file_name = p
                                .file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("LUT.cube")
                                .to_string();
                            let key = file_name.to_lowercase();
                            if seen_names.insert(key) {
                                out.push(FxCubeLutEntry {
                                    name: file_name,
                                    path: p.to_string_lossy().into_owned(),
                                });
                            }
                        }
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

#[tauri::command]
pub fn load_fx_cube_lut_file(
    state: State<'_, AppState>,
    path: String,
) -> CmdResult<(String, u32)> {
    let p = PathBuf::from(&path);
    let content = std::fs::read_to_string(&p)
        .map_err(|e| format!("No se pudo leer el archivo .cube: {e}"))?;
    let name = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Custom.cube")
        .to_string();
    let size = state.fx.load_cube_lut_text(name.clone(), &content)?;
    Ok((name, size))
}

#[tauri::command]
pub fn open_fx_presets_folder(state: State<'_, AppState>) -> CmdResult<String> {
    let dirs = find_fx_presets_dirs(&state.data_dir);
    // Prefer workspace/portable MDT-FX-Presets if it has files, else app data folder
    let target = dirs
        .iter()
        .find(|d| {
            std::fs::read_dir(d)
                .map(|mut rd| rd.next().is_some())
                .unwrap_or(false)
        })
        .cloned()
        .unwrap_or_else(|| state.data_dir.join("MDT-FX-Presets"));
    let _ = std::fs::create_dir_all(&target);
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer").arg(&target).spawn();
    }
    Ok(target.to_string_lossy().into_owned())
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedCubeLut {
    pub name: String,
    pub path: String,
    pub size: u32,
}

#[tauri::command]
pub fn save_fx_cube_lut_file(
    state: State<'_, AppState>,
    name: String,
    content: String,
) -> CmdResult<SavedCubeLut> {
    let clean_stem: String = name
        .trim()
        .trim_end_matches(".cube")
        .trim_end_matches(".CUBE")
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim()
        .to_string();
    let file_name = if clean_stem.is_empty() {
        "MDT-Custom-LUT.cube".to_string()
    } else {
        format!("{clean_stem}.cube")
    };

    let dirs = find_fx_presets_dirs(&state.data_dir);
    let target_dir = dirs
        .iter()
        .find(|d| {
            std::fs::read_dir(d)
                .map(|mut rd| rd.next().is_some())
                .unwrap_or(false)
        })
        .cloned()
        .unwrap_or_else(|| state.data_dir.join("MDT-FX-Presets"));
    std::fs::create_dir_all(&target_dir)
        .map_err(|e| format!("No se pudo crear la carpeta MDT-FX-Presets: {e}"))?;

    let full_path = target_dir.join(&file_name);
    // Validate & upload to GPU first so we never write a broken .cube
    let size = state.fx.load_cube_lut_text(file_name.clone(), &content)?;
    std::fs::write(&full_path, content.as_bytes())
        .map_err(|e| format!("No se pudo guardar el archivo .cube: {e}"))?;

    Ok(SavedCubeLut {
        name: file_name,
        path: full_path.to_string_lossy().into_owned(),
        size,
    })
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FxPresetFileEntry {
    pub name: String,
    pub category: String,
    pub path: String,
}

fn scan_fx_presets_recursive(
    root: &Path,
    cur: &Path,
    out: &mut Vec<FxPresetFileEntry>,
    seen: &mut std::collections::HashSet<String>,
) {
    if let Ok(rd) = std::fs::read_dir(cur) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() {
                scan_fx_presets_recursive(root, &p, out, seen);
            } else if p.is_file() {
                let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if fname.to_lowercase().ends_with(".mdtfx.json") {
                    let display = fname
                        .strip_suffix(".mdtfx.json")
                        .or_else(|| fname.strip_suffix(".MDTFX.JSON"))
                        .unwrap_or(fname)
                        .to_string();
                    let rel_cat = cur
                        .strip_prefix(root)
                        .ok()
                        .and_then(|r| r.to_str())
                        .unwrap_or("")
                        .replace('\\', "/");
                    let category = if rel_cat.is_empty() {
                        "General".to_string()
                    } else {
                        rel_cat
                    };
                    let key = format!("{}/{}", category.to_lowercase(), display.to_lowercase());
                    if seen.insert(key) {
                        out.push(FxPresetFileEntry {
                            name: display,
                            category,
                            path: p.to_string_lossy().into_owned(),
                        });
                    }
                }
            }
        }
    }
}

#[tauri::command]
pub fn list_fx_preset_files(state: State<'_, AppState>) -> Vec<FxPresetFileEntry> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for dir in find_fx_presets_dirs(&state.data_dir) {
        scan_fx_presets_recursive(&dir, &dir, &mut out, &mut seen);
    }
    out.sort_by(|a, b| {
        a.category
            .to_lowercase()
            .cmp(&b.category.to_lowercase())
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    out
}

#[tauri::command]
pub fn read_fx_preset_file(path: String) -> CmdResult<String> {
    std::fs::read_to_string(&path)
        .map(|s| s.trim_start_matches('\u{feff}').to_string())
        .map_err(|e| format!("No se pudo leer el preset: {e}"))
}

#[tauri::command]
pub fn update_audio3d(
    state: State<'_, AppState>,
    params: crate::audio3d_engine::Audio3DParams,
) {
    state.audio3d.update_params(params);
}

#[tauri::command]
pub fn get_audio3d_status(
    state: State<'_, AppState>,
) -> crate::audio3d_engine::Audio3DStatus {
    state.audio3d.get_status()
}

// =========================================================================
// DLSSNR-AMD (NVIDIA DLSS 5 NEURAL RENDERING ON AMD RDNA4/RDNA3 VIA VULKAN ACO)
// 100% EXTERNAL INSIDE MDT-HUD'S OWN DX11 SWAPCHAIN (0% EAC RISK)
// =========================================================================

#[tauri::command]
pub fn get_dlssnr_status() -> crate::dlssnr_amd::DlssNrStatus {
    crate::dlssnr_amd::get_status()
}

#[tauri::command]
pub async fn install_dlssnr_amd(
    package_dir: Option<String>,
    nvngx_dll: Option<String>,
) -> CmdResult<crate::dlssnr_amd::DlssNrStatus> {
    if crate::dlssnr_amd::is_nvidia_tier(&crate::dlssnr_amd::gpu_info().1) {
        return Err("En NVIDIA no hace falta instalar el paquete DLSSNR-AMD: elige tu nvngx_dlssnr.dll y activa DLSS 5.".into());
    }
    tokio::task::spawn_blocking(move || crate::dlssnr_amd::install_runtime(package_dir, nvngx_dll))
        .await
        .map_err(|e| format!("Error hilo instalación DLSSNR-AMD: {e}"))?
}

#[tauri::command]
pub fn update_dlssnr_config(
    state: State<'_, AppState>,
    config: crate::dlssnr_amd::DlssNrConfig,
) -> CmdResult<crate::dlssnr_amd::DlssNrStatus> {
    // DLSS 5 needs an AMD RX 9000 / RX 7000: never load dlssnr-amd.asi on other GPUs
    // (MDT-FG and MDT-SR below still apply).
    let mut config = config;
    let unsupported = crate::dlssnr_amd::unsupported_gpu_message();
    if config.enabled && unsupported.is_some() {
        config.enabled = false;
    }
    state.fx.set_turbo_bypass(config.enabled && config.turbo_bypass);
    state.fx.set_fg_multiplier(config.fg_multiplier);
    state.fx.set_latency_boost(config.latency_boost);
    state.fx.set_base_fps_cap(config.base_fps_cap);
    state.fx.set_amf_options(
        config.fg_engine,
        config.amf_profile,
        config.amf_perf_search,
        config.amf_hud_protect,
        config.xess_vsync,
    );
    state.fx.set_sr_options(config.sr_mode, config.sr_sharpness);
    let (_, tier) = crate::dlssnr_amd::gpu_info();
    if crate::dlssnr_amd::is_nvidia_tier(&tier) {
        // NVIDIA RTX: our host + the user's nvngx_dlssnr.dll; dlssnr-amd.asi is never loaded here.
        let dll = config.nvidia_dll_path.trim().to_string();
        let on = config.enabled && !dll.is_empty();
        if config.enabled && dll.is_empty() {
            crate::nr_nvidia::log_line(&format!("{tier}: DLSS 5 activado pero sin nvngx_dlssnr.dll elegida"));
            crate::nr_nvidia::set_error("DLSS 5 está activado pero falta elegir tu nvngx_dlssnr.dll (botón «Elegir archivo…»).");
        } else if config.enabled && !std::path::Path::new(&dll).is_file() {
            crate::nr_nvidia::log_line(&format!("{tier}: la DLL elegida no existe: {dll}"));
        }
        crate::nr_nvidia::configure(on.then(|| crate::nr_nvidia::NvNrSettings {
            preset: match config.nvidia_preset {
                p @ 0..=2 => p,
                // Auto: NVIDIA's original on RTX 50 and the community model's fast variant elsewhere.
                _ if tier == "nvidia50" || tier == "nvidia40" => 0,
                _ => 2,
            },
            dll_path: dll,
            scale: config.resolution_scale,
            style: config.style as i32,
            intensity: config.intensity,
            local_tone: config.local_tone,
            local_structure: config.local_structure,
            interval: config.nvidia_interval.clamp(1, 3),
        }));
        state.fx.set_turbo_bypass(false);
        state.fx.set_dlss_active(on);
        let mut st = crate::dlssnr_amd::get_status();
        st.enabled = on;
        return Ok(st);
    }
    crate::nr_nvidia::configure(None);
    state.fx.set_dlss_active(config.enabled);
    if config.enabled {
        let just_loaded = crate::dlssnr_amd::ensure_asi_loaded()?;
        crate::dlssnr_amd::write_ini_config(&config)?;
        if just_loaded {
            // Recreate MDT-FX's DX11 swapchain once so dlssnr-amd.asi hooks CreateSwapChainForHwnd.
            state.fx.request_recreate();
        }
    } else if crate::dlssnr_amd::is_installed_in(&crate::dlssnr_amd::install_dir()) {
        crate::dlssnr_amd::write_ini_config(&config)?;
    }
    let mut st = crate::dlssnr_amd::get_status();
    st.enabled = st.enabled && unsupported.is_none();
    Ok(st)
}

/// Windows file dialog to choose nvngx_dlssnr.dll (NVIDIA DLSS 5). Returns None if cancelled.
#[tauri::command]
pub async fn pick_nvngx_dll() -> CmdResult<Option<String>> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let script = "Add-Type -AssemblyName System.Windows.Forms; \
            $d = New-Object System.Windows.Forms.OpenFileDialog; \
            $d.Title = 'Elige tu nvngx_dlssnr.dll'; \
            $d.Filter = 'nvngx_dlssnr.dll|nvngx_dlssnr*.dll|DLL|*.dll'; \
            if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.FileName) }";
        let out = tokio::task::spawn_blocking(move || {
            std::process::Command::new("powershell")
                .args(["-NoProfile", "-STA", "-Command", script])
                .creation_flags(0x0800_0000)
                .output()
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
        let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
        return Ok((!path.is_empty()).then_some(path));
    }
    #[allow(unreachable_code)]
    Ok(None)
}

#[tauri::command]
pub fn open_dlssnr_folder() -> CmdResult<()> {
    let dir = crate::dlssnr_amd::install_dir();
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("No se pudo abrir la carpeta: {e}"))?;
    }
    Ok(())
}

#[cfg(all(test, target_os = "windows"))]
mod whisper_install_tests {
    /// Downloads Whisper into a temp data folder and checks it starts. Network, ~70 MB:
    /// `cargo test --lib whisper_install_tests -- --ignored`.
    #[test]
    #[ignore]
    fn live_download_whisper_runs() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let dir = std::env::temp_dir().join(format!("mdt_whisper_test_{}", std::process::id()));
        let client = reqwest::Client::new();
        tauri::async_runtime::block_on(super::download_whisper(&client, &dir)).expect("download");
        let found = super::find_whisper_stts(&dir);
        let (cli, model) = found.first().expect("whisper found");
        assert!(cli.starts_with(&dir), "{}", cli.display());
        assert!(model.is_file());
        // Without the app's bundled runtime next to the test exe, it relies on the system one.
        super::whisper_runs(cli).expect("whisper starts");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod voice_pack_tests {
    use base64::Engine;

    fn pack(items: &[(&str, &[u8])]) -> serde_json::Value {
        let items: Vec<_> = items
            .iter()
            .map(|(t, b)| serde_json::json!({ "text": t, "ogg": base64::engine::general_purpose::STANDARD.encode(b) }))
            .collect();
        serde_json::json!({ "format": "mdt-qwen-cache-v1", "items": items })
    }

    #[test]
    fn imported_phrases_are_files_and_play_back() {
        let root = std::env::temp_dir().join(format!("mdt_voicepack_{}", std::process::id()));
        let prof = root.join("Carlos");
        std::fs::create_dir_all(&prof).unwrap();
        let n = super::unpack_voice_phrases(&prof, &pack(&[("Box, box, box.", b"OggS-1"), ("Bandera amarilla.", b"OggS-2")])).unwrap();
        assert_eq!(n, 2);
        assert_eq!(super::imported_voice_phrase(&prof, " Box, box, box. ").as_deref(), Some(&b"OggS-1"[..]));
        assert_eq!(super::imported_voice_phrase(&prof, "Otra frase."), None);
        // Matched without case or markdown, and a list of takes plays one of them.
        assert_eq!(super::imported_voice_phrase(&prof, "**bandera  AMARILLA.**").as_deref(), Some(&b"OggS-2"[..]));
        let oggs = std::fs::read_dir(prof.join("frases")).unwrap().filter(|e| e.as_ref().unwrap().path().extension().is_some_and(|x| x == "ogg")).count();
        assert_eq!(oggs, 2);
        let fr = prof.join("frases");
        std::fs::write(fr.join("t1.ogg"), b"OggS-T").unwrap();
        std::fs::write(fr.join("index.json"), r#"{"coche a la izquierda.":["t1.ogg","t1.ogg"]}"#).unwrap();
        assert_eq!(super::imported_voice_phrase(&prof, "Coche a la izquierda.").as_deref(), Some(&b"OggS-T"[..]));

        // An old import left cache_pack.json: listing the voices unpacks it and removes it.
        let old = root.join("Sara");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("cache_pack.json"), pack(&[("Vuelta rápida.", b"OggS-3")]).to_string()).unwrap();
        super::migrate_voice_cache_packs(&root);
        assert!(!old.join("cache_pack.json").exists());
        assert_eq!(super::imported_voice_phrase(&old, "Vuelta rápida.").as_deref(), Some(&b"OggS-3"[..]));
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod voice_name_tests {
    use super::plain_voice_name;

    #[test]
    fn only_plain_voice_folder_names_can_be_changed_or_deleted() {
        for ok in ["Sara", "Mi Ingeniera", "Cortés", "Ingeniero_random"] {
            assert!(plain_voice_name(ok), "{ok}");
        }
        for bad in ["", ".", "..", ".venv", "__x", "ApexPit", "bin", "../Sara", "a/b", "a\\b", "C:", "Sara\\..\\.."] {
            assert!(!plain_voice_name(bad), "{bad}");
        }
    }
}
