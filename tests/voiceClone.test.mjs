import { register } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

// The lib imports nothing, but keep the same resolver as the other .ts tests.
register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  try { return await next(spec, ctx); } catch (e) {
    if (spec.startsWith(".") && !spec.endsWith(".ts")) return next(spec + ".ts", ctx);
    throw e;
  }
}`),
  import.meta.url,
);

const vc = await import("../src/lib/voiceClone.ts");

const SR = 24000;
/** `speechS` of a 220 Hz tone at `amp` between `leadS` and `tailS` of low noise. */
function take({ leadS = 1, speechS = 12, tailS = 1, amp = 0.5, noise = 0.001 } = {}) {
  const n = Math.round((leadS + speechS + tailS) * SR);
  const out = new Float32Array(n);
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const inSpeech = t >= leadS && t < leadS + speechS;
    out[i] = rnd() * noise + (inSpeech ? amp * Math.sin(2 * Math.PI * 220 * t) : 0);
  }
  return out;
}

test("a clean 12 s take passes; short, silent, quiet, clipped and noisy ones are flagged", () => {
  const ok = vc.analyzeTake(take(), SR);
  assert.deepEqual(ok.blocking, []);
  assert.deepEqual(ok.warnings, []);
  assert.ok(Math.abs(ok.speechS - 12) < 0.2, `voz ${ok.speechS}`);

  assert.match(vc.analyzeTake(take({ speechS: 3 }), SR).blocking[0], /Muy corta/);
  assert.match(vc.analyzeTake(take({ amp: 0 }), SR).blocking[0], /No se oye/);
  assert.match(vc.analyzeTake(take({ speechS: 8 }), SR).warnings.join(), /Algo corta/);
  assert.match(vc.analyzeTake(take({ amp: 0.06 }), SR).warnings.join(), /Volumen bajo/);
  assert.match(vc.analyzeTake(take({ amp: 1.4 }).map((x) => Math.max(-1, Math.min(1, x))), SR).warnings.join(), /Saturada/);
  assert.match(vc.analyzeTake(take({ noise: 0.08 }), SR).warnings.join(), /ruido/);
});

test("silence around the speech is trimmed with a margin, and the peak is normalised", () => {
  const t = take({ leadS: 2, speechS: 5, tailS: 3 });
  const cut = vc.trimSilence(t, SR, 0.15);
  const secs = cut.length / SR;
  assert.ok(secs > 5.2 && secs < 5.45, `recortado a ${secs}`);
  const norm = vc.normalizePeak(cut, 0.89);
  const peak = norm.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  assert.ok(Math.abs(peak - 0.89) < 1e-6);
  assert.equal(vc.takeSegment(t, SR, 1, 4).length, 4 * SR);
});

test("profile names: cleaned like the folder, and checked against the existing voices", () => {
  assert.equal(vc.cleanProfileName("  Ingeniero   Pepe! "), "Ingeniero Pepe");
  assert.equal(vc.cleanProfileName("Cortés_2"), "Cortés_2");
  assert.equal(vc.profileNameProblem("Sara", ["sara", "Antonio"]), "Ya hay una voz con ese nombre.");
  assert.match(vc.profileNameProblem("a", []), /al menos 2/);
  assert.match(vc.profileNameProblem("ApexPit", []), /reservado/);
  assert.equal(vc.profileNameProblem("Mi Ingeniera", ["Sara"]), "");
});

test("reading match ignores accents and punctuation and measures how much was read", () => {
  const script = vc.READING_SCRIPTS[0];
  assert.equal(vc.readingMatch(script, script), 1);
  const heard = "hola soy tu ingeniero de pista vamos a por una buena carrera cuida los neumaticos en las primeras vueltas";
  const m = vc.readingMatch(script, heard);
  assert.ok(m > 0.4 && m < 0.6, `mitad leída: ${m}`);
  assert.equal(vc.readingMatch(script, ""), 0);
});

test("the WAV header matches its content", () => {
  const wav = vc.encodeWav16(new Float32Array([0, 0.5, -0.5, 1]), SR);
  const v = new DataView(wav.buffer);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), "RIFF");
  assert.equal(v.getUint32(24, true), SR);
  assert.equal(v.getUint32(40, true), 8);
  assert.equal(v.getInt16(46, true), 16383);
  assert.equal(v.getInt16(48, true), -16384);
});
