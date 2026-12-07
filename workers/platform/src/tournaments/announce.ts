// Announcements (F3.2.13): a pinned line in the tournament's chat room, a row in
// tournament_announcements, and a notification to entrants only, paged by the job (a few a
// tick, at most 500 an announcement). Never sent to anyone who didn't register.
// The content check decides first: `block` stores nothing and answers 400; `hold` stores the row
// hidden (only its author reads it), reports it to the moderators, and posts and notifies nobody.
import { TOURNAMENT_LIMITS } from "@safecrack/shared";
import { ensureRoom, postSystemMessage } from "../chat/rooms";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import type { CallBudget } from "../notifications/budget";
import { deliverNotification } from "../notifications/notify";
import { kickSender } from "../notifications/sender";
import { assertAllowed, canPostIn, checkContent, reportHeld } from "../safety";
import type { TournamentRow } from "./store";

/** Recipients notified per tick: each notify() is several D1 calls, so it stays small. */
export const NOTIFY_PER_TICK = 2;
const DONE = "~done";

export interface Announcement {
  id: number;
  text: string;
  createdAt: number;
}

/** Store an announcement from `author` (an organizer). Throws 429 over three a day. */
export async function createAnnouncement(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  t: TournamentRow,
  author: string,
  text: string,
  now: number,
): Promise<Announcement> {
  assertAllowed(await canPostIn(env, author, { kind: "tournament", id: t.id }, "post"));
  const check = await checkContent(env, {
    wallet: author,
    scope: { kind: "tournament", id: t.id },
    kind: "post",
    text,
  });
  if (check.verdict === "block") throw new ApiException("bad_request", "That text can't be posted");
  const row = await env.DB.prepare(
    `INSERT INTO tournament_announcements (tournament_id, author, text, created_at, held)
     SELECT ?1, ?2, ?3, ?4, ?7
      WHERE (SELECT COUNT(*) FROM tournament_announcements
              WHERE tournament_id = ?1 AND created_at > ?5) < ?6
     RETURNING id`,
  )
    .bind(
      t.id,
      author,
      text,
      now,
      now - 86_400,
      TOURNAMENT_LIMITS.announcementsPerDay,
      check.verdict === "hold" ? 1 : 0,
    )
    .first<{ id: number }>();
  if (!row) throw new ApiException("rate_limited", "Three announcements a day is the limit");
  if (check.verdict === "hold") {
    ctx.waitUntil(
      reportHeld(env, {
        kind: "post",
        id: `tournament-announcement:${row.id}`,
        scope: { kind: "tournament", id: t.id },
        author,
        text,
        labels: check.labels,
      }).catch(() => {}),
    );
  } else {
    ctx.waitUntil(
      ensureRoom(env, { kind: "tournament", ref: t.id, title: t.title })
        .then((room) => postSystemMessage(env, room, text, { pinned: true }))
        .catch((err) => log("warn", "tournaments.announce_room", { id: t.id, err: String(err) })),
    );
  }
  return { id: row.id, text, createdAt: now };
}

/** The latest announcements. A held one is returned to its author only. */
export async function listAnnouncements(
  env: Pick<Env, "DB">,
  id: string,
  limit = 5,
  viewer: string | null = null,
): Promise<Announcement[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, text, created_at AS createdAt FROM tournament_announcements
      WHERE tournament_id = ?1 AND (held = 0 OR author = ?3) ORDER BY id DESC LIMIT ?2`,
  )
    .bind(id, limit, viewer ?? "")
    .all<Announcement>();
  return results;
}

/** Subrequests one notify() may spend (notifications/notify.ts counts at most these five). */
const NOTIFY_COST = 5;
/** What a page needs besides the notifications: the sender kick and the cursor write. */
const PAGE_RESERVE = 2;

/**
 * Notify the next entrants of the oldest announcement still being sent. Every notification is
 * awaited and its subrequests are drawn from `calls`. The cursor moves only over entrants whose
 * notification was settled (sent, or refused for good: blocked, muted, capped, a duplicate); at
 * the first transient failure, or when the budget is low, the page stops there and the next
 * tick starts at that entrant (the dedupe key makes a repeat harmless). Returns the calls used.
 */
export async function notifyPending(
  env: Env,
  now: number,
  calls: CallBudget,
): Promise<{ calls: number }> {
  const start = calls.left;
  const used = () => start - calls.left;
  calls.spend();
  const a = await env.DB.prepare(
    `SELECT a.id, a.tournament_id AS tid, a.author, a.text, a.notified, a.notify_cursor AS cur, t.title
       FROM tournament_announcements a JOIN tournaments t ON t.id = a.tournament_id
      WHERE a.notify_cursor <> ?1 AND a.created_at > ?2 AND a.held = 0 ORDER BY a.id LIMIT 1`,
  )
    .bind(DONE, now - 2 * 86_400)
    .first<{
      id: number;
      tid: string;
      author: string;
      text: string;
      notified: number;
      cur: string;
      title: string;
    }>();
  if (!a) return { calls: used() };
  calls.spend();
  const { results } = await env.DB.prepare(
    `SELECT wallet FROM tournament_entries WHERE tournament_id = ?1 AND wallet > ?2
      ORDER BY wallet LIMIT ?3`,
  )
    .bind(a.tid, a.cur, NOTIFY_PER_TICK)
    .all<{ wallet: string }>();
  const kicks: number[] = [];
  let settled = 0;
  for (const r of results) {
    if (r.wallet !== a.author) {
      if (calls.left < NOTIFY_COST + PAGE_RESERVE) break;
      const outcome = await deliverNotification(
        env,
        {
          kind: "tournament_announcement",
          to: r.wallet,
          actor: a.author,
          ref: { type: "tournament", id: a.tid },
          dedupeKey: `t:${a.tid}:ann:${a.id}`,
          data: { name: a.title, text: a.text },
        },
        now,
        { calls, kicks },
      );
      if (outcome === "transient") break;
    }
    settled++;
  }
  if (kicks.length && calls.left >= 1) {
    calls.spend();
    await kickSender(env, Math.min(...kicks));
  }
  // Nothing settled (a transient failure, or no budget): leave the cursor where it is.
  if (settled === 0 && results.length > 0) return { calls: used() };
  const sent = a.notified + settled;
  const finished =
    (settled === results.length && results.length < NOTIFY_PER_TICK) ||
    sent >= TOURNAMENT_LIMITS.notifyPage;
  calls.spend();
  await env.DB.prepare(
    "UPDATE tournament_announcements SET notified = ?2, notify_cursor = ?3 WHERE id = ?1",
  )
    .bind(a.id, sent, finished ? DONE : (results[settled - 1]?.wallet ?? a.cur))
    .run();
  return { calls: used() };
}
