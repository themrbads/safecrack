import { describe, expect, it } from "vitest";
import { encodeQr, formatBits, qrPath, reedSolomon } from "./qr";

describe("qr encoder", () => {
  it("matches the ISO 18004 Reed-Solomon example (01234567, version 1-M)", () => {
    const data = [0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11];
    expect(reedSolomon(data, 10)).toEqual([0xa5, 0x24, 0xd4, 0xc1, 0xed, 0x36, 0xc7, 0x87, 0x2c, 0x55]);
  });
  it("writes the M / mask 0 format bits from the standard", () => {
    expect(formatBits(0).toString(2).padStart(15, "0")).toBe("101010000010010");
  });
  it("draws three finder patterns, timing lines and the dark module", () => {
    const m = encodeQr("https://safecrack.example/play/");
    const at = (x: number, y: number) => m.modules[y]?.[x];
    expect(m.size).toBe(m.version * 4 + 17);
    for (const [ox, oy] of [
      [0, 0],
      [m.size - 7, 0],
      [0, m.size - 7],
    ] as const) {
      expect(at(ox + 3, oy + 3)).toBe(true); // centre
      expect(at(ox + 1, oy + 1)).toBe(false); // light ring
      expect(at(ox, oy)).toBe(true); // outer ring
    }
    for (let i = 8; i < m.size - 8; i++) expect(at(i, 6)).toBe(i % 2 === 0);
    expect(at(8, m.size - 8)).toBe(true);
  });
  it("grows the version with the text and refuses what cannot fit", () => {
    expect(encodeQr("a").version).toBe(1);
    expect(encodeQr("a".repeat(100)).version).toBeGreaterThan(encodeQr("a".repeat(10)).version);
    expect(() => encodeQr("a".repeat(400))).toThrow(RangeError);
  });
  it("is the same every time and draws one square per dark module", () => {
    const a = encodeQr("same");
    expect(encodeQr("same")).toEqual(a);
    const { d, box } = qrPath(a);
    expect(box).toBe(a.size + 8);
    expect(d.split("M").length - 1).toBe(a.modules.flat().filter(Boolean).length);
  });
});
