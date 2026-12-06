// Owned by workstream: social-graph. The other workstreams' helpers this feature calls, in one
// place (docs/roadmap/briefs/wave3-contracts.md). Merged ones call the real helper; the rest are
// thin shims with the documented signature and a TODO, switched after `wt sync`.
//
// The functions sit on exported objects so tests can spy on them (vi.spyOn(safety, "canInteract")).
import { handleProblem, type NotifyInput, normalizeHandle } from "@safecrack/shared";
import { communityIdsOf } from "../communities/policy";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { notify } from "../notifications/notify";
import { getProfileCards } from "../profiles/cards";
import { targetByHandle, targetByWallet, walletHidden } from "../profiles/store";

export type { ProfileCard } from "@safecrack/shared";

type DepsEnv = Pick<Env, "DB">;

export type Verdict =
  | { ok: true }
  | { ok: false; reason: "blocked" | "sanctioned" | "privacy" | "rate" | "held" };

/** D1 errors from a table that doesn't exist yet (its owner's migration isn't merged). */
const missingTable = (err: unknown) => /no such table/i.test(String(err));

// TODO(safety-stub): replace with moderation's src/safety (canInteract, blockedSet).
export const safety = {
  /** Shim: refuses only on a block in either direction, read from moderation's `blocks` table. */
  async canInteract(
    env: DepsEnv,
    actor: string,
    target: string,
    _action: "follow" | "dm" | "reply" | "mention" | "react" | "invite",
  ): Promise<Verdict> {
    const blocked = await safety.blockedSet(env, actor);
    return blocked.has(target) ? { ok: false, reason: "blocked" } : { ok: true };
  },

  /** Shim: both directions, no cache. Empty when the `blocks` table isn't there yet. */
  async blockedSet(env: DepsEnv, wallet: string): Promise<Set<string>> {
    try {
      const { results } = await env.DB.prepare(
        `SELECT blocked AS w FROM blocks WHERE blocker = ?1
         UNION SELECT blocker AS w FROM blocks WHERE blocked = ?1`,
      )
        .bind(wallet)
        .all<{ w: string }>();
      return new Set(results.map((r) => r.w));
    } catch (err) {
      if (missingTable(err)) return new Set();
      throw err;
    }
  },

  /**
   * Shim for moderation's registerBlockHook: addBlock() runs each hook once when a block is new.
   * Stored here so tests can run them; the real registry lives in src/safety.
   */
  blockHooks: [] as ((env: DepsEnv, blocker: string, blocked: string) => Promise<void>)[],
  registerBlockHook(hook: (env: DepsEnv, blocker: string, blocked: string) => Promise<void>) {
    safety.blockHooks.push(hook);
  },

  /** Shim for moderation's queue: a flag for a human, never an automatic action. */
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
// TODO(discussions-stub): scopedRecentPosts -> discussions' src/discussions once it merges; until then
// the feed is empty and tests use fakes.
/** discussions' PostView (packages/shared/src/discussions.ts); passed through as is. */
export type CommunityPost = { id: string; scope?: string } & Record<string, unknown>;

export const communityFeed = {
  /** communities' policy.ts: wallet -> public, non-archived communities it's an active member of. */
  communityIdsOf: (env: DepsEnv, wallets: readonly string[]) => communityIdsOf(env, wallets),
  /**
   * discussions' scopedRecentPosts: newest posts (no replies) in these scopes, held and removed
   * posts left out, blocks and mutes applied for `viewer`. Membership is checked by the caller.
   */
  async scopedRecentPosts(
    _env: DepsEnv,
    _opts: { scopes: string[]; viewer?: string; cursor?: string; limit?: number },
  ): Promise<{ items: CommunityPost[]; nextCursor: string | null }> {
    return { items: [], nextCursor: null };
  },
};
