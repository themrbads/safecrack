// Everything communities uses from other workstreams, in one place, so switching a stub to the
// real module after `wt sync` is a one-line change here and nowhere else.
//
// Merged on main: chat rooms (contract 4), social graph (contract 3), notifications (contract 2),
// profile cards (contract 6), moderation (contract 1), leaderboards, Turnstile.
// Leaderboards (rebuildBoard) merged too; nothing here is a stand-in any more.
import type { Env } from "../lib/env";
import { periodAt } from "../leaderboards/periods";
import { rebuildBoard } from "../leaderboards/rebuild";
import { enabledFor } from "../leaderboards/switch";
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

export { deliverNotification, notify } from "../notifications/notify";

// ---------- profiles-stats (contract 6, merged) ----------

export { getProfileCards } from "../profiles/cards";

/** Wallet for a claimed handle, or null. Never returned to callers (a hidden wallet stays hidden). */
export async function walletForHandle(
  env: Pick<Env, "DB">,
  handle: string,
): Promise<string | null> {
  return (await targetByHandle(env.DB, handle))?.wallet ?? null;
}

// ---------- leaderboards (merged) ----------

/**
 * Rebuild the community's weekly board from its member list through the leaderboards engine.
 * Off (nothing read, nothing written) unless the Worker var FEATURE_LEADERBOARDS is "on".
 * Tests swap `ready` and `rebuild`.
 */
export const boardEngine = {
  ready: (env: Pick<Env, "FEATURE_LEADERBOARDS">): boolean => enabledFor(env),
  rebuild: async (
    env: Env,
    communityId: string,
    members: readonly string[],
    now: number,
  ): Promise<boolean> => {
    await rebuildBoard(env.DB, `community:${communityId}`, periodAt("week", now), { members, now });
    return true;
  },
};
export const boardEngineReady = (env: Pick<Env, "FEATURE_LEADERBOARDS">) => boardEngine.ready(env);
export const rebuildCommunityBoard = (
  env: Env,
  communityId: string,
  members: readonly string[],
  now: number,
) => boardEngine.rebuild(env, communityId, members, now);
