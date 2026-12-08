// Fixtures for the analytics tests: a 20-player history written straight into the indexer's and
// the app's tables, and a plain-JS reference of what the rollup should compute from it.
import { env } from "cloudflare:test";
import { dayKey } from "@safecrack/shared";
import { addDays, dayStart, mondayOf } from "../src/analytics/days";
import { randomAddress } from "./helpers";
import { T0 } from "./insights-helpers";

/** Day 0 of the fixture: 2026-11-02, a Monday. */
export const D0 = dayKey(T0);
export const day = (n: number) => addDays(D0, n);
export const TODAY_N = 40;
export const NOW = dayStart(day(TODAY_N)) + 12 * 3600;
export const POOL_A = randomAddress();

/** Active day offsets per wallet. Cohorts by first day: week 0 = 8 players, week 1 = 5, week 2 = 4, week 3 = 3. */
export const PLAN: number[][] = [
  [0, 1, 7, 8, 30],
  [0, 1, 7],
  [0, 1],
  [0],
  [2, 3, 9, 32],
  [2, 3],
  [2],
  [2],
  [7, 8, 9],
  [8, 9],
  [8],
  [9],
  [10, 11, 12, 13],
  [14, 15],
  [14],
  [15],
  [16],
  [21, 22],
  [22],
  [25],
];
export const WALLETS = PLAN.map(() => randomAddress());
/** Two sign-ins that never played (week 0). */
export const LURKERS = [randomAddress(), randomAddress()];

const firstOf = (i: number) => Math.min(...(PLAN[i] as number[]));

export async function resetAnalyticsTables(): Promise<void> {
  await env.DB.batch(
    [
      "analytics_daily",
      "analytics_player_days",
      "analytics_players",
      "analytics_state",
      "analytics_eval_runs",
      "tickets",
      "rounds",
      "round_crowd",
      "sessions",
      "players",
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
}

/** One ticket per wallet per active day, one round per day holding that day's tickets. */
export async function seedFixture(): Promise<void> {
  const stmts: D1PreparedStatement[] = [];
  const perDay = new Map<number, number>();
  PLAN.forEach((days, i) => {
    for (const d of days) perDay.set(d, (perDay.get(d) ?? 0) + 1);
    stmts.push(
      env.DB.prepare(
        "INSERT OR IGNORE INTO players (wallet, created_at, last_seen) VALUES (?, ?, ?)",
      ).bind(WALLETS[i], dayStart(day(firstOf(i))) + 10, dayStart(day(firstOf(i))) + 10),
    );
  });
  for (const w of LURKERS) {
    stmts.push(
      env.DB.prepare(
        "INSERT OR IGNORE INTO players (wallet, created_at, last_seen) VALUES (?, ?, ?)",
      ).bind(w, dayStart(day(3)) + 10, dayStart(day(3)) + 10),
    );
  }
  for (const [d, n] of perDay) {
    const round = `round-${d}`;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts, state, tickets) VALUES (?, ?, ?, ?, ?, 1, ?)`,
      ).bind(round, POOL_A, d + 1, dayStart(day(d)) + 20 * 3600, dayStart(day(d)) + 21 * 3600, n),
    );
  }
  PLAN.forEach((days, i) => {
    for (const d of days) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO tickets (address, round, pool, owner, picks, entry_at) VALUES (?, ?, ?, ?, ?, ?)`,
        ).bind(
          `t-${i}-${d}`,
          `round-${d}`,
          POOL_A,
          WALLETS[i],
          i % 32,
          dayStart(day(d)) + 3600 + i,
        ),
      );
    }
  });
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
}

export const cell = (week: number) => addDays(mondayOf(D0), 7 * week);

/** What the rollup must compute, worked out in plain JS from PLAN. */
export function reference(todayN = TODAY_N) {
  const active = (i: number, d: number) => (PLAN[i] as number[]).includes(d);
  const dayN = (d: number) => PLAN.filter((_, i) => active(i, d)).length;
  const window = (d: number, span: number) =>
    PLAN.filter((p) => p.some((x) => x <= d && x > d - span)).length;
  const first = PLAN.map((_, i) => firstOf(i));
  const week = (d: number) => Math.floor((d + 0) / 7);
  const cohorts = new Map<number, number[]>();
  for (const [i, f] of first.entries()) cohorts.set(week(f), [...(cohorts.get(week(f)) ?? []), i]);
  const retention = (members: number[], n: number) => {
    const eligible = members.filter((i) => first[i]! + n < todayN);
    return {
      base: eligible.length,
      retained: eligible.filter((i) => active(i, first[i]! + n)).length,
    };
  };
  const last = PLAN.map((p) => Math.max(...p));
  return {
    dau: dayN,
    wau: (d: number) => window(d, 7),
    mau: (d: number) => window(d, 30),
    fresh: (d: number) => first.filter((f) => f === d).length,
    cohorts,
    retention,
    active14: last.filter((l) => l > todayN - 14).length,
    churned14: last.filter((l) => l <= todayN - 14).length,
    sessions: (i: number) => PLAN[i]!.length,
  };
}

/** Everything the rollup wrote, in a stable order, for equality checks. */
export async function dumpAnalytics(): Promise<unknown> {
  const q = async (sql: string) => (await env.DB.prepare(sql).all()).results;
  return {
    daily: await q("SELECT day, metric, dim, value FROM analytics_daily ORDER BY day, metric, dim"),
    days: await q("SELECT wallet, day FROM analytics_player_days ORDER BY wallet, day"),
    players: await q("SELECT wallet, first_day, last_day FROM analytics_players ORDER BY wallet"),
  };
}

/**
 * A D1 wrapper that counts calls (a batch is one) and can fail a batch on demand. Statements are
 * patched in place, not proxied, because `batch` only accepts the real objects.
 */
export function countingDb(db: D1Database, failBatch?: (sql: string[]) => boolean) {
  const seen = { calls: 0, failed: 0, sql: [] as string[] };
  const sqlOf = new WeakMap<object, string>();
  const patch = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
    sqlOf.set(stmt, sql);
    const s = stmt as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const m of ["all", "run", "first", "raw"] as const) {
      const orig = s[m]!.bind(stmt);
      s[m] = (...a: unknown[]) => {
        seen.calls++;
        seen.sql.push(sql);
        return orig(...a);
      };
    }
    const bind = s.bind!.bind(stmt);
    s.bind = (...a: unknown[]) => patch(bind(...a) as D1PreparedStatement, sql);
    return stmt;
  };
  const wrapped = {
    prepare: (sql: string) => patch(db.prepare(sql), sql),
    batch: (stmts: D1PreparedStatement[]) => {
      seen.calls++;
      const sqls = stmts.map((x) => sqlOf.get(x) ?? "");
      seen.sql.push(...sqls);
      if (failBatch?.(sqls)) {
        seen.failed++;
        return Promise.reject(new Error("D1 unavailable"));
      }
      return db.batch(stmts);
    },
  };
  return { db: wrapped as unknown as D1Database, seen };
}
