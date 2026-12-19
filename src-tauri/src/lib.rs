mod car_render;
mod commands;
mod damage;
mod rest_flags;
mod lmu_pit;
mod wheel_input;
mod lmu_keys;
mod coach;
pub mod db;
pub mod demo;
mod engine;
pub mod audio3d_engine;
pub mod dlssnr_amd;
pub mod nr_nvidia;
pub mod llm_local;
pub mod perf_monitor;
pub mod elevenlabs;
pub mod start_log;
pub mod haptics;
pub mod amf_frc;
pub mod veyra_dx12;
pub mod fg_worker;
pub mod fx_engine;
pub mod wgc_capture;
pub mod stage_timing;
pub mod agility;
pub mod dataset_capture;
pub mod realism_fx;
#[cfg(target_os = "linux")]
mod viewport;
pub mod lmu;
mod mobile_server;
mod streamdeck;
pub mod model;
pub mod online;
pub mod recorder;
pub mod schedule;
pub mod perf_voice;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static LAST_FX_TOGGLE_MS: AtomicU64 = AtomicU64::new(0);
static LAST_FX_EDITOR_MS: AtomicU64 = AtomicU64::new(0);
static LAST_QUICK_MENU_MS: AtomicU64 = AtomicU64::new(0);

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn debounce_hit(slot: &AtomicU64, window_ms: u64) -> bool {
    let now = now_epoch_ms();
    let prev = slot.load(Ordering::Acquire);
    if now.saturating_sub(prev) < window_ms {
        return false;
    }
    slot.compare_exchange(prev, now, Ordering::AcqRel, Ordering::Acquire).is_ok()
}

pub fn trigger_fx_toggle(app: &tauri::AppHandle) {
    if !debounce_hit(&LAST_FX_TOGGLE_MS, 250) {
        return;
    }
    let state = app.state::<AppState>();
    let next_enabled = state.fx.toggle_enabled();
    let _ = app.emit("shortcut-toggle-fx", next_enabled);
}

pub fn trigger_fx_editor(app: &tauri::AppHandle) {
    if !debounce_hit(&LAST_FX_EDITOR_MS, 250) {
        return;
    }
    let state = app.state::<AppState>();
    let enabled = !state.fx_editor_mode.load(Ordering::Acquire);
    commands::apply_fx_editor_mode(app, enabled);
}

pub fn trigger_quick_menu(app: &tauri::AppHandle) {
    if !debounce_hit(&LAST_QUICK_MENU_MS, 250) {
        return;
    }
    let state = app.state::<AppState>();
    let enabled = !state.quick_menu_mode.load(Ordering::Acquire);
    commands::apply_quick_menu_mode(app, enabled);
}

#[cfg(target_os = "windows")]
fn parse_vk_combo(spec: &str) -> Option<(bool, bool, bool, i32)> {
    let mut ctrl = false;
    let mut shift = false;
    let mut alt = false;
    let mut vk: Option<i32> = None;
    for raw in spec.split('+') {
        let tok = raw.trim().to_ascii_uppercase();
        if tok.is_empty() {
            continue;
        }
        match tok.as_str() {
            "CTRL" | "CONTROL" | "COMMANDORCONTROL" => ctrl = true,
            "SHIFT" => shift = true,
            "ALT" => alt = true,
            "INSERT" | "INS" => vk = Some(0x2D),
            "DELETE" | "DEL" => vk = Some(0x2E),
            "HOME" => vk = Some(0x24),
            "END" => vk = Some(0x23),
            "PAGEUP" | "PGUP" => vk = Some(0x21),
            "PAGEDOWN" | "PGDN" => vk = Some(0x22),
            "PAUSE" => vk = Some(0x13),
            "SCROLLLOCK" | "SCROLL" => vk = Some(0x91),
            "SPACE" => vk = Some(0x20),
            "TAB" => vk = Some(0x09),
            "BACKSPACE" => vk = Some(0x08),
            s if s.starts_with('F') && s.len() >= 2 => {
                if let Ok(n) = s[1..].parse::<i32>() {
                    if (1..=24).contains(&n) {
                        vk = Some(0x6F + n);
                    }
                }
            }
            s if (s.starts_with("NUMPAD") || s.starts_with("NUM")) => {
                let tail = s.trim_start_matches("NUMPAD").trim_start_matches("NUM");
                if let Ok(n) = tail.parse::<i32>() {
                    if (0..=9).contains(&n) {
                        vk = Some(0x60 + n);
                    }
                }
            }
            s if s.len() == 1 => {
                let b = s.as_bytes()[0];
                if b.is_ascii_uppercase() || b.is_ascii_digit() {
                    vk = Some(b as i32);
                }
            }
            _ => {}
        }
    }
    vk.map(|k| (ctrl, shift, alt, k))
}

/// Read-only Win32 `GetAsyncKeyState` fallback poller (every 30 ms, ~0.00% CPU, zero hooks, 0% EAC risk).
/// Guarantees `fx_toggle` (e.g. F9) and `fx_editor` (e.g. Ctrl+Shift+F4) ALWAYS work in-game even if
/// another app (Steam/OBS/AMD/LMU) hijacks RegisterHotKey or swallows keys in DirectInput fullscreen!
#[cfg(target_os = "windows")]
fn spawn_fx_hotkey_poller(app: tauri::AppHandle) {
    extern "system" {
        fn GetAsyncKeyState(vkey: i32) -> i16;
    }
    const VK_CONTROL: i32 = 0x11;
    const VK_SHIFT: i32 = 0x10;
    const VK_MENU: i32 = 0x12;

    std::thread::Builder::new()
        .name("mdt-fx-hotkey-poller".into())
        .spawn(move || {
            let mut prev_tog_down = false;
            let mut prev_ed_down = false;
            let mut prev_qm_down = false;
            loop {
                std::thread::sleep(std::time::Duration::from_millis(30));
                let sc_map = {
                    let state = app.state::<AppState>();
                    let locked = state.configured_shortcuts.lock().ok().map(|g| g.clone());
                    match locked {
                        Some(v) => v,
                        None => continue,
                    }
                };
                unsafe {
                    let ctrl_down = (GetAsyncKeyState(VK_CONTROL) as u16 & 0x8000) != 0;
                    let shift_down = (GetAsyncKeyState(VK_SHIFT) as u16 & 0x8000) != 0;
                    let alt_down = (GetAsyncKeyState(VK_MENU) as u16 & 0x8000) != 0;

                    if let Some((c, s, a, vk)) = parse_vk_combo(&sc_map.fx_toggle) {
                        let key_down = (GetAsyncKeyState(vk) as u16 & 0x8000) != 0;
                        let matched = key_down && ctrl_down == c && shift_down == s && alt_down == a;
                        if matched && !prev_tog_down {
                            trigger_fx_toggle(&app);
                        }
                        prev_tog_down = matched;
                    } else {
                        prev_tog_down = false;
                    }

                    if let Some((c, s, a, vk)) = parse_vk_combo(&sc_map.fx_editor) {
                        let key_down = (GetAsyncKeyState(vk) as u16 & 0x8000) != 0;
                        let matched = key_down && ctrl_down == c && shift_down == s && alt_down == a;
                        if matched && !prev_ed_down {
                            trigger_fx_editor(&app);
                        }
                        prev_ed_down = matched;
                    } else {
                        prev_ed_down = false;
                    }

                    if let Some((c, s, a, vk)) = parse_vk_combo(&sc_map.quick_menu) {
                        let key_down = (GetAsyncKeyState(vk) as u16 & 0x8000) != 0;
                        let matched = key_down && ctrl_down == c && shift_down == s && alt_down == a;
                        if matched && !prev_qm_down {
                            trigger_quick_menu(&app);
                        }
                        prev_qm_down = matched;
                    } else {
                        prev_qm_down = false;
                    }
                }
            }
        })
        .ok();
}
use std::sync::{Arc, Mutex};

use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AppShortcuts {
    #[serde(default = "default_edit_mode_sc", alias = "editMode")]
    pub edit_mode: String,
    #[serde(default = "default_toggle_overlay_sc", alias = "toggleOverlay")]
    pub toggle_overlay: String,
    #[serde(default = "default_toggle_spotter_sc", alias = "toggleSpotter")]
    pub toggle_spotter: String,
    #[serde(default = "default_next_profile_sc", alias = "nextProfile")]
    pub next_profile: String,
    #[serde(default = "default_toggle_broadcast_sc", alias = "toggleBroadcast")]
    pub toggle_broadcast: String,
    #[serde(default = "default_reset_focus_sc", alias = "resetFocus")]
    pub reset_focus: String,
    #[serde(default = "default_fx_editor_sc", alias = "fxEditor")]
    pub fx_editor: String,
    #[serde(default = "default_fx_toggle_sc", alias = "fxToggle")]
    pub fx_toggle: String,
    #[serde(default = "default_quick_menu_sc", alias = "quickMenu")]
    pub quick_menu: String,
}

fn default_edit_mode_sc() -> String { "Ctrl+Shift+F9".into() }
fn default_toggle_overlay_sc() -> String { "Ctrl+Shift+F10".into() }
fn default_toggle_spotter_sc() -> String { "Ctrl+Shift+F8".into() }
fn default_next_profile_sc() -> String { "Ctrl+Shift+F7".into() }
fn default_toggle_broadcast_sc() -> String { "Ctrl+Shift+F6".into() }
fn default_reset_focus_sc() -> String { "Ctrl+Shift+F5".into() }
fn default_fx_editor_sc() -> String { "Ctrl+Shift+F4".into() }
fn default_fx_toggle_sc() -> String { "F9".into() }
fn default_quick_menu_sc() -> String { "Ctrl+Shift+F3".into() }

impl Default for AppShortcuts {
    fn default() -> Self {
        Self {
            edit_mode: default_edit_mode_sc(),
            toggle_overlay: default_toggle_overlay_sc(),
            toggle_spotter: default_toggle_spotter_sc(),
            next_profile: default_next_profile_sc(),
            toggle_broadcast: default_toggle_broadcast_sc(),
            reset_focus: default_reset_focus_sc(),
            fx_editor: default_fx_editor_sc(),
            fx_toggle: default_fx_toggle_sc(),
            quick_menu: default_quick_menu_sc(),
        }
    }
}

/// A close of the main window waiting for its closing animation.
static CLOSE_PENDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Hides the main window to the tray, or quits.
fn finish_close(app: &tauri::AppHandle, to_tray: bool) {
    if to_tray {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.hide();
        }
    } else {
        app.exit(0);
    }
}

/// The closing animation has played: carry out the close it was holding.
#[tauri::command]
fn app_close_finish(app: tauri::AppHandle, to_tray: bool) {
    if CLOSE_PENDING.swap(false, Ordering::AcqRel) {
        finish_close(&app, to_tray);
    }
}

pub fn update_global_shortcuts(app: &tauri::AppHandle, shortcuts: &AppShortcuts) {
    let global_shortcut = app.global_shortcut();
    let _ = global_shortcut.unregister_all();
    let sc_list = [
        &shortcuts.edit_mode,
        &shortcuts.toggle_overlay,
        &shortcuts.toggle_spotter,
        &shortcuts.next_profile,
        &shortcuts.toggle_broadcast,
        &shortcuts.reset_focus,
        &shortcuts.fx_editor,
        &shortcuts.fx_toggle,
        &shortcuts.quick_menu,
    ];
    for s in sc_list {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(sc) = trimmed.parse::<Shortcut>() {
            if let Err(e) = global_shortcut.register(sc) {
                eprintln!("[MDT] No se pudo registrar el atajo global '{trimmed}': {e}");
            }
        }
    }
}

pub struct AppState {
    pub shared: Arc<engine::Shared>,
    pub db: Arc<db::Db>,
    pub config_path: PathBuf,
    pub data_dir: PathBuf,
    pub edit_mode: AtomicBool,
    pub fx_editor_mode: AtomicBool,
    /// In-game quick settings menu open (the overlay takes clicks and keys).
    pub quick_menu_mode: AtomicBool,
    pub overlay_visible: AtomicBool,
    /// Created on first use by the companion's widget previews.
    pub preview: Mutex<Option<engine::PreviewSim>>,
    /// Wakes the lap uploader after laps are queued.
    pub uploads: Arc<tokio::sync::Notify>,
    /// Monitor the overlay currently covers, as stored in `general.monitor` ("" = primary).
    pub overlay_monitor: Mutex<String>,
    /// Shared state for the mobile/tablet LAN server.
    pub mobile: Arc<Mutex<mobile_server::MobileRelayState>>,
    /// Dynamic global keyboard shortcuts
    pub configured_shortcuts: Mutex<AppShortcuts>,
    /// Native DirectX 11 GPU post-processing engine (MDT-FX Engine)
    pub fx: fx_engine::FxEngineHandle,
    /// Native WASAPI Process-Loopback Spatial Audio DSP engine (MDT-Audio3D)
    pub audio3d: audio3d_engine::Audio3DEngineHandle,
}

/// Detect the non-composited GTK path before constructing the overlay. Keep
/// full-view invalidation off machines that can render composited buffers.
#[cfg(target_os = "linux")]
fn needs_full_repaint() -> bool {
    use gtk::prelude::*;
    if ["WEBKIT_DISABLE_DMABUF_RENDERER", "WEBKIT_DISABLE_COMPOSITING_MODE"].iter()
        .any(|key| std::env::var(key).is_ok_and(|value| value != "0")) {
        return true;
    }
    let probe = gtk::Window::new(gtk::WindowType::Popup);
    probe.realize();
    let can_composite = probe.window()
        .and_then(|window| window.create_gl_context().ok())
        .is_some_and(|context| context.realize().is_ok());
    probe.close();
    !can_composite
}

/// Transparent, click-through, always-on-top window covering the primary
/// monitor, following the game client on Linux. All widgets render inside it at their configured positions.
/// Linux fullscreen stacking is supplied by the experimental compositor integration.
fn create_overlay(app: &tauri::App, monitor: &str) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    let full_repaint = needs_full_repaint();
    #[cfg(not(target_os = "linux"))]
    let full_repaint = false;
    let window = WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("index.html#overlay".into()))
        .title("MDT-HUD")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(false)
        .initialization_script(format!("window.__MULSANNE_FULL_REPAINT__ = {full_repaint};"))
        .skip_taskbar(true)
        // Must be resizable so Windows and GTK allow multi-monitor programmatic sizing
        .resizable(true)
        .focused(false)
        .visible(false)
        .build()?;
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::*;
        let gtk_window = window.gtk_window()?;
        // Tiling compositors need a dock hint before mapping the window; an
        // always-on-top hint alone does not keep a normal client out of tiling.
        gtk_window.set_type_hint(gtk::gdk::WindowTypeHint::Dock);
    }
    place_overlay(app.handle(), monitor)?;
    // GTK creates the underlying GdkWindow on show. Tao's input-shape call
    // requires that window to exist, so enabling click-through before show
    // panics on Linux.
    window.show()?;
    window.set_ignore_cursor_events(true)?;
    Ok(())
}

/// Computes the bounding rectangle enclosing all connected monitors.
pub(crate) fn get_all_monitors_bounds(app: &tauri::AppHandle) -> Option<(PhysicalPosition<i32>, PhysicalSize<u32>)> {
    let window = app.get_webview_window("overlay").or_else(|| app.get_webview_window("main"))?;
    let monitors = window.available_monitors().ok()?;
    if monitors.is_empty() {
        return None;
    }
    let mut min_x = i32::MAX;
    let mut min_y = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_y = i32::MIN;

    for m in &monitors {
        let pos = m.position();
        let size = m.size();
        min_x = min_x.min(pos.x);
        min_y = min_y.min(pos.y);
        max_x = max_x.max(pos.x + size.width as i32);
        max_y = max_y.max(pos.y + size.height as i32);
    }

    if min_x < max_x && min_y < max_y {
        let w = (max_x - min_x) as u32;
        let h = (max_y - min_y) as u32;
        Some((PhysicalPosition::new(min_x, min_y), PhysicalSize::new(w, h)))
    } else {
        None
    }
}

/// Moves the overlay to cover the monitor named `monitor` (`general.monitor`),
/// falling back to the primary monitor when it's empty or not connected.
/// If `monitor == "__all__"`, spans across all available monitors.
pub(crate) fn place_overlay(app: &tauri::AppHandle, monitor: &str) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("overlay") else { return Ok(()) };
    if monitor == "__all__" {
        if let Some((pos, size)) = get_all_monitors_bounds(app) {
            window.set_position(pos)?;
            window.set_size(size)?;
            *app.state::<AppState>().overlay_monitor.lock().unwrap_or_else(|e| e.into_inner()) = monitor.to_string();
            let _ = app.emit("overlay-layout-changed", ());
            return Ok(());
        }
    }

    let chosen = match monitor {
        "" => None,
        name => window.available_monitors()?.into_iter().find(|m| m.name().is_some_and(|n| n == name)),
    };
    let Some(target) = chosen.or(window.primary_monitor()?) else { return Ok(()) };
    let (pos, size) = (target.position(), target.size());
    window.set_position(PhysicalPosition::new(pos.x, pos.y))?;
    // Sized after the move: crossing to a monitor with a different DPI rescales the window.
    window.set_size(PhysicalSize::new(size.width, size.height))?;
    *app.state::<AppState>().overlay_monitor.lock().unwrap_or_else(|e| e.into_inner()) = monitor.to_string();
    let _ = app.emit("overlay-layout-changed", ());
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Overlay placement, stacking, click-through, and global shortcuts use X11.
    // Wayland sessions can run the app through XWayland; select it before GTK
    // initializes rather than silently creating an unsupported native surface.
    #[cfg(target_os = "linux")]
    if std::env::var_os("GDK_BACKEND").is_none() {
        std::env::set_var("GDK_BACKEND", "x11");
    }

    // Keep the compositing renderer, but transport buffers through shared
    // memory to avoid NVIDIA/XWayland DMA-BUF allocation failures. Disabling
    // the renderer itself breaks transparent damage painting on WebKit 2.54.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DMABUF_RENDERER_FORCE_SHM").is_none() {
        std::env::set_var("WEBKIT_DMABUF_RENDERER_FORCE_SHM", "1");
    }

    tauri::Builder::default()
        // Must be the first plugin: a second MDT-HUD exits here and the running one comes forward
        // (two copies fought over the overlay, the wheel input and the shared memory).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .register_asynchronous_uri_scheme_protocol(car_render::SCHEME, car_render::handle)
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let state = app.state::<AppState>();
                    let sc_map = match state.configured_shortcuts.lock() {
                        Ok(guard) => (*guard).clone(),
                        Err(_) => return,
                    };
                    if let Ok(edit_sc) = sc_map.edit_mode.parse::<Shortcut>() {
                        if shortcut == &edit_sc {
                            let enabled = !state.edit_mode.load(Ordering::Acquire);
                            commands::apply_edit_mode(app, enabled);
                            return;
                        }
                    }
                    if let Ok(vis_sc) = sc_map.toggle_overlay.parse::<Shortcut>() {
                        if shortcut == &vis_sc {
                            let visible = !state.overlay_visible.load(Ordering::Acquire);
                            commands::apply_overlay_visible(app, visible);
                            return;
                        }
                    }
                    if let Ok(sp_sc) = sc_map.toggle_spotter.parse::<Shortcut>() {
                        if shortcut == &sp_sc {
                            let _ = app.emit("shortcut-toggle-spotter", ());
                            return;
                        }
                    }
                    if let Ok(prof_sc) = sc_map.next_profile.parse::<Shortcut>() {
                        if shortcut == &prof_sc {
                            let _ = app.emit("shortcut-next-profile", ());
                            return;
                        }
                    }
                    if let Ok(bc_sc) = sc_map.toggle_broadcast.parse::<Shortcut>() {
                        if shortcut == &bc_sc {
                            let _ = app.emit("shortcut-toggle-broadcast", ());
                            return;
                        }
                    }
                    if let Ok(foc_sc) = sc_map.reset_focus.parse::<Shortcut>() {
                        if shortcut == &foc_sc {
                            let _ = app.emit("shortcut-reset-focus", ());
                            return;
                        }
                    }
                    if let Ok(fx_sc) = sc_map.fx_editor.parse::<Shortcut>() {
                        if shortcut == &fx_sc {
                            trigger_fx_editor(app);
                            return;
                        }
                    }
                    if let Ok(qm_sc) = sc_map.quick_menu.parse::<Shortcut>() {
                        if shortcut == &qm_sc {
                            trigger_quick_menu(app);
                            return;
                        }
                    }
                    if let Ok(fx_tog_sc) = sc_map.fx_toggle.parse::<Shortcut>() {
                        if shortcut == &fx_tog_sc {
                            trigger_fx_toggle(app);
                            return;
                        }
                    }
                })
                .build(),
        )
        .setup(move |app| {
            // Dev builds keep their own laps, identity key and config so they never touch the installed app's.
            let (mut data_dir, mut config_dir) = (
                app.path().app_data_dir()?.with_file_name("MDT-HUD"),
                app.path().app_config_dir()?.with_file_name("MDT-HUD"),
            );
            // Carry data over from before the folder was renamed
            for legacy_name in ["xyz.mulsanne", "mulsanne", "com.lm-overlay.app"] {
                let legacy_data = data_dir.with_file_name(legacy_name);
                if !data_dir.exists() && legacy_data.is_dir() {
                    let _ = std::fs::rename(&legacy_data, &data_dir);
                }
                let legacy_config = config_dir.with_file_name(legacy_name);
                if !config_dir.exists() && legacy_config.is_dir() {
                    let _ = std::fs::rename(&legacy_config, &config_dir);
                }
            }
            if cfg!(debug_assertions) {
                data_dir.push("dev");
                config_dir.push("dev");
            }
            std::fs::create_dir_all(&data_dir)?;
            std::fs::create_dir_all(&config_dir)?;
            commands::ensure_spotter_profiles(&data_dir);

            let db = Arc::new(db::Db::open(&data_dir.join("laps.db")).map_err(|e| format!("database: {e}"))?);
            let shared = Arc::new(engine::Shared::new());
            *shared.game_dir.write().unwrap_or_else(|e| e.into_inner()) = car_render::load_game_dir(&data_dir);
            let config_path = config_dir.join("config.json");
            let uploads = Arc::new(tokio::sync::Notify::new());

            let stored = std::fs::read_to_string(&config_path)
                .ok()
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok());
            let general = |key: &str| stored.as_ref().and_then(|c| c.pointer(&format!("/general/{key}")).cloned());
            if let Some(hz) = general("updateHz").and_then(|v| v.as_u64()) {
                shared.emit_hz.store(hz as u32, Ordering::Relaxed);
            }
            let monitor = general("monitor").and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default();

            let mobile = Arc::new(Mutex::new(mobile_server::MobileRelayState::default()));
            if let Some(ref cfg) = stored {
                if let Ok(mut st) = mobile.lock() {
                    st.app_config = Some(cfg.clone());
                    if let Some(t) = cfg.pointer("/general/theme").and_then(|v| v.as_str()) {
                        if t != "custom" {
                            st.mobile_theme = Some(t.to_string());
                        }
                    }
                }
            }

            let mut initial_shortcuts: AppShortcuts = stored
                .as_ref()
                .and_then(|c| c.pointer("/general/shortcuts"))
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            if let Some(tk) = stored
                .as_ref()
                .and_then(|c| c.pointer("/general/onboardFx/toggleKey"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                initial_shortcuts.fx_toggle = tk.to_string();
            }

            let fx_handle = fx_engine::FxEngineHandle::new(shared.clone());
            let audio3d_handle = audio3d_engine::Audio3DEngineHandle::new(shared.clone());

            app.manage(AppState {
                shared: shared.clone(),
                db: db.clone(),
                config_path,
                data_dir,
                edit_mode: AtomicBool::new(false),
                fx_editor_mode: AtomicBool::new(false),
                quick_menu_mode: AtomicBool::new(false),
                overlay_visible: AtomicBool::new(true),
                preview: Mutex::new(None),
                uploads: uploads.clone(),
                overlay_monitor: Mutex::new(String::new()),
                mobile: mobile.clone(),
                configured_shortcuts: Mutex::new(initial_shortcuts.clone()),
                fx: fx_handle,
                audio3d: audio3d_handle,
            });

            create_overlay(app, &monitor)?;

            #[cfg(target_os = "windows")]
            {
                if let Some(ov) = app.get_webview_window("overlay") {
                    if let Ok(hwnd) = ov.hwnd() {
                        app.state::<AppState>().fx.set_overlay_hwnd(hwnd.0 as isize);
                    }
                }
                if let Some(main_w) = app.get_webview_window("main") {
                    if let Ok(hwnd) = main_w.hwnd() {
                        app.state::<AppState>().fx.set_companion_hwnd(hwnd.0 as isize);
                    }
                }
            }

            update_global_shortcuts(app.handle(), &initial_shortcuts);
            #[cfg(target_os = "windows")]
            spawn_fx_hotkey_poller(app.handle().clone());

            engine::spawn(app.handle().clone(), shared, db);
            online::spawn_uploader(app.handle().clone(), uploads);
            mobile_server::spawn(app.handle().clone(), mobile);
            #[cfg(windows)]
            wheel_input::spawn(app.handle().clone());

            // #20 Native System Tray icon with quick actions (Open, Toggle Overlay, Edit Overlay, Quit)
            {
                use tauri::menu::{Menu, MenuItem};
                use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
                if let (Ok(show_i), Ok(toggle_i), Ok(edit_i), Ok(quit_i)) = (
                    MenuItem::with_id(app, "tray_show", "Abrir MDT-HUD", true, None::<&str>),
                    MenuItem::with_id(app, "tray_toggle_overlay", "Mostrar / Ocultar Overlay", true, None::<&str>),
                    MenuItem::with_id(app, "tray_edit_overlay", "Editar Overlay", true, None::<&str>),
                    MenuItem::with_id(app, "tray_quit", "Salir", true, None::<&str>),
                ) {
                    if let Ok(menu) = Menu::with_items(app, &[&show_i, &toggle_i, &edit_i, &quit_i]) {
                        let mut builder = TrayIconBuilder::new()
                            .menu(&menu)
                            .tooltip("MDT-HUD · Telemetría LMU")
                            .on_menu_event(|app, event| match event.id.as_ref() {
                                "tray_show" => {
                                    if let Some(w) = app.get_webview_window("main") {
                                        let _ = w.show();
                                        let _ = w.unminimize();
                                        let _ = w.set_focus();
                                    }
                                }
                                "tray_toggle_overlay" => {
                                    let st = app.state::<AppState>();
                                    let next = !st.overlay_visible.load(Ordering::Acquire);
                                    let _ = commands::set_overlay_visible(app.clone(), next);
                                }
                                "tray_edit_overlay" => {
                                    let st = app.state::<AppState>();
                                    let next = !st.edit_mode.load(Ordering::Acquire);
                                    let _ = commands::set_edit_mode(app.clone(), next);
                                }
                                "tray_quit" => {
                                    app.exit(0);
                                }
                                _ => {}
                            })
                            .on_tray_icon_event(|tray, event| {
                                if let TrayIconEvent::Click {
                                    button: MouseButton::Left,
                                    button_state: MouseButtonState::Up,
                                    ..
                                } = event
                                {
                                    if let Some(w) = tray.app_handle().get_webview_window("main") {
                                        let _ = w.show();
                                        let _ = w.unminimize();
                                        let _ = w.set_focus();
                                    }
                                }
                            });
                        if let Some(icon) = app.default_window_icon().cloned() {
                            builder = builder.icon(icon);
                        }
                        let _ = builder.build(app);
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the companion app minimizes to tray if enabled, otherwise exits cleanly.
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let st = window.app_handle().state::<AppState>();
                    let general = std::fs::read_to_string(&st.config_path)
                        .ok()
                        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                        .and_then(|v| v.get("general").cloned());
                    let flag = |key: &str, default: bool| {
                        general.as_ref().and_then(|g| g.get(key)).and_then(|b| b.as_bool()).unwrap_or(default)
                    };
                    let minimize_to_tray = flag("minimizeToTray", false);
                    api.prevent_close();
                    if flag("appAnimations", true) && window.is_visible().unwrap_or(false) {
                        // The window plays its closing animation and then calls app_close_finish.
                        // If it never does (webview stuck), close anyway after a few seconds.
                        if !CLOSE_PENDING.swap(true, Ordering::AcqRel) {
                            let _ = window.emit_to("main", "app-close-requested", minimize_to_tray);
                            let app = window.app_handle().clone();
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_secs(4));
                                if CLOSE_PENDING.swap(false, Ordering::AcqRel) {
                                    finish_close(&app, minimize_to_tray);
                                }
                            });
                        }
                    } else {
                        finish_close(window.app_handle(), minimize_to_tray);
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_snapshot,
            commands::get_status,
            commands::latest_release,
            commands::get_config,
            commands::save_config,
            commands::get_mobile_network_info,
            commands::open_mobile_firewall,
            commands::set_edit_mode,
            commands::set_fx_editor_mode,
            commands::set_quick_menu_mode,
            commands::set_overlay_visible,
            commands::set_demo_mode,
            commands::list_monitors,
            commands::get_preview_snapshot,
            commands::list_sessions,
            commands::list_laps,
            commands::list_track_laps,
            commands::get_lap_trace,
            commands::personal_bests,
            commands::get_filters,
            commands::get_track_map,
            commands::delete_lap,
            commands::delete_session,
            commands::daily_races,
            commands::online_register,
            commands::online_me,
            commands::online_set_display_name,
            commands::online_delete_data,
            commands::upload_laps,
            commands::lap_upload_states,
            commands::remove_lap_upload,
            commands::leaderboard,
            commands::leaderboard_boards,
            commands::ranked_lap_trace,
            commands::focus_vehicle,
            commands::set_focused_slot,
            commands::set_broadcast_mode,
            commands::get_spotter_manifest,
            commands::open_spotter_folder,
            commands::get_overlay_layout,
            commands::get_auto_start,
            commands::set_auto_start,
            commands::send_discord_webhook,
            commands::read_active_lmu_setup,
            commands::list_onnx_voices,
            commands::install_piper_tts,
            commands::synthesize_onnx_tts,
            commands::perf_voice_status,
            commands::synthesize_perf_tts,
            commands::perf_voice_add,
            commands::perf_voice_delete,
            commands::perf_voice_set_photo,
            commands::ai_engineer_chat,
            commands::listen_voice_command,
            commands::voice_recognition_status,
            commands::install_whisper,
            commands::install_whisper_small,
            commands::remove_whisper_small,
            commands::list_qwen3_voices,
            commands::start_qwen3_tts_server,
            commands::set_qwen3_voice_photo,
            commands::delete_qwen3_voice,
            commands::stop_qwen3_tts_server,
            commands::clear_qwen3_cache,
            commands::install_mdt_qwen,
            commands::read_qwen3_voice_bundle,
            commands::write_qwen3_voice_bundle,
            commands::export_qwen3_cache,
            lmu_pit::lmu_pit_menu,
            lmu_pit::lmu_pit_menu_set,
            lmu_pit::lmu_pit_menu_apply,
            lmu_pit::lmu_pitstop_estimate,
            lmu_pit::lmu_hud_set,
            lmu_pit::lmu_controls,
            lmu_keys::lmu_press_key,
            coach::lap_coach,
            mobile_server::set_remote_control,
            mobile_server::remote_control_token,
            streamdeck::streamdeck_status,
            streamdeck::streamdeck_install,
            lmu_keys::lmu_add_electronics_keys,
            wheel_input::wheel_input_devices,
            wheel_input::set_watched_keys,
            app_close_finish,
            commands::synthesize_qwen3_tts,
            commands::qwen3_voice_phrase,
            commands::stream_qwen3_tts,
            commands::cancel_qwen3_stream,
            commands::update_native_fx,
            commands::fx_set_enabled,
            commands::radio_log_append,
            commands::open_radio_log_folder,
            commands::get_native_fx_status,
            commands::load_native_fx_lut,
            commands::clear_native_fx_lut,
            commands::list_fx_cube_luts,
            commands::load_fx_cube_lut_file,
            commands::open_fx_presets_folder,
            commands::save_fx_cube_lut_file,
            commands::list_fx_preset_files,
            commands::read_fx_preset_file,
            commands::update_audio3d,
            commands::get_audio3d_status,
            commands::get_dlssnr_status,
            commands::install_dlssnr_amd,
            commands::update_dlssnr_config,
            commands::open_dlssnr_folder,
            commands::pick_nvngx_dll,
            llm_local::llm_local_status,
            llm_local::llm_local_install,
            llm_local::llm_local_remove,
            llm_local::llm_local_ensure,
            llm_local::llm_local_stop,
            perf_monitor::perf_sample,
            perf_monitor::perf_stop,
            elevenlabs::synthesize_elevenlabs_tts,
            elevenlabs::list_elevenlabs_voices,
            elevenlabs::clear_elevenlabs_cache,
            elevenlabs::import_elevenlabs_pack,
            elevenlabs::list_elevenlabs_packs,
            elevenlabs::delete_elevenlabs_pack,
            elevenlabs::elevenlabs_pack_index,
            elevenlabs::elevenlabs_pack_phrase,
            llm_local::intent_classify,
            haptics::haptics_config,
            haptics::haptics_status,
            haptics::haptics_test,
            haptics::haptics_event,
            haptics::haptics_ports,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
