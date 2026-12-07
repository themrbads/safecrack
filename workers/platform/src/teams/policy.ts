// Owned by workstream: teams. Who is on which team, and the `team` scope policy that moderation's
// canPostIn and chat's access check call for scope "team:<id>". One D1 read answers visibility,
// status and the viewer's role; it is cached per isolate for a few seconds because chat asks on
// every message. A removed or blocked member loses access within that cache, at once on the
// isolate that made the change.
import { permissionsFor } from "@safecrack/shared/safety";
import { type TeamRole, type TeamStatus, type TeamVisibility } from "@safecrack/shared/teams";
import type { Env } from "../lib/env";
import { registerScopePolicy, type ScopePolicy } from "./deps";

export interface TeamAccess {
  exists: boolean;
  visibility: TeamVisibility;
  status: TeamStatus;
  /** Moderation takedown. */
  removed: boolean;
  /** The viewer's role while an active member, else null. */
  role: TeamRole | null;
}

const NONE: TeamAccess = {
  exists: false,
  visibility: "private",
  status: "disbanded",
  removed: true,
  role: null,
};

const TTL_MS = 10_000;
const MAX = 5_000;
const cache = new Map<string, { at: number; access: TeamAccess }>();

/** Drop cached answers after a write (same isolate). Other isolates expire within 10 s. */
export function forgetAccess(teamId: string, wallet?: string): void {
  if (wallet) {
    cache.delete(`${teamId}|${wallet}`);
    return;
  }
  for (const key of cache.keys()) if (key.startsWith(`${teamId}|`)) cache.delete(key);
}
export const resetAccessCache = () => cache.clear();

export async function teamAccess(
  env: Pick<Env, "DB">,
  teamId: string | undefined,
  wallet: string | null,
  opts: { fresh?: boolean } = {},
): Promise<TeamAccess> {
  if (!teamId) return NONE;
  const key = `${teamId}|${wallet ?? ""}`;
  const hit = cache.get(key);
  if (!opts.fresh && hit && Date.now() - hit.at < TTL_MS) return hit.access;
  const row = await env.DB.prepare(
    `SELECT t.visibility, t.status, t.removed_at, m.role
       FROM team_teams t
       LEFT JOIN team_members m ON m.team_id = t.id AND m.wallet = ?2 AND m.status = 'active'
      WHERE t.id = ?1`,
  )
    .bind(teamId, wallet ?? "")
    .first<{
      visibility: TeamVisibility;
      status: TeamStatus;
      removed_at: number | null;
      role: TeamRole | null;
    }>();
  const access: TeamAccess = row
    ? {
        exists: true,
        visibility: row.visibility,
        status: row.status,
        removed: row.removed_at !== null,
        role: row.role,
      }
    : NONE;
  if (cache.size >= MAX) cache.clear();
  cache.set(key, { at: Date.now(), access });
  return access;
}

/** The team page: public live teams for anyone, everything else for the active roster only. */
export function canReadPage(a: TeamAccess): boolean {
  if (!a.exists || a.status === "disbanded") return false;
  if (a.role !== null) return !a.removed;
  return a.visibility === "public" && a.status === "active" && !a.removed;
}

/** Team chat and the member board: the active roster, nobody else. */
export function canUseRoom(a: TeamAccess): boolean {
  return a.exists && a.status !== "disbanded" && !a.removed && a.role !== null;
}

/** Moderation's role names: captain = owner, officer = admin, member = member. */
export const moderationRole = (role: TeamRole | null) =>
  role === "captain" ? "owner" : role === "officer" ? "admin" : role === "member" ? "member" : null;

export const teamPolicy: ScopePolicy = {
  async canRead(env, wallet, scopeId) {
    return canUseRoom(await teamAccess(env, scopeId, wallet));
  },
  async canPost(env, wallet, scopeId) {
    return canUseRoom(await teamAccess(env, scopeId, wallet))
      ? { ok: true }
      : { ok: false, reason: "privacy" };
  },
  async canModerate(env, wallet, scopeId, permission) {
    const a = await teamAccess(env, scopeId, wallet);
    return canUseRoom(a) && permissionsFor(moderationRole(a.role)).includes(permission);
  },
  async roleOf(env, wallet, scopeId) {
    return moderationRole((await teamAccess(env, scopeId, wallet)).role);
  },
  // Reports are for what a reporter can see: a public team page, or their own team.
  async canReport(env, reporter, scopeId) {
    return canReadPage(await teamAccess(env, scopeId, reporter));
  },
};

registerScopePolicy("team", teamPolicy);
