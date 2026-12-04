// notify(): the one call every feature uses to tell a player something (contract:
// docs/roadmap/briefs/wave3-contracts.md section 2; kinds in packages/shared/src/notifications.ts).
//
//   ctx.waitUntil(notify(env, { kind: "reply", to, actor, ref: { type: "post", id },
//                               dedupeKey: `reply:${replyId}`, data: { title, url } }));
//
// Pipeline: validate → drop self → blocks → mutes → preferences → daily cap → dedupe + group
// (one D1 batch) → channels. It never throws: a failure is logged and the caller carries on.
import {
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
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { channels, type Delivery, type DeliveryPrefs } from "./channels";
import { unixDay } from "./push";
import { blockedSet } from "../safety";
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

/** Same as notify(), returning what happened (tests and jobs use it). Never throws. */
export async function deliverNotification(
  env: Env,
  input: NotifyInput,
  now = nowSecs(),
): Promise<NotifyOutcome> {
  try {
    return await run(env, input, now);
  } catch (err) {
    log("error", "notify.failed", { kind: (input as { kind?: string })?.kind, err: String(err) });
    return "error";
  }
}

async function run(env: Env, input: NotifyInput, now: number): Promise<NotifyOutcome> {
  const parsed = notifyInputSchema.safeParse(input);
  if (!parsed.success) {
    log("warn", "notify.invalid", { kind: (input as { kind?: string })?.kind });
    return "invalid";
  }
  const n = parsed.data;
  if (n.actor && n.actor === n.to) return "self";
  if (n.actor && (await blockedSet(env, n.to)).has(n.actor)) return "blocked";

  const community = typeof n.data?.communityId === "string" ? n.data.communityId : null;
  const dayStart = unixDay(now) * 86400;
  const db = env.DB;
  const [seenRes, settingsRes, prefsRes, muteRes, countRes, counterRes] = await db.batch([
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
  ]);
  if (seenRes?.results.length) return "duplicate";
  if (muteRes?.results.length) return "muted";

  const settings = settingsFromRow(settingsRes?.results[0] as SettingsRow | undefined);
  const overrides = (
    (prefsRes?.results ?? []) as { channel: NotifyChannelId; enabled: number }[]
  ).map((r): NotificationPref => ({ kind: n.kind, channel: r.channel, enabled: !!r.enabled }));
  const allowed = new Set(NOTIFY_CHANNELS.filter((ch) => prefEnabled(overrides, n.kind, ch)));
  if (!allowed.size) return "disabled";

  const inapp = allowed.has("inapp");
  const todayRows = (countRes?.results[0] as { n: number } | undefined)?.n ?? 0;
  if (inapp && todayRows >= DAILY_CAP.inapp) {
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
  const [keyRes, rowRes] = await db.batch(stmts);
  if (!keyRes?.meta.changes) return "duplicate";
  const row = (rowRes?.results[0] as { id: number; count: number } | undefined) ?? null;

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
