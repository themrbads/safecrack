// Inbox reads and writes for the signed-in player (routes/notifications.ts calls these).
import {
  type InboxItem,
  type NotifyKind,
  renderNotification,
  type NotificationSettings,
} from "@safecrack/shared";
import type { Env } from "../lib/env";
import { actorNames } from "./shims";

export const PAGE_SIZE = 30;
/** The unread badge counts to this and the app shows "99+". */
export const UNREAD_LIMIT = 100;

interface Row {
  id: number;
  kind: NotifyKind;
  actor: string | null;
  ref_type: string | null;
  ref_id: string | null;
  data: string | null;
  count: number;
  created_at: number;
  updated_at: number;
  read_at: number | null;
}

/** `cursor` is "<updated_at>:<id>" of the last row of the previous page. */
export function parseCursor(cursor: string | undefined): [number, number] | null {
  const m = /^(\d{1,12}):(\d{1,12})$/.exec(cursor ?? "");
  return m ? [Number(m[1]), Number(m[2])] : null;
}

export async function listInbox(
  env: Env,
  wallet: string,
  settings: Pick<NotificationSettings, "showPreviews">,
  cursor?: string,
): Promise<{ items: InboxItem[]; nextCursor: string | null }> {
  const c = parseCursor(cursor);
  const stmt = c
    ? env.DB.prepare(
        `SELECT id, kind, actor, ref_type, ref_id, data, count, created_at, updated_at, read_at
         FROM notifications WHERE wallet = ? AND (updated_at < ? OR (updated_at = ? AND id < ?))
         ORDER BY updated_at DESC, id DESC LIMIT ?`,
      ).bind(wallet, c[0], c[0], c[1], PAGE_SIZE + 1)
    : env.DB.prepare(
        `SELECT id, kind, actor, ref_type, ref_id, data, count, created_at, updated_at, read_at
         FROM notifications WHERE wallet = ? ORDER BY updated_at DESC, id DESC LIMIT ?`,
      ).bind(wallet, PAGE_SIZE + 1);
  const rows = (await stmt.all<Row>()).results;
  const page = rows.slice(0, PAGE_SIZE);
  const names = await actorNames(
    env,
    page.flatMap((r) => (r.actor ? [r.actor] : [])),
  );
  const items = page.map((r): InboxItem => {
    const actor = r.actor ? (names.get(r.actor) ?? "A player") : null;
    const text = renderNotification(r.kind, {
      actor: actor ?? "Safecrack",
      count: r.count,
      data: r.data ? (JSON.parse(r.data) as Record<string, unknown>) : {},
      ref: r.ref_type && r.ref_id ? { type: r.ref_type, id: r.ref_id } : null,
      showPreviews: settings.showPreviews,
    });
    return {
      id: r.id,
      kind: r.kind,
      ...text,
      count: r.count,
      actor,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      read: r.read_at !== null,
    };
  });
  const last = page[page.length - 1];
  return {
    items,
    nextCursor: rows.length > PAGE_SIZE && last ? `${last.updated_at}:${last.id}` : null,
  };
}

/** Unread rows, counted to 100 (one indexed query). */
export async function unreadCount(env: Env, wallet: string): Promise<number> {
  const r = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM (SELECT 1 FROM notifications
     WHERE wallet = ? AND read_at IS NULL LIMIT ?)`,
  )
    .bind(wallet, UNREAD_LIMIT)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

/** D1 allows 100 bound variables a statement; the id list plus wallet and time must fit. */
export const MAX_MARK_IDS = 90;

/** Marks rows read. Returns false when any id isn't the caller's (nothing is changed then). */
export async function markRead(
  env: Env,
  wallet: string,
  target: { ids: number[] } | { all: true },
  now: number,
): Promise<boolean> {
  if ("all" in target) {
    await env.DB.prepare(
      "UPDATE notifications SET read_at = ? WHERE wallet = ? AND read_at IS NULL",
    )
      .bind(now, wallet)
      .run();
    return true;
  }
  const ids = [...new Set(target.ids)];
  if (ids.length > MAX_MARK_IDS) return false;
  const marks = ids.map(() => "?").join(",");
  const owned = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM notifications WHERE wallet = ? AND id IN (${marks})`,
  )
    .bind(wallet, ...ids)
    .first<{ n: number }>();
  if ((owned?.n ?? 0) !== ids.length) return false;
  await env.DB.prepare(
    `UPDATE notifications SET read_at = ? WHERE wallet = ? AND read_at IS NULL AND id IN (${marks})`,
  )
    .bind(now, wallet, ...ids)
    .run();
  return true;
}
