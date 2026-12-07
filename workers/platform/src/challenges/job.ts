// Owned by workstream: head-to-head. The cron job (jobs.ts): expire unaccepted challenges every
// 5 minutes, roll up the leaderboard once an hour, and send the accept and result notifications.
// Budget per tick: runs on minute % 5 === 1, bounds itself by `budget.d1.remaining` (see challengesJob),
// and makes no RPC call. Notifications are capped at NOTIFY_PER_TICK. Self-healing:
// "is it due" comes from challenge_state timestamps, not from the minute the tick landed on, so a
// skipped tick is simply caught up by the next one.
import { BOARD_TOP_N } from "@safecrack/shared/challenges";
import type { Job } from "../jobs";
import { isSubrequestLimit } from "../lib/cron-budget";
import { nowSecs } from "../lib/db";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { deliverNotification } from "../notifications/notify";
import { challengesOn } from "./flag";
import { boardTotals, rankBoard, SCORED, toScored, type DuelRow } from "./records";

export const EXPIRE_EVERY_SECS = 300;
export const ROLLUP_EVERY_SECS = 3_600;
export const NOTIFY_PER_TICK = 2;
/** Duels settled within this window feed the board. */
export const BOARD_WINDOW_SECS = 30 * 86_400;
const BOARD_KEEP = 200;
const BOARD_READ_CAP = 1_000;

async function state(env: Env): Promise<Map<string, number>> {
  const { results } = await env.DB.prepare("SELECT k, v FROM challenge_state").all<{
    k: string;
    v: number;
  }>();
  return new Map(results.map((r) => [r.k, r.v]));
}

const stamp = (env: Env, k: string, v: number) =>
  env.DB.prepare(
    "INSERT INTO challenge_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
  ).bind(k, v);

/** Invited challenges past lock become expired. An accepted or cancelled duel is never touched. */
export async function expire(env: Env, now: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE challenges SET status = 'expired'
       WHERE status = 'invited' AND lock_ts IS NOT NULL AND lock_ts <= ?1
         AND NOT EXISTS (SELECT 1 FROM duels d WHERE d.address = challenges.duel
                         AND (d.accepted_at IS NOT NULL OR d.cancelled_at IS NOT NULL))`,
    ).bind(now),
    stamp(env, "expired_at", now),
  ]);
}

/** Rebuild challenge_board from the last 30 days of scored duels (3 D1 calls). */
export async function rollup(env: Env, now: number): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT challenger, COALESCE(accepted_by, invited) AS opp, winner, stake, settled_at FROM duels
     WHERE ${SCORED} AND settled_at >= ?1 ORDER BY settled_at DESC LIMIT ${BOARD_READ_CAP}`,
  )
    .bind(now - BOARD_WINDOW_SECS)
    .all<DuelRow>();
  const totals = boardTotals(results.map(toScored));
  // hideFromBoards players are left out; the same read serves every wallet in the totals.
  // Rank first, then look up who hid from boards for the ranked top only (at most 3 chunks of 90).
  const top = rankBoard(totals, new Set()).slice(0, BOARD_KEEP);
  const hidden = new Set<string>();
  for (let i = 0; i < top.length; i += 90) {
    const part = top.slice(i, i + 90).map(([w]) => w);
    const rows = await env.DB.prepare(
      `SELECT wallet FROM profiles WHERE hide_from_boards = 1 AND wallet IN (${part.map(() => "?").join(",")})`,
    )
      .bind(...part)
      .all<{ wallet: string }>();
    for (const r of rows.results) hidden.add(r.wallet);
  }
  const ranked = top.filter(([w]) => !hidden.has(w));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM challenge_board"),
    ...ranked.map(([w, t]) =>
      env.DB.prepare(
        `INSERT INTO challenge_board (wallet, wins, losses, ties, settled, won, computed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(w, t.wins, t.losses, t.ties, t.settled, t.won, now),
    ),
    stamp(env, "rollup_at", now),
  ]);
}

interface Pending {
  id: string;
  challenger: string;
  opp: string | null;
  accept_notified: number;
  result_notified: number;
  accepted_at: number | null;
  settled_at: number | null;
  winner: string | null;
  stake: number;
  voided: number;
}

/** notify() swallows its errors; a "transient" outcome means nothing went out and we must not mark it. */
class Deferred extends Error {}
async function send(env: Env, input: Parameters<typeof deliverNotification>[1]): Promise<void> {
  if ((await deliverNotification(env, input)) === "transient") throw new Deferred();
}

/** The next few challenges whose accept or result nobody was told about yet. */
export async function notifyPending(env: Env, limit = NOTIFY_PER_TICK): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.challenger, COALESCE(d.accepted_by, c.opponent) AS opp, c.accept_notified,
       c.result_notified, d.accepted_at, d.settled_at, d.winner, c.stake, d.voided
     FROM challenges c JOIN duels d ON d.address = c.duel
     WHERE (d.accepted_at IS NOT NULL AND c.accept_notified = 0)
        OR (d.settled_at IS NOT NULL AND c.result_notified = 0)
     ORDER BY COALESCE(d.settled_at, d.accepted_at) LIMIT ?`,
  )
    .bind(limit)
    .all<Pending>();
  let sent = 0;
  for (const c of results) {
    if (!c.opp) continue;
    try {
      sent += await notifyOne(env, { ...c, opp: c.opp });
    } catch (err) {
      // A limit or hiccup: nothing was sent, so nothing is marked; the next tick tries again.
      if (err instanceof Deferred) break;
      // One bad wallet must not starve the rest: give up on this row, log it, move on.
      log("error", "challenges.notify_row_failed", { id: c.id, err: String(err) });
      await env.DB.prepare(
        "UPDATE challenges SET accept_notified = 1, result_notified = CASE WHEN ? THEN 1 ELSE result_notified END WHERE id = ?",
      )
        .bind(c.settled_at ? 1 : 0, c.id)
        .run();
    }
  }
  return sent;
}

async function notifyOne(env: Env, c: Pending & { opp: string }): Promise<number> {
  let sent = 0;
  const url = `/challenges/${c.id}`;
  if (c.settled_at && !c.result_notified) {
    const refund = c.winner === null;
    for (const [to, other] of [
      [c.challenger, c.opp],
      [c.opp, c.challenger],
    ] as const) {
      const text = refund
        ? "Your head-to-head ended in a refund"
        : c.winner === to
          ? "You won your head-to-head"
          : "Your head-to-head is settled";
      await send(env, {
        kind: "challenge_invite",
        to,
        actor: other,
        ref: { type: "challenge", id: c.id },
        dedupeKey: `ch:${c.id}:result:${to === c.challenger ? "c" : "o"}`,
        data: { url, text },
      });
    }
    await env.DB.prepare(
      "UPDATE challenges SET result_notified = 1, accept_notified = 1 WHERE id = ?",
    )
      .bind(c.id)
      .run();
    sent++;
  } else if (c.accepted_at && !c.accept_notified) {
    await send(env, {
      kind: "challenge_invite",
      to: c.challenger,
      actor: c.opp,
      ref: { type: "challenge", id: c.id },
      dedupeKey: `ch:${c.id}:accepted`,
      data: { url, text: "Challenge accepted. Buy a ticket and link it before lock." },
    });
    await env.DB.prepare("UPDATE challenges SET accept_notified = 1 WHERE id = ?").bind(c.id).run();
    sent++;
  }
  return sent;
}

// D1 calls one tick may need (the job shares 50 with every other job; runJobs meters env.DB).
const STATE_CALLS = 1;
const EXPIRE_CALLS = 1;
const ROLLUP_CALLS = 5; // read, up to 3 hidden-profile lookups, one batch
const NOTIFY_CALLS = 8; // the pending read, then about 7 per notification (block check, writes, mark)

export const challengesJob: Job = {
  name: "challenges",
  // Every 5th minute, sharing the 1 slot with progression (every other slot has two jobs), so it takes only what is left.
  due: (minute) => minute % 5 === 1,
  async run(env, _ctx, scheduledTime, budget) {
    if (!challengesOn(env)) return;
    let room = budget?.d1.remaining ?? 50;
    if (room < STATE_CALLS + EXPIRE_CALLS) return;
    const now = Math.floor(scheduledTime / 1000) || nowSecs();
    const s = await state(env);
    room -= STATE_CALLS;
    if (now - (s.get("expired_at") ?? 0) >= EXPIRE_EVERY_SECS) {
      try {
        await expire(env, now);
        room -= EXPIRE_CALLS;
      } catch (err) {
        if (isSubrequestLimit(err)) return;
        log("error", "challenges.expire_failed", { err: String(err) });
      }
    }
    if (now - (s.get("rollup_at") ?? 0) >= ROLLUP_EVERY_SECS && room >= ROLLUP_CALLS) {
      try {
        await rollup(env, now);
        room -= ROLLUP_CALLS;
      } catch (err) {
        if (isSubrequestLimit(err)) return;
        log("error", "challenges.rollup_failed", { err: String(err) });
      }
    }
    // As many notifications as the rest of the budget can pay for, never more than NOTIFY_PER_TICK.
    const fit = Math.min(NOTIFY_PER_TICK, Math.floor((room - 1) / (NOTIFY_CALLS - 1)));
    if (fit < 1) return;
    try {
      await notifyPending(env, fit);
    } catch (err) {
      if (isSubrequestLimit(err)) return;
      log("error", "challenges.notify_failed", { err: String(err) });
    }
  },
};

export { BOARD_TOP_N };
