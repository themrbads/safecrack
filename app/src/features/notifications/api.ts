// The notifications API (workers/platform/src/routes/notifications.ts). Same-origin session
// cookie, like sign-in: it works where the Worker serves the app, not from the GitHub Pages copy.
import type { InboxItem, NotificationPref, NotificationSettings, NotifyKind } from "@safecrack/shared";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export type { InboxItem, NotificationPref, NotificationSettings, NotifyKind };

/** An API failure that keeps the status, so screens can tell "signed out" (401) from "down". */
export class NotifyError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Null when this build has no account server (the old round server, GitHub Pages). */
export const notifyBase = () => accountBase(API);

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const base = notifyBase();
  if (!base) throw new NotifyError("Alerts need the Safecrack server", 0);
  const r = await fetch(`${base}${path}`, {
    method,
    credentials: "include",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new NotifyError("Can't reach the server", 0);
  });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new NotifyError(errorText(j, r.status), r.status);
  return j as T;
}

export interface KindInfo {
  kind: NotifyKind;
  section: "social" | "community" | "chat" | "competition" | "game" | "account";
  defaults: { inapp: boolean; push: boolean; email: boolean };
  inappOptional: boolean;
  urgent: boolean;
}

export interface PrefsResponse {
  settings: NotificationSettings;
  overrides: NotificationPref[];
  muted: { type: string; id: string }[];
  newVaultModes: readonly string[];
  kinds: KindInfo[];
  pushAvailable: boolean;
}

export interface InboxPage {
  items: InboxItem[];
  nextCursor: string | null;
}

export const getInbox = (cursor?: string | null) =>
  req<InboxPage>("GET", `/notifications${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
export const getUnread = () => req<{ count: number }>("GET", "/notifications/unread");
export const markRead = (what: { ids: number[] } | { all: true }) => req<{ ok: true; count: number }>("POST", "/notifications/read", what);
export const getPrefs = () => req<PrefsResponse>("GET", "/notifications/prefs");
export const putPrefs = (body: { settings?: Partial<NotificationSettings>; prefs?: NotificationPref[] }) =>
  req<unknown>("PUT", "/notifications/prefs", body);
export const pause = (hours: 24 | 0) => req<{ pausedUntil: number | null }>("POST", "/notifications/pause", { hours });
export const getPushKey = () => req<{ enabled: boolean; publicKey: string | null }>("GET", "/push/key");
export const savePushSubscription = (sub: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
  req<{ ok: true }>("POST", "/push/subscription", { ...sub, userAgent: navigator.userAgent.slice(0, 200) });
export const dropPushSubscription = (endpoint: string) => req<{ ok: true }>("DELETE", "/push/subscription", { endpoint });
