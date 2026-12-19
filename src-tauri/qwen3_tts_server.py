#!/usr/bin/env python3
"""
MDT-HUD voice server (ApexPit)
- ApexPit is the engine: qwentts.cpp (MIT) with Vulkan running Qwen3-TTS 0.6B Base (Apache-2.0)
  quantized to Q6_K, in its own process (tts-server.exe). This server keeps everything around it:
  voice profiles from VocesMDTQwen/<Profile>/ (ref audio + optional ref.txt), the plan per phrase
  (x-vector for short calls, ICL otherwise), silence trim and gain, the RAM/disk WAV cache, shared
  voice packs, and the HTTP API the app uses (/health, /synthesize, /synthesize_stream, ...).
- Needs only numpy + soundfile (no PyTorch).

Measured on an RX 9070 XT against the former PyTorch engine (same voice, 8 phrases):
  VRAM 3.98 GB -> 2.02 GB, 8 phrases 17.4 s -> 5.8 s, first streamed audio ~0.1 s.
"""

import argparse
import hashlib
import io
import json
import os
import socket
import sys
import threading
import time
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

AUDIO_EXTS = (".wav", ".mp3", ".flac", ".ogg", ".m4a")

# The app compares this with the script it ships and restarts an older server after an update.
try:
    SCRIPT_SHA = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()[:16]
except Exception:
    SCRIPT_SHA = ""


def scan_profiles(voices_dir: Path) -> Dict[str, Dict[str, Any]]:
    profiles: Dict[str, Dict[str, Any]] = {}
    if not voices_dir.is_dir():
        return profiles
    for entry in sorted(voices_dir.iterdir(), key=lambda p: p.name.lower()):
        if not entry.is_dir() or entry.name.startswith(".") or entry.name.startswith("__"):
            continue
        if entry.name in ("ApexPit", "bin"):  # engine models and the installer's tools, not voices
            continue
        audio_file: Optional[Path] = None
        # Prefer ref.wav / ref.* first
        for cand in ("ref.wav", "ref.flac", "ref.mp3", "ref.ogg"):
            p = entry / cand
            if p.is_file():
                audio_file = p
                break
        if audio_file is None:
            for f in sorted(entry.iterdir(), key=lambda p: p.name.lower()):
                if f.is_file() and f.suffix.lower() in AUDIO_EXTS:
                    audio_file = f
                    break
        ref_txt_path = entry / "ref.txt"
        ref_text = ""
        if ref_txt_path.is_file():
            try:
                ref_text = ref_txt_path.read_text(encoding="utf-8", errors="ignore").strip()
            except Exception:
                ref_text = ""
        profiles[entry.name] = {
            "name": entry.name,
            "dir": str(entry),
            "audio_path": str(audio_file) if audio_file else "",
            "audio_file": audio_file.name if audio_file else "",
            "ref_text": ref_text,
            "has_audio": audio_file is not None,
            "has_transcript": bool(ref_text),
        }
    return profiles


# ----- ApexPit ------------------------------------------------------------------------------------
# The voice engine: qwentts.cpp (MIT, github.com/ServeurpersoCom/qwentts.cpp, ggml) built with Vulkan,
# running the same Qwen3-TTS 0.6B Base weights quantized to Q6_K (codec Q8_0). Measured on an
# RX 9070 XT against the PyTorch path: half the VRAM (2.0 GB vs 4.0 GB), ~3x faster, no PyTorch.
# Q5/Q4 talkers never emit end-of-speech: Q6_K is the smallest that works.
# Files: the programs ship with the app (ApexPit/bin: tts-server.exe, qwen-codec.exe, ggml DLLs; the
# app passes --apexpit-bin) and the installer downloads the models to <voices>/ApexPit/models.
APEXPIT_PORT_OFFSET = 10
APEXPIT_CODEC_CHUNK_S = "2"  # codec decode pieces for whole phrases: small buffers, same audio


class ApexPitBackend:
    def __init__(self, bin_dir: Path, talker: Path, codec: Path, port: int, log_path: Path):
        self.bin_dir = bin_dir
        self.talker = talker
        self.codec = codec
        self.port = port
        self.log_path = log_path
        self.proc: Optional[Any] = None
        self.gpu_name = ""
        self.quant = talker.stem.rsplit("-", 1)[-1]
        self.registered = 0  # voices get ASCII ids (v01i / v01x): profile names may have accents

    @staticmethod
    def _exe_in(bin_dir: Path, name: str) -> Path:
        return bin_dir / (name + (".exe" if os.name == "nt" else ""))

    def _exe(self, name: str) -> Path:
        return self._exe_in(self.bin_dir, name)

    @classmethod
    def find(cls, voices_dir: Path, port: int, bin_dir: Optional[Path] = None) -> Optional["ApexPitBackend"]:
        bin_dir = bin_dir or voices_dir / "ApexPit" / "bin"
        if not cls._exe_in(bin_dir, "tts-server").is_file() or not cls._exe_in(bin_dir, "qwen-codec").is_file():
            return None
        models = voices_dir / "ApexPit" / "models"

        def pick(pattern: str, order: List[str]) -> Optional[Path]:
            found = sorted(models.glob(pattern)) if models.is_dir() else []
            for q in order:
                for f in found:
                    if f.stem.endswith(q):
                        return f
            return found[0] if found else None

        talker = pick("qwen-talker-0.6b-base-*.gguf", ["Q6_K", "Q8_0", "BF16"])
        codec = pick("qwen-tokenizer-12hz-*.gguf", ["Q8_0", "BF16"])
        if talker is None or codec is None:
            return None
        return cls(bin_dir, talker, codec, port + APEXPIT_PORT_OFFSET, voices_dir / "apexpit_server.log")

    # -- process ----------------------------------------------------------------------------------
    def _no_window(self) -> Dict[str, Any]:
        return {"creationflags": 0x0800_0000} if os.name == "nt" else {}

    def start(self, timeout_s: float = 120.0) -> None:
        import subprocess

        self.stop()
        self.port = self._free_port(self.port)
        log = open(self.log_path, "w", encoding="utf-8", errors="replace")
        self.proc = subprocess.Popen(
            [
                str(self._exe("tts-server")),
                "--model", str(self.talker),
                "--codec", str(self.codec),
                "--host", "127.0.0.1",
                "--port", str(self.port),
                "--lang", "Spanish",
                "--codec-chunk-dur", APEXPIT_CODEC_CHUNK_S,
            ],
            cwd=str(self.bin_dir),
            stdout=log,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            **self._no_window(),
        )
        log.close()
        deadline = time.time() + timeout_s
        while time.time() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError(f"ApexPit se cerró al arrancar (código {self.proc.returncode}). Mira {self.log_path.name}.")
            try:
                self._request("GET", "/v1/models", None, timeout=2)
                break
            except Exception:
                time.sleep(0.4)
        else:
            raise RuntimeError("ApexPit no respondió a tiempo.")
        try:
            for line in self.log_path.read_text(encoding="utf-8", errors="replace").splitlines():
                if "ggml_vulkan: 0 = " in line or "ggml_cuda" in line and "Device 0:" in line:
                    self.gpu_name = line.split("=", 1)[-1].split("|")[0].strip() if "=" in line else line.strip()
                    break
        except Exception:
            pass

    @staticmethod
    def _free_port(first: int) -> int:
        """The first port from `first` nobody listens on (an ApexPit left by a crash keeps its own)."""
        for port in range(first, first + 40):
            probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            try:
                probe.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
            finally:
                probe.close()
        return first

    def stop(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            try:
                self.proc.terminate()
                self.proc.wait(timeout=5)
            except Exception:
                try:
                    self.proc.kill()
                except Exception:
                    pass
        self.proc = None

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def _request(self, method: str, path: str, body: Optional[Dict[str, Any]], timeout: float = 120.0):
        import http.client

        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"} if data is not None else {}
        conn.request(method, path, body=data, headers=headers)
        resp = conn.getresponse()
        if resp.status >= 400:
            msg = resp.read().decode("utf-8", errors="replace")[:240]
            conn.close()
            raise RuntimeError(f"ApexPit HTTP {resp.status}: {msg}")
        return conn, resp

    # -- voices -----------------------------------------------------------------------------------
    def prepare_voice(self, name: str, info: Dict[str, Any]) -> Tuple[Optional[str], str]:
        """Registers a profile, extracting its reference once (on the CPU, cached next to it).
        Returns (ICL voice id or None without transcript, x-vector voice id)."""
        import base64
        import subprocess

        src = Path(info["audio_path"])
        work = Path(info["dir"]) / ".apexpit"
        work.mkdir(parents=True, exist_ok=True)
        st = src.stat()
        sig = f"{src.name}|{st.st_mtime_ns}|{st.st_size}|{self.codec.name}|{self.talker.name}"
        ref_wav, spk, rvq, sig_file = work / "ref.wav", work / "ref.spk", work / "ref.rvq", work / "sig.txt"
        fresh = spk.is_file() and rvq.is_file() and sig_file.is_file() and sig_file.read_text(encoding="utf-8") == sig
        if not fresh:
            import soundfile as sf  # type: ignore

            try:
                data, sr = sf.read(str(src), dtype="float32", always_2d=False)
            except Exception:
                import librosa  # type: ignore  # formats libsndfile cannot read (m4a)

                data, sr = librosa.load(str(src), sr=24000, mono=True)
            sf.write(str(ref_wav), data, sr, subtype="PCM_16")  # qwen-codec resamples and downmixes
            out = subprocess.run(
                [str(self._exe("qwen-codec")), "--model", str(self.codec), "--talker", str(self.talker),
                 "--device", "CPU", "-i", str(ref_wav)],
                cwd=str(self.bin_dir), capture_output=True, text=True, timeout=300, **self._no_window(),
            )
            if out.returncode != 0 or not spk.is_file() or not rvq.is_file():
                raise RuntimeError(f"no se pudo preparar la voz: {(out.stderr or out.stdout)[-240:]}")
            sig_file.write_text(sig, encoding="utf-8")
            try:
                ref_wav.unlink()
            except Exception:
                pass
        spk_b64 = base64.b64encode(spk.read_bytes()).decode("ascii")
        rvq_b64 = base64.b64encode(rvq.read_bytes()).decode("ascii")
        self.registered += 1
        base_id = f"v{self.registered:02d}"
        x_id = base_id + "x"
        conn, resp = self._request("POST", "/v1/audio/voices", {"name": x_id, "ref_text": "", "spk_b64": spk_b64, "rvq_b64": rvq_b64})
        resp.read()
        conn.close()
        icl_id = None
        if info.get("has_transcript"):
            icl_id = base_id + "i"
            conn, resp = self._request(
                "POST", "/v1/audio/voices", {"name": icl_id, "ref_text": info["ref_text"], "spk_b64": spk_b64, "rvq_b64": rvq_b64}
            )
            resp.read()
            conn.close()
        return icl_id, x_id

    # -- synthesis --------------------------------------------------------------------------------
    @staticmethod
    def _speech_body(text: str, voice: str, language: str, max_new: int, fmt: str) -> Dict[str, Any]:
        return {
            "input": text,
            "voice": voice,
            "language": language or "Spanish",
            "response_format": fmt,
            "max_new_tokens": int(max(16, max_new)),
            "top_p": 0.85,
            "repetition_penalty": 1.08,
        }

    def generate(self, text: str, voice: str, language: str, max_new: int):
        import numpy as np  # type: ignore
        import soundfile as sf  # type: ignore

        conn, resp = self._request("POST", "/v1/audio/speech", self._speech_body(text, voice, language, max_new, "wav"))
        try:
            data = resp.read()
        finally:
            conn.close()
        arr, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=False)
        return np.asarray(arr, dtype=np.float32).reshape(-1), int(sr)

    def stream(self, text: str, voice: str, language: str, max_new: int):
        """Yields (float32 samples, 24000, None) as the engine produces PCM s16le."""
        import numpy as np  # type: ignore

        conn, resp = self._request("POST", "/v1/audio/speech", self._speech_body(text, voice, language, max_new, "pcm"))
        carry = b""
        try:
            while True:
                piece = resp.read1(8192) if hasattr(resp, "read1") else resp.read(8192)
                if not piece:
                    break
                buf = carry + piece
                cut = len(buf) - (len(buf) % 2)
                carry = buf[cut:]
                if cut:
                    yield np.frombuffer(buf[:cut], dtype="<i2").astype(np.float32) / 32768.0, 24000, None
        finally:
            conn.close()


class Qwen3TtsEngine:
    def __init__(self, voices_dir: Path, model_id: str):
        self.voices_dir = voices_dir
        self.model_id = model_id

        self.ready = False
        self.loading = True
        self.error = ""
        self.backend = "initializing"
        self.device_str = "apexpit"
        self.gpu_name = ""
        self.dtype_str = ""
        self.engine_name = "ApexPit"
        self.profiles: Dict[str, Dict[str, Any]] = {}
        self.prompt_cache: Dict[str, Any] = {}
        self.xvec_prompt_cache: Dict[str, Any] = {}
        self.wav_cache: "OrderedDict[Tuple[str, str, str], bytes]" = OrderedDict()
        self.wav_cache_max = 192
        self.stream_gain: Dict[str, float] = {}  # per profile, learned from finished streamed phrases
        self.infer_lock = threading.Lock()
        self.live_waiters = 0
        self.stop_event = threading.Event()
        self.apex: Optional[ApexPitBackend] = None
        self.port = 18421  # set by main(); ApexPit listens next to it
        self.apexpit_bin: Optional[Path] = None  # set by main() from --apexpit-bin

    def _disk_cache_path(self, prof_key: str, language: str, clean_text: str) -> Optional[Path]:
        info = self.profiles.get(prof_key)
        if not info:
            return None
        prof_dir = Path(info["dir"])
        cache_dir = prof_dir / ".cache"
        cache_dir.mkdir(parents=True, exist_ok=True)
        audio_mtime = 0
        try:
            if info["audio_path"]:
                audio_mtime = int(Path(info["audio_path"]).stat().st_mtime)
        except Exception:
            pass
        sig = f"{self.model_id}|{prof_key}|{audio_mtime}|{info['has_transcript']}|{language}|{clean_text}"
        digest = hashlib.sha1(sig.encode("utf-8")).hexdigest()[:20]
        return cache_dir / f"{digest}.wav"

    def load(self):
        self.loading = True
        self.error = ""
        if not self._load_apexpit():
            self.ready = False
            self.loading = False

    def _load_apexpit(self) -> bool:
        """Starts ApexPit and prepares the voices; False (with self.error) when it cannot."""
        apex = ApexPitBackend.find(self.voices_dir, self.port, self.apexpit_bin)
        if apex is None:
            self.error = "ApexPit no está instalado: pulsa «Instalar ApexPit» en Ajustes."
            print(f"[ApexPit] {self.error}", flush=True)
            return False
        try:
            t0 = time.perf_counter()
            print(f"[ApexPit] Arrancando ApexPit ({apex.talker.name} + {apex.codec.name})...", flush=True)
            apex.start()
            self.apex = apex
            self.engine_name = "ApexPit"
            self.gpu_name = apex.gpu_name
            self.backend = "ApexPit · Vulkan"
            self.dtype_str = apex.quant
            self.device_str = "apexpit"
            print(f"[ApexPit] ApexPit listo en {time.perf_counter() - t0:.2f}s ({apex.gpu_name or 'GPU'}).", flush=True)
            self.reload_profiles()
            if self.prompt_cache:
                first_prof = next(iter(self.prompt_cache.keys()))
                for warm_text in ("Radio check.", "Radio check, te recibo alto y claro."):
                    try:
                        self.synthesize(warm_text, first_prof, "Spanish", use_cache=False, _allow_loading=True)
                    except Exception as warm_err:
                        print(f"[ApexPit] Aviso en warmup: {warm_err}", flush=True)
            self.ready = True
            self.loading = False
            print("[ApexPit] Servidor listo (ApexPit).", flush=True)
            return True
        except Exception as e:
            self.error = f"ApexPit no pudo arrancar: {e}"
            print(f"[ApexPit] {self.error}", file=sys.stderr, flush=True)
            apex.stop()
            self.apex = None
            return False

    def shutdown(self) -> None:
        self.stop_event.set()
        if self.apex is not None:
            self.apex.stop()

    # ----- shareable cache --------------------------------------------------------------------
    # A voice pack can carry the phrases already generated with that voice, so whoever imports it
    # plays them from cache at once instead of generating them. They travel as Ogg/Opus (about a
    # tenth of the WAV size) together with their text, and the importer files each one under its
    # own cache key: the key includes the ref audio's modification time, which differs per PC.

    def export_cache(self, profile: str, language: str, texts: List[str]) -> Dict[str, Any]:
        import base64

        import soundfile as sf  # type: ignore

        prof_key = self._resolve_profile(profile)
        items: List[Dict[str, str]] = []
        missing = 0
        for text in dict.fromkeys(t.strip() for t in texts if t and t.strip()):
            wav_bytes = self._cached_wav(prof_key, language, text)
            if wav_bytes is None:
                missing += 1
                continue
            try:
                data, sr = sf.read(io.BytesIO(wav_bytes), dtype="float32")
                out = io.BytesIO()
                sf.write(out, data, sr, format="OGG", subtype="OPUS")
                items.append({"text": text, "ogg": base64.b64encode(out.getvalue()).decode("ascii")})
            except Exception as e:
                print(f"[ApexPit] No se pudo exportar '{text}': {e}", file=sys.stderr, flush=True)
                missing += 1
        return {"format": "mdt-qwen-cache-v1", "model": self.model_id, "language": language, "items": items, "missing": missing}

    def _ingest_cache_packs(self) -> None:
        """Files `<profile>/cache_pack.json` (written when a voice pack is imported) into the disk cache."""
        import base64

        import soundfile as sf  # type: ignore

        for prof_key, info in self.profiles.items():
            pack_path = Path(info["dir"]) / "cache_pack.json"
            if not pack_path.is_file() or not info["has_audio"]:
                continue
            added = 0
            try:
                pack = json.loads(pack_path.read_text(encoding="utf-8"))
                if pack.get("model", self.model_id) != self.model_id:
                    raise ValueError(f"caché generada con otro modelo ({pack.get('model')})")
                language = str(pack.get("language") or "Spanish")
                for item in pack.get("items", []):
                    text = str(item.get("text", "")).strip()
                    if not text:
                        continue
                    disk_path = self._disk_cache_path(prof_key, language, text)
                    if disk_path is None or disk_path.is_file():
                        continue
                    data, sr = sf.read(io.BytesIO(base64.b64decode(item["ogg"])), dtype="float32")
                    out = io.BytesIO()
                    sf.write(out, data, sr, format="WAV", subtype="PCM_16")
                    disk_path.write_bytes(out.getvalue())
                    added += 1
                print(f"[ApexPit] Perfil '{prof_key}': {added} frases importadas a la caché.", flush=True)
            except Exception as e:
                print(f"[ApexPit] Caché importada de '{prof_key}' no válida: {e}", file=sys.stderr, flush=True)
            try:
                pack_path.unlink()
            except Exception:
                pass

        # Imported packs now land as audio files in `<profile>/frases/` (index.json: text -> file),
        # which the app also plays without this server. File the ones not cached yet.
        for prof_key, info in self.profiles.items():
            index_path = Path(info["dir"]) / "frases" / "index.json"
            if not index_path.is_file() or not info["has_audio"]:
                continue
            added = 0
            try:
                index = json.loads(index_path.read_text(encoding="utf-8"))
                for text, fname in index.items():
                    text = str(text).strip()
                    src = index_path.parent / str(fname)
                    if not text or "/" in str(fname) or "\\" in str(fname) or not src.is_file():
                        continue
                    disk_path = self._disk_cache_path(prof_key, "Spanish", text)
                    if disk_path is None or disk_path.is_file():
                        continue
                    data, sr = sf.read(str(src), dtype="float32")
                    out = io.BytesIO()
                    sf.write(out, data, sr, format="WAV", subtype="PCM_16")
                    disk_path.write_bytes(out.getvalue())
                    added += 1
                if added:
                    print(f"[ApexPit] Perfil '{prof_key}': {added} frases importadas a la caché.", flush=True)
            except Exception as e:
                print(f"[ApexPit] Frases importadas de '{prof_key}' no válidas: {e}", file=sys.stderr, flush=True)

    def reload_profiles(self) -> List[str]:
        self.profiles = scan_profiles(self.voices_dir)
        self._ingest_cache_packs()
        new_cache: Dict[str, Any] = {}
        new_xvec_cache: Dict[str, Any] = {}
        old_cache = getattr(self, "prompt_cache", {}) or {}
        old_xvec = getattr(self, "xvec_prompt_cache", {}) or {}
        old_sigs = getattr(self, "_profile_sigs", {}) or {}
        new_sigs: Dict[str, Any] = {}
        if self.apex is not None:
            with self.infer_lock:
                for name, info in self.profiles.items():
                    if not info["has_audio"]:
                        continue
                    try:
                        sig = (Path(info["audio_path"]).stat().st_mtime, info["ref_text"])
                    except OSError:
                        sig = None
                    new_sigs[name] = sig
                    if sig is not None and old_sigs.get(name) == sig and name in old_cache:
                        new_cache[name] = old_cache[name]
                        new_xvec_cache[name] = old_xvec[name]
                        continue
                    try:
                        t0 = time.perf_counter()
                        icl_id, x_id = self.apex.prepare_voice(name, info)
                        new_xvec_cache[name] = x_id
                        new_cache[name] = icl_id or x_id
                        print(
                            f"[ApexPit] Perfil '{name}' listo en ApexPit "
                            f"({'audio+texto + x-vector' if icl_id else 'x-vector solo audio'}, {time.perf_counter() - t0:.1f}s).",
                            flush=True,
                        )
                    except Exception as e:
                        print(f"[ApexPit] No se pudo preparar '{name}': {e}", file=sys.stderr, flush=True)
                        if name in old_cache:
                            new_cache[name] = old_cache[name]
                            new_xvec_cache[name] = old_xvec.get(name, old_cache[name])
                            new_sigs[name] = old_sigs.get(name)
        self.prompt_cache = new_cache
        self.xvec_prompt_cache = new_xvec_cache
        self._profile_sigs = new_sigs
        self.wav_cache.clear()
        return list(self.prompt_cache.keys())

    def _resolve_profile(self, profile: str) -> str:
        """Exact name, else case-insensitive, else the first preloaded profile."""
        prof_key = profile.strip()
        if prof_key in self.prompt_cache:
            return prof_key
        lower_map = {k.lower(): k for k in self.prompt_cache.keys()}
        if prof_key.lower() in lower_map:
            return lower_map[prof_key.lower()]
        if self.prompt_cache:
            return next(iter(self.prompt_cache.keys()))
        raise RuntimeError("No hay ningún perfil con audio de referencia (ref.wav) precargado en VocesMDTQwen.")

    def _plan(self, clean_text: str, prof_key: str) -> Tuple[str, bool, Any, int]:
        """(text as sent to the model, x-vector prompt?, prompt, token budget)."""
        # Ensure terminal punctuation so Qwen3 emits EOS cleanly on short 1-4 word calls
        tts_text = clean_text
        if tts_text[-1] not in ".!?…":
            tts_text = tts_text + "."
        word_count = len(tts_text.split())
        # Short 1-4 word phrases ("Libre.", "Bandera amarilla.") are much faster & more reliable with x-vector prompt
        use_xvec = word_count <= 4 and prof_key in self.xvec_prompt_cache
        prompt = self.xvec_prompt_cache[prof_key] if use_xvec else self.prompt_cache[prof_key]
        # Tight token budget (~12 Hz audio codec) so short phrases never stall for 19s!
        if word_count <= 3:
            est_tokens = 36
        elif word_count <= 6:
            est_tokens = 56
        else:
            # Cap only against runaway generation: ~22 s of audio. Longer replies are split by the app.
            est_tokens = max(60, min(260, word_count * 7 + 16))
        return tts_text, use_xvec, prompt, est_tokens

    def _cached_wav(self, prof_key: str, language: str, clean_text: str) -> Optional[bytes]:
        cache_key = (prof_key, language, clean_text)
        if cache_key in self.wav_cache:
            self.wav_cache.move_to_end(cache_key)
            return self.wav_cache[cache_key]
        disk_path = self._disk_cache_path(prof_key, language, clean_text)
        if disk_path is not None and disk_path.is_file():
            try:
                wav_bytes = disk_path.read_bytes()
                if len(wav_bytes) > 64:
                    self._remember(cache_key, wav_bytes)
                    return wav_bytes
            except Exception:
                pass
        return None

    def _remember(self, cache_key: Tuple[str, str, str], wav_bytes: bytes) -> None:
        self.wav_cache[cache_key] = wav_bytes
        if len(self.wav_cache) > self.wav_cache_max:
            self.wav_cache.popitem(last=False)

    # ----- synthesis -------------------------------------------------------------------------
    # synthesize_stream yields (sample_rate, PCM s16le mono bytes) pieces as ApexPit produces them, so
    # playback starts after the first piece; cached phrases come as one piece through the same path.
    def synthesize_stream(self, text: str, profile: str, language: str = "Spanish"):
        if not self.ready or self.apex is None:
            raise RuntimeError(self.error or "ApexPit aún se está cargando.")
        clean_text = text.strip()
        if not clean_text:
            raise ValueError("Texto vacío.")
        prof_key = self._resolve_profile(profile)
        cached = self._cached_wav(prof_key, language, clean_text)
        if cached is not None:
            return self._wav_pieces(cached)
        return self._stream_generate(clean_text, prof_key, language)

    @staticmethod
    def _wav_pieces(wav_bytes: bytes):
        import numpy as np  # type: ignore
        import soundfile as sf  # type: ignore

        data, sr = sf.read(io.BytesIO(wav_bytes), dtype="int16")
        if data.ndim > 1:
            data = data[:, 0]
        yield sr, np.ascontiguousarray(data).astype("<i2").tobytes()

    def _stream_generate(self, clean_text: str, prof_key: str, language: str):
        import numpy as np  # type: ignore
        import soundfile as sf  # type: ignore

        tts_text, use_xvec, prompt, est_tokens = self._plan(clean_text, prof_key)
        cache_key = (prof_key, language, clean_text)
        silence = 0.012  # same threshold as the non-streaming trim
        self.live_waiters += 1
        try:
            with self.infer_lock:
                # Another request may have produced it while we waited for the lock.
                cached = self._cached_wav(prof_key, language, clean_text)
                if cached is not None:
                    yield from self._wav_pieces(cached)
                    return

                t0 = time.perf_counter()
                first_ms = None
                sr_out = 24000
                gain = self.stream_gain.get(prof_key)
                raw_peak = 0.0
                started = False
                held = np.zeros(0, dtype=np.float32)  # pre-speech window, then the trailing quiet tail
                sent: List[Any] = []

                def emit(samples):
                    y = samples * gain
                    # Soft knee above 0.9 instead of hard clipping: the gain is fixed from the first
                    # chunk, and a later syllable may be louder.
                    over = np.abs(y) > 0.9
                    if over.any():
                        y[over] = np.sign(y[over]) * (0.9 + 0.09 * np.tanh((np.abs(y[over]) - 0.9) / 0.09))
                    sent.append(y)
                    return (y * 32767.0).astype("<i2").tobytes()

                pieces = self.apex.stream(tts_text, prompt, language, est_tokens)
                try:
                    for chunk, sr, _timing in pieces:
                        sr_out = sr
                        a = np.asarray(chunk, dtype=np.float32).reshape(-1)
                        if a.size == 0:
                            continue
                        raw_peak = max(raw_peak, float(np.max(np.abs(a))))
                        pad = int(sr * 0.08)
                        buf = np.concatenate([held, a])
                        loud = np.where(np.abs(buf) > silence)[0]
                        if not started:
                            if loud.size == 0:
                                held = buf[-pad:]  # keep 80 ms of lead-in, drop the rest
                                continue
                            started = True
                            buf = buf[max(0, int(loud[0]) - pad):]
                            loud = np.where(np.abs(buf) > silence)[0]
                            if gain is None:
                                # First phrase of this voice: guess from the first spoken chunk,
                                # a bit conservatively (the soft knee catches the rest).
                                p = float(np.max(np.abs(buf)))
                                gain = min(2.5, 0.6 / p) if p < 0.6 else 1.0
                        # Hold back the quiet tail: it is only sent if more speech follows.
                        cut = int(loud[-1]) + 1 if loud.size else 0
                        out, held = buf[:cut], buf[cut:]
                        if out.size:
                            if first_ms is None:
                                first_ms = (time.perf_counter() - t0) * 1000.0
                            yield sr, emit(out)
                    if started and held.size:
                        yield sr_out, emit(held[: int(sr_out * 0.08)])
                finally:
                    close = getattr(pieces, "close", None)
                    if close is not None:
                        close()

                if not sent:
                    raise RuntimeError(f"ApexPit generó audio vacío para: '{tts_text}'")

                # Next phrases of this voice use the gain the whole-phrase normalisation would pick.
                target = min(3.0, 0.78 / raw_peak) if 0.01 < raw_peak < 0.65 else 1.0
                prev = self.stream_gain.get(prof_key)
                self.stream_gain[prof_key] = target if prev is None else prev * 0.6 + target * 0.4

                full = np.concatenate(sent)
                buf_io = io.BytesIO()
                sf.write(buf_io, full, sr_out, format="WAV", subtype="PCM_16")
                wav_bytes = buf_io.getvalue()
                self._remember(cache_key, wav_bytes)
                disk_path = self._disk_cache_path(prof_key, language, clean_text)
                if disk_path is not None:
                    try:
                        disk_path.write_bytes(wav_bytes)
                    except Exception:
                        pass
                ms = (time.perf_counter() - t0) * 1000.0
                print(
                    f"[ApexPit] '{prof_key}' ({'xvec' if use_xvec else 'icl'}, streaming) '{tts_text}' -> "
                    f"primer audio {first_ms or 0:.0f} ms, total {ms:.0f} ms ({len(full)/sr_out:.2f}s)",
                    flush=True,
                )
        finally:
            self.live_waiters = max(0, self.live_waiters - 1)

    def synthesize(
        self,
        text: str,
        profile: str,
        language: str = "Spanish",
        use_cache: bool = True,
        _allow_loading: bool = False,
        _is_live: bool = True,
    ) -> bytes:
        if (not self.ready and not _allow_loading) or self.apex is None:
            raise RuntimeError(self.error or "ApexPit aún se está cargando.")

        clean_text = text.strip()
        if not clean_text:
            raise ValueError("Texto vacío.")

        prof_key = self._resolve_profile(profile)

        cache_key = (prof_key, language, clean_text)
        if use_cache and cache_key in self.wav_cache:
            self.wav_cache.move_to_end(cache_key)
            return self.wav_cache[cache_key]

        # Check persistent disk cache (instant <2ms even across app/PC restarts!)
        disk_path = self._disk_cache_path(prof_key, language, clean_text) if use_cache else None
        if disk_path is not None and disk_path.is_file():
            try:
                wav_bytes = disk_path.read_bytes()
                if len(wav_bytes) > 64:
                    self.wav_cache[cache_key] = wav_bytes
                    if len(self.wav_cache) > self.wav_cache_max:
                        self.wav_cache.popitem(last=False)
                    return wav_bytes
            except Exception:
                pass

        import numpy as np  # type: ignore
        import soundfile as sf  # type: ignore

        tts_text, use_xvec, prompt, est_tokens = self._plan(clean_text, prof_key)
        t0 = time.perf_counter()

        def _run_gen(active_prompt: Any) -> Tuple[Any, int]:
            return self.apex.generate(tts_text, active_prompt, language, est_tokens)

        if _is_live:
            self.live_waiters += 1
        else:
            # Background pre-caching always lets a live spotter/PTT phrase go first.
            while self.live_waiters > 0 and not self.stop_event.is_set():
                time.sleep(0.05)
        try:
            with self.infer_lock:
                # Re-check RAM & disk cache AFTER acquiring infer_lock so concurrent identical requests NEVER synthesize twice!
                if use_cache and cache_key in self.wav_cache:
                    self.wav_cache.move_to_end(cache_key)
                    return self.wav_cache[cache_key]
                if disk_path is not None and disk_path.is_file():
                    try:
                        wb = disk_path.read_bytes()
                        if len(wb) > 64:
                            self.wav_cache[cache_key] = wb
                            return wb
                    except Exception:
                        pass

                wav_arr, sr = _run_gen(prompt)
                peak = float(np.max(np.abs(wav_arr))) if len(wav_arr) > 0 else 0.0
                # If first attempt produced silence/near-empty audio, retry once with x-vector fallback
                if (peak < 0.015 or len(wav_arr) < int(sr * 0.18)) and prof_key in self.xvec_prompt_cache:
                    print(f"[ApexPit] Audio casi silencioso para '{tts_text}', reintentando con x-vector...", flush=True)
                    wav_arr, sr = _run_gen(self.xvec_prompt_cache[prof_key])
                    peak = float(np.max(np.abs(wav_arr))) if len(wav_arr) > 0 else 0.0
        finally:
            if _is_live:
                self.live_waiters = max(0, self.live_waiters - 1)

        if len(wav_arr) == 0 or peak < 0.01:
            raise RuntimeError(f"ApexPit generó audio vacío para: '{tts_text}'")

        # Trim excessive leading/trailing silence (keep 80ms natural margin) and normalize low gain
        arr = np.asarray(wav_arr, dtype=np.float32)
        active_idx = np.where(np.abs(arr) > max(0.012, peak * 0.04))[0]
        if len(active_idx) > 0:
            pad = int(sr * 0.08)
            start_i = max(0, int(active_idx[0]) - pad)
            end_i = min(len(arr), int(active_idx[-1]) + pad)
            arr = arr[start_i:end_i]
        cur_peak = float(np.max(np.abs(arr))) if len(arr) > 0 else 0.0
        if 0.01 < cur_peak < 0.65:
            arr = np.clip(arr * min(3.0, 0.78 / cur_peak), -0.99, 0.99)

        buf = io.BytesIO()
        sf.write(buf, arr, sr, format="WAV", subtype="PCM_16")
        wav_bytes = buf.getvalue()

        ms = (time.perf_counter() - t0) * 1000.0
        print(
            f"[ApexPit] '{prof_key}' ({'xvec' if use_xvec else 'icl'}, {self.engine_name}{', fondo' if not _is_live else ''}) '{tts_text}' -> {ms:.0f} ms ({len(arr)/sr:.2f}s)",
            flush=True,
        )

        if use_cache:
            self.wav_cache[cache_key] = wav_bytes
            if len(self.wav_cache) > self.wav_cache_max:
                self.wav_cache.popitem(last=False)
            if disk_path is not None:
                try:
                    disk_path.write_bytes(wav_bytes)
                except Exception:
                    pass

        return wav_bytes


def make_handler(engine: Qwen3TtsEngine, server_ref: Dict[str, Any]):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def _send_json(self, code: int, obj: Any):
            data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path.startswith("/health"):
                self._send_json(
                    200,
                    {
                        "status": "ready" if engine.ready else ("loading" if engine.loading else "error"),
                        "ready": engine.ready,
                        "loading": engine.loading,
                        "backend": engine.backend,
                        "engine": engine.engine_name,
                        "device": engine.device_str,
                        "gpu": engine.gpu_name,
                        "dtype": engine.dtype_str,
                        "model": engine.model_id,
                        "cachedPrompts": list(engine.prompt_cache.keys()),
                        "error": engine.error,
                        "scriptSha": SCRIPT_SHA,
                    },
                )
            else:
                self._send_json(404, {"error": "Not found"})

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0") or "0")
            body = self.rfile.read(length) if length > 0 else b"{}"
            try:
                payload = json.loads(body.decode("utf-8")) if body else {}
            except Exception:
                payload = {}

            if self.path.startswith("/export_cache"):
                try:
                    texts = payload.get("texts") or []
                    if not isinstance(texts, list):
                        raise ValueError("'texts' debe ser una lista")
                    result = engine.export_cache(
                        str(payload.get("profile", "")),
                        str(payload.get("language", "Spanish")).strip() or "Spanish",
                        [str(t) for t in texts],
                    )
                    self._send_json(200, result)
                except Exception as e:
                    self._send_json(500, {"error": str(e)})
                return

            if self.path.startswith("/reload"):
                loaded = engine.reload_profiles()
                self._send_json(200, {"ok": True, "cachedPrompts": loaded})
                return

            if self.path.startswith("/shutdown"):
                engine.shutdown()
                self._send_json(200, {"ok": True})
                srv = server_ref.get("server")
                if srv is not None:
                    threading.Thread(target=srv.shutdown, daemon=True).start()
                return

            if self.path.startswith("/synthesize_stream"):
                # Body: raw PCM s16le mono, written as it is generated, ended by closing the
                # connection (HTTP/1.0, no Content-Length). Sample rate in X-Sample-Rate.
                pieces = None
                try:
                    text = str(payload.get("text", "")).strip()
                    profile = str(payload.get("profile", "")).strip()
                    language = str(payload.get("language", "Spanish")).strip() or "Spanish"
                    pieces = engine.synthesize_stream(text, profile, language)
                    sr, first = next(pieces)
                except StopIteration:
                    self._send_json(500, {"error": "Qwen3-TTS no generó audio."})
                    return
                except Exception as e:
                    if pieces is not None:
                        pieces.close()
                    self._send_json(500, {"error": str(e)})
                    return
                try:
                    self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                except OSError:
                    pass
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("X-Audio-Format", "pcm_s16le")
                self.send_header("X-Sample-Rate", str(sr))
                self.send_header("Connection", "close")
                self.end_headers()
                try:
                    self.wfile.write(first)
                    for _sr, data in pieces:
                        self.wfile.write(data)
                except OSError:
                    pass  # client went away (spotter interrupted): stop generating
                except Exception as e:
                    print(f"[ApexPit] Error en streaming: {e}", file=sys.stderr, flush=True)
                finally:
                    pieces.close()
                self.close_connection = True
                return

            if self.path.startswith("/synthesize"):
                try:
                    text = str(payload.get("text", "")).strip()
                    profile = str(payload.get("profile", "")).strip()
                    language = str(payload.get("language", "Spanish")).strip() or "Spanish"
                    background = bool(payload.get("background", False))
                    wav_bytes = engine.synthesize(text, profile, language, _is_live=not background)
                    self.send_response(200)
                    self.send_header("Content-Type", "audio/wav")
                    self.send_header("Content-Length", str(len(wav_bytes)))
                    self.end_headers()
                    self.wfile.write(wav_bytes)
                except Exception as e:
                    self._send_json(500, {"error": str(e)})
                return

            self._send_json(404, {"error": "Not found"})

    return Handler


def main():
    parser = argparse.ArgumentParser(description="MDT-HUD Qwen3-TTS 0.6B Local Server")
    parser.add_argument("--voices-dir", required=True, help="Carpeta VocesMDTQwen con subcarpetas por perfil")
    parser.add_argument("--model", default="Qwen/Qwen3-TTS-12Hz-0.6B-Base")
    # Accepted for compatibility with older app versions; ApexPit picks the GPU itself (Vulkan).
    parser.add_argument("--device", default="auto")
    parser.add_argument("--dtype", default="")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18421)
    parser.add_argument("--apexpit-bin", default="", help="Carpeta con los programas de ApexPit (los trae la app)")
    args = parser.parse_args()

    engine = Qwen3TtsEngine(
        voices_dir=Path(args.voices_dir),
        model_id=args.model,
    )
    engine.port = args.port
    if args.apexpit_bin:
        engine.apexpit_bin = Path(args.apexpit_bin)
    import atexit

    atexit.register(engine.shutdown)

    server_ref: Dict[str, Any] = {}
    httpd = ThreadingHTTPServer((args.host, args.port), make_handler(engine, server_ref))
    server_ref["server"] = httpd

    # Load model in background so /health immediately responds with status="loading"
    threading.Thread(target=engine.load, daemon=True).start()

    print(f"[ApexPit] Escuchando en http://{args.host}:{args.port}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
