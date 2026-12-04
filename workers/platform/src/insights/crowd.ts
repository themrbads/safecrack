// Owned by workstream: insights. Pure crowd math, shared by the rollup job and the routes.
// Statistics background: docs/research/crowd-wisdom-statistics.md.
import { LEG_BEATS, LEGS } from "@safecrack/shared";

/** At least this share of tickets on one side makes a leg a "consensus" call (roadmap 6.1). */
export const CONSENSUS = 0.7;
/** Bucket width and how far back the sentiment curve goes, in minutes before lock. */
export const BUCKET_MINUTES = 2;
export const MAX_BUCKET = 30;
/** Pyth feed index -> asset. The classic pool's feeds (ops/server.mjs: feeds 0 SOL, 1 BTC). */
export const FEED_ASSETS = ["SOL", "BTC"] as const;
export type Asset = "SOL" | "BTC" | "SOL/BTC";

/** The classic pool's legs, used when the indexer hasn't stored the pool row yet. */
export const CLASSIC_LEGS = [
  { kind: 0, a: 0, b: 0, bps: 0, label: "SOL ends higher" },
  { kind: 0, a: 1, b: 0, bps: 0, label: "BTC ends higher" },
  { kind: 1, a: 0, b: 1, bps: 0, label: "SOL beats BTC" },
  { kind: 2, a: 0, b: 0, bps: 17, label: "SOL moves more than 0.17%" },
  { kind: 2, a: 1, b: 0, bps: 13, label: "BTC moves more than 0.13%" },
];
export interface LegConfig {
  kind: number;
  a: number;
  b: number;
  bps: number;
  label: string;
}

/** Vault type of a pool. Only classic vaults exist until vault-modes ships `modeForPool()`. */
export function modeForPool(_pool: string): string {
  return "classic";
}

const feedAsset = (i: number) => FEED_ASSETS[i] ?? `feed${i}`;

/** Which asset a call is about: its first feed, or both for a "beats" call. */
export function legAsset(leg: Pick<LegConfig, "kind" | "a" | "b">): string {
  return leg.kind === LEG_BEATS ? `${feedAsset(leg.a)}/${feedAsset(leg.b)}` : feedAsset(leg.a);
}

/** Pool legs from the indexer's JSON column; labels may be byte arrays or strings. */
export function parseLegs(json: string | null | undefined): LegConfig[] {
  if (!json) return CLASSIC_LEGS;
  try {
    const raw = JSON.parse(json) as {
      kind: number;
      a: number;
      b: number;
      bps: number;
      label: string | number[];
    }[];
    if (!Array.isArray(raw) || raw.length === 0) return CLASSIC_LEGS;
    return raw.slice(0, LEGS).map((l) => ({
      kind: l.kind,
      a: l.a,
      b: l.b,
      bps: l.bps,
      label:
        typeof l.label === "string"
          ? l.label
          : new TextDecoder().decode(Uint8Array.from(l.label.filter((b) => b !== 0))),
    }));
  } catch {
    return CLASSIC_LEGS;
  }
}

export interface Split {
  tickets: number;
  /** Tickets that called yes, per leg. */
  yes: number[];
  majorityMask: number;
  decidedMask: number;
  consensusMask: number;
}

const bit = (mask: number, i: number) => ((mask >> i) & 1) === 1;

/** The crowd on each leg, from the round's 32 pick-combination counts. */
export function splitOf(pickCounts: readonly number[]): Split {
  const yes = new Array<number>(LEGS).fill(0);
  let tickets = 0;
  for (let p = 0; p < 32; p++) {
    const n = pickCounts[p] ?? 0;
    if (!n) continue;
    tickets += n;
    for (let i = 0; i < LEGS; i++) if (bit(p, i)) yes[i] = (yes[i] as number) + n;
  }
  let majorityMask = 0;
  let decidedMask = 0;
  let consensusMask = 0;
  yes.forEach((y, i) => {
    const no = tickets - y;
    if (tickets === 0 || y === no) return; // empty leg or a 50/50 tie: no majority
    decidedMask |= 1 << i;
    if (y > no) majorityMask |= 1 << i;
    if (Math.max(y, no) >= CONSENSUS * tickets) consensusMask |= 1 << i;
  });
  return { tickets, yes, majorityMask, decidedMask, consensusMask };
}

/** Whole-number percentage, or null when there is nothing to divide by. */
export function pct(part: number, total: number): number | null {
  return total > 0 ? Math.round((part / total) * 100) : null;
}

/** Decided legs the majority got right, and whether it missed any. */
export function majorityScore(
  s: Pick<Split, "majorityMask" | "decidedMask">,
  resultMask: number,
): { right: number; calls: number; wrong: boolean } {
  let right = 0;
  let calls = 0;
  for (let i = 0; i < LEGS; i++) {
    if (!bit(s.decidedMask, i)) continue;
    calls++;
    if (bit(s.majorityMask, i) === bit(resultMask, i)) right++;
  }
  return { right, calls, wrong: right < calls };
}

/**
 * Sentiment bucket of a ticket: minutes before lock rounded up to an even number, capped at
 * MAX_BUCKET. 1 s to 120 s before lock is bucket 2; at or after lock (clock skew) is bucket 0.
 */
export function bucketOf(lockTs: number, entryAt: number): number {
  const before = lockTs - entryAt;
  if (before <= 0) return 0;
  const width = BUCKET_MINUTES * 60;
  return Math.min(MAX_BUCKET, Math.ceil(before / width) * BUCKET_MINUTES);
}

export interface BucketRow {
  bucket: number;
  tickets: number;
  yes: number[];
}

/** Tickets grouped into buckets, earliest bucket first. */
export function bucketsOf(
  lockTs: number,
  tickets: readonly { picks: number; entry_at: number | null }[],
): BucketRow[] {
  const by = new Map<number, BucketRow>();
  for (const t of tickets) {
    if (t.entry_at === null) continue;
    const b = bucketOf(lockTs, t.entry_at);
    let row = by.get(b);
    if (!row) {
      row = { bucket: b, tickets: 0, yes: new Array<number>(LEGS).fill(0) };
      by.set(b, row);
    }
    row.tickets++;
    for (let i = 0; i < LEGS; i++) if (bit(t.picks, i)) row.yes[i] = (row.yes[i] as number) + 1;
  }
  return [...by.values()].sort((x, y) => y.bucket - x.bucket);
}

export interface CurvePoint {
  /** Minutes before lock this point is at (the end of its bucket). */
  minutesBefore: number;
  tickets: number;
  /** Yes share per leg of every ticket in so far, or null before the first ticket. */
  yesPct: (number | null)[];
}

/** Cumulative yes share per leg, one point per bucket that had tickets, ending at lock. */
export function curveOf(buckets: readonly BucketRow[]): CurvePoint[] {
  const yes = new Array<number>(LEGS).fill(0);
  let tickets = 0;
  return [...buckets]
    .sort((x, y) => y.bucket - x.bucket)
    .map((b) => {
      tickets += b.tickets;
      b.yes.forEach((y, i) => {
        yes[i] = (yes[i] as number) + y;
      });
      return {
        minutesBefore: Math.max(0, b.bucket - BUCKET_MINUTES),
        tickets,
        yesPct: yes.map((y) => pct(y, tickets)),
      };
    });
}

/**
 * Shift before lock: yes share of the late half of the window (the last 14 minutes) minus the
 * early half (15 to 30+ minutes out), per leg. Null when either half had no tickets.
 */
export function shiftOf(buckets: readonly BucketRow[]): {
  early: number;
  late: number;
  shift: (number | null)[];
} {
  const half = MAX_BUCKET / 2;
  const early = { tickets: 0, yes: new Array<number>(LEGS).fill(0) };
  const late = { tickets: 0, yes: new Array<number>(LEGS).fill(0) };
  for (const b of buckets) {
    const side = b.bucket > half ? early : late;
    side.tickets += b.tickets;
    b.yes.forEach((y, i) => {
      side.yes[i] = (side.yes[i] as number) + y;
    });
  }
  const shift = early.yes.map((_, i) => {
    const e = pct(early.yes[i] as number, early.tickets);
    const l = pct(late.yes[i] as number, late.tickets);
    return e === null || l === null ? null : l - e;
  });
  return { early: early.tickets, late: late.tickets, shift };
}

/** Signed move start -> end in basis points from Pyth (price, expo) pairs kept as text. */
export function moveBps(
  start: { price: string; expo: number } | undefined,
  end: { price: string; expo: number } | undefined,
): number | null {
  if (!start || !end) return null;
  const s = Number(start.price) * 10 ** start.expo;
  const e = Number(end.price) * 10 ** end.expo;
  if (!Number.isFinite(s) || !Number.isFinite(e) || s === 0) return null;
  return Math.round(((e - s) / s) * 10_000);
}

/** UTC day (YYYY-MM-DD) of a unix time, or null while it is unknown. */
export function dayOf(ts: number | null): string | null {
  return ts ? new Date(ts * 1000).toISOString().slice(0, 10) : null;
}

/** "YNYNN": leg 1 first. */
export function pattern(mask: number): string {
  let s = "";
  for (let i = 0; i < LEGS; i++) s += bit(mask, i) ? "Y" : "N";
  return s;
}

/** "Y?N??" -> mask and care bits for `(result_mask & care) = value`; null if malformed. */
export function parsePattern(p: string): { care: number; value: number } | null {
  if (!/^[YN?]{5}$/i.test(p)) return null;
  let care = 0;
  let value = 0;
  [...p.toUpperCase()].forEach((ch, i) => {
    if (ch === "?") return;
    care |= 1 << i;
    if (ch === "Y") value |= 1 << i;
  });
  return { care, value };
}
