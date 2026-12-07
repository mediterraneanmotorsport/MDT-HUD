// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Fast-path lightweight MDT-FG presenter process (NO Tauri, NO WebView2, NO dlssnr-amd.asi!)
    let mut args = std::env::args().skip(1);
    let first = args.next();
    // `lm-overlay.exe --d3d12-caps`: prints the D3D12 runtime / SM 6.10 / LinAlg support as JSON.
    if first.as_deref() == Some("--d3d12-caps") {
        let caps = lm_overlay_lib::agility::probe();
        println!("{}", serde_json::to_string_pretty(&caps).unwrap_or_default());
        return;
    }
    // `lm-overlay.exe --realism-selftest <input.png> <out_dir>`: checks the Realismo IA shaders
    // against PyTorch (training/look/export_runtime.py --ref) and prints their GPU cost.
    #[cfg(target_os = "windows")]
    if first.as_deref() == Some("--realism-selftest") {
        let input = args.next().unwrap_or_default();
        let out = args.next().unwrap_or_else(|| ".".into());
        match lm_overlay_lib::realism_fx::win::selftest(std::path::Path::new(&input), std::path::Path::new(&out)) {
            Ok(r) => println!("{r}"),
            Err(e) => {
                eprintln!("ERROR: {e}");
                std::process::exit(1);
            }
        }
        return;
    }
    if first.as_deref() == Some("--mdt-fg-worker") {
        let pid = args.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
        let session = args.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(1);
        lm_overlay_lib::fg_worker::win::run_worker_main(pid, session);
    }
    lm_overlay_lib::run()
}
