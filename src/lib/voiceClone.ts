// Voice cloning assistant (VoiceCloneWizard.svelte): what a take of the driver's voice needs to
// become an ApexPit voice. The pure parts (analysis, trim, names, text match, WAV) are tested in
// tests/voiceClone.test.mjs; the browser parts (microphone, file decoding, resampling) are below.

/** Texts to read aloud: ~15-20 s each, varied sounds, said like a race engineer on the radio. */
export const READING_SCRIPTS: string[] = [
  "Hola, soy tu ingeniero de pista. Vamos a por una buena carrera: cuida los neumáticos en las primeras vueltas, frena un poco antes en la curva tres y avísame si notas el coche inestable. Estamos juntos en esto, ¡a por todas!",
  "Radio check, te recibo alto y claro. El ritmo es bueno, estás dos décimas más rápido que el coche de delante. Box en dos vueltas: cambiamos las cuatro ruedas y echamos combustible para terminar. Mantén la calma y sigue así.",
  "Atención, bandera amarilla en el sector dos, hay un coche parado en la escapatoria. Después tienes pista libre. Las gomas traseras se están calentando demasiado, gestiona la tracción a la salida de las curvas lentas. ¡Buen trabajo!",
];

/** Duration limits of the reference (seconds of speech). ApexPit works best with 8-20 s. */
export const MIN_SPEECH_S = 6;
export const IDEAL_MIN_S = 10;
export const MAX_REF_S = 25;
/** Sample rate of the saved reference (ApexPit's codec runs at 24 kHz). */
export const REF_RATE = 24000;

export interface TakeAnalysis {
  /** Whole take, seconds. */
  durationS: number;
  /** Time with speech in it, seconds. */
  speechS: number;
  /** Highest sample, 0..1. */
  peak: number;
  /** Share of samples at or above full scale (clipping). */
  clipRatio: number;
  /** Background noise and speech level (dBFS, from the quietest and loudest 20 ms frames). */
  noiseDb: number;
  speechDb: number;
  snrDb: number;
  /** Problems that stop the voice from being made, and advice that does not. */
  blocking: string[];
  warnings: string[];
}

const FRAME_S = 0.02;

function frameRms(samples: Float32Array, sr: number): number[] {
  const n = Math.max(1, Math.round(sr * FRAME_S));
  const out: number[] = [];
  for (let i = 0; i + n <= samples.length; i += n) {
    let sum = 0;
    for (let j = i; j < i + n; j++) sum += samples[j] * samples[j];
    out.push(Math.sqrt(sum / n));
  }
  return out;
}

const toDb = (x: number) => 20 * Math.log10(Math.max(x, 1e-6));

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))];
}

/** Level above which a frame counts as speech: well over the noise, never below -45 dBFS. */
function speechThreshold(rms: number[]): number {
  const sorted = [...rms].sort((a, b) => a - b);
  const noise = percentile(sorted, 0.1);
  const loud = percentile(sorted, 0.95);
  return Math.max(noise * 3, loud * 0.08, 0.0056);
}

export function analyzeTake(samples: Float32Array, sr: number): TakeAnalysis {
  const durationS = samples.length / sr;
  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
    if (a >= 0.99) clipped++;
  }
  const rms = frameRms(samples, sr);
  const sorted = [...rms].sort((a, b) => a - b);
  const thr = speechThreshold(rms);
  const speechFrames = rms.filter((r) => r >= thr).length;
  const speechS = speechFrames * FRAME_S;
  const noiseDb = toDb(percentile(sorted, 0.1));
  const speechDb = toDb(percentile(sorted, 0.9));
  const snrDb = speechDb - noiseDb;
  const clipRatio = samples.length ? clipped / samples.length : 0;

  const blocking: string[] = [];
  const warnings: string[] = [];
  if (peak < 0.02 || speechS < 0.5) {
    blocking.push("No se oye la voz: revisa que el micrófono elegido es el correcto.");
  } else if (speechS < MIN_SPEECH_S) {
    blocking.push(`Muy corta: hay ${speechS.toFixed(1)} s de voz y hacen falta al menos ${MIN_SPEECH_S}. Lee el texto entero.`);
  } else if (speechS < IDEAL_MIN_S) {
    warnings.push(`Algo corta (${speechS.toFixed(1)} s de voz): con 10-20 s se parece más.`);
  }
  if (peak >= 0.02 && peak < 0.12) warnings.push("Volumen bajo: acércate al micrófono o sube su nivel en Windows.");
  if (clipRatio > 0.001) warnings.push("Saturada: se oye distorsionada. Aléjate un poco del micrófono o baja su nivel.");
  if (peak >= 0.02 && snrDb < 20) warnings.push("Hay bastante ruido de fondo: busca un sitio más silencioso.");
  return { durationS, speechS, peak, clipRatio, noiseDb, speechDb, snrDb, blocking, warnings };
}

/** Cuts the silence before and after the speech, keeping `padS` of margin. */
export function trimSilence(samples: Float32Array, sr: number, padS = 0.15): Float32Array {
  const rms = frameRms(samples, sr);
  if (rms.length === 0) return samples;
  const thr = speechThreshold(rms);
  const first = rms.findIndex((r) => r >= thr);
  if (first < 0) return samples;
  let last = rms.length - 1;
  while (last > first && rms[last] < thr) last--;
  const n = Math.round(sr * FRAME_S);
  const pad = Math.round(sr * padS);
  const start = Math.max(0, first * n - pad);
  const end = Math.min(samples.length, (last + 1) * n + pad);
  return samples.slice(start, end);
}

/** Scales the take so its highest sample is `target` (never above full scale). */
export function normalizePeak(samples: Float32Array, target = 0.89): Float32Array {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak < 1e-4) return samples;
  const g = target / peak;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * g;
  return out;
}

/** Keeps at most `maxS` seconds starting at `startS`. */
export function takeSegment(samples: Float32Array, sr: number, startS: number, maxS = MAX_REF_S): Float32Array {
  const start = Math.max(0, Math.min(samples.length, Math.round(startS * sr)));
  return samples.slice(start, Math.min(samples.length, start + Math.round(maxS * sr)));
}

/**
 * The profile folder name: what `write_qwen3_voice_bundle` keeps (letters, digits, space, - and _),
 * trimmed and with single spaces.
 */
export function cleanProfileName(name: string): string {
  return Array.from(name)
    .filter((c) => /[\p{L}\p{N} _-]/u.test(c))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/** Why a name cannot be used, or "" when it can. */
export function profileNameProblem(name: string, existing: string[]): string {
  const clean = cleanProfileName(name);
  if (clean.length < 2) return "Escribe un nombre de al menos 2 letras.";
  if (clean.length > 32) return "Máximo 32 caracteres.";
  if (["apexpit", "bin"].includes(clean.toLowerCase())) return "Ese nombre está reservado.";
  if (existing.some((e) => e.toLowerCase() === clean.toLowerCase())) return "Ya hay una voz con ese nombre.";
  return "";
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9ñ\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * How much of `expected` was read in `heard` (0..1): words in the same order (longest common
 * subsequence) over the expected words. Accents, case and punctuation are ignored.
 */
export function readingMatch(expected: string, heard: string): number {
  const a = words(expected);
  const b = words(heard);
  if (a.length === 0) return 0;
  const prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let diag = 0;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j];
      prev[j] = a[i - 1] === b[j - 1] ? diag + 1 : Math.max(prev[j], prev[j - 1]);
      diag = up;
    }
  }
  return prev[b.length] / a.length;
}

/** Mono 16-bit PCM WAV. */
export function encodeWav16(samples: Float32Array, sr: number): Uint8Array<ArrayBuffer> {
  const data = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    data[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const buf = new ArrayBuffer(44 + data.byteLength);
  const v = new DataView(buf);
  const str = (pos: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(pos + i, s.charCodeAt(i));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + data.byteLength, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sr, true);
  v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, data.byteLength, true);
  new Uint8Array(buf, 44).set(new Uint8Array(data.buffer));
  return new Uint8Array(buf);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ----- browser ------------------------------------------------------------------------------------

export interface Take {
  samples: Float32Array;
  sampleRate: number;
}

export interface TakeRecorder {
  /** Seconds recorded so far. */
  elapsed: () => number;
  stop: () => Promise<Take>;
  cancel: () => void;
}

/**
 * Records the microphone at full quality. Unlike the radio (PTT), no echo cancellation, noise
 * suppression or automatic gain: they change the timbre, and the clone copies whatever it hears.
 */
export async function startTakeRecording(deviceId: string, onLevel?: (level: number) => void): Promise<TakeRecorder> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Micrófono no disponible en este entorno.");
  }
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...audio, deviceId: { exact: deviceId } } : audio });
  } catch {
    stream = await navigator.mediaDevices.getUserMedia({ audio });
  }
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctor();
  if (ctx.state === "suspended") await ctx.resume().catch(() => {});
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  const chunks: Float32Array[] = [];
  let count = 0;
  let stopped = false;
  processor.onaudioprocess = (ev) => {
    if (stopped) return;
    const ch = ev.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(ch));
    count += ch.length;
    if (onLevel) {
      let peak = 0;
      for (let i = 0; i < ch.length; i += 2) peak = Math.max(peak, Math.abs(ch[i]));
      onLevel(Math.min(1, peak));
    }
  };
  source.connect(processor);
  processor.connect(mute);
  mute.connect(ctx.destination);
  const sampleRate = ctx.sampleRate;
  const close = async () => {
    stopped = true;
    onLevel?.(0);
    processor.disconnect();
    mute.disconnect();
    source.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    await ctx.close().catch(() => {});
  };
  return {
    elapsed: () => count / sampleRate,
    stop: async () => {
      await close();
      const samples = new Float32Array(count);
      let off = 0;
      for (const c of chunks) {
        samples.set(c, off);
        off += c.length;
      }
      return { samples, sampleRate };
    },
    cancel: () => void close(),
  };
}

/** Decodes an audio file (WAV, MP3, OGG, FLAC, M4A…) to mono. */
export async function decodeAudioFile(data: ArrayBuffer): Promise<Take> {
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctor();
  try {
    const buf = await ctx.decodeAudioData(data);
    const out = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < ch.length; i++) out[i] += ch[i] / buf.numberOfChannels;
    }
    return { samples: out, sampleRate: buf.sampleRate };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** High-quality sample rate conversion (the browser's own resampler). */
export async function resample(samples: Float32Array, from: number, to: number): Promise<Float32Array> {
  if (from === to || samples.length === 0) return samples;
  const length = Math.max(1, Math.round((samples.length * to) / from));
  const off = new OfflineAudioContext(1, length, to);
  const buf = off.createBuffer(1, samples.length, from);
  buf.copyToChannel(new Float32Array(samples), 0);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return new Float32Array(rendered.getChannelData(0));
}

/** A playable URL for a take (revoke it when done). */
export function takeUrl(samples: Float32Array, sr: number): string {
  return URL.createObjectURL(new Blob([encodeWav16(samples, sr)], { type: "audio/wav" }));
}
