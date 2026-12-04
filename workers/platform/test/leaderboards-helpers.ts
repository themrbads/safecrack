// Seed helpers for the leaderboard tests: settled vaults and tickets straight into the indexer's
// tables, a session cookie without the sign-in dance, and Worker calls with the flag on.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { hashToken, SESSION_COOKIE } from "../src/auth/session";
import worker from "../src/index";
import { resetTableCache } from "../src/leaderboards/rebuild";
import type { Env } from "../src/lib/env";
import { clearBoardCache } from "../src/routes/leaderboards";
import { BASE } from "./helpers";

export const ON: Partial<Env> = { FEATURE_LEADERBOARDS: "on" };

const TABLES = [
  "board_entries",
  "board_meta",
  "board_flags",
  "board_cursor",
  "wallet_links",
  "faucet_buckets",
  "rounds",
  "tickets",
  "indexed_txs",
  "sessions",
  "players",
];

export async function resetBoards(): Promise<void> {
  await env.DB.batch([
    ...TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("DROP TABLE IF EXISTS profiles"),
    env.DB.prepare("DROP TABLE IF EXISTS player_stats_daily"),
  ]);
  resetTableCache();
  clearBoardCache();
}

/** Five calls, all YES. A ticket with picks = RESULT gets 5 right; each flipped bit is one wrong. */
export const RESULT = 0b11111;
/** Picks with exactly `right` of 5 correct against RESULT. */
export const picksWith = (right: number) => RESULT & ~((1 << (5 - right)) - 1) & 0b11111;

let seq = 0;
const id = (p: string) => `${p}${(++seq).toString().padStart(8, "0")}`;

export interface SeedTicket {
  owner: string;
  right: number;
  poster?: string | null;
  /** Use exactly these picks (for tails that copy a poster). */
  picks?: number;
}

/**
 * One settled vault at `closedAt` holding `tickets`, each with its own indexed transaction
 * (so the job's change feed sees them). Returns the round address and the ticket rows.
 */
export async function settledVault(
  closedAt: number,
  tickets: SeedTicket[],
  opts: { lockTs?: number; feed?: boolean } = {},
) {
  const round = id("round");
  const closeSig = id("settle");
  const lock = opts.lockTs ?? closedAt - 900;
  const stmts: D1PreparedStatement[] = [];
  const rows = tickets.map((t, i) => ({
    address: id("ticket"),
    sig: id("enter"),
    slot: closedAt * 10 + i,
    ...t,
  }));
  for (const t of rows) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO tickets (address, round, pool, owner, picks, poster, entry_sig, entry_slot, entry_at)
         VALUES (?, ?, 'pool1', ?, ?, ?, ?, ?, ?)`,
      ).bind(
        t.address,
        round,
        t.owner,
        t.picks ?? picksWith(t.right),
        t.poster ?? null,
        t.sig,
        t.slot,
        lock - 60,
      ),
    );
    if (opts.feed !== false) {
      stmts.push(
        env.DB.prepare(
          "INSERT INTO indexed_txs (signature, slot, block_time, ok, source) VALUES (?, ?, ?, 1, 'poll')",
        ).bind(t.sig, t.slot, lock - 60),
      );
    }
  }
  stmts.push(
    env.DB.prepare(
      `INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts, state, has_result, result_mask,
         closed_sig, closed_slot, closed_at) VALUES (?, 'pool1', ?, ?, ?, 1, 1, ?, ?, ?, ?)`,
    ).bind(round, seq, lock, closedAt, RESULT, closeSig, closedAt * 10 + 99, closedAt),
  );
  if (opts.feed !== false) {
    stmts.push(
      env.DB.prepare(
        "INSERT INTO indexed_txs (signature, slot, block_time, ok, source) VALUES (?, ?, ?, 1, 'poll')",
      ).bind(closeSig, closedAt * 10 + 99, closedAt),
    );
  }
  await env.DB.batch(stmts);
  return { round, tickets: rows };
}

/** `n` vaults for one wallet, each with one ticket of `right` correct calls. */
export async function play(
  owner: string,
  n: number,
  right: number,
  closedAt: number,
  extra: Partial<SeedTicket> = {},
) {
  for (let i = 0; i < n; i++) {
    await settledVault(closedAt + i * 900, [{ owner, right, ...extra }]);
  }
}

/** A signed-in session for `wallet`: returns the cookie header value. */
export async function sessionFor(wallet: string): Promise<string> {
  const token = `test-${wallet}-${seq++}`;
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO players (wallet, created_at, last_seen) VALUES (?, ?, ?)",
    ).bind(wallet, now, now),
    env.DB.prepare(
      "INSERT INTO sessions (id, wallet, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)",
    ).bind(await hashToken(token), wallet, now, now + 3600, now),
  ]);
  return `${SESSION_COOKIE}=${token}`;
}

/** Call the Worker with overrides (default: flag on). */
export async function lb(
  path: string,
  init: {
    cookie?: string;
    headers?: Record<string, string>;
    body?: unknown;
    env?: Partial<Env>;
  } = {},
): Promise<Response> {
  const ctx = createExecutionContext();
  const headers: Record<string, string> = { ...init.headers };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const req = new Request(`${BASE}${path}`, {
    method: init.body === undefined ? "GET" : "POST",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const res = await worker.fetch(
    req as Parameters<typeof worker.fetch>[0],
    { ...env, ...(init.env ?? ON) },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

/** The profiles table as profiles-stats creates it (only the columns boards read). */
export async function createProfiles(): Promise<void> {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS profiles (wallet TEXT PRIMARY KEY, handle TEXT UNIQUE,
       display_name TEXT, avatar TEXT NOT NULL DEFAULT 'ring-0',
       profile_visibility TEXT NOT NULL DEFAULT 'public', hide_from_boards INTEGER NOT NULL DEFAULT 0)`,
  ).run();
  resetTableCache();
}

/** Every stored row of a board, without updated_at, in a stable order. */
export async function boardRows(scope: string, periodKey: string) {
  const { results } = await env.DB.prepare(
    `SELECT metric, wallet, score, rank, calls, correct, tickets, perfect, streak FROM board_entries
     WHERE scope = ? AND period_key = ? ORDER BY metric, rank`,
  )
    .bind(scope, periodKey)
    .all();
  return results;
}
