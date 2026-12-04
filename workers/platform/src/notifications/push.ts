// Web Push, queue side: turns one notification into outbox rows (one per device). The sending
// side (encryption, VAPID, retries) is the PushSender in ./sender.ts.
import {
  capExempt,
  DAILY_CAP,
  inQuietHours,
  KIND_SPECS,
  type NotificationSettings,
} from "@safecrack/shared";
import type { Env } from "../lib/env";
import type { ChannelResult, Delivery, DeliveryPrefs } from "./channels";
import { kickSender } from "./sender";
import { opaqueLabel } from "./webpush";

/** At most this many devices per player get each push. */
export const MAX_DEVICES = 5;

/** The tiny JSON the service worker shows. Never holds a wallet or private message text by default. */
export interface PushPayload {
  title: string;
  body: string;
  /** Absolute app path, e.g. /play/vault/12. */
  url: string;
  /** Same tag replaces the older notification on the device (one per group). An HMAC of the
   *  group key, never the key itself: the device can read tags, and a key can hold a wallet. */
  tag: string;
  /** Urgent kinds: the device alerts again even when the tag replaces a shown notification. */
  urgent?: boolean;
}

/** Unix seconds when the current quiet window ends (call only inside quiet hours). */
export function quietEndsAt(s: NotificationSettings, now: number): number {
  const end = s.quietEnd ?? 0;
  const local = (((Math.floor(now / 60) + s.tzOffset) % 1440) + 1440) % 1440;
  const minutes = (end - local + 1440) % 1440 || 1440;
  return (Math.floor(now / 60) + minutes) * 60;
}

/** Why a push is not queued, or null when it should go. Pure, for tests. */
export function pushBlocked(n: Delivery, p: DeliveryPrefs): string | null {
  if (!p.channels.has("push")) return "pref_off";
  if (p.settings.pausedUntil && p.settings.pausedUntil > p.now) return "paused";
  if (n.count > 1 && !n.urgent) return "grouped";
  if (p.settings.digest && KIND_SPECS[n.kind].digest && !n.urgent) return "digest";
  if (p.pushesToday >= DAILY_CAP.push && !capExempt(n.kind)) return "cap";
  return null;
}

export const unixDay = (secs: number) => Math.floor(secs / 86400);

export async function enqueuePush(env: Env, n: Delivery, p: DeliveryPrefs): Promise<ChannelResult> {
  const blocked = pushBlocked(n, p);
  const day = unixDay(p.now);
  if (blocked === "cap") {
    p.calls?.spend();
    await env.DB.prepare(
      `INSERT INTO notification_counters (wallet, day, suppressed) VALUES (?, ?, 1)
       ON CONFLICT (wallet, day) DO UPDATE SET suppressed = suppressed + 1`,
    )
      .bind(n.wallet, day)
      .run();
  }
  if (blocked) return "skipped";
  // No secret, no push: the tag is an HMAC under a key derived from it, and an empty key would
  // make every tag guessable. (The channel checks this too; digests call enqueuePush directly.)
  if (!env.VAPID_PRIVATE_KEY) return "skipped";
  let devices = p.devices;
  if (!devices) {
    p.calls?.spend();
    devices = (
      await env.DB.prepare(
        "SELECT endpoint FROM push_subscriptions WHERE wallet = ? ORDER BY created_at DESC LIMIT ?",
      )
        .bind(n.wallet, MAX_DEVICES)
        .all<{ endpoint: string }>()
    ).results.map((r) => r.endpoint);
  }
  if (!devices.length) return "skipped";
  const nextAt = inQuietHours(p.settings, p.now) ? quietEndsAt(p.settings, p.now) : p.now;
  const payload: PushPayload = {
    title: n.title,
    body: n.body,
    url: `/play${n.url === "/" ? "/" : n.url}`,
    tag: await opaqueLabel(env.VAPID_PRIVATE_KEY, n.groupKey),
    ...(n.urgent ? { urgent: true } : {}),
  };
  const json = JSON.stringify(payload);
  await env.DB.batch([
    ...devices.map((endpoint) =>
      env.DB.prepare(
        `INSERT INTO push_outbox (endpoint, payload, urgent, attempts, next_at, created_at)
         VALUES (?, ?, ?, 0, ?, ?)`,
      ).bind(endpoint, json, n.urgent ? 1 : 0, nextAt, p.now),
    ),
    env.DB.prepare(
      `INSERT INTO notification_counters (wallet, day, pushes) VALUES (?, ?, 1)
       ON CONFLICT (wallet, day) DO UPDATE SET pushes = pushes + 1`,
    ).bind(n.wallet, day),
  ]);
  p.calls?.spend();
  // A fan-out page kicks once for all its pushes (a kick is a subrequest to the DO).
  if (p.kicks) p.kicks.push(nextAt);
  else {
    p.calls?.spend();
    await kickSender(env, nextAt);
  }
  return "sent";
}
