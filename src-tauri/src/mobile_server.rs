use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::engine::PreviewSim;
use crate::AppState;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub const FIREWALL_RULE_NAME: &str = "MDT-HUD Mobile DDU (TCP 1420)";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MobileNetworkInfo {
    pub ips: Vec<String>,
    pub port: u16,
    pub url: String,
    pub pitwall_url: String,
    pub firewall_open: bool,
}

pub struct MobileRelayState {
    pub page: i64,
    pub page_seq: u64,
    pub pages: Option<Value>,
    pub mobile_theme: Option<String>,
    pub auto_popups: bool,
    pub config_seq: u64,
    pub pushed_snap: Option<Value>,
    pub pushed_at: Option<Instant>,
    pub app_config: Option<Value>,
    pub app_config_mtime: Option<SystemTime>,
    pub last_live_et: f64,
    pub last_live_change: Instant,
}

impl Default for MobileRelayState {
    fn default() -> Self {
        Self {
            page: 0,
            page_seq: 0,
            pages: None,
            mobile_theme: None,
            auto_popups: false,
            config_seq: 1,
            pushed_snap: None,
            pushed_at: None,
            app_config: None,
            app_config_mtime: None,
            last_live_et: -1.0,
            last_live_change: Instant::now(),
        }
    }
}

fn ip_priority(ip: &Ipv4Addr) -> u8 {
    let o = ip.octets();
    // VirtualBox Host-Only default subnet (192.168.56.x) -> low priority
    if o[0] == 192 && o[1] == 168 && o[2] == 56 {
        return 50;
    }
    // Standard home/office Wi-Fi & Ethernet LAN (192.168.x.x) -> highest priority
    if o[0] == 192 && o[1] == 168 {
        return 1;
    }
    // Private 10.x.x.x LAN
    if o[0] == 10 {
        return 2;
    }
    // Private 172.16.0.0 - 172.31.255.255 (often WSL/Docker/Hyper-V on .17-.31, so rank below 192.168/10)
    if o[0] == 172 && (16..=31).contains(&o[1]) {
        return 30;
    }
    // Carrier-grade NAT / Tailscale / ZeroTier (100.64.0.0/10)
    if o[0] == 100 && (64..=127).contains(&o[1]) {
        return 40;
    }
    20
}

fn is_usable_lan_ip(ip: &Ipv4Addr) -> bool {
    let o = ip.octets();
    if ip.is_loopback() || ip.is_unspecified() || ip.is_broadcast() {
        return false;
    }
    // Ignore link-local APIPA 169.254.x.x
    if o[0] == 169 && o[1] == 254 {
        return false;
    }
    true
}

pub fn detect_lan_ips() -> Vec<String> {
    let mut found: Vec<Ipv4Addr> = Vec::new();

    // 1. Probe routing table toward common private LAN gateways first, then public DNS
    for target in [
        "192.168.1.1:80",
        "192.168.0.1:80",
        "192.168.100.1:80",
        "10.0.0.1:80",
        "8.8.8.8:80",
    ] {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(target).is_ok() {
                if let Ok(addr) = sock.local_addr() {
                    if let std::net::SocketAddr::V4(v4) = addr {
                        let ip = *v4.ip();
                        if is_usable_lan_ip(&ip) && !found.contains(&ip) {
                            found.push(ip);
                        }
                    }
                }
            }
        }
    }

    // 2. On Windows, also inspect `ipconfig` output to capture all active Wi-Fi/Ethernet IPv4 adapters
    // even if a VPN tunnel overrides the default route.
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("ipconfig");
        cmd.creation_flags(CREATE_NO_WINDOW);
        if let Ok(output) = cmd.output() {
            let text = String::from_utf8_lossy(&output.stdout);
            for line in text.lines() {
                if line.contains("IPv4") || line.contains("IP Address") {
                    if let Some((_, right)) = line.split_once(':') {
                        let candidate = right
                            .trim()
                            .trim_end_matches("(Preferred)")
                            .trim_end_matches("(Preferido)")
                            .trim();
                        // Extract first valid IPv4 token
                        for token in candidate.split(|c: char| !c.is_ascii_digit() && c != '.') {
                            if !token.is_empty() {
                                if let Ok(ip) = token.parse::<Ipv4Addr>() {
                                    if is_usable_lan_ip(&ip) && !found.contains(&ip) {
                                        found.push(ip);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    found.sort_by_key(|ip| ip_priority(ip));

    let mut ips: Vec<String> = found.into_iter().map(|ip| ip.to_string()).collect();
    if ips.is_empty() {
        ips.push("localhost".to_string());
    }
    ips
}

pub fn check_firewall_rule() -> bool {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("netsh");
        cmd.args([
            "advfirewall",
            "firewall",
            "show",
            "rule",
            &format!("name={FIREWALL_RULE_NAME}"),
        ])
        .creation_flags(CREATE_NO_WINDOW);
        if let Ok(out) = cmd.output() {
            return out.status.success();
        }
        false
    }
    #[cfg(not(target_os = "windows"))]
    {
        true
    }
}

pub fn open_firewall_port() -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        let exe_path = std::env::current_exe()
            .ok()
            .and_then(|p| p.to_str().map(str::to_owned))
            .unwrap_or_default();

        // 1. Try adding the rule directly without UAC (succeeds if already running as Admin)
        let mut direct = Command::new("netsh");
        direct
            .args([
                "advfirewall",
                "firewall",
                "add",
                "rule",
                &format!("name={FIREWALL_RULE_NAME}"),
                "dir=in",
                "action=allow",
                "protocol=TCP",
                "localport=1420",
                "profile=any",
            ])
            .creation_flags(CREATE_NO_WINDOW);
        if let Ok(out) = direct.output() {
            if out.status.success() {
                if !exe_path.is_empty() {
                    let _ = Command::new("netsh")
                        .args([
                            "advfirewall",
                            "firewall",
                            "add",
                            "rule",
                            "name=MDT-HUD App (LAN)",
                            "dir=in",
                            "action=allow",
                            &format!("program={exe_path}"),
                            "profile=any",
                        ])
                        .creation_flags(CREATE_NO_WINDOW)
                        .output();
                }
                return Ok(true);
            }
        }

        // 2. Request elevation via PowerShell Start-Process -Verb RunAs
        let mut cmd_str = format!(
            "netsh advfirewall firewall delete rule name=\"{FIREWALL_RULE_NAME}\" >nul 2>&1 & netsh advfirewall firewall add rule name=\"{FIREWALL_RULE_NAME}\" dir=in action=allow protocol=TCP localport=1420 profile=any"
        );
        if !exe_path.is_empty() {
            cmd_str.push_str(&format!(
                " & netsh advfirewall firewall delete rule name=\"MDT-HUD App (LAN)\" >nul 2>&1 & netsh advfirewall firewall add rule name=\"MDT-HUD App (LAN)\" dir=in action=allow program=\"{exe_path}\" profile=any"
            ));
        }

        let ps_script = format!(
            "Start-Process -FilePath 'cmd.exe' -ArgumentList '/c {}' -Verb RunAs -WindowStyle Hidden -Wait",
            cmd_str.replace('\'', "''")
        );

        let mut ps = Command::new("powershell");
        ps.args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            &ps_script,
        ])
        .creation_flags(CREATE_NO_WINDOW);

        let _ = ps.output().map_err(|e| e.to_string())?;
        Ok(check_firewall_rule())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(true)
    }
}

pub fn get_network_info() -> MobileNetworkInfo {
    let ips = detect_lan_ips();
    let primary = ips.first().cloned().unwrap_or_else(|| "localhost".to_string());
    MobileNetworkInfo {
        ips,
        port: 1420,
        url: format!("http://{primary}:1420/#mobile"),
        pitwall_url: format!("http://{primary}:1420/#pitwall"),
        firewall_open: check_firewall_rule(),
    }
}

fn url_decode(input: &str) -> String {
    let mut out = Vec::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

pub fn spawn(app: AppHandle, relay: Arc<Mutex<MobileRelayState>>) {
    // Automatically ensure the Windows Firewall port 1420 rule is registered on first launch
    let app_for_fw = app.clone();
    thread::Builder::new()
        .name("mobile-firewall-check".into())
        .spawn(move || {
            #[cfg(target_os = "windows")]
            {
                if !check_firewall_rule() {
                    let state = app_for_fw.state::<AppState>();
                    let marker = state.data_dir.join("firewall_port_1420_v1.flag");
                    if !marker.exists() {
                        let _ = std::fs::write(&marker, b"1");
                        let _ = open_firewall_port();
                    }
                }
            }
        })
        .ok();

    // Always bind a local loopback relay on 127.0.0.1:1422 so Vite dev server (port 1420) can proxy
    // /__mobile_stream and /__mobile_state directly to Rust's native 30Hz telemetry thread (never throttled by WebView2).
    {
        let app_dev = app.clone();
        let relay_dev = relay.clone();
        thread::Builder::new()
            .name("mobile-http-local".into())
            .spawn(move || {
                if let Ok(listener) = TcpListener::bind("127.0.0.1:1422") {
                    for stream in listener.incoming().flatten() {
                        let app = app_dev.clone();
                        let relay = relay_dev.clone();
                        thread::spawn(move || {
                            let _ = handle_client(stream, &app, &relay);
                        });
                    }
                }
            })
            .ok();
    }

    thread::Builder::new()
        .name("mobile-http".into())
        .spawn(move || {
            let listener = loop {
                match TcpListener::bind("0.0.0.0:1420") {
                    Ok(l) => break l,
                    Err(_) => thread::sleep(Duration::from_secs(2)),
                }
            };
            for stream in listener.incoming().flatten() {
                let app = app.clone();
                let relay = relay.clone();
                thread::spawn(move || {
                    let _ = handle_client(stream, &app, &relay);
                });
            }
        })
        .expect("spawn mobile http server");
}

fn handle_client(
    mut stream: TcpStream,
    app: &AppHandle,
    relay: &Arc<Mutex<MobileRelayState>>,
) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let mut buf = vec![0u8; 65536];
    let mut total_read = 0usize;
    let header_end;
    loop {
        let n = stream.read(&mut buf[total_read..])?;
        if n == 0 {
            return Ok(());
        }
        total_read += n;
        if let Some(pos) = buf[..total_read].windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if total_read >= buf.len() {
            return Ok(());
        }
    }

    let header_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = header_str.lines();
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let raw_path = parts.next().unwrap_or("/");
    let (clean_path, query_str) = raw_path.split_once('?').unwrap_or((raw_path, ""));

    let mut content_length = 0usize;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse::<usize>().unwrap_or(0);
            }
        }
    }

    let mut body_bytes = buf[header_end..total_read].to_vec();
    while body_bytes.len() < content_length && body_bytes.len() < 2_097_152 {
        let mut chunk = [0u8; 8192];
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        body_bytes.extend_from_slice(&chunk[..n]);
    }

    // Stream Deck plugin: before the permissive OPTIONS reply, so a web page can never call it.
    if clean_path.starts_with("/__deck/") {
        return handle_deck(&mut stream, app, method, clean_path, &header_str, &body_bytes);
    }

    if method.eq_ignore_ascii_case("OPTIONS") {
        let resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, PUT, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Accept, *\r\nAccess-Control-Allow-Private-Network: true\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        stream.write_all(resp.as_bytes())?;
        return Ok(());
    }

    if clean_path == "/__spotter_files" {
        let state = app.state::<AppState>();
        crate::commands::ensure_spotter_profiles(&state.data_dir);
        let manifest = crate::commands::scan_spotter_manifest(&state.data_dir.join("Perfil"));
        let body = serde_json::to_vec(&manifest).unwrap_or_default();
        return send_response(&mut stream, "200 OK", "application/json", &body);
    }

    if clean_path == "/__mobile_info" {
        let info = get_network_info();
        let body = serde_json::to_vec(&info).unwrap_or_default();
        return send_response(&mut stream, "200 OK", "application/json", &body);
    }

    if clean_path == "/__mobile_track_map" {
        let mut track_name = String::new();
        for kv in query_str.split('&') {
            if let Some((k, v)) = kv.split_once('=') {
                if k == "track" {
                    track_name = url_decode(v);
                }
            }
        }
        let state = app.state::<AppState>();
        let map = if !track_name.is_empty() {
            state.db.track_map(&track_name).ok().flatten()
        } else {
            None
        };
        let body = serde_json::to_vec(&map).unwrap_or_else(|_| b"null".to_vec());
        return send_response(&mut stream, "200 OK", "application/json", &body);
    }

    if clean_path.starts_with("/lmu-api/rest/watch/focus/")
        || clean_path.starts_with("/rest/watch/focus/")
        || clean_path == "/__focus_vehicle"
    {
        let slot_id = if clean_path.starts_with("/lmu-api/rest/watch/focus/") {
            clean_path.trim_start_matches("/lmu-api/rest/watch/focus/").trim_matches('/').parse::<i64>().ok()
        } else if clean_path.starts_with("/rest/watch/focus/") {
            clean_path.trim_start_matches("/rest/watch/focus/").trim_matches('/').parse::<i64>().ok()
        } else {
            query_str.split('&').find_map(|part| {
                if let Some((k, v)) = part.split_once('=') {
                    if k == "slotId" {
                        return v.parse::<i64>().ok();
                    }
                }
                None
            })
        };

        if let Some(id) = slot_id {
            let ok = crate::commands::lmu_rest_focus(id);
            let resp = if ok {
                b"{\"ok\":true}".to_vec()
            } else {
                b"{\"ok\":false,\"error\":\"lmu_unreachable\"}".to_vec()
            };
            return send_response(&mut stream, "200 OK", "application/json", &resp);
        }
    }

    if clean_path == "/__mobile_focus" {
        let state = app.state::<AppState>();
        let mut focus_ok = true;
        if let Ok(parsed) = serde_json::from_slice::<Value>(&body_bytes) {
            if let Some(slot) = parsed.get("slotId").or_else(|| parsed.get("focusSlotId")).and_then(Value::as_i64) {
                state.shared.focused_slot.store(slot as i32, Ordering::Release);
                focus_ok = crate::commands::lmu_rest_focus(slot);
            }
        }
        let body = if focus_ok { b"{\"ok\":true}".as_slice() } else { b"{\"ok\":false}".as_slice() };
        return send_response(&mut stream, "200 OK", "application/json", body);
    }

    if clean_path.starts_with("/__remote/") {
        return handle_remote(&mut stream, app, clean_path, &header_str, &body_bytes);
    }

    if clean_path == "/__streamer_cmd" {
        let state = app.state::<AppState>();
        let mut action = String::new();
        let mut value = String::new();

        for kv in query_str.split('&') {
            if let Some((k, v)) = kv.split_once('=') {
                if k == "action" {
                    action = url_decode(v);
                } else if k == "value" {
                    value = url_decode(v);
                }
            }
        }
        if action.is_empty() && !body_bytes.is_empty() {
            if let Ok(parsed) = serde_json::from_slice::<Value>(&body_bytes) {
                if let Some(a) = parsed.get("action").and_then(Value::as_str) {
                    action = a.to_string();
                }
                if let Some(v) = parsed.get("value") {
                    value = v.as_str().map(str::to_owned).unwrap_or_else(|| v.to_string());
                }
            }
        }

        let mut ok = true;
        match action.as_str() {
            "toggle_overlay" => {
                let next = !state.overlay_visible.load(Ordering::Acquire);
                let _ = crate::commands::set_overlay_visible(app.clone(), next);
            }
            "show_overlay" => {
                let _ = crate::commands::set_overlay_visible(app.clone(), true);
            }
            "hide_overlay" => {
                let _ = crate::commands::set_overlay_visible(app.clone(), false);
            }
            "toggle_edit" => {
                let next = !state.edit_mode.load(Ordering::Acquire);
                let _ = crate::commands::set_edit_mode(app.clone(), next);
            }
            "toggle_demo" => {
                let next = !state.shared.demo.load(Ordering::Acquire);
                state.shared.demo.store(next, Ordering::Release);
                let _ = app.emit("demo-mode", next);
            }
            "mobile_page_next" | "mobile_page_prev" => {
                let mut st = relay.lock().unwrap_or_else(|e| e.into_inner());
                let delta = if action == "mobile_page_next" { 1 } else { -1 };
                st.page += delta;
                st.page_seq += 1;
            }
            "focus_driver" => {
                if let Ok(slot) = value.parse::<i64>() {
                    state.shared.focused_slot.store(slot as i32, Ordering::Release);
                    ok = crate::commands::lmu_rest_focus(slot);
                } else {
                    ok = false;
                }
            }
            "focus_player" => {
                let snap = state.shared.latest.read().ok().map(|s| s.clone());
                if let Some(me) = snap.and_then(|s| s.vehicles.into_iter().find(|v| v.is_player)) {
                    let slot = me.slot_id as i64;
                    state.shared.focused_slot.store(slot as i32, Ordering::Release);
                    ok = crate::commands::lmu_rest_focus(slot);
                } else {
                    ok = false;
                }
            }
            "focus_leader" => {
                let snap = state.shared.latest.read().ok().map(|s| s.clone());
                if let Some(leader) = snap.and_then(|s| s.vehicles.into_iter().min_by_key(|v| v.place)) {
                    let slot = leader.slot_id as i64;
                    state.shared.focused_slot.store(slot as i32, Ordering::Release);
                    ok = crate::commands::lmu_rest_focus(slot);
                } else {
                    ok = false;
                }
            }
            "focus_battle" => {
                let snap = state.shared.latest.read().ok().map(|s| s.clone());
                if let Some(mut cars) = snap.map(|s| s.vehicles) {
                    cars.retain(|v| !v.in_pits && !v.in_garage);
                    cars.sort_by_key(|v| v.place);
                    let mut best: Option<(f64, i64)> = None;
                    for pair in cars.windows(2) {
                        let gap = (pair[1].time_behind_leader - pair[0].time_behind_leader).abs();
                        if gap > 0.01 && best.is_none_or(|(g, _)| gap < g) {
                            best = Some((gap, pair[1].slot_id as i64));
                        }
                    }
                    if let Some((_, slot)) = best {
                        state.shared.focused_slot.store(slot as i32, Ordering::Release);
                        ok = crate::commands::lmu_rest_focus(slot);
                    } else {
                        ok = false;
                    }
                } else {
                    ok = false;
                }
            }
            "toggle_broadcast" | "toggle_spotter" | "next_profile" | "set_profile" | "set_theme" | "toggle_widget" => {
                let _ = app.emit("streamer-action", json!({ "action": action, "value": value }));
            }
            _ => {
                ok = false;
            }
        }

        let body = serde_json::to_vec(&json!({ "ok": ok, "action": action, "value": value })).unwrap_or_else(|_| b"{}".to_vec());
        return send_response(&mut stream, "200 OK", "application/json", &body);
    }

    if clean_path == "/__mobile_snap" {
        let _ = stream.set_nodelay(true);
        let state = app.state::<AppState>();

        let mut client_cfg_seq: Option<u64> = None;
        for kv in query_str.split('&') {
            if let Some((k, v)) = kv.split_once('=') {
                if k == "cfgSeq" {
                    client_cfg_seq = v.parse::<u64>().ok();
                }
            }
        }

        let live_snap = state.shared.latest.read().ok().map(|s| s.clone());
        let demo_on = state.shared.demo.load(Ordering::Acquire);

        let mut st = relay.lock().unwrap_or_else(|e| e.into_inner());

        // Check if disk config.json was updated (immediately if not yet loaded, else at most every 300ms)
        if st.app_config.is_none() || st.last_live_change.elapsed() >= Duration::from_millis(300) {
            st.last_live_change = Instant::now();
            if let Ok(meta) = std::fs::metadata(&state.config_path) {
                if let Ok(mtime) = meta.modified() {
                    if st.app_config_mtime != Some(mtime) {
                        if let Ok(text) = std::fs::read_to_string(&state.config_path) {
                            if let Ok(val) = serde_json::from_str::<Value>(&text) {
                                if st.mobile_theme.is_none() {
                                    if let Some(t) = val.pointer("/general/theme").and_then(Value::as_str) {
                                        if t != "custom" {
                                            st.mobile_theme = Some(t.to_string());
                                        }
                                    }
                                }
                                st.app_config = Some(val);
                                st.app_config_mtime = Some(mtime);
                                st.config_seq += 1;
                            }
                        }
                    }
                }
            }
        }

        let is_pushed_fresh = st.pushed_at.map_or(false, |t| t.elapsed() < Duration::from_millis(2000));
        let pushed = if is_pushed_fresh { st.pushed_snap.clone() } else { None };
        let page = st.page;
        let page_seq = st.page_seq;
        let pages = st.pages.clone();
        let mobile_theme = st.mobile_theme.clone();
        let auto_popups = st.auto_popups;
        let config_seq = st.config_seq;
        let include_config = client_cfg_seq != Some(config_seq);
        let app_config = if include_config { st.app_config.clone() } else { None };
        drop(st);

        let final_snap = if let Some(ref s) = live_snap {
            if s.player.is_some() {
                serde_json::to_value(s).ok()
            } else if pushed.is_some() {
                pushed
            } else if demo_on {
                let mut guard = state.preview.lock().unwrap_or_else(|e| e.into_inner());
                let sim = guard.get_or_insert_with(|| PreviewSim::new(state.db.clone()));
                serde_json::to_value(sim.next()).ok()
            } else {
                None
            }
        } else if pushed.is_some() {
            pushed
        } else if demo_on {
            let mut guard = state.preview.lock().unwrap_or_else(|e| e.into_inner());
            let sim = guard.get_or_insert_with(|| PreviewSim::new(state.db.clone()));
            serde_json::to_value(sim.next()).ok()
        } else {
            None
        };

        let mut payload = json!({
            "page": page,
            "pageSeq": page_seq,
            "pages": pages,
            "mobileTheme": mobile_theme,
            "autoPopups": auto_popups,
            "configSeq": config_seq,
            "overlayVisible": state.overlay_visible.load(Ordering::Acquire),
            "editMode": state.edit_mode.load(Ordering::Acquire),
            "demo": demo_on,
            "broadcastMode": state.shared.broadcast_mode.load(Ordering::Acquire),
            "snap": final_snap,
        });
        if let Some(cfg) = app_config {
            payload["appConfig"] = cfg;
        }
        let body = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());
        return send_response(&mut stream, "200 OK", "application/json", &body);
    }

    if clean_path == "/__mobile_stream" {
        let state = app.state::<AppState>();
        let _ = stream.set_nodelay(true);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(3600)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(8)));

        let sse_init = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache, no-transform\r\nX-Accel-Buffering: no\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Private-Network: true\r\n\r\n";
        if stream.write_all(sse_init.as_bytes()).is_err() || stream.flush().is_err() {
            return Ok(());
        }

        let mut sent_config_seq: Option<u64> = None;

        loop {
            let live_snap = state.shared.latest.read().ok().map(|s| s.clone());
            let demo_on = state.shared.demo.load(Ordering::Acquire);

            let mut st = relay.lock().unwrap_or_else(|e| e.into_inner());

            // Check if disk config.json was updated
            if let Ok(meta) = std::fs::metadata(&state.config_path) {
                if let Ok(mtime) = meta.modified() {
                    if st.app_config_mtime != Some(mtime) {
                        if let Ok(text) = std::fs::read_to_string(&state.config_path) {
                            if let Ok(val) = serde_json::from_str::<Value>(&text) {
                                if st.mobile_theme.is_none() {
                                    if let Some(t) = val.pointer("/general/theme").and_then(Value::as_str) {
                                        if t != "custom" {
                                            st.mobile_theme = Some(t.to_string());
                                        }
                                    }
                                }
                                st.app_config = Some(val);
                                st.app_config_mtime = Some(mtime);
                                st.config_seq += 1;
                            }
                        }
                    }
                }
            }

            let snap_val = if let Some(ref s) = live_snap {
                if s.player.is_some() {
                    serde_json::to_value(s).ok()
                } else {
                    None
                }
            } else {
                None
            };

            let is_pushed_fresh = st.pushed_at.map_or(false, |t| t.elapsed() < Duration::from_millis(2000));
            let pushed = if is_pushed_fresh { st.pushed_snap.clone() } else { None };

            let page = st.page;
            let page_seq = st.page_seq;
            let pages = st.pages.clone();
            let mobile_theme = st.mobile_theme.clone();
            let auto_popups = st.auto_popups;
            let config_seq = st.config_seq;
            let include_config = sent_config_seq != Some(config_seq);
            let app_config = if include_config {
                st.app_config.clone()
            } else {
                None
            };
            if include_config && app_config.is_some() {
                sent_config_seq = Some(config_seq);
            }
            drop(st);

            let final_snap = if snap_val.is_some() {
                snap_val
            } else if pushed.is_some() {
                pushed
            } else if demo_on {
                let mut guard = state.preview.lock().unwrap_or_else(|e| e.into_inner());
                let sim = guard.get_or_insert_with(|| PreviewSim::new(state.db.clone()));
                serde_json::to_value(sim.next()).ok()
            } else {
                None
            };

            let mut payload = json!({
                "page": page,
                "pageSeq": page_seq,
                "pages": pages,
                "mobileTheme": mobile_theme,
                "autoPopups": auto_popups,
                "configSeq": config_seq,
                "snap": final_snap,
            });
            if let Some(cfg) = app_config {
                payload["appConfig"] = cfg;
            }

            if let Ok(body) = serde_json::to_string(&payload) {
                let chunk = format!("data: {}\n\n", body);
                if stream.write_all(chunk.as_bytes()).is_err() || stream.flush().is_err() {
                    break;
                }
            }

            thread::sleep(Duration::from_millis(33)); // 30Hz streaming
        }

        return Ok(());
    }

    if clean_path == "/__mobile_state" {
        let state = app.state::<AppState>();
        if method.eq_ignore_ascii_case("POST") {
            let mut st = relay.lock().unwrap_or_else(|e| e.into_inner());
            let mut emit_cfg: Option<Value> = None;
            if let Ok(parsed) = serde_json::from_slice::<Value>(&body_bytes) {
                if let Some(p) = parsed.get("page").and_then(Value::as_i64) {
                    st.page = p;
                    st.page_seq += 1;
                }
                if let Some(pages) = parsed.get("pages") {
                    if pages.is_array() {
                        st.pages = Some(pages.clone());
                        st.config_seq += 1;
                    }
                }
                if let Some(theme) = parsed.get("mobileTheme").and_then(Value::as_str) {
                    st.mobile_theme = Some(theme.to_string());
                    st.config_seq += 1;
                }
                if let Some(ap) = parsed.get("autoPopups").and_then(Value::as_bool) {
                    st.auto_popups = ap;
                    st.config_seq += 1;
                }
                if let Some(cfg) = parsed.get("appConfig") {
                    if cfg.is_object() {
                        if let Ok(text) = serde_json::to_string_pretty(cfg) {
                            let _ = std::fs::write(&state.config_path, text);
                            if let Ok(meta) = std::fs::metadata(&state.config_path) {
                                st.app_config_mtime = meta.modified().ok();
                            }
                        }
                        st.app_config = Some(cfg.clone());
                        st.config_seq += 1;
                        emit_cfg = Some(cfg.clone());
                    }
                }
                if let Some(slot) = parsed.get("focusSlotId").or_else(|| parsed.get("slotId")).and_then(Value::as_i64) {
                    state.shared.focused_slot.store(slot as i32, Ordering::Release);
                    let _ = tokio::task::spawn_blocking(move || crate::commands::lmu_rest_focus(slot));
                }
                if let Some(snap) = parsed.get("snap") {
                    if !snap.is_null() {
                        st.pushed_snap = Some(snap.clone());
                        st.pushed_at = Some(Instant::now());
                    }
                }
            }
            let resp_json = json!({
                "page": st.page,
                "pageSeq": st.page_seq,
                "configSeq": st.config_seq,
            });
            drop(st);
            if let Some(cfg) = emit_cfg {
                let _ = app.emit("config-changed", &cfg);
            }
            let body = serde_json::to_vec(&resp_json).unwrap_or_default();
            return send_response(&mut stream, "200 OK", "application/json", &body);
        }

        // GET /__mobile_state. `?lite=1` (the PC app's own poll) skips the snapshot and the whole
        // config (~400 KB together): it only reads the page, theme and sequence numbers.
        let lite = query_str.split('&').any(|kv| kv == "lite=1");
        let live_snap = if lite { None } else { state.shared.latest.read().ok().map(|s| s.clone()) };
        let demo_on = state.shared.demo.load(std::sync::atomic::Ordering::Acquire);

        let mut st = relay.lock().unwrap_or_else(|e| e.into_inner());

        // Check if disk config.json was updated
        if let Ok(meta) = std::fs::metadata(&state.config_path) {
            if let Ok(mtime) = meta.modified() {
                if st.app_config_mtime != Some(mtime) {
                    if let Ok(text) = std::fs::read_to_string(&state.config_path) {
                        if let Ok(val) = serde_json::from_str::<Value>(&text) {
                            if st.mobile_theme.is_none() {
                                if let Some(t) = val.pointer("/general/theme").and_then(Value::as_str) {
                                    if t != "custom" {
                                        st.mobile_theme = Some(t.to_string());
                                    }
                                }
                            }
                            st.app_config = Some(val);
                            st.app_config_mtime = Some(mtime);
                            st.config_seq += 1;
                        }
                    }
                }
            }
        }

        let snap_val = if let Some(ref s) = live_snap {
            if s.player.is_some() {
                serde_json::to_value(s).ok()
            } else {
                None
            }
        } else {
            None
        };

        let is_pushed_fresh = st.pushed_at.map_or(false, |t| t.elapsed() < Duration::from_millis(2000));
        let pushed = if is_pushed_fresh && !lite { st.pushed_snap.clone() } else { None };
        let page = st.page;
        let page_seq = st.page_seq;
        let pages = st.pages.clone();
        let mobile_theme = st.mobile_theme.clone();
        let auto_popups = st.auto_popups;
        let config_seq = st.config_seq;
        let app_config = if lite { None } else { st.app_config.clone() };
        drop(st);

        let final_snap = if lite {
            None
        } else if snap_val.is_some() {
            snap_val
        } else if pushed.is_some() {
            pushed
        } else if demo_on {
            let mut guard = state.preview.lock().unwrap_or_else(|e| e.into_inner());
            let sim = guard.get_or_insert_with(|| PreviewSim::new(state.db.clone()));
            serde_json::to_value(sim.next()).ok()
        } else {
            None
        };

        let body = serde_json::to_vec(&json!({
            "page": page,
            "pageSeq": page_seq,
            "pages": pages,
            "mobileTheme": mobile_theme,
            "autoPopups": auto_popups,
            "configSeq": config_seq,
            "appConfig": app_config,
            "snap": final_snap,
        }))
        .unwrap_or_default();
        return send_response(&mut stream, "200 OK", "application/json", &body);
    }

    // Check if custom audio exists on disk in %APPDATA%/MDT-HUD/Perfil/
    if clean_path.starts_with("/Perfil/") {
        let state = app.state::<AppState>();
        let rel_raw = clean_path.trim_start_matches("/Perfil/");
        let rel = url_decode(rel_raw);
        let disk_file = state.data_dir.join("Perfil").join(&rel);
        if disk_file.is_file() {
            if let Ok(bytes) = std::fs::read(&disk_file) {
                let mime = if rel.ends_with(".mp3") {
                    "audio/mpeg"
                } else if rel.ends_with(".ogg") {
                    "audio/ogg"
                } else {
                    "audio/wav"
                };
                return send_response(&mut stream, "200 OK", mime, &bytes);
            }
        }
    }

    if clean_path.starts_with("/Sound/") {
        let state = app.state::<AppState>();
        let rel_raw = clean_path.trim_start_matches("/Sound/");
        let rel = url_decode(rel_raw);
        let mut candidates = Vec::new();
        candidates.push(state.data_dir.join("Sound").join(&rel));
        candidates.push(PathBuf::from("public/Sound").join(&rel));
        candidates.push(PathBuf::from("Sound").join(&rel));
        if let Ok(exe) = std::env::current_exe() {
            if let Some(parent) = exe.parent() {
                candidates.push(parent.join("Sound").join(&rel));
                candidates.push(parent.join("public").join("Sound").join(&rel));
                candidates.push(parent.join("resources").join("public").join("Sound").join(&rel));
                candidates.push(parent.join("resources").join("Sound").join(&rel));
            }
        }
        for cand in candidates {
            if cand.is_file() {
                if let Ok(bytes) = std::fs::read(&cand) {
                    let mime = if rel.ends_with(".mp3") {
                        "audio/mpeg"
                    } else if rel.ends_with(".ogg") {
                        "audio/ogg"
                    } else {
                        "audio/wav"
                    };
                    return send_response(&mut stream, "200 OK", mime, &bytes);
                }
            }
        }
    }

    // Serve static frontend assets (in debug/dev builds, prefer fresh dist/ on disk so mobile picks up rebuilds immediately)
    let asset_path = match clean_path {
        "/" | "/mobile" | "/dash" | "/ddu" | "/pitwall" | "/streamer" | "/broadcast" | "/overlay" => "index.html".to_string(),
        p => p.trim_start_matches('/').to_string(),
    };

    if cfg!(debug_assertions) {
        let candidates = [
            PathBuf::from("dist").join(&asset_path),
            PathBuf::from("../dist").join(&asset_path),
        ];
        for cand in candidates {
            if cand.is_file() {
                if let Ok(bytes) = std::fs::read(&cand) {
                    let mime = if asset_path.ends_with(".html") {
                        "text/html; charset=utf-8"
                    } else if asset_path.ends_with(".js") {
                        "application/javascript; charset=utf-8"
                    } else if asset_path.ends_with(".css") {
                        "text/css; charset=utf-8"
                    } else if asset_path.ends_with(".png") {
                        "image/png"
                    } else if asset_path.ends_with(".svg") {
                        "image/svg+xml"
                    } else if asset_path.ends_with(".woff2") {
                        "font/woff2"
                    } else if asset_path.ends_with(".woff") {
                        "font/woff"
                    } else {
                        "application/octet-stream"
                    };
                    return send_response(&mut stream, "200 OK", mime, &bytes);
                }
            }
        }
    }

    let resolver = app.asset_resolver();
    if let Some(asset) = resolver
        .get(asset_path.clone())
        .or_else(|| resolver.get("index.html".to_string()))
    {
        return send_response(&mut stream, "200 OK", asset.mime_type(), asset.bytes());
    }

    send_response(&mut stream, "404 Not Found", "text/plain", b"Not Found")
}

// ---------------------------------------------------------------- remote pit wall control
//
// A phone or tablet on the pit wall view can change LMU's pit menu and the car's electronics. Off
// until the driver turns it on in MDT, and every call needs the secret code that only the pit wall
// link shown in MDT carries (this server answers any web page, so a page in a browser on the same
// network must not be able to change the stop).

/// The driver allowed remote control (set from the main window, see `set_remote_control`).
pub static REMOTE_CONTROL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Secret code of the pit wall link, kept in the data folder so a phone keeps working after restarts.
pub fn remote_token(data_dir: &std::path::Path) -> String {
    let path = data_dir.join("remote_token.txt");
    if let Ok(t) = std::fs::read_to_string(&path) {
        let t = t.trim().to_string();
        if t.len() >= 16 {
            return t;
        }
    }
    let mut bytes = [0u8; 12];
    let _ = getrandom::fill(&mut bytes);
    let t: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let _ = std::fs::write(&path, &t);
    t
}

#[tauri::command]
pub fn set_remote_control(enabled: bool) {
    REMOTE_CONTROL.store(enabled, Ordering::Release);
}

#[tauri::command]
pub fn remote_control_token(state: tauri::State<AppState>) -> String {
    remote_token(&state.data_dir)
}

fn handle_remote(stream: &mut TcpStream, app: &AppHandle, path: &str, headers: &str, body: &[u8]) -> std::io::Result<()> {
    let reply = |stream: &mut TcpStream, status: &str, v: Value| send_response(stream, status, "application/json", &serde_json::to_vec(&v).unwrap_or_default());
    let enabled = REMOTE_CONTROL.load(Ordering::Acquire);
    if path == "/__remote/status" {
        return reply(stream, "200 OK", json!({ "enabled": enabled }));
    }
    if !enabled {
        return reply(stream, "403 Forbidden", json!({ "ok": false, "error": "El control desde el pit wall está desactivado en MDT (Ajustes → Volante)." }));
    }
    let state = app.state::<AppState>();
    let token = remote_token(&state.data_dir);
    let sent = headers
        .lines()
        .find_map(|l| l.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case("x-mdt-token")).map(|(_, v)| v.trim().to_string()))
        .unwrap_or_default();
    if sent != token {
        return reply(stream, "403 Forbidden", json!({ "ok": false, "error": "Código del pit wall no válido: abre el enlace o QR que muestra MDT." }));
    }
    let body: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let result: Result<Value, String> = match path {
        "/__remote/pit" => tauri::async_runtime::block_on(async {
            let menu = crate::lmu_pit::lmu_pit_menu().await?;
            let estimate = crate::lmu_pit::lmu_pitstop_estimate().await.ok();
            Ok(json!({ "menu": menu, "estimate": estimate }))
        }),
        "/__remote/pit_set" => {
            let pmc = body.get("pmc").and_then(Value::as_i64).unwrap_or(-1);
            let setting = body.get("setting").and_then(Value::as_i64);
            let step = body.get("step").and_then(Value::as_i64);
            tauri::async_runtime::block_on(crate::lmu_pit::lmu_pit_menu_set(pmc, setting, step)).map(|menu| {
                // The driver hears what the pit wall changed (main window, lib/remoteControl).
                let _ = app.emit_to("main", "remote-pit-changed", pmc);
                json!({ "menu": menu })
            })
        }
        "/__remote/engineer" => {
            let _ = app.emit_to("main", "remote-engineer", body.clone());
            Ok(json!({ "queued": true }))
        }
        "/__remote/profiles" => {
            let names: Vec<String> = std::fs::read_to_string(&state.config_path)
                .ok()
                .and_then(|t| serde_json::from_str::<Value>(&t).ok())
                .and_then(|c| c.pointer("/aiEngineer/elecProfiles").and_then(Value::as_object).map(|o| o.keys().cloned().collect()))
                .unwrap_or_default();
            Ok(json!({ "profiles": names }))
        }
        _ => Err("Ruta desconocida".into()),
    };
    match result {
        Ok(mut v) => {
            v["ok"] = Value::Bool(true);
            reply(stream, "200 OK", v)
        }
        Err(e) => reply(stream, "200 OK", json!({ "ok": false, "error": e })),
    }
}

/// The Stream Deck plugin (streamdeck/com.mdt.hud.sdPlugin) on this PC: live data for its keys,
/// the LMU pit menu, and the engineer and app actions of its buttons (carried out by the main
/// window, lib/remoteControl). Only from this PC and never from a browser: no CORS, no Origin, and
/// the plugin's own header (which a page could only send after a preflight this route refuses).
fn handle_deck(stream: &mut TcpStream, app: &AppHandle, method: &str, path: &str, headers: &str, body: &[u8]) -> std::io::Result<()> {
    let plain = |stream: &mut TcpStream, status: &str, v: Value| {
        let body = serde_json::to_vec(&v).unwrap_or_default();
        let head = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n", body.len());
        stream.write_all(head.as_bytes())?;
        stream.write_all(&body)
    };
    let local = stream.peer_addr().map(|a| a.ip().is_loopback()).unwrap_or(false);
    let header = |name: &str| headers.lines().any(|l| l.split_once(':').is_some_and(|(k, _)| k.trim().eq_ignore_ascii_case(name)));
    if !local || method.eq_ignore_ascii_case("OPTIONS") || header("origin") || !header("x-mdt-deck") {
        return plain(stream, "403 Forbidden", json!({ "ok": false }));
    }
    let state = app.state::<AppState>();
    let body: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let result: Result<Value, String> = match path {
        "/__deck/state" => {
            let demo = state.shared.demo.load(Ordering::Acquire);
            let live = state.shared.latest.read().ok().map(|s| s.clone()).filter(|s| s.player.is_some());
            let snap = match live {
                Some(s) => serde_json::to_value(s).ok(),
                None if demo => {
                    let mut guard = state.preview.lock().unwrap_or_else(|e| e.into_inner());
                    let sim = guard.get_or_insert_with(|| PreviewSim::new(state.db.clone()));
                    serde_json::to_value(sim.next()).ok()
                }
                None => None,
            };
            // The player's car and its class rivals one place ahead and behind (the rival keys);
            // nothing else about the others.
            let margin = deck_fuel_margin(&state.config_path);
            let snap = snap.map(|mut s| {
                if let Some(cars) = s.get_mut("vehicles").and_then(Value::as_array_mut) {
                    deck_keep_rivals(cars);
                }
                if let Some(o) = s.as_object_mut() {
                    o.remove("raceControl");
                    o.insert("deckFuelMargin".into(), json!(margin));
                }
                s
            });
            Ok(json!({
                "snap": snap,
                "demo": demo,
                "overlayVisible": state.overlay_visible.load(Ordering::Acquire),
                "broadcastMode": state.shared.broadcast_mode.load(Ordering::Acquire),
            }))
        }
        "/__deck/pit" => tauri::async_runtime::block_on(async {
            let menu = crate::lmu_pit::lmu_pit_menu().await?;
            Ok(json!({ "menu": menu }))
        }),
        "/__deck/pit_set" => {
            let pmc = body.get("pmc").and_then(Value::as_i64).unwrap_or(-1);
            let setting = body.get("setting").and_then(Value::as_i64);
            let step = body.get("step").and_then(Value::as_i64);
            tauri::async_runtime::block_on(crate::lmu_pit::lmu_pit_menu_set(pmc, setting, step)).map(|menu| {
                let _ = app.emit_to("main", "deck-pit-changed", pmc);
                json!({ "menu": menu })
            })
        }
        "/__deck/action" => {
            let action = body.get("action").and_then(Value::as_str).unwrap_or("").to_string();
            match action.as_str() {
                "toggle_overlay" => {
                    let next = !state.overlay_visible.load(Ordering::Acquire);
                    let _ = crate::commands::set_overlay_visible(app.clone(), next);
                }
                "toggle_fx" => crate::trigger_fx_toggle(app),
                "next_profile" | "toggle_broadcast" => {
                    let _ = app.emit("streamer-action", json!({ "action": action, "value": "" }));
                }
                _ => {
                    let _ = app.emit_to("main", "deck-action", body.clone());
                }
            }
            Ok(json!({ "action": action }))
        }
        _ => Err("Ruta desconocida".into()),
    };
    match result {
        Ok(mut v) => {
            v["ok"] = Value::Bool(true);
            plain(stream, "200 OK", v)
        }
        Err(e) => plain(stream, "200 OK", json!({ "ok": false, "error": e })),
    }
}

/// Keeps the player's car and the cars of its class one class place ahead and behind.
fn deck_keep_rivals(cars: &mut Vec<Value>) {
    let is_me = |v: &Value| v.get("isPlayer").and_then(Value::as_bool).unwrap_or(false);
    let class_of = |v: &Value| v.get("class").and_then(Value::as_str).unwrap_or("").to_string();
    let place_of = |v: &Value| v.get("classPlace").and_then(Value::as_i64).unwrap_or(0);
    let mine = cars.iter().find(|v| is_me(v)).map(|v| (class_of(v), place_of(v)));
    cars.retain(|v| {
        is_me(v) || mine.as_ref().is_some_and(|(class, place)| *place > 0 && class_of(v) == *class && (place_of(v) - place).abs() == 1)
    });
}

/// The fuel margin in laps of Ajustes (`aiEngineer.fuelMarginLaps`), read again only when the
/// config file changes: the deck asks several times a second.
fn deck_fuel_margin(config_path: &std::path::Path) -> f64 {
    static CACHE: Mutex<Option<(std::time::SystemTime, f64)>> = Mutex::new(None);
    let modified = std::fs::metadata(config_path).and_then(|m| m.modified()).ok();
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let (Some(at), Some((seen, v))) = (modified, *cache) {
        if at == seen {
            return v;
        }
    }
    let v = std::fs::read(config_path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|c| c.pointer("/aiEngineer/fuelMarginLaps").and_then(Value::as_f64))
        .unwrap_or(0.5);
    if let Some(at) = modified {
        *cache = Some((at, v));
    }
    v
}

fn send_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, PUT, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Accept, *\r\nAccess-Control-Allow-Private-Network: true\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(body)?;
    Ok(())
}

#[cfg(test)]
mod deck_tests {
    use super::*;

    #[test]
    fn deck_keeps_only_class_neighbours() {
        let car = |me: bool, class: &str, place: i64| json!({ "isPlayer": me, "class": class, "classPlace": place });
        let mut cars = vec![
            car(false, "Hypercar", 1),
            car(false, "Hypercar", 2),
            car(false, "LMGT3", 3),
            car(true, "Hypercar", 3),
            car(false, "Hypercar", 4),
            car(false, "Hypercar", 5),
        ];
        deck_keep_rivals(&mut cars);
        let kept: Vec<(bool, i64)> = cars.iter().map(|v| (v["isPlayer"].as_bool().unwrap(), v["classPlace"].as_i64().unwrap())).collect();
        assert_eq!(kept, vec![(false, 2), (true, 3), (false, 4)]);
    }
}
