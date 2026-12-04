// Owned by workstream: notifications. Inbox, preferences and Web Push subscriptions.
//   GET    /notifications?cursor            30 grouped rows, newest first
//   GET    /notifications/unread            {count} (to 100)
//   POST   /notifications/read              {ids} | {all: true}
//   GET    /notifications/prefs             settings, switches (with defaults), mutes
//   PUT    /notifications/prefs             {settings?, prefs?}
//   POST   /notifications/pause             {hours: 24 | 0}
//   PUT    /notifications/subjects          {type, id, muted}
//   POST   /notifications/test              staging and dev only: a test row and push to yourself
//   GET    /push/key                        the VAPID public key, and whether push is on
//   POST   /push/subscription, DELETE       register or remove this device
// notify() itself is internal: nothing here creates a notification for someone else.
// Every route is a 404 unless FEATURE_NOTIFICATIONS is exactly "on" (a missing var counts as off;
// notify() still stores rows).
import {
  KIND_SPECS,
  NOTIFY_CHANNELS,
  NOTIFY_KINDS,
  NEW_VAULT_MODES,
  type NotificationPref,
  notificationSettingsSchema,
  prefSchema,
} from "@safecrack/shared";
import { Hono } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import { nowSecs } from "../lib/db";
import type { AppBindings } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit, rateLimit } from "../lib/rate-limit";
import { jsonBody, queryParams } from "../lib/validate";
import { listInbox, MAX_MARK_IDS, markRead, unreadCount } from "../notifications/inbox";
import { deliverNotification, settingsFromRow } from "../notifications/notify";
import { b64urlDecode, isAllowedPushEndpoint } from "../notifications/webpush";

export const notificationRoutes = new Hono<AppBindings>();

// "/notifications/*" also matches "/notifications".
for (const path of ["/notifications/*", "/push/*"]) {
  notificationRoutes.use(path, async (c, next) => {
    if (c.env.FEATURE_NOTIFICATIONS !== "on")
      return errorResponse(c, "not_found", "Route not found");
    await next();
  });
  notificationRoutes.use(path, requireSession);
}

const wallet = (c: { get(k: "wallet"): string | undefined }) => c.get("wallet") as string;
const limit = (w: string, what: string, perMinute: number) =>
  localLimit(`notif:${what}:${w}`, perMinute, 60);

/** Reads: a speed bump per wallet per isolate (the unread poll is the busiest route). Writes use
 *  `writeLimit`, one Durable Object per wallet, so the cap holds across isolates and locations. */
const writeLimit = (
  c: { env: AppBindings["Bindings"] },
  w: string,
  what: string,
  perMinute: number,
) => rateLimit(c.env, `notif:${what}:${w}`, perMinute, 60);

const MAX_DEVICES = 5;
/** Most players and communities one wallet can mute. */
export const MAX_MUTED_SUBJECTS = 200;

// ---- inbox ------------------------------------------------------------------------------------

const ListQuery = z.object({ cursor: z.string().max(30).optional() });
describeRoute({
  method: "get",
  path: "/api/v1/notifications",
  summary: "Your inbox, newest first, 30 per page",
  tags: ["notifications"],
  query: ListQuery,
  auth: true,
});
notificationRoutes.get("/notifications", queryParams(ListQuery), async (c) => {
  const w = wallet(c);
  limit(w, "list", 60);
  const row = await c.env.DB.prepare("SELECT * FROM notification_settings WHERE wallet = ?")
    .bind(w)
    .first();
  const settings = settingsFromRow(row as never);
  return c.json(await listInbox(c.env, w, settings, c.req.valid("query").cursor));
});

describeRoute({
  method: "get",
  path: "/api/v1/notifications/unread",
  summary: "Unread count (stops at 100)",
  tags: ["notifications"],
  auth: true,
});
notificationRoutes.get("/notifications/unread", async (c) => {
  const w = wallet(c);
  limit(w, "unread", 120);
  return c.json({ count: await unreadCount(c.env, w) });
});

const ReadBody = z.union([
  z.object({ ids: z.array(z.number().int().positive()).min(1).max(MAX_MARK_IDS) }),
  z.object({ all: z.literal(true) }),
]);
describeRoute({
  method: "post",
  path: "/api/v1/notifications/read",
  summary: "Mark some rows (ids) or everything (all) read",
  tags: ["notifications"],
  body: ReadBody,
  auth: true,
});
notificationRoutes.post("/notifications/read", jsonBody(ReadBody), async (c) => {
  const w = wallet(c);
  limit(w, "read", 60);
  const ok = await markRead(c.env, w, c.req.valid("json"), nowSecs());
  if (!ok) throw new ApiException("forbidden", "Not available");
  return c.json({ ok: true, count: await unreadCount(c.env, w) });
});

// ---- preferences ------------------------------------------------------------------------------

const PrefsBody = z.object({
  settings: notificationSettingsSchema.partial().optional(),
  prefs: z
    .array(prefSchema)
    .max(NOTIFY_KINDS.length * NOTIFY_CHANNELS.length)
    .optional(),
});

async function loadPrefs(c: { env: AppBindings["Bindings"] }, w: string) {
  const [s, p, m] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT * FROM notification_settings WHERE wallet = ?").bind(w),
    c.env.DB.prepare("SELECT kind, channel, enabled FROM notification_prefs WHERE wallet = ?").bind(
      w,
    ),
    c.env.DB.prepare(
      "SELECT subject_type, subject_id FROM notification_subjects WHERE wallet = ? AND mode = 'mute'",
    ).bind(w),
  ]);
  const overrides = (
    (p?.results ?? []) as { kind: string; channel: string; enabled: number }[]
  ).map((r) => ({ kind: r.kind, channel: r.channel, enabled: !!r.enabled }));
  return {
    settings: settingsFromRow(s?.results[0] as never),
    overrides,
    muted: ((m?.results ?? []) as { subject_type: string; subject_id: string }[]).map((r) => ({
      type: r.subject_type,
      id: r.subject_id,
    })),
  };
}

describeRoute({
  method: "get",
  path: "/api/v1/notifications/prefs",
  summary: "Your notification settings, per-kind overrides and mutes",
  tags: ["notifications"],
  auth: true,
});
notificationRoutes.get("/notifications/prefs", async (c) => {
  const w = wallet(c);
  limit(w, "prefs", 60);
  return c.json({
    ...(await loadPrefs(c, w)),
    newVaultModes: NEW_VAULT_MODES,
    kinds: NOTIFY_KINDS.map((kind) => {
      const s = KIND_SPECS[kind];
      return {
        kind,
        section: s.section,
        defaults: s.defaults,
        inappOptional: !!s.inappOptional,
        urgent: !!s.urgent,
      };
    }),
    pushAvailable: c.env.FEATURE_PUSH === "on" && !!c.env.VAPID_PUBLIC_KEY,
  });
});

describeRoute({
  method: "put",
  path: "/api/v1/notifications/prefs",
  summary: "Change settings (quiet hours, digest, previews, new-vault mode) and per-kind switches",
  tags: ["notifications"],
  body: PrefsBody,
  auth: true,
});
notificationRoutes.put("/notifications/prefs", jsonBody(PrefsBody), async (c) => {
  const w = wallet(c);
  await writeLimit(c, w, "prefs-write", 30);
  const { settings, prefs } = c.req.valid("json");
  const db = c.env.DB;
  const now = nowSecs();
  const stmts: D1PreparedStatement[] = [];
  if (settings) {
    const next = { ...(await loadPrefs(c, w)).settings, ...settings };
    if ((next.quietStart === null) !== (next.quietEnd === null))
      throw new ApiException("bad_request", "Set both quiet hours or neither");
    stmts.push(
      db
        .prepare(
          `INSERT INTO notification_settings
             (wallet, quiet_start, quiet_end, tz_offset, digest, paused_until, show_previews, new_vault, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (wallet) DO UPDATE SET quiet_start = excluded.quiet_start,
             quiet_end = excluded.quiet_end, tz_offset = excluded.tz_offset, digest = excluded.digest,
             paused_until = excluded.paused_until, show_previews = excluded.show_previews,
             new_vault = excluded.new_vault, updated_at = excluded.updated_at`,
        )
        .bind(
          w,
          next.quietStart,
          next.quietEnd,
          next.tzOffset,
          next.digest ? 1 : 0,
          next.pausedUntil,
          next.showPreviews ? 1 : 0,
          next.newVault,
          now,
        ),
    );
  }
  for (const p of prefs ?? []) stmts.push(prefStatement(db, w, p));
  if (stmts.length) await db.batch(stmts);
  return c.json(await loadPrefs(c, w));
});

/** An override equal to the kind's default is removed, so the table only holds real choices. */
function prefStatement(db: D1Database, w: string, p: NotificationPref) {
  if (p.channel === "inapp" && !KIND_SPECS[p.kind].inappOptional && !p.enabled)
    throw new ApiException("bad_request", "That in-app alert can't be turned off");
  return KIND_SPECS[p.kind].defaults[p.channel] === p.enabled
    ? db
        .prepare("DELETE FROM notification_prefs WHERE wallet = ? AND kind = ? AND channel = ?")
        .bind(w, p.kind, p.channel)
    : db
        .prepare(
          `INSERT INTO notification_prefs (wallet, kind, channel, enabled) VALUES (?, ?, ?, ?)
           ON CONFLICT (wallet, kind, channel) DO UPDATE SET enabled = excluded.enabled`,
        )
        .bind(w, p.kind, p.channel, p.enabled ? 1 : 0);
}

const PauseBody = z.object({ hours: z.union([z.literal(24), z.literal(0)]) });
describeRoute({
  method: "post",
  path: "/api/v1/notifications/pause",
  summary: "Pause every push for 24 hours (hours: 24) or resume (hours: 0)",
  tags: ["notifications"],
  body: PauseBody,
  auth: true,
});
notificationRoutes.post("/notifications/pause", jsonBody(PauseBody), async (c) => {
  const w = wallet(c);
  await writeLimit(c, w, "prefs-write", 30);
  const now = nowSecs();
  const until = c.req.valid("json").hours ? now + 24 * 3600 : null;
  await c.env.DB.prepare(
    `INSERT INTO notification_settings (wallet, paused_until, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (wallet) DO UPDATE SET paused_until = excluded.paused_until, updated_at = excluded.updated_at`,
  )
    .bind(w, until, now)
    .run();
  return c.json({ pausedUntil: until });
});

const SubjectBody = z.object({
  type: z.enum(["player", "community"]),
  id: z.string().min(1).max(64),
  muted: z.boolean(),
});
describeRoute({
  method: "put",
  path: "/api/v1/notifications/subjects",
  summary: "Mute or unmute notifications from one player or community",
  tags: ["notifications"],
  body: SubjectBody,
  auth: true,
});
notificationRoutes.put("/notifications/subjects", jsonBody(SubjectBody), async (c) => {
  const w = wallet(c);
  await writeLimit(c, w, "prefs-write", 30);
  const b = c.req.valid("json");
  if (b.muted) {
    const held = await c.env.DB.prepare(
      `SELECT COUNT(*) AS n,
         SUM(subject_type = ? AND subject_id = ?) AS same
       FROM notification_subjects WHERE wallet = ? AND mode = 'mute'`,
    )
      .bind(b.type, b.id, w)
      .first<{ n: number; same: number | null }>();
    if (!held?.same && (held?.n ?? 0) >= MAX_MUTED_SUBJECTS)
      throw new ApiException("bad_request", "You've muted as many as you can. Unmute some first.");
  }
  await (b.muted
    ? c.env.DB.prepare(
        `INSERT OR REPLACE INTO notification_subjects (wallet, subject_type, subject_id, mode, created_at)
         VALUES (?, ?, ?, 'mute', ?)`,
      ).bind(w, b.type, b.id, nowSecs())
    : c.env.DB.prepare(
        "DELETE FROM notification_subjects WHERE wallet = ? AND subject_type = ? AND subject_id = ? AND mode = 'mute'",
      ).bind(w, b.type, b.id)
  ).run();
  return c.json({ ok: true });
});

describeRoute({
  method: "post",
  path: "/api/v1/notifications/test",
  summary: "Staging and local only: send yourself a test notification",
  tags: ["notifications"],
  auth: true,
});
notificationRoutes.post("/notifications/test", async (c) => {
  // Only where the environment is named: a missing or odd ENVIRONMENT must not open it.
  if (c.env.ENVIRONMENT !== "staging" && c.env.ENVIRONMENT !== "development")
    return errorResponse(c, "not_found", "Route not found");
  const w = wallet(c);
  await writeLimit(c, w, "test", 10);
  await deliverNotification(c.env, {
    kind: "system",
    to: w,
    dedupeKey: `test:${crypto.randomUUID()}`,
    data: { title: "Test alert", text: "Push is working on this device", url: "/notifications" },
  });
  return c.json({ ok: true });
});

// ---- web push ---------------------------------------------------------------------------------

describeRoute({
  method: "get",
  path: "/api/v1/push/key",
  summary: "The public VAPID key the browser subscribes with",
  tags: ["notifications"],
  auth: true,
});
notificationRoutes.get("/push/key", (c) => {
  const on = c.env.FEATURE_PUSH === "on" && !!c.env.VAPID_PUBLIC_KEY;
  return c.json({ enabled: on, publicKey: on ? c.env.VAPID_PUBLIC_KEY : null });
});

const SubscriptionBody = z.object({
  endpoint: z
    .url({ protocol: /^https$/ })
    .max(600)
    .refine(isAllowedPushEndpoint, "That isn't a push service we send to"),
  keys: z.object({ p256dh: z.string().max(100), auth: z.string().max(40) }),
  userAgent: z.string().max(200).optional(),
});
describeRoute({
  method: "post",
  path: "/api/v1/push/subscription",
  summary: "Register this device for push alerts",
  tags: ["notifications"],
  body: SubscriptionBody,
  auth: true,
});
notificationRoutes.post("/push/subscription", jsonBody(SubscriptionBody), async (c) => {
  const w = wallet(c);
  await writeLimit(c, w, "push-write", 20);
  if (c.env.FEATURE_PUSH !== "on") throw new ApiException("not_found", "Push is not on yet");
  const { endpoint, keys, userAgent } = c.req.valid("json");
  try {
    if (b64urlDecode(keys.p256dh).length !== 65 || b64urlDecode(keys.auth).length !== 16)
      throw new Error("bad key size");
  } catch {
    throw new ApiException("bad_request", "Bad push keys");
  }
  const now = nowSecs();
  // Keep the newest MAX_DEVICES: drop older ones when a new one arrives.
  await c.env.DB.batch([
    // The device changed hands (signed out, another wallet signed in): the old wallet's queued
    // pushes for this endpoint must not reach the new owner.
    c.env.DB.prepare(
      `DELETE FROM push_outbox WHERE endpoint = ? AND endpoint IN (
         SELECT endpoint FROM push_subscriptions WHERE endpoint = ? AND wallet != ?)`,
    ).bind(endpoint, endpoint, w),
    c.env.DB.prepare(
      `INSERT INTO push_subscriptions (endpoint, wallet, p256dh, auth, user_agent, created_at, fail_count)
       VALUES (?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT (endpoint) DO UPDATE SET wallet = excluded.wallet, p256dh = excluded.p256dh,
         auth = excluded.auth, user_agent = excluded.user_agent, fail_count = 0`,
    ).bind(endpoint, w, keys.p256dh, keys.auth, userAgent ?? null, now),
    c.env.DB.prepare(
      `DELETE FROM push_subscriptions WHERE wallet = ? AND endpoint NOT IN (
         SELECT endpoint FROM push_subscriptions WHERE wallet = ? ORDER BY created_at DESC LIMIT ?)`,
    ).bind(w, w, MAX_DEVICES),
  ]);
  return c.json({ ok: true });
});

const UnsubscribeBody = z.object({ endpoint: z.url().max(600) });
describeRoute({
  method: "delete",
  path: "/api/v1/push/subscription",
  summary: "Remove this device (also call it before signing out)",
  tags: ["notifications"],
  body: UnsubscribeBody,
  auth: true,
});
notificationRoutes.delete("/push/subscription", jsonBody(UnsubscribeBody), async (c) => {
  const w = wallet(c);
  await writeLimit(c, w, "push-write", 20);
  const { endpoint } = c.req.valid("json");
  await c.env.DB.batch([
    c.env.DB.prepare(
      "DELETE FROM push_outbox WHERE endpoint = ? AND endpoint IN (SELECT endpoint FROM push_subscriptions WHERE wallet = ?)",
    ).bind(endpoint, w),
    c.env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND wallet = ?").bind(
      endpoint,
      w,
    ),
  ]);
  return c.json({ ok: true });
});
