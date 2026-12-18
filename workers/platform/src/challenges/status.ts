// Owned by workstream: head-to-head. Effective status of a challenge (ADR 0024 A): the chain's
// answer (`duels`) wins over the off-chain one (`challenges.status`) once it is further along.
import type { ChallengeStatus } from "@safecrack/shared/challenges";

export interface StatusInput {
  /** challenges.status: invited | declined | expired | blocked */
  stored: string;
  acceptedAt: number | null;
  settledAt: number | null;
  cancelledAt: number | null;
  /** How many sides have linked a ticket. */
  linked: number;
  /** Unix seconds; the status is "expired" once an unaccepted duel passes it. */
  lockTs: number | null;
  now: number;
}

export function effectiveStatus(i: StatusInput): ChallengeStatus {
  if (i.cancelledAt) return "cancelled";
  if (i.settledAt) return "settled";
  if (i.acceptedAt) return i.linked >= 2 ? "linked" : "accepted";
  // A block stays internal: the challenger sees an ordinary decline, never who blocked whom.
  if (i.stored === "declined" || i.stored === "blocked") return "declined";
  if (i.stored === "expired" || (i.lockTs !== null && i.now >= i.lockTs)) return "expired";
  return "invited";
}
