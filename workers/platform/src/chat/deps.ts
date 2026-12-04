// Owned by workstream: chat. The other Wave 3 contracts chat calls, in one place.
// social-graph (contract 3), notifications (contract 2) and the community scope policy are merged
// and used directly. moderation (contract 1) is not merged yet: until then `safety` is a thin
// local shim with the documented signatures (docs/roadmap/briefs/wave3-contracts.md).
// TODO(chat-shim): after `wt sync` brings src/safety, replace the shim bodies with re-exports
// and delete this comment.
//
// The functions are methods of plain objects so tests can spy on them (vi.spyOn(safety, ...)).
import type { NotifyInput } from "@safecrack/shared";
import { scopePolicies } from "../communities/safety-shim";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { notify } from "../notifications/notify";
import { getPrivacy, isFollowing } from "../social/graph";

export type ScopeRef = {
  kind: "public" | "community" | "group" | "tournament" | "dm";
  id?: string;
};
export type Verdict =
  | { ok: true }
  | { ok: false; reason: "blocked" | "sanctioned" | "privacy" | "rate" | "held" | "guidelines" };
export type ContentVerdict = {
  verdict: "allow" | "hold" | "block";
  labels: string[];
  score: number;
};

export interface ScopePolicy {
  canRead(env: Env, wallet: string | null, scopeId: string | undefined): Promise<boolean>;
  canPost(
    env: Env,
    wallet: string,
    scopeId: string | undefined,
    kind: "post" | "reply" | "message",
  ): Promise<Verdict>;
  canModerate(
    env: Env,
    wallet: string,
    scopeId: string | undefined,
    permission: string,
  ): Promise<boolean>;
}

export interface ContentInfo {
  author: string;
  scope: ScopeRef;
  text: string;
  createdAt: number;
  url?: string;
  removed?: boolean;
  held?: boolean;
}

export interface ContentAdapter {
  describe(env: Env, id: string): Promise<ContentInfo | null>;
  remove(env: Env, id: string, reason: string): Promise<void>;
  restore(env: Env, id: string): Promise<void>;
  hold?(env: Env, id: string): Promise<void>;
}

export type BlockHook = (env: Env, blocker: string, blocked: string) => Promise<void>;

const OK: Verdict = { ok: true };
const blockHooks: BlockHook[] = [];
const policies = new Map<string, ScopePolicy>();
/** Chat's own policies first, then the ones communities registered in its shim registry. */
const policyFor = (kind: string): ScopePolicy | undefined =>
  policies.get(kind) ?? (scopePolicies.get(kind as ScopeRef["kind"]) as ScopePolicy | undefined);
const adapters = new Map<string, ContentAdapter>();

/** Pair is blocked either way. Reads moderation's `blocks` table when it exists. */
async function blockedPair(env: Env, a: string, b: string): Promise<boolean> {
  try {
    const row = await env.DB.prepare(
      "SELECT 1 AS x FROM blocks WHERE (blocker = ?1 AND blocked = ?2) OR (blocker = ?2 AND blocked = ?1) LIMIT 1",
    )
      .bind(a, b)
      .first();
    return !!row;
  } catch {
    return false; // table not there yet
  }
}

export const safety = {
  async canInteract(
    env: Env,
    actor: string,
    target: string,
    _action: "follow" | "dm" | "reply" | "mention" | "react" | "invite",
  ): Promise<Verdict> {
    if (actor === target) return OK;
    return (await blockedPair(env, actor, target)) ? { ok: false, reason: "blocked" } : OK;
  },

  async blockedSet(env: Env, wallet: string): Promise<Set<string>> {
    try {
      const { results } = await env.DB.prepare(
        "SELECT blocked AS w FROM blocks WHERE blocker = ?1 UNION SELECT blocker AS w FROM blocks WHERE blocked = ?1",
      )
        .bind(wallet)
        .all<{ w: string }>();
      return new Set(results.map((r) => r.w));
    } catch {
      return new Set();
    }
  },

  /** Sanctions, guidelines and the scope's own policy. The shim only asks the policy. */
  async canPostIn(
    env: Env,
    actor: string,
    scope: ScopeRef,
    kind: "post" | "reply" | "message",
  ): Promise<Verdict> {
    const p = policyFor(scope.kind);
    return p ? p.canPost(env, actor, scope.id, kind) : OK;
  },

  async checkContent(
    _env: Env,
    _input: { wallet: string; scope: ScopeRef; kind: "message"; text: string },
  ): Promise<ContentVerdict> {
    return { verdict: "allow", labels: [], score: 0 };
  },

  /** Puts held content in the moderator queue. Shim: logs only. */
  async reportHeld(
    _env: Env,
    held: {
      kind: "message";
      id: string;
      scope: ScopeRef;
      author: string;
      text: string;
      labels: string[];
    },
  ): Promise<void> {
    log("info", "chat.held", { id: held.id, labels: held.labels });
  },

  async canModerate(
    env: Env,
    wallet: string,
    scope: ScopeRef,
    permission: string,
  ): Promise<boolean> {
    if (adminWallets(env).has(wallet)) return true;
    const p = policyFor(scope.kind);
    return p ? p.canModerate(env, wallet, scope.id, permission) : false;
  },

  scopePolicy(kind: ScopeRef["kind"]): ScopePolicy | undefined {
    return policyFor(kind);
  },

  registerScopePolicy(kind: ScopeRef["kind"], policy: ScopePolicy): void {
    policies.set(kind, policy);
  },

  registerContentAdapter(kind: "message", adapter: ContentAdapter): void {
    adapters.set(kind, adapter);
  },

  contentAdapter(kind: "message"): ContentAdapter | undefined {
    return adapters.get(kind);
  },

  /** Runs on every block (moderation's POST /blocks/:wallet); hooks must be idempotent. */
  registerBlockHook(hook: BlockHook): void {
    blockHooks.push(hook);
  },

  /** Shim only: what moderation's addBlock does after storing a block (tests call it). */
  async runBlockHooks(env: Env, blocker: string, blocked: string): Promise<void> {
    for (const h of blockHooks) await h(env, blocker, blocked);
  },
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
