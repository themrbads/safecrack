// Owned by workstream: social-graph. Contract 3 of docs/roadmap/briefs/wave3-contracts.md: the
// one place every social feature asks "do these two follow each other, and what did they allow?".
// These helpers work whether or not FEATURE_SOCIAL_GRAPH is on, so other workstreams can test.
//
// Reads are cached per isolate (privacy 30 s, followed ids 60 s); a write in this isolate drops
// the entry, other isolates catch up within the TTL. ADR 0017.
import {
  type ActivityInput,
  activityInputSchema,
  ACTIVITY_PAYLOAD_MAX_BYTES,
  DEFAULT_PRIVACY,
  type DmPolicy,
  FOLLOW_CAP,
  type MuteScope,
  type Privacy,
} from "@safecrack/shared";
import type { Env } from "../lib/env";
import { log } from "../lib/log";

/** The graph only needs D1; tests and other workstreams can pass a partial env. */
export type GraphEnv = Pick<Env, "DB">;

const nowSecs = () => Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------------------------------------
// Isolate cache

const PRIVACY_TTL_MS = 30_000;
const FOLLOWING_TTL_MS = 60_000;
const MAX_ENTRIES = 2_000;
const privacyCache = new Map<string, { at: number; value: Privacy }>();
const followingCache = new Map<string, { at: number; value: string[] }>();

function cached<V>(map: Map<string, { at: number; value: V }>, key: string, ttl: number) {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > ttl) {
    map.delete(key);
    return undefined;
  }
  return hit.value;
}

function remember<V>(map: Map<string, { at: number; value: V }>, key: string, value: V) {
  if (map.size >= MAX_ENTRIES) map.delete(map.keys().next().value as string);
  map.set(key, { at: Date.now(), value });
}

/** Drop a wallet's cached privacy and followed ids in this isolate (after it changes them). */
export function forgetWallet(...wallets: string[]) {
  for (const w of wallets) {
    privacyCache.delete(w);
    followingCache.delete(w);
  }
}

export function clearGraphCache() {
  privacyCache.clear();
  followingCache.clear();
}

// ---------------------------------------------------------------------------------------------
// Follows

/** Does `a` follow `b` (accepted follows only; a pending request is not a follow)? */
export async function isFollowing(env: GraphEnv, a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  const row = await env.DB.prepare(
    "SELECT 1 FROM follows WHERE follower = ? AND followee = ? AND status = 'active'",
  )
    .bind(a, b)
    .first();
  return row !== null;
}

/** Friends = follow each other (both accepted). One query. */
export async function areFriends(env: GraphEnv, a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM follows WHERE status = 'active'
       AND ((follower = ?1 AND followee = ?2) OR (follower = ?2 AND followee = ?1))`,
  )
    .bind(a, b)
    .first<{ n: number }>();
  return row?.n === 2;
}

/** Wallets `wallet` follows (accepted), newest first, at most FOLLOW_CAP. Cached 60 s. */
export async function followingIds(env: GraphEnv, wallet: string): Promise<string[]> {
  const hit = cached(followingCache, wallet, FOLLOWING_TTL_MS);
  if (hit) return hit;
  const { results } = await env.DB.prepare(
    `SELECT followee FROM follows WHERE follower = ? AND status = 'active'
     ORDER BY created_at DESC, id DESC LIMIT ?`,
  )
    .bind(wallet, FOLLOW_CAP)
    .all<{ followee: string }>();
  const ids = results.map((r) => r.followee);
  remember(followingCache, wallet, ids);
  return ids;
}

/**
 * Followers of `wallet` who turned the bell on (alerts for that player). For `notifications`:
 * the bell is the only trigger for followed-activity pushes.
 */
export async function bellFollowerIds(
  env: GraphEnv,
  wallet: string,
  limit = 500,
): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT follower FROM follows
     WHERE followee = ? AND status = 'active' AND notify_bell = 1
     ORDER BY follower LIMIT ?`,
  )
    .bind(wallet, Math.min(Math.max(1, limit), FOLLOW_CAP))
    .all<{ follower: string }>();
  return results.map((r) => r.follower);
}

/**
 * Statements that remove the edge a → b (any status) and fix both count rows. Run them in one
 * `db.batch` (a transaction) so counts never drift from the rows.
 */
export function removeEdgeStatements(db: D1Database, a: string, b: string): D1PreparedStatement[] {
  const edge = (status: string) =>
    `EXISTS (SELECT 1 FROM follows WHERE follower = ?1 AND followee = ?2 AND status = '${status}')`;
  return [
    db
      .prepare(
        `UPDATE follow_counts SET following = MAX(following - 1, 0)
         WHERE wallet = ?1 AND ${edge("active")}`,
      )
      .bind(a, b),
    db
      .prepare(
        `UPDATE follow_counts SET followers = MAX(followers - 1, 0)
         WHERE wallet = ?2 AND ${edge("active")}`,
      )
      .bind(a, b),
    db
      .prepare(
        `UPDATE follow_counts SET requests = MAX(requests - 1, 0)
         WHERE wallet = ?2 AND ${edge("pending")}`,
      )
      .bind(a, b),
    db.prepare("DELETE FROM follows WHERE follower = ?1 AND followee = ?2").bind(a, b),
  ];
}

/**
 * Remove follows (and pending requests) both ways between `a` and `b`. Moderation calls this when
 * one blocks the other. Idempotent.
 */
export async function severFollows(env: GraphEnv, a: string, b: string): Promise<void> {
  if (a === b) return;
  await env.DB.batch([
    ...removeEdgeStatements(env.DB, a, b),
    ...removeEdgeStatements(env.DB, b, a),
  ]);
  forgetWallet(a, b);
}

// ---------------------------------------------------------------------------------------------
// Privacy and mutes

interface PrivacyRow {
  approve_followers: number;
  show_followers: number;
  show_following: number;
  show_activity: number;
  dm: string;
  appear_in_suggestions: number;
}

export function privacyFromRow(row: PrivacyRow | null | undefined): Privacy {
  if (!row) return { ...DEFAULT_PRIVACY };
  return {
    dm: (["everyone", "requests", "followers", "nobody"].includes(row.dm)
      ? row.dm
      : DEFAULT_PRIVACY.dm) as DmPolicy,
    approveFollowers: row.approve_followers === 1,
    showFollowers: row.show_followers === 1,
    showFollowing: row.show_following === 1,
    showActivity: row.show_activity === 1,
    appearInSuggestions: row.appear_in_suggestions === 1,
  };
}

/** A wallet's privacy; DEFAULT_PRIVACY when it never changed anything. Cached 30 s. */
export async function getPrivacy(env: GraphEnv, wallet: string): Promise<Privacy> {
  const hit = cached(privacyCache, wallet, PRIVACY_TTL_MS);
  if (hit) return hit;
  const row = await env.DB.prepare("SELECT * FROM privacy_settings WHERE wallet = ?")
    .bind(wallet)
    .first<PrivacyRow>();
  const value = privacyFromRow(row);
  remember(privacyCache, wallet, value);
  return value;
}

/** Privacy for many wallets in one query (lists, the queue consumer). Not cached. */
export async function getPrivacyMany(
  env: GraphEnv,
  wallets: string[],
): Promise<Map<string, Privacy>> {
  const out = new Map<string, Privacy>();
  const unique = [...new Set(wallets)];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const { results } = await env.DB.prepare(
      `SELECT * FROM privacy_settings WHERE wallet IN (${chunk.map(() => "?").join(",")})`,
    )
      .bind(...chunk)
      .all<PrivacyRow & { wallet: string }>();
    for (const r of results) out.set(r.wallet, privacyFromRow(r));
  }
  for (const w of unique) if (!out.has(w)) out.set(w, { ...DEFAULT_PRIVACY });
  return out;
}

/**
 * Wallets `wallet` muted. `scope: "feed"` returns every mute (all mutes hide from the feed);
 * `scope: "all"` returns only mutes that also cover replies and notifications.
 */
export async function mutedSet(
  env: GraphEnv,
  wallet: string,
  scope: MuteScope = "all",
): Promise<Set<string>> {
  const sql =
    scope === "feed"
      ? "SELECT muted FROM mutes WHERE muter = ?"
      : "SELECT muted FROM mutes WHERE muter = ? AND scope = 'all'";
  const { results } = await env.DB.prepare(sql).bind(wallet).all<{ muted: string }>();
  return new Set(results.map((r) => r.muted));
}

// ---------------------------------------------------------------------------------------------
// Activity

/**
 * Store one feed-worthy activity. Safe to call twice (unique `dedupeKey`). Skips wallets with
 * `showActivity` off. Never throws: a bad input or a D1 error is logged and dropped, because
 * callers run this inside `ctx.waitUntil` next to their real work.
 */
export async function recordActivity(env: GraphEnv, input: ActivityInput): Promise<void> {
  try {
    const parsed = activityInputSchema.safeParse(input);
    if (!parsed.success) {
      log("warn", "social.activity_invalid", { kind: input?.kind, key: input?.dedupeKey });
      return;
    }
    const a = parsed.data;
    await activityInsert(env.DB, a).run();
  } catch (err) {
    log("error", "social.activity_failed", { key: input?.dedupeKey, err: String(err) });
  }
}

/** The INSERT for one validated activity (the queue consumer batches many). */
export function activityInsert(db: D1Database, a: ActivityInput, now = nowSecs()) {
  let payload = JSON.stringify(a.payload ?? {});
  if (new TextEncoder().encode(payload).length > ACTIVITY_PAYLOAD_MAX_BYTES) {
    log("warn", "social.activity_payload_too_big", { key: a.dedupeKey });
    payload = "{}";
  }
  return db
    .prepare(
      `INSERT INTO activities (actor, kind, ref_type, ref_id, payload, occurred_at, created_at, dedupe_key)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
       WHERE NOT EXISTS (SELECT 1 FROM privacy_settings WHERE wallet = ?1 AND show_activity = 0)
       ON CONFLICT(dedupe_key) DO NOTHING`,
    )
    .bind(
      a.actor,
      a.kind,
      a.ref?.type ?? null,
      a.ref?.id ?? null,
      payload,
      a.occurredAt ?? now,
      now,
      a.dedupeKey,
    );
}
