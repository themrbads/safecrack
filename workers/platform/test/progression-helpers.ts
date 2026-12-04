// Test helpers for progression: seed the indexer's read model directly and run the evaluator.
import { env } from "cloudflare:workers";
import { hashToken } from "../src/auth/session";
import {
  evaluateRounds,
  findDirtyRounds,
  nextCursor,
  resetCaches,
} from "../src/progression/evaluate";
import { deployment } from "../src/lib/game/deployment";
import { randomAddress, randomSignature } from "./helpers";

/** A deployed pool: only those count for progression. */
export const POOL = deployment.cryptoPool.address;
/** The other player every round needs (a round counts with at least 2 wallets). */
export const FILLER = randomAddress();
/** SOL up, BTC up, SOL beats BTC, SOL moves, BTC moves: 2 SOL calls and 2 BTC calls a ticket. */
export const LEGS = [
  { kind: 0, a: 0, b: 0, bps: 0, label: "SOL ends higher" },
  { kind: 0, a: 1, b: 0, bps: 0, label: "BTC ends higher" },
  { kind: 1, a: 0, b: 1, bps: 0, label: "SOL beats BTC" },
  { kind: 2, a: 0, b: 0, bps: 17, label: "SOL moves" },
  { kind: 2, a: 1, b: 0, bps: 13, label: "BTC moves" },
];

export const PROGRESSION_TABLES = [
  "xp_ledger",
  "player_progress",
  "achievements_earned",
  "progression_periods",
  "progression_rounds",
  "progression_cursor",
  "progression_events",
];

export async function resetAll(): Promise<void> {
  resetCaches();
  await env.DB.batch(
    [...PROGRESSION_TABLES, "tickets", "rounds", "pools", "sessions", "players"].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
  await env.DB.prepare(
    `INSERT INTO pools (address, pool_id, creator, kind, mint, vault, stake, poster_cut_bps, round_secs,
       price_window_secs, valve_rounds, n_feeds, resolver, first_lock_ts, legs, created_sig, created_slot)
     VALUES (?, 1, ?, 0, ?, ?, 5000000, 1000, 900, 90, 0, 2, ?, 0, ?, ?, 1)`,
  )
    .bind(
      POOL,
      randomAddress(),
      randomAddress(),
      randomAddress(),
      randomAddress(),
      JSON.stringify(LEGS),
      randomSignature(),
    )
    .run();
}

export const at = (iso: string) => Date.parse(iso) / 1000;

/** Picks that get exactly `n` of 5 right against `mask`. */
export function picksFor(mask: number, n: number): number {
  let p = mask;
  for (let i = 0; i < 5 - n; i++) p ^= 1 << i;
  return p & 31;
}

let roundSeq = 1;
let slotSeq = 1000;

export interface SeedTicket {
  owner: string | null;
  score?: number;
  picks?: number | null;
  poster?: string | null;
}

/** A settled (or void) round that closed at `time`, with tickets. Returns the round address. */
export async function seedRound(
  time: number,
  tickets: SeedTicket[],
  opts: {
    state?: number;
    mask?: number;
    address?: string;
    pool?: string;
    solo?: boolean;
    nullMask?: boolean;
  } = {},
): Promise<string> {
  // A round counts with at least two wallets, so add one more player unless the test is about that.
  const owners = new Set(tickets.map((t) => t.owner).filter(Boolean));
  if (!opts.solo && owners.size < 2) tickets = [...tickets, { owner: FILLER, score: 2 }];
  const pool = opts.pool ?? POOL;
  const address = opts.address ?? randomAddress();
  const state = opts.state ?? 1;
  const mask = opts.mask ?? 0b10110;
  const id = roundSeq++;
  const stmts = [
    env.DB.prepare(
      `INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts, state, has_result, result_mask, tickets,
         closed_sig, closed_slot, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      address,
      pool,
      id,
      time - 900,
      time - 10,
      state,
      state === 1 ? 1 : 0,
      state === 1 && !opts.nullMask ? mask : null,
      tickets.length,
      randomSignature(),
      slotSeq++,
      time,
    ),
    ...tickets.map((t) =>
      env.DB.prepare(
        `INSERT INTO tickets (address, round, pool, owner, picks, poster, entry_sig, entry_slot, outcome)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        randomAddress(),
        address,
        pool,
        t.owner,
        t.picks !== undefined ? t.picks : picksFor(mask, t.score ?? 3),
        t.poster ?? null,
        t.owner ? randomSignature() : null,
        t.owner ? slotSeq++ : null,
        state === 1 ? "lost" : "refunded",
      ),
    ),
  ];
  await env.DB.batch(stmts);
  return address;
}

/** One cron tick without the flag check: find, evaluate, move the cursor. */
export async function tick(now: number, db: D1Database = env.DB) {
  const dirty = await findDirtyRounds(db, now);
  const res = await evaluateRounds(db, dirty.rounds, now);
  const next = nextCursor(dirty, res.done, now);
  await db
    .prepare(
      `INSERT INTO progression_cursor (name, value, updated_at) VALUES ('crawl', ?, ?)
     ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(next ? JSON.stringify(next) : null, now)
    .run();
  return res;
}

/**
 * A D1 handle that counts the calls that reach the database (each query, and a batch as one),
 * which is what the Workers free plan limits to 50 subrequests per invocation.
 */
export function countingDb(): { db: D1Database; calls: () => number } {
  let n = 0;
  const wrapStmt = (st: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(st, {
      get(target, prop) {
        if (prop === "bind") return (...args: unknown[]) => wrapStmt(target.bind(...args));
        if (prop === "all" || prop === "first" || prop === "run" || prop === "raw")
          return (...args: unknown[]) => {
            n++;
            const fn = (target as unknown as Record<string, (...a: unknown[]) => unknown>)[
              prop as string
            ] as (...a: unknown[]) => unknown;
            return fn.apply(target, args);
          };
        if (prop === "__real") return target;
        return Reflect.get(target, prop).bind?.(target) ?? Reflect.get(target, prop);
      },
    });
  const real = (st: D1PreparedStatement) =>
    (st as unknown as { __real?: D1PreparedStatement }).__real ?? st;
  const db = new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare") return (sql: string) => wrapStmt(target.prepare(sql));
      if (prop === "batch")
        return (stmts: D1PreparedStatement[]) => {
          n++;
          return target.batch(stmts.map(real));
        };
      const v = Reflect.get(target, prop);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  return { db, calls: () => n };
}

/** Run evaluator ticks at `now` until nothing is left (like the cron, minute after minute). */
export async function runUntilIdle(now: number, maxTicks = 200): Promise<number> {
  let ticks = 0;
  for (; ticks < maxTicks; ticks++) {
    const res = await tick(now);
    if (!res.rounds) {
      // The crawl may be mid-cycle: one more full pass must find nothing.
      const again = await tick(now);
      if (!again.rounds) break;
    }
  }
  return ticks;
}

/** Every derived progression row, without wall-clock columns, for toEqual comparisons. */
export type ProgressionSnapshot = Record<
  "xp_ledger" | "achievements_earned" | "progression_periods" | "player_progress",
  unknown[]
>;

export async function progressionSnapshot(): Promise<ProgressionSnapshot> {
  const q = {
    xp_ledger:
      "SELECT id, wallet, source, source_id, amount, reason, signature, rules_version, created_at FROM xp_ledger WHERE source != 'quest'",
    achievements_earned: "SELECT * FROM achievements_earned",
    progression_periods: "SELECT * FROM progression_periods",
    player_progress:
      "SELECT wallet, xp_total, xp_derived, xp_quests, level, rules_version, last_time, last_round, rounds, calls, correct, win_streak, best_win_streak, day_streak, best_day_streak, last_day, freezes, state FROM player_progress",
  };
  const out = {} as ProgressionSnapshot;
  for (const [name, sql] of Object.entries(q) as [keyof ProgressionSnapshot, string][]) {
    const rows = await env.DB.prepare(sql).all();
    out[name] = rows.results.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  return out;
}

export async function wipeProgression(): Promise<void> {
  resetCaches();
  await env.DB.batch(PROGRESSION_TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
}

/** A signed-in session for `wallet`; returns the cookie header. */
export async function sessionFor(wallet: string): Promise<string> {
  const token = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO players (wallet, created_at, last_seen) VALUES (?, ?, ?)",
    ).bind(wallet, now, now),
    env.DB.prepare(
      "INSERT INTO sessions (id, wallet, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)",
    ).bind(await hashToken(token), wallet, now, now + 3600, now),
  ]);
  return `__Host-sc_session=${token}`;
}
