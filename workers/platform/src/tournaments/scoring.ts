// Incremental scoring: one tick reads the next settled rounds of a tournament, scores the
// entrants' tickets with the shared pure function and folds the result into tournament_scores.
// A round's best ticket per wallet is stored (tournament_round_best), so a re-read changes only
// the difference and a replayed tick adds nothing: round rows, score changes and the cursor go in
// one D1 batch (atomic). Standings are never re-aggregated from tickets on a request.
import {
  LEG_OFF,
  type RoundBest,
  type ScoreRound,
  type ScoreTicket,
  type ScoringRules,
  roundBests,
} from "@safecrack/shared";
import type { Env } from "../lib/env";
import { CRYPTO_POOL } from "../lib/game/deployment";
import { rulesOf, type TournamentRow } from "./store";

/** Rounds read per tick, tickets read per tick (the brief's 200-ticket page). */
export const ROUNDS_PER_TICK = 6;
export const TICKETS_PER_TICK = 200;
/** D1 calls one scoring step may make. */
export const SCORE_CALLS = 4;

interface RoundRow {
  address: string;
  lock_ts: number;
  result_mask: number;
  closed_slot: number | null;
  legs: string;
}

interface TicketRow {
  address: string;
  owner: string;
  round: string;
  picks: number;
  entry_at: number;
  entry_slot: number;
  poster: string | null;
  registered_at: number;
  zeroed: number;
}

export interface StepResult {
  /** Rounds folded into the scores this step. */
  rounds: number;
  tickets: number;
  /** True when no settled round is waiting. */
  caughtUp: boolean;
  calls: number;
}

/** Bit i set for every leg of the pool that is switched off. */
export function offMaskOf(legsJson: string): number {
  try {
    const legs = JSON.parse(legsJson) as Array<{ kind: number }>;
    return legs.reduce((m, l, i) => (l.kind === LEG_OFF ? m | (1 << i) : m), 0);
  } catch {
    return 0;
  }
}

/** Is `a` a better ticket for the round than `b`? Same order as the shared scoring file. */
const beats = (a: Pick<RoundBest, "points" | "at" | "slot" | "ticket">, b: typeof a): boolean =>
  a.points !== b.points
    ? a.points > b.points
    : a.at !== b.at
      ? a.at < b.at
      : a.slot !== b.slot
        ? a.slot < b.slot
        : a.ticket < b.ticket;

/** What changes in a wallet's totals when `next` replaces `prev` as its best ticket of a round. */
export function bestDelta(prev: RoundBest | null, next: RoundBest) {
  return {
    points: next.points - (prev?.points ?? 0),
    rounds: prev ? 0 : 1,
    perfect: Number(next.perfect) - Number(prev?.perfect ?? false),
  };
}

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(",");

/** One scoring step for `t`: at most SCORE_CALLS D1 calls. Safe to run twice. */
export async function scoreStep(
  env: Pick<Env, "DB">,
  t: TournamentRow,
  now: number,
): Promise<StepResult> {
  const rules: ScoringRules = rulesOf(t);
  let calls = 0;
  const tick = () => ++calls;
  const pool = t.pool ?? (await classicPool());
  tick();
  const { results: rounds } = await env.DB.prepare(
    `SELECT r.address, r.lock_ts, r.result_mask, r.closed_slot, p.legs
       FROM rounds r JOIN pools p ON p.address = r.pool
      WHERE r.pool = ?1 AND r.state = 1 AND r.has_result = 1
        AND r.lock_ts >= ?2 AND r.lock_ts < ?3
        AND (COALESCE(r.closed_slot, 0) > ?4 OR (COALESCE(r.closed_slot, 0) = ?4 AND r.address > ?5))
      ORDER BY COALESCE(r.closed_slot, 0), r.address LIMIT ?6`,
  )
    .bind(pool, t.starts_at, t.ends_at, t.cursor_slot, t.cursor_round, ROUNDS_PER_TICK)
    .all<RoundRow>();
  if (rounds.length === 0) return { rounds: 0, tickets: 0, caughtUp: true, calls };

  // A round with a ticket cursor is being read in pages: take it alone. Otherwise try them all.
  const resuming = t.cursor_ticket !== "";
  const batch = resuming ? rounds.slice(0, 1) : rounds;
  const addresses = batch.map((r) => r.address);
  tick();
  const ticketsRes = await env.DB.prepare(
    `SELECT tk.address, tk.owner, tk.round, tk.picks, tk.entry_at, tk.entry_slot, tk.poster,
            e.registered_at,
            EXISTS (SELECT 1 FROM board_flags f WHERE f.wallet = tk.owner AND f.related = tk.poster
                      AND f.status IN ('open', 'confirmed')) AS zeroed
       FROM tickets tk JOIN tournament_entries e ON e.wallet = tk.owner AND e.tournament_id = ?1
      WHERE tk.round IN (${placeholders(addresses.length)})
        AND tk.owner IS NOT NULL AND tk.picks IS NOT NULL AND tk.entry_at IS NOT NULL
        AND tk.address > ?${addresses.length + 2}
      ORDER BY tk.address LIMIT ?${addresses.length + 3}`,
  )
    .bind(t.id, ...addresses, resuming ? t.cursor_ticket : "", TICKETS_PER_TICK + 1)
    .all<TicketRow>();
  let tickets = ticketsRes.results;

  // More tickets than one page: score only the first round, in pages, and say where we stopped.
  let doneRounds = batch;
  let nextTicketCursor = "";
  if (tickets.length > TICKETS_PER_TICK) {
    const first = batch[0] as RoundRow;
    doneRounds = [first];
    tickets = tickets.filter((x) => x.round === first.address);
    if (tickets.length > TICKETS_PER_TICK - 1) {
      tickets = tickets.slice(0, TICKETS_PER_TICK);
      nextTicketCursor = (tickets[tickets.length - 1] as TicketRow).address;
    }
  }

  const last = doneRounds[doneRounds.length - 1] as RoundRow;
  const cursorSql = `UPDATE tournaments SET cursor_slot = ?2, cursor_round = ?3, cursor_ticket = ?4,
       scored_at = ?5, updated_at = ?5 WHERE id = ?1`;
  const cursorArgs = nextTicketCursor
    ? [t.id, t.cursor_slot, t.cursor_round, nextTicketCursor, now]
    : [t.id, last.closed_slot ?? 0, last.address, "", now];

  if (tickets.length === 0) {
    await env.DB.prepare(cursorSql)
      .bind(...cursorArgs)
      .run();
    tick();
    return { rounds: doneRounds.length, tickets: 0, caughtUp: false, calls };
  }

  const scoreRounds: ScoreRound[] = doneRounds.map((r) => ({
    address: r.address,
    lockTs: r.lock_ts,
    resultMask: r.result_mask,
    offMask: offMaskOf(r.legs),
    settled: true,
  }));
  const scoreTickets: ScoreTicket[] = tickets.map((x) => ({
    address: x.address,
    wallet: x.owner,
    round: x.round,
    picks: x.picks,
    at: x.entry_at,
    slot: x.entry_slot,
    tail: x.poster !== null,
    zeroed: x.zeroed === 1,
  }));
  const wallets = new Map<string, number>();
  for (const x of tickets) wallets.set(x.owner, x.registered_at);
  const candidates = roundBests(rules, {
    window: { start: t.starts_at, end: t.ends_at },
    entrants: [...wallets].map(([wallet, registeredAt]) => ({ wallet, registeredAt })),
    rounds: scoreRounds,
    tickets: scoreTickets,
  });

  // Existing bests of those rounds (a paged round, or a replayed tick).
  tick();
  const existingRows: Array<Omit<RoundBest, "perfect"> & { perfect: number }> = candidates.length
    ? (
        await env.DB.prepare(
          `SELECT wallet, round, ticket, correct, perfect, points, at, slot
             FROM tournament_round_best
            WHERE tournament_id = ?1 AND round IN (${placeholders(doneRounds.length)})`,
        )
          .bind(t.id, ...doneRounds.map((r) => r.address))
          .all<Omit<RoundBest, "perfect"> & { perfect: number }>()
      ).results
    : [];
  const existing = new Map(existingRows.map((r) => [`${r.wallet}|${r.round}`, r]));

  const stmts: D1PreparedStatement[] = [];
  const minRounds = rules.minRounds;
  for (const c of candidates) {
    const prevRow = existing.get(`${c.wallet}|${c.round}`);
    const prev: RoundBest | null = prevRow
      ? { ...prevRow, perfect: Boolean(prevRow.perfect) }
      : null;
    if (prev && !beats(c, prev)) continue;
    const d = bestDelta(prev, c);
    stmts.push(
      env.DB.prepare(
        `INSERT INTO tournament_round_best (tournament_id, wallet, round, ticket, correct, perfect, points, at, slot)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT (tournament_id, wallet, round) DO UPDATE SET
           ticket = excluded.ticket, correct = excluded.correct, perfect = excluded.perfect,
           points = excluded.points, at = excluded.at, slot = excluded.slot`,
      ).bind(
        t.id,
        c.wallet,
        c.round,
        c.ticket,
        c.correct,
        c.perfect ? 1 : 0,
        c.points,
        c.at,
        c.slot,
      ),
      env.DB.prepare(
        `INSERT INTO tournament_scores (tournament_id, wallet, points, rounds, perfect, last_at, qualified, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT (tournament_id, wallet) DO UPDATE SET
           points = points + ?3, rounds = rounds + ?4, perfect = perfect + ?5,
           last_at = MAX(last_at, ?6),
           qualified = CASE WHEN rounds + ?4 >= ?9 AND points + ?3 > 0 THEN 1 ELSE 0 END,
           updated_at = ?8`,
      ).bind(
        t.id,
        c.wallet,
        d.points,
        d.rounds,
        d.perfect,
        c.at,
        d.rounds >= minRounds && d.points > 0 ? 1 : 0,
        now,
        minRounds,
      ),
    );
  }
  stmts.push(env.DB.prepare(cursorSql).bind(...cursorArgs));
  await env.DB.batch(stmts);
  tick();
  return { rounds: doneRounds.length, tickets: tickets.length, caughtUp: false, calls };
}

/** Address of the classic pool (the main vault); tests swap it. */
export let classicPool: () => Promise<string> = async () => CRYPTO_POOL;
export function setClassicPool(fn: () => Promise<string>) {
  classicPool = fn;
}
