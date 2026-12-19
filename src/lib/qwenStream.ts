// Streamed Qwen3-TTS playback: the local server sends PCM while it generates (see
// `stream_qwen3_tts` in commands.rs), so the spotter can start talking after the first
// ~0.3-0.5 s instead of after the whole phrase.

import { Channel, invoke } from "@tauri-apps/api/core";
import { startLeadSeconds, updateGenRate } from "./streamBuffer";

type StreamEvent = { event: "start"; sampleRate: number } | { event: "pcm"; data: string } | { event: "end" };

function decodePcm16(b64: string): Float32Array {
  const bin = atob(b64);
  const n = bin.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (s >= 0x8000) s -= 0x10000;
    out[i] = s / 32768;
  }
  return out;
}

let nextStreamId = 1;
/** No audio after this long: the phrase is given up (server stuck or busy). */
const FIRST_AUDIO_TIMEOUT_MS = 15000;
/** A phrase is never waited for longer than this, even if pieces keep trickling in. */
const WHOLE_PHRASE_TIMEOUT_MS = 45000;

/**
 * How fast the server makes audio while you drive (seconds of audio per second of waiting), learnt
 * from every streamed phrase. With the game on the GPU it is often below 1: playing from the first
 * piece would run out of audio halfway and cut the phrase.
 */
let genRate = 0.9;
/** Spoken Spanish on the radio: about 12 characters per second. */
const CHARS_PER_SECOND = 12;

export function learnedGenRate(): number {
  return genRate;
}

/** One phrase arriving piece by piece. Pieces are kept, so a late listener can replay them. */
export class QwenAudioStream {
  readonly id = nextStreamId++;
  sampleRate = 24000;
  readonly pieces: Float32Array[] = [];
  finished = false;
  /** Resolves with the first audio piece; rejects if the stream fails before any audio. */
  readonly firstAudio: Promise<void>;
  /** Resolves when the whole phrase has arrived; rejects on failure. */
  readonly done: Promise<void>;
  private listeners = new Set<() => void>();
  /** Expected length of the phrase (from its text), to know how much to hold before playing. */
  readonly estSeconds: number;
  private firstAt = 0;
  private lastAt = 0;

  /** Seconds of audio received so far. */
  bufferedSeconds(): number {
    return this.pieces.reduce((a, p) => a + p.length, 0) / this.sampleRate;
  }

  constructor(args: { text: string; profile: string; endpoint: string; language: string }) {
    this.estSeconds = args.text.trim().length / CHARS_PER_SECOND + 0.3;
    let gotFirst!: () => void;
    let failFirst!: (e: unknown) => void;
    this.firstAudio = new Promise<void>((res, rej) => {
      gotFirst = res;
      failFirst = rej;
    });
    let gotEnd!: () => void;
    const ended = new Promise<void>((res) => (gotEnd = res));

    const channel = new Channel<StreamEvent>();
    channel.onmessage = (m) => {
      if (m.event === "start") {
        this.sampleRate = m.sampleRate;
      } else if (m.event === "pcm") {
        const piece = decodePcm16(m.data);
        if (piece.length === 0) return;
        const now = performance.now();
        if (this.pieces.length === 0) this.firstAt = now;
        this.lastAt = now;
        this.pieces.push(piece);
        gotFirst();
        this.notify();
      } else if (m.event === "end") {
        gotEnd();
      }
    };

    // Never wait forever: a stuck server must not leave the radio (and the talk button) hanging.
    const firstTimer = setTimeout(() => {
      if (this.pieces.length === 0) {
        failFirst(new Error("ApexPit no respondió a tiempo."));
        this.cancel();
      }
    }, FIRST_AUDIO_TIMEOUT_MS);
    const wholeTimer = setTimeout(() => this.cancel(), WHOLE_PHRASE_TIMEOUT_MS);
    this.giveUp = () => {
      gotEnd();
      failFirst(new Error("Frase cancelada."));
    };

    this.done = invoke<void>("stream_qwen3_tts", { ...args, streamId: this.id, onEvent: channel })
      // Channel messages may still be in flight when the command returns: wait for "end".
      .then(() => Promise.race([ended, new Promise<void>((r) => setTimeout(r, 3000))]))
      .finally(() => {
        clearTimeout(firstTimer);
        clearTimeout(wholeTimer);
      })
      .then(
        () => {
          this.finished = true;
          if (this.pieces.length === 0) failFirst(new Error("ApexPit no devolvió audio."));
          // Learn the speed from whole phrases: audio after the first piece / time it took to arrive.
          if (!this.cancelled && this.pieces.length > 1) {
            const total = this.bufferedSeconds();
            const after = total - this.pieces[0].length / this.sampleRate;
            const took = (this.lastAt - this.firstAt) / 1000;
            if (total > 1.2 && took > 0.2) genRate = updateGenRate(genRate, after / took);
          }
          this.notify();
        },
        (e) => {
          this.finished = true;
          failFirst(e);
          this.notify();
          throw e;
        },
      );
    this.done.catch(() => {});
    this.firstAudio.catch(() => {});
  }

  private giveUp: () => void = () => {};
  cancelled = false;

  /** Stops generating this phrase (nobody will play it): the server moves on to the next one. */
  cancel() {
    if (this.cancelled || this.finished) return;
    this.cancelled = true;
    this.giveUp();
    void invoke("cancel_qwen3_stream", { streamId: this.id }).catch(() => {});
  }

  /** Called on every new piece and once at the end. Returns the unsubscribe function. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    for (const fn of this.listeners) fn();
  }

  /** The complete phrase as a WAV data URL, for the in-memory replay cache. */
  toWavDataUrl(): string {
    const total = this.pieces.reduce((a, p) => a + p.length, 0);
    const buf = new ArrayBuffer(44 + total * 2);
    const v = new DataView(buf);
    const str = (o: number, s: string) => {
      for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
    };
    str(0, "RIFF");
    v.setUint32(4, 36 + total * 2, true);
    str(8, "WAVE");
    str(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, this.sampleRate, true);
    v.setUint32(28, this.sampleRate * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    str(36, "data");
    v.setUint32(40, total * 2, true);
    let o = 44;
    for (const p of this.pieces) {
      for (let i = 0; i < p.length; i++, o += 2) {
        v.setInt16(o, Math.max(-32768, Math.min(32767, Math.round(p[i] * 32768))), true);
      }
    }
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return `data:audio/wav;base64,${btoa(bin)}`;
  }
}

/**
 * Plays a QwenAudioStream gaplessly into `output`: each piece is scheduled right after the
 * previous one. If generation falls behind playback (GPU busy with the game), the next piece
 * starts as soon as it arrives, leaving a short pause instead of stopping.
 */
export class PcmStreamPlayer {
  private sources = new Set<AudioBufferSourceNode>();
  private unsubscribe: (() => void) | null = null;
  private stopped = false;
  /** Ends the pending play() promise (also when stopped: whoever awaits it must go on). */
  private settle: (() => void) | null = null;

  constructor(
    private ctx: AudioContext,
    private output: AudioNode,
  ) {}

  /** Resolves when the whole phrase has been played, or as soon as stop() is called. */
  play(stream: QwenAudioStream): Promise<void> {
    return new Promise<void>((done) => {
      const resolve = () => {
        this.settle = null;
        done();
      };
      this.settle = resolve;
      let next = this.ctx.currentTime + 0.06;
      let scheduled = 0;
      // Hold the start until enough audio is in (or the phrase is complete): no gaps halfway.
      const lead = startLeadSeconds(stream.estSeconds, genRate);
      let started = false;
      const maybeDone = () => {
        if (!this.stopped && stream.finished && scheduled === stream.pieces.length && this.sources.size === 0) {
          this.unsubscribe?.();
          this.unsubscribe = null;
          resolve();
        }
      };
      const pump = () => {
        if (this.stopped) return;
        if (!started) {
          if (!stream.finished && stream.bufferedSeconds() < lead) return;
          started = true;
          next = this.ctx.currentTime + 0.06;
        }
        while (scheduled < stream.pieces.length) {
          const piece = stream.pieces[scheduled++];
          const buffer = this.ctx.createBuffer(1, piece.length, stream.sampleRate);
          buffer.getChannelData(0).set(piece);
          const src = this.ctx.createBufferSource();
          src.buffer = buffer;
          src.connect(this.output);
          const now = this.ctx.currentTime;
          if (next < now + 0.01) next = now + 0.03; // underrun: resume as soon as possible
          src.start(next);
          next += buffer.duration;
          this.sources.add(src);
          src.onended = () => {
            this.sources.delete(src);
            try {
              src.disconnect();
            } catch {}
            maybeDone();
          };
        }
        maybeDone();
      };
      this.unsubscribe = stream.subscribe(pump);
      pump();
    });
  }

  stop() {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const src of this.sources) {
      src.onended = null;
      try {
        src.stop();
        src.disconnect();
      } catch {}
    }
    this.sources.clear();
    this.settle?.();
  }
}
