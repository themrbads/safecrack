#!/usr/bin/env node
// Generates workers/platform/src/share/card-font.ts: glyph outlines (as SVG path strings) for the
// share-card renderer, plus the brand symbol, wordmark and dark-theme colours. No image goes in git;
// the outlines are text and the Worker rasterizes them (docs/adr/0007-sharing-and-referrals.md).
//
// The fonts are IBM Plex (SIL Open Font License 1.1). Get ASCII-only TrueType subsets (~55 KB in
// total) from Google Fonts; a plain user agent gets TTF instead of WOFF2:
//   TXT='%20!%22%23%24%25%26%27()*%2B%2C-.%2F0123456789%3A%3B%3C%3D%3E%3F%40ABCDEFGHIJKLMNOPQRSTUVWXYZ%5B%5C%5D%5E_%60abcdefghijklmnopqrstuvwxyz%7B%7C%7D~%C2%B7%C3%97'
//   curl -A curl "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@600&text=$TXT"   # -> url(...) of the .ttf
//   curl -A curl "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@500&text=$TXT"
// Then: node scripts/gen-card-font.mjs <sans600.ttf> <mono500.ttf>
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const [sansPath, monoPath] = process.argv.slice(2);
if (!sansPath || !monoPath) {
  console.error("usage: node scripts/gen-card-font.mjs <IBMPlexSans-600.ttf> <IBMPlexMono-500.ttf>");
  process.exit(1);
}

const CHARS = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), "·", "×"];

function parseFont(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u16 = (o) => dv.getUint16(o);
  const i16 = (o) => dv.getInt16(o);
  const u32 = (o) => dv.getUint32(o);
  const tables = {};
  const n = u16(4);
  for (let i = 0; i < n; i++) {
    const r = 12 + i * 16;
    const tag = String.fromCharCode(...buf.subarray(r, r + 4));
    tables[tag] = { off: u32(r + 8), len: u32(r + 12) };
  }
  const head = tables.head.off;
  const unitsPerEm = u16(head + 18);
  const locFormat = i16(head + 50);
  const hhea = tables.hhea.off;
  const ascender = i16(hhea + 4);
  const descender = i16(hhea + 6);
  const numHMetrics = u16(hhea + 34);
  const hmtx = tables.hmtx.off;
  const advance = (g) => u16(hmtx + 4 * Math.min(g, numHMetrics - 1));
  const numGlyphs = u16(tables.maxp.off + 4);
  const loca = (g) =>
    locFormat === 0 ? u16(tables.loca.off + g * 2) * 2 : u32(tables.loca.off + g * 4);

  // cmap: format 4 (BMP) or 12.
  const cmap = tables.cmap.off;
  const map = new Map();
  for (let i = 0; i < u16(cmap + 2); i++) {
    const sub = cmap + u32(cmap + 4 + i * 8 + 4);
    const fmt = u16(sub);
    if (fmt === 4) {
      const segX2 = u16(sub + 6);
      const ends = sub + 14;
      const starts = ends + segX2 + 2;
      const deltas = starts + segX2;
      const ranges = deltas + segX2;
      for (let s = 0; s < segX2 / 2; s++) {
        const end = u16(ends + s * 2);
        const start = u16(starts + s * 2);
        const delta = i16(deltas + s * 2);
        const ro = u16(ranges + s * 2);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let g;
          if (ro === 0) g = (c + delta) & 0xffff;
          else {
            g = u16(ranges + s * 2 + ro + (c - start) * 2);
            if (g) g = (g + delta) & 0xffff;
          }
          if (g && !map.has(c)) map.set(c, g);
        }
      }
    } else if (fmt === 12) {
      for (let k = 0; k < u32(sub + 12); k++) {
        const r = sub + 16 + k * 12;
        for (let c = u32(r); c <= u32(r + 4); c++) map.set(c, u32(r + 8) + (c - u32(r)));
      }
    }
  }

  // Contours of glyph g as arrays of {x, y, on}.
  function contours(g, depth = 0) {
    if (g >= numGlyphs || depth > 4) return [];
    const start = loca(g);
    const end = loca(g + 1);
    if (end === start) return [];
    const o = tables.glyf.off + start;
    const nc = i16(o);
    if (nc < 0) {
      // Composite: only offsets (args as x/y) are supported; enough for Latin subsets.
      const out = [];
      let p = o + 10;
      for (;;) {
        const flags = u16(p);
        const glyph = u16(p + 2);
        p += 4;
        let dx;
        let dy;
        if (flags & 1) {
          dx = i16(p);
          dy = i16(p + 2);
          p += 4;
        } else {
          dx = dv.getInt8(p);
          dy = dv.getInt8(p + 1);
          p += 2;
        }
        if (flags & 8) p += 2;
        else if (flags & 0x40) p += 4;
        else if (flags & 0x80) p += 8;
        for (const c of contours(glyph, depth + 1)) {
          out.push(c.map((pt) => ({ x: pt.x + dx, y: pt.y + dy, on: pt.on })));
        }
        if (!(flags & 0x20)) break;
      }
      return out;
    }
    const endPts = [];
    for (let i = 0; i < nc; i++) endPts.push(u16(o + 10 + i * 2));
    const nPts = (endPts[nc - 1] ?? -1) + 1;
    let p = o + 10 + nc * 2;
    p += 2 + u16(p);
    const flags = [];
    while (flags.length < nPts) {
      const f = buf[p++];
      flags.push(f);
      if (f & 8) {
        let r = buf[p++];
        while (r--) flags.push(f);
      }
    }
    const xs = [];
    let x = 0;
    for (const f of flags) {
      if (f & 2) {
        const d = buf[p++];
        x += f & 16 ? d : -d;
      } else if (!(f & 16)) {
        x += i16(p);
        p += 2;
      }
      xs.push(x);
    }
    const ys = [];
    let y = 0;
    for (const f of flags) {
      if (f & 4) {
        const d = buf[p++];
        y += f & 32 ? d : -d;
      } else if (!(f & 32)) {
        y += i16(p);
        p += 2;
      }
      ys.push(y);
    }
    const out = [];
    let s = 0;
    for (const e of endPts) {
      const c = [];
      for (let i = s; i <= e; i++) c.push({ x: xs[i], y: ys[i], on: !!(flags[i] & 1) });
      out.push(c);
      s = e + 1;
    }
    return out;
  }

  /** SVG path in font units, y flipped to point down with the baseline at 0. */
  function path(g) {
    let d = "";
    const pt = (q) => `${q.x} ${-q.y}`;
    for (const c of contours(g)) {
      if (c.length < 2) continue;
      // Start on an on-curve point (or the midpoint of two off-curve points).
      let first = c.findIndex((q) => q.on);
      let pts = c;
      if (first < 0) {
        const a = c[0];
        const b = c[1];
        pts = [{ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true }, ...c.slice(1), c[0]];
        first = 0;
      }
      const ring = [...pts.slice(first), ...pts.slice(0, first)];
      d += `M${pt(ring[0])}`;
      for (let i = 1; i <= ring.length; i++) {
        const q = ring[i % ring.length];
        if (q.on) {
          d += `L${pt(q)}`;
          continue;
        }
        const next = ring[(i + 1) % ring.length];
        const to = next.on ? next : { x: (q.x + next.x) / 2, y: (q.y + next.y) / 2 };
        d += `Q${pt(q)} ${pt(to)}`;
        if (next.on) i++;
      }
      d += "Z";
    }
    return d;
  }

  const glyphs = {};
  for (const ch of CHARS) {
    const g = map.get(ch.codePointAt(0));
    if (g === undefined) continue;
    glyphs[ch] = [advance(g), path(g)];
  }
  return { unitsPerEm, ascender, descender, glyphs };
}

// OKLCH -> sRGB hex (CSS Color 4 formulas).
function oklchHex(l, c, h) {
  const hr = (h * Math.PI) / 180;
  const a = c * Math.cos(hr);
  const b = c * Math.sin(hr);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
  return lin.map((v) => {
    const x = Math.min(1, Math.max(0, v));
    const g = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
    return Math.round(g * 255);
  });
}

const tokens = readFileSync(`${root}app/src/tokens.css`, "utf8");
const dark = tokens.slice(tokens.indexOf(':root[data-theme="dark"]'));
const COLOR_NAMES = ["bg-1", "bg-2", "bg-3", "line-1", "line-2", "ink-1", "ink-2", "ink-3", "on-ink", "brass", "brass-ink", "hit", "hit-subtle", "hit-line", "signal", "danger"];
const colors = {};
for (const name of COLOR_NAMES) {
  const m = dark.match(new RegExp(`--${name}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`));
  if (!m) throw new Error(`token --${name} not found in the dark block`);
  colors[name] = oklchHex(Number(m[1]), Number(m[2]), Number(m[3]));
}

const logo = readFileSync(`${root}app/src/lib/logo.ts`, "utf8");
const word = logo.match(/export const WORD =\s*"([^"]+)"/)?.[1];
const ring = logo.match(/sm: \{\s*ring: "([^"]+)",\s*index: "([^"]+)"/);
const lockupWord = logo.match(/word: "translate\(([\d.]+) 0\)"/)?.[1];
if (!word || !ring || !lockupWord) throw new Error("logo paths not found in app/src/lib/logo.ts");

const sans = parseFont(readFileSync(sansPath));
const mono = parseFont(readFileSync(monoPath));

const out = `// GENERATED by scripts/gen-card-font.mjs. Do not edit; regenerate.
// Glyph outlines from IBM Plex Sans SemiBold and IBM Plex Mono Medium (SIL Open Font License 1.1,
// (c) IBM Corp.), ASCII plus "·" and "×". Paths are SVG syntax in font units, y down, baseline 0.
// Colours are the dark theme of app/src/tokens.css as sRGB. The symbol is on a 64 grid and the
// wordmark is in font-like units (cap height ~700), both from app/src/lib/logo.ts.

export interface CardFont {
  unitsPerEm: number;
  ascender: number;
  descender: number;
  /** char -> [advance width, SVG path] */
  glyphs: Record<string, [number, string]>;
}

export const SANS: CardFont = ${JSON.stringify(sans)};

export const MONO: CardFont = ${JSON.stringify(mono)};

export const COLORS = ${JSON.stringify(colors)} as const satisfies Record<string, number[]>;

export const SYMBOL_RING = ${JSON.stringify(ring[1])};
export const SYMBOL_INDEX = ${JSON.stringify(ring[2])};
export const WORDMARK = ${JSON.stringify(word)};
`;
writeFileSync(`${root}workers/platform/src/share/card-font.ts`, out);
console.log(
  `wrote card-font.ts: ${Object.keys(sans.glyphs).length} + ${Object.keys(mono.glyphs).length} glyphs, ${(out.length / 1024).toFixed(1)} KB`,
);
