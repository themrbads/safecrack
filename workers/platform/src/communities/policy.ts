// Owned by workstream: communities. Contract 5 (docs/roadmap/briefs/wave3-contracts.md): who
// holds which role in a community, the member list, and the `community` scope policy that
// moderation's canPostIn / canRead call for scopes "community:<id>".
//
// One D1 read answers all three questions (community row LEFT JOIN my membership), cached per
// isolate for a few seconds because chat and discussions ask on every message and post.
// Global staff (ADMIN_WALLETS, moderators table) are checked by moderation before this policy.
import type { CommunityRole, MemberStatus } from "@safecrack/shared/communities";
import { COMMUNITY_LIMITS, EVENT_LIMITS } from "@safecrack/shared/communities";
import type { Env } from "../lib/env";
import { permissionsFor } from "@safecrack/shared/safety";
import { registerScopePolicy, type ScopePolicy } from "../safety";

export interface Access {
  /** False when no such community exists. */
  exists: boolean;
  visibility: "public" | "private";
  archived: boolean;
  /** The viewer's membership state, null when they have no row. */
  status: MemberStatus | null;
  /** Only set while the membership is active. */
  role: CommunityRole | null;
}

/** Moderation and chat ask on every message, but a kick or an archive must land at once. */
const FRESH = { fresh: true } as const;

const NONE: Access = {
  exists: false,
  visibility: "private",
  archived: true,
  status: null,
  role: null,
};

const CACHE_TTL_MS = 10_000;
const CACHE_MAX = 5_000;
const cache = new Map<string, { at: number; access: Access }>();

/** Drop cached answers after a write (same isolate). Other isolates expire within 10 s. */
export function forgetAccess(communityId: string, wallet?: string): void {
  if (wallet) {
    cache.delete(`${communityId}|${wallet}`);
    return;
  }
  for (const key of cache.keys()) if (key.startsWith(`${communityId}|`)) cache.delete(key);
}

export function resetAccessCache(): void {
  cache.clear();
}

/** The community's visibility and state plus `wallet`'s membership, in one indexed read. */
export async function communityAccess(
  env: Pick<Env, "DB">,
  communityId: string | undefined,
  wallet: string | null,
  opts: { fresh?: boolean } = {},
): Promise<Access> {
  if (!communityId) return NONE;
  const key = `${communityId}|${wallet ?? ""}`;
  const hit = cache.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.access;
  const row = await env.DB.prepare(
    `SELECT c.visibility, c.archived_at, m.role, m.status
       FROM communities c
       LEFT JOIN community_members m ON m.community_id = c.id AND m.wallet = ?2
      WHERE c.id = ?1`,
  )
    .bind(communityId, wallet ?? "")
    .first<{
      visibility: "public" | "private";
      archived_at: number | null;
      role: CommunityRole | null;
      status: MemberStatus | null;
    }>();
  const access: Access = row
    ? {
        exists: true,
        visibility: row.visibility,
        archived: row.archived_at !== null,
        status: row.status,
        role: row.status === "active" ? row.role : null,
      }
    : NONE;
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, { at: Date.now(), access });
  return access;
}

/** The wallet's role in the community, or null if it isn't an active member. */
export async function communityRole(
  env: Pick<Env, "DB">,
  communityId: string,
  wallet: string,
): Promise<CommunityRole | null> {
  return (await communityAccess(env, communityId, wallet)).role;
}

/** Active members' wallets, oldest first, at most `limit` (and never more than the member cap). */
export async function memberIds(
  env: Pick<Env, "DB">,
  communityId: string,
  limit: number = COMMUNITY_LIMITS.membersMax,
): Promise<string[]> {
  const n = Math.max(0, Math.min(Math.floor(limit), COMMUNITY_LIMITS.membersMax));
  if (n === 0) return [];
  const { results } = await env.DB.prepare(
    `SELECT wallet FROM community_members
      WHERE community_id = ?1 AND status = 'active'
      ORDER BY joined_at, wallet LIMIT ?2`,
  )
    .bind(communityId, n)
    .all<{ wallet: string }>();
  return results.map((r) => r.wallet);
}

/**
 * Which public communities each wallet is an active member of (for follow-based feeds and
 * "communities your friends are in"). Private and archived communities are left out so they
 * never leak to outsiders. At most 100 wallets per call (one indexed read).
 */
export async function communityIdsOf(
  env: Pick<Env, "DB">,
  wallets: readonly string[],
): Promise<Map<string, string[]>> {
  const list = [...new Set(wallets)].slice(0, 100);
  const out = new Map<string, string[]>();
  if (list.length === 0) return out;
  const marks = list.map((_, i) => `?${i + 1}`).join(", ");
  const { results } = await env.DB.prepare(
    `SELECT m.wallet, m.community_id FROM community_members m
       JOIN communities c ON c.id = m.community_id
      WHERE m.wallet IN (${marks}) AND m.status = 'active'
        AND c.visibility = 'public' AND c.archived_at IS NULL`,
  )
    .bind(...list)
    .all<{ wallet: string; community_id: string }>();
  for (const r of results) {
    const ids = out.get(r.wallet) ?? [];
    ids.push(r.community_id);
    out.set(r.wallet, ids);
  }
  return out;
}

/** Chat room ref of a live discussion event: `<communityId>--ev<eventId>` (ids never hold "--"). */
export const eventRoomRef = (communityId: string, eventId: number) =>
  `${communityId}--ev${eventId}`;

/** Splits a scope id into the community and, for event rooms, the event. */
export function parseCommunityScope(
  scopeId: string | undefined,
): { communityId: string; eventId: number | null } | null {
  if (!scopeId) return null;
  const m = /^([a-z0-9_-]+?)--ev(\d+)$/.exec(scopeId);
  return m
    ? { communityId: m[1] as string, eventId: Number(m[2]) }
    : { communityId: scopeId, eventId: null };
}

/** Is a live discussion room open for posting? From 10 minutes before the start to the end. */
export async function eventRoomOpen(
  env: Pick<Env, "DB">,
  communityId: string,
  eventId: number,
  now = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const r = await env.DB.prepare(
    `SELECT starts_at, ends_at, status FROM community_events
     WHERE id = ?1 AND community_id = ?2 AND kind = 'discussion'`,
  )
    .bind(eventId, communityId)
    .first<{ starts_at: number; ends_at: number; status: string }>();
  return (
    !!r &&
    r.status === "scheduled" &&
    now >= r.starts_at - EVENT_LIMITS.roomEarlySecs &&
    now <= r.ends_at
  );
}

/** Read: public communities always; private ones (and archived ones) only for their members. */
export function canReadAccess(a: Access): boolean {
  if (!a.exists) return false;
  if (a.archived) return a.role === "owner" || a.role === "admin" || a.role === "mod";
  return a.visibility === "public" || a.role !== null;
}

export const communityPolicy: ScopePolicy = {
  // Event rooms ("<id>--ev<n>") read like their community and take posts only while open.
  async canRead(env, wallet, scopeId) {
    const s = parseCommunityScope(scopeId);
    return canReadAccess(await communityAccess(env, s?.communityId, wallet, FRESH));
  },
  // Moderation checks sanctions (mutes, bans) and guidelines before this; here only membership.
  async canPost(env, wallet, scopeId) {
    const s = parseCommunityScope(scopeId);
    const a = await communityAccess(env, s?.communityId, wallet, FRESH);
    if (a.status === "banned") return { ok: false, reason: "sanctioned" };
    if (!s || !a.exists || a.archived || a.role === null) return { ok: false, reason: "privacy" };
    if (s.eventId !== null && !(await eventRoomOpen(env, s.communityId, s.eventId))) {
      return { ok: false, reason: "privacy" };
    }
    return { ok: true };
  },
  async canModerate(env, wallet, scopeId, permission) {
    const s = parseCommunityScope(scopeId);
    const a = await communityAccess(env, s?.communityId, wallet, FRESH);
    return a.exists && permissionsFor(a.role).includes(permission);
  },
  async roleOf(env, wallet, scopeId) {
    const s = parseCommunityScope(scopeId);
    return s ? (await communityAccess(env, s.communityId, wallet, FRESH)).role : null;
  },
};

registerScopePolicy("community", communityPolicy);
