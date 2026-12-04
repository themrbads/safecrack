// Everything communities uses from other workstreams, in one place, so switching a stub to the
// real module after `wt sync` is a one-line change here and nowhere else.
//
// Merged on main: chat rooms (contract 4), social graph (contract 3), notifications (contract 2),
// profile cards (contract 6), moderation (contract 1), Turnstile.
// TODO(communities-stub): rebuildBoard (leaderboards) is a local stand-in with the documented
// signature until that PR merges.
import type { Env } from "../lib/env";
import { targetByHandle } from "../profiles/store";

export { ensureRoom, postSystemMessage, roomIdFor } from "../chat/rooms";
export { followingIds, isFollowing, recordActivity } from "../social/graph";

// ---------- moderation (contract 1, merged) ----------

export {
  assertAllowed,
  blockedSet,
  canInteract,
  canPostIn,
  checkContent,
  registerContentAdapter,
  registerScopePolicy,
} from "../safety";
export { NOT_AVAILABLE as NOT_AVAILABLE_TEXT } from "@safecrack/shared/safety";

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
