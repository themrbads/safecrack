// Incremental scoring: one tick reads the next settled rounds of a tournament, scores the
// entrants' tickets with the shared pure function and folds the result into tournament_scores.
// A round's best ticket per wallet is stored (tournament_round_best), so a re-read changes only
// the difference and a replayed tick adds nothing: round rows, score changes and the cursor go in
// one D1 batch (atomic). Standings are never re-aggregated from tickets on a request.
//
// Paging (the review's HIGH finding): tickets are read ordered by (round position in this
// batch, ticket address). A round is marked done only when its last page was read. When the
// page fills up, the rounds before the one that overflowed are done, and the overflowing round
// is read on later ticks with a ticket cursor, alone, until its last page.
//
// Totals come from the shared `standingsFrom` (so `bestRounds`, ties and `qualified` can't drift
// from the script that builds the prize tree). A wallet that only gains new round rows is folded
// in with an exact delta (valid when every round counts, `bestRounds` null); any wallet whose
// round rows are replaced or removed, and every wallet when `bestRounds` is set, is recomputed
// from all its round rows through `standingsFrom` and written as absolute values.
import {
  LEG_OFF,
  type RoundBest,
  type ScoreRound,
  type ScoreTicket,
  type ScoringRules,
  roundBests,
  standingsFrom,
} from "@safecrack/shared";
import type { Env } from "../lib/env";
import { CRYPTO_POOL } from "../lib/game/deployment";
import { rulesOf, type TournamentRow } from "./store";

/** Rounds read per tick, tickets read per tick (the brief's 200-ticket page). */
export const ROUNDS_PER_TICK = 6;
export const TICKETS_PER_TICK = 200;
/** D1 calls one scoring step may make (rounds, tickets, round rows, wallet rows, write). */
export const SCORE_CALLS = 5;
/** Wallets per SELECT when whole histories are re-read (D1 allows 100 bound values). */
const WALLET_CHUNK = 90;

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

type BestRow = Omit<RoundBest, "perfect"> & { perfect: number };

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
const asBest = (r: BestRow): RoundBest => ({ ...r, perfect: Boolean(r.perfect) });

/** SQL: `wallet` has an active ban for the whole game or for this tournament (?tid is a bound id). */
export const bannedSql = (wallet: string, tid: string, nowParam: string) =>
  `EXISTS (SELECT 1 FROM sanctions sx WHERE sx.wallet = ${wallet} AND sx.lifted_at IS NULL
             AND sx.kind = 'ban' AND (sx.expires_at IS NULL OR sx.expires_at > ${nowParam})
             AND sx.scope IN ('global', 'tournament:' || ${tid}))`;

const TOUCH_SQL = "UPDATE tournaments SET score_tick_at = ?2 WHERE id = ?1";

/** One scoring step for `t`: at most SCORE_CALLS D1 calls. Safe to run twice. */
export async function scoreStep(
  env: Pick<Env, "DB">,
  t: TournamentRow,
  now: number,
): Promise<StepResult> {
  const rules: ScoringRules = rulesOf(t);
  let calls = 0;
  const pool = t.pool ?? (await classicPool());
  calls++;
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
  if (rounds.length === 0) {
    // Nothing waiting: still note the turn, so the job rotates to the next tournament.
    await env.DB.prepare(TOUCH_SQL).bind(t.id, now).run();
    return { rounds: 0, tickets: 0, caughtUp: true, calls: calls + 1 };
  }

  // A round with a ticket cursor is being read in pages: take it alone. Otherwise try them all.
  const resuming = t.cursor_ticket !== "";
  const batch = resuming ? rounds.slice(0, 1) : rounds;
  const addresses = batch.map((r) => r.address);
  const n = addresses.length;
  const posOf = new Map(addresses.map((a, i) => [a, i]));
  const order = `CASE tk.round ${addresses.map((_, i) => `WHEN ?${i + 2} THEN ${i}`).join(" ")} END`;
  calls++;
  const ticketsRes = await env.DB.prepare(
    `SELECT tk.address, tk.owner, tk.round, tk.picks, tk.entry_at, tk.entry_slot, tk.poster,
            e.registered_at,
            EXISTS (SELECT 1 FROM board_flags f WHERE f.wallet = tk.owner AND f.related = tk.poster
                      AND f.status IN ('open', 'confirmed')) AS zeroed
       FROM tickets tk JOIN tournament_entries e ON e.wallet = tk.owner AND e.tournament_id = ?1
      WHERE tk.round IN (${addresses.map((_, i) => `?${i + 2}`).join(",")})
        AND tk.owner IS NOT NULL AND tk.picks IS NOT NULL AND tk.entry_at IS NOT NULL
        AND tk.address > ?${n + 2}
        AND NOT ${bannedSql("tk.owner", "?1", `?${n + 4}`)}
      ORDER BY ${order}, tk.address LIMIT ?${n + 3}`,
  )
    .bind(t.id, ...addresses, resuming ? t.cursor_ticket : "", TICKETS_PER_TICK + 1, now)
    .all<TicketRow>();
  let tickets = ticketsRes.results;

  // Which rounds this step finishes, and whether it read each of them from its first ticket to
  // its last (only then may a missing ticket mean "gone", see below).
  let doneRounds = batch;
  let nextTicketCursor = "";
  if (tickets.length > TICKETS_PER_TICK) {
    // The page is full and one ticket more exists. Everything before the round of that extra
    // ticket was read to the end; that round was not.
    const stopAt = posOf.get((tickets[TICKETS_PER_TICK] as TicketRow).round) ?? 0;
    if (stopAt === 0) {
      // The first round alone fills the page: read it in pages, say where we stopped.
      tickets = tickets.slice(0, TICKETS_PER_TICK);
      doneRounds = [];
      nextTicketCursor = (tickets[tickets.length - 1] as TicketRow).address;
    } else {
      doneRounds = batch.slice(0, stopAt);
      tickets = tickets.filter((x) => (posOf.get(x.round) ?? n) < stopAt);
    }
  }
  // Rounds read from their first ticket to their last in this step (not a later page of a long round).
  const fullRounds = new Set(resuming ? [] : doneRounds.map((r) => r.address));
  const readRounds = nextTicketCursor ? [batch[0] as RoundRow] : doneRounds;

  const last = doneRounds[doneRounds.length - 1];
  const cursorSql = `UPDATE tournaments SET cursor_slot = ?2, cursor_round = ?3, cursor_ticket = ?4,
       scored_at = ?5, score_tick_at = ?5, updated_at = ?5 WHERE id = ?1`;
  const cursorArgs =
    nextTicketCursor || !last
      ? [t.id, t.cursor_slot, t.cursor_round, nextTicketCursor, now]
      : [t.id, last.closed_slot ?? 0, last.address, "", now];

  const scoreRounds: ScoreRound[] = readRounds.map((r) => ({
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

  // Existing bests of the rounds read (a paged round, a rescan, or a replayed tick).
  let existing = new Map<string, BestRow>();
  if (readRounds.length > 0) {
    calls++;
    const rows = (
      await env.DB.prepare(
        `SELECT wallet, round, ticket, correct, perfect, points, at, slot
           FROM tournament_round_best
          WHERE tournament_id = ?1 AND round IN (${placeholders(readRounds.length)})`,
      )
        .bind(t.id, ...readRounds.map((r) => r.address))
        .all<BestRow>()
    ).results;
    existing = new Map(rows.map((r) => [`${r.wallet}|${r.round}`, r]));
  }

  // What changes. `adds`: wallet has a round row it didn't have. `rewrites`: a row replaced or
  // removed. Rewritten wallets are recomputed from their whole history.
  const writes: Array<{ best: RoundBest; prev: BestRow | undefined }> = [];
  const removed: BestRow[] = [];
  const touched = new Set<string>();
  const rewritten = new Set<string>();
  const seen = new Set<string>();
  for (const c of candidates) {
    const key = `${c.wallet}|${c.round}`;
    seen.add(key);
    const prev = existing.get(key);
    if (prev) {
      const same = prev.ticket === c.ticket && prev.points === c.points;
      const replace = fullRounds.has(c.round) ? !same : beats(c, asBest(prev));
      if (!replace) continue;
      rewritten.add(c.wallet);
    }
    touched.add(c.wallet);
    writes.push({ best: c, prev });
  }
  for (const [key, prev] of existing) {
    // A ticket that no longer counts (zeroed, wallet banned) drops its round row. Only a round
    // read in one go can say "no ticket": a later page of a long round shows only part of it.
    if (!seen.has(key) && fullRounds.has(prev.round)) {
      removed.push(prev);
      rewritten.add(prev.wallet);
      touched.add(prev.wallet);
    }
  }
  const absolute = rules.bestRounds === null ? [...rewritten] : [...touched];

  // Whole histories of the wallets to recompute, one batch of SELECTs (one D1 call).
  const history = new Map<string, RoundBest>();
  if (absolute.length > 0) {
    const chunks: string[][] = [];
    for (let i = 0; i < absolute.length; i += WALLET_CHUNK)
      chunks.push(absolute.slice(i, i + WALLET_CHUNK));
    calls++;
    const res = await env.DB.batch(
      chunks.map((ws) =>
        env.DB.prepare(
          `SELECT wallet, round, ticket, correct, perfect, points, at, slot FROM tournament_round_best
            WHERE tournament_id = ?1 AND wallet IN (${placeholders(ws.length)})`,
        ).bind(t.id, ...ws),
      ),
    );
    for (const r of res) {
      for (const row of (r.results ?? []) as BestRow[])
        history.set(`${row.wallet}|${row.round}`, asBest(row));
    }
    for (const w of writes) history.set(`${w.best.wallet}|${w.best.round}`, w.best);
    for (const r of removed) history.delete(`${r.wallet}|${r.round}`);
  }

  const stmts: D1PreparedStatement[] = [];
  for (const w of writes) {
    const c = w.best;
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
    );
    if (!w.prev && rules.bestRounds === null && !rewritten.has(c.wallet)) {
      const d = bestDelta(null, c);
      stmts.push(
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
          d.rounds >= rules.minRounds && d.points > 0 ? 1 : 0,
          now,
          rules.minRounds,
        ),
      );
    }
  }
  for (const r of removed) {
    stmts.push(
      env.DB.prepare(
        "DELETE FROM tournament_round_best WHERE tournament_id = ?1 AND wallet = ?2 AND round = ?3",
      ).bind(t.id, r.wallet, r.round),
    );
  }
  if (absolute.length > 0) {
    const rows = standingsFrom(rules, absolute, [...history.values()]);
    for (const r of rows) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO tournament_scores (tournament_id, wallet, points, rounds, perfect, last_at, qualified, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
           ON CONFLICT (tournament_id, wallet) DO UPDATE SET
             points = ?3, rounds = ?4, perfect = ?5, last_at = ?6, qualified = ?7, updated_at = ?8`,
        ).bind(t.id, r.wallet, r.points, r.rounds, r.perfect, r.lastAt, r.qualified ? 1 : 0, now),
      );
    }
  }
  stmts.push(env.DB.prepare(cursorSql).bind(...cursorArgs));
  await env.DB.batch(stmts);
  calls++;
  return { rounds: doneRounds.length, tickets: tickets.length, caughtUp: false, calls };
}

/** Address of the classic pool (the main vault); tests swap it. */
export let classicPool: () => Promise<string> = async () => CRYPTO_POOL;
export function setClassicPool(fn: () => Promise<string>) {
  classicPool = fn;
}
