// Owned by workstream: moderation. Account security (F17.7.08): list your sessions and sign out
// one or all of them. Sessions live in platform-core's `sessions` table (src/auth/session.ts);
// the id there is the SHA-256 of the cookie token, so showing it reveals nothing usable.
import type { Env } from "../lib/env";
import { log } from "../lib/log";

export interface SessionView {
  id: string;
  createdAt: number;
  lastSeen: number;
  expiresAt: number;
  current: boolean;
}

/** Runs after "sign out everywhere" (notifications deletes push subscriptions). Idempotent. */
export type SignOutHook = (env: Env, wallet: string) => Promise<void>;
const hooks: SignOutHook[] = [];

export function registerSignOutHook(hook: SignOutHook): void {
  hooks.push(hook);
}

export async function listSessions(
  env: Env,
  wallet: string,
  currentId: string | null,
): Promise<SessionView[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, created_at AS createdAt, last_seen AS lastSeen, expires_at AS expiresAt
     FROM sessions WHERE wallet = ?1 AND expires_at > ?2 ORDER BY last_seen DESC LIMIT 50`,
  )
    .bind(wallet, Math.floor(Date.now() / 1000))
    .all<Omit<SessionView, "current">>();
  return results.map((s) => ({ ...s, current: s.id === currentId }));
}

/** Ends one session of `wallet`. Someone else's id changes nothing. */
export async function endOneSession(env: Env, wallet: string, id: string): Promise<boolean> {
  const r = await env.DB.prepare("DELETE FROM sessions WHERE id = ?1 AND wallet = ?2")
    .bind(id, wallet)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export async function endAllSessions(env: Env, wallet: string): Promise<number> {
  const r = await env.DB.prepare("DELETE FROM sessions WHERE wallet = ?1").bind(wallet).run();
  const results = await Promise.allSettled(hooks.map((h) => h(env, wallet)));
  for (const res of results) {
    if (res.status === "rejected")
      log("error", "safety.signout_hook_failed", { err: String(res.reason) });
  }
  return r.meta.changes ?? 0;
}
