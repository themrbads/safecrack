// The `tournaments` cron job (src/jobs.ts). Every 5 minutes, at most CALLS D1 calls (the tick
// shares 10 ms CPU and 50 subrequests with every other job; ADR 0020):
//   1. read the open/live/scoring tournaments                                          1 call
//   2. move statuses forward (draft→open→live→scoring) in one batch, if any is due    1 call
//   3. once an hour, make sure the current and next scheduled tournaments exist       1 call
//   4. score the next settled rounds of ONE tournament (the one given a turn longest ago) up to 5
//   5. close it when the window is over and every round is settled: one rescan for tickets
//      indexed late, then ranks and stats, completion events for entrants (100 a tick),
//      announcements of the result
//   6. page through announcements waiting for entrants, every notification counted; it goes
//      before scoring on every other tick so neither starves the other
// The jobs share one cron budget (lib/cron-budget.ts): this one asks for what it needs before
// each step and stops when the invocation has less left.
// It does nothing unless FEATURE_TOURNAMENTS = "on". Every step is safe to run twice.
import {
  activityInputSchema,
  type TournamentKind,
  nextWindow,
  rulesFor,
  windowAt,
  defaultRegisterUntil,
} from "@safecrack/shared";
import type { Job } from "../jobs";
import type { Env } from "../lib/env";
import type { CronBudget } from "../lib/cron-budget";
import { log } from "../lib/log";
import { externalEventStatement } from "../progression/external";
import { activityInsert } from "../social/graph";
import { Budget } from "../notifications/budget";
import { ensureRoom, postSystemMessage } from "../chat/rooms";
import { notifyPending } from "./announce";
import { copyQualifiers } from "./series";
import { bannedSql, classicPool, SCORE_CALLS, scoreStep } from "./scoring";
import { COLUMNS, enabled, type TournamentRow } from "./store";

export const CALLS = 10;
/** Calls the close step may make (open-round check, ranks, series seats, final write). */
export const CLOSE_CALLS = 6;
/** Calls finishing step 1 makes (completion events, the step write) and step 2 (podium, one batch, the room line). */
export const EVENTS_CALLS = 2;
export const ANNOUNCE_CALLS = 6;
/** Sign-up opens this long before the window starts. */
export const OPEN_LEAD_SECS = 24 * 3600;
/** A round still open this long after the window ends no longer holds up the result. */
export const FINAL_GRACE_SECS = 6 * 3600;
/** Late tickets (an indexer that lagged) are picked up by one rescan this long after the window. */
export const RESCAN_AFTER_SECS = 30 * 60;
/** Entrants given their completion event per tick. */
export const EVENTS_PER_TICK = 100;

const SCHEDULED: Array<"daily" | "weekly" | "monthly" | "season"> = [
  "daily",
  "weekly",
  "monthly",
  "season",
];

const statusAt = (start: number, end: number, now: number) =>
  now >= end ? "scoring" : now >= start ? "live" : now >= start - OPEN_LEAD_SECS ? "open" : "draft";

/** The current and the next window of every scheduled kind, as idempotent inserts. */
export function scheduleStatements(db: D1Database, now: number): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  for (const kind of SCHEDULED) {
    const cur = windowAt(kind, now);
    for (const w of [cur, nextWindow(cur)]) {
      const rules = rulesFor(kind as TournamentKind);
      out.push(
        db
          .prepare(
            `INSERT INTO tournaments (id, kind, title, status, starts_at, ends_at, register_until,
               rules, entry, prize_shares, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, '{}', '[5000,3000,2000]', ?9, ?9)
             ON CONFLICT (id) DO NOTHING`,
          )
          .bind(
            w.id,
            kind,
            w.title,
            statusAt(w.start, w.end, now) === "scoring" ? "scoring" : statusAt(w.start, w.end, now),
            w.start,
            w.end,
            defaultRegisterUntil(w.start, w.end),
            JSON.stringify(rules),
            now,
          ),
      );
    }
  }
  return out;
}

/** What the next status of `t` is right now, or null to leave it. */
export function nextStatus(
  t: Pick<TournamentRow, "status" | "starts_at" | "ends_at"> & Partial<Pick<TournamentRow, "held">>,
  now: number,
) {
  // Text held by the content check never opens until a moderator releases it.
  if (t.held === 1) return null;
  if (t.status === "draft" && now >= t.starts_at - OPEN_LEAD_SECS) return "open" as const;
  if ((t.status === "open" || t.status === "draft") && now >= t.starts_at) return "live" as const;
  if (t.status === "live" && now >= t.ends_at) return "scoring" as const;
  if (t.status === "open" && now >= t.ends_at) return "scoring" as const;
  return null;
}

export async function runTournaments(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  now: number,
  budget?: CronBudget,
): Promise<{ calls: number }> {
  let calls = 0;
  // Never plan past what the shared invocation has left.
  const cap = Math.min(CALLS, budget ? budget.d1.remaining : CALLS);
  if (cap < 1) return { calls };
  const { results: rows } = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM tournaments
      WHERE (status = 'draft' AND held = 0)
         OR status IN ('open', 'live')
         OR (status = 'scoring' AND final_step < 3)
         OR (status = 'paid' AND final_step BETWEEN 1 AND 2)
      ORDER BY starts_at LIMIT 40`,
  ).all<TournamentRow>();
  calls++;

  // 2. statuses
  const moves = rows.flatMap((t) => {
    const to = nextStatus(t, now);
    return to ? [{ t, to }] : [];
  });
  if (moves.length) {
    await env.DB.batch(
      moves.map(({ t, to }) =>
        env.DB.prepare(
          "UPDATE tournaments SET status = ?3, updated_at = ?4 WHERE id = ?1 AND status = ?2",
        ).bind(t.id, t.status, to, now),
      ),
    );
    calls++;
    for (const { t, to } of moves) {
      t.status = to;
      if (to === "open") {
        ctx.waitUntil(
          ensureRoom(env, { kind: "tournament", ref: t.id, title: t.title })
            .then((room) => postSystemMessage(env, room, `${t.title}: sign-up is open.`))
            .catch((err) => log("warn", "tournaments.room_failed", { id: t.id, err: String(err) })),
        );
      }
    }
  }

  // 3. the schedule, once an hour (and on the very first tick of an empty registry)
  const minute = Math.floor(now / 60);
  if (minute % 60 < 5 || rows.length === 0) {
    await env.DB.batch(scheduleStatements(env.DB, now));
    calls++;
  }

  // 6 (turn order). Announcements waiting to reach entrants. A page costs about nine calls (its notifications
  // are counted, not fire-and-forget), more than scoring leaves over, so the two take turns: on
  // odd 5-minute slots announcements go first and scoring gets what remains.
  const announceFirst = Math.floor(now / 300) % 2 === 1;
  const announce = async () => {
    if (calls + 3 <= cap) calls += (await notifyPending(env, now, new Budget(cap - calls))).calls;
  };
  if (announceFirst) await announce();

  // 4. scoring: one tournament a tick. Round robin: whoever waited longest for a turn, so a
  // tournament with nothing to score can't hold the turn every tick (its turn is recorded even
  // then, see scoreStep).
  const scorable = rows
    .filter((t) => t.status === "live" || t.status === "scoring")
    .filter((t) => t.final_step === 0)
    .sort((a, b) => a.score_tick_at - b.score_tick_at || a.starts_at - b.starts_at);
  const target = scorable[0];
  let caughtUp = false;
  if (target && calls + SCORE_CALLS <= cap) {
    const r = await scoreStep(env, target, now);
    calls += r.calls;
    caughtUp = r.caughtUp;
    // 5. close
    if (target.status === "scoring" && caughtUp && calls + CLOSE_CALLS <= cap) {
      calls += await closeIfDone(env, target, now);
    }
  }

  // 5b. finish the close of tournaments already ranked (events, announcements)
  const closing = rows.find((t) => t.final_step >= 1 && t.final_step < 3);
  if (closing) {
    const need = closing.final_step === 1 ? EVENTS_CALLS : ANNOUNCE_CALLS;
    if (calls + need <= cap) calls += await finishClose(env, closing, now);
  }

  if (!announceFirst) await announce();
  return { calls };
}

/**
 * Step 1 of closing. Returns the D1 calls used. In order, one move a tick:
 *   wait while a round of the window is still open (up to the grace);
 *   wait until RESCAN_AFTER_SECS after the window, then rescan every round once, so a ticket the
 *   indexer wrote late (or a ticket flagged since) is counted (rescored 0 → 1 → 2);
 *   then ranks, series seats and statistics. The series seats are copied before final_step moves
 *   to 1, and a failure there throws, so the next tick repeats ranks and seats (both idempotent)
 *   instead of closing without them.
 */
async function closeIfDone(env: Env, t: TournamentRow, now: number): Promise<number> {
  let calls = 1;
  const open = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM rounds WHERE pool = ?1 AND state = 0 AND lock_ts >= ?2 AND lock_ts < ?3`,
  )
    .bind(t.pool ?? (await classicPool()), t.starts_at, t.ends_at)
    .first<{ n: number }>();
  if ((open?.n ?? 0) > 0 && now < t.ends_at + FINAL_GRACE_SECS) return calls;
  if (t.rescored === 0) {
    if (now < t.ends_at + RESCAN_AFTER_SECS) return calls;
    await env.DB.prepare(
      `UPDATE tournaments SET rescored = 1, cursor_slot = 0, cursor_round = '', cursor_ticket = '',
              updated_at = ?2 WHERE id = ?1 AND rescored = 0`,
    )
      .bind(t.id, now)
      .run();
    return calls + 1;
  }
  if (t.rescored === 1) {
    // The scorer reached the end of the window again: everything indexed so far is counted.
    await env.DB.prepare(
      "UPDATE tournaments SET rescored = 2, updated_at = ?2 WHERE id = ?1 AND rescored = 1",
    )
      .bind(t.id, now)
      .run();
    return calls + 1;
  }
  const pointsOnly = t.prize_total === 0 && !t.chain_address;
  await env.DB.batch([
    // A ban issued after a wallet's last round was scored still takes it out of the ranking.
    env.DB.prepare(
      `UPDATE tournament_scores SET qualified = 0
        WHERE tournament_id = ?1 AND qualified = 1 AND ${bannedSql("tournament_scores.wallet", "?1", "?2")}`,
    ).bind(t.id, now),
    env.DB.prepare(
      `UPDATE tournament_scores AS s SET rank = x.rk
         FROM (SELECT wallet, RANK() OVER (ORDER BY points DESC, last_at ASC, rounds DESC) AS rk
                 FROM tournament_scores WHERE tournament_id = ?1 AND qualified = 1) AS x
        WHERE s.tournament_id = ?1 AND s.wallet = x.wallet`,
    ).bind(t.id),
    env.DB.prepare(
      "UPDATE tournament_scores SET rank = 0 WHERE tournament_id = ?1 AND qualified = 0",
    ).bind(t.id),
  ]);
  calls++;
  // Throws on failure: final_step is still 0, so the next tick runs this whole step again.
  calls += await copyQualifiers(env, t, now);
  await env.DB.prepare(
    `UPDATE tournaments SET final_step = 1, status = ?2, updated_at = ?3,
       stats = (SELECT json_object(
           'entrants', COUNT(*), 'ranked', COALESCE(SUM(qualified), 0),
           'roundsPlayed', COALESCE(SUM(rounds), 0), 'perfectRounds', COALESCE(SUM(perfect), 0),
           'topPoints', COALESCE(MAX(points), 0),
           'medianPoints', COALESCE((SELECT points FROM tournament_scores
               WHERE tournament_id = ?1 AND qualified = 1 ORDER BY points
               LIMIT 1 OFFSET (SELECT (COUNT(*) - 1) / 2 FROM tournament_scores
                                WHERE tournament_id = ?1 AND qualified = 1)), 0))
         FROM tournament_scores WHERE tournament_id = ?1)
     WHERE id = ?1 AND final_step = 0`,
  )
    .bind(t.id, pointsOnly ? "paid" : "scoring", now)
    .run();
  return calls + 1;
}

/** Step 2 and 3 of closing: completion events 100 entrants a tick, then announce the result. */
async function finishClose(env: Env, t: TournamentRow, now: number): Promise<number> {
  if (t.final_step === 1) {
    const { results } = await env.DB.prepare(
      `SELECT wallet, rank, perfect FROM tournament_scores
        WHERE tournament_id = ?1 AND qualified = 1 AND wallet > ?2 ORDER BY wallet LIMIT ?3`,
    )
      .bind(t.id, t.final_cursor, EVENTS_PER_TICK)
      .all<{ wallet: string; rank: number; perfect: number }>();
    const next = results.length < EVENTS_PER_TICK;
    const stmts: D1PreparedStatement[] = results.map((r) =>
      externalEventStatement(env.DB, {
        id: `tc:${t.id}:${r.wallet}`,
        wallet: r.wallet,
        type: "tournament.completed",
        occurredAt: t.ends_at,
        data: { tournamentId: t.id, rank: r.rank, podium: r.rank <= 3, perfect: r.perfect > 0 },
      }),
    );
    const last = results[results.length - 1];
    stmts.push(
      env.DB.prepare(
        "UPDATE tournaments SET final_cursor = ?2, final_step = ?3, updated_at = ?4 WHERE id = ?1 AND final_step = 1",
      ).bind(t.id, next ? "" : (last?.wallet ?? ""), next ? 2 : 1, now),
    );
    await env.DB.batch(stmts);
    return 2;
  }
  // final_step 2: tell the room and the feed about the podium, once. The podium rows go in the
  // same batch as the step (one call, and the dedupe keys make a repeat harmless); the room line
  // is awaited and counted: ensureRoom, then postSystemMessage (room, durable object, pin).
  const { results: podium } = await env.DB.prepare(
    `SELECT wallet, rank, points FROM tournament_scores
      WHERE tournament_id = ?1 AND qualified = 1 AND rank BETWEEN 1 AND 3 ORDER BY rank, wallet LIMIT 6`,
  )
    .bind(t.id)
    .all<{ wallet: string; rank: number; points: number }>();
  const activities = podium.flatMap((p) => {
    const parsed = activityInputSchema.safeParse({
      actor: p.wallet,
      kind: "tournament_result",
      ref: { type: "tournament", id: t.id },
      payload: { tournamentId: t.id, rank: p.rank, points: p.points },
      dedupeKey: `tr:${t.id}:${p.wallet}`,
      occurredAt: t.ends_at,
    });
    return parsed.success ? [activityInsert(env.DB, parsed.data)] : [];
  });
  await env.DB.batch([
    env.DB.prepare(
      // Prize money: payable once the organizer's root is on chain (the status follows it).
      `UPDATE tournaments SET final_step = 3, updated_at = ?2,
         status = CASE WHEN status = 'scoring' AND root IS NOT NULL THEN 'paid' ELSE status END
        WHERE id = ?1 AND final_step = 2`,
    ).bind(t.id, now),
    ...activities,
  ]);
  try {
    const room = await ensureRoom(env, { kind: "tournament", ref: t.id, title: t.title });
    await postSystemMessage(env, room, `${t.title} is over. Final standings are up.`, {
      pinned: true,
    });
  } catch (err) {
    log("warn", "tournaments.room_failed", { id: t.id, err: String(err) });
  }
  return ANNOUNCE_CALLS;
}

export const tournamentsJob: Job = {
  name: "tournaments",
  async run(env, ctx, scheduledTime, budget) {
    if (!enabled(env)) return;
    const now = Math.floor(scheduledTime / 1000);
    if (Math.floor(now / 60) % 5 !== 0) return;
    await runTournaments(env, ctx, now, budget);
  },
};
