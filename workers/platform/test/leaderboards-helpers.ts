// Seed helpers for the leaderboard tests: settled vaults and tickets straight into the indexer's
// tables, a session cookie without the sign-in dance, and Worker calls with the flag on.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { hashToken, SESSION_COOKIE } from "../src/auth/session";
import worker from "../src/index";
import type { Period } from "../src/leaderboards/periods";
import { GLOBAL, rebuildBoard, refreshDay } from "../src/leaderboards/rebuild";
import type { Env } from "../src/lib/env";
import { clearCardCache } from "../src/profiles/cards";
import { clearBoardCache } from "../src/routes/leaderboards";
import { BASE } from "./helpers";

export const ON: Partial<Env> = { FEATURE_LEADERBOARDS: "on" };

const TABLES = [
  "board_entries",
  "board_meta",
  "board_flags",
  "board_cursor",
  "board_daily",
  "board_days",
  "board_tails",
  "faucet_buckets",
  "rounds",
  "tickets",
  "indexed_txs",
  "sessions",
  "players",
  "profiles",
];

export async function resetBoards(): Promise<void> {
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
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
  picks?: number | null;
}

/** Two extra tickets with no decoded picks: they make a vault big enough to count for boards. */
const PADDING: SeedTicket[] = [
  { owner: "padA1111111111111111111111111111111111111111", right: 0, picks: null },
  { owner: "padB1111111111111111111111111111111111111111", right: 0, picks: null },
];

/**
 * One settled vault at `closedAt` holding `tickets`, each with its own indexed transaction
 * (so the job's change feed sees them). Returns the round address and the ticket rows.
 */
export async function settledVault(
  closedAt: number,
  tickets: SeedTicket[],
  opts: { lockTs?: number; feed?: boolean; pad?: boolean; pool?: string } = {},
) {
  const round = id("round");
  const closeSig = id("settle");
  const lock = opts.lockTs ?? closedAt - 900;
  const stmts: D1PreparedStatement[] = [];
  const rows = [...tickets, ...(opts.pad === false ? [] : PADDING)].map((t, i) => ({
    address: id("ticket"),
    sig: id("enter"),
    slot: closedAt * 10 + i,
    ...t,
  }));
  for (const t of rows) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO tickets (address, round, pool, owner, picks, poster, entry_sig, entry_slot, entry_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        t.address,
        round,
        opts.pool ?? "pool1",
        t.owner,
        t.picks === undefined ? picksWith(t.right) : t.picks,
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
         closed_sig, closed_slot, closed_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?)`,
    ).bind(
      round,
      opts.pool ?? "pool1",
      seq,
      lock,
      closedAt,
      RESULT,
      closeSig,
      closedAt * 10 + 99,
      closedAt,
    ),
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

/** A profile row (profiles is migration 0007); only what boards read needs saying. */
export async function profile(
  wallet: string,
  p: {
    handle?: string;
    displayName?: string;
    hide?: boolean;
    walletHidden?: boolean;
    private?: boolean;
  } = {},
): Promise<void> {
  await env.DB.prepare(
    `INSERT OR REPLACE INTO profiles (wallet, handle, handle_key, display_name, wallet_visibility,
       profile_visibility, hide_from_boards, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)`,
  )
    .bind(
      wallet,
      p.handle ?? null,
      p.handle ?? null,
      p.displayName ?? null,
      p.walletHidden ? "hidden" : "public",
      p.private ? "private" : "public",
      p.hide ? 1 : 0,
    )
    .run();
  clearCardCache();
  clearBoardCache();
}

/**
 * What the job does over several ticks, in one go: read every settled day of the period from
 * tickets into board_daily, then rebuild the board from it.
 */
export async function build(
  period: Period,
  now: number,
  scope = GLOBAL,
  members?: readonly string[],
) {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT strftime('%Y-%m-%d', closed_at, 'unixepoch') AS d FROM rounds
     WHERE state = 1 AND closed_at >= ? AND closed_at < ? ORDER BY d`,
  )
    .bind(period.start, period.end)
    .all<{ d: string }>();
  for (const r of results) await refreshDay(env.DB, Date.parse(`${r.d}T00:00:00Z`) / 1000, now);
  return rebuildBoard(env.DB, scope, period, { members, now });
}

export interface BoardRow {
  metric: string;
  wallet: string;
  score: number;
  calls: number;
  correct: number;
  tickets: number;
  perfect: number;
  streak: number;
  last_slot: number;
}

/** Every stored row of a board, with the rank it has (rows ahead + 1), in board order. */
export async function boardRows(scope: string, periodKey: string) {
  const { results } = await env.DB.prepare(
    `SELECT metric, wallet, score, calls, correct, tickets, perfect, streak, last_slot FROM board_entries
     WHERE scope = ? AND period_key = ?
     ORDER BY metric, score DESC, tickets DESC, last_slot ASC, wallet ASC`,
  )
    .bind(scope, periodKey)
    .all<BoardRow>();
  const seen = new Map<string, number>();
  return results.map((r) => {
    const rank = (seen.get(r.metric) ?? 0) + 1;
    seen.set(r.metric, rank);
    return { ...r, rank };
  });
}
