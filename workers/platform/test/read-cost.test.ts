// D1's free tier allows 5M rows read a day, and `rounds` grows every 15 minutes for ever. These
// cron queries must read what is new, not every round that ever settled.
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { syncVaultRooms } from "../src/chat/vault";
import { derivePools } from "../src/indexer/apply";
import { reconcile } from "../src/indexer/reconcile";
import { runCrowdRollup } from "../src/insights/rollup";
import { readFeed } from "../src/leaderboards/job";
import { rollupStep } from "../src/profiles/rollup";
import { accountsRpc } from "../src/indexer/rpc";

const HISTORY = 1_000;
const NOW = 1_797_786_000;
const addr = (i: number) => `round-${String(i).padStart(5, "0")}`;

interface Read {
  sql: string;
  rows: number;
}

/** A D1 that records rows_read for every statement it runs. */
function counted(db: D1Database): { db: D1Database; reads: Read[] } {
  const reads: Read[] = [];
  const inner = new WeakMap<D1PreparedStatement, { st: D1PreparedStatement; sql: string }>();
  const note = <T>(sql: string, r: D1Result<T>): D1Result<T> => {
    expect(r.meta.rows_read).toBeTypeOf("number");
    reads.push({ sql, rows: r.meta.rows_read });
    return r;
  };
  const wrap = (sql: string, st: D1PreparedStatement): D1PreparedStatement => {
    const w = {
      bind: (...v: unknown[]) => wrap(sql, st.bind(...v)),
      all: async () => note(sql, await st.all()),
      run: async () => note(sql, await st.run()),
      first: async (column?: string) => {
        const row = note(sql, await st.all<Record<string, unknown>>()).results[0];
        if (!row) return null;
        return column === undefined ? row : row[column];
      },
      raw: () => Promise.reject(new Error("raw() is not counted")),
    } as unknown as D1PreparedStatement;
    inner.set(w, { st, sql });
    return w;
  };
  const metered = {
    prepare: (sql: string) => wrap(sql, db.prepare(sql)),
    batch: async (stmts: D1PreparedStatement[]) => {
      const list = stmts.map((s) => inner.get(s) as { st: D1PreparedStatement; sql: string });
      const out = await db.batch(list.map((x) => x.st));
      return out.map((r, i) => note(list[i]?.sql ?? "", r));
    },
  } as unknown as D1Database;
  return { db: metered, reads };
}

/** Rows read by the one statement whose text contains `part`. */
function rowsOf(reads: Read[], part: string): number {
  const hits = reads.filter((r) => r.sql.includes(part));
  expect(hits, `statements containing "${part}"`).toHaveLength(1);
  return hits[0]?.rows ?? Number.NaN;
}

beforeAll(async () => {
  const n = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${HISTORY})`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO pools (address, pool_id, creator, kind, mint, vault, stake, poster_cut_bps,
         round_secs, price_window_secs, valve_rounds, n_feeds, resolver, first_lock_ts, legs,
         carry, carry_slot, created_sig, created_slot)
       VALUES ('pool', 1, 'c', 0, 'm', 'v', 1, 0, 900, 60, 1, 2, 'r', 1, '[]', 0, 0, 's', 1)`,
    ),
    // Settled 15 minutes apart; the newest one closed 15 minutes ago.
    env.DB.prepare(
      `${n} INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts, state, has_result,
         result_mask, carry_after, closed_slot, closed_at, closed_sig)
       SELECT 'round-' || substr('00000' || i, -5), 'pool', i, ?1 - (?2 - i + 2) * 900,
         ?1 - (?2 - i + 1) * 900, 1, 1, 3, i, i * 10, ?1 - (?2 - i + 1) * 900, 'close-' || i
       FROM n`,
    ).bind(NOW, HISTORY),
    env.DB.prepare(
      "INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts, state) VALUES ('open', 'pool', ?1, ?2, ?2, 0)",
    ).bind(HISTORY + 1, NOW + 900),
    env.DB.prepare(
      "INSERT INTO indexed_txs (signature, slot, block_time, ok, source) VALUES (?1, ?2, ?3, 1, 'poll')",
    ).bind(`close-${HISTORY}`, HISTORY * 10, NOW - 900),
  ]);
});

describe("cron reads stay flat as rounds pile up", () => {
  it("leaderboards: the feed page finds its rounds without walking history", async () => {
    const { db, reads } = counted(env.DB);
    const feed = await readFeed(db, NOW);
    expect(feed.marked).toBeGreaterThan(0);
    expect(rowsOf(reads, "r.closed_sig = x.signature")).toBeLessThan(50);
  });

  it("profiles: the queue returns the queued round, oldest first", async () => {
    await env.DB.prepare(
      "INSERT INTO stats_rounds (round, tickets, pending, updated_at) VALUES (?1, 0, 2, 1), ('open', 0, 2, 0)",
    )
      .bind(addr(5))
      .run();
    const { db, reads } = counted(env.DB);
    await rollupStep(db, { now: NOW });
    expect(rowsOf(reads, "FROM stats_rounds s CROSS JOIN")).toBeLessThan(50);
  });

  it("profiles: the catch-up pass reads only the rounds still pending", async () => {
    await env.DB.prepare(
      "INSERT INTO stats_rounds (round, tickets, updated_at) SELECT address, 0, 1 FROM rounds WHERE true ON CONFLICT DO NOTHING",
    ).run();
    const { db, reads } = counted(env.DB);
    await rollupStep(db, { now: NOW, catchUp: true });
    expect(rowsOf(reads, "WHERE pending = 1")).toBeLessThan(50);
  });

  it("chat: the minute sync skips the rooms of finished vaults", async () => {
    await env.DB.prepare(
      `INSERT INTO chat_rooms (id, kind, ref, status, created_at, updated_at)
       SELECT 'vault:' || address, 'vault', address, 'closed', 1, 1 FROM rounds WHERE state = 1`,
    ).run();
    const { db, reads } = counted(env.DB);
    await syncVaultRooms({ ...env, FEATURE_CHAT: "on", DB: db }, NOW * 1000);
    expect(rowsOf(reads, "FROM chat_rooms WHERE kind = 'vault'")).toBeLessThan(50);
  });

  it("insights: the sweep reads open and recent rounds only", async () => {
    await env.DB.prepare(
      `INSERT INTO indexer_cursor (name, value, updated_at) VALUES ('insights_events', '0', 0), ('insights_backfill', '~done', 0)`,
    ).run();
    const { db, reads } = counted(env.DB);
    await runCrowdRollup(db, NOW, { sweep: true });
    expect(rowsOf(reads, "ORDER BY +lock_ts DESC")).toBeLessThan(150);
  });

  it("indexer: the pool carry comes from the newest settle", async () => {
    const { db, reads } = counted(env.DB);
    await derivePools(db, ["pool"]);
    expect(rowsOf(reads, "UPDATE pools SET carry")).toBeLessThan(50);
    const pool = await env.DB.prepare("SELECT carry, carry_slot FROM pools").first();
    expect(pool).toEqual({ carry: HISTORY, carry_slot: HISTORY * 10 });
  });

  it("indexer: reconcile reads open and flagged rounds, and still finds a flagged old one", async () => {
    await env.DB.prepare("UPDATE rounds SET needs_refresh = 1 WHERE address = ?1")
      .bind(addr(7))
      .run();
    const { db, reads } = counted(env.DB);
    const report = await reconcile(db, accountsRpc({}));
    expect(report.checkedRounds).toBe(2);
    expect(rowsOf(reads, "needs_refresh = 1\n")).toBeLessThan(50);
  });
});
