// Owned by workstream: discussions. Everything discussions needs from other Wave 3 workstreams,
// in one file, with the signatures from docs/roadmap/briefs/wave3-contracts.md.
//
// TODO(wave3-contracts): these are thin local shims until the real contracts merge. After
// `wt sync`, replace each body with a re-export:
//   safety (moderation):      canInteract, blockedSet, canPostIn, checkContent, registerContentAdapter
//   notify (notifications):   notify
//   graph (social-graph #26): followingIds, recordActivity, mutedSet
//   profiles (profiles-stats #21): getProfileCards, walletsByHandles
//   policy (communities):     community members to notify
// Shims fail closed where it matters: a scope other than public can't be read or posted to
// until a scope policy is registered.
import type { AuthorCard } from "@safecrack/shared/discussions";
import type { Env } from "../lib/env";
import { log } from "../lib/log";

export type ScopeRef = {
  kind: "public" | "community" | "group" | "tournament" | "dm";
  id?: string;
};
export type Verdict =
  | { ok: true }
  | { ok: false; reason: "blocked" | "sanctioned" | "privacy" | "rate" | "held" };
export type InteractAction = "follow" | "dm" | "reply" | "mention" | "react" | "invite";
export type ContentVerdict = {
  verdict: "allow" | "hold" | "block";
  labels: string[];
  score: number;
};
export interface ContentAdapter {
  describe(env: Env, id: string): Promise<unknown>;
  remove(env: Env, id: string, reason: string): Promise<void>;
  restore(env: Env, id: string): Promise<void>;
}
export interface ScopePolicy {
  canRead(env: Env, wallet: string | undefined, scope: ScopeRef): Promise<boolean>;
  canPost(env: Env, wallet: string, scope: ScopeRef): Promise<boolean>;
  canModerate(env: Env, wallet: string, scope: ScopeRef): Promise<boolean>;
}
export type NotifyKind = "reply" | "comment" | "mention" | "reaction_summary" | "community_post";
export interface NotifyInput {
  kind: NotifyKind;
  to: string;
  actor?: string;
  ref?: { type: string; id: string };
  dedupeKey: string;
  groupKey?: string;
  data?: Record<string, unknown>;
}
export interface ActivityInput {
  actor: string;
  kind: "post";
  ref: { type: "post"; id: string };
  payload?: { title?: string; scope?: string };
  dedupeKey: string;
}

const ok: Verdict = { ok: true };
const policies = new Map<string, ScopePolicy>();
const adapters = new Map<string, ContentAdapter>();

const shims = {
  async canInteract(
    env: Env,
    actor: string,
    target: string,
    _action: InteractAction,
  ): Promise<Verdict> {
    if (actor === target) return ok;
    const blocked = await deps.blockedSet(env, actor);
    return blocked.has(target) ? { ok: false, reason: "blocked" } : ok;
  },
  async blockedSet(_env: Env, _wallet: string): Promise<Set<string>> {
    return new Set();
  },
  async canPostIn(env: Env, actor: string, scope: ScopeRef, _kind: string): Promise<Verdict> {
    if (scope.kind === "public") return ok;
    const p = policies.get(scope.kind);
    return p && (await p.canPost(env, actor, scope)) ? ok : { ok: false, reason: "privacy" };
  },
  async canRead(env: Env, wallet: string | undefined, scope: ScopeRef): Promise<boolean> {
    if (scope.kind === "public") return true;
    const p = policies.get(scope.kind);
    return p ? p.canRead(env, wallet, scope) : false;
  },
  async canModerate(env: Env, wallet: string, scope: ScopeRef): Promise<boolean> {
    const admins = ((env as { ADMIN_WALLETS?: string }).ADMIN_WALLETS ?? "").split(",");
    if (admins.includes(wallet)) return true;
    const p = policies.get(scope.kind);
    return p ? p.canModerate(env, wallet, scope) : false;
  },
  async checkContent(
    _env: Env,
    _input: { wallet: string; scope: ScopeRef; kind: string; text: string; links?: string[] },
  ): Promise<ContentVerdict> {
    return { verdict: "allow", labels: [], score: 0 };
  },
  async notify(_env: Env, _input: NotifyInput): Promise<void> {},
  async recordActivity(_env: Env, _input: ActivityInput): Promise<void> {},
  async followingIds(_env: Env, _wallet: string): Promise<string[]> {
    return [];
  },
  async mutedSet(_env: Env, _wallet: string, _scope: "feed" | "all" = "all"): Promise<Set<string>> {
    return new Set();
  },
  /** Community members who opted in to post notifications (communities). */
  async communityNotifyIds(_env: Env, _communityId: string): Promise<string[]> {
    return [];
  },
  /** Profile cards for many wallets, one query; hidden wallets come back as wallet: null. */
  async getProfileCards(env: Env, wallets: string[]): Promise<Map<string, AuthorCard>> {
    const out = new Map<string, AuthorCard>();
    const unique = [...new Set(wallets)];
    for (const w of unique)
      out.set(w, { wallet: w, handle: null, displayName: null, avatar: "ring-0" });
    if (!unique.length) return out;
    try {
      for (let i = 0; i < unique.length; i += 90) {
        const chunk = unique.slice(i, i + 90);
        const { results } = await env.DB.prepare(
          `SELECT wallet, handle, display_name, avatar, wallet_visibility FROM profiles
           WHERE wallet IN (${chunk.map(() => "?").join(",")})`,
        )
          .bind(...chunk)
          .all<{
            wallet: string;
            handle: string | null;
            display_name: string | null;
            avatar: string;
            wallet_visibility: string;
          }>();
        for (const r of results) {
          out.set(r.wallet, {
            wallet: r.wallet_visibility === "hidden" ? null : r.wallet,
            handle: r.handle,
            displayName: r.display_name,
            avatar: r.avatar,
          });
        }
      }
    } catch (err) {
      // profiles table not migrated yet (profiles-stats unmerged): wallets only.
      if (!String(err).includes("no such table")) throw err;
    }
    return out;
  },
  async walletsByHandles(env: Env, handles: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!handles.length) return out;
    try {
      const { results } = await env.DB.prepare(
        `SELECT wallet, handle FROM profiles WHERE handle IN (${handles.map(() => "?").join(",")})`,
      )
        .bind(...handles)
        .all<{ wallet: string; handle: string }>();
      for (const r of results) out.set(r.handle, r.wallet);
    } catch (err) {
      if (!String(err).includes("no such table")) throw err;
    }
    return out;
  },
};

/** The functions discussions calls. Tests swap single entries with `setDeps`. */
export const deps = { ...shims };
export type Deps = typeof shims;

export function setDeps(over: Partial<Deps>): void {
  Object.assign(deps, over);
}
export function resetDeps(): void {
  Object.assign(deps, shims);
}

export function registerScopePolicy(kind: string, policy: ScopePolicy): void {
  policies.set(kind, policy);
}
export function clearScopePolicies(): void {
  policies.clear();
}
export function registerContentAdapter(kind: string, adapter: ContentAdapter): void {
  adapters.set(kind, adapter);
}
export function contentAdapter(kind: string): ContentAdapter | undefined {
  return adapters.get(kind);
}

/** notify() never throws by contract; keep it that way here too. */
export function notifySafe(env: Env, input: NotifyInput): Promise<void> {
  return deps.notify(env, input).catch((err) => {
    log("warn", "discussions.notify_failed", { kind: input.kind, err: String(err) });
  });
}
