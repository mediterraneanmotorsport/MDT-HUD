//! ElevenLabs voice for the engineer (cloud text-to-speech with the driver's own API key).
//!
//! Every phrase is kept on disk (`<data>/VocesMDTLabs/cache/<hash>.mp3`, the hash covers voice,
//! model, settings and text), so a phrase said before plays at once, offline and without spending
//! credits again. The key is only sent to api.elevenlabs.io and never written to any log.

use serde::Serialize;
use sha2::Digest;
use std::path::PathBuf;
use tauri::State;

use crate::commands::CmdResult;
use crate::AppState;

const API: &str = "https://api.elevenlabs.io";
pub const DEFAULT_MODEL: &str = "eleven_flash_v2_5";

/// The voice folder: `<data>/VocesMDTLabs`. Older versions used `VocesElevenLabs`; that folder
/// (cache and imported packs) is renamed the first time, so nothing is generated or paid again.
/// If the rename fails (a file in use, say) the old folder keeps being used as it is.
fn voices_root(data_dir: &std::path::Path) -> PathBuf {
    let new = data_dir.join("VocesMDTLabs");
    let old = data_dir.join("VocesElevenLabs");
    if !new.exists() && old.is_dir() && std::fs::rename(&old, &new).is_err() {
        return old;
    }
    new
}

fn cache_dir(data_dir: &std::path::Path) -> PathBuf {
    voices_root(data_dir).join("cache")
}

fn client(timeout_s: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_s))
        .build()
        .map_err(|e| format!("Error del cliente HTTP: {e}"))
}

/// A readable reason for an HTTP error from ElevenLabs (never echoes the key).
fn http_error(code: u16, body: &str) -> String {
    let detail: String = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| {
            v.pointer("/detail/message")
                .or_else(|| v.pointer("/detail"))
                .and_then(|d| d.as_str().map(str::to_owned))
        })
        .unwrap_or_else(|| body.chars().take(160).collect());
    match code {
        401 => "MDTLabs no acepta la clave: revísala en Ajustes.".into(),
        402 | 429 if detail.to_lowercase().contains("quota") || detail.to_lowercase().contains("credit") => {
            "MDTLabs: no te quedan créditos este mes.".into()
        }
        429 => "MDTLabs: demasiadas peticiones a la vez, prueba en unos segundos.".into(),
        404 => "MDTLabs no encuentra esa voz: elígela otra vez en Ajustes.".into(),
        _ => format!("MDTLabs error {code}: {detail}"),
    }
}

/// Settings of one phrase, part of its cache key.
#[derive(Debug, Clone, Copy)]
struct VoiceSettings {
    stability: f32,
    similarity: f32,
    speed: f32,
}

fn cache_key(voice_id: &str, model: &str, s: VoiceSettings, text: &str) -> String {
    let raw = format!("{voice_id}|{model}|{:.2}|{:.2}|{:.2}|{text}", s.stability, s.similarity, s.speed);
    sha2::Sha256::digest(raw.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>()[..24]
        .to_string()
}

fn data_url(mp3: &[u8]) -> String {
    use base64::Engine;
    format!("data:audio/mpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(mp3))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn synthesize_elevenlabs_tts(
    state: State<'_, AppState>,
    text: String,
    api_key: String,
    voice_id: String,
    model_id: Option<String>,
    stability: Option<f32>,
    similarity: Option<f32>,
    speed: Option<f32>,
) -> CmdResult<String> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err("Texto vacío".into());
    }
    let voice_id = voice_id.trim().to_string();
    if voice_id.is_empty() || !voice_id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Elige una voz de MDTLabs en Ajustes.".into());
    }
    let model = model_id.filter(|m| !m.trim().is_empty()).unwrap_or_else(|| DEFAULT_MODEL.to_string());
    let settings = VoiceSettings {
        stability: stability.unwrap_or(0.5).clamp(0.0, 1.0),
        similarity: similarity.unwrap_or(0.75).clamp(0.0, 1.0),
        speed: speed.unwrap_or(1.0).clamp(0.7, 1.2),
    };

    let dir = cache_dir(&state.data_dir);
    let path = dir.join(format!("{}.mp3", cache_key(&voice_id, &model, settings, &text)));
    if let Ok(bytes) = std::fs::read(&path) {
        if bytes.len() > 256 {
            return Ok(data_url(&bytes));
        }
    }

    let key = api_key.trim();
    if key.is_empty() {
        return Err("Falta la clave de MDTLabs en Ajustes.".into());
    }
    let mut body = serde_json::json!({
        "text": text,
        "model_id": model,
        "voice_settings": {
            "stability": settings.stability,
            "similarity_boost": settings.similarity,
            "speed": settings.speed,
            "use_speaker_boost": true,
        },
    });
    // multilingual_v2 takes no language code; the others are told it is Spanish.
    if !model.starts_with("eleven_multilingual_v2") {
        body["language_code"] = serde_json::Value::String("es".into());
    }
    let resp = client(25)?
        .post(format!("{API}/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128"))
        .header("xi-api-key", key)
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| format!("No se pudo conectar con MDTLabs ({e}). ¿Hay internet?"))?;
    let code = resp.status().as_u16();
    if !resp.status().is_success() {
        let err = resp.text().await.unwrap_or_default();
        return Err(http_error(code, &err));
    }
    let mp3 = resp.bytes().await.map_err(|e| format!("Error leyendo el audio de MDTLabs: {e}"))?;
    if mp3.len() <= 256 {
        return Err("MDTLabs devolvió un audio vacío.".into());
    }
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(&path, &mp3);
    Ok(data_url(&mp3))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ElevenVoice {
    pub voice_id: String,
    pub name: String,
    pub category: String,
}

/// The voices of the account (own clones first, then the library ones it has added).
#[tauri::command]
pub async fn list_elevenlabs_voices(api_key: String) -> CmdResult<Vec<ElevenVoice>> {
    let key = api_key.trim().to_string();
    if key.is_empty() {
        return Err("Escribe primero la clave de MDTLabs.".into());
    }
    let http = client(15)?;
    let mut out: Vec<ElevenVoice> = Vec::new();
    let mut token: Option<String> = None;
    for _ in 0..10 {
        let mut url = format!("{API}/v2/voices?page_size=100&sort=name&sort_direction=asc");
        if let Some(t) = &token {
            url.push_str("&next_page_token=");
            url.push_str(&urlencode(t));
        }
        let resp = http
            .get(url)
            .header("xi-api-key", &key)
            .send()
            .await
            .map_err(|e| format!("No se pudo conectar con MDTLabs ({e})."))?;
        let code = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        if !(200..300).contains(&code) {
            return Err(http_error(code, &text));
        }
        let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("Respuesta de MDTLabs no válida: {e}"))?;
        for voice in v.get("voices").and_then(|x| x.as_array()).into_iter().flatten() {
            let id = voice.get("voice_id").and_then(|x| x.as_str()).unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            out.push(ElevenVoice {
                voice_id: id.to_string(),
                name: voice.get("name").and_then(|x| x.as_str()).unwrap_or(id).to_string(),
                category: voice.get("category").and_then(|x| x.as_str()).unwrap_or_default().to_string(),
            });
        }
        let more = v.get("has_more").and_then(|x| x.as_bool()).unwrap_or(false);
        token = v.get("next_page_token").and_then(|x| x.as_str()).map(str::to_owned);
        if !more || token.is_none() {
            break;
        }
    }
    // The driver's own voices (cloned / generated / professional) before the premade ones.
    out.sort_by_key(|v| (v.category == "premade", v.name.to_lowercase()));
    Ok(out)
}

/// Deletes the stored phrases (after changing voice settings, to hear them again).
#[tauri::command]
pub fn clear_elevenlabs_cache(state: State<'_, AppState>) -> CmdResult<u32> {
    let mut n = 0;
    if let Ok(entries) = std::fs::read_dir(cache_dir(&state.data_dir)) {
        for e in entries.flatten() {
            if e.path().extension().is_some_and(|x| x == "mp3") && std::fs::remove_file(e.path()).is_ok() {
                n += 1;
            }
        }
    }
    Ok(n)
}

// ---- Phrase packs: the fixed spotter calls generated once (with their expressions) by whoever
// owns the ElevenLabs voice, shared as a `.mdtvoz11.json` file. Whoever imports one hears those
// calls with that voice without a key or credits; every other message keeps their own engine.
//
// On disk: `<data>/VocesMDTLabs/paquetes/<id>/` with `pack.json` (name, voice, model, phrases),
// `index.json` (phrase key → audio files, one per expression variant) and the `.mp3` files.

const PACK_FORMAT: &str = "mdt-eleven-pack-v1";
const MAX_PACK_ITEMS: usize = 4000;
const MAX_VARIANTS: usize = 4;
const MAX_MP3_BYTES: usize = 2 * 1024 * 1024;

fn packs_dir(data_dir: &std::path::Path) -> PathBuf {
    voices_root(data_dir).join("paquetes")
}

/// A folder name from the pack's name: letters, digits, `-` and `_` only.
fn pack_id(name: &str) -> String {
    let id: String = name
        .trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c.to_ascii_lowercase() } else { '_' })
        .collect::<String>()
        .split('_')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("_");
    let id: String = id.chars().take(48).collect();
    if id.is_empty() { "paquete".into() } else { id }
}

fn valid_pack_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 48 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[derive(Debug, Serialize, serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ElevenPackInfo {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub voice_name: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub phrases: u32,
    #[serde(default)]
    pub audios: u32,
}

/// Writes a pack (the parsed `.mdtvoz11.json`) into `dir`, replacing what was there.
fn write_pack(dir: &std::path::Path, pack: &serde_json::Value) -> Result<ElevenPackInfo, String> {
    use base64::Engine;
    if pack.get("format").and_then(|f| f.as_str()) != Some(PACK_FORMAT) {
        return Err("El archivo no es un paquete de frases de MDTLabs de MDT-HUD.".into());
    }
    let items = pack.get("items").and_then(|i| i.as_array()).ok_or("El paquete no trae frases.")?;
    if items.is_empty() || items.len() > MAX_PACK_ITEMS {
        return Err(format!("El paquete trae {} frases: no es válido.", items.len()));
    }
    let name = pack.get("name").and_then(|n| n.as_str()).unwrap_or("Paquete").trim().chars().take(60).collect::<String>();
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir).map_err(|e| format!("No se pudo crear {}: {e}", dir.display()))?;
    let mut index = serde_json::Map::new();
    let (mut phrases, mut audios) = (0u32, 0u32);
    for item in items {
        let Some(key) = item.get("key").and_then(|k| k.as_str()).map(str::trim).filter(|k| !k.is_empty() && k.len() <= 400) else {
            continue;
        };
        let mut files = Vec::new();
        for b64 in item.get("audio").and_then(|a| a.as_array()).into_iter().flatten().take(MAX_VARIANTS) {
            let Some(b64) = b64.as_str() else { continue };
            let Ok(mp3) = base64::engine::general_purpose::STANDARD.decode(b64.trim()) else { continue };
            if mp3.len() <= 256 || mp3.len() > MAX_MP3_BYTES {
                continue;
            }
            let file = format!("{:05}.mp3", audios);
            std::fs::write(dir.join(&file), &mp3).map_err(|e| format!("No se pudo guardar el audio: {e}"))?;
            files.push(serde_json::Value::String(file));
            audios += 1;
        }
        if !files.is_empty() {
            index.insert(key.to_string(), serde_json::Value::Array(files));
            phrases += 1;
        }
    }
    if phrases == 0 {
        let _ = std::fs::remove_dir_all(dir);
        return Err("El paquete no trae ningún audio válido.".into());
    }
    let info = ElevenPackInfo {
        id: dir.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string(),
        name: if name.is_empty() { "Paquete".into() } else { name },
        voice_name: pack.get("voiceName").and_then(|v| v.as_str()).unwrap_or_default().chars().take(60).collect(),
        model: pack.get("model").and_then(|v| v.as_str()).unwrap_or_default().chars().take(40).collect(),
        phrases,
        audios,
    };
    std::fs::write(dir.join("index.json"), serde_json::Value::Object(index).to_string()).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("pack.json"), serde_json::to_string_pretty(&info).unwrap_or_default()).map_err(|e| e.to_string())?;
    Ok(info)
}

/// Imports a `.mdtvoz11.json` pack (its text). Returns what was installed.
#[tauri::command]
pub fn import_elevenlabs_pack(state: State<'_, AppState>, json: String) -> CmdResult<ElevenPackInfo> {
    let pack: serde_json::Value = serde_json::from_str(&json).map_err(|_| "El archivo no es un paquete válido (JSON roto).".to_string())?;
    let name = pack.get("name").and_then(|n| n.as_str()).unwrap_or("paquete");
    let dir = packs_dir(&state.data_dir).join(pack_id(name));
    write_pack(&dir, &pack)
}

/// The packs installed.
#[tauri::command]
pub fn list_elevenlabs_packs(state: State<'_, AppState>) -> Vec<ElevenPackInfo> {
    let mut out: Vec<ElevenPackInfo> = std::fs::read_dir(packs_dir(&state.data_dir))
        .map(|r| {
            r.flatten()
                .filter_map(|e| std::fs::read_to_string(e.path().join("pack.json")).ok())
                .filter_map(|s| serde_json::from_str::<ElevenPackInfo>(&s).ok())
                .collect()
        })
        .unwrap_or_default();
    out.sort_by_key(|p| p.name.to_lowercase());
    out
}

#[tauri::command]
pub fn delete_elevenlabs_pack(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    if !valid_pack_id(&id) {
        return Err("Paquete no válido.".into());
    }
    std::fs::remove_dir_all(packs_dir(&state.data_dir).join(id)).map_err(|e| format!("No se pudo borrar: {e}"))
}

/// Phrase key → number of audio variants, to know without a round trip which calls the pack has.
#[tauri::command]
pub fn elevenlabs_pack_index(state: State<'_, AppState>, id: String) -> CmdResult<std::collections::HashMap<String, u32>> {
    if !valid_pack_id(&id) {
        return Err("Paquete no válido.".into());
    }
    let raw = std::fs::read_to_string(packs_dir(&state.data_dir).join(&id).join("index.json"))
        .map_err(|_| "Ese paquete ya no está instalado.".to_string())?;
    let index: std::collections::HashMap<String, Vec<String>> = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    Ok(index.into_iter().map(|(k, v)| (k, v.len() as u32)).collect())
}

/// One audio variant of a phrase of a pack, as a data URL.
#[tauri::command]
pub fn elevenlabs_pack_phrase(state: State<'_, AppState>, id: String, key: String, variant: u32) -> CmdResult<Option<String>> {
    if !valid_pack_id(&id) {
        return Err("Paquete no válido.".into());
    }
    let dir = packs_dir(&state.data_dir).join(&id);
    let raw = std::fs::read_to_string(dir.join("index.json")).map_err(|_| "Ese paquete ya no está instalado.".to_string())?;
    let index: std::collections::HashMap<String, Vec<String>> = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let Some(files) = index.get(key.trim()).filter(|f| !f.is_empty()) else { return Ok(None) };
    let file = &files[variant as usize % files.len()];
    if file.contains(['/', '\\']) || file.contains("..") {
        return Ok(None);
    }
    Ok(std::fs::read(dir.join(file)).ok().map(|b| data_url(&b)))
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_voice_folder_is_moved_to_the_new_name() {
        let data = std::env::temp_dir().join(format!("mdt-voices-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        std::fs::create_dir_all(data.join("VocesElevenLabs").join("cache")).unwrap();
        std::fs::write(data.join("VocesElevenLabs").join("cache").join("a.mp3"), b"x").unwrap();
        assert_eq!(cache_dir(&data), data.join("VocesMDTLabs").join("cache"));
        assert!(data.join("VocesMDTLabs").join("cache").join("a.mp3").exists());
        assert!(!data.join("VocesElevenLabs").exists());
        // Already moved: stays put.
        assert_eq!(packs_dir(&data), data.join("VocesMDTLabs").join("paquetes"));
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn cache_key_changes_with_every_input() {
        let s = VoiceSettings { stability: 0.5, similarity: 0.75, speed: 1.0 };
        let a = cache_key("v1", "m", s, "Coche a la izquierda.");
        assert_eq!(a, cache_key("v1", "m", s, "Coche a la izquierda."));
        assert_ne!(a, cache_key("v2", "m", s, "Coche a la izquierda."));
        assert_ne!(a, cache_key("v1", "m2", s, "Coche a la izquierda."));
        assert_ne!(a, cache_key("v1", "m", VoiceSettings { speed: 1.1, ..s }, "Coche a la izquierda."));
        assert_ne!(a, cache_key("v1", "m", s, "Coche a la derecha."));
    }

    #[test]
    fn errors_never_include_the_key_and_are_readable() {
        assert!(http_error(401, "{}").contains("clave"));
        assert!(http_error(429, r#"{"detail":{"message":"quota exceeded"}}"#).contains("créditos"));
        assert!(http_error(500, r#"{"detail":{"message":"boom"}}"#).contains("boom"));
    }

    #[test]
    fn pack_ids_are_safe_folder_names() {
        assert_eq!(pack_id("Voz de Miguel · WEC"), "voz_de_miguel_wec");
        assert_eq!(pack_id("../../x"), "x");
        assert_eq!(pack_id("  "), "paquete");
        assert!(!valid_pack_id("../x"));
        assert!(valid_pack_id("voz_de_miguel_wec"));
    }

    #[test]
    fn pack_is_written_and_read_back_with_its_variants() {
        use base64::Engine;
        let b64 = |n: u8| base64::engine::general_purpose::STANDARD.encode(vec![n; 600]);
        let dir = std::env::temp_dir().join(format!("mdt_eleven_pack_{}", std::process::id()));
        let pack = serde_json::json!({
            "format": PACK_FORMAT, "name": "Prueba", "voiceName": "Voz", "model": "eleven_v4_turbo",
            "items": [
                { "key": "izquierda.", "audio": [b64(1)] },
                { "key": "¡victoria!", "audio": [b64(2), b64(3)] },
                { "key": "rota", "audio": ["no-es-base64"] },
                { "key": "corta", "audio": [base64::engine::general_purpose::STANDARD.encode([0u8; 10])] },
            ]
        });
        let info = write_pack(&dir, &pack).unwrap();
        assert_eq!((info.phrases, info.audios), (2, 3));
        let index: std::collections::HashMap<String, Vec<String>> =
            serde_json::from_str(&std::fs::read_to_string(dir.join("index.json")).unwrap()).unwrap();
        assert_eq!(index["¡victoria!"].len(), 2);
        assert_eq!(std::fs::read(dir.join(&index["¡victoria!"][1])).unwrap()[0], 3);
        assert!(write_pack(&dir, &serde_json::json!({ "format": "otro", "items": [] })).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
