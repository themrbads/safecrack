// Reads from other workstreams' contracts, kept in one file so tests can stub them.
// (Blocks come straight from ../safety now that moderation has merged.)
import type { Env } from "../lib/env";
import { getProfileCards } from "../profiles/cards";

const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;

/**
 * Display names for actors, safe to show the recipient (profiles-stats' cards): the display
 * name or @handle, a short wallet only when its owner didn't hide it, else "A player".
 */
export async function actorNames(env: Env, wallets: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!wallets.length) return out;
  try {
    const cards = await getProfileCards(env, wallets);
    for (const [w, card] of cards) {
      out.set(
        w,
        card.displayName ??
          (card.handle ? `@${card.handle}` : card.wallet ? short(card.wallet) : "A player"),
      );
    }
  } catch {
    for (const w of wallets) out.set(w, "A player");
  }
  return out;
}
