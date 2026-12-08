// Owned by workstream: partners. Partner announcements: one a day, 280 characters, a content
// check, then an admin approves before anything shows or is sent. Delivery goes through notify()
// to the partner's followers only, a few per tick with a cursor (ADR 0032, brief item 5).
import { PARTNER_LIMITS } from "@safecrack/shared/partners";
import { nowSecs } from "../lib/db";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { deliverNotification } from "../notifications/notify";
import { audit, checkText, newId, type PartnerRow } from "./store";

export interface AnnouncementRow {
  id: string;
  partner_id: string;
  title: string;
  body: string;
  author: string;
  status: "pending" | "approved" | "rejected";
  admin_note: string;
  created_at: number;
  decided_at: number | null;
}

/** Notifications one tick may send for partner announcements (a Worker run has 50 subrequests for every job). */
export const NOTIFY_PER_TICK = 2;
const MAX_FAILURES = 2;

export async function createAnnouncement(
  env: Env,
  p: PartnerRow,
  wallet: string,
  body: { title: string; body: string },
  now = nowSecs(),
): Promise<AnnouncementRow> {
  if (p.status !== "approved") {
    throw new ApiException("forbidden", "Announcements open once the partner is approved.");
  }
  await checkText(env, wallet, [body.title, body.body]);
  const id = newId("pa");
  // One a day is part of the INSERT, so two requests at once can't both pass.
  const res = await env.DB.prepare(
    `INSERT INTO partner_announcements (id, partner_id, title, body, author, status, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, 'pending', ?6
      WHERE NOT EXISTS (SELECT 1 FROM partner_announcements
                         WHERE partner_id = ?2 AND created_at > ?7)`,
  )
    .bind(id, p.id, body.title, body.body, wallet, now, now - PARTNER_LIMITS.announcementEverySecs)
    .run();
  if (res.meta.changes === 0) {
    throw new ApiException("rate_limited", "One announcement a day. Try again tomorrow.");
  }
  await audit(env, p.id, wallet, "announcement", id, now);
  return (await env.DB.prepare("SELECT * FROM partner_announcements WHERE id = ?1")
    .bind(id)
    .first()) as AnnouncementRow;
}

export async function listAnnouncements(env: Pick<Env, "DB">, partnerId: string) {
  const { results } = await env.DB.prepare(
    `SELECT id, title, body, status, admin_note, created_at, decided_at, sent_done_at
       FROM partner_announcements WHERE partner_id = ?1 ORDER BY created_at DESC LIMIT 20`,
  )
    .bind(partnerId)
    .all();
  return results;
}

export async function adminAnnouncementQueue(env: Env) {
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.title, a.body, a.created_at, p.slug, p.name
       FROM partner_announcements a JOIN partners p ON p.id = a.partner_id
      WHERE a.status = 'pending' ORDER BY a.created_at LIMIT 50`,
  ).all();
  return results;
}

export async function decideAnnouncement(
  env: Env,
  admin: string,
  id: string,
  decision: "approve" | "reject",
  note: string,
  now = nowSecs(),
): Promise<void> {
  const a = await env.DB.prepare("SELECT partner_id FROM partner_announcements WHERE id = ?1")
    .bind(id)
    .first<{ partner_id: string }>();
  if (!a) throw new ApiException("not_found", "No such announcement");
  const res = await env.DB.prepare(
    `UPDATE partner_announcements SET status = ?2, admin_note = ?3, decided_at = ?4, decided_by = ?5
      WHERE id = ?1 AND status = 'pending'`,
  )
    .bind(id, decision === "approve" ? "approved" : "rejected", note, now, admin)
    .run();
  if (res.meta.changes === 0) throw new ApiException("conflict", "Already decided.");
  await audit(env, a.partner_id, admin, `announcement_${decision}`, id, now);
}

/**
 * Sends the oldest approved, unsent announcement to its partner's followers, at most `room` of
 * them, resuming from a cursor. An approved announcement of a suspended partner is not sent.
 * dedupeKey `partner:<announcement>` per wallet makes a retry harmless. Returns notifications
 * attempted.
 */
export async function runAnnouncementFanout(
  env: Env,
  now: number,
  room = NOTIFY_PER_TICK,
): Promise<number> {
  const a = await env.DB.prepare(
    `SELECT a.id, a.title, a.sent_cursor, a.sent_failures, p.id AS partner_id, p.slug, p.name, p.owner
       FROM partner_announcements a JOIN partners p ON p.id = a.partner_id
      WHERE a.status = 'approved' AND a.sent_done_at IS NULL AND p.status = 'approved'
      ORDER BY a.decided_at LIMIT 1`,
  ).first<{
    id: string;
    title: string;
    sent_cursor: string;
    sent_failures: number;
    partner_id: string;
    slug: string;
    name: string;
    owner: string;
  }>();
  if (!a || room < 1) return 0;
  const { results } = await env.DB.prepare(
    `SELECT wallet FROM partner_follows WHERE partner_id = ?1 AND wallet > ?2 ORDER BY wallet LIMIT ?3`,
  )
    .bind(a.partner_id, a.sent_cursor, room)
    .all<{ wallet: string }>();
  let cursor = a.sent_cursor;
  let failures = a.sent_failures;
  let sent = 0;
  let stopped = false;
  for (const { wallet } of results) {
    const outcome = await deliver(env, a, wallet);
    sent += 1;
    if (outcome === "error" || outcome === "transient") {
      failures += 1;
      // Retry next tick, but give up on this follower after MAX_FAILURES so one bad wallet
      // can't stall every announcement behind it.
      if (failures < MAX_FAILURES) {
        stopped = true;
        break;
      }
      log("warn", "partners.notify_skipped", { announcement: a.id });
    }
    failures = 0;
    cursor = wallet;
  }
  const done = !stopped && results.length < room;
  await env.DB.prepare(
    `UPDATE partner_announcements SET sent_cursor = ?2, sent_failures = ?3, sent_done_at = ?4 WHERE id = ?1`,
  )
    .bind(a.id, cursor, failures, done ? now : null)
    .run();
  return sent;
}

async function deliver(
  env: Env,
  a: { id: string; title: string; slug: string; name: string },
  wallet: string,
): Promise<string> {
  return deliverNotification(env, {
    kind: "partner_announcement",
    to: wallet,
    ref: { type: "partner", id: a.slug },
    dedupeKey: `partner:${a.id}`,
    data: { title: a.title.slice(0, 80), name: a.name.slice(0, 40), partner: a.slug },
  });
}
