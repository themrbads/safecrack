// Owned by workstream: sharing-growth. RGB canvas -> PNG bytes, with no library.
// Each row gets the "Up" filter when it equals the row above (all zeros then, which deflate
// squeezes to almost nothing) and "Sub" otherwise (flat colour runs become zeros). The deflate
// itself is the runtime's native CompressionStream("deflate"), which writes exactly the zlib
// stream PNG's IDAT wants. Only the CRC32 is done in JS, over the small compressed output.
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

function crc32(bytes: Uint8Array, crc = 0xffffffff): number {
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] as number)) & 0xff] as number) ^ (crc >>> 8);
  }
  return crc;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, (crc32(out.subarray(4, 8 + data.length)) ^ 0xffffffff) >>> 0);
  return out;
}

/** The filtered scanlines PNG compresses: one filter byte, then the row. */
export function filterRows(c: Canvas): Uint8Array {
  const rowBytes = c.w * 3;
  const out = new Uint8Array((rowBytes + 1) * c.h);
  const px = c.px;
  for (let y = 0; y < c.h; y++) {
    const src = y * rowBytes;
    const dst = y * (rowBytes + 1);
    let same = y > 0;
    if (same) {
      const prev = src - rowBytes;
      for (let i = 0; i < rowBytes; i++) {
        if (px[src + i] !== px[prev + i]) {
          same = false;
          break;
        }
      }
    }
    if (same) {
      out[dst] = 2; // Up: all zeros
      continue;
    }
    out[dst] = 1; // Sub
    out[dst + 1] = px[src] as number;
    out[dst + 2] = px[src + 1] as number;
    out[dst + 3] = px[src + 2] as number;
    for (let i = 3; i < rowBytes; i++) {
      out[dst + 1 + i] = ((px[src + i] as number) - (px[src + i - 3] as number)) & 0xff;
    }
  }
  return out;
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function encodePng(c: Canvas): Promise<Uint8Array> {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, c.w);
  dv.setUint32(4, c.h);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour RGB
  const idat = await deflate(filterRows(c));
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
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
