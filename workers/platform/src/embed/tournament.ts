// Owned by workstream: embed-portal. The widget's tournament card.
// Tournaments (Wave 4) are not on main yet. This is the seam: when the owner ships a reader for
// "the tournament running now", return { name, endsTs, players } here and nothing else changes
// (the widget already draws the card when the payload has one). Public facts only: no wallets.
import type { EmbedPayload } from "@safecrack/shared/embed";
import type { Env } from "../lib/env";

export async function runningTournament(_env: Env): Promise<EmbedPayload["tournament"]> {
  return null;
}
