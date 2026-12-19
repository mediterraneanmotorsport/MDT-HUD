//! MDT IA: the race engineer's question interpreter, run locally with llama.cpp's server.
//!
//! A small model of our own (Qwen3-0.6B, Apache-2.0, fine-tuned in training/intents) turns a free
//! radio question into intent ids ("gap_behind", "rival|el ferrari 51", "tyre_wear+energy"); the app
//! answers them with the real numbers (src/lib/intentAnswers.ts), so nothing is invented.
//! Optional download (Ajustes › Ingeniero) into `<data>/LLM`: llama.cpp's CPU build (MIT) and the
//! model, both pinned and checked against their SHA-256. CPU only (no video memory taken from the
//! game), 4 threads at below-normal priority. The server listens on 127.0.0.1, starts on track or
//! with the first question, and dies with the app (Windows job object).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};

use crate::AppState;

const LLAMA_ZIP_URL: &str = "https://github.com/ggml-org/llama.cpp/releases/download/b13098/llama-b13098-bin-win-vulkan-x64.zip";
const LLAMA_ZIP_SHA256: &str = "5db8455b6047fc7a17524b5244c9e1f5a3855bfeff9e889a4c4b7eeb37ea4a95";
/// Published as an asset of the app's own GitHub release "mdt-ia-4" (round 7: round 6 + setup advice,
/// what the driver feels and before/after a change; real radio phrases 32/34 with 0 wrong).
/// Round 6 was mdt-ia-3/mdt-ia-intents-3.gguf, SHA 3ec19c71… (conversation card,
/// practice and qualifying; 99.5 % val, 110/117 holdout, real radio phrases 32/34 with 0 wrong).
/// Round 5 was mdt-ia-2/mdt-ia-intents-2.gguf, SHA b3bcc333…, without the card.
const MODEL_URL: &str = "https://github.com/mediterraneanmotorsport/MDT-HUD/releases/download/mdt-ia-4/mdt-ia-intents-4.gguf";
const MODEL_SHA256: &str = "453e8e6f710d14bb328fd4218996f580eeffca5c0f23d1408b9a09a8d7ab29de";
const MODEL_FILE: &str = "mdt-ia-intents-4.gguf";
/// Round 6 on reads the conversation card (src/lib/convContext.ts) before the question. Goes
/// together with MODEL_URL/SHA/FILE of a model trained with it: an older model only knows the question.
const MODEL_READS_CONTEXT: bool = true;

/// Intent ids the model may answer (training/intents/catalog.py; test `intents_match_catalog`).
pub const INTENTS: &[&str] = &[
    "position", "gap_ahead", "gap_behind", "gap_leader", "leader", "rival", "standings", "my_pace", "best_lap",
    "fastest_lap", "compare_pace", "sectors", "corners", "delta", "fuel", "energy", "consumption", "reach_end",
    "save_target", "stint_left", "race_left", "pit_rejoin", "pit_when", "pit_cost", "pit_plan", "stops_pending",
    "tyre_wear", "tyre_temps", "tyre_pressures", "tyre_life", "brakes", "damage", "electronics", "engine", "weather",
    "flags", "penalties", "track_limits", "place_car", "tyre_compound", "positions_gained", "fastest_now", "traffic",
    "pace_trend", "lap_chance", "setup_advice", "setup_feel", "setup_compare", "summary", "repeat", "thanks", "unknown",
];
/// Prompt the model was trained with (training/intents/train_intent.py).
const PROMPT: &str = "<|im_start|>user
{q}<|im_end|>
<|im_start|>assistant
";
const SERVER_EXE: &str = "llama-server.exe";
pub const PORT: u16 = 18431;

/// reqwest is built without a default TLS provider: install one before the first client.
fn tls() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

fn llm_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("LLM")
}
fn bin_path(data_dir: &Path) -> PathBuf {
    llm_dir(data_dir).join("bin").join(SERVER_EXE)
}
fn has_gpu_backend(data_dir: &Path) -> bool {
    llm_dir(data_dir).join("bin").join("ggml-vulkan.dll").is_file()
}
fn model_path(data_dir: &Path) -> PathBuf {
    llm_dir(data_dir).join("models").join(MODEL_FILE)
}

struct Server {
    child: std::process::Child,
    device: String,
}

static SERVER: Mutex<Option<Server>> = Mutex::new(None);
static LAST_ERROR: Mutex<String> = Mutex::new(String::new());
/// A download in progress (the button stays busy if the page is reopened).
static INSTALLING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn set_error(e: impl Into<String>) {
    if let Ok(mut l) = LAST_ERROR.lock() {
        *l = e.into();
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LlmStatus {
    pub installed: bool,
    pub installing: bool,
    pub running: bool,
    pub gpu_ready: bool,
    pub active_device: String,
    pub endpoint: String,
    pub error: String,
}

fn status_of(data_dir: &Path) -> LlmStatus {
    let mut guard = SERVER.lock().unwrap_or_else(|e| e.into_inner());
    // A server that exited on its own (crash, killed) is not running anymore.
    if let Some(s) = guard.as_mut() {
        if !matches!(s.child.try_wait(), Ok(None)) {
            *guard = None;
        }
    }
    let active_device = guard.as_ref().map(|s| s.device.clone()).unwrap_or_default();
    LlmStatus {
        installed: bin_path(data_dir).is_file() && model_path(data_dir).is_file(),
        installing: INSTALLING.load(std::sync::atomic::Ordering::Relaxed),
        running: guard.is_some(),
        gpu_ready: has_gpu_backend(data_dir),
        active_device,
        endpoint: format!("http://127.0.0.1:{PORT}"),
        error: LAST_ERROR.lock().map(|l| l.clone()).unwrap_or_default(),
    }
}

#[tauri::command]
pub async fn llm_local_status(state: State<'_, AppState>) -> crate::commands::CmdResult<LlmStatus> {
    Ok(status_of(&state.data_dir))
}

/// Streams `url` to `dest` checking its SHA-256, reporting `llm-install-progress`
/// { stage, percent }. Nothing is left behind on failure.
async fn download_checked(app: &AppHandle, client: &reqwest::Client, url: &str, sha256: &str, dest: &Path, stage: &str) -> Result<(), String> {
    let mut resp = client.get(url).send().await.map_err(|e| format!("Descarga fallida: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Descarga fallida: HTTP {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);
    let tmp = dest.with_extension("part");
    let mut file = std::fs::File::create(&tmp).map_err(|e| format!("No se pudo escribir {}: {e}", tmp.display()))?;
    let mut hasher = Sha256::new();
    let (mut got, mut last_pct) = (0u64, u64::MAX);
    let result: Result<(), String> = async {
        while let Some(chunk) = resp.chunk().await.map_err(|e| format!("Descarga cortada: {e}"))? {
            use std::io::Write;
            file.write_all(&chunk).map_err(|e| format!("No se pudo escribir: {e}"))?;
            hasher.update(&chunk);
            got += chunk.len() as u64;
            let pct = if total > 0 { got * 100 / total } else { 0 };
            if pct != last_pct {
                last_pct = pct;
                let _ = app.emit("llm-install-progress", serde_json::json!({ "stage": stage, "percent": pct }));
            }
        }
        Ok(())
    }
    .await;
    drop(file);
    if let Err(e) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    let digest = format!("{:x}", hasher.finalize());
    if digest != sha256 {
        let _ = std::fs::remove_file(&tmp);
        return Err("La descarga no coincide con la original (SHA-256): vuelve a intentarlo.".into());
    }
    std::fs::rename(&tmp, dest).map_err(|e| format!("No se pudo guardar {}: {e}", dest.display()))
}

/// Downloads llama.cpp's server and the model (~2.5 GB in all).
#[tauri::command]
pub async fn llm_local_install(app: AppHandle, state: State<'_, AppState>) -> crate::commands::CmdResult<LlmStatus> {
    use std::sync::atomic::Ordering;
    if INSTALLING.swap(true, Ordering::SeqCst) {
        return Ok(status_of(&state.data_dir));
    }
    let data_dir = state.data_dir.clone();
    let result = install(&app, &data_dir).await;
    INSTALLING.store(false, Ordering::SeqCst);
    match result {
        Ok(()) => set_error(""),
        Err(e) => {
            set_error(e.clone());
            return Err(e);
        }
    }
    Ok(status_of(&data_dir))
}

async fn install(app: &AppHandle, data_dir: &Path) -> Result<(), String> {
    let bin_dir = llm_dir(data_dir).join("bin");
    let models = llm_dir(data_dir).join("models");
    for d in [&bin_dir, &models] {
        std::fs::create_dir_all(d).map_err(|e| format!("No se pudo crear {}: {e}", d.display()))?;
    }
    tls();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3600))
        .build()
        .map_err(|e| format!("Error cliente HTTP: {e}"))?;

    if !bin_path(data_dir).is_file() || !has_gpu_backend(data_dir) {
        // If upgrading an existing CPU-only engine to the universal Vulkan build (AMD/NVIDIA/Intel),
        // stop the running server first so DLLs are unlocked; the 470 MB model is preserved intact.
        stop();
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        let zip_path = llm_dir(data_dir).join("llama.zip");
        download_checked(app, &client, LLAMA_ZIP_URL, LLAMA_ZIP_SHA256, &zip_path, "motor").await?;
        let (zp, bd) = (zip_path.clone(), bin_dir.clone());
        tokio::task::spawn_blocking(move || extract_server(&zp, &bd)).await.map_err(|e| e.to_string())??;
        let _ = std::fs::remove_file(&zip_path);
    }
    if !model_path(data_dir).is_file() {
        download_checked(app, &client, MODEL_URL, MODEL_SHA256, &model_path(data_dir), "modelo").await?;
    }
    Ok(())
}

/// Unpacks the server, its DLLs and the licences from llama.cpp's release zip (not the other tools).
fn extract_server(zip_path: &Path, bin_dir: &Path) -> Result<(), String> {
    let f = std::fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(f).map_err(|e| format!("ZIP de llama.cpp dañado: {e}"))?;
    for i in 0..archive.len() {
        let Ok(mut f) = archive.by_index(i) else { continue };
        if f.is_dir() {
            continue;
        }
        let Some(name) = f.enclosed_name().and_then(|p| p.file_name().map(|s| s.to_owned())) else { continue };
        let n = name.to_string_lossy().to_lowercase();
        let other_tool = n.ends_with("-impl.dll") && n != "llama-server-impl.dll";
        if !(n == SERVER_EXE || (n.ends_with(".dll") && !other_tool) || n.starts_with("license")) {
            continue;
        }
        let mut out = std::fs::File::create(bin_dir.join(&name)).map_err(|e| format!("No se pudo escribir {n}: {e}"))?;
        std::io::copy(&mut f, &mut out).map_err(|e| format!("No se pudo escribir {n}: {e}"))?;
    }
    Ok(())
}

/// Stops the server and deletes the download.
#[tauri::command]
pub async fn llm_local_remove(state: State<'_, AppState>) -> crate::commands::CmdResult<LlmStatus> {
    stop();
    let dir = llm_dir(&state.data_dir);
    if dir.is_dir() {
        // The DLLs may take a moment to unlock after the process ends.
        for _ in 0..10 {
            if std::fs::remove_dir_all(&dir).is_ok() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        }
    }
    Ok(status_of(&state.data_dir))
}

/// Starts the server if needed and waits until it answers. Returns its endpoint.
/// `device`: `"gpu"` (Vulkan, works on AMD/NVIDIA/Intel) or `"cpu"` (default).
#[tauri::command]
pub async fn llm_local_ensure(state: State<'_, AppState>, device: Option<String>) -> crate::commands::CmdResult<String> {
    let want_gpu = matches!(device.as_deref(), Some("gpu"));
    ensure(&state.data_dir, want_gpu).await
}

async fn ensure(data_dir: &Path, want_gpu: bool) -> Result<String, String> {
    // The warm-up on track and a question may ask at once: one start at a time.
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE.lock().await;
    let data_dir = data_dir.to_path_buf();
    let st = status_of(&data_dir);
    if !st.installed {
        return Err("MDT IA no está descargado (Ajustes › Ingeniero).".into());
    }
    let effective_gpu = want_gpu && has_gpu_backend(&data_dir);
    let target_dev = if effective_gpu { "gpu" } else { "cpu" };
    if st.running && st.active_device == target_dev {
        return Ok(st.endpoint);
    }
    // Try requested device; if GPU fails to start on a system without Vulkan, fall back to CPU automatically.
    let mut attempts: Vec<bool> = vec![effective_gpu];
    if effective_gpu {
        attempts.push(false);
    }
    let mut last_err = String::new();
    for use_gpu in attempts {
        stop();
        if let Err(e) = spawn(&data_dir, use_gpu) {
            last_err = e;
            continue;
        }
        let url = format!("http://127.0.0.1:{PORT}/health");
        tls();
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(2))
            .build()
            .map_err(|e| e.to_string())?;
        let t0 = std::time::Instant::now();
        let mut ready = false;
        while t0.elapsed() < std::time::Duration::from_secs(90) {
            if let Ok(r) = client.get(&url).send().await {
                if r.status().is_success() {
                    ready = true;
                    break;
                }
            }
            if !status_of(&data_dir).running {
                last_err = if use_gpu {
                    "El motor GPU (Vulkan) se cerró al arrancar; probando en CPU.".to_string()
                } else {
                    "El motor de MDT IA se cerró al arrancar.".to_string()
                };
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        if ready {
            set_error("");
            return Ok(format!("http://127.0.0.1:{PORT}"));
        }
        if last_err.is_empty() {
            last_err = "El motor de MDT IA no respondió en 90 s.".to_string();
        }
        stop();
    }
    set_error(last_err.clone());
    Err(last_err)
}

#[tauri::command]
pub async fn llm_local_stop(state: State<'_, AppState>) -> crate::commands::CmdResult<LlmStatus> {
    stop();
    Ok(status_of(&state.data_dir))
}

fn spawn(data_dir: &Path, use_gpu: bool) -> Result<(), String> {
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let ngl = if use_gpu { "99" } else { "0" };
    let mut cmd = std::process::Command::new(bin_path(data_dir));
    cmd.current_dir(llm_dir(data_dir).join("bin"))
        .arg("-m")
        .arg(model_path(data_dir))
        .args(["--host", "127.0.0.1", "--port", &PORT.to_string()])
        // Small context for intent classification; `-ngl 99` offloads all layers to GPU (Vulkan)
        // on AMD/NVIDIA/Intel, `-ngl 0` keeps everything on CPU with 0 VRAM impact.
        .args(["-c", "512", "--parallel", "1", "--no-webui", "-ngl", ngl])
        // At most 4 threads (2 when GPU-offloaded), never starving the game's CPU threads.
        .args(["-t", &(if use_gpu { 2 } else { (threads / 2).clamp(2, 4) }).to_string()])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
        cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    }
    let child = cmd.spawn().map_err(|e| format!("No se pudo arrancar el motor de MDT IA: {e}"))?;
    #[cfg(windows)]
    kill_with_app(&child);
    *SERVER.lock().unwrap_or_else(|e| e.into_inner()) = Some(Server {
        child,
        device: if use_gpu { "gpu".into() } else { "cpu".into() },
    });
    Ok(())
}

/// GBNF that only lets the model answer valid labels: one or two intents joined by "+", a rival
/// with how it was named.
fn grammar() -> String {
    let ids: Vec<String> = INTENTS.iter().filter(|i| **i != "rival").map(|i| format!("\"{i}\"")).collect();
    format!(
        "root ::= item (\"+\" item)?
item ::= {} | \"rival|\" name
name ::= [a-z0-9 ]{{1,40}}
",
        ids.join(" | ")
    )
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IntentResult {
    pub label: String,
    /// Lowest probability among the label's tokens (0..1): how sure the model is.
    pub confidence: f32,
    pub ms: u64,
}

/// The question (already lower case, no accents) as intent label(s).
#[tauri::command]
pub async fn intent_classify(
    state: State<'_, AppState>,
    question: String,
    device: Option<String>,
    context: Option<String>,
) -> crate::commands::CmdResult<IntentResult> {
    let want_gpu = matches!(device.as_deref(), Some("gpu"));
    let endpoint = ensure(&state.data_dir, want_gpu).await?;
    // The card already ends with "pregunta: <question>".
    let text = match context {
        Some(c) if MODEL_READS_CONTEXT && !c.trim().is_empty() => c.chars().take(600).collect::<String>(),
        _ => question.chars().take(200).collect::<String>(),
    };
    classify_at(&endpoint, &text).await
}

async fn classify_at(endpoint: &str, question: &str) -> Result<IntentResult, String> {
    tls();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let q: String = question.chars().take(600).collect::<String>().replace(['<', '>', '|'], " ");
    let body = serde_json::json!({
        "prompt": PROMPT.replace("{q}", q.trim()),
        "n_predict": 24,
        "temperature": 0,
        "grammar": grammar(),
        "n_probs": 1,
        "cache_prompt": true,
    });
    let t0 = std::time::Instant::now();
    let resp = client
        .post(format!("{endpoint}/completion"))
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| format!("MDT IA no responde: {e}"))?;
    let v: serde_json::Value = serde_json::from_str(&resp.text().await.unwrap_or_default()).map_err(|e| format!("Respuesta de MDT IA no válida: {e}"))?;
    let label = v.get("content").and_then(|c| c.as_str()).unwrap_or("").trim().to_string();
    if label.is_empty() {
        return Err("MDT IA devolvió una respuesta vacía".into());
    }
    // Each generated token with its probability ("prob" or "logprob" depending on the version).
    let mut confidence = 1.0f32;
    if let Some(toks) = v.get("completion_probabilities").and_then(|p| p.as_array()) {
        for t in toks {
            let p = t
                .get("prob")
                .and_then(|x| x.as_f64())
                .or_else(|| t.get("logprob").and_then(|x| x.as_f64()).map(f64::exp))
                .or_else(|| t.pointer("/top_logprobs/0/logprob").and_then(|x| x.as_f64()).map(f64::exp))
                .or_else(|| t.pointer("/probs/0/prob").and_then(|x| x.as_f64()));
            if let Some(p) = p {
                confidence = confidence.min(p as f32);
            }
        }
    }
    Ok(IntentResult { label, confidence, ms: t0.elapsed().as_millis() as u64 })
}

/// Ends the server (app exit, removal).
pub fn stop() {
    if let Some(mut s) = SERVER.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = s.child.kill();
        let _ = s.child.wait();
    }
}

/// Puts the server in a job object that kills it when the app's last handle closes, so it never
/// outlives MDT-HUD (even if the app is killed or crashes).
#[cfg(windows)]
pub(crate) fn kill_with_app(child: &std::process::Child) {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    static JOB: std::sync::OnceLock<isize> = std::sync::OnceLock::new();
    let job = *JOB.get_or_init(|| unsafe {
        let Ok(job) = CreateJobObjectW(None, windows::core::PCWSTR::null()) else { return 0 };
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let _ = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        // Kept open for the app's whole life on purpose: closing it is what kills the server.
        job.0 as isize
    });
    if job != 0 {
        unsafe {
            let _ = AssignProcessToJobObject(HANDLE(job as *mut _), HANDLE(child.as_raw_handle()));
        }
    }
}

/// Resumes every thread of a process started with `CREATE_SUSPENDED`. Starting suspended and
/// joining the job first means the processes it launches (the venv's `python.exe` starts the real
/// interpreter) are in the job too, with no window in which they could escape it.
#[cfg(windows)]
pub(crate) fn resume_suspended(pid: u32) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) else { return };
        let mut te = THREADENTRY32 { dwSize: std::mem::size_of::<THREADENTRY32>() as u32, ..Default::default() };
        let mut ok = Thread32First(snap, &mut te).is_ok();
        while ok {
            if te.th32OwnerProcessID == pid {
                if let Ok(th) = OpenThread(THREAD_SUSPEND_RESUME, false, te.th32ThreadID) {
                    let _ = ResumeThread(th);
                    let _ = CloseHandle(th);
                }
            }
            ok = Thread32Next(snap, &mut te).is_ok();
        }
        let _ = CloseHandle(snap);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The ids here are the catalogue's, in the same order.
    #[test]
    fn intents_match_catalog() {
        let cat = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../training/intents/catalog.py")).unwrap();
        let ids: Vec<&str> = cat
            .lines()
            .filter_map(|l| l.strip_prefix("    \"").and_then(|r| r.split_once("\": (")).map(|(id, _)| id))
            .collect();
        assert_eq!(ids, INTENTS);
        let g = grammar();
        assert!(g.contains("\"gap_behind\"") && g.contains("\"rival|\" name") && !g.contains("\"rival\" |"));
    }

    /// Real run: MDT_LLM_ZIP = llama.cpp CPU zip, MDT_LLM_MODEL = the intent GGUF. Unpacks, starts,
    /// classifies a few questions, stops.
    /// cargo test --lib llm_local -- --ignored --nocapture
    #[test]
    #[ignore]
    fn llm_server_answers() {
        let zip = PathBuf::from(std::env::var("MDT_LLM_ZIP").expect("MDT_LLM_ZIP"));
        let model = PathBuf::from(std::env::var("MDT_LLM_MODEL").expect("MDT_LLM_MODEL"));
        let data = std::env::temp_dir().join("mdt-llm-test");
        let _ = std::fs::remove_dir_all(&data);
        std::fs::create_dir_all(llm_dir(&data).join("bin")).unwrap();
        std::fs::create_dir_all(llm_dir(&data).join("models")).unwrap();
        extract_server(&zip, &llm_dir(&data).join("bin")).unwrap();
        let names: Vec<String> = std::fs::read_dir(llm_dir(&data).join("bin")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert!(names.iter().any(|n| n == SERVER_EXE));
        assert!(!names.iter().any(|n| n == "llama-cli-impl.dll"));
        std::fs::hard_link(&model, model_path(&data)).or_else(|_| std::fs::copy(&model, model_path(&data)).map(|_| ())).unwrap();
        assert!(status_of(&data).installed);

        tls();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let t0 = std::time::Instant::now();
        let endpoint = rt.block_on(ensure(&data, false)).unwrap();
        println!("arranque {:.1} s", t0.elapsed().as_secs_f32());
        let cases = [
            ("oye el de atras me esta pillando", "gap_behind"),
            ("cuanta energia me queda tio", "energy"),
            ("y el ferrari 51 que tal va", "rival|"),
            ("como van las gomas y cuanta energia me queda", "tyre_wear+energy"),
            ("que hora es", "unknown"),
        ];
        let mut ok = 0;
        for (q, want) in cases {
            let r = rt.block_on(classify_at(&endpoint, q)).unwrap();
            println!("{:>4} ms  conf {:.2}  {q} -> {}", r.ms, r.confidence, r.label);
            if r.label.starts_with(want) {
                ok += 1;
            }
        }
        stop();
        assert!(!status_of(&data).running);
        let _ = std::fs::remove_dir_all(&data);
        assert!(ok >= 4, "{ok}/5");
    }
}

#[cfg(all(test, windows))]
mod job_probe {
    /// Manual: starts the voice venv's python tied to this test process and prints its pids;
    /// after the test exits both pythons must be gone.
    #[test]
    #[ignore]
    fn voice_python_dies_with_parent() {
        use std::os::windows::process::CommandExt;
        let py = std::env::var("MDT_PROBE_PY").expect("MDT_PROBE_PY");
        let child = std::process::Command::new(py)
            .args(["-c", "import time; time.sleep(120)"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(0x0800_0000 | 0x0000_0004)
            .spawn()
            .unwrap();
        if std::env::var("MDT_PROBE_NOJOB").is_err() { super::kill_with_app(&child); }
        super::resume_suspended(child.id());
        std::thread::sleep(std::time::Duration::from_secs(3));
        println!("PROBE_PID {}", child.id());
    }
}
