// Owned by workstream: moderation. Registries other workstreams fill at module load:
// one scope policy per scope kind (communities registers "community", chat "group" and "dm"),
// one content adapter per content kind (discussions "post", chat "message", communities
// "community", profiles-stats "profile"). Moderation never reads another workstream's tables
// directly; it goes through these.
import type {
  ContentKind,
  Permission,
  PostKind,
  ScopeKind,
  ScopeRef,
  ScopeRole,
  Verdict,
} from "@safecrack/shared/safety";
import type { Env } from "../lib/env";
import { log } from "../lib/log";

export interface ScopePolicy {
  /** Can this wallet (null = signed out) see content in the scope? */
  canRead(env: Env, wallet: string | null, scopeId: string | undefined): Promise<boolean>;
  /**
   * Scope rules only (membership, read-only rooms, slow mode). Sanctions, guidelines and
   * new-account limits are checked by canPostIn before this is called.
   */
  canPost(env: Env, wallet: string, scopeId: string | undefined, kind: PostKind): Promise<Verdict>;
  /**
   * Optional. Can this wallet report this particular thing? createReport uses it instead of
   * canRead when present. A DM policy needs it: reporting a message means being a participant of
   * that message's room, which `canRead` (one shared scope, no room id) can't say.
   */
  canReport?(
    env: Env,
    reporter: string,
    scopeId: string | undefined,
    targetId: string,
  ): Promise<boolean>;
  /** Scope moderators. Global staff are checked before this and need no policy. */
  canModerate(
    env: Env,
    wallet: string,
    scopeId: string | undefined,
    permission: Permission,
  ): Promise<boolean>;
  /**
   * The wallet's role in the scope. Required: moderation uses it to refuse actions on owners and
   * admins, and fails closed (refuses every action by scope staff) for a policy without it.
   */
  roleOf(env: Env, wallet: string, scopeId: string | undefined): Promise<ScopeRole | null>;
}

/** What moderation needs to know about one piece of content. */
export interface ContentInfo {
  author: string;
  scope: ScopeRef;
  text: string;
  /** Unix seconds. */
  createdAt: number;
  /** In-app path to show it, e.g. "/posts/123". */
  url?: string;
  /** Already removed (tombstoned) or held. */
  removed?: boolean;
  held?: boolean;
}

export interface ContentAdapter {
  /** Check access before loading content stored outside D1. */
  authorizeReport?(env: Env, reporter: string, id: string): Promise<boolean>;
  /** Current content, or null when it doesn't exist (deleted by the author counts). */
  describe(env: Env, id: string): Promise<ContentInfo | null>;
  /** Replace with a tombstone ("removed by a moderator") and hide it. Idempotent. */
  remove(env: Env, id: string, reason: string): Promise<void>;
  /** Undo a remove or a hold. Idempotent. */
  restore(env: Env, id: string): Promise<void>;
  /** Hide from everyone except the author until a moderator decides (report brigading). */
  hold?(env: Env, id: string): Promise<void>;
  /**
   * Retention (docs/adr/0013, decision 6): drop the text of content removed before
   * `cutoffs.removed`, held content nobody reviewed since before `cutoffs.held`, and bodies the
   * author deleted before `cutoffs.deleted` (all unix seconds). Change at most `limit` rows and
   * return how many changed; the job calls again on a later tick. Must be idempotent.
   */
  prune?(env: Env, cutoffs: RetentionCutoffs, limit: number): Promise<number>;
}

export interface RetentionCutoffs {
  removed: number;
  held: number;
  deleted: number;
}

/** Public and tournament scopes without a policy: anyone reads and posts, global staff moderate. */
export const openPolicy: ScopePolicy = {
  canRead: async () => true,
  canPost: async () => ({ ok: true }),
  canModerate: async () => false,
  roleOf: async () => null,
};

/**
 * Private scopes (dm, group, community) whose owner's policy didn't load: nobody reads or posts.
 * Failing closed means a missing registration can't open up a private space.
 */
export const closedPolicy: ScopePolicy = {
  canRead: async () => false,
  canPost: async () => ({ ok: false, reason: "privacy" }),
  canModerate: async () => false,
  roleOf: async () => null,
};

const OPEN_BY_DEFAULT: readonly ScopeKind[] = ["public", "tournament"];

const policies = new Map<ScopeKind, ScopePolicy>();
const adapters = new Map<ContentKind, ContentAdapter>();

/** Call once at module load. A second call for the same kind replaces the first (tests). */
export function registerScopePolicy(kind: ScopeKind, policy: ScopePolicy): void {
  policies.set(kind, policy);
}

export function registerContentAdapter(kind: ContentKind, adapter: ContentAdapter): void {
  adapters.set(kind, adapter);
}

const warned = new Set<ScopeKind>();

export function scopePolicy(kind: ScopeKind): ScopePolicy {
  const policy = policies.get(kind);
  if (policy) return policy;
  if (OPEN_BY_DEFAULT.includes(kind)) return openPolicy;
  if (!warned.has(kind)) {
    warned.add(kind);
    log("error", "safety.no_scope_policy", { kind });
  }
  return closedPolicy;
}

export function contentAdapter(kind: ContentKind): ContentAdapter | undefined {
  return adapters.get(kind);
}

export function contentAdapters(): [ContentKind, ContentAdapter][] {
  return [...adapters.entries()];
}

/** Tests only: forget a registration. */
export function unregister(kind: ScopeKind | ContentKind, what: "policy" | "adapter"): void {
  if (what === "policy") policies.delete(kind as ScopeKind);
  else adapters.delete(kind as ContentKind);
}
