// Owned by workstream: social-graph. Follow, unfollow, requests and the bell.
// A follow is 1 edge row + 2 count rows in one db.batch (a transaction): the count updates are
// guarded by "edge doesn't exist yet", so a double submit or a race adds nothing twice.
import {
  FOLLOW_CAP,
  FOLLOWS_PER_HOUR,
  type FollowState,
  NEW_ACCOUNT_FOLLOWS_PER_DAY,
} from "@safecrack/shared";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { rateLimit } from "../lib/rate-limit";
import { notifier, safety, type Verdict } from "./deps";
import { forgetWallet, getPrivacy, removeEdgeStatements } from "./graph";

/** Burst pattern flagged to moderation: this many new followers of one wallet in 10 minutes. */
export const FOLLOW_BURST = 200;
const BURST_WINDOW_SECS = 600;
const NEW_ACCOUNT_SECS = 3600;

const nowSecs = () => Math.floor(Date.now() / 1000);

/** Every refusal caused by a block or privacy reads the same, so nobody learns who blocked whom. */
export const NOT_AVAILABLE = "Not available";

export function assertVerdict(v: Verdict): void {
  if (v.ok) return;
  if (v.reason === "sanctioned") throw new ApiException("forbidden", "You can't do that right now");
  if (v.reason === "rate") throw new ApiException("rate_limited", "Slow down a little");
  throw new ApiException("not_found", NOT_AVAILABLE);
}

export interface FollowResult {
  state: FollowState;
  bell: boolean;
}

interface EdgeRow {
  status: "active" | "pending";
  notify_bell: number;
}

export async function edgeOf(env: Pick<Env, "DB">, a: string, b: string) {
  return env.DB.prepare(
    "SELECT status, notify_bell FROM follows WHERE follower = ? AND followee = ?",
  )
    .bind(a, b)
    .first<EdgeRow>();
}

const resultOf = (e: EdgeRow | null): FollowResult =>
  e
    ? { state: e.status === "active" ? "following" : "requested", bell: e.notify_bell === 1 }
    : { state: "none", bell: false };

/** Under an hour old and never bought a ticket: 10 follows a day (follow-farming accounts). */
async function isFreshAccount(env: Env, wallet: string): Promise<boolean> {
  const [p, t] = await env.DB.batch([
    env.DB.prepare("SELECT created_at FROM players WHERE wallet = ?").bind(wallet),
    env.DB.prepare("SELECT 1 FROM tickets WHERE owner = ? LIMIT 1").bind(wallet),
  ]);
  const created = (p?.results[0] as { created_at?: number } | undefined)?.created_at;
  const young = created === undefined || created > nowSecs() - NEW_ACCOUNT_SECS;
  return young && !t?.results.length;
}

/**
 * actor follows target. Idempotent: following again returns the current state and changes
 * nothing. `waitUntil` runs the notification and burst check after the response.
 */
export async function follow(
  env: Env,
  actor: string,
  target: string,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<FollowResult> {
  if (actor === target) throw new ApiException("bad_request", "You can't follow yourself");
  assertVerdict(await safety.canInteract(env, actor, target, "follow"));

  const existing = await edgeOf(env, actor, target);
  if (existing) return resultOf(existing);

  const counts = await env.DB.prepare("SELECT following FROM follow_counts WHERE wallet = ?")
    .bind(actor)
    .first<{ following: number }>();
  if ((counts?.following ?? 0) >= FOLLOW_CAP) {
    throw new ApiException(
      "conflict",
      `You follow ${FOLLOW_CAP.toLocaleString("en")} players, the most allowed`,
    );
  }

  await rateLimit(env, `follow:${actor}`, FOLLOWS_PER_HOUR, 3600, "Too many follows, try later");
  if (await isFreshAccount(env, actor)) {
    await rateLimit(
      env,
      `follow-new:${actor}`,
      NEW_ACCOUNT_FOLLOWS_PER_DAY,
      86_400,
      "New accounts can follow a few players a day. Play a vault to lift the limit",
    );
  }

  const pending = (await getPrivacy(env, target)).approveFollowers;
  const status = pending ? "pending" : "active";
  const now = nowSecs();
  const db = env.DB;
  const noEdge = "NOT EXISTS (SELECT 1 FROM follows WHERE follower = ?1 AND followee = ?2)";
  const targetCol = pending ? "requests" : "followers";
  const [, , inserted, seen] = await db.batch([
    db
      .prepare(
        pending
          ? // A request doesn't count as following until it's accepted; still make the row.
            `INSERT INTO follow_counts (wallet) SELECT ?1 WHERE ${noEdge}
             ON CONFLICT(wallet) DO NOTHING`
          : `INSERT INTO follow_counts (wallet, following) SELECT ?1, 1 WHERE ${noEdge}
             ON CONFLICT(wallet) DO UPDATE SET following = following + 1`,
      )
      .bind(actor, target),
    db
      .prepare(
        `INSERT INTO follow_counts (wallet, ${targetCol}) SELECT ?2, 1 WHERE ${noEdge}
         ON CONFLICT(wallet) DO UPDATE SET ${targetCol} = ${targetCol} + 1`,
      )
      .bind(actor, target),
    db
      .prepare(
        `INSERT INTO follows (follower, followee, status, notify_bell, created_at)
         VALUES (?, ?, ?, 0, ?) ON CONFLICT(follower, followee) DO NOTHING RETURNING id`,
      )
      .bind(actor, target, status, now),
    db
      .prepare(
        `INSERT INTO follow_seen (follower, followee, created_at) VALUES (?, ?, ?)
         ON CONFLICT DO NOTHING RETURNING 1 AS first`,
      )
      .bind(actor, target, now),
  ]);
  forgetWallet(actor);

  if (!inserted?.results.length) return resultOf(await edgeOf(env, actor, target));

  // New follower notifies once per pair, ever: unfollow and refollow can't ping again.
  if (seen?.results.length) {
    waitUntil(
      notifier.notify(env, {
        kind: pending ? "follow_request" : "new_follower",
        to: target,
        actor,
        ref: { type: "wallet", id: actor },
        dedupeKey: `${pending ? "follow_request" : "follow"}:${actor}:${target}`,
        groupKey: pending ? undefined : `new_follower:${target}`,
      }),
    );
  }
  waitUntil(checkBurst(env, target));
  return { state: pending ? "requested" : "following", bell: false };
}

// Flag a burst once per window per isolate; moderation decides, nothing happens automatically.
const flagged = new Map<string, number>();

async function checkBurst(env: Env, target: string): Promise<void> {
  try {
    await rateLimit(env, `followburst:${target}`, FOLLOW_BURST, BURST_WINDOW_SECS);
  } catch (err) {
    if (!(err instanceof ApiException) || err.code !== "rate_limited") return;
    const last = flagged.get(target) ?? 0;
    if (Date.now() - last < BURST_WINDOW_SECS * 1000) return;
    if (flagged.size > 1_000) flagged.clear();
    flagged.set(target, Date.now());
    await safety.flag(env, {
      kind: "spam_follow",
      wallet: target,
      details: { followers: FOLLOW_BURST, windowSecs: BURST_WINDOW_SECS },
    });
  }
}

/** actor stops following target (or withdraws a request). Idempotent. */
export async function unfollow(env: Env, actor: string, target: string): Promise<FollowResult> {
  await rateLimit(env, `follow:${actor}`, FOLLOWS_PER_HOUR, 3600, "Too many follows, try later");
  await env.DB.batch(removeEdgeStatements(env.DB, actor, target));
  forgetWallet(actor, target);
  return { state: "none", bell: false };
}

/** owner accepts requester's pending follow. Idempotent; false when there was no request. */
export async function acceptRequest(env: Env, owner: string, requester: string): Promise<boolean> {
  const db = env.DB;
  const isPending =
    "EXISTS (SELECT 1 FROM follows WHERE follower = ?1 AND followee = ?2 AND status = 'pending')";
  const [, , updated] = await db.batch([
    db
      .prepare(
        `INSERT INTO follow_counts (wallet, following) SELECT ?1, 1 WHERE ${isPending}
         ON CONFLICT(wallet) DO UPDATE SET following = following + 1`,
      )
      .bind(requester, owner),
    db
      .prepare(
        `UPDATE follow_counts SET followers = followers + 1, requests = MAX(requests - 1, 0)
         WHERE wallet = ?2 AND ${isPending}`,
      )
      .bind(requester, owner),
    db
      .prepare(
        `UPDATE follows SET status = 'active' WHERE follower = ? AND followee = ? AND status = 'pending'
         RETURNING id`,
      )
      .bind(requester, owner),
  ]);
  forgetWallet(owner, requester);
  return Boolean(updated?.results.length);
}

/** owner declines a pending request. Silent to the requester. Idempotent. */
export async function declineRequest(env: Env, owner: string, requester: string): Promise<boolean> {
  const edge = await edgeOf(env, requester, owner);
  if (edge?.status !== "pending") return false;
  await env.DB.batch(removeEdgeStatements(env.DB, requester, owner));
  return true;
}

/** Turn alerts for a followed player on or off. Only an accepted follow has a bell. */
export async function setBell(
  env: Env,
  actor: string,
  target: string,
  on: boolean,
): Promise<FollowResult> {
  await env.DB.prepare(
    `UPDATE follows SET notify_bell = ? WHERE follower = ? AND followee = ? AND status = 'active'`,
  )
    .bind(on ? 1 : 0, actor, target)
    .run();
  return resultOf(await edgeOf(env, actor, target));
}
