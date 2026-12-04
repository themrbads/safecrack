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

// TODO(profiles-stub): replace with profiles-stats' getProfileCards (bulk card lookup).
export interface ProfileCard {
  /** null when the owner hid their wallet: never show it. */
  wallet: string | null;
  handle: string | null;
  displayName: string | null;
  avatar: string;
  /** profile_visibility = private */
  private: boolean;
}

interface ProfileRow {
  wallet: string;
  handle: string | null;
  display_name: string | null;
  avatar: string | null;
  wallet_visibility: string | null;
  profile_visibility: string | null;
}

const defaultCard = (wallet: string): ProfileCard => ({
  wallet,
  handle: null,
  displayName: null,
  avatar: "ring-0",
  private: false,
});

export const profiles = {
  async getProfileCards(env: DepsEnv, wallets: string[]): Promise<Map<string, ProfileCard>> {
    const out = new Map<string, ProfileCard>();
    const unique = [...new Set(wallets)];
    try {
      for (let i = 0; i < unique.length; i += 100) {
        const chunk = unique.slice(i, i + 100);
        const { results } = await env.DB.prepare(
          `SELECT wallet, handle, display_name, avatar, wallet_visibility, profile_visibility
           FROM profiles WHERE wallet IN (${chunk.map(() => "?").join(",")})`,
        )
          .bind(...chunk)
          .all<ProfileRow>();
        for (const r of results) {
          out.set(r.wallet, {
            wallet: r.wallet_visibility === "hidden" ? null : r.wallet,
            handle: r.handle,
            displayName: r.display_name,
            avatar: r.avatar ?? "ring-0",
            private: r.profile_visibility === "private",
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
