// Owned by workstream: chat. The other Wave 3 contracts chat calls, in one place.
// moderation's safety contract (src/safety), notifications' notify() and social-graph's privacy
// helpers are merged and used for real. The functions are methods of plain objects so tests can
// spy on them (vi.spyOn(safety, ...)).
import type { NotifyInput } from "@safecrack/shared";
import type { ScopeRef, Verdict } from "@safecrack/shared/safety";
import type { Env } from "../lib/env";
import { notify } from "../notifications/notify";
import * as real from "../safety";
import { getPrivacy, isFollowing } from "../social/graph";

export type { ScopeRef, Verdict };

export const safety = {
  canInteract: (...a: Parameters<typeof real.canInteract>) => real.canInteract(...a),
  blockedSet: (...a: Parameters<typeof real.blockedSet>) => real.blockedSet(...a),
  canPostIn: (...a: Parameters<typeof real.canPostIn>) => real.canPostIn(...a),
  checkContent: (...a: Parameters<typeof real.checkContent>) => real.checkContent(...a),
  reportHeld: (...a: Parameters<typeof real.reportHeld>) => real.reportHeld(...a),
  canModerate: (...a: Parameters<typeof real.canModerate>) => real.canModerate(...a),
  scopePolicy: (...a: Parameters<typeof real.scopePolicy>) => real.scopePolicy(...a),
  registerScopePolicy: (...a: Parameters<typeof real.registerScopePolicy>) =>
    real.registerScopePolicy(...a),
  registerContentAdapter: (...a: Parameters<typeof real.registerContentAdapter>) =>
    real.registerContentAdapter(...a),
  registerBlockHook: (...a: Parameters<typeof real.registerBlockHook>) =>
    real.registerBlockHook(...a),
};

export function adminWallets(env: Env): Set<string> {
  const raw = (env as Env & { ADMIN_WALLETS?: string }).ADMIN_WALLETS ?? "";
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export const notifier = {
  /** notifications' notify(): never throws. A method here so tests can spy on it. */
  notify(env: Env, input: NotifyInput): Promise<void> {
    return notify(env, input);
  },
};

export const graph = { getPrivacy, isFollowing };

/**
 * Wallet for a handle (group invites by handle). Reads profiles-stats' `profiles` table when it
 * exists. TODO(chat-shim): use its lookup helper once profiles-stats merges.
 */
export async function walletForHandle(env: Env, handle: string): Promise<string | null> {
  try {
    const row = await env.DB.prepare("SELECT wallet FROM profiles WHERE handle = ?")
      .bind(handle.trim().replace(/^@/, "").toLowerCase())
      .first<{ wallet: string }>();
    return row?.wallet ?? null;
  } catch {
    return null;
  }
}
