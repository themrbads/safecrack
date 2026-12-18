// Pure helpers for the widget: the countdown, the poll schedule and colour contrast.
// Kept apart from the DOM code so they can be tested without a browser.

/** Seconds as m:ss, or h:mm:ss from an hour up. Never negative. */
export function clock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Server time right now, from the last answer's `now` and the visitor's own clock at that moment. */
export const serverNow = (skewMs: number, clientMs: number): number => Math.floor((clientMs + skewMs) / 1000);

/** What the vault is, given the clock: the data can be a few seconds old, the countdown cannot. */
export function liveState(
  state: "open" | "locked" | "settled" | "void",
  lockTs: number,
  now: number,
): "open" | "locked" | "settled" | "void" {
  return state === "open" && now >= lockTs ? "locked" : state;
}

/** Normal poll gap. */
export const POLL_MS = 10_000;
/** A run of failures backs off to this at most. */
export const MAX_BACKOFF_MS = 60_000;
/** No click, key or touch in the frame for this long: stop polling until the visitor comes back. */
export const IDLE_MS = 10 * 60_000;

/** Gap before the next poll: normal, backing off after failures, or the server's Retry-After. */
export function nextDelay(failures: number, retryAfterSecs?: number): number {
  if (retryAfterSecs && retryAfterSecs > 0) {
    return Math.min(MAX_BACKOFF_MS, Math.max(POLL_MS, retryAfterSecs * 1000));
  }
  if (failures <= 0) return POLL_MS;
  return Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** Math.min(failures, 3));
}

/** Black or white text for a "#rrggbb" fill, whichever reads better (WCAG relative luminance). */
export function onAccent(hex: string): "#000000" | "#ffffff" {
  const ch = (i: number) => {
    const c = Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * ch(0) + 0.7152 * ch(1) + 0.0722 * ch(2);
  // Contrast with white is 1.05 / (lum + 0.05); with black it is (lum + 0.05) / 0.05.
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.05 ? "#ffffff" : "#000000";
}

export const money = (n: number, lang: string): string => n.toLocaleString(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A rough span for long waits: "2d 3h", "5h 10m", "12m". */
export function rough(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${Math.max(1, m)}m`;
}
