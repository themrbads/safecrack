// Owned by workstream: head-to-head. Hooks into other workstreams' registries: a block closes the
// pending invitations between the pair, and the profile shows recent duels.
import type { ProfileCard } from "@safecrack/shared";
import type { HistoryEntry, SectionProvider } from "../profiles/sections";
import { getProfileCards } from "../profiles/cards";
import { blockedSet, registerBlockHook } from "../safety";
import { challengesOn } from "./flag";
import { scoredDuelsOf } from "./records";

/** Invited challenges between the pair stop being answerable. Money already on chain is untouched. */
export async function onBlock(
  env: Parameters<typeof challengesOn>[0] & { DB: D1Database },
  blocker: string,
  blocked: string,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE challenges SET status = 'blocked'
     WHERE status = 'invited' AND ((challenger = ?1 AND opponent = ?2) OR (challenger = ?2 AND opponent = ?1))`,
  )
    .bind(blocker, blocked)
    .run();
}

registerBlockHook(onBlock);

const nameable = (card: ProfileCard | undefined) => (card && !card.private ? card : undefined);

/** The profile's `challenges` section: the last five scored duels, newest first. */
export const challengesSection: SectionProvider = async (env, wallet) => {
  if (!challengesOn(env)) return {};
  // A duel against someone the owner blocked (or who blocked them) is not shown.
  const blocked = await blockedSet(env, wallet);
  const duels = (await scoredDuelsOf(env, wallet))
    .filter((d) => !blocked.has(d.challenger === wallet ? d.opponent : d.challenger))
    .slice(0, 5);
  const others = duels.map((d) => (d.challenger === wallet ? d.opponent : d.challenger));
  const cards = await getProfileCards(env, others);
  const challenges: HistoryEntry[] = duels.map((d, i) => {
    const card = nameable(cards.get(others[i] as string));
    return {
      id: `duel:${d.settledAt}:${i}`,
      name: `Duel vs ${card?.handle ? `@${card.handle}` : "a player"}`,
      at: d.settledAt,
      result: d.winner === null ? "Tie" : d.winner === wallet ? "Won" : "Lost",
    };
  });
  return { challenges };
};
