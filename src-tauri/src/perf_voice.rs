//! «Rendimiento» voice: the engineer's voice on the CPU only, for PCs whose graphics card is busy
//! with the game (D-019). It runs two kinds of `.onnx` voices with ONNX Runtime
//! (`VozRendimiento/onnxruntime.dll`, MIT) through `ort`, both fed by our own Castilian phonemes
//! (src/lib/castilianG2p.ts):
//! - **Kokoro**: our Kokoro-82M (Apache-2.0) retrained in Castilian (input_ids + speed → waveform,
//!   the voice inside; or a `style` input with `voz.bin`, 510×256 float32).
//! - **Piper** (VITS): the voices of the old «Ligero» engine (input + input_lengths + scales [+ sid]
//!   → output, with their `.onnx.json`: phoneme map, sample rate, scales). No piper.exe or espeak-ng.
//!
//! Where the characters are:
//! - `<data dir>/VozRendimiento/voces/<name>/voz.onnx` (+ `voz.onnx.json` for Piper, `foto.jpg`):
//!   added with «Crear personaje»;
//! - the Piper voices of the `VocesONNX` folders (shipped with the app and the user's own), named
//!   after the file («Carlos_MDT.onnx» → «Carlos»), read where they are.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

pub const MODEL_FILE: &str = "voz.onnx";
pub const PIPER_CONFIG_FILE: &str = "voz.onnx.json";
pub const STYLE_FILE: &str = "voz.bin";
pub const PHOTO_FILE: &str = "foto.jpg";
pub const DLL_FILE: &str = "onnxruntime.dll";
const PHOTO_MAX_BYTES: usize = 1024 * 1024;
/// A voice model is ~60–330 MB: anything far bigger is not one.
const MODEL_MAX_BYTES: usize = 700 * 1024 * 1024;
const CONFIG_MAX_BYTES: usize = 256 * 1024;
const KOKORO_RATE: u32 = 24_000;
/// Symbols per model call (Kokoro takes 510 with the two pads); longer texts go in pieces.
const MAX_TOKENS: usize = 400;
/// CPU threads for one phrase: enough for ~1 s a phrase, few enough to leave the game alone.
const THREADS: usize = 2;
/// «Crear personaje» body: magic, then the Piper `.onnx.json` length (u32 LE), the JSON and the model.
pub const BUNDLE_MAGIC: &[u8; 8] = b"MDTVOZ01";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PerfVoice {
    pub name: String,
    /// `data:image/jpeg;base64,…` when the character has a picture.
    pub photo: Option<String>,
    /// "kokoro" or "piper".
    pub kind: String,
    /// Added with «Crear personaje» (can be deleted); false for the VocesONNX voices.
    pub removable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PerfVoiceStatus {
    /// The runtime is there and at least one voice.
    pub installed: bool,
    pub runtime: bool,
    pub voices: Vec<PerfVoice>,
    pub dir: String,
}

pub fn voice_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("VozRendimiento")
}

fn voices_dir(data_dir: &Path) -> PathBuf {
    voice_dir(data_dir).join("voces")
}

/// A character name usable as a folder: 1–40 characters, no path or reserved characters.
pub fn plain_name(name: &str) -> Result<String, String> {
    let n = name.trim();
    let bad = n.is_empty()
        || n.chars().count() > 40
        || n.starts_with('.')
        || n.ends_with('.')
        || n.chars().any(|c| c.is_control() || "/\\:*?\"<>|".contains(c));
    if bad {
        return Err("Nombre de personaje no válido.".into());
    }
    Ok(n.to_string())
}

/// The name a VocesONNX voice gets: the file name without «_MDT» and with a capital
/// («sara_MDT.onnx» → «Sara»). Same rule as src/lib/config.svelte.ts perfNameOfOnnx.
pub fn piper_display_name(stem: &str) -> String {
    let base = stem.strip_suffix("_MDT").or_else(|| stem.strip_suffix("_mdt")).unwrap_or(stem);
    let mut c = base.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

/// Folders next to the app (installed or dev) that hold a shipped folder `name`.
fn app_dirs(name: &str) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(exe_dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
        dirs.push(exe_dir.join("_up_").join(name));
        dirs.push(exe_dir.join("resources").join("_up_").join(name));
        dirs.push(exe_dir.join(name));
    }
    if let Some(root) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        dirs.push(root.join(name));
    }
    dirs
}

/// `onnxruntime.dll`: next to the app (installed or dev), else in the data folder.
fn find_runtime(data_dir: &Path) -> Option<PathBuf> {
    let mut dirs = app_dirs("VozRendimiento");
    dirs.push(voice_dir(data_dir));
    dirs.into_iter().map(|d| d.join(DLL_FILE)).find(|p| p.is_file())
}

fn photo_of(dir: &Path) -> Option<String> {
    let bytes = std::fs::read(dir.join(PHOTO_FILE)).ok()?;
    if bytes.len() > PHOTO_MAX_BYTES {
        return None;
    }
    use base64::Engine;
    Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Where a character's files are: model, Piper config (None = Kokoro), its folder when removable.
#[derive(Debug, Clone)]
struct Character {
    name: String,
    model: PathBuf,
    piper: Option<PathBuf>,
    own_dir: Option<PathBuf>,
}

/// Every character: the «Crear personaje» ones first (they win a clash of names), then the
/// VocesONNX Piper voices (the user's folder, then the ones shipped with the app).
fn characters(data_dir: &Path) -> Vec<Character> {
    let mut out: Vec<Character> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if let Ok(rd) = std::fs::read_dir(voices_dir(data_dir)) {
        let mut dirs: Vec<PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.join(MODEL_FILE).is_file()).collect();
        dirs.sort();
        for p in dirs {
            let Some(name) = p.file_name().and_then(|n| n.to_str()).map(str::to_string) else { continue };
            if plain_name(&name).is_err() || !seen.insert(name.to_lowercase()) {
                continue;
            }
            let cfg = p.join(PIPER_CONFIG_FILE);
            out.push(Character { name, model: p.join(MODEL_FILE), piper: cfg.is_file().then_some(cfg), own_dir: Some(p) });
        }
    }
    let mut onnx_dirs = vec![data_dir.join("VocesONNX")];
    onnx_dirs.extend(app_dirs("VocesONNX"));
    for dir in onnx_dirs {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let mut files: Vec<PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path()).collect();
        files.sort();
        for model in files {
            if model.extension().and_then(|x| x.to_str()).map(|x| x.eq_ignore_ascii_case("onnx")) != Some(true) {
                continue;
            }
            let cfg = PathBuf::from(format!("{}.json", model.display()));
            let Some(stem) = model.file_stem().and_then(|s| s.to_str()) else { continue };
            let name = piper_display_name(stem);
            if !cfg.is_file() || plain_name(&name).is_err() || !seen.insert(name.to_lowercase()) {
                continue;
            }
            out.push(Character { name, model, piper: Some(cfg), own_dir: None });
        }
    }
    out
}

fn find_character(data_dir: &Path, name: &str) -> Result<Character, String> {
    let wanted = plain_name(name)?.to_lowercase();
    characters(data_dir)
        .into_iter()
        .find(|c| c.name.to_lowercase() == wanted)
        .ok_or_else(|| format!("no está la voz «{name}» de «Rendimiento»"))
}

pub fn status(data_dir: &Path) -> PerfVoiceStatus {
    let runtime = find_runtime(data_dir).is_some();
    let mut voices: Vec<PerfVoice> = characters(data_dir)
        .into_iter()
        .map(|c| PerfVoice {
            photo: c.own_dir.as_deref().and_then(photo_of),
            kind: if c.piper.is_some() { "piper" } else { "kokoro" }.into(),
            removable: c.own_dir.is_some(),
            name: c.name,
        })
        .collect();
    voices.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    PerfVoiceStatus { installed: runtime && !voices.is_empty(), runtime, voices, dir: voice_dir(data_dir).display().to_string() }
}

/// Phoneme → token id, Kokoro's vocabulary (its config.json).
fn vocab() -> &'static HashMap<char, i64> {
    static VOCAB: OnceLock<HashMap<char, i64>> = OnceLock::new();
    VOCAB.get_or_init(|| {
        let raw: HashMap<String, i64> = serde_json::from_str(include_str!("perf_voice_vocab.json")).unwrap_or_default();
        raw.into_iter().filter_map(|(k, v)| k.chars().next().map(|c| (c, v))).collect()
    })
}

/// Kokoro token ids of a phoneme string; unknown symbols are skipped.
pub fn token_ids(phonemes: &str) -> Vec<i64> {
    let v = vocab();
    phonemes.chars().filter_map(|c| v.get(&c).copied()).collect()
}

/// Splits phonemes at punctuation into pieces of at most `max` symbols (a piece without any
/// punctuation that is still too long is cut at a space).
pub fn split_phonemes(phonemes: &str, max: usize) -> Vec<String> {
    let mut sentences: Vec<String> = Vec::new();
    let mut cur = String::new();
    for c in phonemes.chars() {
        cur.push(c);
        if ".!?;:,…".contains(c) {
            sentences.push(std::mem::take(&mut cur));
        }
    }
    if !cur.trim().is_empty() {
        sentences.push(cur);
    }
    let mut out: Vec<String> = Vec::new();
    for s in sentences {
        let s = s.trim().to_string();
        if s.is_empty() {
            continue;
        }
        match out.last_mut() {
            Some(last) if last.chars().count() + 1 + s.chars().count() <= max => {
                last.push(' ');
                last.push_str(&s);
            }
            _ => {
                let mut rest = s;
                while rest.chars().count() > max {
                    let cut: String = rest.chars().take(max).collect();
                    let at = cut.rfind(' ').filter(|&i| i > 0).unwrap_or(cut.len());
                    out.push(rest[..at].trim().to_string());
                    rest = rest[at..].trim().to_string();
                }
                out.push(rest);
            }
        }
    }
    out
}

/// What a Piper voice needs besides its model (its `.onnx.json`).
#[derive(Debug, Clone)]
pub struct PiperConfig {
    /// Single-symbol phonemes → ids («^» start, «_» pad, «$» end).
    map: HashMap<char, Vec<i64>>,
    pub sample_rate: u32,
    noise_scale: f32,
    length_scale: f32,
    noise_w: f32,
    /// Multi-speaker models: the female speaker when there is one («F»), else the first.
    speaker: i64,
}

pub fn parse_piper_config(json: &str) -> Result<PiperConfig, String> {
    let v: serde_json::Value = serde_json::from_str(json).map_err(|e| format!("el .onnx.json no es válido: {e}"))?;
    let raw = v.get("phoneme_id_map").and_then(|m| m.as_object()).ok_or("al .onnx.json le falta phoneme_id_map")?;
    let mut map = HashMap::new();
    for (k, ids) in raw {
        let mut chars = k.chars();
        let (Some(c), None) = (chars.next(), chars.next()) else { continue };
        let ids: Vec<i64> = ids.as_array().map(|a| a.iter().filter_map(|x| x.as_i64()).collect()).unwrap_or_default();
        if !ids.is_empty() {
            map.insert(c, ids);
        }
    }
    for c in ['^', '_', '$'] {
        if !map.contains_key(&c) {
            return Err(format!("al mapa de fonemas del .onnx.json le falta «{c}»"));
        }
    }
    let f = |path: &str, d: f64| v.pointer(path).and_then(|x| x.as_f64()).unwrap_or(d) as f32;
    let speaker = v.pointer("/speaker_id_map/F").and_then(|x| x.as_i64()).unwrap_or(0);
    Ok(PiperConfig {
        map,
        sample_rate: v.pointer("/audio/sample_rate").and_then(|x| x.as_u64()).unwrap_or(22_050) as u32,
        noise_scale: f("/inference/noise_scale", 0.667),
        length_scale: f("/inference/length_scale", 1.0),
        noise_w: f("/inference/noise_w", 0.8),
        speaker,
    })
}

/// Piper ids: start, every phoneme followed by the pad, end. «ʧ» (one symbol in our notation) is
/// «t» + «ʃ» for espeak-trained voices; symbols the voice does not know are skipped.
pub fn piper_ids(cfg: &PiperConfig, phonemes: &str) -> Vec<i64> {
    let mut out = cfg.map[&'^'].clone();
    let pad = &cfg.map[&'_'];
    let push = |c: char, out: &mut Vec<i64>| {
        if let Some(ids) = cfg.map.get(&c) {
            out.extend_from_slice(ids);
            out.extend_from_slice(pad);
        }
    };
    for c in phonemes.chars() {
        if c == 'ʧ' && !cfg.map.contains_key(&'ʧ') {
            push('t', &mut out);
            push('ʃ', &mut out);
        } else {
            push(c, &mut out);
        }
    }
    out.extend_from_slice(&cfg.map[&'$']);
    out
}

enum Kind {
    Kokoro { styles: Option<Vec<f32>> },
    Piper { cfg: PiperConfig, has_sid: bool },
}

/// A loaded character: its model and what it needs to speak.
struct Loaded {
    model: PathBuf,
    session: ort::session::Session,
    kind: Kind,
}

impl Loaded {
    fn sample_rate(&self) -> u32 {
        match &self.kind {
            Kind::Kokoro { .. } => KOKORO_RATE,
            Kind::Piper { cfg, .. } => cfg.sample_rate,
        }
    }
}

static ENV: OnceLock<Result<ort::environment::Environment, String>> = OnceLock::new();
/// Only the character in use stays in memory (~60–330 MB each).
static SESSION: Mutex<Option<Loaded>> = Mutex::new(None);

fn environment(data_dir: &Path) -> Result<&'static ort::environment::Environment, String> {
    let dll = find_runtime(data_dir).ok_or("falta onnxruntime.dll de la voz «Rendimiento»")?;
    ENV.get_or_init(|| {
        ort::init_from(&dll)
            .map_err(|e| format!("no se pudo cargar {}: {e}", dll.display()))?
            .with_name("mdt-voz-rendimiento")
            .build()
            .map_err(|e| format!("ONNX Runtime: {e}"))
    })
    .as_ref()
    .map_err(|e| e.clone())
}

fn read_styles(path: &Path) -> Result<Vec<f32>, String> {
    let bytes = std::fs::read(path).map_err(|_| "este modelo necesita también su archivo de voz (voz.bin)".to_string())?;
    if bytes.is_empty() || bytes.len() % (256 * 4) != 0 {
        return Err("el archivo de voz (voz.bin) no tiene el formato esperado".into());
    }
    Ok(bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect())
}

/// Loads a model; `piper_json` is the voice's `.onnx.json` text when it is a Piper voice.
fn open(env: &ort::environment::Environment, model: &Path, piper_json: Option<&str>) -> Result<Loaded, String> {
    use ort::session::builder::GraphOptimizationLevel;
    let s = |e: &dyn std::fmt::Display| e.to_string();
    let session = ort::session::Session::builder(env)
        .map_err(|e| s(&e))?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| s(&e))?
        .with_intra_threads(THREADS)
        .map_err(|e| s(&e))?
        .with_inter_threads(1)
        .map_err(|e| s(&e))?
        // No busy-waiting between phrases: the game keeps those cores.
        .with_intra_op_spinning(false)
        .map_err(|e| s(&e))?
        .commit_from_file(model)
        .map_err(|e| s(&e))?;
    let names: Vec<String> = session.inputs().iter().map(|i| i.name().to_string()).collect();
    let has = |n: &str| names.iter().any(|x| x == n);
    let kind = if has("input") && has("input_lengths") && has("scales") {
        let json = piper_json.ok_or("es una voz Piper y le falta su archivo .onnx.json (elige los dos a la vez)")?;
        Kind::Piper { cfg: parse_piper_config(json)?, has_sid: has("sid") }
    } else if has("input_ids") && has("speed") {
        let styles = if has("style") { Some(read_styles(&model.with_file_name(STYLE_FILE))?) } else { None };
        Kind::Kokoro { styles }
    } else {
        return Err("no es un modelo de voz que sepa usar «Rendimiento» (ni Kokoro ni Piper)".into());
    };
    if session.outputs().is_empty() {
        return Err("el modelo no tiene salida de audio".into());
    }
    Ok(Loaded { model: model.to_path_buf(), session, kind })
}

/// One model call: a piece of phonemes → samples.
fn run_piece(loaded: &mut Loaded, piece: &str, speed: f32) -> Result<Vec<f32>, String> {
    use ort::value::Tensor;
    let err = |e: ort::Error| format!("la voz «Rendimiento» falló: {e}");
    let outputs = match &loaded.kind {
        Kind::Kokoro { styles } => {
            let ids = token_ids(piece);
            if ids.is_empty() {
                return Ok(Vec::new());
            }
            let mut tokens = Vec::with_capacity(ids.len() + 2);
            tokens.push(0);
            tokens.extend_from_slice(&ids);
            tokens.push(0);
            let n = tokens.len();
            let input_ids = Tensor::from_array(([1usize, n], tokens)).map_err(err)?;
            let speed = Tensor::from_array(([1usize], vec![speed])).map_err(err)?;
            match styles {
                Some(styles) => {
                    let rows = styles.len() / 256;
                    let row = ids.len().min(rows.saturating_sub(1));
                    let style = Tensor::from_array(([1usize, 256], styles[row * 256..row * 256 + 256].to_vec())).map_err(err)?;
                    loaded.session.run(ort::inputs!["input_ids" => input_ids, "style" => style, "speed" => speed]).map_err(err)?
                }
                None => loaded.session.run(ort::inputs!["input_ids" => input_ids, "speed" => speed]).map_err(err)?,
            }
        }
        Kind::Piper { cfg, has_sid } => {
            let ids = piper_ids(cfg, piece);
            if ids.len() <= 3 {
                return Ok(Vec::new());
            }
            let n = ids.len();
            let input = Tensor::from_array(([1usize, n], ids)).map_err(err)?;
            let lengths = Tensor::from_array(([1usize], vec![n as i64])).map_err(err)?;
            // Faster speech = shorter phonemes.
            let scales = Tensor::from_array(([3usize], vec![cfg.noise_scale, cfg.length_scale / speed, cfg.noise_w])).map_err(err)?;
            if *has_sid {
                let sid = Tensor::from_array(([1usize], vec![cfg.speaker])).map_err(err)?;
                loaded.session.run(ort::inputs!["input" => input, "input_lengths" => lengths, "scales" => scales, "sid" => sid]).map_err(err)?
            } else {
                loaded.session.run(ort::inputs!["input" => input, "input_lengths" => lengths, "scales" => scales]).map_err(err)?
            }
        }
    };
    let (_, samples) = outputs[0].try_extract_tensor::<f32>().map_err(err)?;
    Ok(samples.to_vec())
}

/// All the phonemes through `loaded`, in pieces with a short pause between them.
fn speak(loaded: &mut Loaded, phonemes: &str, speed: f32) -> Result<Vec<f32>, String> {
    let pause = vec![0f32; (loaded.sample_rate() as usize) * 12 / 100];
    let mut audio: Vec<f32> = Vec::new();
    for piece in split_phonemes(phonemes, MAX_TOKENS) {
        let samples = run_piece(loaded, &piece, speed.clamp(0.7, 1.4))?;
        if samples.is_empty() {
            continue;
        }
        if !audio.is_empty() {
            audio.extend_from_slice(&pause);
        }
        audio.extend(samples);
    }
    if audio.is_empty() {
        return Err("no hay nada que decir".into());
    }
    normalise_peak(&mut audio);
    Ok(audio)
}

/// Loudest sample after `normalise_peak`: headroom so the 16-bit WAV never clips and the radio
/// filter gets the level of the other voices.
const PEAK: f32 = 0.85;

/// The models peak above 1.0 (our Kokoro up to ~1.35 on «¡Box, box!»): clipped to 16 bits that
/// crackles, and the radio chain distorts it further. Scales the whole phrase down when too loud.
fn normalise_peak(audio: &mut [f32]) {
    let peak = audio.iter().fold(0f32, |m, s| m.max(s.abs()));
    if peak > PEAK {
        let g = PEAK / peak;
        audio.iter_mut().for_each(|s| *s *= g);
    }
}

/// Phonemes (src/lib/castilianG2p.ts) said by character `voice` → WAV bytes (16-bit, mono).
pub fn synthesize(data_dir: &Path, phonemes: &str, voice: &str, speed: f32) -> Result<Vec<u8>, String> {
    let ch = find_character(data_dir, voice)?;
    let env = environment(data_dir)?;
    let mut guard = SESSION.lock().map_err(|_| "la voz «Rendimiento» está bloqueada".to_string())?;
    if guard.as_ref().map(|l| l.model != ch.model).unwrap_or(true) {
        *guard = None; // free the previous character first
        let json = match &ch.piper {
            Some(p) => Some(std::fs::read_to_string(p).map_err(|e| format!("no se pudo leer {}: {e}", p.display()))?),
            None => None,
        };
        *guard = Some(open(env, &ch.model, json.as_deref()).map_err(|e| format!("no se pudo cargar la voz «{voice}»: {e}"))?);
    }
    let loaded = guard.as_mut().ok_or("la voz «Rendimiento» no se cargó")?;
    let rate = loaded.sample_rate();
    Ok(wav_bytes(&speak(loaded, phonemes, speed)?, rate))
}

/// «Hola, ¿me oyes?»: what a new character says to prove it works.
const CHECK_PHONEMES: &str = "ˈola, me ˈoʝes?";

/// The «Crear personaje» body: `BUNDLE_MAGIC`, u32 LE length of the Piper `.onnx.json` (0 for
/// Kokoro), the JSON, then the model. A body without the magic is a bare model.
pub fn split_bundle(body: &[u8]) -> Result<(Option<String>, &[u8]), String> {
    if !body.starts_with(BUNDLE_MAGIC) {
        return Ok((None, body));
    }
    let rest = &body[BUNDLE_MAGIC.len()..];
    if rest.len() < 4 {
        return Err("Archivo incompleto.".into());
    }
    let n = u32::from_le_bytes([rest[0], rest[1], rest[2], rest[3]]) as usize;
    if n > CONFIG_MAX_BYTES || rest.len() < 4 + n {
        return Err("El .onnx.json no es válido.".into());
    }
    let json = (n > 0).then(|| String::from_utf8_lossy(&rest[4..4 + n]).into_owned());
    Ok((json, &rest[4 + n..]))
}

/// Adds a character from a `.onnx` (+ `.onnx.json` for Piper), the «Crear personaje» assistant:
/// checks it loads and speaks before keeping it. `replace`: overwrite one with the same name.
pub fn add(data_dir: &Path, name: &str, model_bytes: &[u8], piper_json: Option<&str>, replace: bool) -> Result<String, String> {
    let name = plain_name(name)?;
    if model_bytes.len() < 1024 * 1024 || model_bytes.len() > MODEL_MAX_BYTES || !model_bytes.starts_with(&[0x08]) {
        return Err("Ese archivo no parece un modelo .onnx de voz.".into());
    }
    let dir = voices_dir(data_dir).join(&name);
    if !replace && characters(data_dir).iter().any(|c| c.name.to_lowercase() == name.to_lowercase()) {
        return Err(format!("Ya hay un personaje que se llama «{name}»."));
    }
    let env = environment(data_dir)?;
    let tmp = voices_dir(data_dir).join(format!(".nuevo-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| format!("No se pudo crear la carpeta del personaje: {e}"))?;
    let checked = (|| {
        let model = tmp.join(MODEL_FILE);
        std::fs::write(&model, model_bytes).map_err(|e| format!("No se pudo guardar el modelo: {e}"))?;
        let mut loaded = open(env, &model, piper_json).map_err(|e| format!("Este .onnx no sirve: {e}"))?;
        if let (Kind::Piper { .. }, Some(json)) = (&loaded.kind, piper_json) {
            std::fs::write(tmp.join(PIPER_CONFIG_FILE), json).map_err(|e| format!("No se pudo guardar el .onnx.json: {e}"))?;
        }
        let audio = speak(&mut loaded, CHECK_PHONEMES, 1.0).map_err(|e| format!("Este .onnx no consigue hablar: {e}"))?;
        if audio.len() < (loaded.sample_rate() as usize) / 4 || audio.iter().all(|s| s.abs() < 1e-4) {
            return Err("Este .onnx no produce voz.".to_string());
        }
        Ok(())
    })();
    if let Err(e) = checked {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err(e);
    }
    // The checked files replace the folder; the old picture stays if there was one.
    let mut guard = SESSION.lock().map_err(|_| "la voz «Rendimiento» está bloqueada".to_string())?;
    if guard.as_ref().is_some_and(|l| l.model.starts_with(&dir)) {
        *guard = None;
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("No se pudo crear la carpeta del personaje: {e}"))?;
    for f in [MODEL_FILE, PIPER_CONFIG_FILE, STYLE_FILE] {
        let _ = std::fs::remove_file(dir.join(f));
    }
    for f in [MODEL_FILE, PIPER_CONFIG_FILE] {
        if tmp.join(f).is_file() {
            std::fs::rename(tmp.join(f), dir.join(f)).map_err(|e| format!("No se pudo guardar el personaje: {e}"))?;
        }
    }
    let _ = std::fs::remove_dir_all(&tmp);
    Ok(name)
}

/// The folder of a character added with «Crear personaje» (the VocesONNX voices have none).
fn own_dir(data_dir: &Path, name: &str) -> Result<PathBuf, String> {
    find_character(data_dir, name)?.own_dir.ok_or_else(|| format!("«{name}» viene con la app y no se puede cambiar ni borrar."))
}

/// Deletes a character added with «Crear personaje».
pub fn delete(data_dir: &Path, name: &str) -> Result<(), String> {
    let dir = own_dir(data_dir, name)?;
    if let Ok(mut guard) = SESSION.lock() {
        if guard.as_ref().is_some_and(|l| l.model.starts_with(&dir)) {
            *guard = None;
        }
    }
    std::fs::remove_dir_all(&dir).map_err(|e| format!("No se pudo borrar el personaje: {e}"))
}

/// Sets (JPEG bytes, ≤ 1 MB) or removes (`None`) the picture of a character added with «Crear personaje».
pub fn set_photo(data_dir: &Path, name: &str, jpeg: Option<Vec<u8>>) -> Result<(), String> {
    let path = own_dir(data_dir, name)?.join(PHOTO_FILE);
    match jpeg {
        None => {
            let _ = std::fs::remove_file(&path);
            Ok(())
        }
        Some(bytes) if bytes.len() <= PHOTO_MAX_BYTES && bytes.starts_with(&[0xFF, 0xD8]) => {
            std::fs::write(&path, bytes).map_err(|e| format!("No se pudo guardar la foto: {e}"))
        }
        Some(_) => Err("Imagen no válida.".into()),
    }
}

/// 16-bit PCM WAV, mono.
pub fn wav_bytes(samples: &[f32], rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        out.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn castilian_symbols_are_in_the_vocabulary() {
        // θ, ʝ, β, ð, ɣ, ɲ, ʧ, ɾ and the stress mark: the sounds the Castilian converter writes.
        let ids = token_ids("θʝβðɣɲʧɾˈ");
        assert_eq!(ids, vec![119, 103, 75, 81, 139, 114, 133, 125, 156]);
        assert_eq!(token_ids("a b"), vec![43, 16, 44]);
    }

    #[test]
    fn long_text_goes_in_pieces_at_punctuation() {
        let p = "uno, dos. tres tres tres; cuatro";
        assert_eq!(split_phonemes(p, 100), vec![p.to_string()]);
        let pieces = split_phonemes(p, 10);
        assert!(pieces.iter().all(|s| s.chars().count() <= 10), "{pieces:?}");
        assert_eq!(pieces.join(" "), p);
    }

    #[test]
    fn character_names_are_plain_folder_names() {
        assert_eq!(plain_name("  Ingeniero Pepe ").unwrap(), "Ingeniero Pepe");
        for bad in ["", "..", "a/b", "a\\b", "C:", ".oculta", "x?", &"a".repeat(41)] {
            assert!(plain_name(bad).is_err(), "{bad}");
        }
        assert_eq!(piper_display_name("Carlos_MDT"), "Carlos");
        assert_eq!(piper_display_name("sara_MDT"), "Sara");
        assert_eq!(piper_display_name("elef1"), "Elef1");
    }

    #[test]
    fn piper_ids_pad_every_phoneme_and_split_ch() {
        let json = r#"{"phoneme_id_map":{"^":[1],"_":[0],"$":[2],"a":[14],"t":[32],"ʃ":[96],"ˈ":[120]},
            "audio":{"sample_rate":22050},"inference":{"noise_scale":0.333,"length_scale":1.0,"noise_w":0.5},
            "speaker_id_map":{"M":0,"F":1}}"#;
        let cfg = parse_piper_config(json).unwrap();
        assert_eq!(cfg.sample_rate, 22050);
        assert_eq!(cfg.speaker, 1);
        // «ʧˈa»: ch is t + ʃ, unknown symbols (here none) skipped, pad after each.
        assert_eq!(piper_ids(&cfg, "ʧˈaθ"), vec![1, 32, 0, 96, 0, 120, 0, 14, 0, 2]);
        assert!(parse_piper_config(r#"{"phoneme_id_map":{"a":[1]}}"#).is_err());
    }

    #[test]
    fn bundle_carries_the_piper_config() {
        let mut body = BUNDLE_MAGIC.to_vec();
        body.extend_from_slice(&3u32.to_le_bytes());
        body.extend_from_slice(b"{ }");
        body.extend_from_slice(&[8, 1, 2]);
        let (json, model) = split_bundle(&body).unwrap();
        assert_eq!(json.as_deref(), Some("{ }"));
        assert_eq!(model, &[8, 1, 2]);
        let (none, bare) = split_bundle(&[8, 9]).unwrap();
        assert!(none.is_none() && bare == [8, 9]);
    }

    #[test]
    fn a_file_that_is_not_a_model_is_refused() {
        let dir = std::env::temp_dir().join(format!("mdt-perf-voice-test-{}", std::process::id()));
        assert!(add(&dir, "Prueba", b"no soy un modelo", None, false).is_err());
        assert!(!dir.join("VozRendimiento").join("voces").join("Prueba").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn loud_phrases_are_scaled_down_not_clipped() {
        let mut a = vec![0.2, -1.34, 0.67];
        normalise_peak(&mut a);
        assert!((a[1] + PEAK).abs() < 1e-6, "{a:?}");
        assert!((a[2] - 0.67 * PEAK / 1.34).abs() < 1e-6);
        let mut quiet = vec![0.1, -0.5];
        normalise_peak(&mut quiet);
        assert_eq!(quiet, vec![0.1, -0.5]);
    }

    /// End to end with the installed voices (%APPDATA%/MDT-HUD/dev: Clara and the VocesONNX ones),
    /// adding Clara again as a new character and removing it:
    /// `cargo test --lib perf_voice -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn speaks_with_the_installed_voices_and_adds_a_character() {
        let data_dir = PathBuf::from(std::env::var("APPDATA").unwrap()).join("MDT-HUD").join("dev");
        let st = status(&data_dir);
        println!("{:?}", st.voices.iter().map(|v| format!("{} ({})", v.name, v.kind)).collect::<Vec<_>>());
        assert!(st.installed && st.voices.iter().any(|v| v.name == "Clara" && v.kind == "kokoro"), "{st:?}");
        // «Te quedan doce vueltas de combustible; con eso llegas justo al final.»
        let ps = "te kˈeðan dˈoθe βwˈeltas ðe kombustˈiβle; kon ˈeso ʝˈeɣas xˈusto al finˈal.";
        for v in st.voices.iter().filter(|v| ["Clara", "Sara"].contains(&v.name.as_str())) {
            for round in 0..2 {
                let t = std::time::Instant::now();
                let wav = synthesize(&data_dir, ps, &v.name, 1.0).unwrap();
                let rate = u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]);
                let secs = (wav.len() - 44) as f64 / 2.0 / rate as f64;
                println!("{} vuelta {round}: {:.2} s para {secs:.2} s de audio", v.name, t.elapsed().as_secs_f64());
                assert!(secs > 2.0 && secs < 8.0, "{secs}");
                if let (0, Ok(dir)) = (round, std::env::var("PERF_VOICE_OUT")) {
                    std::fs::write(Path::new(&dir).join(format!("{}.wav", v.name)), &wav).unwrap();
                }
            }
        }
        assert!(synthesize(&data_dir, ps, "../Clara", 1.0).is_err());
        let model = std::fs::read(voices_dir(&data_dir).join("Clara").join(MODEL_FILE)).unwrap();
        assert!(add(&data_dir, "Clara", &model, None, false).is_err(), "same name");
        assert_eq!(add(&data_dir, "Prueba MDT", &model, None, false).unwrap(), "Prueba MDT");
        assert!(synthesize(&data_dir, ps, "Prueba MDT", 1.0).is_ok());
        delete(&data_dir, "Prueba MDT").unwrap();
        assert!(!status(&data_dir).voices.iter().any(|v| v.name == "Prueba MDT"));
        assert!(delete(&data_dir, "Sara").is_err(), "shipped voices stay");
        assert_eq!(st.voices.iter().map(|v| v.name.as_str()).collect::<Vec<_>>(), vec!["Clara", "Sara"]);
    }

    #[test]
    fn wav_header() {
        let w = wav_bytes(&[0.0, 0.5, -1.0], 22_050);
        assert_eq!(&w[0..4], b"RIFF");
        assert_eq!(w.len(), 44 + 6);
        assert_eq!(u32::from_le_bytes([w[24], w[25], w[26], w[27]]), 22_050);
    }
}
