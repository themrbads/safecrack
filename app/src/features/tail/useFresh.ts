import { useRef } from "react";

/** Keys that appeared within the last `ms`. Whatever is there on the first render counts as
 *  old, so only tickets arriving while the player watches get a "New" marker. */
export function useFresh(keys: string[], nowMs: number, ms = 10_000): Set<string> {
  const firstSeen = useRef<Map<string, number> | null>(null);
  if (!firstSeen.current) firstSeen.current = new Map(keys.map((k) => [k, 0]));
  const seen = firstSeen.current;
  for (const k of keys) if (!seen.has(k)) seen.set(k, nowMs);
  return new Set(keys.filter((k) => nowMs - (seen.get(k) ?? 0) < ms));
}
