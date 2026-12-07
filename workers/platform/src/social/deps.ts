// Owned by workstream: social-graph. The other workstreams' helpers this feature calls, in one
// place (docs/roadmap/briefs/wave3-contracts.md). Merged ones call the real helper; the rest are
// thin shims with the documented signature and a TODO, switched after `wt sync`.
//
// The functions sit on exported objects so tests can spy on them (vi.spyOn(safety, "canInteract")).
import { handleProblem, type NotifyInput, normalizeHandle } from "@safecrack/shared";
import type { InteractAction, Verdict } from "@safecrack/shared/safety";
import { communityIdsOf } from "../communities/policy";
import { type DiscussionEnv, scopedRecentPosts } from "../discussions";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { notify } from "../notifications/notify";
import { getProfileCards } from "../profiles/cards";
import { blockedSet, canInteract, registerBlockHook } from "../safety";
import type { BlockHook } from "../safety/blocks";
import { targetByHandle, targetByWallet, walletHidden } from "../profiles/store";

export type { ProfileCard } from "@safecrack/shared";
export type { Verdict };

type DepsEnv = Pick<Env, "DB">;

// Moderation's src/safety: the real verdicts, block list and block hooks. `flag` stays a log line
// until moderation has a report kind for a follow burst; a human reads it, nothing is automatic.
export const safety = {
  canInteract: (env: Env, actor: string, target: string, action: InteractAction) =>
    canInteract(env, actor, target, action),
  blockedSet: (env: DepsEnv, wallet: string) => blockedSet(env, wallet),
  registerBlockHook: (hook: BlockHook) => registerBlockHook(hook),

  async flag(
    _env: DepsEnv,
    report: { kind: "spam_follow"; wallet: string; details?: Record<string, unknown> },
  ): Promise<void> {
    log("warn", "social.flagged", report);
  },
};

// notifications' notify(): never throws, dedupes on dedupeKey, checks blocks and preferences.
export const notifier = {
  notify: (env: Env, n: NotifyInput) => notify(env, n),
};

// profiles-stats' cards (src/profiles/cards.ts). Never send a wallet next to a card: a hidden
// wallet would leak. Send the card alone; its `wallet` is null when hidden.
export const profiles = {
  getProfileCards: (env: DepsEnv, wallets: string[], viewer?: string, fresh = false) =>
    getProfileCards(env, wallets, viewer, Date.now(), { fresh }),

  /** A handle (or a public wallet address) to the wallet behind it; null if unknown or hidden. */
  async resolve(env: DepsEnv, handleOrWallet: string): Promise<string | null> {
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(handleOrWallet)) {
      const t = await targetByWallet(env.DB, handleOrWallet);
      return t && walletHidden(t) ? null : handleOrWallet;
    }
    if (handleProblem(normalizeHandle(handleOrWallet))) return null;
    return (await targetByHandle(env.DB, handleOrWallet))?.wallet ?? null;
  },
};

// The two reads behind GET /feed/communities (F4.4.09): communities says which public communities
// these wallets belong to (one query); discussions gives the newest posts in them.
export const communityFeed = {
  /** communities' policy.ts: wallet -> public, non-archived communities it's an active member of. */
  communityIdsOf: (env: DepsEnv, wallets: readonly string[]) => communityIdsOf(env, wallets),
  /**
   * discussions' scopedRecentPosts: newest posts (no replies) in these scopes, held and removed
   * posts left out, blocks and mutes applied for `viewer`. Membership is checked by the caller.
   */
  scopedRecentPosts: (
    env: DiscussionEnv,
    opts: { scopes: string[]; viewer?: string; cursor?: string; limit?: number },
  ) => scopedRecentPosts(env, opts),
};
