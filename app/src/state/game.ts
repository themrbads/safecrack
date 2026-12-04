// Server state: the round server's /state, through TanStack Query, polled every 4 seconds.
// With the realtime_vaults flag on and the VaultRoom socket (lib/useVaultRoom.ts, from the
// realtime workstream) live, it polls every 30 s and the socket's counts are overlaid on top
// (lib/live.ts). Tickets this browser just bought show at once through
// expectations (lib/game.ts) until the server has caught up on them.

import { useMemo } from "react";
import { QueryClient, useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { getState } from "../lib/api";
import { selectedPool, useVaultPool } from "../features/modes/store";
import { caughtUp, targetOf, withExpected, type Expectation } from "../lib/game";
import { overlayLive } from "../lib/live";
import type { GameState, Player } from "../lib/types";
import { track } from "../lib/analytics";
import { useClock, useNow } from "./clock";
import { useHistory } from "./history";
import { LIVE_POLL_MS, useLive } from "./live";
import { useUi } from "./ui";
import { activeSigner, useOwner, useWalletStore } from "./wallet";

export const POLL_MS = 4000;

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true } },
});

export const stateKey = (owner: string, pool: string | null = selectedPool()) => ["state", owner, pool] as const;

interface Expected {
  list: Expectation[];
  add(e: Expectation): void;
}
export const useExpected = create<Expected>((set) => ({
  list: [],
  add: (e) => set((s) => ({ list: [...s.list, e] })),
}));

/** Forget an expectation once the server has caught up on it (the ticket landed), or after a
 *  minute without it (we can't tell what happened, so the receipt says so). */
export function reconcile(st: GameState, owner: string, nowMs = Date.now()) {
  const keep: Expectation[] = [];
  const ended: Record<string, "landed" | "unknown"> = {};
  for (const e of useExpected.getState().list) {
    if (e.owner !== owner) continue;
    if (caughtUp(st, e)) ended[e.sig] = "landed";
    else if (nowMs - e.at >= 60_000) ended[e.sig] = "unknown";
    else keep.push(e);
  }
  useExpected.setState({ list: keep });
  for (const [sig, how] of Object.entries(ended)) {
    if (how === "landed") track("ticket_confirmed", { sig });
    else track("ticket_failed", { reason: "not_seen" });
  }
  const ui = useUi.getState();
  const prev = ui.lastBuy;
  if (prev && ended[prev.sig]) ui.set({ lastBuy: { ...prev, status: ended[prev.sig]! } });
}

async function fetchState(owner: string, pool: string | null) {
  const st = await getState(owner, pool);
  useClock.getState().setOffset(st.now - Date.now() / 1000);
  reconcile(st, owner);
  return st;
}

/** The game as the server last reported it, plus this browser's pending tickets. */
export function useGameState() {
  const owner = useOwner();
  const live = useLive();
  const pool = useVaultPool((v) => v.pool);
  const q = useQuery({
    queryKey: stateKey(owner, pool),
    queryFn: () => fetchState(owner, pool),
    refetchInterval: live.status === "live" ? LIVE_POLL_MS : POLL_MS,
    // Keep the last answer between polls, but never carry one vault's state over to another:
    // its round ids would be offered as the next vault's (a ticket for the wrong pool).
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === pool ? prev : undefined),
  });
  const expected = useExpected((e) => e.list);
  const s = useMemo(() => (q.data ? withExpected(overlayLive(q.data, live.view), expected) : null), [q.data, live.view, expected]);
  return { s, error: q.error ? q.error.message : null, refetch: q.refetch, owner };
}

/** The player's balance and address, or null before the server has answered. */
export function usePlayer(s: GameState | null, owner: string): Player | null {
  return useMemo(() => (s?.me ? { ...s.me, address: owner } : null), [s, owner]);
}

/** Everything a game screen needs, once the state has loaded (screens render only then). */
export function useGame() {
  const { s, owner } = useGameState();
  const me = usePlayer(s, owner);
  const now = useNow();
  if (!s) throw new Error("useGame before the state loaded");
  return { s, me, now, owner, target: targetOf(s, now) };
}

/** Fetch again now (after a buy or a faucet claim). */
export const refresh = () => queryClient.invalidateQueries({ queryKey: ["state"] });

/** The latest state with expectations, outside React (for actions). */
export function currentState(): GameState | null {
  const owner = activeSigner().address;
  const data = queryClient.getQueryData<GameState>(stateKey(owner));
  return data ? withExpected(data, useExpected.getState().list) : null;
}

// Per-wallet local data follows the wallet in use.
const loadHistory = () => useHistory.getState().load(activeSigner().address);
loadHistory();
useWalletStore.subscribe(loadHistory);
