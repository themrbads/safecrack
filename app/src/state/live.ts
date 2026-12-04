// What the VaultRoom socket last said (app/LiveLink.tsx writes it; flag realtime_vaults).
// Stays idle while the flag is off, so /state polling runs exactly as before.

import { create } from "zustand";
import type { LiveStatus } from "../../../packages/shared/src/realtime-client";
import type { VaultView } from "../../../packages/shared/src/realtime";

export const useLive = create<{ status: LiveStatus; view: VaultView | null }>(() => ({ status: "idle", view: null }));

/** /state is still fetched while the socket is live (legs, prices, the player's balance), just less often. */
export const LIVE_POLL_MS = 30_000;
