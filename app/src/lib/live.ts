// Realtime counts on top of /state (behind the realtime_vaults flag). The VaultRoom socket
// (lib/useVaultRoom.ts) pushes tickets, stakes and the crowd's picks as they land; /state still
// brings legs, prices, results and the player's own data. Counts only grow while a vault takes
// tickets, so each one shows whichever source is further along, like withExpected does.

import type { VaultView } from "../../../packages/shared/src/realtime";
import type { GameState, Round } from "./types";

function overlayRound(r: Round, view: VaultView): Round {
  const live = view.rounds.find((l) => l.roundId === String(r.id));
  if (!live || live.tickets <= r.tickets) return r;
  return {
    ...r,
    tickets: live.tickets,
    stakes: Math.max(r.stakes, Number(live.stakes)),
    pickCounts: r.pickCounts.map((n, i) => Math.max(n, live.pickCounts[i] ?? 0)),
  };
}

/** The state with each open or running vault's counts raised to the socket's, when it has more. */
export function overlayLive(st: GameState, view: VaultView | null): GameState {
  if (!view || view.pool !== st.pool.address) return st;
  const taking = st.taking.map((r) => overlayRound(r, view));
  const running = st.running && overlayRound(st.running, view);
  if (taking.every((r, i) => r === st.taking[i]) && running === st.running) return st;
  return { ...st, taking, running };
}
