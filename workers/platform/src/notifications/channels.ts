// Delivery channels (ADR 0014). `notify()` writes the inbox row, then offers the notification to
// every channel here. Adding a channel (email, later) is one file plus one line in `channels`.
import type { NotificationSettings, NotifyChannelId, NotifyKind } from "@safecrack/shared";
import type { Env } from "../lib/env";
import type { CallBudget } from "./budget";
import { enqueuePush } from "./push";

/** A notification ready to leave: text already rendered, no wallets in it. */
export interface Delivery {
  /** Inbox row id (null when the player turned the in-app row off for this kind). */
  id: number | null;
  wallet: string;
  kind: NotifyKind;
  groupKey: string;
  /** Events collapsed into the row so far (1 = first of its group). */
  count: number;
  title: string;
  body: string;
  url: string;
  urgent: boolean;
}

/** What the recipient allows right now, worked out once by `notify()`. */
export interface DeliveryPrefs {
  settings: NotificationSettings;
  /** Channels switched on for this kind (preferences + defaults). */
  channels: ReadonlySet<NotifyChannelId>;
  /** Pushes already queued today (daily cap). */
  pushesToday: number;
  /** Unix seconds. */
  now: number;
  /** The wallet's push endpoints, if the caller already read them (saves a query). */
  devices?: readonly string[];
  /** Fan-out only: collect the push times here and kick the sender once per page. */
  kicks?: number[];
  /** Fan-out only: counts the subrequests spent, so a page can stay inside its budget. */
  calls?: CallBudget;
}

export type ChannelResult = "sent" | "skipped" | "retry" | "gone";

export interface NotifyChannel {
  id: NotifyChannelId;
  enabled(env: Env): boolean;
  deliver(env: Env, n: Delivery, prefs: DeliveryPrefs): Promise<ChannelResult>;
}

/** The inbox row is written by notify() itself (it needs the row id first); nothing else to do. */
export const inappChannel: NotifyChannel = {
  id: "inapp",
  enabled: () => true,
  deliver: async (_env, n) => (n.id === null ? "skipped" : "sent"),
};

/** Web Push: queues one outbox row per subscription; the PushSender sends them (src/notifications/push.ts). */
export const pushChannel: NotifyChannel = {
  id: "push",
  enabled: (env) =>
    env.FEATURE_NOTIFICATIONS === "on" &&
    env.FEATURE_PUSH === "on" &&
    !!env.VAPID_PUBLIC_KEY &&
    !!env.VAPID_PRIVATE_KEY &&
    !!env.VAPID_SUBJECT,
  deliver: (env, n, prefs) => enqueuePush(env, n, prefs),
};

/**
 * Email needs a sending domain we own, which costs money (docs/roadmap/HUMAN-NEEDED.md). The
 * player's choice is stored already; this stub skips until a provider file replaces it.
 */
export const emailChannel: NotifyChannel = {
  id: "email",
  enabled: () => false,
  deliver: async () => "skipped", // reason: no_domain
};

export const channels: NotifyChannel[] = [inappChannel, pushChannel, emailChannel];
