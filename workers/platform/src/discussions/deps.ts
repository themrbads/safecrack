// Real today: notify (notifications), followingIds / mutedSet / recordActivity (social-graph),
// community scope policy and memberIds (communities), profile cards (profiles-stats), and the
// safety contract (moderation): canInteract, blockedSet, canPostIn, checkContent, reportHeld and
// the scope policies behind canRead.
import { normalizeHandle } from "@safecrack/shared";
import type { NotifyInput } from "@safecrack/shared/notifications";
import {
  type ContentCheckInput,
  type ContentCheckResult,
  type InteractAction,
  type PostKind,
  type ScopeRef,
  scopeKey,
  type Verdict,
} from "@safecrack/shared/safety";
import type { ActivityInput, MuteScope } from "@safecrack/shared/social";
// Loads the community scope policy (it registers itself).
import "../communities/policy";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { notify } from "../notifications/notify";
import { getProfileCards } from "../profiles/cards";
import {
  blockedSet,
  canInteract,
  canPostIn,
  checkContent,
  type HeldItem,
  registerContentAdapter,
  reportHeld,
  scopePolicy,
} from "../safety";
import { activeSanctions, sanctionFor } from "../safety/sanctions";
import { followingIds, mutedSet, recordActivity } from "../social/graph";

export type { NotifyInput };
export type { ContentInfo } from "../safety";
export type { RefusalReason, ScopeRef } from "@safecrack/shared/safety";
export { registerContentAdapter };

const real = {
  canInteract: (
    env: Env,
    actor: string,
    target: string,
    action: InteractAction,
  ): Promise<Verdict> => canInteract(env, actor, target, action),
  blockedSet: (env: Env, wallet: string): Promise<Set<string>> => blockedSet(env, wallet),
  canPostIn: (env: Env, actor: string, scope: ScopeRef, kind: PostKind): Promise<Verdict> =>
    canPostIn(env, actor, scope, kind),
  /** Reads go through the scope's own policy: public is open, a community decides by membership. */
  canRead: (env: Env, wallet: string | undefined, scope: ScopeRef): Promise<boolean> =>
    scopePolicy(scope.kind).canRead(env, wallet ?? null, scope.id),
  checkContent: (env: Env, input: ContentCheckInput): Promise<ContentCheckResult> =>
    checkContent(env, input),
  /**
   * May `wallet` still write in `scope`? The sanction and scope-policy halves of canPostIn,
   * without its guidelines check and without spending a new-account hit (editing is not posting).
   */
  async canEdit(env: Env, wallet: string, scope: ScopeRef, kind: PostKind): Promise<Verdict> {
    if (sanctionFor(await activeSanctions(env, wallet), scopeKey(scope))) {
      return { ok: false, reason: "sanctioned" };
    }
    return scopePolicy(scope.kind).canPost(env, wallet, scope.id, kind);
  },
  reportHeld: (env: Env, held: HeldItem): Promise<void> => reportHeld(env, held),
  notify: (env: Env, input: NotifyInput) => notify(env, input),
  recordActivity: (env: Env, input: ActivityInput) => recordActivity(env, input),
  followingIds: (env: Env, wallet: string) => followingIds(env, wallet),
  mutedSet: (env: Env, wallet: string, scope: MuteScope = "all") => mutedSet(env, wallet, scope),
  /**
   * Members who chose "all" for this community's notifications, at most 20 (discussions tells the first 5; notify() then applies
   * their preferences and daily caps). TODO(communities): move into communities/policy.ts as a
   * helper; until then this is the one read of a community table in discussions.
   */
  async communityNotifyIds(env: Env, communityId: string): Promise<string[]> {
    const { results } = await env.DB.prepare(
      `SELECT wallet FROM community_members WHERE community_id = ? AND status = 'active'
       AND notify_pref = 'all' ORDER BY updated_at DESC LIMIT 20`,
    )
      .bind(communityId)
      .all<{ wallet: string }>();
    return results.map((r) => r.wallet);
  },
  /** Profile cards with the owner's privacy applied for `viewer` (profiles-stats). */
  getProfileCards: (env: Env, wallets: string[], viewer?: string) =>
    getProfileCards(env, wallets, viewer),
  /** Wallets for @handles (lowercased), one query. Unknown handles are left out. */
  async walletsByHandles(env: Env, handles: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const wanted = [...new Set(handles.map(normalizeHandle))].slice(0, 90);
    if (!wanted.length) return out;
    const { results } = await env.DB.prepare(
      `SELECT wallet, handle FROM profiles WHERE handle IN (${wanted.map(() => "?").join(",")})`,
    )
      .bind(...wanted)
      .all<{ wallet: string; handle: string }>();
    for (const r of results) out.set(r.handle, r.wallet);
    return out;
  },
};

/** The functions discussions calls. */
export const deps = { ...real };
export type Deps = typeof real;

export function setDeps(over: Partial<Deps>): void {
  Object.assign(deps, over);
}
export function resetDeps(): void {
  Object.assign(deps, real);
}

/** notify() never throws by contract; keep it that way even if a test double does. */
export function notifySafe(env: Env, input: NotifyInput): Promise<void> {
  return deps.notify(env, input).catch((err: unknown) => {
    log("warn", "discussions.notify_failed", { kind: input.kind, err: String(err) });
  });
}
