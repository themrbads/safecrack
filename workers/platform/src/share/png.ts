// Owned by workstream: sharing-growth. Palette canvas -> PNG bytes, with no library.
//
// Why a hand-written deflate: a general compressor (zlib level 6, or CompressionStream) spends
// ~13 ms searching for matches in an RGB card, over the free plan's 10 ms. A card is mostly flat
// background, and we already know which rows were drawn on (Canvas.dirty), so this encoder:
//   - writes clean rows as "Up" filter + zeros, emitted as a few long matches without looking,
//   - filters drawn rows with "Up" when equal to the row above, else "Sub",
//   - codes runs of a repeated byte as distance-1 matches and everything else as literals,
//     with deflate's fixed Huffman table (no tables to build or send).
// The output is a valid zlib stream; tests inflate it with DecompressionStream to check.
import type { Canvas } from "./raster";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] as number)) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

// Fixed Huffman literal/length codes (RFC 1951 3.2.6), bit-reversed for an LSB-first writer.
const reverse = (code: number, len: number) => {
  let r = 0;
  for (let i = 0; i < len; i++) r |= ((code >> i) & 1) << (len - 1 - i);
  return r;
};
const LIT_CODE = new Uint16Array(288);
const LIT_LEN = new Uint8Array(288);
for (let s = 0; s < 288; s++) {
  const [base, len, first] =
    s < 144 ? [0x30, 8, 0] : s < 256 ? [0x190, 9, 144] : s < 280 ? [0, 7, 256] : [0xc0, 8, 280];
  LIT_LEN[s] = len;
  LIT_CODE[s] = reverse(base + s - first, len);
}
// Match lengths 3..258 -> [symbol, extra bits, extra value].
const LEN_SYM = new Uint16Array(259);
const LEN_EXTRA = new Uint8Array(259);
const LEN_VAL = new Uint8Array(259);
{
  const bases = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
  ];
  const extras = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
  ];
  for (let i = 0; i < bases.length; i++) {
    const end = i + 1 < bases.length ? (bases[i + 1] as number) : 259;
    for (let l = bases[i] as number; l < end && l <= 258; l++) {
      LEN_SYM[l] = 257 + i;
      LEN_EXTRA[l] = extras[i] as number;
      LEN_VAL[l] = l - (bases[i] as number);
    }
  }
  LEN_SYM[258] = 285;
  LEN_EXTRA[258] = 0;
  LEN_VAL[258] = 0;
}

class Bits {
  buf: Uint8Array;
  pos = 0;
  acc = 0;
  n = 0;
  constructor(size: number) {
    this.buf = new Uint8Array(size);
  }
  put(value: number, bits: number) {
    this.acc |= value << this.n;
    this.n += bits;
    while (this.n >= 8) {
      if (this.pos === this.buf.length) this.grow();
      this.buf[this.pos++] = this.acc & 255;
      this.acc >>>= 8;
      this.n -= 8;
    }
  }
  lit(s: number) {
    this.acc |= (LIT_CODE[s] as number) << this.n;
    this.n += LIT_LEN[s] as number;
    if (this.n >= 16) {
      if (this.pos + 2 > this.buf.length) this.grow();
      this.buf[this.pos++] = this.acc & 255;
      this.buf[this.pos++] = (this.acc >>> 8) & 255;
      this.acc >>>= 16;
      this.n -= 16;
    }
  }
  private grow() {
    const bigger = new Uint8Array(this.buf.length * 2);
    bigger.set(this.buf);
    this.buf = bigger;
  }
  /** A match of `len` (3..258) at distance 1 (distance code 0, 5 bits, no extra). */
  run(len: number) {
    this.lit(LEN_SYM[len] as number);
    if (LEN_EXTRA[len]) this.put(LEN_VAL[len] as number, LEN_EXTRA[len] as number);
    this.put(0, 5);
  }
  /** `count` more copies of the byte just written. */
  repeat(count: number) {
    while (count >= 3) {
      const l = count > 258 ? (count - 258 < 3 ? count - 3 : 258) : count;
      this.run(l);
      count -= l;
    }
    // 1 or 2 left: the caller writes them as literals.
    return count;
  }
  bytes(): Uint8Array {
    while (this.n > 0) {
      if (this.pos === this.buf.length) this.grow();
      this.buf[this.pos++] = this.acc & 255;
      this.acc >>>= 8;
      this.n = Math.max(0, this.n - 8);
    }
    return this.buf.subarray(0, this.pos);
  }
}

/** zlib stream (deflate, fixed Huffman) of the PNG scanlines of `c`. */
export function encodeScanlines(c: Canvas): Uint8Array {
  const { w, h, px, dirty } = c;
  const out = new Bits(128 * 1024);
  out.put(0x78, 8);
  out.put(0x01, 8);
  out.put(1, 1); // BFINAL
  out.put(1, 2); // BTYPE 01: fixed Huffman
  // Adler-32 over the uncompressed scanlines, updated as we go.
  let a = 1;
  let b = 0;
  const MOD = 65521;
  const add = (byte: number) => {
    a = (a + byte) % MOD;
    b = (b + a) % MOD;
  };
  const addZeros = (n: number) => {
    b = (b + (((n % MOD) * a) % MOD)) % MOD;
  };
  const row = new Uint8Array(w);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    // A clean row equals the background, so it equals a clean row above it.
    let same = y > 0 && !dirty[y] && !dirty[y - 1];
    if (!same && y > 0) {
      same = true;
      for (let i = 0; i < w; i++) {
        if (px[o + i] !== px[o - w + i]) {
          same = false;
          break;
        }
      }
    }
    if (same) {
      // Filter 2 (Up), then w zeros: one literal zero and distance-1 matches for the rest.
      out.lit(2);
      add(2);
      out.lit(0);
      const left = out.repeat(w - 1);
      for (let i = 0; i < left; i++) out.lit(0);
      add(0);
      addZeros(w - 1);
      continue;
    }
    // Filter 1 (Sub): each byte minus the one to its left.
    out.lit(1);
    add(1);
    row[0] = px[o] as number;
    for (let i = 1; i < w; i++) row[i] = ((px[o + i] as number) - (px[o + i - 1] as number)) & 255;
    let i = 0;
    while (i < w) {
      const v = row[i] as number;
      out.lit(v);
      a += v;
      if (a >= MOD) a -= MOD;
      b += a;
      if (b >= MOD) b -= MOD;
      let j = i + 1;
      while (j < w && row[j] === v) j++;
      const extra = j - i - 1;
      if (extra >= 3) {
        const left = out.repeat(extra);
        for (let k = 0; k < left; k++) out.lit(v);
        if (v === 0) addZeros(extra);
        else for (let k = 0; k < extra; k++) add(v);
        i = j;
      } else {
        i++;
      }
    }
  }
  out.lit(256); // end of block
  const body = out.bytes();
  const z = new Uint8Array(body.length + 4);
  z.set(body);
  new DataView(z.buffer).setUint32(body.length, ((b << 16) | a) >>> 0);
  return z;
}

export function encodePng(c: Canvas): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, c.w);
  dv.setUint32(4, c.h);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // palette
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("PLTE", Uint8Array.from(c.palette)),
    chunk("IDAT", encodeScanlines(c)),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
