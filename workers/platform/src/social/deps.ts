// Owned by workstream: social-graph. Thin shims for contracts other Wave 3 / Wave 2 sessions own,
// with the documented signatures (docs/roadmap/briefs/wave3-contracts.md). Each one is replaced
// by a re-export of the real helper after `wt sync` brings it in.
//
// The functions sit on exported objects so tests can spy on them (vi.spyOn(safety, "canInteract")).
import type { Env } from "../lib/env";
import { log } from "../lib/log";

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

// TODO(notify-stub): replace with notifications' notify().
export interface NotifyInput {
  kind: string;
  to: string;
  actor?: string;
  ref?: { type: string; id: string };
  dedupeKey: string;
  groupKey?: string;
  data?: Record<string, unknown>;
}

export const notifier = {
  /** Shim: logs. The real one never throws, dedupes on dedupeKey and checks blocks and prefs. */
  async notify(_env: DepsEnv, n: NotifyInput): Promise<void> {
    log("info", "social.notify_stub", { kind: n.kind, key: n.dedupeKey });
  },
};

// TODO(profiles-stub): replace with profiles-stats' getProfileCards (src/profiles/cards.ts, PR #28)
// and ProfileCard from @safecrack/shared (handles.ts). Same shape. Never send a wallet next to a
// card: a hidden wallet would leak.
export interface ProfileCard {
  /** Null when the owner hid it and the viewer isn't them. Never show or link it then. */
  wallet: string | null;
  handle: string | null;
  displayName: string | null;
  avatar: string;
  walletHidden: boolean;
  private: boolean;
  hideFromBoards: boolean;
  href: string | null;
}

interface ProfileRow {
  wallet: string;
  handle: string | null;
  display_name: string | null;
  avatar: string | null;
  wallet_visibility: string | null;
  profile_visibility: string | null;
  hide_from_boards: number | null;
}

const defaultCard = (wallet: string): ProfileCard => ({
  wallet,
  handle: null,
  displayName: null,
  avatar: "ring-0",
  walletHidden: false,
  private: false,
  hideFromBoards: false,
  href: `/u/${wallet}`,
});

export const profiles = {
  async getProfileCards(
    env: DepsEnv,
    wallets: string[],
    viewer?: string,
  ): Promise<Map<string, ProfileCard>> {
    const out = new Map<string, ProfileCard>();
    const unique = [...new Set(wallets)];
    try {
      for (let i = 0; i < unique.length; i += 100) {
        const chunk = unique.slice(i, i + 100);
        const { results } = await env.DB.prepare(
          `SELECT wallet, handle, display_name, avatar, wallet_visibility, profile_visibility,
             hide_from_boards FROM profiles WHERE wallet IN (${chunk.map(() => "?").join(",")})`,
        )
          .bind(...chunk)
          .all<ProfileRow>();
        for (const r of results) {
          const hidden = r.wallet_visibility === "hidden";
          const wallet = hidden && r.wallet !== viewer ? null : r.wallet;
          out.set(r.wallet, {
            wallet,
            handle: r.handle,
            displayName: r.display_name,
            avatar: r.avatar ?? "ring-0",
            walletHidden: hidden,
            private: r.profile_visibility === "private",
            hideFromBoards: r.hide_from_boards === 1,
            href: r.handle ? `/u/${r.handle}` : wallet ? `/u/${wallet}` : null,
          });
        }
      }
    } catch (err) {
      if (!missingTable(err)) throw err;
    }
    for (const w of unique) if (!out.has(w)) out.set(w, defaultCard(w));
    return out;
  },

  /** A handle (or a public wallet address) to the wallet behind it; null if unknown or hidden. */
  async resolve(env: DepsEnv, handleOrWallet: string): Promise<string | null> {
    const isWallet = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(handleOrWallet);
    try {
      if (isWallet) {
        const row = await env.DB.prepare("SELECT wallet_visibility FROM profiles WHERE wallet = ?")
          .bind(handleOrWallet)
          .first<{ wallet_visibility: string }>();
        return row?.wallet_visibility === "hidden" ? null : handleOrWallet;
      }
      const row = await env.DB.prepare("SELECT wallet FROM profiles WHERE handle = ?")
        .bind(handleOrWallet.toLowerCase())
        .first<{ wallet: string }>();
      return row?.wallet ?? null;
    } catch (err) {
      if (missingTable(err)) return isWallet ? handleOrWallet : null;
      throw err;
    }
  },
};

// TODO(communities-stub), TODO(discussions-stub): the two reads behind GET /feed/communities
// (F4.4.09). communities: which communities these wallets belong to (one query); discussions:
// newest posts in those communities. Until both merge the feed is empty and tests use fakes.
export interface CommunityPost {
  id: string;
  communityId: string;
  author: string;
  title: string | null;
  createdAt: number;
}

export const communityFeed = {
  /** communities' policy.ts: wallet -> public, non-archived communities it's an active member of. */
  async communityIdsOf(_env: DepsEnv, _wallets: readonly string[]): Promise<Map<string, string[]>> {
    return new Map();
  },
  async recentPosts(
    _env: DepsEnv,
    _communityIds: string[],
    _opts: { before?: number; limit: number },
  ): Promise<CommunityPost[]> {
    return [];
  },
};
