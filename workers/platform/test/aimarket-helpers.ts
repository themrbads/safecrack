// Fixtures for the market brief tests: classic vaults with end prices, written straight into the
// indexer's and insights' tables the way their jobs write them.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import worker from "../src/index";
import type { Env } from "../src/lib/env";
import { BASE, randomAddress } from "./helpers";

/** 2026-11-12 00:00 UTC. */
export const T = 1_793_577_600 + 10 * 86_400;
export const ROUND = 900;

export interface SeedVault {
  address: string;
  roundId: number;
  lockTs: number;
}

/**
 * `n` settled classic vaults ending at `lastLock`, 15 minutes apart. `sol(i)` and `btc(i)` give the
 * end price of vault i (0 = oldest). Prices are written as Pyth does: integer with an exponent.
 */
export async function seedVaults(
  n: number,
  opts: {
    lastLock?: number;
    sol?: (i: number) => number;
    btc?: (i: number) => number;
    mode?: string;
    state?: number;
    resultMask?: number;
  } = {},
): Promise<SeedVault[]> {
  const lastLock = opts.lastLock ?? T + 5 * 3600;
  const sol = opts.sol ?? ((i) => 140 + i * 0.01);
  const btc = opts.btc ?? ((i) => 98_000 + i * 5);
  const vaults: SeedVault[] = [];
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < n; i++) {
    const lockTs = lastLock - (n - 1 - i) * ROUND;
    const address = randomAddress();
    vaults.push({ address, roundId: 1000 + i, lockTs });
    stmts.push(
      env.DB.prepare(
        `INSERT INTO round_crowd (round, pool, round_id, mode, state, lock_ts, day, tickets, yes,
           majority_mask, decided_mask, consensus_mask, result_mask, majority_right, crowd_wrong,
           updated_at)
         VALUES (?1, 'pool', ?2, ?3, ?4, ?5, '2026-11-12', 7, '[4,3,5,2,6]', 21, 31, 4, ?6, 4, 1, ?5)`,
      ).bind(
        address,
        1000 + i,
        opts.mode ?? "classic",
        opts.state ?? 1,
        lockTs,
        opts.resultMask ?? 19,
      ),
    );
    for (const [feed, price] of [
      [0, sol(i)],
      [1, btc(i)],
    ] as const) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO price_snapshots (round, phase, feed, price, expo, publish_ts)
           VALUES (?1, 1, ?2, ?3, -8, ?4)`,
        ).bind(address, feed, String(Math.round(price * 1e8)), lockTs + ROUND),
      );
    }
  }
  for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
  return vaults;
}

export async function clearMarket(): Promise<void> {
  await env.DB.batch(
    ["round_crowd", "price_snapshots", "market_summaries", "market_history", "ai_job_state"].map(
      (t) => env.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
}

/** GET through the Worker with some env vars changed (flags). */
export async function getWithEnv(path: string, overrides: Partial<Env> = {}): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}${path}`) as Parameters<typeof worker.fetch>[0],
    { ...env, ...overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

/** An Env whose D1 counts every call (a batch is one), for the job cap tests. */
export function countingEnv(over: Partial<Env> = {}): { env: Env; calls: () => number } {
  let n = 0;
  type Wrapped = { __raw: D1PreparedStatement } & Record<string, unknown>;
  const count = <T>(v: T): T => {
    n++;
    return v;
  };
  const wrap = (s: D1PreparedStatement): Wrapped => ({
    __raw: s,
    bind: (...a: unknown[]) => wrap(s.bind(...a)),
    first: (...a: unknown[]) => count((s.first as (...x: unknown[]) => unknown)(...a)),
    all: () => count(s.all()),
    run: () => count(s.run()),
    raw: (...a: unknown[]) => count((s.raw as (...x: unknown[]) => unknown)(...a)),
  });
  const db = {
    prepare: (sql: string) => wrap(env.DB.prepare(sql)),
    batch: (stmts: Wrapped[]) => count(env.DB.batch(stmts.map((s) => s.__raw ?? s))),
  } as unknown as D1Database;
  return { env: { ...env, ...over, DB: db }, calls: () => n };
}
