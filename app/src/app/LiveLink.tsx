// The VaultRoom socket, behind the realtime_vaults flag. Loaded lazily, so players without the
// flag never download the realtime client. It copies the room into useLive (overlaid on /state by
// useGameState) and fetches /state again when a vault locks, settles or opens.

import { useEffect } from "react";
import { useVaultRoom } from "../lib/useVaultRoom";
import { refresh } from "../state/game";
import { useLive } from "../state/live";

export default function LiveLink({ pool, apiOrigin }: { pool: string; apiOrigin: string }) {
  const { status, snapshot, lastEvent } = useVaultRoom(pool, { apiOrigin, onStale: () => void refresh() });
  useEffect(() => useLive.setState({ status, view: snapshot }), [status, snapshot]);
  useEffect(() => {
    if (lastEvent?.t === "round") void refresh();
  }, [lastEvent]);
  useEffect(() => () => useLive.setState({ status: "idle", view: null }), []);
  return null;
}
