//! In-car electronics (TC, ABS, motor map, brake bias, regen, migration, ARB…) changed from MDT.
//!
//! LMU offers no way to change them live other than its own controls: writing the garage value
//! (`/rest/garage/VM_*`) only changes the setup for the next run (checked in practice). So MDT
//! presses the keyboard key that LMU has bound to the action, the way the driver would.
//!
//! - Keys are only sent while LMU is the foreground window, never to another program.
//! - LMU stores keyboard binds as DirectInput scan codes (`keyboard.json`: "Adjust Seat Up": 200 =
//!   DIK_UP), which is exactly what SendInput takes with `KEYEVENTF_SCANCODE` (≥ 0x80 = extended).
//! - LMU keeps keyboard binds apart from wheel binds, so free keys can be added for the actions
//!   without touching the driver's wheel buttons. That is done in `keyboard.json` with LMU closed
//!   (it rewrites the file on exit), after a backup.

use std::path::{Path, PathBuf};

use serde_json::Value;

/// Electronics actions as LMU names them in its controls.
pub const ACTIONS: &[&str] = &[
    "Traction Control Up",
    "Traction Control Down",
    "Traction Control 2 Up",
    "Traction Control 2 Down",
    "Traction Control Slip Angle Up",
    "Traction Control Slip Angle Down",
    "Antilock Brake System Up",
    "Antilock Brake System Down",
    "Increment Motor Map",
    "Decrement Motor Map",
    "Increment Regeneration",
    "Decrement Regeneration",
    "Bias Forward",
    "Bias Rearward",
    "Brake Migration Forward",
    "Brake Migration Rearward",
    "Inc Front ARB",
    "Dec Front ARB",
    "Inc Rear ARB",
    "Dec Rear ARB",
    "Engine Brake Map Up",
    "Engine Brake Map Down",
];

/// Keys offered for those actions, in order: keys nobody types while driving first (F13–F15, the
/// numeric keypad, the Insert/Home block), then F10/F11, then letters away from WASD.
const KEY_POOL: &[u32] = &[
    0x64, 0x65, 0x66, // F13 F14 F15
    0x52, 0x53, 0x37, 0xB5, 0x9C, // KP0 KP. KP* KP/ KP-Enter
    0x47, 0x48, 0x49, 0x4A, 0x4B, 0x4C, 0x4D, 0x4E, 0x4F, 0x50, 0x51, // KP7..KP3, KP- KP+
    0xD2, 0xD3, 0xC7, 0xCF, // Insert Delete Home End
    0x44, 0x57, // F10 F11
    0x24, 0x25, 0x26, 0x16, 0x17, 0x18, 0x19, 0x23, 0x22, 0x31, 0x32, 0x30, 0x2F, 0x2E, 0x2D, // J K L U I O P H G N M B V C X
];

/// Name of a DirectInput scan code, for the messages ("F13", "Teclado num. 0"…).
pub fn key_name(code: u32) -> String {
    let s = match code {
        0x64 => "F13", 0x65 => "F14", 0x66 => "F15", 0x44 => "F10", 0x57 => "F11",
        0x52 => "Num 0", 0x53 => "Num .", 0x37 => "Num *", 0xB5 => "Num /", 0x9C => "Num Intro",
        0x47 => "Num 7", 0x48 => "Num 8", 0x49 => "Num 9", 0x4A => "Num -", 0x4B => "Num 4", 0x4C => "Num 5",
        0x4D => "Num 6", 0x4E => "Num +", 0x4F => "Num 1", 0x50 => "Num 2", 0x51 => "Num 3",
        0xD2 => "Insert", 0xD3 => "Supr", 0xC7 => "Inicio", 0xCF => "Fin",
        0x24 => "J", 0x25 => "K", 0x26 => "L", 0x16 => "U", 0x17 => "I", 0x18 => "O", 0x19 => "P", 0x23 => "H",
        0x22 => "G", 0x31 => "N", 0x32 => "M", 0x30 => "B", 0x2F => "V", 0x2E => "C", 0x2D => "X",
        _ => return format!("tecla {code}"),
    };
    s.to_string()
}

/// Adds a free key for each of `actions` not yet bound in `keyboard` (the parsed keyboard.json).
/// Returns what was added; keys already used by any action are never reused.
fn add_binds(keyboard: &mut Value, actions: &[&str]) -> Result<Vec<(String, u32)>, String> {
    let input = keyboard
        .get_mut("Input")
        .and_then(Value::as_object_mut)
        .ok_or("keyboard.json no tiene la sección Input")?;
    let mut used: Vec<u32> = input.values().filter_map(Value::as_u64).map(|v| v as u32).collect();
    let mut added = Vec::new();
    for &action in actions {
        if input.get(action).and_then(Value::as_u64).is_some() {
            continue;
        }
        let Some(&code) = KEY_POOL.iter().find(|c| !used.contains(c)) else {
            return Err("No quedan teclas libres para asignar".into());
        };
        used.push(code);
        input.insert(action.to_string(), Value::from(code));
        added.push((action.to_string(), code));
    }
    Ok(added)
}

fn keyboard_json(game_dir: &Path) -> PathBuf {
    game_dir.join("UserData").join("player").join("keyboard.json")
}

#[cfg(windows)]
mod win {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, VIRTUAL_KEY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    const EXE: &str = "le mans ultimate.exe";

    pub fn lmu_running() -> bool {
        unsafe {
            let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return false };
            let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            let mut found = false;
            if Process32FirstW(snap, &mut e).is_ok() {
                loop {
                    let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
                    if String::from_utf16_lossy(&e.szExeFile[..len]).eq_ignore_ascii_case(EXE) {
                        found = true;
                        break;
                    }
                    if Process32NextW(snap, &mut e).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
            found
        }
    }

    /// True when the window in front belongs to Le Mans Ultimate.
    pub fn lmu_in_front() -> bool {
        unsafe {
            let fg = GetForegroundWindow();
            if fg.0.is_null() {
                return false;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(fg, Some(&mut pid));
            let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
            let _ = CloseHandle(process);
            ok && String::from_utf16_lossy(&buf[..len as usize]).to_ascii_lowercase().ends_with(EXE)
        }
    }

    pub fn key(code: u32, up: bool) -> INPUT {
        let mut flags = KEYEVENTF_SCANCODE;
        if code >= 0x80 {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        if up {
            flags |= KEYEVENTF_KEYUP;
        }
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0), wScan: (code & 0x7F) as u16, dwFlags: flags, time: 0, dwExtraInfo: 0 },
            },
        }
    }

    /// Presses and releases `code`: held long enough for the game's input polling to see it.
    pub fn tap(code: u32) -> bool {
        let size = std::mem::size_of::<INPUT>() as i32;
        let down = unsafe { SendInput(&[key(code, false)], size) } == 1;
        std::thread::sleep(std::time::Duration::from_millis(35));
        let up = unsafe { SendInput(&[key(code, true)], size) } == 1;
        down && up
    }
}

/// Presses LMU key `code` (a DirectInput scan code from its keyboard binds) `times` times, only
/// while LMU is in front. Returns how many presses were sent.
#[tauri::command]
pub async fn lmu_press_key(code: u32, times: Option<u32>) -> Result<u32, String> {
    #[cfg(windows)]
    {
        if code == 0 || code > 0xFF {
            return Err("Tecla no válida".into());
        }
        let times = times.unwrap_or(1).clamp(1, 40);
        tauri::async_runtime::spawn_blocking(move || {
            let mut sent = 0;
            for _ in 0..times {
                if !win::lmu_in_front() {
                    return if sent == 0 { Err("Le Mans Ultimate no está en primer plano".to_string()) } else { Ok(sent) };
                }
                if !win::tap(code) {
                    return Err("Windows no aceptó la pulsación".to_string());
                }
                sent += 1;
                std::thread::sleep(std::time::Duration::from_millis(45));
            }
            Ok(sent)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (code, times);
        Err("Solo en Windows".into())
    }
}

/// Adds free keyboard keys in LMU for the electronics actions that have none (wheel binds stay as
/// they are). LMU must be closed: it rewrites keyboard.json when it exits. Keeps a backup.
#[tauri::command]
pub fn lmu_add_electronics_keys(state: tauri::State<'_, crate::AppState>) -> Result<Vec<(String, String)>, String> {
    #[cfg(windows)]
    if win::lmu_running() {
        return Err("Cierra Le Mans Ultimate primero: al salir reescribe sus controles y borraría el cambio.".into());
    }
    let dir = state
        .shared
        .game_dir
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .ok_or("Aún no sé dónde está instalado LMU: ábrelo una vez con MDT abierto.")?;
    let path = keyboard_json(&dir);
    let text = std::fs::read_to_string(&path).map_err(|e| format!("No se pudo leer {}: {e}", path.display()))?;
    let mut keyboard: Value = serde_json::from_str(&text).map_err(|e| format!("keyboard.json no válido: {e}"))?;
    let added = add_binds(&mut keyboard, ACTIONS)?;
    if !added.is_empty() {
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let backup = path.with_file_name(format!("keyboard.json.mdt-backup-{stamp}"));
        std::fs::copy(&path, &backup).map_err(|e| format!("No se pudo hacer la copia de seguridad: {e}"))?;
        let out = serde_json::to_string_pretty(&keyboard).map_err(|e| e.to_string())?;
        std::fs::write(&path, out).map_err(|e| format!("No se pudo escribir keyboard.json: {e}"))?;
    }
    Ok(added.into_iter().map(|(a, c)| (a, key_name(c))).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn adds_only_missing_actions_on_free_keys() {
        let mut kb = json!({"Input": {"Brake": 44, "Traction Control Up": 0x64, "Screenshot": 0x65}});
        let added = add_binds(&mut kb, &["Traction Control Up", "Traction Control Down", "Increment Motor Map"]).unwrap();
        // F13 and F14 are taken, so the two new actions get F15 and keypad 0.
        assert_eq!(added, vec![("Traction Control Down".to_string(), 0x66), ("Increment Motor Map".to_string(), 0x52)]);
        assert_eq!(kb["Input"]["Traction Control Up"], 0x64);
        assert_eq!(kb["Input"]["Brake"], 44);
    }

    #[test]
    fn pool_has_room_for_every_action() {
        let mut kb = json!({"Input": {}});
        let added = add_binds(&mut kb, ACTIONS).unwrap();
        assert_eq!(added.len(), ACTIONS.len());
        let mut codes: Vec<u32> = added.iter().map(|(_, c)| *c).collect();
        codes.dedup();
        assert_eq!(codes.len(), ACTIONS.len());
    }

    /// Against a running LMU: brings it to the front, holds its keyboard "Steer Left" key (comma)
    /// for 0.3 s and checks in shared memory that the raw steering moved. Harmless with the car stopped.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn live_key_reaches_lmu() {
        use crate::lmu::{layout, shm::{self, LmuSharedMemory}};
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow;
        let mem = LmuSharedMemory::open().expect("LMU shared memory");
        let mut buf = vec![0u8; layout::TOTAL_SIZE];
        assert!(mem.copy_into(&mut buf));
        let hwnd = HWND(shm::game_window(&buf) as *mut _);
        let brake = |buf: &mut Vec<u8>| {
            assert!(mem.copy_into(buf));
            crate::lmu::parse(buf, None).player.map_or(-9.0, |p| p.raw_steering)
        };
        let _ = unsafe { SetForegroundWindow(hwnd) };
        std::thread::sleep(std::time::Duration::from_millis(400));
        assert!(win::lmu_in_front(), "LMU did not come to the front");
        let before = brake(&mut buf);
        // Hold Z (DIK 0x2C, bound to "Brake" in keyboard.json) and sample the brake input.
        let size = std::mem::size_of::<windows::Win32::UI::Input::KeyboardAndMouse::INPUT>() as i32;
        unsafe { windows::Win32::UI::Input::KeyboardAndMouse::SendInput(&[win::key(0x33, false)], size) };
        let mut peak: f64 = 0.0;
        for _ in 0..30 {
            std::thread::sleep(std::time::Duration::from_millis(10));
            { let v = brake(&mut buf); if (v - before).abs() > peak.abs() { peak = v - before; } }
        }
        unsafe { windows::Win32::UI::Input::KeyboardAndMouse::SendInput(&[win::key(0x33, true)], size) };
        std::thread::sleep(std::time::Duration::from_millis(300));
        let after = brake(&mut buf);
        println!("dirección antes {before:.3} · cambio máximo con la tecla {peak:.3} · después {after:.2}");
        assert!(peak.abs() > 0.05, "the key did not reach LMU");
    }
}
