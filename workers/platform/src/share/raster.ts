// Owned by workstream: sharing-growth. A tiny anti-aliased vector rasterizer for share cards.
// Paths (SVG syntax: M L H V Q C A Z) are flattened to line segments and filled with the
// signed-area accumulation method (as in font-rs and stb_truetype 2): each segment adds its
// exact area coverage to a float buffer, and a running sum per row turns that into coverage.
// Non-zero fill, exact AA, no supersampling. Only what cards need; see docs/adr/0007.
import type { CardFont } from "./card-font";

export type Rgb = readonly [number, number, number] | readonly number[];

/**
 * A palette image (PNG colour type 3): one byte per pixel indexing up to 256 colours. Cards use
 * a handful of brand colours, and anti-aliased edges become blends that are added to the
 * palette as they appear (16 coverage levels, near-duplicates merged). A third of the bytes of
 * RGB, which is most of what keeps a card under the CPU budget.
 */
export class Canvas {
  readonly px: Uint8Array;
  readonly palette: number[] = [];
  /** Rows something was drawn on; the PNG encoder skips the rest (they equal the background). */
  readonly dirty: Uint8Array;
  private readonly exact = new Map<number, number>();
  private readonly blends = new Map<number, number>();
  constructor(
    readonly w: number,
    readonly h: number,
    bg: Rgb,
  ) {
    this.px = new Uint8Array(w * h).fill(this.color(bg));
    this.dirty = new Uint8Array(h);
  }

  /** Palette index of an exact colour, added if new. */
  color(rgb: Rgb): number {
    const key = ((rgb[0] as number) << 16) | ((rgb[1] as number) << 8) | (rgb[2] as number);
    let i = this.exact.get(key);
    if (i === undefined) {
      i = this.nearest(key, true);
      this.exact.set(key, i);
    }
    return i;
  }

  /** Index of `top` drawn over index `under` at coverage level/16. */
  blend(under: number, top: number, level: number): number {
    const k = (under << 13) | (top << 5) | level;
    let i = this.blends.get(k);
    if (i === undefined) {
      const p = this.palette;
      const mix = (o: number) => {
        const a = p[under * 3 + o] as number;
        return Math.round(a + (((p[top * 3 + o] as number) - a) * level) / 16);
      };
      i = this.nearest((mix(0) << 16) | (mix(1) << 8) | mix(2), false);
      this.blends.set(k, i);
    }
    return i;
  }

  private nearest(key: number, exact: boolean): number {
    const r = key >> 16;
    const g = (key >> 8) & 255;
    const b = key & 255;
    const p = this.palette;
    let best = 0;
    let bestD = Number.POSITIVE_INFINITY;
    for (let i = 0; i < p.length; i += 3) {
      const d =
        ((p[i] as number) - r) ** 2 +
        ((p[i + 1] as number) - g) ** 2 +
        ((p[i + 2] as number) - b) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i / 3;
      }
    }
    // Brand colours are always exact; blends reuse anything within a couple of steps.
    if ((bestD === 0 || (!exact && bestD <= 12)) && p.length) return best;
    if (p.length >= 256 * 3) return best;
    p.push(r, g, b);
    return p.length / 3 - 1;
  }
}

/** [x0, y0, x1, y1, ...] line segments in canvas pixels. */
type Lines = number[];

interface Transform {
  scale: number;
  tx: number;
  ty: number;
}

type Cmd = [string, ...number[]];
const parsed = new Map<string, Cmd[]>();

function parsePath(d: string): Cmd[] {
  const hit = parsed.get(d);
  if (hit) return hit;
  const out: Cmd[] = [];
  const re = /([MLHVQCAZmlhvqcaz])([^MLHVQCAZmlhvqcaz]*)/g;
  for (let m = re.exec(d); m; m = re.exec(d)) {
    const op = m[1] as string;
    const nums = (m[2]?.match(/-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) ?? []).map(Number);
    const per = { M: 2, L: 2, H: 1, V: 1, Q: 4, C: 6, A: 7, Z: 0 }[op.toUpperCase()] as number;
    if (per === 0) out.push([op]);
    else
      for (let i = 0; i + per <= nums.length; i += per) out.push([op, ...nums.slice(i, i + per)]);
  }
  if (parsed.size > 2000) parsed.clear();
  parsed.set(d, out);
  return out;
}

/** Flatten an SVG path to line segments, appending to `lines`. Absolute commands only (ours are). */
export function flatten(d: string, t: Transform, lines: Lines = []): Lines {
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  const X = (x: number) => x * t.scale + t.tx;
  const Y = (y: number) => y * t.scale + t.ty;
  const line = (x: number, y: number) => {
    lines.push(X(cx), Y(cy), X(x), Y(y));
    cx = x;
    cy = y;
  };
  const steps = (len: number) =>
    Math.max(1, Math.min(24, Math.ceil(Math.sqrt(len * t.scale) / 1.5)));
  for (const [op, ...a] of parsePath(d)) {
    switch (op) {
      case "M":
        cx = sx = a[0] as number;
        cy = sy = a[1] as number;
        break;
      case "L":
        line(a[0] as number, a[1] as number);
        break;
      case "H":
        line(a[0] as number, cy);
        break;
      case "V":
        line(cx, a[0] as number);
        break;
      case "Q": {
        const [qx, qy, x, y] = a as [number, number, number, number];
        const x0 = cx;
        const y0 = cy;
        const n = steps(Math.hypot(qx - x0, qy - y0) + Math.hypot(x - qx, y - qy));
        for (let i = 1; i <= n; i++) {
          const s = i / n;
          const u = 1 - s;
          line(u * u * x0 + 2 * u * s * qx + s * s * x, u * u * y0 + 2 * u * s * qy + s * s * y);
        }
        break;
      }
      case "C": {
        const [x1, y1, x2, y2, x, y] = a as [number, number, number, number, number, number];
        const x0 = cx;
        const y0 = cy;
        const n = steps(
          Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x - x2, y - y2),
        );
        for (let i = 1; i <= n; i++) {
          const s = i / n;
          const u = 1 - s;
          line(
            u * u * u * x0 + 3 * u * u * s * x1 + 3 * u * s * s * x2 + s * s * s * x,
            u * u * u * y0 + 3 * u * u * s * y1 + 3 * u * s * s * y2 + s * s * s * y,
          );
        }
        break;
      }
      case "A": {
        // Circular arcs only (rx = ry, no rotation), which is all the logo uses.
        const [r, , , large, sweep, x, y] = a as number[];
        arcTo(cx, cy, r as number, !!large, !!sweep, x as number, y as number, line, steps);
        break;
      }
      case "Z":
      case "z":
        if (cx !== sx || cy !== sy) line(sx, sy);
        break;
    }
  }
  return lines;
}

function arcTo(
  x0: number,
  y0: number,
  r: number,
  large: boolean,
  sweep: boolean,
  x: number,
  y: number,
  line: (x: number, y: number) => void,
  steps: (len: number) => number,
) {
  // Centre from the endpoints (SVG 1.1 F.6.5 with rx = ry and phi = 0).
  const mx = (x0 - x) / 2;
  const my = (y0 - y) / 2;
  const d2 = mx * mx + my * my;
  const rr = Math.max(r, Math.sqrt(d2));
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rr * rr - d2) / d2));
  const ccx = k * my + (x0 + x) / 2;
  const ccy = -k * mx + (y0 + y) / 2;
  const a0 = Math.atan2(y0 - ccy, x0 - ccx);
  let da = Math.atan2(y - ccy, x - ccx) - a0;
  if (sweep && da < 0) da += 2 * Math.PI;
  if (!sweep && da > 0) da -= 2 * Math.PI;
  const n = steps(Math.abs(da) * rr * 2);
  for (let i = 1; i <= n; i++) {
    const t = a0 + (da * i) / n;
    line(ccx + rr * Math.cos(t), ccy + rr * Math.sin(t));
  }
}

/** Fill line segments (non-zero, anti-aliased) with `color` at `alpha`. */
export function fill(c: Canvas, lines: Lines, color: Rgb, alpha = 1): void {
  if (!lines.length) return;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < lines.length; i += 2) {
    const x = lines[i] as number;
    const y = lines[i + 1] as number;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const bx = Math.max(0, Math.floor(minX));
  const by = Math.max(0, Math.floor(minY));
  const bw = Math.min(c.w, Math.ceil(maxX) + 1) - bx;
  const bh = Math.min(c.h, Math.ceil(maxY) + 1) - by;
  if (bw <= 0 || bh <= 0) return;
  const stride = bw + 3;
  const acc = new Float32Array(stride * bh);
  for (let i = 0; i < lines.length; i += 4) {
    drawLine(
      acc,
      stride,
      bh,
      (lines[i] as number) - bx,
      (lines[i + 1] as number) - by,
      (lines[i + 2] as number) - bx,
      (lines[i + 3] as number) - by,
    );
  }
  const top = c.color(color);
  const px = c.px;
  c.dirty.fill(1, by, by + bh);
  for (let y = 0; y < bh; y++) {
    let sum = 0;
    const row = y * stride;
    let o = (by + y) * c.w + bx;
    for (let x = 0; x < bw; x++, o++) {
      sum += acc[row + x] as number;
      // Below half a coverage step nothing is drawn: skip the common empty pixel fast.
      if (sum < 0.03 && sum > -0.03) continue;
      const cov = (sum < 0 ? -sum : sum) * alpha;
      const level = cov >= 1 ? 16 : (cov * 16 + 0.5) | 0;
      if (level === 0) continue;
      px[o] = level === 16 ? top : c.blend(px[o] as number, top, level);
    }
  }
}

// Exact area coverage of one segment, accumulated (font-rs, Raph Levien, Apache-2.0/MIT idea).
function drawLine(
  a: Float32Array,
  stride: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  if (y0 === y1) return;
  let dir = 1;
  if (y0 > y1) {
    dir = -1;
    [x0, x1] = [x1, x0];
    [y0, y1] = [y1, y0];
  }
  const dxdy = (x1 - x0) / (y1 - y0);
  let x = x0;
  if (y0 < 0) x -= y0 * dxdy;
  const yStart = Math.max(0, Math.floor(y0));
  const yEnd = Math.min(h, Math.ceil(y1));
  const clampX = (v: number) => Math.min(stride - 2, Math.max(0, v));
  for (let y = yStart; y < yEnd; y++) {
    const ls = y * stride;
    const dy = Math.min(y + 1, y1) - Math.max(y, y0);
    const xnext = x + dxdy * dy;
    const d = dy * dir;
    const xa = clampX(Math.min(x, xnext));
    const xb = clampX(Math.max(x, xnext));
    const x0floor = Math.floor(xa);
    const x0i = x0floor;
    const x1ceil = Math.ceil(xb);
    const x1i = x1ceil;
    if (x1i <= x0i + 1) {
      const xmf = 0.5 * (xa + xb) - x0floor;
      a[ls + x0i] = (a[ls + x0i] as number) + d - d * xmf;
      a[ls + x0i + 1] = (a[ls + x0i + 1] as number) + d * xmf;
    } else {
      const s = 1 / (xb - xa);
      const x0f = xa - x0floor;
      const a0 = 0.5 * s * (1 - x0f) * (1 - x0f);
      const x1f = xb - x1ceil + 1;
      const am = 0.5 * s * x1f * x1f;
      a[ls + x0i] = (a[ls + x0i] as number) + d * a0;
      if (x1i === x0i + 2) {
        a[ls + x0i + 1] = (a[ls + x0i + 1] as number) + d * (1 - a0 - am);
      } else {
        const a1 = s * (1.5 - x0f);
        a[ls + x0i + 1] = (a[ls + x0i + 1] as number) + d * (a1 - a0);
        for (let xi = x0i + 2; xi < x1i - 1; xi++) a[ls + xi] = (a[ls + xi] as number) + d * s;
        const a2 = a1 + (x1i - x0i - 3) * s;
        a[ls + x1i - 1] = (a[ls + x1i - 1] as number) + d * (1 - a2 - am);
      }
      a[ls + x1i] = (a[ls + x1i] as number) + d * am;
    }
    x = xnext;
  }
}

/** Width in pixels of `text` at `size` px. Unknown characters count as "?". */
export function measure(font: CardFont, text: string, size: number, tracking = 0): number {
  let w = 0;
  for (const ch of text)
    w += ((font.glyphs[ch] ?? font.glyphs["?"])?.[0] ?? 0) + tracking * font.unitsPerEm;
  return (w * size) / font.unitsPerEm;
}

/** Cut `text` with "…"-style "..." so it fits in `maxWidth` px. */
export function fit(font: CardFont, text: string, size: number, maxWidth: number): string {
  if (measure(font, text, size) <= maxWidth) return text;
  const chars = [...text];
  while (chars.length && measure(font, `${chars.join("")}...`, size) > maxWidth) chars.pop();
  return `${chars.join("").trimEnd()}...`;
}

/** Draw `text` with its baseline at y. Returns the x after the last glyph. */
export function text(
  c: Canvas,
  font: CardFont,
  s: string,
  x: number,
  y: number,
  size: number,
  color: Rgb,
  tracking = 0,
): number {
  const scale = size / font.unitsPerEm;
  const lines: Lines = [];
  let pen = x;
  for (const ch of s) {
    const g = font.glyphs[ch] ?? font.glyphs["?"];
    if (!g) continue;
    if (g[1]) flatten(g[1], { scale, tx: pen, ty: y }, lines);
    pen += (g[0] + tracking * font.unitsPerEm) * scale;
  }
  fill(c, lines, color);
  return pen;
}

/** A rounded rectangle path (quadratic corners, close enough to a circle at card sizes). */
export function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  const R = Math.min(r, w / 2, h / 2);
  return (
    `M${x + R} ${y}L${x + w - R} ${y}Q${x + w} ${y} ${x + w} ${y + R}L${x + w} ${y + h - R}` +
    `Q${x + w} ${y + h} ${x + w - R} ${y + h}L${x + R} ${y + h}Q${x} ${y + h} ${x} ${y + h - R}` +
    `L${x} ${y + R}Q${x} ${y} ${x + R} ${y}Z`
  );
}

/** An outlined rounded rectangle: outer path plus the inner one reversed, filled non-zero. */
export function strokeRoundRect(
  c: Canvas,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  width: number,
  color: Rgb,
) {
  const outer = flatten(roundRect(x, y, w, h, r), { scale: 1, tx: 0, ty: 0 });
  const inner = flatten(
    roundRect(x + width, y + width, w - 2 * width, h - 2 * width, Math.max(0, r - width)),
    {
      scale: 1,
      tx: 0,
      ty: 0,
    },
  );
  // Reverse the inner contour so it cancels the outer one's winding.
  for (let i = 0; i < inner.length; i += 4) {
    outer.push(
      inner[i + 2] as number,
      inner[i + 3] as number,
      inner[i] as number,
      inner[i + 1] as number,
    );
  }
  fill(c, outer, color);
}
