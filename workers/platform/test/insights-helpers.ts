// Fixtures for the insights tests: a pool, rounds, tickets, prices and chain events written
// straight into the indexer's tables, the same shape the indexer writes.
import { env } from "cloudflare:test";
import { hashToken } from "../src/auth/session";
import { CLASSIC_LEGS } from "../src/insights/crowd";
import { resetPoolCache } from "../src/insights/history";
import { randomAddress, randomSignature } from "./helpers";

export const POOL = randomAddress();
/** 2026-11-02 00:00 UTC: far enough back that export ranges ending before now are final. */
export const T0 = 1_793_577_600;
export const ROUND_SECS = 900;

/** Deterministic random numbers (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SeedRound {
  address: string;
  roundId: number;
  lockTs: number;
  state: number;
  result: number | null;
  tickets: { address: string; owner: string; picks: number; entryAt: number }[];
}

export const ROLLUP_TABLES = ["round_crowd", "crowd_buckets", "crowd_daily", "export_cache"];

export async function resetAll(): Promise<void> {
  await env.DB.batch(
    [
      "pools",
      "rounds",
      "tickets",
      "price_snapshots",
      "chain_events",
      "indexer_cursor",
      "sessions",
      "players",
      "profiles",
      ...ROLLUP_TABLES,
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
  resetPoolCache();
}

/** A profiles row (profiles-stats' table) with the given visibility switches. */
export async function setProfile(
  wallet: string,
  v: { wallet?: "public" | "hidden"; profile?: "public" | "private" },
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT OR REPLACE INTO profiles (wallet, wallet_visibility, profile_visibility, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(wallet, v.wallet ?? "public", v.profile ?? "public", now, now)
    .run();
}

/** `n` settled-looking tickets for one wallet in one round (for export paging). */
export async function insertTickets(wallet: string, round: string, n: number): Promise<void> {
  const stmts = Array.from({ length: n }, (_, i) =>
    env.DB.prepare(
      `INSERT INTO tickets (address, round, pool, owner, picks, payer, entry_sig, entry_slot, entry_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      randomAddress(),
      round,
      POOL,
      wallet,
      i % 32,
      wallet,
      randomSignature(),
      5_000 + i,
      T0 + i,
    ),
  );
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
}

export async function insertPool(): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO pools (address, pool_id, creator, kind, mint, vault, stake, poster_cut_bps,
       round_secs, price_window_secs, valve_rounds, n_feeds, resolver, first_lock_ts, legs,
       created_sig, created_slot)
     VALUES (?, 1, ?, 0, ?, ?, 5000000, 500, 900, 180, 8, 2, ?, ?, ?, ?, 1)`,
  )
    .bind(
      POOL,
      randomAddress(),
      randomAddress(),
      randomAddress(),
      randomAddress(),
      T0,
      JSON.stringify(CLASSIC_LEGS),
      randomSignature(),
    )
    .run();
}

/** Build `n` rounds from round id `first`, with tickets from `wallets` (random picks). */
export function makeRounds(
  n: number,
  opts: { seed?: number; first?: number; wallets?: string[]; maxTickets?: number } = {},
): SeedRound[] {
  const rand = rng(opts.seed ?? 1);
  const wallets = opts.wallets ?? Array.from({ length: 6 }, () => randomAddress());
  const first = opts.first ?? 1;
  return Array.from({ length: n }, (_, k) => {
    const roundId = first + k;
    const lockTs = T0 + roundId * ROUND_SECS;
    const count = Math.floor(rand() * ((opts.maxTickets ?? 9) + 1));
    const state = k === n - 1 ? 0 : rand() < 0.1 ? 2 : 1;
    return {
      address: randomAddress(),
      roundId,
      lockTs,
      state,
      result: state === 1 ? Math.floor(rand() * 32) : null,
      tickets: Array.from({ length: count }, () => ({
        address: randomAddress(),
        owner: wallets[Math.floor(rand() * wallets.length)] as string,
        picks: Math.floor(rand() * 32),
        entryAt: lockTs - 1 - Math.floor(rand() * 2400),
      })),
    };
  });
}

/** Write rounds the way the indexer does, plus one chain event per ticket and per settle. */
export async function insertRounds(rounds: SeedRound[], withEvents = true): Promise<void> {
  const db = env.DB;
  const stmts: D1PreparedStatement[] = [];
  for (const r of rounds) {
    const counts = new Array<number>(32).fill(0);
    for (const t of r.tickets) counts[t.picks] = (counts[t.picks] ?? 0) + 1;
    stmts.push(
      db
        .prepare(
          `INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts, state, has_result, result_mask,
             pot, paid_score, winners, tickets, pick_counts, closed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 255, 0, ?, ?, ?)
           ON CONFLICT(address) DO UPDATE SET state = excluded.state, has_result = excluded.has_result,
             result_mask = excluded.result_mask, tickets = excluded.tickets,
             pick_counts = excluded.pick_counts, closed_at = excluded.closed_at`,
        )
        .bind(
          r.address,
          POOL,
          r.roundId,
          r.lockTs,
          r.lockTs + ROUND_SECS,
          r.state,
          r.result === null ? 0 : 1,
          r.result,
          r.tickets.length * 5_000_000,
          r.tickets.length,
          JSON.stringify(counts),
          r.state === 0 ? null : r.lockTs + ROUND_SECS + 30,
        ),
    );
    r.tickets.forEach((t, i) => {
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO tickets (address, round, pool, owner, picks, payer, entry_sig,
               entry_slot, entry_at, outcome)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            t.address,
            r.address,
            POOL,
            t.owner,
            t.picks,
            t.owner,
            randomSignature(),
            r.roundId * 1000 + i,
            t.entryAt,
            r.state === 1 ? (t.picks === r.result ? "won" : "lost") : null,
          ),
      );
      if (withEvents) stmts.push(event(r.address, "TicketConfirmed"));
    });
    if (r.state !== 0) {
      for (const [phase, feed, price] of [
        [0, 0, 6_600_000_000 + r.roundId * 1000],
        [1, 0, 6_600_000_000 + r.roundId * 1000 + ((r.roundId % 7) - 3) * 900_000],
        [0, 1, 5_200_000_000_000 + r.roundId],
        [1, 1, 5_200_000_000_000 + r.roundId + ((r.roundId % 5) - 2) * 300_000_000],
      ] as const) {
        stmts.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO price_snapshots (round, phase, feed, price, expo, publish_ts)
               VALUES (?, ?, ?, ?, -8, ?)`,
            )
            .bind(r.address, phase, feed, String(price), r.lockTs + phase * ROUND_SECS),
        );
      }
      if (withEvents) stmts.push(event(r.address, r.state === 1 ? "VaultSettled" : "VaultVoided"));
    }
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

function event(round: string, type: string): D1PreparedStatement {
  const id = `${randomSignature()}:0:${type}`;
  return env.DB.prepare(
    `INSERT INTO chain_events (id, type, occurred_at, pool, round, envelope) VALUES (?, ?, ?, ?, ?, '{}')`,
  ).bind(id, type, new Date().toISOString(), POOL, round);
}

/** Every rollup row, sorted, without updated_at, so two runs can be compared with toEqual. */
export async function rollupSnapshot(): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const t of ["round_crowd", "crowd_buckets", "crowd_daily"]) {
    const rows = await env.DB.prepare(`SELECT * FROM ${t}`).all();
    out[t] = rows.results
      .map((r) => {
        const { updated_at: _u, ...rest } = r as Record<string, unknown>;
        return rest;
      })
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  return out;
}

/** A signed-in session cookie for `wallet`, written straight into D1. */
export async function sessionFor(wallet: string): Promise<string> {
  const token = `test-token-${wallet}`;
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO players (wallet, created_at, last_seen) VALUES (?, ?, ?)",
    ).bind(wallet, now, now),
    env.DB.prepare(
      "INSERT OR REPLACE INTO sessions (id, wallet, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)",
    ).bind(await hashToken(token), wallet, now, now + 3600, now),
  ]);
  return `__Host-sc_session=${token}`;
}
