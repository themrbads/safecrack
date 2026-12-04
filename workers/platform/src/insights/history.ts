// Owned by workstream: insights. Historical vault search and the round detail page (roadmap 6.4).
// Every list reads round_crowd by its (lock_ts, round) index; nothing here scans tickets.
import { type CallAsset, LEGS, legAsset, type MarketCondition } from "@safecrack/shared";
import {
  CLASSIC_LEGS,
  curveOf,
  feedAsset,
  type LegConfig,
  majorityScore,
  parseLegs,
  pattern,
  pct,
  shiftOf,
  splitOf,
} from "./crowd";

export const STATES = ["open", "settled", "void"] as const;

export interface RoundFilters {
  from?: number;
  to?: number;
  asset?: CallAsset;
  mode?: string;
  state?: number;
  result?: { care: number; value: number };
  crowd?: "wrong" | "right";
  market?: MarketCondition;
  q?: string;
}

export interface CrowdListRow {
  round: string;
  pool: string;
  round_id: number | null;
  mode: string;
  state: number;
  lock_ts: number;
  day: string | null;
  tickets: number;
  yes: string;
  majority_mask: number;
  decided_mask: number;
  consensus_mask: number;
  result_mask: number | null;
  majority_right: number | null;
  crowd_wrong: number | null;
  move_bps: string | null;
  market: string | null;
  closed_at: number | null;
  pot: number | null;
  winners: number | null;
  paid_score: number | null;
}

export const LIST_SELECT = `SELECT c.round, c.pool, c.round_id, c.mode, c.state, c.lock_ts, c.day,
  c.tickets, c.yes, c.majority_mask, c.decided_mask, c.consensus_mask, c.result_mask,
  c.majority_right, c.crowd_wrong, c.move_bps, c.market, c.closed_at,
  r.pot, r.winners, r.paid_score
  FROM round_crowd c LEFT JOIN rounds r ON r.address = c.round`;

const bit = (m: number, i: number) => ((m >> i) & 1) === 1;

/** Per-leg majority label: yes, no, tie (50/50) or null (no tickets). */
export function majorityOf(r: Pick<CrowdListRow, "tickets" | "majority_mask" | "decided_mask">) {
  return Array.from({ length: LEGS }, (_, i) =>
    r.tickets === 0
      ? null
      : bit(r.decided_mask, i)
        ? bit(r.majority_mask, i)
          ? "yes"
          : "no"
        : "tie",
  );
}

const parse = <T>(s: string | null, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** A history row as the API returns it. */
export function roundItem(r: CrowdListRow) {
  const yes = parse<number[]>(r.yes, []);
  return {
    address: r.round,
    pool: r.pool,
    roundId: r.round_id === null ? null : String(r.round_id),
    mode: r.mode,
    state: STATES[r.state] ?? "open",
    lockTs: r.lock_ts,
    day: r.day,
    tickets: r.tickets,
    yes,
    yesPct: yes.map((y) => pct(y, r.tickets)),
    majority: majorityOf(r),
    consensus: Array.from({ length: LEGS }, (_, i) => bit(r.consensus_mask, i)),
    result: r.result_mask === null ? null : pattern(r.result_mask),
    majorityRight: r.majority_right,
    calls:
      r.result_mask === null
        ? null
        : majorityScore(
            { majorityMask: r.majority_mask, decidedMask: r.decided_mask },
            r.result_mask,
          ).calls,
    crowdWrong: r.crowd_wrong === null ? null : r.crowd_wrong === 1,
    moveBps: parse<(number | null)[]>(r.move_bps, []),
    market: r.market,
    pot: r.pot === null ? null : String(r.pot),
    winners: r.winners,
    paidScore: r.paid_score,
    closedAt: r.closed_at,
  };
}

type PoolRow = { address: string; kind: number; legs: string };
/** The pool list changes only when a pool is created; keep it per isolate for a few minutes. */
const POOLS_TTL_MS = 5 * 60_000;
let poolCache: { at: number; rows: PoolRow[] } | null = null;
/** Tests reset the pools table between cases. */
export const resetPoolCache = () => {
  poolCache = null;
};

async function allPools(db: D1Database): Promise<PoolRow[]> {
  if (poolCache && Date.now() - poolCache.at < POOLS_TTL_MS) return poolCache.rows;
  const rows = (await db.prepare("SELECT address, kind, legs FROM pools").all<PoolRow>()).results;
  poolCache = { at: Date.now(), rows };
  return rows;
}

/** Pools whose questions match the asset and keyword filters. null = no pool filter needed.
 *  Pool lists travel as one JSON parameter (json_each), so any number of pools fits in D1's
 *  100 bound parameters. */
async function poolFilter(
  db: D1Database,
  f: RoundFilters,
): Promise<{ sql: string; params: string[] } | null> {
  if (!f.asset && !f.q) return null;
  const pools = await allPools(db);
  const matches = (legs: LegConfig[], kind = 0) =>
    legs.some(
      (l) =>
        (!f.asset || legAsset(l, kind) === f.asset) &&
        (!f.q || l.label.toLowerCase().includes((f.q as string).toLowerCase())),
    );
  const hit = pools.filter((p) => matches(parseLegs(p.legs), p.kind)).map((p) => p.address);
  const all = pools.map((p) => p.address);
  const inHit = "c.pool IN (SELECT value FROM json_each(?))";
  // Rounds of pools the indexer hasn't stored yet are classic vaults.
  if (!matches(CLASSIC_LEGS)) return { sql: inHit, params: [JSON.stringify(hit)] };
  if (!all.length) return null;
  return {
    sql: `(${inHit} OR c.pool NOT IN (SELECT value FROM json_each(?)))`,
    params: [JSON.stringify(hit), JSON.stringify(all)],
  };
}

/** WHERE clause for round_crowd (alias c) from the filters, without the cursor. */
export async function whereOf(
  db: D1Database,
  f: RoundFilters,
): Promise<{ sql: string; params: (string | number)[] }> {
  const where = ["c.lock_ts > 0"];
  const params: (string | number)[] = [];
  if (f.from !== undefined) {
    where.push("c.lock_ts >= ?");
    params.push(f.from);
  }
  if (f.to !== undefined) {
    where.push("c.lock_ts < ?");
    params.push(f.to);
  }
  if (f.mode) {
    where.push("c.mode = ?");
    params.push(f.mode);
  }
  if (f.state !== undefined) {
    where.push("c.state = ?");
    params.push(f.state);
  }
  if (f.result) {
    where.push("c.result_mask IS NOT NULL AND (c.result_mask & ?) = ?");
    params.push(f.result.care, f.result.value);
  }
  if (f.crowd) {
    where.push("c.crowd_wrong = ?");
    params.push(f.crowd === "wrong" ? 1 : 0);
  }
  if (f.market) {
    where.push("c.market = ?");
    params.push(f.market);
  }
  const pools = await poolFilter(db, f);
  if (pools) {
    where.push(pools.sql);
    params.push(...pools.params);
  }
  return { sql: where.join(" AND "), params };
}

export type Key = [number, string];

export function encodeKey(key: Key): string {
  return btoa(JSON.stringify(key)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** undefined = none given, null = malformed. */
export function decodeKey(raw: string | undefined): Key | undefined | null {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(atob(raw.replace(/-/g, "+").replace(/_/g, "/")));
    if (Array.isArray(v) && Number.isInteger(v[0]) && typeof v[1] === "string") return [v[0], v[1]];
  } catch {}
  return null;
}

/** Newest first. Returns one page and the cursor for the next. */
export async function searchRounds(
  db: D1Database,
  f: RoundFilters,
  limit: number,
  cursor: Key | undefined,
) {
  const w = await whereOf(db, f);
  const params = [...w.params];
  let sql = w.sql;
  if (cursor) {
    sql += " AND (c.lock_ts < ? OR (c.lock_ts = ? AND c.round < ?))";
    params.push(cursor[0], cursor[0], cursor[1]);
  }
  const rows = await db
    .prepare(`${LIST_SELECT} WHERE ${sql} ORDER BY c.lock_ts DESC, c.round DESC LIMIT ?`)
    .bind(...params, limit + 1)
    .all<CrowdListRow>();
  const page = rows.results.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(roundItem),
    nextCursor: rows.results.length > limit && last ? encodeKey([last.lock_ts, last.round]) : null,
  };
}

interface RoundRow {
  address: string;
  pool: string;
  round_id: number | null;
  lock_ts: number | null;
  end_ts: number | null;
  state: number;
  has_result: number;
  result_mask: number | null;
  pot: number | null;
  paid_score: number | null;
  winners: number | null;
  share: number | null;
  tickets: number;
  pick_counts: string;
  closed_at: number | null;
}

/** Round address, or numeric id with an optional pool. Throws "conflict" if ambiguous. */
export async function findRound(
  db: D1Database,
  id: string,
  pool: string | undefined,
): Promise<RoundRow | null | "conflict"> {
  const cols = `address, pool, round_id, lock_ts, end_ts, state, has_result, result_mask, pot,
    paid_score, winners, share, tickets, pick_counts, closed_at`;
  let rows: RoundRow[];
  if (/^\d{1,19}$/.test(id)) {
    // Numeric ids go through round_crowd_by_round_id; rounds itself has no index on round_id.
    const found = (
      await (pool
        ? db
            .prepare("SELECT round FROM round_crowd WHERE round_id = ? AND pool = ? LIMIT 2")
            .bind(Number(id), pool)
        : db.prepare("SELECT round FROM round_crowd WHERE round_id = ? LIMIT 2").bind(Number(id))
      ).all<{ round: string }>()
    ).results;
    if (found.length > 1) return "conflict";
    if (!found[0]) return null;
    rows = (
      await db
        .prepare(`SELECT ${cols} FROM rounds WHERE address = ?`)
        .bind(found[0].round)
        .all<RoundRow>()
    ).results;
  } else {
    rows = (
      await db.prepare(`SELECT ${cols} FROM rounds WHERE address = ?`).bind(id).all<RoundRow>()
    ).results;
  }
  if (rows.length > 1) return "conflict";
  return rows[0] ?? null;
}

const priceValue = (p: { price: string; expo: number }) => Number(p.price) * 10 ** p.expo;

/** Everything the round page shows. `wallet` adds that wallet's tickets in this round. */
export async function roundDetail(db: D1Database, r: RoundRow, wallet?: string) {
  const [poolRes, priceRes, bucketRes, mineRes] = await db.batch([
    db.prepare("SELECT kind, legs FROM pools WHERE address = ?").bind(r.pool),
    db
      .prepare(
        "SELECT phase, feed, price, expo, publish_ts FROM price_snapshots WHERE round = ? ORDER BY phase, feed",
      )
      .bind(r.address),
    db.prepare("SELECT bucket, tickets, yes FROM crowd_buckets WHERE round = ?").bind(r.address),
    wallet
      ? db
          .prepare(
            `SELECT address, picks, poster, entry_sig, entry_at, outcome, payout_owner FROM tickets
             WHERE round = ? AND owner = ? AND entry_sig IS NOT NULL LIMIT 20`,
          )
          .bind(r.address, wallet)
      : db.prepare("SELECT 1 WHERE 0"),
  ]);
  const pool = ((poolRes?.results ?? []) as { kind: number; legs: string }[])[0];
  const legs = parseLegs(pool?.legs ?? null);
  const prices = (priceRes?.results ?? []) as {
    phase: number;
    feed: number;
    price: string;
    expo: number;
    publish_ts: number;
  }[];
  const buckets = (
    (bucketRes?.results ?? []) as { bucket: number; tickets: number; yes: string }[]
  ).map((b) => ({ bucket: b.bucket, tickets: b.tickets, yes: parse<number[]>(b.yes, []) }));
  const counts = parse<number[]>(r.pick_counts, []);
  const split = splitOf(counts);
  const result = r.has_result && r.result_mask !== null ? r.result_mask : null;
  const score = result === null ? null : majorityScore(split, result);
  const majority = majorityOf({
    tickets: split.tickets,
    majority_mask: split.majorityMask,
    decided_mask: split.decidedMask,
  });
  const point = (phase: number, feed: number) => {
    const p = prices.find((x) => x.phase === phase && x.feed === feed);
    return p
      ? { price: p.price, expo: p.expo, value: priceValue(p), publishTs: p.publish_ts }
      : null;
  };
  const feeds = [...new Set(prices.map((p) => p.feed))].sort();
  return {
    address: r.address,
    pool: r.pool,
    roundId: r.round_id === null ? null : String(r.round_id),
    state: STATES[r.state] ?? "open",
    lockTs: r.lock_ts,
    endTs: r.end_ts,
    closedAt: r.closed_at,
    questions: legs.map((l, i) => ({
      n: i + 1,
      label: l.label,
      asset: legAsset(l, pool?.kind ?? 0),
      kind: l.kind,
      bps: l.bps,
      result: result === null ? null : bit(result, i) ? "yes" : "no",
    })),
    prices: feeds.map((feed) => {
      const start = point(0, feed);
      const end = point(1, feed);
      return {
        feed,
        asset: feedAsset(feed),
        start,
        end,
        moveBps:
          start && end && start.value !== 0
            ? Math.round(((end.value - start.value) / start.value) * 10_000)
            : null,
      };
    }),
    crowd: {
      tickets: split.tickets,
      legs: split.yes.map((y, i) => ({
        yes: y,
        no: split.tickets - y,
        yesPct: pct(y, split.tickets),
        majority: majority[i],
        consensus: bit(split.consensusMask, i),
        majorityRight:
          result === null || !bit(split.decidedMask, i)
            ? null
            : bit(split.majorityMask, i) === bit(result, i),
      })),
      majorityRight: score?.right ?? null,
      calls: score?.calls ?? null,
      crowdWrong: score === null ? null : score.wrong,
      curve: curveOf(buckets),
      shift: shiftOf(buckets),
    },
    outcome: {
      result: result === null ? null : pattern(result),
      resultMask: result,
      pot: r.pot === null ? null : String(r.pot),
      winners: r.winners,
      share: r.share === null ? null : String(r.share),
      paidScore: r.paid_score,
    },
    mine: (
      (mineRes?.results ?? []) as {
        address: string;
        picks: number;
        poster: string | null;
        entry_sig: string;
        entry_at: number | null;
        outcome: string | null;
        payout_owner: number | null;
      }[]
    ).map((t) => ({
      address: t.address,
      picks: t.picks,
      pattern: pattern(t.picks),
      poster: t.poster,
      entrySig: t.entry_sig,
      entryAt: t.entry_at,
      outcome: t.outcome,
      payout: t.payout_owner === null ? null : String(t.payout_owner),
      score: result === null ? null : LEGS - popcount((t.picks ^ result) & 0b11111),
    })),
  };
}

function popcount(n: number): number {
  let c = 0;
  for (let x = n; x; x &= x - 1) c++;
  return c;
}
