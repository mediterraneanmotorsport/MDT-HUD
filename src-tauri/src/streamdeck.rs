//! The Stream Deck plugin (streamdeck/com.mdt.hud.sdPlugin) travels inside the app, so the
//! «Instalar» button of Ajustes › Dispositivos works in the installed app as well as in dev: it
//! writes the plugin into Stream Deck's plugins folder and restarts Stream Deck to load it.

use serde::Serialize;
use std::path::PathBuf;

const PLUGIN_DIR: &str = "com.mdt.hud.sdPlugin";

macro_rules! plugin_files {
    ($($path:literal),* $(,)?) => {
        &[$(($path, include_bytes!(concat!("../../streamdeck/com.mdt.hud.sdPlugin/", $path)) as &[u8])),*]
    };
}

/// Every file of the plugin (a test checks this list against the folder).
const FILES: &[(&str, &[u8])] = plugin_files![
    "manifest.json",
    "imgs/act-abrir.svg",
    "imgs/act-app.svg",
    "imgs/act-auto.svg",
    "imgs/act-dato.svg",
    "imgs/act-electronica.svg",
    "imgs/act-hablar.svg",
    "imgs/act-parada.svg",
    "imgs/act-pregunta.svg",
    "imgs/act-sensacion.svg",
    "imgs/category.svg",
    "imgs/key-app.svg",
    "imgs/key-dato.svg",
    "imgs/key-electronica.svg",
    "imgs/key-hablar.svg",
    "imgs/key-parada.svg",
    "imgs/key-pregunta.svg",
    "imgs/key-sensacion.svg",
    "imgs/logo/deck-0-0.png",
    "imgs/logo/deck-0-1.png",
    "imgs/logo/deck-0-2.png",
    "imgs/logo/deck-0-3.png",
    "imgs/logo/deck-0-4.png",
    "imgs/logo/deck-1-0.png",
    "imgs/logo/deck-1-1.png",
    "imgs/logo/deck-1-2.png",
    "imgs/logo/deck-1-3.png",
    "imgs/logo/deck-1-4.png",
    "imgs/logo/deck-2-0.png",
    "imgs/logo/deck-2-1.png",
    "imgs/logo/deck-2-2.png",
    "imgs/logo/deck-2-3.png",
    "imgs/logo/deck-2-4.png",
    "imgs/logo/home-0-0.png",
    "imgs/logo/home-0-1.png",
    "imgs/logo/home-0-2.png",
    "imgs/logo/home-0-3.png",
    "imgs/logo/home-0-4.png",
    "imgs/logo/home-1-0.png",
    "imgs/logo/home-1-1.png",
    "imgs/logo/home-1-2.png",
    "imgs/logo/home-1-3.png",
    "imgs/logo/home-1-4.png",
    "imgs/logo/key.png",
    "lib/boxes.mjs",
    "lib/flags.mjs",
    "lib/icons.mjs",
    "lib/intro.mjs",
    "lib/keyImage.mjs",
    "lib/metrics.mjs",
    "lib/pages.mjs",
    "lib/presets.mjs",
    "pi.html",
    "plugin.mjs",
    "profiles/MDT HUD.streamDeckProfile",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamDeckStatus {
    /// Stream Deck's app is installed on this PC.
    pub found: bool,
    pub running: bool,
    /// Version of the plugin in Stream Deck, if installed.
    pub installed: Option<String>,
    /// Version this MDT carries.
    pub bundled: String,
}

fn plugins_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("Elgato").join("StreamDeck").join("Plugins"))
}

fn exe_path() -> Option<PathBuf> {
    let candidates = [std::env::var_os("ProgramFiles"), std::env::var_os("ProgramW6432")];
    candidates
        .into_iter()
        .flatten()
        .map(|p| PathBuf::from(p).join("Elgato").join("StreamDeck").join("StreamDeck.exe"))
        .find(|p| p.is_file())
}

fn manifest_version(bytes: &[u8]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    v.get("Version").and_then(|x| x.as_str()).map(str::to_owned)
}

#[cfg(target_os = "windows")]
fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000)
}
#[cfg(not(target_os = "windows"))]
fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    cmd
}

fn running() -> bool {
    hidden(std::process::Command::new("tasklist").args(["/FI", "IMAGENAME eq StreamDeck.exe", "/NH"]))
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_ascii_lowercase().contains("streamdeck.exe"))
        .unwrap_or(false)
}

#[tauri::command]
pub fn streamdeck_status() -> StreamDeckStatus {
    let dir = plugins_dir();
    let found = exe_path().is_some() || dir.as_ref().is_some_and(|d| d.is_dir());
    let installed = dir
        .map(|d| d.join(PLUGIN_DIR).join("manifest.json"))
        .and_then(|m| std::fs::read(m).ok())
        .and_then(|b| manifest_version(&b));
    StreamDeckStatus {
        found,
        running: found && running(),
        installed,
        bundled: manifest_version(FILES[0].1).unwrap_or_default(),
    }
}

/// Writes the plugin into Stream Deck and (re)starts Stream Deck so it loads it.
#[tauri::command]
pub async fn streamdeck_install() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let plugins = plugins_dir().filter(|d| d.is_dir()).ok_or("No encuentro Stream Deck en este PC: instala primero la aplicación de Stream Deck.")?;
        // Stream Deck keeps the plugin running: close it before replacing the files.
        if running() {
            let _ = hidden(std::process::Command::new("taskkill").args(["/IM", "StreamDeck.exe", "/F"])).output();
            for _ in 0..20 {
                if !running() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
            std::thread::sleep(std::time::Duration::from_millis(800));
        }
        let target = plugins.join(PLUGIN_DIR);
        if target.exists() {
            std::fs::remove_dir_all(&target).map_err(|e| format!("No he podido quitar la versión anterior del plugin: {e}"))?;
        }
        for (rel, bytes) in FILES {
            let path = target.join(rel);
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            std::fs::write(&path, bytes).map_err(|e| format!("No he podido escribir {rel}: {e}"))?;
        }
        match exe_path() {
            Some(exe) => {
                std::process::Command::new(exe).spawn().map_err(|e| format!("Plugin instalado, pero no he podido abrir Stream Deck: {e}"))?;
                Ok("Plugin instalado. Stream Deck se ha vuelto a abrir: busca la categoría «MDT HUD» en la lista de acciones.".into())
            }
            None => Ok("Plugin instalado. Abre Stream Deck y busca la categoría «MDT HUD» en la lista de acciones.".into()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file added to the plugin folder but not to FILES would be missing in the installed app.
    #[test]
    fn bundles_every_plugin_file() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../streamdeck").join(PLUGIN_DIR);
        let mut on_disk = Vec::new();
        let mut stack = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let p = entry.path();
                if p.is_dir() {
                    stack.push(p);
                } else {
                    on_disk.push(p.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/"));
                }
            }
        }
        on_disk.sort();
        let mut bundled: Vec<String> = FILES.iter().map(|(p, _)| p.to_string()).collect();
        bundled.sort();
        assert_eq!(on_disk, bundled);
        assert!(manifest_version(FILES[0].1).is_some());
    }
}
