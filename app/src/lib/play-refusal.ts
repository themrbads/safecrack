// When the Worker refuses a ticket or a faucet claim because of the player's own limit or cool-off
// (HTTP 403, error.details = PlayLimitRefusal), the app keeps the answer here so the play screens
// can show the lock screen instead of a raw error. Anything else about a 403 is left alone.
import { create } from "zustand";
import type { PlayLimitRefusal } from "../../../packages/shared/src/security";

export const useRefusal = create<{ refusal: PlayLimitRefusal | null; set: (r: PlayLimitRefusal | null) => void }>((set) => ({
  refusal: null,
  set: (refusal) => set({ refusal }),
}));

/** Reads a refusal out of a parsed error body; null when it is some other error. */
export function parseRefusal(body: unknown): PlayLimitRefusal | null {
  const d = (body as { error?: { details?: unknown } } | null)?.error?.details as Partial<PlayLimitRefusal> | undefined;
  if (!d || (d.reason !== "cool_off" && d.reason !== "daily_limit") || typeof d.until !== "number") return null;
  return { reason: d.reason, until: d.until };
}

export function reportPlayRefusal(body: unknown) {
  const r = parseRefusal(body);
  if (r) useRefusal.getState().set(r);
}
