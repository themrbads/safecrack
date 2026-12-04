// Everything communities uses from other workstreams, in one place, so switching a stub to the
// real module after `wt sync` is a one-line change here and nowhere else.
//
// Merged on main: chat rooms (contract 4), social graph (contract 3), notifications (contract 2),
// profile cards (contract 6), Turnstile.
// TODO(communities-stub): moderation (contract 1) and rebuildBoard (leaderboards) are local
// stand-ins with the documented signatures until those PRs merge.
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { targetByHandle } from "../profiles/store";
import {
  type PostKind,
  type RefusalReason,
  scopePolicies,
  type ScopeKind,
  type Verdict,
} from "./safety-shim";

export { ensureRoom, postSystemMessage, roomIdFor } from "../chat/rooms";
export { followingIds, isFollowing, recordActivity } from "../social/graph";

// ---------- moderation (contract 1) ----------

export const NOT_AVAILABLE_TEXT = "Not available";

export type ScopeRef = { kind: ScopeKind; id?: string };
export type InteractAction = "follow" | "dm" | "reply" | "mention" | "react" | "invite";

/** Stand-in: the scope's own policy only (the real one also checks sanctions and guidelines). */
export async function canPostIn(
  env: Env,
  actor: string,
  scope: ScopeRef,
  kind: PostKind,
): Promise<Verdict> {
  const policy = scopePolicies.get(scope.kind);
  return policy ? policy.canPost(env, actor, scope.id, kind) : { ok: true };
}

/** Stand-in: allows everything (the real one refuses blocked pairs and site-wide sanctions). */
export async function canInteract(
  _env: Env,
  _actor: string,
  _target: string,
  _action: InteractAction,
): Promise<Verdict> {
  return { ok: true };
}

/** Stand-in: nobody is blocked. */
export async function blockedSet(_env: Env, _wallet: string): Promise<Set<string>> {
  return new Set();
}

export interface ContentCheckResult {
  verdict: "allow" | "hold" | "block";
  labels: string[];
  score: number;
}

/** Stand-in: allows all text. */
export async function checkContent(
  _env: Env,
  _input: {
    wallet: string;
    scope: ScopeRef;
    kind: "post" | "reply" | "message" | "community" | "profile";
    text: string;
    links?: string[];
  },
): Promise<ContentCheckResult> {
  return { verdict: "allow", labels: [], score: 0 };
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
}
export const contentAdapters = new Map<string, ContentAdapter>();
export function registerContentAdapter(
  kind: "post" | "message" | "community" | "profile",
  adapter: ContentAdapter,
): void {
  contentAdapters.set(kind, adapter);
}

const REFUSALS: Record<RefusalReason, string> = {
  blocked: NOT_AVAILABLE_TEXT,
  privacy: NOT_AVAILABLE_TEXT,
  sanctioned: "You can't do that right now because of a moderation action. See Settings, Safety.",
  rate: "Slow down a little. New accounts can post a few times a day until they play a vault.",
  held: "This is waiting for a moderator to look at it.",
  guidelines: "Please read and accept the community guidelines first.",
};

/** Throw the refusal in the shared error shape (blocked and privacy look like "not found"). */
export function assertAllowed(verdict: Verdict): void {
  if (verdict.ok) return;
  const message = REFUSALS[verdict.reason];
  if (verdict.reason === "blocked" || verdict.reason === "privacy") {
    throw new ApiException("not_found", message);
  }
  if (verdict.reason === "rate") throw new ApiException("rate_limited", message);
  throw new ApiException("forbidden", message, { reason: verdict.reason });
}

// ---------- notifications (contract 2, merged) ----------

export { notify } from "../notifications/notify";

// ---------- profiles-stats (contract 6, merged) ----------

export { getProfileCards } from "../profiles/cards";

/** Wallet for a claimed handle, or null. Never returned to callers (a hidden wallet stays hidden). */
export async function walletForHandle(
  env: Pick<Env, "DB">,
  handle: string,
): Promise<string | null> {
  return (await targetByHandle(env.DB, handle))?.wallet ?? null;
}

// ---------- leaderboards ----------

/**
 * Rebuild the community's weekly board with its member list. Returns false when the
 * leaderboards engine isn't available (the tab then shows its empty state).
 * Real: rebuildBoard(env.DB, `community:${id}`, periodAt("week", now), { members, now }).
 */
export const boardEngine = {
  /** Flip to true when `rebuild` calls the real engine; the feeder skips all reads until then. */
  available: false,
  rebuild: async (
    _env: Env,
    _communityId: string,
    _members: readonly string[],
    _now: number,
  ): Promise<boolean> => false,
};
export const boardEngineReady = () => boardEngine.available;
export const rebuildCommunityBoard = (
  env: Env,
  communityId: string,
  members: readonly string[],
  now: number,
) => boardEngine.rebuild(env, communityId, members, now);
