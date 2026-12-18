import { useEffect, useState } from "react";

/** Whole seconds until `ts` (unix seconds), counted on the server's clock. 0 once it has passed. */
export function useCountdown(ts: number | null, serverTimeMs: number, fetchedAtMs: number): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (ts === null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ts]);
  if (ts === null) return null;
  const serverNow = serverTimeMs + (now - fetchedAtMs);
  return Math.max(0, Math.ceil(ts - serverNow / 1000));
}
