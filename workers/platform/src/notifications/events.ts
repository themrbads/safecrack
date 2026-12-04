// Event-triggered notifications (P11.06): one consumer on the EVENTS queue.
//   VaultOpened  -> new_vault, only for players who opted in (first of their day, or hourly)
//   VaultSettled -> result_ready for every ticket in the vault (dedupe `ticket:<address>`),
//                   and followed_activity to bell followers of a perfect ticket's owner
//   VaultVoided  -> result_ready "refunded"
// The consumer only writes one `fanout` row per event (idempotent on its name). The cron job
// (src/notifications/jobs.ts) sends the notifications a few at a time, because a free Worker
// invocation allows 50 subrequests and each notify() needs two D1 calls. Queues deliver at
// least once and notify() dedupes on deterministic keys, so every step is safe to repeat.
import { ALL_LEGS_MASK, LEGS, type SafecrackEvent } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { isLivePool } from "../realtime";
import { bellFollowerIds } from "../social/graph";
import { deliverNotification } from "./notify";

/** Notifications sent per cron tick by the fan-out step. */
export const FANOUT_PAGE = 5;
/** Most bell followers one perfect ticket can alert. */
export const BELL_LIMIT = 500;

const popcount = (x: number) => {
  let n = 0;
  for (let v = x; v; v &= v - 1) n++;
  return n;
};
export const correctCalls = (picks: number, resultMask: number) =>
  popcount(~(picks ^ resultMask) & ALL_LEGS_MASK);

export type FanoutPlan =
  | { type: "new_vault"; roundId: string; at: number }
  | { type: "results"; round: string; roundId: string; mask: number | null; at: number }
  | { type: "bell"; owner: string; ticket: string; roundId: string; at: number };

async function enqueueFanout(env: Env, name: string, plan: FanoutPlan): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO notification_jobs (name, cursor, period, status, updated_at)
     VALUES (?, '', ?, 'pending', ?)`,
  )
    .bind(`fanout:${name}`, JSON.stringify(plan), Math.floor(Date.now() / 1000))
    .run();
}

export async function notificationsConsumer(events: SafecrackEvent[], env: Env): Promise<void> {
  for (const e of events) {
    const at = Math.floor(Date.parse(e.occurredAt) / 1000);
    if (e.type === "VaultOpened" && isLivePool(env, e.data.pool)) {
      await enqueueFanout(env, `vault:${e.id}`, { type: "new_vault", roundId: e.data.roundId, at });
    } else if ((e.type === "VaultSettled" || e.type === "VaultVoided") && e.data.round) {
      await enqueueFanout(env, `results:${e.data.round}`, {
        type: "results",
        round: e.data.round,
        roundId: e.data.roundId,
        mask: e.type === "VaultSettled" ? e.data.resultMask : null,
        at,
      });
    }
  }
}

/** Sends one page of a fan-out. Returns the next cursor, or null when finished. */
export async function runFanout(
  env: Env,
  plan: FanoutPlan,
  cursor: string,
): Promise<string | null> {
  if (plan.type === "new_vault") return newVaultPage(env, plan, cursor);
  if (plan.type === "results") return resultsPage(env, plan, cursor);
  return bellPage(env, plan, cursor);
}

async function newVaultPage(
  env: Env,
  plan: Extract<FanoutPlan, { type: "new_vault" }>,
  cursor: string,
): Promise<string | null> {
  const { results } = await env.DB.prepare(
    `SELECT wallet, new_vault, tz_offset FROM notification_settings
     WHERE new_vault != 'off' AND wallet > ? ORDER BY wallet LIMIT ?`,
  )
    .bind(cursor, FANOUT_PAGE)
    .all<{ wallet: string; new_vault: string; tz_offset: number }>();
  for (const r of results) {
    // The window is the dedupe key: one alert per local day, or per hour.
    const window =
      r.new_vault === "first_of_day"
        ? `day:${Math.floor((plan.at + r.tz_offset * 60) / 86400)}`
        : `hour:${Math.floor(plan.at / 3600)}`;
    await deliverNotification(
      env,
      {
        kind: "new_vault",
        to: r.wallet,
        ref: { type: "round", id: plan.roundId },
        dedupeKey: `new_vault:${window}`,
        data: { roundId: plan.roundId },
      },
      plan.at,
    );
  }
  return results.length < FANOUT_PAGE ? null : (results[results.length - 1]?.wallet ?? null);
}

async function resultsPage(
  env: Env,
  plan: Extract<FanoutPlan, { type: "results" }>,
  cursor: string,
): Promise<string | null> {
  const { results: tickets } = await env.DB.prepare(
    `SELECT address, owner, picks FROM tickets
     WHERE round = ? AND owner IS NOT NULL AND address > ? ORDER BY address LIMIT ?`,
  )
    .bind(plan.round, cursor, FANOUT_PAGE)
    .all<{ address: string; owner: string; picks: number | null }>();
  for (const t of tickets) {
    let title = "Your vault settled";
    let text = "See how your ticket did";
    let perfect = false;
    if (plan.mask === null) {
      title = "Vault voided";
      text = "Your ticket was refunded";
    } else if (t.picks !== null) {
      const right = correctCalls(t.picks, plan.mask);
      perfect = right === LEGS;
      title = perfect ? "Perfect ticket! You cracked the vault" : `${right} of ${LEGS} calls right`;
      text = perfect
        ? "Your share of the pot is ready to claim"
        : "See the result and the next vault";
    }
    await deliverNotification(
      env,
      {
        kind: "result_ready",
        to: t.owner,
        ref: { type: "ticket", id: t.address },
        dedupeKey: `ticket:${t.address}`,
        data: { roundId: plan.roundId, title, text },
      },
      plan.at,
    );
    if (perfect)
      await enqueueFanout(env, `bell:${t.address}`, {
        type: "bell",
        owner: t.owner,
        ticket: t.address,
        roundId: plan.roundId,
        at: plan.at,
      });
  }
  return tickets.length < FANOUT_PAGE ? null : (tickets[tickets.length - 1]?.address ?? null);
}

/**
 * Followed-player activity, only for followers who rang the bell for the owner. Grouped per
 * followee in 8-hour windows and a group pushes only on its first event, so a follower gets
 * at most 3 pushes a day per followee.
 */
async function bellPage(
  env: Env,
  plan: Extract<FanoutPlan, { type: "bell" }>,
  cursor: string,
): Promise<string | null> {
  const all = (await bellFollowerIds(env, plan.owner, BELL_LIMIT)).sort();
  const page = all.filter((w) => w > cursor).slice(0, FANOUT_PAGE);
  const window = Math.floor(plan.at / (8 * 3600));
  for (const follower of page) {
    await deliverNotification(
      env,
      {
        kind: "followed_activity",
        to: follower,
        actor: plan.owner,
        ref: { type: "player", id: plan.owner },
        dedupeKey: `perfect:${plan.ticket}`,
        groupKey: `${plan.owner}:${window}`,
        data: {
          text: "Perfect ticket: all five calls right",
          url: `/vault/${plan.roundId}`,
        },
      },
      plan.at,
    );
  }
  return page.length < FANOUT_PAGE ? null : (page[page.length - 1] ?? null);
}
