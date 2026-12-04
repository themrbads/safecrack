// Owned by workstream: discussions. Everything discussions needs from other Wave 3 workstreams,
// in one file, with the signatures from docs/roadmap/briefs/wave3-contracts.md. Tests swap single
// entries with setDeps().
//
// Real today: notify (notifications), followingIds / mutedSet / recordActivity (social-graph),
// community scope policy and memberIds (communities), profile cards (profiles-stats).
// TODO(safety-stub): canInteract, blockedSet, canPostIn, checkContent, reportHeld, canModerate and
// registerContentAdapter are local stand-ins until moderation's contract (PR #31) merges; then
// import them from "../safety" and read scope policies through its scopePolicy().
import { normalizeHandle } from "@safecrack/shared";
import type { NotifyInput } from "@safecrack/shared/notifications";
import type { ActivityInput, MuteScope } from "@safecrack/shared/social";
// Loads the community scope policy (it registers itself).
import "../communities/policy";
import { type ScopePolicy, scopePolicies } from "../communities/safety-shim";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { notify } from "../notifications/notify";
import { getProfileCards } from "../profiles/cards";
import { followingIds, mutedSet, recordActivity } from "../social/graph";

export type { NotifyInput };
export type ScopeRef = {
  kind: "public" | "community" | "group" | "tournament" | "dm";
  id?: string;
};
export type RefusalReason = "blocked" | "sanctioned" | "privacy" | "rate" | "held" | "guidelines";
export type Verdict = { ok: true } | { ok: false; reason: RefusalReason };
export type InteractAction = "follow" | "dm" | "reply" | "mention" | "react" | "invite";
export type ContentKind = "post" | "reply" | "message" | "community" | "profile";
export type ContentVerdict = {
  verdict: "allow" | "hold" | "block";
  labels: string[];
  score: number;
};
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
  prune?(
    env: Env,
    cutoffs: { removed: number; held: number; deleted: number },
    limit: number,
  ): Promise<number>;
}

const OK: Verdict = { ok: true };
/** Discussions only knows public and community scopes; any other kind stays closed. */
const policyFor = (kind: string): ScopePolicy | undefined =>
  kind === "public"
    ? {
        canRead: async () => true,
        canPost: async () => OK,
        canModerate: async () => false,
      }
    : scopePolicies.get(kind as never);
const adapters = new Map<string, ContentAdapter>();

const real = {
  async canInteract(
    env: Env,
    actor: string,
    target: string,
    _action: InteractAction,
  ): Promise<Verdict> {
    if (actor === target) return OK;
    const blocked = await deps.blockedSet(env, actor);
    return blocked.has(target) ? { ok: false, reason: "blocked" } : OK;
  },
  async blockedSet(_env: Env, _wallet: string): Promise<Set<string>> {
    return new Set();
  },
  async canPostIn(
    env: Env,
    actor: string,
    scope: ScopeRef,
    kind: "post" | "reply" | "message",
  ): Promise<Verdict> {
    const p = policyFor(scope.kind);
    return p ? p.canPost(env, actor, scope.id, kind) : { ok: false, reason: "privacy" };
  },
  async canRead(env: Env, wallet: string | undefined, scope: ScopeRef): Promise<boolean> {
    const p = policyFor(scope.kind);
    return p ? p.canRead(env, wallet ?? null, scope.id) : false;
  },
  async checkContent(
    _env: Env,
    _input: { wallet: string; scope: ScopeRef; kind: ContentKind; text: string; links?: string[] },
  ): Promise<ContentVerdict> {
    return { verdict: "allow", labels: [], score: 0 };
  },
  async reportHeld(
    _env: Env,
    _held: {
      kind: ContentKind;
      id: string;
      scope: ScopeRef;
      author: string;
      text: string;
      labels: string[];
    },
  ): Promise<void> {},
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
       AND notify_pref = 'all' LIMIT 20`,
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

export function registerContentAdapter(kind: ContentKind, adapter: ContentAdapter): void {
  adapters.set(kind, adapter);
}
export function contentAdapter(kind: ContentKind): ContentAdapter | undefined {
  return adapters.get(kind);
}

/** notify() never throws by contract; keep it that way even if a test double does. */
export function notifySafe(env: Env, input: NotifyInput): Promise<void> {
  return deps.notify(env, input).catch((err: unknown) => {
    log("warn", "discussions.notify_failed", { kind: input.kind, err: String(err) });
  });
}
