// Owned by workstream: moderation. Reads of active sanctions and global roles, cached per isolate
// for 5 s: a new mute or ban takes effect everywhere within 5 s (at once in the isolate that
// issued it), and a busy chatter costs at most one D1 read per 5 s.
import { GLOBAL_SCOPE, type GlobalRole, type SanctionKind } from "@safecrack/shared/safety";
import type { Env } from "../lib/env";

const CACHE_MS = 5_000;
const CACHE_MAX_KEYS = 5_000;

export interface ActiveSanction {
  id: number;
  scope: string;
  kind: Extract<SanctionKind, "mute" | "ban">;
  reason: string;
  expiresAt: number | null;
}

const sanctionCache = new Map<string, { rows: ActiveSanction[]; at: number }>();
const roleCache = new Map<string, { role: GlobalRole | null; at: number }>();

const nowSecs = () => Math.floor(Date.now() / 1000);

/** Mutes and bans in force for `wallet`, in every scope. */
export async function activeSanctions(env: Env, wallet: string): Promise<ActiveSanction[]> {
  const hit = sanctionCache.get(wallet);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    const now = nowSecs();
    return hit.rows.filter((s) => s.expiresAt === null || s.expiresAt > now);
  }
  const { results } = await env.DB.prepare(
    `SELECT id, scope, kind, reason, expires_at AS expiresAt FROM sanctions
     WHERE wallet = ?1 AND lifted_at IS NULL AND kind IN ('mute', 'ban')
       AND (expires_at IS NULL OR expires_at > ?2)`,
  )
    .bind(wallet, nowSecs())
    .all<ActiveSanction>();
  if (sanctionCache.size >= CACHE_MAX_KEYS) sanctionCache.clear();
  sanctionCache.set(wallet, { rows: results, at: Date.now() });
  return results;
}

/** The sanction stopping `wallet` from posting in `scope` (a scopeKey), if any. */
export function sanctionFor(rows: ActiveSanction[], scope: string): ActiveSanction | undefined {
  return rows.find((s) => s.scope === GLOBAL_SCOPE || s.scope === scope);
}

export function forgetSanctions(wallet: string): void {
  sanctionCache.delete(wallet);
}

export function adminWallets(env: Pick<Env, "ADMIN_WALLETS">): Set<string> {
  return new Set(
    (env.ADMIN_WALLETS ?? "")
      .split(",")
      .map((w) => w.trim())
      .filter(Boolean),
  );
}

/** ADMIN_WALLETS are global admins; the `moderators` table adds admins and mods. */
export async function globalRole(env: Env, wallet: string): Promise<GlobalRole | null> {
  if (adminWallets(env).has(wallet)) return "global_admin";
  const hit = roleCache.get(wallet);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.role;
  const row = await env.DB.prepare("SELECT role FROM moderators WHERE wallet = ?1")
    .bind(wallet)
    .first<{ role: string }>();
  const role = row?.role === "admin" ? "global_admin" : row?.role === "mod" ? "global_mod" : null;
  if (roleCache.size >= CACHE_MAX_KEYS) roleCache.clear();
  roleCache.set(wallet, { role, at: Date.now() });
  return role;
}

export function clearSanctionCaches(): void {
  sanctionCache.clear();
  roleCache.clear();
}
