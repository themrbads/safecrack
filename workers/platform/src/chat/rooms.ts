// Owned by workstream: chat. Contract 4 (docs/roadmap/briefs/wave3-contracts.md): room ids,
// creating a room's metadata, and system messages. Other workstreams (communities, later
// tournaments and teams) call these; the signatures only change additively.
import { parseRoomId, type RoomKind, roomIdFor, SYSTEM_SENDER } from "@safecrack/shared/chat";
import type { Env } from "../lib/env";

export { roomIdFor, parseRoomId, SYSTEM_SENDER };
export type { RoomKind };

const nowSecs = () => Math.floor(Date.now() / 1000);

/** Longest title stored for a room. */
export const ROOM_TITLE_MAX = 80;
/** Longest system message (announcements). */
export const SYSTEM_TEXT_MAX = 1_000;

export interface EnsureRoomInput {
  kind: RoomKind;
  ref?: string;
  title?: string;
  /** Only the owner (and the platform) can post, e.g. tournament announcements (F5.2.16). */
  readOnly?: boolean;
}

/**
 * Creates the room's metadata row if it's new and returns its id. Safe to call twice: a later
 * call only updates `title` and `readOnly` when they are given. The live room itself (the
 * Durable Object) is lazy: it wakes on the first connect or message, not here.
 */
export async function ensureRoom(env: Pick<Env, "DB">, input: EnsureRoomInput): Promise<string> {
  const id = roomIdFor(input.kind, input.ref);
  const ref = parseRoomId(id)?.ref ?? null;
  const title = input.title?.trim().slice(0, ROOM_TITLE_MAX) || null;
  const readOnly = input.readOnly === undefined ? null : input.readOnly ? 1 : 0;
  const now = nowSecs();
  await env.DB.prepare(
    `INSERT INTO chat_rooms (id, kind, ref, title, read_only, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, COALESCE(?5, 0), ?6, ?6)
     ON CONFLICT (id) DO UPDATE SET
       title = COALESCE(?4, title),
       read_only = COALESCE(?5, read_only),
       updated_at = CASE WHEN ?4 IS NULL AND ?5 IS NULL THEN updated_at ELSE ?6 END`,
  )
    .bind(id, input.kind, ref, title, readOnly, now)
    .run();
  return id;
}

/**
 * Posts an announcement into a room as the "system" sender, through the room's live object so
 * open sockets see it at once. `pinned` keeps it at the top of the room (F5.2.04, F5.2.16,
 * F5.2.27) and on the room list (D1 `pinned_text`). A `quiet` line (join, leave) isn't unread.
 * Creates the room's metadata if needed.
 */
export async function postSystemMessage(
  env: Pick<Env, "DB" | "CHAT_ROOM" | "FEATURE_CHAT">,
  roomId: string,
  text: string,
  opts: { pinned?: boolean; quiet?: boolean } = {},
): Promise<void> {
  if (env.FEATURE_CHAT !== "on") return; // chat is off: nothing wakes a room
  const parsed = parseRoomId(roomId);
  if (!parsed) throw new Error(`unknown chat room id: ${roomId}`);
  const body = text.trim().slice(0, SYSTEM_TEXT_MAX);
  if (!body) return;
  await ensureRoom(env, { kind: parsed.kind, ref: parsed.ref });
  const room = env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName(roomId));
  const msg = await room.system(body, opts);
  if (!opts.pinned && msg) return; // head_seq and last_message_at come with the room's flush
  const now = nowSecs();
  await env.DB.prepare(
    `UPDATE chat_rooms SET
       pinned_text = CASE WHEN ?2 THEN ?3 ELSE pinned_text END,
       pinned_at = CASE WHEN ?2 THEN ?4 ELSE pinned_at END,
       last_message_at = ?4, updated_at = ?4
     WHERE id = ?1`,
  )
    .bind(roomId, opts.pinned ? 1 : 0, body, now)
    .run();
}
