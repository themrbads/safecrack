// Owned by workstream: communities. Joining, leaving, requests, invites, roles, bans, transfers.
//
// Counts stay exact without COUNT(*): each membership write is guarded by the state we read
// ("WHERE status = 'pending'"), and the counter UPDATE right after it in the same db.batch adds
// SQLite's changes(), which is 0 when a double submit already did the work.
import {
  COMMUNITY_LIMITS,
  type CommunityRole,
  canSetRole,
  type MemberStatus,
} from "@safecrack/shared/communities";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { rateLimit } from "../lib/rate-limit";
import { blockedSet, canInteract, notify, recordActivity } from "./deps";
import { forgetAccess } from "./policy";
import { type CommunityRow, isAdminWallet, notAvailable, OWNED } from "./store";

export interface MemberRow {
  role: CommunityRole;
  status: MemberStatus;
  notify_pref: "all" | "announcements" | "none";
  rules_accepted: number;
  joined_at: number | null;
}

export async function membershipOf(
  env: Pick<Env, "DB">,
  communityId: string,
  wallet: string,
): Promise<MemberRow | null> {
  return env.DB.prepare(
    `SELECT role, status, notify_pref, rules_accepted, joined_at FROM community_members
     WHERE community_id = ?1 AND wallet = ?2`,
  )
    .bind(communityId, wallet)
    .first<MemberRow>();
}

const counters = (db: D1Database, id: string, activeDelta: 1 | -1 | 0, pendingDelta: 1 | -1 | 0) =>
  db
    .prepare(
      `UPDATE communities SET
         member_count = member_count + (?2 * changes()),
         pending_count = MAX(0, pending_count + (?3 * changes())),
         last_active_at = ?4
       WHERE id = ?1`,
    )
    .bind(id, activeDelta, pendingDelta, Math.floor(Date.now() / 1000));

/** Move one member row from `from` (null = no row) to `to`, and fix the counters by changes(). */
function moveStatements(
  db: D1Database,
  id: string,
  wallet: string,
  from: MemberStatus | null,
  to: MemberStatus,
  now: number,
  extra: { role?: CommunityRole; rulesAccepted?: number; invitedBy?: string } = {},
): D1PreparedStatement[] {
  const delta = (s: MemberStatus | null, which: MemberStatus) => (s === which ? 1 : 0);
  const active = (delta(to, "active") - delta(from, "active")) as 1 | -1 | 0;
  const pending = (delta(to, "pending") - delta(from, "pending")) as 1 | -1 | 0;
  const write =
    from === null
      ? db
          .prepare(
            `INSERT INTO community_members (community_id, wallet, role, status, joined_at,
               updated_at, rules_accepted, invited_by)
             VALUES (?1, ?2, ?3, ?4, CASE WHEN ?4 = 'active' THEN ?5 END, ?5, ?6, ?7)
             ON CONFLICT (community_id, wallet) DO NOTHING`,
          )
          .bind(
            id,
            wallet,
            extra.role ?? "member",
            to,
            now,
            extra.rulesAccepted ?? 0,
            extra.invitedBy ?? null,
          )
      : db
          .prepare(
            `UPDATE community_members SET status = ?4, updated_at = ?5,
               role = COALESCE(?6, role),
               joined_at = CASE WHEN ?4 = 'active' THEN COALESCE(joined_at, ?5) ELSE joined_at END,
               rules_accepted = MAX(rules_accepted, COALESCE(?7, 0)),
               invited_by = COALESCE(?8, invited_by)
             WHERE community_id = ?1 AND wallet = ?2 AND status = ?3`,
          )
          .bind(
            id,
            wallet,
            from,
            to,
            now,
            extra.role ?? null,
            extra.rulesAccepted ?? null,
            extra.invitedBy ?? null,
          );
  return [write, counters(db, id, active, pending)];
}

/** Leaving or being banned drops the wallet's RSVPs here (and their share of the counts). */
function dropRsvps(db: D1Database, id: string, wallet: string): D1PreparedStatement[] {
  const mine = "SELECT id FROM community_events WHERE community_id = ?1";
  return [
    db
      .prepare(
        `UPDATE community_events SET rsvp_count = MAX(0, rsvp_count - 1)
         WHERE community_id = ?1
           AND id IN (SELECT event_id FROM event_rsvps WHERE wallet = ?2 AND event_id IN (${mine}))`,
      )
      .bind(id, wallet),
    db
      .prepare(`DELETE FROM event_rsvps WHERE wallet = ?2 AND event_id IN (${mine})`)
      .bind(id, wallet),
  ];
}

async function joinedCount(env: Pick<Env, "DB">, wallet: string): Promise<number> {
  const r = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM community_members WHERE wallet = ?1 AND status = 'active'",
  )
    .bind(wallet)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

export interface InviteRow {
  code: string;
  community_id: string;
  created_by: string;
  max_uses: number;
  uses: number;
  expires_at: number;
  revoked_at: number | null;
}

export type JoinResult = { status: MemberStatus; role: CommunityRole | null };

/**
 * Join (idempotent). open -> active; request -> pending (queue capped at 200); invite -> needs a
 * valid code or a direct invite. Banned members and wallets the owner blocked get "Not
 * available", whatever the code says. Communities with rules need the current rules version.
 */
export async function join(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  c: CommunityRow,
  wallet: string,
  opts: { invite?: string; rulesVersion?: number },
  now: number,
): Promise<JoinResult> {
  if (c.archived_at !== null) notAvailable();
  const me = await membershipOf(env, c.id, wallet);
  if (me?.status === "active") return { status: "active", role: me.role };
  if (me?.status === "banned") notAvailable();
  if ((await blockedSet(env, c.owner)).has(wallet)) notAvailable();

  let invite: InviteRow | null = null;
  if (opts.invite) {
    invite = await env.DB.prepare(
      `SELECT code, community_id, created_by, max_uses, uses, expires_at, revoked_at
       FROM community_invites WHERE code = ?1`,
    )
      .bind(opts.invite)
      .first<InviteRow>();
    const ok =
      invite &&
      invite.community_id === c.id &&
      invite.revoked_at === null &&
      invite.expires_at > now &&
      invite.uses < invite.max_uses;
    if (!ok) throw new ApiException("bad_request", "That invite has expired or was used up.");
    // An invite is only as good as the person who made it: demoted or gone, it stops working.
    if (invite && !(await onTeam(env, c, invite.created_by))) {
      throw new ApiException("bad_request", "That invite has expired or was used up.");
    }
  }

  const activate = Boolean(invite) || me?.status === "invited" || c.join_mode === "open";
  if (!activate && c.join_mode === "invite") {
    throw new ApiException("forbidden", "This community is invite only.");
  }
  if (activate) {
    const rules = JSON.parse(c.rules || "[]") as string[];
    if (rules.length > 0 && opts.rulesVersion !== c.rules_version) {
      throw new ApiException("conflict", "Read and accept the rules first.", {
        problem: "rules",
        rules,
        version: c.rules_version,
      });
    }
    if (c.member_count >= COMMUNITY_LIMITS.membersMax) {
      throw new ApiException("conflict", "This community is full.", { problem: "full" });
    }
    if ((await joinedCount(env, wallet)) >= COMMUNITY_LIMITS.joinedMax) {
      throw new ApiException(
        "conflict",
        `You are in ${COMMUNITY_LIMITS.joinedMax} communities. Leave one first.`,
        { problem: "joined" },
      );
    }
    if (invite) {
      // Claim the use first, guarded in the write, so two joins can't both take the last one.
      const claimed = await env.DB.prepare(
        `UPDATE community_invites SET uses = uses + 1
         WHERE code = ?1 AND uses < max_uses AND revoked_at IS NULL AND expires_at > ?2`,
      )
        .bind(invite.code, now)
        .run();
      if (!claimed.meta.changes) {
        throw new ApiException("bad_request", "That invite has expired or was used up.");
      }
    }
    await env.DB.batch(
      moveStatements(env.DB, c.id, wallet, me?.status ?? null, "active", now, {
        rulesAccepted: c.rules_version,
        invitedBy: invite?.created_by,
      }),
    );
    forgetAccess(c.id, wallet);
    if (c.visibility === "public") {
      ctx.waitUntil(
        recordActivity(env, {
          actor: wallet,
          kind: "joined_community",
          ref: { type: "community", id: c.id },
          payload: { slug: c.slug, name: c.name },
          dedupeKey: `joined:${c.id}:${wallet}`,
        }),
      );
    }
    const after = await membershipOf(env, c.id, wallet);
    return { status: after?.status ?? "active", role: after?.role ?? "member" };
  }

  // request mode
  if (me?.status === "pending") return { status: "pending", role: null };
  await checkRequester(env, c, wallet, now);
  // Someone who was turned down (or left) can ask again, but only a few times a day.
  if (me?.status === "left") {
    await rateLimit(
      env,
      `communities:rerequest:${c.id}:${wallet}`,
      3,
      86_400,
      "You asked a few times already. Try again tomorrow.",
    );
  }
  if (c.pending_count >= COMMUNITY_LIMITS.pendingMax) {
    throw new ApiException("conflict", "Too many people are waiting to join. Try again later.", {
      problem: "queue",
    });
  }
  await env.DB.batch(moveStatements(env.DB, c.id, wallet, me?.status ?? null, "pending", now));
  forgetAccess(c.id, wallet);
  return { status: "pending", role: null };
}

/** Wallets younger than this, with no ticket yet, can't ask to join (anti-spam). */
export const REQUEST_MIN_AGE_SECS = 86_400;
/** Pending requests one wallet can have open across all communities. */
export const REQUEST_PENDING_MAX = 5;

/** The owner, or an active admin: the people whose invites still count. */
async function onTeam(env: Env, c: CommunityRow, wallet: string): Promise<boolean> {
  if (wallet === c.owner) return true;
  const m = await membershipOf(env, c.id, wallet);
  return m?.status === "active" && (m.role === "admin" || m.role === "owner");
}

/**
 * Who may ask to join a request-mode community: not sanctioned site-wide, has played (a ticket)
 * or has been here a day, and doesn't spray requests (5 open at once, across communities).
 */
async function checkRequester(env: Env, c: CommunityRow, wallet: string, now: number) {
  if (isAdminWallet(env, wallet)) return;
  const v = await canInteract(env, wallet, c.owner, "invite");
  if (!v.ok) notAvailable();
  const r = await env.DB.prepare(
    `SELECT (SELECT created_at FROM players WHERE wallet = ?1) AS createdAt,
            EXISTS (SELECT 1 FROM tickets WHERE owner = ?1) AS hasTicket,
            (SELECT COUNT(*) FROM community_members WHERE wallet = ?1 AND status = 'pending') AS pending`,
  )
    .bind(wallet)
    .first<{ createdAt: number | null; hasTicket: number; pending: number }>();
  const aged = r?.createdAt != null && now - r.createdAt >= REQUEST_MIN_AGE_SECS;
  if (!aged && !r?.hasTicket) {
    throw new ApiException("forbidden", "Play a round or come back tomorrow to ask to join.", {
      problem: "new_account",
    });
  }
  if ((r?.pending ?? 0) >= REQUEST_PENDING_MAX) {
    throw new ApiException(
      "conflict",
      `You have ${REQUEST_PENDING_MAX} requests waiting. Wait for an answer or withdraw one.`,
      { problem: "pending_cap" },
    );
  }
}

/** Leave (idempotent). Pending requests and invites are withdrawn the same way. Owners transfer first. */
export async function leave(env: Env, c: CommunityRow, wallet: string, now: number): Promise<void> {
  const me = await membershipOf(env, c.id, wallet);
  if (!me || me.status === "left" || me.status === "banned") return;
  if (me.status === "active" && me.role === "owner") {
    throw new ApiException("conflict", "Hand the community to someone else before you leave.");
  }
  await env.DB.batch([
    ...moveStatements(env.DB, c.id, wallet, me.status, "left", now, { role: "member" }),
    ...dropRsvps(env.DB, c.id, wallet),
  ]);
  forgetAccess(c.id, wallet);
}

/** Accept or reject join requests in bulk. Returns how many changed (never the wallets). */
export async function decideRequests(
  env: Env,
  c: CommunityRow,
  wallets: string[],
  action: "accept" | "reject",
  now: number,
): Promise<number> {
  const unique = [...new Set(wallets)];
  const marks = unique.map((_, i) => `?${i + 2}`).join(",");
  const { results } = await env.DB.prepare(
    `SELECT wallet FROM community_members
     WHERE community_id = ?1 AND status = 'pending' AND wallet IN (${marks})`,
  )
    .bind(c.id, ...unique)
    .all<{ wallet: string }>();
  let pending = results.map((r) => r.wallet);
  if (action === "accept" && pending.length) {
    const marks2 = pending.map((_, i) => `?${i + 1}`).join(",");
    const full = await env.DB.prepare(
      `SELECT wallet FROM community_members WHERE status = 'active' AND wallet IN (${marks2})
       GROUP BY wallet HAVING COUNT(*) >= ${COMMUNITY_LIMITS.joinedMax}`,
    )
      .bind(...pending)
      .all<{ wallet: string }>();
    const skip = new Set(full.results.map((r) => r.wallet));
    const room = Math.max(0, COMMUNITY_LIMITS.membersMax - c.member_count);
    pending = pending.filter((w) => !skip.has(w)).slice(0, room);
  }
  if (!pending.length) return 0;
  const to: MemberStatus = action === "accept" ? "active" : "left";
  await env.DB.batch(
    pending.flatMap((w) =>
      moveStatements(env.DB, c.id, w, "pending", to, now, { rulesAccepted: 0 }),
    ),
  );
  for (const w of pending) forgetAccess(c.id, w);
  return pending.length;
}

/**
 * Change a member's role inside the owner/admin rules (canSetRole). The route has already checked
 * that the actor may set roles at all; every refusal here (not a member, owner, same role, rank)
 * is the same 403, so nobody can probe membership or roles through it.
 */
export async function setRole(
  env: Env,
  c: CommunityRow,
  actorRole: CommunityRole | null,
  target: string,
  role: CommunityRole,
  now: number,
): Promise<void> {
  const t = await membershipOf(env, c.id, target);
  if (t?.status !== "active" || !canSetRole(actorRole, t.role, role)) {
    throw new ApiException("forbidden", "You can't change that member's role.");
  }
  await env.DB.prepare(
    `UPDATE community_members SET role = ?3, updated_at = ?4
     WHERE community_id = ?1 AND wallet = ?2 AND status = 'active' AND role != 'owner'`,
  )
    .bind(c.id, target, role, now)
    .run();
  forgetAccess(c.id, target);
}

const RANK: Record<CommunityRole, number> = { owner: 3, admin: 2, mod: 1, member: 0 };

/**
 * Ban from this community: they leave, can't rejoin by request or code, and the invites they made
 * stop working. Nobody bans someone of their own rank or above; global admins can ban anyone
 * but the owner.
 */
export async function ban(
  env: Env,
  c: CommunityRow,
  actor: string,
  actorRole: CommunityRole | null,
  target: string,
  now: number,
): Promise<void> {
  if (target === actor) throw new ApiException("bad_request", "You can't ban yourself.");
  const t = await membershipOf(env, c.id, target);
  if (t?.status === "banned") return;
  const targetRank = t && t.status === "active" ? RANK[t.role] : 0;
  const actorRank = isAdminWallet(env, actor) ? 2.5 : actorRole ? RANK[actorRole] : -1;
  if (targetRank >= actorRank || (t?.role === "owner" && t.status === "active")) {
    throw new ApiException("forbidden", "You can't ban that member.");
  }
  await env.DB.batch([
    ...moveStatements(env.DB, c.id, target, t?.status ?? null, "banned", now, { role: "member" }),
    ...dropRsvps(env.DB, c.id, target),
    env.DB.prepare(
      `UPDATE community_invites SET revoked_at = ?3
       WHERE community_id = ?1 AND created_by = ?2 AND revoked_at IS NULL`,
    ).bind(c.id, target, now),
  ]);
  forgetAccess(c.id, target);
}

export async function unban(env: Env, c: CommunityRow, target: string, now: number) {
  await env.DB.batch(moveStatements(env.DB, c.id, target, "banned", "left", now));
  forgetAccess(c.id, target);
}

// ---------- ownership transfer ----------

export const TRANSFER_TTL_SECS = 7 * 86_400;

/** Throws when `wallet` already runs the maximum (taken-down communities still count). */
async function assertRoomToOwn(env: Env, wallet: string) {
  if (isAdminWallet(env, wallet)) return;
  const owned = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM communities WHERE owner = ?1 AND ${OWNED}`,
  )
    .bind(wallet)
    .first<{ n: number }>();
  if ((owned?.n ?? 0) >= COMMUNITY_LIMITS.ownedMax) {
    throw new ApiException("conflict", `You already run ${COMMUNITY_LIMITS.ownedMax} communities.`);
  }
}

export async function offerTransfer(env: Env, c: CommunityRow, to: string, now: number) {
  // A community that is archived or taken down has no one to hand over to.
  if (c.removed_at !== null) notAvailable();
  if (c.archived_at !== null)
    throw new ApiException("conflict", "Restore it before handing it over.");
  if (to === c.owner) throw new ApiException("bad_request", "You already own it.");
  const t = await membershipOf(env, c.id, to);
  if (t?.status !== "active") throw new ApiException("not_found", "Not a member");
  await assertRoomToOwn(env, to);
  await env.DB.prepare(
    `INSERT INTO community_transfers (community_id, from_wallet, to_wallet, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (community_id) DO UPDATE SET from_wallet = ?2, to_wallet = ?3, created_at = ?4,
       expires_at = ?5`,
  )
    .bind(c.id, c.owner, to, now, now + TRANSFER_TTL_SECS)
    .run();
}

export async function pendingTransfer(
  env: Pick<Env, "DB">,
  id: string,
  now: number,
): Promise<{ from_wallet: string; to_wallet: string; expires_at: number } | null> {
  return env.DB.prepare(
    `SELECT from_wallet, to_wallet, expires_at FROM community_transfers
     WHERE community_id = ?1 AND expires_at > ?2`,
  )
    .bind(id, now)
    .first();
}

/** The new owner accepts: they become owner, the old owner becomes an admin. */
export async function acceptTransfer(env: Env, c: CommunityRow, wallet: string, now: number) {
  if (c.removed_at !== null || c.archived_at !== null) notAvailable();
  const offer = await pendingTransfer(env, c.id, now);
  if (!offer || offer.to_wallet !== wallet || offer.from_wallet !== c.owner) {
    throw new ApiException("not_found", "No ownership offer for you here.");
  }
  const me = await membershipOf(env, c.id, wallet);
  if (me?.status !== "active") throw new ApiException("not_found", "Not a member");
  await assertRoomToOwn(env, wallet);
  await env.DB.batch([
    env.DB.prepare("UPDATE communities SET owner = ?2, updated_at = ?3 WHERE id = ?1").bind(
      c.id,
      wallet,
      now,
    ),
    env.DB.prepare(
      `UPDATE community_members SET role = 'admin', updated_at = ?3
       WHERE community_id = ?1 AND wallet = ?2`,
    ).bind(c.id, c.owner, now),
    env.DB.prepare(
      `UPDATE community_members SET role = 'owner', updated_at = ?3
       WHERE community_id = ?1 AND wallet = ?2`,
    ).bind(c.id, wallet, now),
    env.DB.prepare("DELETE FROM community_transfers WHERE community_id = ?1").bind(c.id),
  ]);
  forgetAccess(c.id);
}

export async function cancelTransfer(env: Env, id: string) {
  await env.DB.prepare("DELETE FROM community_transfers WHERE community_id = ?1").bind(id).run();
}

// ---------- invites ----------

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
export function newInviteCode(): string {
  return [...crypto.getRandomValues(new Uint8Array(10))].map((b) => B32[b % 32]).join("");
}

export async function createInvite(
  env: Env,
  c: CommunityRow,
  wallet: string,
  maxUses: number,
  expiresHours: number,
  now: number,
): Promise<InviteRow> {
  const row: InviteRow = {
    code: newInviteCode(),
    community_id: c.id,
    created_by: wallet,
    max_uses: maxUses,
    uses: 0,
    expires_at: now + expiresHours * 3600,
    revoked_at: null,
  };
  await env.DB.prepare(
    `INSERT INTO community_invites (code, community_id, created_by, max_uses, expires_at,
       created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
  )
    .bind(row.code, c.id, wallet, maxUses, row.expires_at, now)
    .run();
  return row;
}

/** Direct invite: an `invited` row the person can accept by joining, plus a notification. */
export async function inviteWallet(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  c: CommunityRow,
  actor: string,
  target: string,
  now: number,
): Promise<MemberStatus> {
  const t = await membershipOf(env, c.id, target);
  if (t?.status === "active" || t?.status === "invited") return t.status;
  if (t?.status === "banned") notAvailable();
  const v = await canInteract(env, actor, target, "invite");
  if (!v.ok) notAvailable();
  if ((await blockedSet(env, c.owner)).has(target)) notAvailable();
  if (t?.status === "pending") {
    // They asked already: an invite from an admin is an accept.
    await env.DB.batch(moveStatements(env.DB, c.id, target, "pending", "invited", now));
  } else {
    await env.DB.batch(
      moveStatements(env.DB, c.id, target, t?.status ?? null, "invited", now, { invitedBy: actor }),
    );
  }
  forgetAccess(c.id, target);
  ctx.waitUntil(
    notify(env, {
      kind: "community_invite",
      to: target,
      actor,
      ref: { type: "community", id: c.id },
      dedupeKey: `community:${c.id}:invite:${target}`,
      data: { community: c.slug, communityId: c.id, name: c.name },
    }),
  );
  return "invited";
}
