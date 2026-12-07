/**
 * Small animated GIF encoder for the Discord session card (no dependencies, 2026-12-06).
 *
 * - One global 255-colour palette (median cut over samples of every frame) + index 255 transparent.
 * - 4x4 ordered (Bayer) dithering: deterministic per pixel, so static areas stay identical between
 *   frames and smooth gradients do not band.
 * - Delta frames: each frame stores only the bounding box of what changed, and unchanged pixels
 *   inside it are transparent (disposal "do not dispose"), so a mostly static card stays small.
 */

const TRANSPARENT = 255;
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16 - 0.5);

type Box = { lo: number; hi: number; count: number };

/** Median cut over a 15-bit (5:5:5) colour histogram. Returns up to `n` RGB colours. */
function medianCut(hist: Uint32Array, n: number): number[][] {
  const cols: number[] = [];
  for (let c = 0; c < 32768; c++) if (hist[c] > 0) cols.push(c);
  const ch = (c: number, k: number) => (k === 0 ? (c >> 10) & 31 : k === 1 ? (c >> 5) & 31 : c & 31);
  const boxes: Box[] = [{ lo: 0, hi: cols.length, count: cols.reduce((a, c) => a + hist[c], 0) }];
  const range = (b: Box) => {
    let best = 0, bestR = -1;
    for (let k = 0; k < 3; k++) {
      let mn = 31, mx = 0;
      for (let i = b.lo; i < b.hi; i++) {
        const v = ch(cols[i], k);
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      if (mx - mn > bestR) { bestR = mx - mn; best = k; }
    }
    return { k: best, r: bestR };
  };
  while (boxes.length < n) {
    // split the box with the most pixels that can still be split
    let bi = -1, bc = 0;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].hi - boxes[i].lo > 1 && boxes[i].count > bc) { bc = boxes[i].count; bi = i; }
    }
    if (bi < 0) break;
    const b = boxes[bi];
    const { k } = range(b);
    const slice = cols.slice(b.lo, b.hi).sort((x, y) => ch(x, k) - ch(y, k));
    for (let i = 0; i < slice.length; i++) cols[b.lo + i] = slice[i];
    let acc = 0, mid = b.lo;
    for (let i = b.lo; i < b.hi; i++) {
      acc += hist[cols[i]];
      if (acc >= b.count / 2) { mid = Math.min(Math.max(i + 1, b.lo + 1), b.hi - 1); break; }
    }
    const left = { lo: b.lo, hi: mid, count: 0 }, right = { lo: mid, hi: b.hi, count: 0 };
    for (let i = left.lo; i < left.hi; i++) left.count += hist[cols[i]];
    right.count = b.count - left.count;
    boxes.splice(bi, 1, left, right);
  }
  return boxes.map((b) => {
    let r = 0, g = 0, bl = 0, w = 0;
    for (let i = b.lo; i < b.hi; i++) {
      const c = cols[i], h = hist[c];
      r += (((c >> 10) & 31) * 255 / 31) * h;
      g += (((c >> 5) & 31) * 255 / 31) * h;
      bl += ((c & 31) * 255 / 31) * h;
      w += h;
    }
    return [Math.round(r / w), Math.round(g / w), Math.round(bl / w)];
  });
}

class ByteOut {
  buf = new Uint8Array(1 << 20);
  len = 0;
  byte(b: number) {
    if (this.len >= this.buf.length) {
      const nb = new Uint8Array(this.buf.length * 2);
      nb.set(this.buf);
      this.buf = nb;
    }
    this.buf[this.len++] = b;
  }
  bytes(a: ArrayLike<number>) { for (let i = 0; i < a.length; i++) this.byte(a[i]); }
  u16(v: number) { this.byte(v & 255); this.byte((v >> 8) & 255); }
  str(s: string) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
}

/** GIF LZW with 8-bit minimum code size, written in 255-byte sub-blocks. */
function lzw(out: ByteOut, idx: Uint8Array) {
  const minCode = 8, clear = 256, eoi = 257;
  out.byte(minCode);
  const block: number[] = [];
  let cur = 0, nbits = 0;
  let size = minCode + 1;
  let next = eoi + 1;
  let clearFlag = false;
  // Same order as the classic GIF encoders (write the code, then grow the code size), which is
  // what decoders expect.
  const emit = (code: number) => {
    cur |= code << nbits;
    nbits += size;
    while (nbits >= 8) {
      block.push(cur & 255);
      cur >>>= 8;
      nbits -= 8;
      if (block.length === 255) { out.byte(255); out.bytes(block); block.length = 0; }
    }
    if (clearFlag) {
      size = minCode + 1;
      clearFlag = false;
    } else if (size < 12 && next > (1 << size) - 1) {
      size++;
    }
  };
  let dict = new Map<number, number>();
  emit(clear);
  let prefix = idx[0];
  for (let i = 1; i < idx.length; i++) {
    const k = idx[i];
    const key = (prefix << 8) | k;
    const hit = dict.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
    } else {
      dict = new Map();
      next = eoi + 1;
      clearFlag = true;
      emit(clear);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (nbits > 0) block.push(cur & 255);
  if (block.length) { out.byte(block.length); out.bytes(block); }
  out.byte(0);
}

/**
 * Encodes RGBA frames (all the same size) into a looping GIF.
 * @param delayMs per-frame delay (GIF resolution is 10 ms)
 */
export function encodeGif(frames: Uint8ClampedArray[], width: number, height: number, delayMs: number): Uint8Array {
  // 1. Palette from a sample of every frame (every 3rd pixel), 255 colours.
  const hist = new Uint32Array(32768);
  for (const f of frames) {
    for (let p = 0; p < width * height; p += 3) {
      const o = p * 4;
      hist[((f[o] >> 3) << 10) | ((f[o + 1] >> 3) << 5) | (f[o + 2] >> 3)]++;
    }
  }
  const pal = medianCut(hist, 255);
  while (pal.length < 256) pal.push([0, 0, 0]);

  // 2. 15-bit -> palette index lookup (nearest colour).
  const lut = new Uint8Array(32768);
  for (let c = 0; c < 32768; c++) {
    const r = ((c >> 10) & 31) * 255 / 31, g = ((c >> 5) & 31) * 255 / 31, b = (c & 31) * 255 / 31;
    let best = 0, bd = Infinity;
    for (let i = 0; i < 255; i++) {
      const dr = r - pal[i][0], dg = g - pal[i][1], db = b - pal[i][2];
      const d = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
      if (d < bd) { bd = d; best = i; }
    }
    lut[c] = best;
  }

  const index = (f: Uint8ClampedArray) => {
    const out = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x, o = p * 4;
        const d = BAYER4[((y & 3) << 2) | (x & 3)] * 10;
        const r = Math.min(255, Math.max(0, f[o] + d)), g = Math.min(255, Math.max(0, f[o + 1] + d)), b = Math.min(255, Math.max(0, f[o + 2] + d));
        out[p] = lut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
      }
    }
    return out;
  };

  const out = new ByteOut();
  out.str("GIF89a");
  out.u16(width);
  out.u16(height);
  out.byte(0xf7); // global colour table, 8 bits, 256 entries
  out.byte(0);
  out.byte(0);
  for (const c of pal) out.bytes(c);
  // loop forever (NETSCAPE2.0)
  out.bytes([0x21, 0xff, 0x0b]);
  out.str("NETSCAPE2.0");
  out.bytes([0x03, 0x01, 0x00, 0x00, 0x00]);

  const delay = Math.max(2, Math.round(delayMs / 10));
  let prev: Uint8Array | null = null;
  for (const f of frames) {
    const cur = index(f);
    let x0 = 0, y0 = 0, x1 = width - 1, y1 = height - 1;
    let data = cur;
    if (prev) {
      x0 = width; y0 = height; x1 = -1; y1 = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const p = y * width + x;
          if (cur[p] !== prev[p]) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
        }
      }
      if (x1 < 0) { x0 = 0; y0 = 0; x1 = 0; y1 = 0; } // identical frame: 1 transparent pixel
      const w = x1 - x0 + 1, h = y1 - y0 + 1;
      data = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const p = (y0 + y) * width + (x0 + x);
          data[y * w + x] = cur[p] === prev[p] ? TRANSPARENT : cur[p];
        }
      }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    // graphic control: disposal 1 (keep), transparent index 255
    out.bytes([0x21, 0xf9, 0x04, (1 << 2) | (prev ? 1 : 0)]);
    out.u16(delay);
    out.byte(TRANSPARENT);
    out.byte(0);
    out.byte(0x2c);
    out.u16(x0);
    out.u16(y0);
    out.u16(w);
    out.u16(h);
    out.byte(0);
    lzw(out, data);
    prev = cur;
  }
  out.byte(0x3b);
  return out.buf.slice(0, out.len);
}
