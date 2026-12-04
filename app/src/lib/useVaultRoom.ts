// Live vault data over the VaultRoom socket (ADR 0002). Replaces polling /state every 4 s:
// the hook keeps a snapshot that the server patches as tickets, pot, crowd and rounds change.
//
//   const { status, snapshot, lastEvent } = useVaultRoom(pool.address, { apiOrigin: API });
//
// status: "connecting" | "live" | "reconnecting" | "polling" (socket down, polling /snapshot)
//         | "offline" | "closed" | "idle" (no pool yet).
// Not wired into screens yet: app-foundation does that.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  type LiveState,
  type StaleReason,
  VaultRoomClient,
  vaultRoomUrls,
} from "../../../packages/shared/src/realtime-client";

export interface UseVaultRoomOptions {
  /** API origin, e.g. "https://safecrack.example.workers.dev". */
  apiOrigin: string;
  /** Called when data on screen may be out of date (show a "reconnecting" hint, refetch, ...). */
  onStale?: (reason: StaleReason) => void;
}

export type VaultRoomState = Pick<LiveState, "status" | "snapshot" | "lastEvent" | "serverOffsetMs">;

const IDLE: LiveState = {
  status: "idle",
  snapshot: null,
  lastEvent: null,
  seq: -1,
  epoch: null,
  serverOffsetMs: 0,
};
const noopSubscribe = () => () => {};
const idle = () => IDLE;

export function useVaultRoom(pool: string | null | undefined, opts: UseVaultRoomOptions): VaultRoomState {
  const onStale = useRef(opts.onStale);
  onStale.current = opts.onStale;
  const [client, setClient] = useState<VaultRoomClient | null>(null);

  useEffect(() => {
    if (!pool) return;
    const c = new VaultRoomClient({
      ...vaultRoomUrls(opts.apiOrigin, pool),
      onStale: (r) => onStale.current?.(r),
    });
    c.start();
    setClient(c);
    return () => {
      c.stop();
      setClient(null);
    };
  }, [pool, opts.apiOrigin]);

  const state = useSyncExternalStore(
    client ? client.subscribe : noopSubscribe,
    client ? client.getState : idle,
    idle,
  );
  return {
    status: state.status,
    snapshot: state.snapshot,
    lastEvent: state.lastEvent,
    serverOffsetMs: state.serverOffsetMs,
  };
}
