// Owned by workstream: ai-market-community. Market facts: the only data a market brief may use.
// Plain SQL and arithmetic, no AI. buildFacts() is pure (rows in, facts out) so the numbers can be
// tested without a database; loadFacts() reads the rows it needs in ONE D1 batch (one subrequest).
import {
  LEGS,
  type DayMove,
  type MarketAsset,
  type MarketFacts,
  volatilityLabel,
} from "@safecrack/shared";
import { marketCondition } from "@safecrack/shared";
import type { Env } from "../lib/env";

const FEED: Record<MarketAsset, number> = { SOL: 0, BTC: 1 };

/** Two consecutive vaults are 15 minutes apart; allow a little slack, a bigger gap is an outage. */
const MAX_STEP_SECS = 20 * 60;
const MIN_RETURNS = 8;
const DAY = 86_400;
const MIN_HISTORY_DAYS = 8;

export interface PricePoint {
  /** Unix seconds the oracle published the end price of a vault. */
  ts: number;
  price: number;
}

export interface CrowdRow {
  round_id: number | null;
  tickets: number;
  result_mask: number | null;
  decided_mask: number;
  majority_right: number | null;
  crowd_wrong: number | null;
}

export interface HistoryRow {
  day: string;
  close: number;
}

export interface FactsInput {
  asset: MarketAsset;
  roundId: number | null;
  /** Round-end prices, oldest first, up to the anchor round. */
  series: PricePoint[];
  /** The last price at or before 7 days before the anchor (null if we don't have it). */
  weekAgo: PricePoint | null;
  crowd: CrowdRow | null;
  /** Daily closes, oldest first, excluding today. */
  history: HistoryRow[];
}

export const round = (n: number, dp: number): number => {
  const f = 10 ** dp;
  // Math.round(-0.4) is -0: keep numbers plain so JSON and comparisons stay boring.
  return Math.round(n * f) / f + 0;
};

const popcount = (n: number): number => {
  let c = 0;
  for (let v = n >>> 0; v; v &= v - 1) c++;
  return c;
};

const pct = (now: number, then: number): number | null =>
  then > 0 && Number.isFinite(then) ? round((now / then - 1) * 100, 2) : null;

/** The point whose time is closest to `target`, if it is within `tolerance` seconds. */
function nearest(series: PricePoint[], target: number, tolerance: number): PricePoint | null {
  let best: PricePoint | null = null;
  for (const p of series) {
    if (Math.abs(p.ts - target) <= tolerance) {
      if (!best || Math.abs(p.ts - target) < Math.abs(best.ts - target)) best = p;
    }
  }
  return best;
}

/** Root mean square of 15 minute returns, in basis points. Null with too few steps. */
export function realisedVolBps(series: PricePoint[]): number | null {
  let sum = 0;
  let n = 0;
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1];
    const b = series[i];
    if (!a || !b || a.price <= 0) continue;
    const gap = b.ts - a.ts;
    if (gap <= 0 || gap > MAX_STEP_SECS) continue;
    const r = (b.price / a.price - 1) * 10_000;
    sum += r * r;
    n++;
  }
  return n >= MIN_RETURNS ? round(Math.sqrt(sum / n), 1) : null;
}

export function historyFacts(rows: HistoryRow[]): MarketFacts["history"] {
  const moves: DayMove[] = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1];
    const b = rows[i];
    if (!a || !b || a.close <= 0) continue;
    // Only consecutive days count: a gap would turn a 2 day move into a "day".
    if (Date.parse(b.day) - Date.parse(a.day) !== DAY * 1000) continue;
    moves.push({ day: b.day, changePct: round((b.close / a.close - 1) * 100, 2) });
  }
  if (moves.length < MIN_HISTORY_DAYS) return null;
  let best = moves[0] as DayMove;
  let worst = moves[0] as DayMove;
  let abs = 0;
  for (const m of moves) {
    if (m.changePct > best.changePct) best = m;
    if (m.changePct < worst.changePct) worst = m;
    abs += Math.abs(m.changePct);
  }
  return {
    days: moves.length,
    avgDailyMovePct: round(abs / moves.length, 2),
    bestDay: best,
    worstDay: worst,
  };
}

/** Facts for one asset at the newest point of `series`. Null when there is no price at all. */
export function buildFacts(input: FactsInput): MarketFacts | null {
  const { asset, series } = input;
  const last = series[series.length - 1];
  if (!last || !(last.price > 0)) return null;

  const prev = series[series.length - 2];
  const m15 =
    prev && last.ts - prev.ts > 0 && last.ts - prev.ts <= MAX_STEP_SECS
      ? pct(last.price, prev.price)
      : null;
  const hourAgo = nearest(series, last.ts - 3600, 10 * 60);
  const dayAgo = nearest(series, last.ts - DAY, 30 * 60);
  const week =
    input.weekAgo && Math.abs(input.weekAgo.ts - (last.ts - 7 * DAY)) <= 3600
      ? input.weekAgo
      : null;

  const day = series.filter((p) => p.ts >= last.ts - DAY);
  const range24h =
    day.length >= 4
      ? {
          high: round(Math.max(...day.map((p) => p.price)), 2),
          low: round(Math.min(...day.map((p) => p.price)), 2),
        }
      : null;

  const realisedBps = realisedVolBps(day);
  // With too few steps for a realised figure, fall back to what the last single move says.
  const label =
    realisedBps !== null
      ? volatilityLabel(asset, realisedBps)
      : (marketCondition({ [asset]: m15 === null ? null : Math.abs(m15) * 100 }) ?? "normal");

  const c = input.crowd;
  const vault =
    c && c.result_mask !== null && c.result_mask !== undefined
      ? {
          legs: LEGS,
          yes: popcount(c.result_mask & ((1 << LEGS) - 1)),
          tickets: c.tickets,
          majorityRight: c.majority_right,
          decided: popcount(c.decided_mask & ((1 << LEGS) - 1)),
          crowdWrong: c.crowd_wrong === null ? null : c.crowd_wrong === 1,
        }
      : null;

  return {
    asset,
    roundId: input.roundId,
    asOf: last.ts,
    price: round(last.price, 2),
    change: {
      m15,
      h1: hourAgo && hourAgo !== last ? pct(last.price, hourAgo.price) : null,
      h24: dayAgo && dayAgo !== last ? pct(last.price, dayAgo.price) : null,
      d7: week ? pct(last.price, week.price) : null,
    },
    range24h,
    volatility: { label, realisedBps },
    vault,
    history: historyFacts(input.history),
  };
}

export interface AnchorRound {
  /** Round address. */
  round: string;
  roundId: number | null;
  lockTs: number;
}

interface SnapRow {
  price: string;
  expo: number;
  ts: number;
}

const toPoint = (r: SnapRow): PricePoint => ({ ts: r.ts, price: Number(r.price) * 10 ** r.expo });

const SERIES_SQL = `SELECT ps.price AS price, ps.expo AS expo, ps.publish_ts AS ts
  FROM round_crowd rc JOIN price_snapshots ps
    ON ps.round = rc.round AND ps.phase = 1 AND ps.feed = ?1
  WHERE rc.mode = 'classic' AND rc.state = 1 AND rc.lock_ts <= ?2 AND rc.lock_ts >= ?3
  ORDER BY rc.lock_ts ASC`;

/**
 * Read everything for both assets in one batch and build the facts. D1 calls: 1.
 * `history` rows are for the days before today, oldest first (market_history).
 */
export async function loadFacts(
  env: Pick<Env, "DB">,
  anchor: AnchorRound,
  assets: readonly MarketAsset[],
): Promise<Map<MarketAsset, MarketFacts>> {
  const out = new Map<MarketAsset, MarketFacts>();
  const sinceDay = new Date((anchor.lockTs - 32 * DAY) * 1000).toISOString().slice(0, 10);
  const today = new Date(anchor.lockTs * 1000).toISOString().slice(0, 10);
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `SELECT round_id, tickets, result_mask, decided_mask, majority_right, crowd_wrong
       FROM round_crowd WHERE round = ?1`,
    ).bind(anchor.round),
  ];
  for (const asset of assets) {
    stmts.push(
      env.DB.prepare(SERIES_SQL).bind(FEED[asset], anchor.lockTs, anchor.lockTs - 25 * 3600),
      env.DB.prepare(
        `SELECT ps.price AS price, ps.expo AS expo, ps.publish_ts AS ts
         FROM round_crowd rc JOIN price_snapshots ps
           ON ps.round = rc.round AND ps.phase = 1 AND ps.feed = ?1
         WHERE rc.mode = 'classic' AND rc.state = 1 AND rc.lock_ts <= ?2 AND rc.lock_ts >= ?3
         ORDER BY rc.lock_ts DESC LIMIT 1`,
      ).bind(FEED[asset], anchor.lockTs - 7 * DAY, anchor.lockTs - 7 * DAY - 3600),
      env.DB.prepare(
        `SELECT day, close FROM market_history WHERE asset = ?1 AND day >= ?2 AND day < ?3
         ORDER BY day ASC`,
      ).bind(asset, sinceDay, today),
    );
  }
  const res = await env.DB.batch(stmts);
  const crowd = (res[0]?.results?.[0] ?? null) as CrowdRow | null;
  assets.forEach((asset, i) => {
    const base = 1 + i * 3;
    const series = ((res[base]?.results ?? []) as unknown as SnapRow[]).map(toPoint);
    const weekRow = ((res[base + 1]?.results ?? []) as unknown as SnapRow[])[0];
    const history = (res[base + 2]?.results ?? []) as unknown as HistoryRow[];
    const facts = buildFacts({
      asset,
      roundId: crowd?.round_id ?? anchor.roundId,
      series,
      weekAgo: weekRow ? toPoint(weekRow) : null,
      crowd,
      history,
    });
    if (facts) out.set(asset, facts);
  });
  return out;
}

/** SHA-256 of the facts, hex. Same facts, same hash: a re-run changes nothing. */
export async function factsHash(facts: MarketFacts): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(facts));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
