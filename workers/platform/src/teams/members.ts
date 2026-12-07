// Owned by workstream: teams. Rosters and invitations: join, leave, remove, roles, captaincy,
// disband. Every limit that must hold under two requests at once is part of the write itself.
import {
  canRemove,
  canSetRole,
  TEAM_LIMITS,
  type TeamRole,
  type TeamMemberStatus,
} from "@safecrack/shared/teams";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import {
  blockedSet,
  canInteract,
  ensureRoom,
  notify,
  postSystemMessage,
  roomIdFor,
  walletForHandle,
} from "./deps";
import { forgetAccess } from "./policy";
import { addHistory, isAdminWallet, notAvailable, type TeamRow } from "./store";

type Ctx = Pick<ExecutionContext, "waitUntil">;

export interface MemberRow {
  team_id: string;
  wallet: string;
  role: TeamRole;
  status: TeamMemberStatus;
  joined_at: number;
  left_at: number | null;
  invited_by: string | null;
}

export interface InviteRow {
  id: number;
  team_id: string;
  code: string | null;
  wallet: string | null;
  created_by: string;
  max_uses: number;
  uses: number;
  expires_at: number;
  revoked_at: number | null;
  created_at: number;
}

const MEMBER_COLS = "team_id, wallet, role, status, joined_at, left_at, invited_by";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

export const newCode = (): string =>
  [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length])
    .join("");

export function membershipOf(
  env: Pick<Env, "DB">,
  teamId: string,
  wallet: string,
): Promise<MemberRow | null> {
  return env.DB.prepare(
    `SELECT ${MEMBER_COLS} FROM team_members WHERE team_id = ?1 AND wallet = ?2`,
  )
    .bind(teamId, wallet)
    .first<MemberRow>();
}

export async function activeRoster(env: Pick<Env, "DB">, teamId: string): Promise<MemberRow[]> {
  const rows = await env.DB.prepare(
    `SELECT ${MEMBER_COLS} FROM team_members WHERE team_id = ?1 AND status = 'active'
     ORDER BY CASE role WHEN 'captain' THEN 0 WHEN 'officer' THEN 1 ELSE 2 END, joined_at, wallet
     LIMIT ?2`,
  )
    .bind(teamId, TEAM_LIMITS.membersMax)
    .all<MemberRow>();
  return rows.results;
}

/** Statement: keep the denormalised head count right. */
const recount = (env: Pick<Env, "DB">, teamId: string, now: number) =>
  env.DB.prepare(
    `UPDATE team_teams SET updated_at = ?2,
       member_count = (SELECT COUNT(*) FROM team_members WHERE team_id = ?1 AND status = 'active')
     WHERE id = ?1`,
  ).bind(teamId, now);

/** The team can take part in anything: not disbanded, not held, not taken down. */
export const isOpen = (t: TeamRow) => t.status === "active" && t.removed_at === null;

const say = (env: Env, ctx: Ctx, t: TeamRow, text: string, opts?: { pinned?: boolean }) =>
  ctx.waitUntil(postSystemMessage(env, roomIdFor("team", t.id), text, opts).catch(() => {}));

// ---------- invitations ----------

export interface InviteResult {
  ok: true;
}

/**
 * Invite by handle. The answer is the same whether the handle exists, is blocked, is on the team
 * already or the invite was made: nobody learns anything about another player from it.
 */
export async function inviteHandle(
  env: Env,
  ctx: Ctx,
  team: TeamRow,
  actor: string,
  handle: string,
  now: number,
): Promise<InviteResult> {
  if (!isOpen(team)) notAvailable();
  await assertInviteBudget(env, team.id, now);
  const target = await walletForHandle(env, handle);
  if (!target || target === actor) return { ok: true };
  if (!isAdminWallet(env, actor)) {
    if (!(await canInteract(env, actor, target, "invite")).ok) return { ok: true };
    if ((await blockedSet(env, team.captain)).has(target)) return { ok: true };
  }
  const prior = await membershipOf(env, team.id, target);
  if (prior?.status === "active") return { ok: true };
  if (
    prior?.status === "left" &&
    prior.left_at &&
    now - prior.left_at < TEAM_LIMITS.rejoinCooldownSecs
  ) {
    return { ok: true };
  }
  const open = await env.DB.prepare(
    `SELECT id FROM team_invites WHERE team_id = ?1 AND wallet = ?2 AND code IS NULL
       AND revoked_at IS NULL AND expires_at > ?3 AND uses < max_uses`,
  )
    .bind(team.id, target, now)
    .first();
  if (open) return { ok: true };
  // The daily cap is part of the INSERT, so two invites sent at once can't both slip under it.
  const made = await env.DB.prepare(
    `INSERT INTO team_invites (team_id, wallet, created_by, max_uses, expires_at, created_at)
     SELECT ?1, ?2, ?3, 1, ?4, ?5
      WHERE (SELECT COUNT(*) FROM team_invites WHERE team_id = ?1 AND created_at > ?6) < ?7`,
  )
    .bind(
      team.id,
      target,
      actor,
      now + TEAM_LIMITS.inviteTtlSecs,
      now,
      now - 86_400,
      TEAM_LIMITS.invitesPerDay,
    )
    .run();
  if (!made.meta.changes) throw invitesFull();
  const inviteId = made.meta.last_row_id;
  ctx.waitUntil(
    notify(env, {
      kind: "team_invite",
      to: target,
      actor,
      ref: { type: "team", id: team.id },
      // One per invite, so a new invite after the first one expired still notifies.
      dedupeKey: `team:${team.id}:invite:${target}:${inviteId}`,
      data: { team: team.name, slug: team.slug, teamId: team.id },
    }).catch(() => {}),
  );
  return { ok: true };
}

const invitesFull = () =>
  new ApiException(
    "rate_limited",
    "This team has sent its invites for today. Try again tomorrow.",
    {
      problem: "invites_daily",
    },
  );

/** Ten new invites a day per team, links and handles together (the INSERTs enforce it too). */
async function assertInviteBudget(env: Env, teamId: string, now: number): Promise<void> {
  if ((await invitesToday(env, teamId, now)) >= TEAM_LIMITS.invitesPerDay) throw invitesFull();
}

export async function invitesToday(env: Pick<Env, "DB">, teamId: string, now: number) {
  const r = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM team_invites WHERE team_id = ?1 AND created_at > ?2",
  )
    .bind(teamId, now - 86_400)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

export async function createLink(
  env: Env,
  team: TeamRow,
  actor: string,
  maxUses: number,
  now: number,
): Promise<InviteRow> {
  if (!isOpen(team)) notAvailable();
  await assertInviteBudget(env, team.id, now);
  const code = newCode();
  const made = await env.DB.prepare(
    `INSERT INTO team_invites (team_id, code, created_by, max_uses, expires_at, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6
      WHERE (SELECT COUNT(*) FROM team_invites WHERE team_id = ?1 AND created_at > ?7) < ?8`,
  )
    .bind(
      team.id,
      code,
      actor,
      Math.min(maxUses, TEAM_LIMITS.linkMaxUses),
      now + TEAM_LIMITS.inviteTtlSecs,
      now,
      now - 86_400,
      TEAM_LIMITS.invitesPerDay,
    )
    .run();
  if (!made.meta.changes) throw invitesFull();
  return (await env.DB.prepare("SELECT * FROM team_invites WHERE code = ?1")
    .bind(code)
    .first<InviteRow>()) as InviteRow;
}

export async function revokeInvite(env: Pick<Env, "DB">, teamId: string, id: number, now: number) {
  await env.DB.prepare(
    "UPDATE team_invites SET revoked_at = ?3 WHERE id = ?1 AND team_id = ?2 AND revoked_at IS NULL",
  )
    .bind(id, teamId, now)
    .run();
}

export async function openInvites(env: Pick<Env, "DB">, teamId: string, now: number) {
  const r = await env.DB.prepare(
    `SELECT * FROM team_invites WHERE team_id = ?1 AND revoked_at IS NULL AND expires_at > ?2
       AND uses < max_uses ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(teamId, now)
    .all<InviteRow>();
  return r.results;
}

/** Handle invites waiting for a player (their own inbox, with the teams' public summaries). */
export async function invitesFor(env: Pick<Env, "DB">, wallet: string, now: number) {
  const r = await env.DB.prepare(
    `SELECT i.id, i.expires_at, i.team_id FROM team_invites i
       JOIN team_teams t ON t.id = i.team_id AND t.status = 'active' AND t.removed_at IS NULL
      WHERE i.wallet = ?1 AND i.code IS NULL AND i.revoked_at IS NULL AND i.expires_at > ?2
        AND i.uses < i.max_uses ORDER BY i.created_at DESC LIMIT 20`,
  )
    .bind(wallet, now)
    .all<{ id: number; expires_at: number; team_id: string }>();
  return r.results;
}

// ---------- join ----------

export async function joinTeam(
  env: Env,
  ctx: Ctx,
  team: TeamRow,
  wallet: string,
  code: string | undefined,
  now: number,
): Promise<{ role: TeamRole }> {
  if (!isOpen(team)) notAvailable();
  const mine = await membershipOf(env, team.id, wallet);
  if (mine?.status === "active") return { role: mine.role };
  // A block gets the same answer as an invite that doesn't work: nobody learns they are blocked.
  const blocked =
    !isAdminWallet(env, wallet) &&
    (!(await canInteract(env, wallet, team.captain, "invite")).ok ||
      (await blockedSet(env, team.captain)).has(wallet));
  const invite = blocked
    ? null
    : code
      ? await env.DB.prepare("SELECT * FROM team_invites WHERE team_id = ?1 AND code = ?2")
          .bind(team.id, code)
          .first<InviteRow>()
      : await env.DB.prepare(
          `SELECT * FROM team_invites WHERE team_id = ?1 AND wallet = ?2 AND code IS NULL
           AND revoked_at IS NULL AND expires_at > ?3 AND uses < max_uses
         ORDER BY id DESC LIMIT 1`,
        )
          .bind(team.id, wallet, now)
          .first<InviteRow>();
  // A removed player gets back in only by a new invite to their own handle.
  if (!invite || (mine?.status === "removed" && code)) {
    throw new ApiException("forbidden", "That invite doesn't work. Ask for a new one.", {
      problem: "invite",
    });
  }
  const claim = await env.DB.prepare(
    `UPDATE team_invites SET uses = uses + 1
      WHERE id = ?1 AND revoked_at IS NULL AND expires_at > ?2 AND uses < max_uses`,
  )
    .bind(invite.id, now)
    .run();
  if (!claim.meta.changes) {
    throw new ApiException("forbidden", "That invite has run out or expired.", {
      problem: "invite",
    });
  }
  const added = await env.DB.prepare(
    `INSERT INTO team_members (team_id, wallet, role, status, joined_at, left_at, invited_by)
     SELECT ?1, ?2, 'member', 'active', ?3, NULL, ?4
      WHERE (SELECT COUNT(*) FROM team_members WHERE team_id = ?1 AND status = 'active') < ?5
        AND (SELECT COUNT(*) FROM team_members WHERE wallet = ?2 AND status = 'active') < ?6
     ON CONFLICT (team_id, wallet) DO UPDATE SET role = 'member', status = 'active',
       joined_at = excluded.joined_at, left_at = NULL, invited_by = excluded.invited_by`,
  )
    .bind(team.id, wallet, now, invite.created_by, TEAM_LIMITS.membersMax, TEAM_LIMITS.joinedMax)
    .run();
  if (!added.meta.changes) {
    await env.DB.prepare("UPDATE team_invites SET uses = MAX(uses - 1, 0) WHERE id = ?1")
      .bind(invite.id)
      .run();
    const full = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM team_members WHERE team_id = ?1 AND status = 'active'",
    )
      .bind(team.id)
      .first<{ n: number }>();
    if ((full?.n ?? 0) >= TEAM_LIMITS.membersMax) {
      throw new ApiException("conflict", "This team is full.", { problem: "full" });
    }
    throw new ApiException("forbidden", `You can be on ${TEAM_LIMITS.joinedMax} teams at most.`, {
      problem: "joined",
    });
  }
  await recount(env, team.id, now).run();
  forgetAccess(team.id, wallet);
  say(env, ctx, team, "A new player joined the team.");
  return { role: "member" };
}

// ---------- leave, remove, roles ----------

export async function leaveTeam(env: Env, ctx: Ctx, team: TeamRow, wallet: string, now: number) {
  const m = await membershipOf(env, team.id, wallet);
  if (!m || m.status !== "active") return;
  if (m.role === "captain") {
    throw new ApiException("forbidden", "Hand the team to someone else or disband it first.", {
      problem: "captain_must_transfer",
    });
  }
  await env.DB.prepare(
    "UPDATE team_members SET status = 'left', left_at = ?3 WHERE team_id = ?1 AND wallet = ?2 AND status = 'active'",
  )
    .bind(team.id, wallet, now)
    .run();
  await recount(env, team.id, now).run();
  forgetAccess(team.id, wallet);
  say(env, ctx, team, "A player left the team.");
}

export async function removeMember(
  env: Env,
  ctx: Ctx,
  team: TeamRow,
  actor: string,
  target: string,
  now: number,
) {
  const [a, t] = await Promise.all([
    membershipOf(env, team.id, actor),
    membershipOf(env, team.id, target),
  ]);
  if (!t || t.status !== "active" || !canRemove(a?.status === "active" ? a.role : null, t.role)) {
    throw new ApiException("forbidden", "You can't remove that player.");
  }
  const today = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM team_members WHERE team_id = ?1 AND status = 'removed' AND left_at > ?2",
  )
    .bind(team.id, now - 86_400)
    .first<{ n: number }>();
  if ((today?.n ?? 0) >= TEAM_LIMITS.removalsPerDay) {
    throw new ApiException("rate_limited", "Too many removals today. Try again tomorrow.");
  }
  await env.DB.prepare(
    "UPDATE team_members SET status = 'removed', left_at = ?3 WHERE team_id = ?1 AND wallet = ?2 AND status = 'active'",
  )
    .bind(team.id, target, now)
    .run();
  await recount(env, team.id, now).run();
  forgetAccess(team.id, target);
  say(env, ctx, team, "A player was removed from the team.");
}

export async function setRole(
  env: Env,
  team: TeamRow,
  actor: string,
  target: string,
  role: "officer" | "member",
  now: number,
) {
  const [a, t] = await Promise.all([
    membershipOf(env, team.id, actor),
    membershipOf(env, team.id, target),
  ]);
  if (
    !t ||
    t.status !== "active" ||
    !canSetRole(a?.status === "active" ? a.role : null, t.role, role)
  ) {
    throw new ApiException("forbidden", "You can't change that player's role.");
  }
  if (role === "officer" && t.role !== "officer") {
    // The cap is part of the write, so two promotions at once can't pass it.
    const r = await env.DB.prepare(
      `UPDATE team_members SET role = 'officer' WHERE team_id = ?1 AND wallet = ?2 AND status = 'active'
         AND role = 'member' AND (SELECT COUNT(*) FROM team_members WHERE team_id = ?1
              AND status = 'active' AND role = 'officer') < ?3`,
    )
      .bind(team.id, target, TEAM_LIMITS.officersMax)
      .run();
    if (!r.meta.changes) {
      throw new ApiException("conflict", `A team can have ${TEAM_LIMITS.officersMax} officers.`, {
        problem: "officers_full",
      });
    }
  } else {
    await env.DB.prepare(
      "UPDATE team_members SET role = ?3 WHERE team_id = ?1 AND wallet = ?2 AND status = 'active' AND role <> 'captain'",
    )
      .bind(team.id, target, role)
      .run();
  }
  await env.DB.prepare("UPDATE team_teams SET updated_at = ?2 WHERE id = ?1")
    .bind(team.id, now)
    .run();
  forgetAccess(team.id, target);
}

/** The captain hands the team to an active member (who must not lead another team). */
export async function transferCaptain(
  env: Env,
  ctx: Ctx,
  team: TeamRow,
  actor: string,
  target: string,
  now: number,
) {
  const t = await membershipOf(env, team.id, target);
  if (!t || t.status !== "active" || target === actor) {
    throw new ApiException("forbidden", "Pick a player on the team.");
  }
  if (!isAdminWallet(env, target)) {
    const owned = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM team_teams WHERE captain = ?1 AND status <> 'disbanded'",
    )
      .bind(target)
      .first<{ n: number }>();
    if ((owned?.n ?? 0) >= TEAM_LIMITS.ownedMax) {
      throw new ApiException("conflict", "That player already leads a team.", { problem: "owned" });
    }
  }
  // The old captain becomes an officer: the officer cap is checked in the same statement.
  const res = await env.DB.batch([
    env.DB.prepare(
      `UPDATE team_teams SET captain = ?3, updated_at = ?4 WHERE id = ?1 AND captain = ?2
          AND (SELECT COUNT(*) FROM team_members WHERE team_id = ?1 AND status = 'active'
                AND role = 'officer' AND wallet <> ?3) < ?5`,
    ).bind(team.id, actor, target, now, TEAM_LIMITS.officersMax),
    env.DB.prepare(
      `UPDATE team_members SET role = CASE wallet WHEN ?3 THEN 'captain' ELSE 'officer' END
        WHERE team_id = ?1 AND wallet IN (?2, ?3) AND status = 'active'
          AND EXISTS (SELECT 1 FROM team_teams WHERE id = ?1 AND captain = ?3)`,
    ).bind(team.id, actor, target),
  ]);
  if (!res[0]?.meta.changes) {
    throw new ApiException(
      "conflict",
      `A team can have ${TEAM_LIMITS.officersMax} officers, and you become one. Remove an officer first, or try again.`,
      { problem: "officers_full" },
    );
  }
  forgetAccess(team.id);
  say(env, ctx, team, "The team has a new captain.");
}

/** Disband: the team page, invites and chat close, open matches are cancelled, the name is free. */
export async function disbandTeam(env: Env, ctx: Ctx, team: TeamRow, now: number) {
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE team_teams SET status = 'disbanded', disbanded_at = ?2, updated_at = ?2,
         slug = '~' || id, name_key = '~' || id, member_count = 0 WHERE id = ?1`,
    ).bind(team.id, now),
    env.DB.prepare(
      "UPDATE team_invites SET revoked_at = ?2 WHERE team_id = ?1 AND revoked_at IS NULL",
    ).bind(team.id, now),
    env.DB.prepare(
      `UPDATE team_matches SET status = 'cancelled', updated_at = ?2
        WHERE (a_team = ?1 OR b_team = ?1) AND status IN ('proposed', 'accepted', 'live')`,
    ).bind(team.id, now),
    env.DB.prepare("DELETE FROM team_stats WHERE team_id = ?1").bind(team.id),
    // Frees the members' "3 teams at most" slots.
    env.DB.prepare(
      "UPDATE team_members SET status = 'left', left_at = ?2 WHERE team_id = ?1 AND status = 'active'",
    ).bind(team.id, now),
  ]);
  await addHistory(env, team.id, "disbanded", `${team.name} disbanded`, now, "disbanded");
  forgetAccess(team.id);
  ctx.waitUntil(ensureRoom(env, { kind: "team", ref: team.id, readOnly: true }).catch(() => {}));
}
