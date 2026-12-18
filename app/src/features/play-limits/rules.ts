// Plain functions the screens share: when does a lock end, is the player locked, how to say a date.
import type { PlayLimitRefusal, PlayLimitsState } from "../../../../packages/shared/src/security";

const DAY = 86_400;

/** The next UTC midnight after `nowSecs`: when a daily limit resets. */
export const nextUtcMidnight = (nowSecs: number) => (Math.floor(nowSecs / DAY) + 1) * DAY;

/** "Wed, 9 Dec, 14:30" in the viewer's own time zone. */
export function formatWhen(secs: number, locale?: string): string {
  return new Date(secs * 1000).toLocaleString(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const hoursLabel = (h: number) => (h === 24 ? "24 hours" : h === 168 ? "7 days" : h === 720 ? "30 days" : `${h} hours`);

/** Why the player cannot buy a ticket right now, from what the server told us; null when they can. */
export function activeLock(
  state: PlayLimitsState | null | undefined,
  refusal: PlayLimitRefusal | null,
  nowSecs: number,
): PlayLimitRefusal | null {
  if (state?.coolOffUntil && state.coolOffUntil > nowSecs) return { reason: "cool_off", until: state.coolOffUntil };
  const cap = state?.limits.dailyTickets;
  if (state && cap != null && state.ticketsToday >= cap) return { reason: "daily_limit", until: nextUtcMidnight(state.now) };
  if (refusal && refusal.until > nowSecs) return refusal;
  return null;
}
