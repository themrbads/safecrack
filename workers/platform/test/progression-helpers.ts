// Test helpers for progression: seed the indexer's read model directly and run the evaluator.
import { env } from "cloudflare:workers";
import { hashToken } from "../src/auth/session";
import { evaluateRounds, findDirtyRounds, resetCaches } from "../src/progression/evaluate";
import { randomAddress, randomSignature } from "./helpers";

export const POOL = randomAddress();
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
  opts: { state?: number; mask?: number; address?: string } = {},
): Promise<string> {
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
      POOL,
      id,
      time - 900,
      time - 10,
      state,
      state === 1 ? 1 : 0,
      state === 1 ? mask : null,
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
        POOL,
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

/** Run evaluator ticks at `now` until nothing is left (like the cron, minute after minute). */
export async function runUntilIdle(now: number, maxTicks = 200): Promise<number> {
  let ticks = 0;
  for (; ticks < maxTicks; ticks++) {
    const res = await evaluateRounds(env.DB, await findDirtyRounds(env.DB, now), now);
    if (!res.rounds) {
      // The crawl may be mid-cycle: one more full pass must find nothing.
      const again = await evaluateRounds(env.DB, await findDirtyRounds(env.DB, now), now);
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
