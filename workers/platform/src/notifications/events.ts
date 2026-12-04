// Event-triggered notifications (P11.06): one consumer on the EVENTS queue.
//   VaultOpened  -> new_vault, only for players who opted in (first of their day, or hourly)
//   VaultSettled -> result_ready for every ticket in the vault (dedupe `ticket:<address>`),
//                   and followed_activity to bell followers of a perfect ticket's owner
//   VaultVoided  -> result_ready "refunded"
// The consumer only writes one `fanout` row per event (idempotent on its name). The cron job
// (src/notifications/jobs.ts) sends the notifications a few at a time, because a free Worker
// invocation allows 50 subrequests and the notifications job gets 15 of them (ADR 0014). Queues
// deliver at least once and notify() dedupes on deterministic keys, so every step is safe to repeat.
import { ALL_LEGS_MASK, LEGS, type NewVaultMode, type SafecrackEvent } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { isLivePool } from "../realtime";
import { bellFollowerIds, getPrivacy } from "../social/graph";
import type { CallBudget } from "./budget";
import { type DeliverOpts, deliverNotification, type NotifyOutcome } from "./notify";
import { kickSender } from "./sender";

/** Most notifications one page sends. A page also stops early when the tick's budget runs out. */
export const FANOUT_PAGE = 5;
/** Most bell followers one perfect ticket can alert. */
export const BELL_LIMIT = 500;
/** Worst-case subrequests of one notify() in each fan-out: read, write, push rows; the bell adds
 *  the block check and the actor name, results may add a bell plan. */
const COST = { new_vault: 3, results: 4, bell: 5 } as const;

const popcount = (x: number) => {
  let n = 0;
  for (let v = x; v; v &= v - 1) n++;
  return n;
};
export const correctCalls = (picks: number, resultMask: number) =>
  popcount(~(picks ^ resultMask) & ALL_LEGS_MASK);

export type FanoutPlan =
  | { type: "new_vault"; mode: Exclude<NewVaultMode, "off">; roundId: string; at: number }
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

/**
 * A new vault opens every 15 minutes, but a player is told once per local day (first_of_day) or
 * once per hour (hourly_digest). So the plan is keyed by a bucket, not the event: the first vault
 * of each 6-hour slot (4 a day, so every time zone's day start is within 6 hours of a plan) and of
 * each hour (24 a day). The later vaults of a bucket enqueue nothing (INSERT OR IGNORE).
 */
export async function notificationsConsumer(events: SafecrackEvent[], env: Env): Promise<void> {
  if (env.FEATURE_NOTIFICATIONS !== "on") return;
  for (const e of events) {
    const at = Math.floor(Date.parse(e.occurredAt) / 1000);
    if (e.type === "VaultOpened" && isLivePool(env, e.data.pool)) {
      const base = { type: "new_vault", roundId: e.data.roundId, at } as const;
      const day = Math.floor(at / 86400);
      const slot = Math.floor((at % 86400) / 21600);
      await enqueueFanout(env, `new_vault:day:${day}:${slot}`, { ...base, mode: "first_of_day" });
      await enqueueFanout(env, `new_vault:hour:${Math.floor(at / 3600)}`, {
        ...base,
        mode: "hourly_digest",
      });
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

export interface FanoutPage {
  /** Where the next page starts; null when the plan is finished. */
  cursor: string | null;
  /** A notification came back "error": the cursor stays before it and the page is retried. */
  failed: boolean;
  /** A limit or network hiccup stopped the page: retried next tick, never counted as an attempt. */
  transient?: boolean;
}

/**
 * Sends one page of a fan-out within `budget`. `now` is the real time of this tick: quiet hours,
 * caps and inbox timestamps use it, because a fan-out can run hours after the event. The event's
 * own time (`plan.at`) only builds the dedupe windows.
 */
export async function runFanout(
  env: Env,
  plan: FanoutPlan,
  cursor: string,
  budget: CallBudget,
  now: number,
): Promise<FanoutPage> {
  if (plan.type === "new_vault") return newVaultPage(env, plan, cursor, budget, now);
  if (plan.type === "results") return resultsPage(env, plan, cursor, budget, now);
  return bellPage(env, plan, cursor, budget, now);
}

interface Item {
  /** Cursor value that means "this one is done". */
  at: string;
  send(opts: DeliverOpts): Promise<NotifyOutcome>;
}

/**
 * Sends `items` in order until the budget can't cover another, then wakes the push sender once
 * for the whole page. An "error" outcome stops the page before that item: the dedupe keys make
 * the retry safe, and moving the cursor past it would lose the notification for good.
 * `full` says the query hit its page limit, so there may be more after the last item.
 */
async function sendItems(
  env: Env,
  items: Item[],
  from: string,
  full: boolean,
  cost: number,
  budget: CallBudget,
): Promise<FanoutPage> {
  const kicks: number[] = [];
  let cursor = from;
  let sent = 0;
  let failed = false;
  let transient = false;
  for (const it of items) {
    if (budget.left < cost + 1) break; // +1 for the sender kick below
    const outcome = await it.send({ calls: budget, kicks });
    if (outcome === "transient") {
      transient = true;
      break;
    }
    if (outcome === "error") {
      failed = true;
      break;
    }
    cursor = it.at;
    sent++;
  }
  if (kicks.length) {
    budget.spend();
    await kickSender(env, Math.min(...kicks));
  }
  const finished = !failed && !transient && sent === items.length && !full;
  return { cursor: finished ? null : cursor, failed, transient };
}

async function newVaultPage(
  env: Env,
  plan: Extract<FanoutPlan, { type: "new_vault" }>,
  cursor: string,
  budget: CallBudget,
  now: number,
): Promise<FanoutPage> {
  // The dedupe key is the window (a local day, or an hour). The query leaves out players who
  // already hold it, so after the first vault of a window the rest of the plan reads and sends
  // almost nothing.
  const daily = plan.mode === "first_of_day";
  budget.spend();
  const { results } = await env.DB.prepare(
    `SELECT s.wallet, s.tz_offset FROM notification_settings s
     WHERE s.new_vault = ?1 AND s.wallet > ?2
       AND NOT EXISTS (SELECT 1 FROM notification_keys k WHERE k.wallet = s.wallet AND k.dedupe_key =
         ${daily ? "'new_vault:day:' || ((?3 + s.tz_offset * 60) / 86400)" : "'new_vault:hour:' || ?3"})
     ORDER BY s.wallet LIMIT ?4`,
  )
    .bind(plan.mode, cursor, daily ? plan.at : Math.floor(plan.at / 3600), FANOUT_PAGE)
    .all<{ wallet: string; tz_offset: number }>();
  const items = results.map(
    (r): Item => ({
      at: r.wallet,
      send: (opts) =>
        deliverNotification(
          env,
          {
            kind: "new_vault",
            to: r.wallet,
            ref: { type: "round", id: plan.roundId },
            dedupeKey: daily
              ? `new_vault:day:${Math.floor((plan.at + r.tz_offset * 60) / 86400)}`
              : `new_vault:hour:${Math.floor(plan.at / 3600)}`,
            data: { roundId: plan.roundId },
          },
          now,
          opts,
        ),
    }),
  );
  return sendItems(env, items, cursor, results.length === FANOUT_PAGE, COST.new_vault, budget);
}

async function resultsPage(
  env: Env,
  plan: Extract<FanoutPlan, { type: "results" }>,
  cursor: string,
  budget: CallBudget,
  now: number,
): Promise<FanoutPage> {
  budget.spend();
  const { results: tickets } = await env.DB.prepare(
    `SELECT address, owner, picks FROM tickets
     WHERE round = ? AND owner IS NOT NULL AND address > ? ORDER BY address LIMIT ?`,
  )
    .bind(plan.round, cursor, FANOUT_PAGE)
    .all<{ address: string; owner: string; picks: number | null }>();
  const items = tickets.map((t): Item => {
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
    return {
      at: t.address,
      send: async (opts) => {
        const outcome = await deliverNotification(
          env,
          {
            kind: "result_ready",
            to: t.owner,
            ref: { type: "ticket", id: t.address },
            dedupeKey: `ticket:${t.address}`,
            data: { roundId: plan.roundId, title, text },
          },
          now,
          opts,
        );
        if (outcome !== "error" && perfect) {
          opts.calls?.spend();
          await enqueueFanout(env, `bell:${t.address}`, {
            type: "bell",
            owner: t.owner,
            ticket: t.address,
            roundId: plan.roundId,
            at: plan.at,
          });
        }
        return outcome;
      },
    };
  });
  return sendItems(env, items, cursor, tickets.length === FANOUT_PAGE, COST.results, budget);
}

/**
 * Followed-player activity, only for followers who rang the bell for the owner. Grouped per
 * followee in 8-hour windows and a group pushes only on its first event, so a follower gets
 * at most 3 pushes a day per followee. A player who hides their activity alerts nobody.
 */
async function bellPage(
  env: Env,
  plan: Extract<FanoutPlan, { type: "bell" }>,
  cursor: string,
  budget: CallBudget,
  now: number,
): Promise<FanoutPage> {
  budget.spend();
  if (!(await getPrivacy(env, plan.owner)).showActivity) return { cursor: null, failed: false };
  budget.spend();
  const all = await bellFollowerIds(env, plan.owner, BELL_LIMIT);
  const page = all.filter((w) => w > cursor).slice(0, FANOUT_PAGE);
  const window = Math.floor(plan.at / (8 * 3600));
  const items = page.map(
    (follower): Item => ({
      at: follower,
      send: (opts) =>
        deliverNotification(
          env,
          {
            kind: "followed_activity",
            to: follower,
            actor: plan.owner,
            ref: { type: "player", id: plan.owner },
            dedupeKey: `perfect:${plan.ticket}`,
            // Holds the wallet: the push layer sends only an HMAC of it as tag and Topic.
            groupKey: `${plan.owner}:${window}`,
            data: {
              text: "Perfect ticket: all five calls right",
              url: `/vault/${plan.roundId}`,
            },
          },
          now,
          opts,
        ),
    }),
  );
  return sendItems(env, items, cursor, page.length === FANOUT_PAGE, COST.bell, budget);
}
