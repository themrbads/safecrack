// notify(): the one call every feature uses to tell a player something (contract:
// docs/roadmap/briefs/wave3-contracts.md section 2; kinds in packages/shared/src/notifications.ts).
//
//   ctx.waitUntil(notify(env, { kind: "reply", to, actor, ref: { type: "post", id },
//                               dedupeKey: `reply:${replyId}`, data: { title, url } }));
//
// Pipeline: validate → drop self → blocks → mutes → preferences → daily cap → dedupe + group
// (one D1 batch) → channels. It never throws: a failure is logged and the caller carries on.
import {
  actorDailyCap,
  capExempt,
  DAILY_CAP,
  DEFAULT_SETTINGS,
  groupKeyFor,
  KIND_SPECS,
  NOTIFY_CHANNELS,
  type NewVaultMode,
  type NotificationPref,
  type NotificationSettings,
  type NotifyChannelId,
  type NotifyInput,
  notifyInputSchema,
  prefEnabled,
  renderNotification,
} from "@safecrack/shared";
import { nowSecs } from "../lib/db";
import { isSubrequestLimit } from "../lib/cron-budget";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import type { CallBudget } from "./budget";
import { channels, type Delivery, type DeliveryPrefs } from "./channels";
import { blockedSet } from "../safety";
import { MAX_DEVICES, unixDay } from "./push";
import { actorNames } from "./shims";

export type NotifyOutcome =
  | "stored" // new inbox row
  | "grouped" // folded into an unread row with the same group key
  | "pushed_only" // in-app off for this kind, other channels got it
  | "duplicate"
  | "self"
  | "blocked"
  | "muted"
  | "disabled"
  | "capped"
  | "invalid"
  // A limit or network hiccup (too many subrequests, D1 busy): nothing was lost, try again later.
  | "transient"
  | "error";

export interface SettingsRow {
  quiet_start: number | null;
  quiet_end: number | null;
  tz_offset: number;
  digest: number;
  paused_until: number | null;
  show_previews: number;
  new_vault: string;
}

export function settingsFromRow(r: SettingsRow | undefined | null): NotificationSettings {
  if (!r) return { ...DEFAULT_SETTINGS };
  return {
    quietStart: r.quiet_start,
    quietEnd: r.quiet_end,
    tzOffset: r.tz_offset,
    digest: !!r.digest,
    pausedUntil: r.paused_until,
    showPreviews: !!r.show_previews,
    newVault: r.new_vault as NewVaultMode,
  };
}

/** Fire-and-forget form for callers (wrap in ctx.waitUntil). Never throws. */
export async function notify(env: Env, input: NotifyInput): Promise<void> {
  await deliverNotification(env, input);
}

/** Fan-out jobs pass these: spend subrequests from a budget, and collect push times so the
 *  sender is woken once per page instead of once per push. */
export interface DeliverOpts {
  calls?: CallBudget;
  kicks?: number[];
}

/** Same as notify(), returning what happened (tests and jobs use it). Never throws. */
export async function deliverNotification(
  env: Env,
  input: NotifyInput,
  now = nowSecs(),
  opts: DeliverOpts = {},
): Promise<NotifyOutcome> {
  try {
    return await run(env, input, now, opts);
  } catch (err) {
    const transient = isTransientError(err);
    log(transient ? "warn" : "error", "notify.failed", {
      kind: (input as { kind?: string })?.kind,
      transient,
      err: String(err),
    });
    return transient ? "transient" : "error";
  }
}

/**
 * Errors that say "not now" rather than "this notification is bad": the Worker's subrequest
 * limit (the 50 are shared with other jobs, so our own 15 can't promise it), D1 or network
 * trouble, timeouts. Fan-out retries these without counting an attempt.
 */
export function isTransientError(err: unknown): boolean {
  return (
    isSubrequestLimit(err) ||
    /too many subrequests|subrequest|network connection lost|network error|timed? ?out|timeout|overloaded|temporarily|try again|reset|ECONN|D1_ERROR: .*(busy|locked)|exceeded/i.test(
      String(err),
    )
  );
}

async function run(
  env: Env,
  input: NotifyInput,
  now: number,
  opts: DeliverOpts,
): Promise<NotifyOutcome> {
  const parsed = notifyInputSchema.safeParse(input);
  if (!parsed.success) {
    log("warn", "notify.invalid", { kind: (input as { kind?: string })?.kind });
    return "invalid";
  }
  const n = parsed.data;
  if (n.actor && n.actor === n.to) return "self";
  if (n.actor) {
    opts.calls?.spend();
    if ((await blockedSet(env, n.to)).has(n.actor)) return "blocked";
  }

  const community = typeof n.data?.communityId === "string" ? n.data.communityId : null;
  const dayStart = unixDay(now) * 86400;
  const db = env.DB;
  opts.calls?.spend();
  const [seenRes, settingsRes, prefsRes, muteRes, countRes, counterRes, actorRes, deviceRes] =
    await db.batch([
      // Seen keys first, so a repeat call while capped doesn't count as suppressed.
      db
        .prepare("SELECT 1 AS s FROM notification_keys WHERE wallet = ? AND dedupe_key = ?")
        .bind(n.to, n.dedupeKey),
      db.prepare("SELECT * FROM notification_settings WHERE wallet = ?").bind(n.to),
      db
        .prepare("SELECT channel, enabled FROM notification_prefs WHERE wallet = ? AND kind = ?")
        .bind(n.to, n.kind),
      db
        .prepare(
          // Player mutes live in social-graph's `mutes` (scope 'all' covers notifications);
          // community mutes in notification_subjects.
          `SELECT 1 AS m FROM mutes WHERE muter = ?1 AND muted = ?2 AND scope = 'all'
         UNION ALL
         SELECT 1 FROM notification_subjects WHERE wallet = ?1 AND mode = 'mute'
           AND ((subject_type = 'player' AND subject_id = ?2) OR (subject_type = 'community' AND subject_id = ?3))
         LIMIT 1`,
        )
        .bind(n.to, n.actor ?? "", community ?? ""),
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM (SELECT 1 FROM notifications
         WHERE wallet = ? AND updated_at >= ? LIMIT ?)`,
        )
        .bind(n.to, dayStart, DAILY_CAP.inapp),
      db
        .prepare("SELECT pushes FROM notification_counters WHERE wallet = ? AND day = ?")
        .bind(n.to, unixDay(now)),
      // What this one actor already sent this recipient today (a spammer can't fill the inbox).
      db
        .prepare(
          `SELECT COALESCE(SUM(count), 0) AS n FROM notifications
         WHERE wallet = ? AND updated_at >= ? AND actor = ?`,
        )
        .bind(n.to, dayStart, n.actor ?? ""),
      // Read here so a push needs no query of its own.
      db
        .prepare(
          "SELECT endpoint FROM push_subscriptions WHERE wallet = ? ORDER BY created_at DESC LIMIT ?",
        )
        .bind(n.to, MAX_DEVICES),
    ]);
  if (seenRes?.results.length) return "duplicate";
  if (muteRes?.results.length) return "muted";

  const settings = settingsFromRow(settingsRes?.results[0] as SettingsRow | undefined);
  const overrides = (
    (prefsRes?.results ?? []) as { channel: NotifyChannelId; enabled: number }[]
  ).map((r): NotificationPref => ({ kind: n.kind, channel: r.channel, enabled: !!r.enabled }));
  const allowed = new Set(NOTIFY_CHANNELS.filter((ch) => prefEnabled(overrides, n.kind, ch)));
  if (!allowed.size) return "disabled";

  // Account and safety notices and direct messages are never counted out by the daily caps,
  // or a flood of low-value alerts could hide a moderation notice (ADR 0014).
  const exempt = capExempt(n.kind);
  const inapp = allowed.has("inapp");
  const todayRows = (countRes?.results[0] as { n: number } | undefined)?.n ?? 0;
  const fromActor = (actorRes?.results[0] as { n: number } | undefined)?.n ?? 0;
  const overDaily = !exempt && todayRows >= DAILY_CAP.inapp;
  // One actor's share: 10 a day, 60 for direct messages; account notices have no actor to limit.
  const overActor =
    !!n.actor && KIND_SPECS[n.kind].section !== "account" && fromActor >= actorDailyCap(n.kind);
  if (inapp && (overDaily || overActor)) {
    opts.calls?.spend();
    await db
      .prepare(
        `INSERT INTO notification_counters (wallet, day, suppressed) VALUES (?, ?, 1)
         ON CONFLICT (wallet, day) DO UPDATE SET suppressed = suppressed + 1`,
      )
      .bind(n.to, unixDay(now))
      .run();
    return "capped";
  }

  // Dedupe and group in one transaction: the row is written only if the key was new
  // (changes() is the key insert's row count).
  const groupKey = groupKeyFor(n);
  const keyInsert = db
    .prepare(
      "INSERT OR IGNORE INTO notification_keys (wallet, dedupe_key, created_at) VALUES (?, ?, ?)",
    )
    .bind(n.to, n.dedupeKey, now);
  const stmts = [keyInsert];
  if (inapp) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO notifications
             (wallet, kind, group_key, actor, ref_type, ref_id, data, count, created_at, updated_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8, ?8 WHERE changes() = 1
           ON CONFLICT (wallet, group_key) WHERE read_at IS NULL DO UPDATE SET
             count = count + 1, actor = excluded.actor, data = excluded.data,
             updated_at = excluded.updated_at
           RETURNING id, count`,
        )
        .bind(
          n.to,
          n.kind,
          groupKey,
          n.actor ?? null,
          n.ref?.type ?? null,
          n.ref?.id ?? null,
          n.data ? JSON.stringify(n.data) : null,
          now,
        ),
    );
  }
  opts.calls?.spend();
  const [keyRes, rowRes] = await db.batch(stmts);
  if (!keyRes?.meta.changes) return "duplicate";
  const row = (rowRes?.results[0] as { id: number; count: number } | undefined) ?? null;

  if (n.actor) opts.calls?.spend();
  const actor = n.actor
    ? ((await actorNames(env, [n.actor])).get(n.actor) ?? "A player")
    : "Safecrack";
  const text = renderNotification(n.kind, {
    actor,
    count: row?.count ?? 1,
    data: n.data ?? {},
    ref: n.ref ?? null,
    showPreviews: settings.showPreviews,
  });
  const delivery: Delivery = {
    id: row?.id ?? null,
    wallet: n.to,
    kind: n.kind,
    groupKey,
    count: row?.count ?? 1,
    ...text,
    urgent: !!KIND_SPECS[n.kind].urgent,
  };
  const prefs: DeliveryPrefs = {
    settings,
    channels: allowed,
    pushesToday: (counterRes?.results[0] as { pushes: number } | undefined)?.pushes ?? 0,
    now,
    devices: ((deviceRes?.results ?? []) as { endpoint: string }[]).map((r) => r.endpoint),
    kicks: opts.kicks,
    calls: opts.calls,
  };
  for (const ch of channels) {
    if (ch.id === "inapp" || !allowed.has(ch.id)) continue;
    try {
      if (ch.enabled(env)) await ch.deliver(env, delivery, prefs);
    } catch (err) {
      log("warn", "notify.channel_failed", { channel: ch.id, kind: n.kind, err: String(err) });
    }
  }
  if (!row) return "pushed_only";
  return row.count > 1 ? "grouped" : "stored";
}
