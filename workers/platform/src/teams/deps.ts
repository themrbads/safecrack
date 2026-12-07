// Everything teams uses from other workstreams, in one place (same idea as communities/deps.ts).
// Merged on main: moderation (contract 1), notifications (2), social graph (3), chat rooms (4),
// profile cards (6), leaderboards, progression.
import type { Env } from "../lib/env";
import { targetByHandle } from "../profiles/store";

export { ensureRoom, postSystemMessage, roomIdFor } from "../chat/rooms";
export { notify } from "../notifications/notify";
export { getProfileCards } from "../profiles/cards";
export { memberRef, resolveMember } from "../communities/refs";
export { ingestExternalEvent } from "../progression/external";
export {
  assertAllowed,
  blockedSet,
  canInteract,
  canPostIn,
  checkContent,
  registerContentAdapter,
  registerScopePolicy,
  reportHeld,
  type ScopePolicy,
} from "../safety";
export { recordActivity } from "../social/graph";

/** Wallet for a claimed handle, or null. Never returned to callers (a hidden wallet stays hidden). */
export async function walletForHandle(
  env: Pick<Env, "DB">,
  handle: string,
): Promise<string | null> {
  return (await targetByHandle(env.DB, handle))?.wallet ?? null;
}
