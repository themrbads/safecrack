// Owned by workstream: solana-extras. Reads the two Pyth accounts in ONE getMultipleAccounts call
// (the same accounts the program reads at settle time) and keeps one `oracle_health` row per
// feed. One RPC call + one D1 batch = 2 subrequests, and 2 row writes per run.
import { log } from "../lib/log";
import type { Rpc } from "../indexer/rpc";
import {
  base64ToBytes,
  type HealthRow,
  OracleParseError,
  ORACLE_FEEDS,
  parsePriceUpdate,
} from "./feeds";

export interface CheckResult {
  rows: HealthRow[];
  /** True when the RPC call itself failed (every feed keeps its last value). */
  rpcFailed: boolean;
}

const COLUMNS =
  "feed, symbol, price, conf, expo, publish_ts, slot, read_state, checked_at, last_ok_at, gap_since";

export async function loadHealth(db: D1Database): Promise<HealthRow[]> {
  const res = await db
    .prepare(`SELECT ${COLUMNS} FROM oracle_health ORDER BY feed`)
    .all<HealthRow>();
  return res.results;
}

/**
 * Reads both feeds and writes the outcome. When the RPC fails or an account is unusable the last
 * good price stays in the row (marked `error` or `missing`) so the panel keeps showing it as
 * stale instead of going blank; `gap_since` remembers when the trouble started.
 */
export async function checkOracles(db: D1Database, rpc: Rpc, now: number): Promise<CheckResult> {
  const before = new Map((await loadHealth(db)).map((r) => [r.feed, r]));
  let values: (string | null)[] | null = null;
  let slot: number | null = null;
  try {
    const read = await rpc.getMultipleAccounts(
      ORACLE_FEEDS.map((f) => f.account),
      "confirmed",
    );
    values = read.values;
    slot = read.slot;
  } catch (err) {
    log("warn", "oracle.rpc_failed", { err: String(err) });
  }

  const rows: HealthRow[] = ORACLE_FEEDS.map((f, i) => {
    const prev = before.get(f.feed);
    const carry = {
      feed: f.feed,
      symbol: f.symbol,
      price: prev?.price ?? null,
      conf: prev?.conf ?? null,
      expo: prev?.expo ?? null,
      publish_ts: prev?.publish_ts ?? null,
      slot: prev?.slot ?? null,
      checked_at: now,
      last_ok_at: prev?.last_ok_at ?? null,
      gap_since: prev?.gap_since ?? now,
    };
    if (values === null) return { ...carry, read_state: "error" as const };
    const raw = values[i];
    if (raw === null || raw === undefined) return { ...carry, read_state: "missing" as const };
    try {
      const p = parsePriceUpdate(base64ToBytes(raw), f.feedId);
      return {
        feed: f.feed,
        symbol: f.symbol,
        price: p.price.toString(),
        conf: p.conf.toString(),
        expo: p.expo,
        publish_ts: p.publishTs,
        slot,
        read_state: "ok" as const,
        checked_at: now,
        last_ok_at: now,
        gap_since: null,
      };
    } catch (err) {
      if (err instanceof OracleParseError)
        log("warn", "oracle.unusable", { feed: f.symbol, reason: err.reason });
      else throw err;
      return { ...carry, read_state: "missing" as const };
    }
  });

  for (const r of rows) {
    if (r.read_state !== "ok" && before.get(r.feed)?.read_state !== r.read_state) {
      log("warn", "oracle.gap", { feed: r.symbol, state: r.read_state, since: r.gap_since });
    }
  }

  await db.batch(
    rows.map((r) =>
      db
        .prepare(
          `INSERT INTO oracle_health (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(feed) DO UPDATE SET symbol = excluded.symbol, price = excluded.price,
             conf = excluded.conf, expo = excluded.expo, publish_ts = excluded.publish_ts,
             slot = excluded.slot, read_state = excluded.read_state,
             checked_at = excluded.checked_at, last_ok_at = excluded.last_ok_at,
             gap_since = excluded.gap_since`,
        )
        .bind(
          r.feed,
          r.symbol,
          r.price,
          r.conf,
          r.expo,
          r.publish_ts,
          r.slot,
          r.read_state,
          r.checked_at,
          r.last_ok_at,
          r.gap_since,
        ),
    ),
  );
  return { rows, rpcFailed: values === null };
}
