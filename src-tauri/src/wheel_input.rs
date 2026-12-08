//! Wheel and button-box input through Windows Raw Input.
//!
//! The browser Gamepad API that the app polled misses part of a sim wheel: the hat switch / D-pad
//! (exposed as an axis, not as buttons), encoder and rotary pulses shorter than its polling period,
//! and devices it does not list. Raw Input delivers every HID report, also while the app is in the
//! background, so each press and release reaches the frontend as a `wheel-input` event.
//!
//! Button numbering matches the Gamepad API (HID button usage N → index N-1) and device ids use the
//! same "Name (Vendor: vvvv Product: pppp)" form, so binds learned either way keep working. Hat
//! directions are reported as extra buttons from [`HAT_BASE`] (up, right, down, left).

use serde::Serialize;

/// Index of the first hat direction (up, right, down, left), above any real button index.
pub const HAT_BASE: u32 = 200;

/// Presses go to one window only: the main (companion) one, which always exists (closing it hides
/// it). Sent to every window, each would act on the same press and the pit menu moved twice.
#[cfg(windows)]
const INPUT_WINDOW: &str = "main";

#[derive(Clone, Serialize, Debug)]
pub struct WheelDevice {
    pub id: String,
    pub index: u32,
    pub buttons: u32,
    pub hats: u32,
}

/// A keyboard key MDT has bound, pressed or released (`code` as the browser's KeyboardEvent.code).
#[derive(Clone, Serialize)]
struct KeyEvent {
    code: String,
    down: bool,
    repeat: bool,
}

/// KeyboardEvent.code → Windows virtual-key code, for the keys a bind can use (no modifiers alone).
pub fn vk_of_code(code: &str) -> Option<u16> {
    if let Some(c) = code.strip_prefix("Key").filter(|c| c.len() == 1) {
        let ch = c.chars().next()?.to_ascii_uppercase();
        return ch.is_ascii_uppercase().then_some(ch as u16);
    }
    if let Some(d) = code.strip_prefix("Digit").filter(|d| d.len() == 1) {
        let ch = d.chars().next()?;
        return ch.is_ascii_digit().then_some(ch as u16);
    }
    if let Some(n) = code.strip_prefix("Numpad").and_then(|n| n.parse::<u16>().ok()).filter(|n| *n <= 9) {
        return Some(0x60 + n);
    }
    if let Some(n) = code.strip_prefix('F').and_then(|n| n.parse::<u16>().ok()).filter(|n| (1..=24).contains(n)) {
        return Some(0x6F + n);
    }
    Some(match code {
        "Backspace" => 0x08,
        "Tab" => 0x09,
        "Enter" | "NumpadEnter" => 0x0D,
        "Pause" => 0x13,
        "Escape" => 0x1B,
        "Space" => 0x20,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "End" => 0x23,
        "Home" => 0x24,
        "ArrowLeft" => 0x25,
        "ArrowUp" => 0x26,
        "ArrowRight" => 0x27,
        "ArrowDown" => 0x28,
        "Insert" => 0x2D,
        "Delete" => 0x2E,
        "NumpadMultiply" => 0x6A,
        "NumpadAdd" => 0x6B,
        "NumpadSubtract" => 0x6D,
        "NumpadDecimal" => 0x6E,
        "NumpadDivide" => 0x6F,
        "ScrollLock" => 0x91,
        "Semicolon" => 0xBA,
        "Equal" => 0xBB,
        "Comma" => 0xBC,
        "Minus" => 0xBD,
        "Period" => 0xBE,
        "Slash" => 0xBF,
        "Backquote" => 0xC0,
        "BracketLeft" => 0xDB,
        "Backslash" => 0xDC,
        "BracketRight" => 0xDD,
        "Quote" => 0xDE,
        "IntlBackslash" => 0xE2,
        _ => return None,
    })
}

/// Keys bound in MDT (virtual-key → code). Only these are reported: the rest of what is typed
/// never leaves this module.
static WATCHED_KEYS: std::sync::Mutex<Vec<(u16, String)>> = std::sync::Mutex::new(Vec::new());

/// The keys the frontend has bound (KeyboardEvent.code). Unknown codes are ignored.
#[tauri::command]
pub fn set_watched_keys(codes: Vec<String>) {
    let list: Vec<(u16, String)> = codes.into_iter().filter_map(|c| vk_of_code(&c).map(|vk| (vk, c))).collect();
    if let Ok(mut w) = WATCHED_KEYS.lock() {
        *w = list;
    }
}

#[derive(Clone, Serialize)]
struct WheelEvent {
    id: String,
    index: u32,
    button: u32,
    down: bool,
}

/// Hat value → pressed directions (up, right, down, left). 8-way hats count 0 = up clockwise; any
/// value outside the logical range is "centred".
fn hat_dirs(value: i64, min: i64, max: i64) -> [bool; 4] {
    if value < min || value > max {
        return [false; 4];
    }
    let positions = max - min + 1;
    let pos = (value - min) * 8 / positions.max(1);
    match pos {
        0 => [true, false, false, false],
        1 => [true, true, false, false],
        2 => [false, true, false, false],
        3 => [false, true, true, false],
        4 => [false, false, true, false],
        5 => [false, false, true, true],
        6 => [false, false, false, true],
        7 => [true, false, false, true],
        _ => [false; 4],
    }
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::collections::{BTreeSet, HashMap};
    use std::ffi::c_void;
    use std::sync::{Mutex, OnceLock};

    use tauri::{AppHandle, Emitter};
    use windows::core::{w, PCWSTR};
    use windows::Win32::Devices::HumanInterfaceDevice::*;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, FILE_FLAGS_AND_ATTRIBUTES};
    use windows::Win32::UI::Input::*;
    use windows::Win32::UI::WindowsAndMessaging::*;

    const PAGE_GENERIC: u16 = 0x01;
    const PAGE_BUTTON: u16 = 0x09;
    const USAGE_HAT: u16 = 0x39;

    struct Hat {
        page: u16,
        usage: u16,
        link: u16,
        min: i64,
        max: i64,
    }

    struct Device {
        info: WheelDevice,
        preparsed: Vec<u8>,
        hats: Vec<Hat>,
        down: BTreeSet<u32>,
    }

    static DEVICES: OnceLock<Mutex<Vec<WheelDevice>>> = OnceLock::new();

    pub fn devices() -> Vec<WheelDevice> {
        DEVICES.get().map(|d| d.lock().unwrap().clone()).unwrap_or_default()
    }

    fn device_name(h: HANDLE) -> Option<String> {
        let mut len = 0u32;
        unsafe { GetRawInputDeviceInfoW(Some(h), RIDI_DEVICENAME, None, &mut len) };
        let mut buf = vec![0u16; len as usize + 1];
        let got = unsafe { GetRawInputDeviceInfoW(Some(h), RIDI_DEVICENAME, Some(buf.as_mut_ptr() as *mut c_void), &mut len) };
        if got == u32::MAX {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(buf.len())]))
    }

    fn product_string(path: &str) -> Option<String> {
        let wide: Vec<u16> = path.encode_utf16().chain(Some(0)).collect();
        let file = unsafe {
            CreateFileW(PCWSTR(wide.as_ptr()), 0, FILE_SHARE_READ | FILE_SHARE_WRITE, None, OPEN_EXISTING, FILE_FLAGS_AND_ATTRIBUTES(0), None)
        }
        .ok()?;
        let mut buf = [0u16; 128];
        let ok = unsafe { HidD_GetProductString(file, buf.as_mut_ptr() as *mut c_void, (buf.len() * 2) as u32) };
        unsafe {
            let _ = CloseHandle(file);
        }
        if !ok {
            return None;
        }
        let s = String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(buf.len())]);
        let s = s.trim().to_string();
        (!s.is_empty()).then_some(s)
    }

    /// Reads one joystick/gamepad's description: name, buttons and hats.
    fn open_device(h: HANDLE, index: u32) -> Option<Device> {
        let mut info = RID_DEVICE_INFO { cbSize: std::mem::size_of::<RID_DEVICE_INFO>() as u32, ..Default::default() };
        let mut size = info.cbSize;
        let got = unsafe { GetRawInputDeviceInfoW(Some(h), RIDI_DEVICEINFO, Some(&mut info as *mut _ as *mut c_void), &mut size) };
        if got == u32::MAX || info.dwType != RIM_TYPEHID {
            return None;
        }
        let hid = unsafe { info.Anonymous.hid };
        if hid.usUsagePage != PAGE_GENERIC || !matches!(hid.usUsage, 0x04 | 0x05 | 0x08) {
            return None;
        }

        let mut len = 0u32;
        unsafe { GetRawInputDeviceInfoW(Some(h), RIDI_PREPARSEDDATA, None, &mut len) };
        let mut preparsed = vec![0u8; len as usize];
        if unsafe { GetRawInputDeviceInfoW(Some(h), RIDI_PREPARSEDDATA, Some(preparsed.as_mut_ptr() as *mut c_void), &mut len) } == u32::MAX {
            return None;
        }
        let pp = PHIDP_PREPARSED_DATA(preparsed.as_ptr() as isize);
        let mut caps = HIDP_CAPS::default();
        if unsafe { HidP_GetCaps(pp, &mut caps) }.is_err() {
            return None;
        }

        let mut buttons = 0u32;
        let mut n = caps.NumberInputButtonCaps;
        let mut bcaps = vec![HIDP_BUTTON_CAPS::default(); n as usize];
        if n > 0 && unsafe { HidP_GetButtonCaps(HidP_Input, bcaps.as_mut_ptr(), &mut n, pp) }.is_ok() {
            for c in &bcaps[..n as usize] {
                if c.UsagePage != PAGE_BUTTON {
                    continue;
                }
                let max = if c.IsRange { unsafe { c.Anonymous.Range.UsageMax } } else { unsafe { c.Anonymous.NotRange.Usage } };
                buttons = buttons.max(max as u32);
            }
        }

        let mut hats = Vec::new();
        let mut n = caps.NumberInputValueCaps;
        let mut vcaps = vec![HIDP_VALUE_CAPS::default(); n as usize];
        if n > 0 && unsafe { HidP_GetValueCaps(HidP_Input, vcaps.as_mut_ptr(), &mut n, pp) }.is_ok() {
            for c in &vcaps[..n as usize] {
                let usage = if c.IsRange { unsafe { c.Anonymous.Range.UsageMin } } else { unsafe { c.Anonymous.NotRange.Usage } };
                if c.UsagePage == PAGE_GENERIC && usage == USAGE_HAT {
                    hats.push(Hat { page: c.UsagePage, usage, link: c.LinkCollection, min: c.LogicalMin as i64, max: c.LogicalMax as i64 });
                }
            }
        }

        let path = device_name(h).unwrap_or_default();
        let name = product_string(&path).unwrap_or_else(|| "Volante/Mando".into());
        let id = format!("{name} (Vendor: {:04x} Product: {:04x})", hid.dwVendorId, hid.dwProductId);
        Some(Device {
            info: WheelDevice { id, index, buttons, hats: hats.len() as u32 },
            preparsed,
            hats,
            down: BTreeSet::new(),
        })
    }

    /// All joysticks, gamepads and button boxes connected now.
    fn scan(known: &mut HashMap<isize, Device>) {
        let mut count = 0u32;
        let size = std::mem::size_of::<RAWINPUTDEVICELIST>() as u32;
        unsafe { GetRawInputDeviceList(None, &mut count, size) };
        let mut list = vec![RAWINPUTDEVICELIST::default(); count as usize];
        let got = unsafe { GetRawInputDeviceList(Some(list.as_mut_ptr()), &mut count, size) };
        if got == u32::MAX {
            return;
        }
        list.truncate(got as usize);
        known.retain(|h, _| list.iter().any(|d| d.hDevice.0 as isize == *h));
        let mut next = known.values().map(|d| d.info.index + 1).max().unwrap_or(0);
        for d in list.iter().filter(|d| d.dwType == RIM_TYPEHID) {
            let key = d.hDevice.0 as isize;
            if known.contains_key(&key) {
                continue;
            }
            if let Some(dev) = open_device(d.hDevice, next) {
                next += 1;
                known.insert(key, dev);
            }
        }
        let mut infos: Vec<WheelDevice> = known.values().map(|d| d.info.clone()).collect();
        infos.sort_by_key(|d| d.index);
        *DEVICES.get_or_init(Default::default).lock().unwrap() = infos;
    }

    /// Buttons down in one input report, hat directions included.
    fn pressed(dev: &Device, report: &mut [u8]) -> BTreeSet<u32> {
        let pp = PHIDP_PREPARSED_DATA(dev.preparsed.as_ptr() as isize);
        let mut out = BTreeSet::new();
        let mut usages = vec![0u16; (dev.info.buttons as usize).max(1) + 8];
        let mut len = usages.len() as u32;
        let st = unsafe { HidP_GetUsages(HidP_Input, PAGE_BUTTON, None, usages.as_mut_ptr(), &mut len, pp, report) };
        if st.is_ok() {
            out.extend(usages[..len as usize].iter().filter(|&&u| u > 0).map(|&u| u as u32 - 1));
        }
        for hat in &dev.hats {
            let mut v = 0u32;
            if unsafe { HidP_GetUsageValue(HidP_Input, hat.page, Some(hat.link), hat.usage, &mut v, pp, report) }.is_ok() {
                for (i, on) in hat_dirs(v as i64, hat.min, hat.max).into_iter().enumerate() {
                    if on {
                        out.insert(HAT_BASE + i as u32);
                    }
                }
            }
        }
        out
    }

    fn handle_input(app: &AppHandle, known: &mut HashMap<isize, Device>, lparam: isize) {
        let hraw = HRAWINPUT(lparam as *mut c_void);
        let header = std::mem::size_of::<RAWINPUTHEADER>() as u32;
        let mut size = 0u32;
        unsafe { GetRawInputData(hraw, RID_INPUT, None, &mut size, header) };
        if size == 0 {
            return;
        }
        let mut buf = vec![0u64; (size as usize).div_ceil(8)];
        if unsafe { GetRawInputData(hraw, RID_INPUT, Some(buf.as_mut_ptr() as *mut c_void), &mut size, header) } == u32::MAX {
            return;
        }
        let raw = unsafe { &*(buf.as_ptr() as *const RAWINPUT) };
        if raw.header.dwType == RIM_TYPEKEYBOARD.0 {
            handle_key(app, unsafe { &raw.data.keyboard });
            return;
        }
        if raw.header.dwType != RIM_TYPEHID.0 {
            return;
        }
        let key = raw.header.hDevice.0 as isize;
        if !known.contains_key(&key) {
            scan(known);
        }
        let Some(dev) = known.get_mut(&key) else { return };
        let hid = unsafe { &raw.data.hid };
        let (each, count) = (hid.dwSizeHid as usize, hid.dwCount as usize);
        let data = unsafe { std::slice::from_raw_parts_mut(hid.bRawData.as_ptr() as *mut u8, each * count) };
        // Several reports may come together: process each, so a short pulse is not lost.
        for report in data.chunks_mut(each.max(1)) {
            let now = pressed(dev, report);
            for &b in now.difference(&dev.down) {
                let _ = app.emit_to(INPUT_WINDOW, "wheel-input", WheelEvent { id: dev.info.id.clone(), index: dev.info.index, button: b, down: true });
            }
            for &b in dev.down.difference(&now) {
                let _ = app.emit_to(INPUT_WINDOW, "wheel-input", WheelEvent { id: dev.info.id.clone(), index: dev.info.index, button: b, down: false });
            }
            dev.down = now;
        }
    }

    /// A bound key going down or up (Windows repeats the "down" while held: `repeat` marks those).
    fn handle_key(app: &AppHandle, kb: &RAWKEYBOARD) {
        static HELD: Mutex<BTreeSet<u16>> = Mutex::new(BTreeSet::new());
        let vk = kb.VKey;
        let code = {
            let Ok(watched) = WATCHED_KEYS.lock() else { return };
            match watched.iter().find(|(v, _)| *v == vk) {
                Some((_, c)) => c.clone(),
                None => return,
            }
        };
        let down = kb.Flags & RI_KEY_BREAK as u16 == 0;
        let Ok(mut held) = HELD.lock() else { return };
        let repeat = down && !held.insert(vk);
        if !down {
            held.remove(&vk);
        }
        let _ = app.emit_to(INPUT_WINDOW, "key-input", KeyEvent { code, down, repeat });
    }

    pub fn spawn(app: AppHandle) {
        std::thread::Builder::new()
            .name("wheel-input".into())
            .spawn(move || unsafe {
                let hwnd = match CreateWindowExW(
                    WINDOW_EX_STYLE(0), w!("STATIC"), w!("mdt-wheel-input"), WINDOW_STYLE(0),
                    0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None,
                ) {
                    Ok(h) => h,
                    Err(e) => {
                        eprintln!("[wheel-input] no window: {e}");
                        return;
                    }
                };
                let rid = |usage: u16| RAWINPUTDEVICE {
                    usUsagePage: PAGE_GENERIC,
                    usUsage: usage,
                    dwFlags: RIDEV_INPUTSINK | RIDEV_DEVNOTIFY,
                    hwndTarget: hwnd,
                };
                // Joysticks, gamepads, multi-axis controllers, and the keyboard (bound keys only).
                let wanted = [rid(0x04), rid(0x05), rid(0x08), rid(0x06)];
                if let Err(e) = RegisterRawInputDevices(&wanted, std::mem::size_of::<RAWINPUTDEVICE>() as u32) {
                    eprintln!("[wheel-input] RegisterRawInputDevices failed: {e}");
                    return;
                }
                let mut known = HashMap::new();
                scan(&mut known);
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    match msg.message {
                        WM_INPUT => handle_input(&app, &mut known, msg.lParam.0),
                        WM_INPUT_DEVICE_CHANGE => {
                            known.clear();
                            scan(&mut known);
                            let _ = app.emit("wheel-devices", devices());
                        }
                        _ => {}
                    }
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            })
            .expect("wheel-input thread");
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// Registers wheels + keyboard like spawn() does, injects F24 and checks Raw Input reports it
        /// (down and up) to a window without focus: `cargo test --lib keyboard_reaches -- --ignored`.
        #[test]
        #[ignore]
        fn keyboard_reaches_raw_input() {
            use windows::Win32::UI::Input::KeyboardAndMouse::*;
            unsafe {
                let hwnd = CreateWindowExW(
                    WINDOW_EX_STYLE(0), w!("STATIC"), w!("mdt-key-test"), WINDOW_STYLE(0),
                    0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None,
                )
                .unwrap();
                let rid = |usage: u16| RAWINPUTDEVICE { usUsagePage: PAGE_GENERIC, usUsage: usage, dwFlags: RIDEV_INPUTSINK, hwndTarget: hwnd };
                RegisterRawInputDevices(&[rid(0x04), rid(0x05), rid(0x08), rid(0x06)], std::mem::size_of::<RAWINPUTDEVICE>() as u32).unwrap();
                let key = |up: bool| INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0x87), dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, ..Default::default() } },
                };
                SendInput(&[key(false), key(true)], std::mem::size_of::<INPUT>() as i32);
                let (mut down, mut up) = (false, false);
                let end = std::time::Instant::now() + std::time::Duration::from_secs(2);
                let mut msg = MSG::default();
                while std::time::Instant::now() < end && !(down && up) {
                    while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                        if msg.message == WM_INPUT {
                            let hraw = HRAWINPUT(msg.lParam.0 as *mut c_void);
                            let header = std::mem::size_of::<RAWINPUTHEADER>() as u32;
                            let mut size = 0u32;
                            GetRawInputData(hraw, RID_INPUT, None, &mut size, header);
                            let mut buf = vec![0u64; (size as usize).div_ceil(8)];
                            GetRawInputData(hraw, RID_INPUT, Some(buf.as_mut_ptr() as *mut c_void), &mut size, header);
                            let raw = &*(buf.as_ptr() as *const RAWINPUT);
                            if raw.header.dwType == RIM_TYPEKEYBOARD.0 && raw.data.keyboard.VKey == 0x87 {
                                if raw.data.keyboard.Flags & RI_KEY_BREAK as u16 == 0 { down = true } else { up = true }
                            }
                        }
                        DispatchMessageW(&msg);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                assert!(down && up, "F24 down={down} up={up}");
            }
        }

        /// Lists the joysticks/wheels Windows reports: `cargo test --lib wheel_input -- --ignored --nocapture`.
        #[test]
        #[ignore]
        fn list_devices() {
            let mut known = HashMap::new();
            scan(&mut known);
            for d in devices() {
                println!("{d:?}");
            }
        }

        /// Listens 2 s and counts the reports each device sends (and the buttons held, if any).
        #[test]
        #[ignore]
        fn receive_reports() {
            unsafe {
                let hwnd = CreateWindowExW(
                    WINDOW_EX_STYLE(0), w!("STATIC"), w!("mdt-wheel-test"), WINDOW_STYLE(0),
                    0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None,
                )
                .unwrap();
                let rid = |usage: u16| RAWINPUTDEVICE { usUsagePage: PAGE_GENERIC, usUsage: usage, dwFlags: RIDEV_INPUTSINK, hwndTarget: hwnd };
                RegisterRawInputDevices(&[rid(0x04), rid(0x05), rid(0x08)], std::mem::size_of::<RAWINPUTDEVICE>() as u32).unwrap();
                let mut known = HashMap::new();
                scan(&mut known);
                let mut counts: HashMap<isize, usize> = HashMap::new();
                let end = std::time::Instant::now() + std::time::Duration::from_secs(2);
                let mut msg = MSG::default();
                while std::time::Instant::now() < end {
                    while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                        if msg.message == WM_INPUT {
                            let hraw = HRAWINPUT(msg.lParam.0 as *mut c_void);
                            let header = std::mem::size_of::<RAWINPUTHEADER>() as u32;
                            let mut size = 0u32;
                            GetRawInputData(hraw, RID_INPUT, None, &mut size, header);
                            let mut buf = vec![0u64; (size as usize).div_ceil(8)];
                            GetRawInputData(hraw, RID_INPUT, Some(buf.as_mut_ptr() as *mut c_void), &mut size, header);
                            let raw = &*(buf.as_ptr() as *const RAWINPUT);
                            let key = raw.header.hDevice.0 as isize;
                            *counts.entry(key).or_default() += 1;
                            if let Some(dev) = known.get(&key) {
                                let hid = &raw.data.hid;
                                let data = std::slice::from_raw_parts_mut(hid.bRawData.as_ptr() as *mut u8, hid.dwSizeHid as usize);
                                let held = pressed(dev, data);
                                if !held.is_empty() {
                                    println!("{}: held {held:?}", dev.info.id);
                                }
                            }
                        }
                        DispatchMessageW(&msg);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                for (key, n) in counts {
                    let name = known.get(&key).map_or("(otro)".to_string(), |d| d.info.id.clone());
                    println!("{name}: {n} informes en 2 s");
                }
            }
        }
    }
}

#[cfg(windows)]
pub use win::spawn;

/// Wheels and button boxes seen through Raw Input (empty off Windows).
#[tauri::command]
pub fn wheel_input_devices() -> Vec<WheelDevice> {
    #[cfg(windows)]
    {
        win::devices()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hat_directions() {
        assert_eq!(hat_dirs(0, 0, 7), [true, false, false, false]);
        assert_eq!(hat_dirs(2, 0, 7), [false, true, false, false]);
        assert_eq!(hat_dirs(5, 0, 7), [false, false, true, true]);
        assert_eq!(hat_dirs(8, 0, 7), [false; 4]); // centred
        assert_eq!(hat_dirs(15, 0, 7), [false; 4]);
        assert_eq!(hat_dirs(1, 1, 8), [true, false, false, false]); // 1-based hats
        assert_eq!(hat_dirs(0, 0, 3), [true, false, false, false]); // 4-way hat
        assert_eq!(hat_dirs(1, 0, 3), [false, true, false, false]);
    }

    #[test]
    fn key_codes_to_virtual_keys() {
        assert_eq!(vk_of_code("PageDown"), Some(0x22));
        assert_eq!(vk_of_code("KeyA"), Some(0x41));
        assert_eq!(vk_of_code("Digit7"), Some(0x37));
        assert_eq!(vk_of_code("F9"), Some(0x78));
        assert_eq!(vk_of_code("F24"), Some(0x87));
        assert_eq!(vk_of_code("Numpad5"), Some(0x65));
        assert_eq!(vk_of_code("ShiftLeft"), None);
        assert_eq!(vk_of_code("F25"), None);
    }
}
