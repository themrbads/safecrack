// Owned by workstream: solana-extras. Telegram chats that asked for result posts (`bot_chats`).
import { nowSecs } from "../lib/db";

/** Most subscribed chats per platform: bounds the fan-out of one settle to what a cron tick can send. */
export const MAX_SUBSCRIBED = 500;

export async function setSubscribed(
  db: D1Database,
  platform: "telegram" | "discord",
  chatId: string,
  on: boolean,
): Promise<boolean> {
  const now = nowSecs();
  if (on) {
    const count = await db
      .prepare("SELECT COUNT(*) n FROM bot_chats WHERE platform = ? AND subscribed = 1")
      .bind(platform)
      .first<{ n: number }>();
    const existing = await db
      .prepare("SELECT subscribed FROM bot_chats WHERE platform = ? AND chat_id = ?")
      .bind(platform, chatId)
      .first<{ subscribed: number }>();
    if (!existing?.subscribed && (count?.n ?? 0) >= MAX_SUBSCRIBED) return false;
  }
  await db
    .prepare(
      `INSERT INTO bot_chats (platform, chat_id, subscribed, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(platform, chat_id) DO UPDATE SET subscribed = excluded.subscribed`,
    )
    .bind(platform, chatId, on ? 1 : 0, now)
    .run();
  return true;
}

export interface Subscriber {
  chat_id: string;
  last_round: string | null;
  last_post_at: number | null;
}

/**
 * Subscribed chats that have not been told about `round` yet. The order rotates with `seed` (one
 * step per tick), so a chat that keeps failing does not hold the first slot on every tick.
 */
export async function dueSubscribers(
  db: D1Database,
  platform: "telegram" | "discord",
  round: string,
  limit: number,
  seed = 0,
): Promise<Subscriber[]> {
  const res = await db
    .prepare(
      `SELECT chat_id, last_round, last_post_at FROM bot_chats
       WHERE platform = ? AND subscribed = 1 AND (last_round IS NULL OR last_round != ?)
       ORDER BY ((rowid + ?) % 9973) LIMIT ?`,
    )
    .bind(platform, round, seed, limit)
    .all<Subscriber>();
  return res.results;
}

export function markPosted(
  db: D1Database,
  platform: "telegram" | "discord",
  chatId: string,
  round: string,
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      "UPDATE bot_chats SET last_round = ?, last_post_at = ? WHERE platform = ? AND chat_id = ?",
    )
    .bind(round, now, platform, chatId);
}

/** A chat that blocked the bot or was deleted: stop posting to it. */
export function dropChat(db: D1Database, platform: "telegram" | "discord", chatId: string) {
  return db
    .prepare("UPDATE bot_chats SET subscribed = 0 WHERE platform = ? AND chat_id = ?")
    .bind(platform, chatId);
}
