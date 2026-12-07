// Seed helpers for the tournament tests: a vault with a known result, tournaments inserted
// directly, and a way to run job ticks to the end of the work (each tick is bounded).
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { DEFAULT_RULES, type ScoringRules } from "@safecrack/shared";
import { clearStandingsCache } from "../src/tournaments/standings";
import { runTournaments } from "../src/tournaments/job";
import { setClassicPool } from "../src/tournaments/scoring";
import { clearTournamentCache } from "../src/tournaments/store";
import { picksWith, RESULT } from "./leaderboards-helpers";
import { randomAddress } from "./helpers";

export { picksWith, RESULT, lb, profile, sessionFor } from "./leaderboards-helpers";
export { randomAddress };

export const POOL = "pool1";
/** Window of the tournaments the tests build: starts on a round boundary. */
export const T0 = 1_800_000_000;
export const ON = { FEATURE_TOURNAMENTS: "on" } as const;
export const ADMIN = { authorization: "Bearer test-admin-secret" };

const TABLES = [
  "tournaments",
  "tournament_entries",
  "tournament_invites",
  "tournament_round_best",
  "tournament_scores",
  "tournament_series",
  "tournament_qualifiers",
  "tournament_prizes",
  "tournament_chain",
  "tournament_announcements",
  "notifications",
  "board_flags",
  "rounds",
  "tickets",
  "pools",
  "sessions",
  "players",
  "profiles",
];

export async function resetTournaments(): Promise<void> {
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  clearTournamentCache();
  clearStandingsCache();
  setClassicPool(async () => POOL);
  await env.DB.prepare(
    `INSERT INTO pools (address, pool_id, creator, kind, mint, vault, stake, poster_cut_bps,
       round_secs, price_window_secs, valve_rounds, n_feeds, resolver, first_lock_ts, legs,
       created_sig, created_slot)
     VALUES (?, 1, 'c', 0, 'm', 'v', 5000000, 500, 900, 180, 8, 2, 'r', ?, ?, 's', 1)`,
  )
    .bind(
      POOL,
      T0,
      JSON.stringify(
        Array.from({ length: 5 }, () => ({ kind: 1, a: 0, b: 0, bps: 0, label: "x" })),
      ),
    )
    .run();
}

export async function addTournament(
  id: string,
  o: {
    status?: string;
    startsAt?: number;
    endsAt?: number;
    rules?: Partial<ScoringRules>;
    entry?: object;
    organizer?: string;
    prizeTotal?: number;
    prizeShares?: number[];
    communityId?: string;
    chainAddress?: string;
    finalStep?: number;
    held?: number;
    root?: string;
  } = {},
): Promise<void> {
  const start = o.startsAt ?? T0;
  const end = o.endsAt ?? T0 + 86_400;
  await env.DB.prepare(
    `INSERT INTO tournaments (id, kind, title, status, starts_at, ends_at, register_until, pool, rules,
       entry, prize_total, prize_shares, organizer, community_id, chain_address, final_step, held, root,
       created_at, updated_at)
     VALUES (?1, 'daily', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?4, ?4)`,
  )
    .bind(
      id,
      `Test ${id}`,
      o.status ?? "live",
      start,
      end,
      end,
      POOL,
      JSON.stringify({ ...DEFAULT_RULES, ...o.rules }),
      JSON.stringify(o.entry ?? {}),
      o.prizeTotal ?? 0,
      JSON.stringify(o.prizeShares ?? [5000, 3000, 2000]),
      o.organizer ?? "platform",
      o.communityId ?? null,
      o.chainAddress ?? null,
      o.finalStep ?? 0,
      o.held ?? 0,
      o.root ?? null,
    )
    .run();
  clearTournamentCache();
}

export async function enter(id: string, wallet: string, at = T0 - 3600): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO tournament_entries (tournament_id, wallet, registered_at) VALUES (?, ?, ?)",
    ).bind(id, wallet, at),
    env.DB.prepare(
      "INSERT OR IGNORE INTO tournament_scores (tournament_id, wallet, updated_at) VALUES (?, ?, ?)",
    ).bind(id, wallet, at),
    env.DB.prepare(
      "UPDATE tournaments SET entrants = (SELECT COUNT(*) FROM tournament_entries WHERE tournament_id = ?1) WHERE id = ?1",
    ).bind(id),
  ]);
  clearTournamentCache();
}

/** An account old enough that the content check doesn't treat it as new. */
export async function aged(wallet: string): Promise<void> {
  await env.DB.prepare(
    "INSERT OR REPLACE INTO players (wallet, created_at, last_seen) VALUES (?, 1, 1)",
  )
    .bind(wallet)
    .run();
}

let n = 0;
/** A settled vault locking at `lockTs` with the given tickets (right = calls right of five). */
export async function vault(
  lockTs: number,
  tickets: Array<{ owner: string; right: number; at?: number }>,
) {
  const round = `round${String(++n).padStart(6, "0")}`;
  const closedAt = lockTs + 900;
  const stmts = tickets.map((t, i) =>
    env.DB.prepare(
      `INSERT INTO tickets (address, round, pool, owner, picks, entry_sig, entry_slot, entry_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      `tk${String(n).padStart(4, "0")}${String(i).padStart(4, "0")}`,
      round,
      POOL,
      t.owner,
      picksWith(t.right),
      `sig${n}-${i}`,
      lockTs * 10 + i,
      t.at ?? lockTs - 60,
    ),
  );
  stmts.push(
    env.DB.prepare(
      `INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts, state, has_result, result_mask,
         closed_sig, closed_slot, closed_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?)`,
    ).bind(round, POOL, n, lockTs, closedAt, RESULT, `close${n}`, closedAt * 10, closedAt),
  );
  await env.DB.batch(stmts);
  return round;
}

/** Run job ticks (at `now`) until a tick makes no more progress, at most `max`. */
export async function tickAll(at: number, max = 12): Promise<number> {
  // The job adds the scheduled windows in the first five minutes of an hour; stay out of them.
  const minute = Math.floor(at / 60) % 60;
  const now = minute >= 5 ? at : at + (5 - minute) * 60;
  let ticks = 0;
  for (; ticks < max; ticks++) {
    const before = await env.DB.prepare(
      "SELECT COALESCE(SUM(cursor_slot), 0) AS s, COUNT(*) AS c, COALESCE(SUM(final_step), 0) AS f, COALESCE(SUM(rescored), 0) AS r FROM tournaments",
    ).first<{ s: number; c: number; f: number; r: number }>();
    const ctx = createExecutionContext();
    await runTournaments({ ...env, ...ON }, ctx, now + ticks);
    await waitOnExecutionContext(ctx);
    const after = await env.DB.prepare(
      "SELECT COALESCE(SUM(cursor_slot), 0) AS s, COUNT(*) AS c, COALESCE(SUM(final_step), 0) AS f, COALESCE(SUM(rescored), 0) AS r FROM tournaments",
    ).first<{ s: number; c: number; f: number; r: number }>();
    clearTournamentCache();
    if (JSON.stringify(before) === JSON.stringify(after) && ticks > 0) break;
  }
  return ticks;
}
