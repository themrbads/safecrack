// Owned by workstream: solana-extras. The public shape of GET /api/v1/oracle/status and /history.
import {
  CHECK_MAX_AGE_SECS,
  confBps,
  type HealthRow,
  MAX_CONF_BPS,
  ORACLE_FEEDS,
  PRICE_WINDOW_SECS,
  type Verdict,
  verdictOf,
} from "./feeds";

export interface FeedStatus {
  feed: number;
  symbol: string;
  verdict: Verdict;
  /** Scaled by 10^expo; strings so 64-bit values survive JSON. */
  price: string | null;
  confidence: string | null;
  expo: number | null;
  /** Confidence as basis points of the price. */
  confidenceBps: number | null;
  /** True when confidence is wider than the program accepts (it would refuse this price). */
  confidenceTooWide: boolean;
  /** The oracle's own publish time, unix seconds. */
  publishTime: number | null;
  /** Seconds between publishTime and the check (not "now": see verdictOf). */
  ageSecs: number | null;
  checkedAt: number | null;
  /** Unix seconds when reads started failing, while they still fail. */
  gapSince: number | null;
  /** "ok", or why the last read gave nothing new. */
  lastRead: HealthRow["read_state"] | "never";
}

export interface OracleStatus {
  /** Same window the program uses: publish_time must land in [boundary, boundary + windowSecs]. */
  windowSecs: number;
  maxConfidenceBps: number;
  checkMaxAgeSecs: number;
  feeds: FeedStatus[];
  /** The worst verdict across feeds, for one badge. */
  overall: Verdict;
  now: number;
}

export function feedStatus(
  row: HealthRow | null,
  feed: (typeof ORACLE_FEEDS)[number],
  now: number,
): FeedStatus {
  const verdict = verdictOf(row, now);
  const bps = row?.price && row.conf ? confBps(BigInt(row.price), BigInt(row.conf)) : null;
  return {
    feed: feed.feed,
    symbol: feed.symbol,
    verdict,
    price: row?.price ?? null,
    confidence: row?.conf ?? null,
    expo: row?.expo ?? null,
    confidenceBps: bps,
    confidenceTooWide: bps !== null && bps > MAX_CONF_BPS,
    publishTime: row?.publish_ts ?? null,
    ageSecs: row?.publish_ts ? Math.max(0, row.checked_at - row.publish_ts) : null,
    checkedAt: row?.checked_at ?? null,
    gapSince: row?.read_state && row.read_state !== "ok" ? row.gap_since : null,
    lastRead: row?.read_state ?? "never",
  };
}

const RANK: Record<Verdict, number> = { fresh: 0, stale: 1, missing: 2 };

export function oracleStatus(rows: HealthRow[], now: number): OracleStatus {
  const byFeed = new Map(rows.map((r) => [r.feed, r]));
  const feeds = ORACLE_FEEDS.map((f) => feedStatus(byFeed.get(f.feed) ?? null, f, now));
  const overall = feeds.reduce<Verdict>(
    (w, f) => (RANK[f.verdict] > RANK[w] ? f.verdict : w),
    "fresh",
  );
  return {
    windowSecs: PRICE_WINDOW_SECS,
    maxConfidenceBps: MAX_CONF_BPS,
    checkMaxAgeSecs: CHECK_MAX_AGE_SECS,
    feeds,
    overall,
    now,
  };
}

export interface HistoryPoint {
  round: string;
  /** "start" (the lock) or "end" of the vault. */
  phase: "start" | "end";
  price: string;
  expo: number;
  publishTime: number;
}

export const HISTORY_MAX_POINTS = 200;
export const HISTORY_MAX_SECS = 7 * 86_400;

/** Settled prices for one feed in a time window, newest first. Uses price_snapshots_by_feed_ts. */
export async function priceHistory(
  db: D1Database,
  feed: number,
  from: number,
  to: number,
  limit: number,
): Promise<HistoryPoint[]> {
  const res = await db
    .prepare(
      `SELECT round, phase, price, expo, publish_ts FROM price_snapshots
       WHERE feed = ? AND publish_ts >= ? AND publish_ts <= ?
       ORDER BY publish_ts DESC LIMIT ?`,
    )
    .bind(feed, from, to, limit)
    .all<{ round: string; phase: number; price: string; expo: number; publish_ts: number }>();
  return res.results.map((r) => ({
    round: r.round,
    phase: r.phase === 0 ? "start" : "end",
    price: r.price,
    expo: r.expo,
    publishTime: r.publish_ts,
  }));
}
