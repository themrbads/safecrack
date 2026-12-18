// CPU check for share cards in Node (same V8 as Workers): draw + PNG encode per card kind.
// Run: npx esbuild scripts/card-bench.ts --bundle --platform=node --format=esm --outfile=<tmp>/bench.mjs && node <tmp>/bench.mjs <outdir>
import { writeFileSync } from "node:fs";
import { type CardModel, drawCard } from "../src/share/cards";
import { inflateSync } from "node:zlib";
import { encodePng, encodeScanlines } from "../src/share/png";

const legs = [
  "SOL ends higher",
  "BTC ends higher",
  "SOL beats BTC",
  "SOL moves > 0.17%",
  "BTC moves > 0.13%",
];
const models: Record<string, CardModel> = {
  vaultOpen: {
    kind: "vault",
    roundId: "1234",
    state: "open",
    pot: "1,250.00",
    tickets: 42,
    winners: null,
    calls: null,
    legs,
  },
  vaultSettled: {
    kind: "vault",
    roundId: "1233",
    state: "settled",
    pot: "310.00",
    tickets: 62,
    winners: 3,
    legs,
    calls: legs.map((label, i) => ({ label, yes: i % 2 === 0 })),
  },
  win: {
    kind: "ticket",
    roundId: "1233",
    outcome: "won",
    who: "8xQe…VFin",
    score: 5,
    payout: "103.33",
    calls: legs.map((label, i) => ({ label, yes: i % 2 === 0, hit: true })),
  },
  lost: {
    kind: "ticket",
    roundId: "1233",
    outcome: "lost",
    who: null,
    score: 3,
    payout: null,
    calls: legs.map((label, i) => ({ label, yes: i < 3, hit: i !== 1 && i !== 3 })),
  },
  profile: {
    kind: "profile",
    who: "@cracker",
    tickets: 48,
    vaults: 31,
    won: 2,
    firstTicketAt: null,
  },
  invite: { kind: "invite" },
};
const out = process.argv[2] ?? ".";
/** Inflate with zlib and undo the filters: the pixels must come back exactly. */
function check(c: ReturnType<typeof drawCard>, z: Uint8Array) {
  const raw = inflateSync(z);
  const px = new Uint8Array(c.w * c.h);
  for (let y = 0; y < c.h; y++) {
    const f = raw[y * (c.w + 1)];
    for (let x = 0; x < c.w; x++) {
      const v = raw[y * (c.w + 1) + 1 + x] ?? 0;
      const left = x ? (px[y * c.w + x - 1] ?? 0) : 0;
      const up = y ? (px[(y - 1) * c.w + x] ?? 0) : 0;
      px[y * c.w + x] = (v + (f === 1 ? left : f === 2 ? up : 0)) & 255;
    }
  }
  if (!px.every((v, i) => v === c.px[i])) throw new Error("PNG round trip failed");
}
for (const [name, m] of Object.entries(models)) {
  const runs: number[] = [];
  const draws: number[] = [];
  const filters: number[] = [];
  let png = new Uint8Array();
  const c0 = drawCard(m, "x");
  for (let i = 0; i < 12; i++) {
    const t0 = performance.now();
    const c = drawCard(m, "safecrack-staging.playsafecrack.workers.dev");
    const t1 = performance.now();
    png = encodePng(c);
    const t2 = performance.now();
    if (i === 0) check(c, encodeScanlines(c));
    runs.push(t2 - t0);
    draws.push(t1 - t0);
    filters.push(t2 - t1);
  }
  const f = (a: number[]) =>
    `${(a[0] ?? 0).toFixed(1)} cold / ${(a.slice(4).reduce((x, y) => x + y, 0) / (a.length - 4)).toFixed(1)} warm`;
  console.log(
    `${name}: draw ${f(draws)} ms, encode ${f(filters)} ms, total ${f(runs)} ms, ${png.length} bytes, ${c0.palette.length / 3} colours`,
  );
  writeFileSync(`${out}/${name}.png`, png);
}
