// Product analytics, feature flags and error capture through PostHog (free tier).
// Without VITE_POSTHOG_KEY, or when the browser says Do Not Track, nothing loads and every
// call here is a no-op. PostHog is loaded on demand so the landing page and the first paint
// of the app don't carry it. The event list and what each one measures:
// docs/research/analytics-events.md.

import { allowedProps, ANALYTICS_EVENT_PROPS } from "@safecrack/shared";
import type { PostHog } from "posthog-js";

export const EVENTS = [
  "landing_viewed",
  "practice_started",
  "practice_completed",
  "wallet_connected",
  "faucet_claimed",
  "ticket_built",
  "ticket_submitted",
  "ticket_confirmed",
  "ticket_failed",
  "ticket_tailed",
  "reveal_viewed",
  "share_clicked",
  "install_prompted",
  "installed",
  "insights_viewed",
  "insights_searched",
  "round_viewed",
  "export_clicked",
  "quest_claimed",
  // Wave 5 (analytics-data): buckets and counts only, see ANALYTICS_EVENT_PROPS.
  "community_joined",
  "community_post_created",
  "tournament_joined",
  "assistant_asked",
  "ai_answer_rated",
  "assistant_question",
  "assistant_answer",
  // Call prices (ADR 0038): side, amount bucket, vault and call index only.
  "call_trade",
  "call_claim",
] as const;
export type EventName = (typeof EVENTS)[number];
export type Props = Record<string, string | number | boolean | null | undefined>;

type Call = (ph: PostHog) => void;
let ph: PostHog | null = null;
let queue: Call[] = [];
let started = false;
const flagListeners = new Set<() => void>();

/** Do Not Track or Global Privacy Control: the player asked not to be tracked. */
export function doNotTrack(nav: Navigator = navigator): boolean {
  const n = nav as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
  const w = typeof window === "undefined" ? undefined : (window as Window & { doNotTrack?: string });
  return (
    n.doNotTrack === "1" || n.doNotTrack === "yes" || n.msDoNotTrack === "1" || w?.doNotTrack === "1" || n.globalPrivacyControl === true
  );
}

export const enabled = () => !!import.meta.env.VITE_POSTHOG_KEY && !doNotTrack();

/** Load PostHog once, then send whatever was tracked before it arrived. */
export async function initAnalytics() {
  if (started || !enabled()) return;
  started = true;
  try {
    const { default: posthog } = await import("posthog-js");
    posthog.init(import.meta.env.VITE_POSTHOG_KEY, {
      api_host: import.meta.env.VITE_POSTHOG_HOST || "https://us.i.posthog.com",
      defaults: "2025-11-30",
      person_profiles: "identified_only",
      respect_dnt: true,
      autocapture: false,
      capture_pageview: "history_change",
      capture_exceptions: true,
      session_recording: { maskAllInputs: true, maskTextSelector: ".mono, [data-addr]", blockSelector: "[data-addr-link]" },
    });
    posthog.onFeatureFlags(() => flagListeners.forEach((fn) => fn()));
    ph = posthog;
    const pending = queue;
    queue = [];
    pending.forEach((fn) => fn(posthog));
  } catch {
    /* blocked by an ad blocker or offline: analytics stay off */
  }
}

function run(fn: Call) {
  if (!enabled()) return;
  if (ph) fn(ph);
  else if (queue.length < 100) queue.push(fn);
}

/** The newer events send only the properties listed in ANALYTICS_EVENT_PROPS; the rest is dropped. */
const isListed = (event: string): event is keyof typeof ANALYTICS_EVENT_PROPS => event in ANALYTICS_EVENT_PROPS;
export const trackProps = (event: EventName, props?: Props): Props | undefined => (isListed(event) ? allowedProps(event, props) : props);

export const track = (event: EventName, props?: Props) => run((p) => p.capture(event, trackProps(event, props)));
export const identify = (address: string, props?: Props) => run((p) => p.identify(address, props));
export const captureError = (err: unknown, props?: Props) => run((p) => p.captureException(err, props));

// ---------- feature flags ----------
// Flags come from PostHog. A link with ?flags=a,b (or ?flags=-a to turn one off) overrides
// them in this browser, so a flag can be tried before it is rolled out.
const FLAGS_KEY = "safecrack.flags.v1";

function localFlags(): Record<string, boolean> {
  let saved: Record<string, boolean> = {};
  try {
    saved = JSON.parse(localStorage.getItem(FLAGS_KEY) ?? "{}");
  } catch {
    /* storage blocked */
  }
  const link = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("flags");
  if (link === null) return saved;
  for (const f of link.split(",").filter(Boolean)) {
    if (f.startsWith("-")) saved[f.slice(1)] = false;
    else saved[f] = true;
  }
  try {
    localStorage.setItem(FLAGS_KEY, JSON.stringify(saved));
  } catch {
    /* ignore */
  }
  return saved;
}
let overrides = localFlags();

/** Flags a build turns on for everyone: VITE_DEFAULT_FLAGS="turnstile,other" (production sets turnstile). */
export function buildFlags(list: string | undefined): Set<string> {
  return new Set(
    (list ?? "")
      .split(",")
      .map((f) => f.trim())
      .filter(Boolean),
  );
}

/** Is the flag on? Local override first, then the build's own flags, then PostHog, else off. */
export function isFlagOn(name: string): boolean {
  if (name in overrides) return !!overrides[name];
  if (buildFlags(import.meta.env.VITE_DEFAULT_FLAGS).has(name)) return true;
  return ph?.isFeatureEnabled(name) ?? false;
}

export function subscribeFlags(fn: () => void) {
  flagListeners.add(fn);
  return () => {
    flagListeners.delete(fn);
  };
}

/** For tests: replace the local overrides. */
export function setFlagOverrides(next: Record<string, boolean>) {
  overrides = next;
  flagListeners.forEach((fn) => fn());
}
