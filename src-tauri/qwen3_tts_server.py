#!/usr/bin/env python3
"""
MDT-HUD Persistent Local Qwen3-TTS 0.6B Server
- Optimized for CUDA (NVIDIA), ROCm (AMD Radeon), and FP16 / BF16 inference.
- Uses faster-qwen3-tts (MIT, github.com/andimarafioti/faster-qwen3-tts) when it is
  installed: the talker and code-predictor decode steps run as captured CUDA/HIP graphs.
  Falls back to the plain qwen-tts model if it is missing or fails.
- Preloads all reference voice profiles from VocesMDTQwen/<Profile>/ at startup
  and caches their voice_clone_prompt embeddings in VRAM for lowest latency.
- Includes an in-memory LRU WAV cache for instant (<2ms) replay of repeated spotter calls.

Measured on an RX 9070 XT (Windows ROCm 7.2.1, bf16, GPU otherwise idle):
  qwen-tts as shipped before:            1.9-4.7 s per spotter phrase
  + MIOpen off (codec decode 1.5 s -> 40 ms):  0.9-3.3 s
  + faster-qwen3-tts graphs:             0.45-1.7 s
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

# Speed up AMD MIOpen solver selection on Windows ROCm before importing torch
os.environ.setdefault("MIOPEN_FIND_MODE", "FAST")
os.environ.setdefault("MIOPEN_LOG_LEVEL", "3")

AUDIO_EXTS = (".wav", ".mp3", ".flac", ".ogg", ".m4a")

# Static KV cache length of the graph path. An ICL prompt is ~ref text + 12 frames per
# second of ref.wav (15 s -> 180) + the target text, plus at most 135 generated frames.
FAST_MAX_SEQ_LEN = 1024

# Codec steps per streamed piece: 6 steps = 0.5 s of audio. Smaller pieces start sooner but each
# one costs a codec decode, and under GPU load (game running) the stream must stay ahead of playback.
STREAM_CHUNK_STEPS = 6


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


class Qwen3TtsEngine:
    def __init__(self, voices_dir: Path, model_id: str, device_pref: str, dtype_pref: str):
        self.voices_dir = voices_dir
        self.model_id = model_id
        self.device_pref = device_pref.lower().strip()
        self.dtype_pref = dtype_pref.lower().strip()

        self.ready = False
        self.loading = True
        self.error = ""
        self.backend = "initializing"
        self.device_str = "cpu"
        self.gpu_name = ""
        self.dtype_str = "fp32"

        self.model = None  # qwen_tts.Qwen3TTSModel: voice prompts, and generation when `fast` is None
        self.fast = None  # faster_qwen3_tts.FasterQwen3TTS wrapping the same weights, if available
        self.engine_name = "qwen-tts"
        self.torch = None
        self.dtype = None
        self.profiles: Dict[str, Dict[str, Any]] = {}
        self.prompt_cache: Dict[str, Any] = {}
        self.xvec_prompt_cache: Dict[str, Any] = {}
        self.wav_cache: "OrderedDict[Tuple[str, str, str], bytes]" = OrderedDict()
        self.wav_cache_max = 192
        self.stream_gain: Dict[str, float] = {}  # per profile, learned from finished streamed phrases
        self.infer_lock = threading.Lock()
        self.live_waiters = 0
        self.stop_event = threading.Event()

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

    def _resolve_device_and_dtype(self, torch):
        cuda_ok = torch.cuda.is_available()
        is_rocm = bool(getattr(torch.version, "hip", None))

        if self.device_pref == "cpu" or not cuda_ok:
            device = "cpu"
            backend = "CPU"
            gpu_name = "CPU"
            dtype = torch.float32
            dtype_str = "fp32"
        else:
            device = "cuda:0"
            gpu_name = torch.cuda.get_device_name(0)
            backend = "ROCm (AMD)" if is_rocm else "CUDA (NVIDIA)"
            if self.dtype_pref == "bf16":
                dtype = torch.bfloat16
                dtype_str = "bf16"
            elif self.dtype_pref == "fp32":
                dtype = torch.float32
                dtype_str = "fp32"
            else:
                dtype = torch.float16
                dtype_str = "fp16"

        return device, backend, gpu_name, dtype, dtype_str

    def load(self):
        self.loading = True
        self.error = ""
        try:
            import torch  # type: ignore

            self.torch = torch
            self.device_str, self.backend, self.gpu_name, self.dtype, self.dtype_str = (
                self._resolve_device_and_dtype(torch)
            )

            if self.device_str.startswith("cuda"):
                is_rocm = bool(getattr(torch.version, "hip", None))
                try:
                    if is_rocm:
                        # On Windows ROCm: keep AOTriton SDPA enabled for 2x faster BF16 attention!
                        # MIOpen OFF: the only convolutions are in the speech-codec decoder, and MIOpen
                        # re-runs its solver search for every new length (each phrase has a different
                        # one): 1.2-1.7 s per phrase on an RX 9070 XT. PyTorch's own conv kernels
                        # decode the same audio in 30-60 ms, whatever the length.
                        torch.backends.cudnn.enabled = False
                        torch.backends.cudnn.benchmark = False
                        if self.dtype == torch.float16:
                            # FP16 AOTriton can trigger TDR on RDNA4; keep math_sdp only for FP16
                            if hasattr(torch.backends.cuda, "enable_flash_sdp"):
                                torch.backends.cuda.enable_flash_sdp(False)
                            if hasattr(torch.backends.cuda, "enable_mem_efficient_sdp"):
                                torch.backends.cuda.enable_mem_efficient_sdp(False)
                    else:
                        torch.backends.cuda.matmul.allow_tf32 = True
                        torch.backends.cudnn.allow_tf32 = True
                        # benchmark=True would re-tune the codec convolutions for every new phrase
                        # length (same problem as MIOpen above, smaller): the heuristics are enough.
                        torch.backends.cudnn.benchmark = False
                        torch.set_float32_matmul_precision("high")
                except Exception:
                    pass

            try:
                from qwen_tts import Qwen3TTSModel  # type: ignore
            except ImportError as e:
                raise RuntimeError(
                    "Paquete 'qwen-tts' no instalado en este entorno Python. "
                    "Instala con: pip install -U qwen-tts soundfile"
                ) from e

            print(
                f"[MDT Qwen3-TTS] Cargando {self.model_id} en {self.backend} ({self.gpu_name}) [{self.dtype_str}]...",
                flush=True,
            )
            t0 = time.perf_counter()

            # CUDA/HIP graphs (faster-qwen3-tts): 2-3x faster decode. MDT_QWEN_NO_GRAPHS=1 disables them.
            if self.device_str.startswith("cuda") and os.environ.get("MDT_QWEN_NO_GRAPHS") != "1":
                try:
                    from faster_qwen3_tts import FasterQwen3TTS  # type: ignore

                    self.fast = FasterQwen3TTS.from_pretrained(
                        self.model_id,
                        device=self.device_str,
                        dtype=self.dtype,
                        attn_implementation="sdpa",
                        max_seq_len=FAST_MAX_SEQ_LEN,
                    )
                    self.model = self.fast.model
                    self.engine_name = "faster-qwen3-tts"
                except ImportError:
                    print("[MDT Qwen3-TTS] faster-qwen3-tts no instalado: ruta estándar (más lenta).", flush=True)
                except Exception as fast_err:
                    print(f"[MDT Qwen3-TTS] faster-qwen3-tts no disponible ({fast_err}): ruta estándar.", flush=True)
                    self.fast = None

            if self.model is None:
                # Try SDPA first (fastest on CUDA & modern ROCm), fallback cleanly to eager if needed
                load_kwargs: Dict[str, Any] = {
                    "device_map": self.device_str,
                    "dtype": self.dtype,
                }
                try:
                    self.model = Qwen3TTSModel.from_pretrained(
                        self.model_id,
                        attn_implementation="sdpa",
                        **load_kwargs,
                    )
                except Exception:
                    self.model = Qwen3TTSModel.from_pretrained(
                        self.model_id,
                        **load_kwargs,
                    )

            dt = time.perf_counter() - t0
            print(f"[MDT Qwen3-TTS] Modelo cargado en {dt:.2f}s ({self.engine_name}).", flush=True)

            self.reload_profiles()

            # Warm up GPU kernels BEFORE marking ready=True so incoming UI requests never block behind warmup.
            # With graphs, the first call also captures them. One short (x-vector) and one longer (ICL)
            # phrase, so both prompt paths have run once.
            if self.prompt_cache:
                first_prof = next(iter(self.prompt_cache.keys()))
                print(f"[MDT Qwen3-TTS] Calentando kernels GPU con perfil '{first_prof}'...", flush=True)
                for warm_text in ("Radio check.", "Radio check, te recibo alto y claro."):
                    try:
                        _ = self.synthesize(warm_text, first_prof, "Spanish", use_cache=False, _allow_loading=True)
                    except Exception as warm_err:
                        print(f"[MDT Qwen3-TTS] Aviso en warmup: {warm_err}", flush=True)

            if self.fast is not None:
                self.backend = f"{self.backend} · CUDA Graphs"
            self.ready = True
            self.loading = False
            print("[MDT Qwen3-TTS] Servidor listo para síntesis en baja latencia.", flush=True)
        except Exception as e:
            self.error = str(e)
            self.ready = False
            self.loading = False
            print(f"[MDT Qwen3-TTS] ERROR: {e}", file=sys.stderr, flush=True)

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
                print(f"[MDT Qwen3-TTS] No se pudo exportar '{text}': {e}", file=sys.stderr, flush=True)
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
                print(f"[MDT Qwen3-TTS] Perfil '{prof_key}': {added} frases importadas a la caché.", flush=True)
            except Exception as e:
                print(f"[MDT Qwen3-TTS] Caché importada de '{prof_key}' no válida: {e}", file=sys.stderr, flush=True)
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
                    print(f"[MDT Qwen3-TTS] Perfil '{prof_key}': {added} frases importadas a la caché.", flush=True)
            except Exception as e:
                print(f"[MDT Qwen3-TTS] Frases importadas de '{prof_key}' no válidas: {e}", file=sys.stderr, flush=True)

    def reload_profiles(self) -> List[str]:
        self.profiles = scan_profiles(self.voices_dir)
        self._ingest_cache_packs()
        new_cache: Dict[str, Any] = {}
        new_xvec_cache: Dict[str, Any] = {}
        old_cache = getattr(self, "prompt_cache", {}) or {}
        old_xvec = getattr(self, "xvec_prompt_cache", {}) or {}
        old_sigs = getattr(self, "_profile_sigs", {}) or {}
        new_sigs: Dict[str, Any] = {}
        if self.model is not None:
            with self.infer_lock:
                for name, info in self.profiles.items():
                    if not info["has_audio"]:
                        continue
                    # Same reference audio and text as already loaded: keep it. Rebuilding it after
                    # the CUDA graphs exist can fail, and a failed reload used to leave no voice at all.
                    try:
                        sig = (Path(info["audio_path"]).stat().st_mtime, info["ref_text"])
                    except OSError:
                        sig = None
                    new_sigs[name] = sig
                    if sig is not None and old_sigs.get(name) == sig and name in old_cache:
                        new_cache[name] = old_cache[name]
                        if name in old_xvec:
                            new_xvec_cache[name] = old_xvec[name]
                        continue
                    try:
                        with self.torch.inference_mode():
                            # Always precompute fast x-vector prompt (rock-solid for short 1-4 word calls & fallback)
                            xvec_prompt = self.model.create_voice_clone_prompt(
                                ref_audio=info["audio_path"],
                                x_vector_only_mode=True,
                            )
                            new_xvec_cache[name] = xvec_prompt

                            if info["has_transcript"]:
                                prompt = self.model.create_voice_clone_prompt(
                                    ref_audio=info["audio_path"],
                                    ref_text=info["ref_text"],
                                    x_vector_only_mode=False,
                                )
                            else:
                                prompt = xvec_prompt
                        new_cache[name] = prompt
                        print(
                            f"[MDT Qwen3-TTS] Perfil '{name}' precargado en VRAM "
                            f"({'audio+texto + x-vector' if info['has_transcript'] else 'x-vector solo audio'}).",
                            flush=True,
                        )
                    except Exception as e:
                        print(f"[MDT Qwen3-TTS] No se pudo precargar '{name}': {e}", file=sys.stderr, flush=True)
                        # Keep the voice that was working rather than losing it.
                        if name in old_cache:
                            new_cache[name] = old_cache[name]
                            if name in old_xvec:
                                new_xvec_cache[name] = old_xvec[name]
                            new_sigs[name] = old_sigs.get(name)
                            print(f"[MDT Qwen3-TTS] Se mantiene la versión anterior de '{name}'.", file=sys.stderr, flush=True)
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

    # ----- streaming -------------------------------------------------------------------------
    # Yields (sample_rate, PCM s16le mono bytes) pieces as the audio is generated, so playback can
    # start after the first ~0.5 s of audio instead of after the whole phrase. Only the graph path
    # (faster-qwen3-tts) can stream; otherwise, and for cached phrases, the whole WAV comes as one
    # piece through the same interface.

    def synthesize_stream(self, text: str, profile: str, language: str = "Spanish"):
        if not self.ready or self.model is None:
            raise RuntimeError(self.error or "El modelo Qwen3-TTS aún se está cargando.")
        clean_text = text.strip()
        if not clean_text:
            raise ValueError("Texto vacío.")
        prof_key = self._resolve_profile(profile)
        cached = self._cached_wav(prof_key, language, clean_text)
        if cached is None and self.fast is None:
            cached = self.synthesize(clean_text, prof_key, language)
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

                with self.torch.inference_mode():
                    pieces = self.fast.generate_voice_clone_streaming(
                        text=tts_text,
                        language=language or "Spanish",
                        voice_clone_prompt=prompt,
                        max_new_tokens=est_tokens,
                        do_sample=True,
                        top_p=0.85,
                        repetition_penalty=1.08,
                        chunk_size=STREAM_CHUNK_STEPS,
                    )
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
                    raise RuntimeError(f"Qwen3-TTS generó audio vacío para: '{tts_text}'")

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
                    f"[MDT Qwen3-TTS] '{prof_key}' ({'xvec' if use_xvec else 'icl'}, streaming) '{tts_text}' -> "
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
        if (not self.ready and not _allow_loading) or self.model is None:
            raise RuntimeError(self.error or "El modelo Qwen3-TTS aún se está cargando.")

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
            if self.fast is not None:
                try:
                    wavs, sr_out = self.fast.generate_voice_clone(
                        text=tts_text,
                        language=language or "Spanish",
                        voice_clone_prompt=active_prompt,
                        max_new_tokens=est_tokens,
                        do_sample=True,
                        top_p=0.85,
                        repetition_penalty=1.08,
                    )
                    return wavs[0], sr_out
                except Exception as fast_err:
                    # Same weights underneath: drop the graphs for good and carry on with the plain model.
                    print(f"[MDT Qwen3-TTS] CUDA Graphs fallaron ({fast_err}); ruta estándar a partir de ahora.", flush=True)
                    self.fast = None
                    self.engine_name = "qwen-tts"
                    self.backend = self.backend.replace(" · CUDA Graphs", "")
            gen_kwargs: Dict[str, Any] = {
                "text": tts_text,
                "language": language or "Spanish",
                "voice_clone_prompt": active_prompt,
                "non_streaming_mode": True,
                "max_new_tokens": est_tokens,
                "use_cache": True,
                "do_sample": True,
                "top_p": 0.85,
                "repetition_penalty": 1.08,
            }
            try:
                wavs, sr_out = self.model.generate_voice_clone(
                    subtalker_dosample=False,
                    **gen_kwargs,
                )
            except TypeError:
                gen_kwargs.pop("repetition_penalty", None)
                gen_kwargs.pop("non_streaming_mode", None)
                wavs, sr_out = self.model.generate_voice_clone(**gen_kwargs)
            return wavs[0], sr_out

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

                with self.torch.inference_mode():
                    wav_arr, sr = _run_gen(prompt)
                    peak = float(np.max(np.abs(wav_arr))) if len(wav_arr) > 0 else 0.0
                    # If first attempt produced silence/near-empty audio, retry once with x-vector fallback
                    if (peak < 0.015 or len(wav_arr) < int(sr * 0.18)) and prof_key in self.xvec_prompt_cache:
                        print(f"[MDT Qwen3-TTS] Audio casi silencioso para '{tts_text}', reintentando con x-vector...", flush=True)
                        wav_arr, sr = _run_gen(self.xvec_prompt_cache[prof_key])
                        peak = float(np.max(np.abs(wav_arr))) if len(wav_arr) > 0 else 0.0
        finally:
            if _is_live:
                self.live_waiters = max(0, self.live_waiters - 1)

        if len(wav_arr) == 0 or peak < 0.01:
            raise RuntimeError(f"Qwen3-TTS generó audio vacío para: '{tts_text}'")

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
            f"[MDT Qwen3-TTS] '{prof_key}' ({'xvec' if use_xvec else 'icl'}, {self.engine_name}{', fondo' if not _is_live else ''}) '{tts_text}' -> {ms:.0f} ms ({len(arr)/sr:.2f}s)",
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


class _NullCtx:
    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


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
                engine.stop_event.set()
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
                    print(f"[MDT Qwen3-TTS] Error en streaming: {e}", file=sys.stderr, flush=True)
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
    parser.add_argument("--device", default="auto", choices=["auto", "cuda", "rocm", "cpu"])
    parser.add_argument("--dtype", default="fp16", choices=["fp16", "bf16", "fp32"])
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18421)
    args = parser.parse_args()

    engine = Qwen3TtsEngine(
        voices_dir=Path(args.voices_dir),
        model_id=args.model,
        device_pref=args.device,
        dtype_pref=args.dtype,
    )

    server_ref: Dict[str, Any] = {}
    httpd = ThreadingHTTPServer((args.host, args.port), make_handler(engine, server_ref))
    server_ref["server"] = httpd

    # Load model in background so /health immediately responds with status="loading"
    threading.Thread(target=engine.load, daemon=True).start()

    print(f"[MDT Qwen3-TTS] Escuchando en http://{args.host}:{args.port}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
