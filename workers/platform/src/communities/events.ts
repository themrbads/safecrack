// Owned by workstream: communities. Community events (F5.3.22, F5.6), RSVPs, the 15-minute
// reminder, and announcements with their paged fan-out. Nothing here moves money: sponsor fields
// are a label and a link, campaigns are counters, tournaments come from Wave 4.
import {
  type CommunityEvent,
  type CreateEvent,
  EVENT_LIMITS,
  type EventKind,
} from "@safecrack/shared/communities";
import type { ProfileCard } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import {
  deliverNotification,
  ensureRoom,
  getProfileCards,
  postSystemMessage,
  roomIdFor,
} from "./deps";
import { eventRoomRef } from "./policy";
import { setState } from "./stats";
import { type CommunityRow, notAvailable } from "./store";

interface EventRow {
  id: number;
  community_id: string;
  kind: EventKind;
  title: string;
  description: string;
  starts_at: number;
  ends_at: number;
  host: string;
  sponsor_label: string | null;
  sponsor_url: string | null;
  vault_ref: string | null;
  tournament_id: string | null;
  pinned: number;
  room_id: string | null;
  rsvp_count: number;
  status: "scheduled" | "cancelled";
  rsvped?: number | null;
}

const EVENT_COLS = `e.id, e.community_id, e.kind, e.title, e.description, e.starts_at, e.ends_at,
  e.host, e.sponsor_label, e.sponsor_url, e.vault_ref, e.tournament_id, e.pinned, e.room_id,
  e.rsvp_count, e.status`;

function toEvent(r: EventRow, host: ProfileCard): CommunityEvent {
  return {
    id: r.id,
    communityId: r.community_id,
    kind: r.kind,
    title: r.title,
    description: r.description,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    host,
    sponsorLabel: r.sponsor_label,
    sponsorUrl: r.sponsor_url,
    vaultRef: r.vault_ref,
    tournamentId: r.tournament_id,
    pinned: r.pinned === 1,
    roomId: r.room_id,
    rsvpCount: r.rsvp_count,
    status: r.status,
    ...(r.rsvped === undefined ? {} : { rsvped: r.rsvped === 1 }),
  };
}

/** Events with host cards (a hidden host wallet never leaves the Worker). */
async function withHosts(
  env: Pick<Env, "DB">,
  rows: EventRow[],
  viewer: string | null,
): Promise<CommunityEvent[]> {
  const cards = await getProfileCards(
    env,
    rows.map((r) => r.host),
    viewer ?? undefined,
  );
  return rows.map((r) => toEvent(r, cards.get(r.host) as ProfileCard));
}

export async function createEvent(
  env: Env,
  c: CommunityRow,
  wallet: string,
  body: CreateEvent,
  now: number,
): Promise<CommunityEvent> {
  if (body.startsAt < now - 300)
    throw new ApiException("bad_request", "Pick a start time in the future.");
  if (body.startsAt > now + EVENT_LIMITS.maxLeadSecs) {
    throw new ApiException("bad_request", "Events can be scheduled up to 90 days ahead.");
  }
  let tournamentId: string | null = null;
  if (body.kind === "tournament") {
    // Tournaments (Wave 4): a draft tournament for the community's members; off with the flag.
    if (env.FEATURE_TOURNAMENTS !== "on") {
      throw new ApiException("bad_request", "Community tournaments aren't open yet.");
    }
    const { createCommunityTournament } = await import("../tournaments/community");
    tournamentId = await createCommunityTournament(env, c.id, wallet, body, now);
  }
  const row = await env.DB.prepare(
    `INSERT INTO community_events (community_id, kind, title, description, starts_at, ends_at,
       host, sponsor_label, sponsor_url, vault_ref, pinned, created_by, created_at, updated_at,
       tournament_id)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13, ?14)
     RETURNING id`,
  )
    .bind(
      c.id,
      body.kind,
      body.title,
      body.description,
      body.startsAt,
      body.endsAt,
      body.host ?? wallet,
      body.sponsorLabel ?? null,
      body.sponsorUrl ?? null,
      body.vaultRef ?? null,
      body.pinned || body.kind === "vault_announcement" ? 1 : 0,
      wallet,
      now,
      tournamentId,
    )
    .first<{ id: number }>();
  const id = row?.id as number;
  const stmts = [
    env.DB.prepare("UPDATE communities SET last_active_at = ?2 WHERE id = ?1").bind(c.id, now),
  ];
  if (body.kind === "discussion") {
    // A room of its own, open for the event window (the community policy checks the window).
    const roomId = await ensureRoom(env, {
      kind: "community",
      ref: eventRoomRef(c.id, id),
      title: body.title,
    });
    stmts.push(
      env.DB.prepare("UPDATE community_events SET room_id = ?2 WHERE id = ?1").bind(id, roomId),
    );
  }
  await env.DB.batch(stmts);
  return (await eventById(env, c.id, id, null)) as CommunityEvent;
}

export async function eventById(
  env: Pick<Env, "DB">,
  communityId: string,
  id: number,
  viewer: string | null,
): Promise<CommunityEvent | null> {
  const r = await env.DB.prepare(
    `SELECT ${EVENT_COLS},
       (SELECT 1 FROM event_rsvps v WHERE v.event_id = e.id AND v.wallet = ?3) AS rsvped
     FROM community_events e WHERE e.id = ?1 AND e.community_id = ?2`,
  )
    .bind(id, communityId, viewer ?? "")
    .first<EventRow>();
  return r ? ((await withHosts(env, [r], viewer))[0] ?? null) : null;
}

/** Upcoming and live events first (soonest first), then the last few that ended. */
export async function listEvents(
  env: Pick<Env, "DB">,
  communityId: string,
  viewer: string | null,
  now: number,
): Promise<CommunityEvent[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${EVENT_COLS},
       (SELECT 1 FROM event_rsvps v WHERE v.event_id = e.id AND v.wallet = ?2) AS rsvped
     FROM community_events e
     WHERE e.community_id = ?1 AND e.starts_at > ?3
     ORDER BY e.starts_at LIMIT 50`,
  )
    .bind(communityId, viewer ?? "", now - 7 * 86_400)
    .all<EventRow>();
  const events = await withHosts(env, results, viewer);
  const live = events.filter((e) => e.endsAt > now);
  const past = events.filter((e) => e.endsAt <= now).reverse();
  return [...live.sort((a, b) => Number(b.pinned) - Number(a.pinned)), ...past.slice(0, 10)];
}

export async function cancelEvent(env: Env, communityId: string, id: number, now: number) {
  const r = await env.DB.prepare(
    `UPDATE community_events SET status = 'cancelled', updated_at = ?3
     WHERE id = ?1 AND community_id = ?2`,
  )
    .bind(id, communityId, now)
    .run();
  if (!r.meta.changes) notAvailable();
}

/** RSVP on or off (idempotent; the count moves by changes()). */
export async function setRsvp(
  env: Env,
  communityId: string,
  id: number,
  wallet: string,
  on: boolean,
  now: number,
): Promise<CommunityEvent> {
  const ev = await eventById(env, communityId, id, wallet);
  if (!ev) notAvailable();
  if (on && (ev.status !== "scheduled" || ev.endsAt <= now)) {
    throw new ApiException("conflict", "This event is over.");
  }
  // Membership and community state can change between the route's check and this write.
  const allowed = `EXISTS (
    SELECT 1 FROM community_events e
    JOIN communities c ON c.id = e.community_id
    JOIN community_members m ON m.community_id = c.id AND m.wallet = ?2
    WHERE e.id = ?1 AND c.id = ?3 AND c.archived_at IS NULL AND c.removed_at IS NULL
      AND m.status = 'active'
  )`;
  const write = on
    ? env.DB.prepare(
        `INSERT INTO event_rsvps (event_id, wallet, created_at)
         SELECT ?1, ?2, ?4 WHERE ${allowed} ON CONFLICT DO NOTHING`,
      ).bind(id, wallet, communityId, now)
    : env.DB.prepare(
        `DELETE FROM event_rsvps WHERE event_id = ?1 AND wallet = ?2 AND ${allowed}`,
      ).bind(id, wallet, communityId);
  const [, , access] = await env.DB.batch<{ allowed: number }>([
    write,
    env.DB.prepare(
      "UPDATE community_events SET rsvp_count = MAX(0, rsvp_count + (?2 * changes())) WHERE id = ?1 AND changes() <> 0",
    ).bind(id, on ? 1 : -1),
    env.DB.prepare(`SELECT ${allowed} AS allowed`).bind(id, wallet, communityId),
  ]);
  if (access?.results[0]?.allowed !== 1) notAvailable();
  return (await eventById(env, communityId, id, wallet)) as CommunityEvent;
}

// ---------- reminders (jobs.ts) ----------

/**
 * Every notify() costs 4 or more subrequests (D1 reads and writes) and a Worker invocation on
 * the free plan gets 50 for the indexer and every job together, so one cron tick sends at most
 * this many community notifications, shared between reminders and announcements. The cursor is written after every page, so a tick that
 * dies still moves forward.
 */
export const NOTIFY_PER_TICK = 2;

/**
 * Community fan-out also shares one daily budget (UTC day, in community_job_state). Past it,
 * reminders and announcement pages wait for the next day; the announcement is still pinned in
 * chat. ADR 0018.
 */
export const NOTIFY_DAILY_BUDGET = 2_000;
const dayKey = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);

export async function notifyBudget(env: Env, now: number): Promise<number> {
  const day = dayKey(now);
  const { results } = await env.DB.prepare(
    "SELECT name, value FROM community_job_state WHERE name IN ('notify:day', 'notify:used')",
  ).all<{ name: string; value: string }>();
  const state = new Map(results.map((r) => [r.name, r.value]));
  const used = state.get("notify:day") === day ? Number(state.get("notify:used") ?? 0) : 0;
  return Math.max(0, NOTIFY_DAILY_BUDGET - used);
}

/** One batch (one subrequest): the day marker is written after the counter reads it. */
async function spendNotifyBudget(env: Env, now: number, n: number) {
  if (!n) return;
  const day = dayKey(now);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO community_job_state (name, value, updated_at) VALUES ('notify:used', ?2, ?3)
       ON CONFLICT (name) DO UPDATE SET
         value = CASE WHEN (SELECT value FROM community_job_state WHERE name = 'notify:day') = ?1
                      THEN CAST(value AS INTEGER) + ?2 ELSE ?2 END,
         updated_at = ?3`,
    ).bind(day, n, now),
    setState(env.DB, "notify:day", day, now),
  ]);
}

type NotifyCap = number | { left: number };

/** A wallet that fails this many times in a row is skipped, so one bad wallet can't stall a page. */
export const NOTIFY_MAX_ATTEMPTS = 2;

/**
 * Counts a failed delivery for `wallet` under `key` ("<kind>:<id>" in community_job_state, value
 * "<wallet>:<failures>"). True once the wallet has failed NOTIFY_MAX_ATTEMPTS times in a row:
 * the caller moves the cursor past it. Runs only after a failure, so the happy path pays nothing.
 */
async function failedTooOften(env: Env, key: string, wallet: string, now: number) {
  const name = `fail:${key}`;
  const row = await env.DB.prepare("SELECT value FROM community_job_state WHERE name = ?1")
    .bind(name)
    .first<{ value: string }>();
  const [was, count] = (row?.value ?? "").split(":");
  const failures = (was === wallet ? Number(count) || 0 : 0) + 1;
  if (failures >= NOTIFY_MAX_ATTEMPTS) {
    await env.DB.prepare("DELETE FROM community_job_state WHERE name = ?1").bind(name).run();
    log("warn", "communities.notify_skipped", { key });
    return true;
  }
  await setState(env.DB, name, `${wallet}:${failures}`, now).run();
  return false;
}

/** Share attempted delivery capacity across jobs while retaining independent page calls. */
async function roomFor(env: Env, now: number, cap?: NotifyCap): Promise<number> {
  if (cap !== undefined) return Math.max(0, typeof cap === "number" ? cap : cap.left);
  return Math.min(NOTIFY_PER_TICK, await notifyBudget(env, now));
}

/**
 * Notify RSVPed members once, 15 minutes before an event starts. One indexed query finds the
 * next due event; its RSVPs (only people still active in the community) are paged `cap` at a
 * time with a cursor on the event row, so a big event finishes over many ticks. dedupeKey
 * `event:<id>:15m` makes a retry harmless.
 */
export async function runEventReminders(env: Env, now: number, cap?: NotifyCap): Promise<number> {
  const room = await roomFor(env, now, cap);
  if (room < 1) return 0;
  const ev = await env.DB.prepare(
    `SELECT e.id, e.title, e.starts_at, e.reminder_cursor, c.slug, c.name, c.id AS community_id
       FROM community_events e JOIN communities c ON c.id = e.community_id
      WHERE e.status = 'scheduled' AND e.reminded_at IS NULL AND c.archived_at IS NULL
        AND e.starts_at <= ?1 AND e.starts_at > ?2
      ORDER BY e.starts_at LIMIT 1`,
  )
    .bind(now + EVENT_LIMITS.reminderSecs, now - 3600)
    .first<{
      id: number;
      title: string;
      starts_at: number;
      reminder_cursor: string | null;
      slug: string;
      name: string;
      community_id: string;
    }>();
  if (!ev) return 0;
  const { results } = await env.DB.prepare(
    `SELECT r.wallet FROM event_rsvps r
       JOIN community_members m
         ON m.community_id = ?3 AND m.wallet = r.wallet AND m.status = 'active'
      WHERE r.event_id = ?1 AND r.wallet > ?2
      ORDER BY r.wallet LIMIT ${room}`,
  )
    .bind(ev.id, ev.reminder_cursor ?? "", ev.community_id)
    .all<{ wallet: string }>();
  // Spend an attempt before delivery and keep the cursor on the last completed wallet.
  let sent = 0;
  let failed = false;
  let cursor = ev.reminder_cursor;
  for (const { wallet } of results) {
    if (typeof cap === "object") cap.left--;
    const outcome = await deliverNotification(env, {
      kind: "system",
      to: wallet,
      ref: { type: "community_event", id: String(ev.id) },
      dedupeKey: `event:${ev.id}:15m`,
      data: {
        title: `Starting soon: ${ev.title}`,
        text: `${ev.name} event starts in 15 minutes`,
        url: `/c/${ev.slug}?tab=events`,
        community: ev.slug,
      },
    });
    if (outcome === "error" || outcome === "transient") {
      // Retry it next tick, but give up on this wallet after NOTIFY_MAX_ATTEMPTS failures.
      if (await failedTooOften(env, `reminder:${ev.id}`, wallet, now)) {
        cursor = wallet;
        continue;
      }
      failed = true;
      break;
    }
    sent += 1;
    cursor = wallet;
  }
  const done = !failed && results.length < room;
  await env.DB.prepare(
    "UPDATE community_events SET reminder_cursor = ?2, reminded_at = ?3 WHERE id = ?1",
  )
    .bind(ev.id, cursor, done ? now : null)
    .run();
  await spendNotifyBudget(env, now, sent);
  return sent;
}

// ---------- announcements ----------

export async function announce(
  env: Env,
  c: CommunityRow,
  wallet: string,
  text: string,
  now: number,
): Promise<number> {
  const row = await env.DB.prepare(
    // A second announcement on the same UTC day would only hit the per-day dedupe key, so it
    // skips the fan-out (marked notified now) and is shown in chat and on the page only.
    `INSERT INTO community_announcements (community_id, author, text, created_at, notified_at)
     VALUES (?1, ?2, ?3, ?4, CASE WHEN EXISTS (
       SELECT 1 FROM community_announcements
       WHERE community_id = ?1 AND created_at >= ?5) THEN ?4 END)
     RETURNING id`,
  )
    .bind(c.id, wallet, text, now, now - (now % 86_400))
    .first<{ id: number }>();
  await env.DB.prepare("UPDATE communities SET last_active_at = ?2 WHERE id = ?1")
    .bind(c.id, now)
    .run();
  try {
    await postSystemMessage(env, roomIdFor("community", c.id), text, { pinned: true });
  } catch (err) {
    // The announcement row and its notifications still go out; chat catches up on the next one.
    log("warn", "communities.announce_chat_failed", { id: c.id, err: String(err) });
  }
  return row?.id as number;
}

export async function listAnnouncements(env: Pick<Env, "DB">, communityId: string) {
  const { results } = await env.DB.prepare(
    `SELECT id, author, text, created_at FROM community_announcements
     WHERE community_id = ?1 ORDER BY id DESC LIMIT 10`,
  )
    .bind(communityId)
    .all<{ id: number; author: string; text: string; created_at: number }>();
  return results.map((r) => ({
    id: r.id,
    author: r.author,
    text: r.text,
    createdAt: r.created_at,
  }));
}

/**
 * Pages announcement notifications to opted-in members (notify_pref all or announcements),
 * `cap` a tick, inside the daily budget. The dedupeKey is per community per UTC day, so a member gets
 * at most one announcement notification per community per day however many are posted.
 */
export async function runAnnouncementFanout(
  env: Env,
  now: number,
  cap?: NotifyCap,
): Promise<number> {
  const room = await roomFor(env, now, cap);
  if (room < 1) return 0;
  const a = await env.DB.prepare(
    `SELECT a.id, a.community_id, a.author, a.text, a.created_at, a.notify_cursor, c.slug, c.name
       FROM community_announcements a JOIN communities c ON c.id = a.community_id
      WHERE a.notified_at IS NULL AND c.archived_at IS NULL ORDER BY a.id LIMIT 1`,
  ).first<{
    id: number;
    community_id: string;
    author: string;
    text: string;
    created_at: number;
    notify_cursor: string | null;
    slug: string;
    name: string;
  }>();
  if (!a) return 0;
  const { results } = await env.DB.prepare(
    `SELECT wallet FROM community_members
     WHERE community_id = ?1 AND status = 'active' AND notify_pref != 'none' AND wallet > ?2
     ORDER BY wallet LIMIT ${room}`,
  )
    .bind(a.community_id, a.notify_cursor ?? "")
    .all<{ wallet: string }>();
  let sent = 0;
  let failed = false;
  let cursor = a.notify_cursor;
  for (const { wallet } of results) {
    if (typeof cap === "object") cap.left--;
    const outcome = await deliverNotification(env, {
      kind: "community_announcement",
      to: wallet,
      actor: a.author,
      ref: { type: "community", id: a.community_id },
      dedupeKey: `community:${a.community_id}:announce:${dayKey(a.created_at)}`,
      groupKey: `community:${a.community_id}:announce`,
      data: {
        community: a.slug,
        communityId: a.community_id,
        name: a.name,
        text: a.text.slice(0, 200),
      },
    });
    if (outcome === "error" || outcome === "transient") {
      if (await failedTooOften(env, `announce:${a.id}`, wallet, now)) {
        cursor = wallet;
        continue;
      }
      failed = true;
      break;
    }
    sent += 1;
    cursor = wallet;
  }
  const done = !failed && results.length < room;
  await env.DB.prepare(
    "UPDATE community_announcements SET notify_cursor = ?2, notified_at = ?3 WHERE id = ?1",
  )
    .bind(a.id, cursor, done ? now : null)
    .run();
  await spendNotifyBudget(env, now, sent);
  return sent;
}
