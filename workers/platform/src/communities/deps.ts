// Everything communities uses from other workstreams, in one place, so switching a stub to the
// real module after `wt sync` is a one-line change here and nowhere else.
//
// Merged on main: chat rooms (contract 4), social graph (contract 3), Turnstile.
// TODO(communities-stub): moderation (contract 1), notifications (contract 2), profile cards
// (profiles-stats) and rebuildBoard (leaderboards) are local stand-ins with the documented
// signatures until those PRs merge.
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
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

// ---------- notifications (contract 2) ----------

export interface NotifyInput {
  kind: "community_announcement" | "community_invite" | "system";
  to: string;
  actor?: string;
  ref?: { type: string; id: string };
  dedupeKey: string;
  groupKey?: string;
  data?: Record<string, unknown>;
}

/** Stand-in: remembers what it was asked to send (tests read it). Never throws, skips self. */
export const sentNotifications: NotifyInput[] = [];
export async function notify(_env: Env, input: NotifyInput): Promise<void> {
  if (input.actor && input.actor === input.to) return;
  if (sentNotifications.some((n) => n.dedupeKey === input.dedupeKey && n.to === input.to)) return;
  if (sentNotifications.length > 10_000) sentNotifications.length = 0;
  sentNotifications.push(input);
  log("info", "communities.notify_stub", { kind: input.kind, key: input.dedupeKey });
}

// ---------- profiles-stats ----------

export interface ProfileCard {
  wallet: string | null;
  handle: string | null;
  displayName: string | null;
  avatar: string;
  walletHidden: boolean;
  hideFromBoards: boolean;
  href: string | null;
}

/** Stand-in: plain wallet cards (the real one applies handles and hidden wallets). */
export async function getProfileCards(
  _env: Pick<Env, "DB">,
  wallets: readonly string[],
  _viewer?: string,
): Promise<Map<string, ProfileCard>> {
  return new Map(
    [...new Set(wallets)].map((w) => [
      w,
      {
        wallet: w,
        handle: null,
        displayName: null,
        avatar: "ring-0",
        walletHidden: false,
        hideFromBoards: false,
        href: `/u/${w}`,
      },
    ]),
  );
}

/** Wallet for a claimed handle (profiles-stats' `profiles` table), or null. */
export async function walletForHandle(
  env: Pick<Env, "DB">,
  handle: string,
): Promise<string | null> {
  try {
    const r = await env.DB.prepare("SELECT wallet FROM profiles WHERE handle = ?1")
      .bind(handle.trim().replace(/^@/, "").toLowerCase())
      .first<{ wallet: string }>();
    return r?.wallet ?? null;
  } catch {
    return null; // TODO(communities-stub): profiles table not merged yet
  }
}

// ---------- leaderboards ----------

/**
 * Rebuild the community's weekly board with its member list. Returns false when the
 * leaderboards engine isn't available (the tab then shows its empty state).
 * Real: rebuildBoard(env.DB, `community:${id}`, periodAt("week", now), { members, now }).
 */
export async function rebuildCommunityBoard(
  _env: Env,
  _communityId: string,
  _members: readonly string[],
  _now: number,
): Promise<boolean> {
  return false;
}
