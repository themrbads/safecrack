// Owned by workstream: chat. DM room ids are opaque (`dm:<24 hex>`), so a room id, a URL, a log
// line or a notification never names a wallet. The pair lives here (D1 `chat_dm_pairs`).
import { dmRef, roomIdFor } from "@safecrack/shared/chat";
import type { Env } from "../lib/env";

const nowSecs = () => Math.floor(Date.now() / 1000);

const sorted = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);

const newRef = () =>
  [...crypto.getRandomValues(new Uint8Array(12))]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");

/** The DM room of two wallets, or null if they never had one. */
export async function findDmRoom(
  env: Pick<Env, "DB">,
  x: string,
  y: string,
): Promise<string | null> {
  const [a, b] = sorted(x, y);
  const row = await env.DB.prepare("SELECT room_id FROM chat_dm_pairs WHERE a = ? AND b = ?")
    .bind(a, b)
    .first<{ room_id: string }>();
  return row?.room_id ?? null;
}

/**
 * The DM room of two wallets; made on first use (two parallel callers get the same one). A room a
 * block closed (its members are 'removed') is never reopened: its messages stay for 7 days for
 * reports, so the pair gets a fresh room and starts with no history.
 */
export async function dmRoomFor(env: Pick<Env, "DB">, x: string, y: string): Promise<string> {
  const found = await findDmRoom(env, x, y);
  const [a, b] = sorted(x, y);
  if (found) {
    const closed = await env.DB.prepare(
      "SELECT 1 AS n FROM chat_members WHERE room_id = ? AND status = 'removed' LIMIT 1",
    )
      .bind(found)
      .first();
    if (!closed) return found;
    // Only the first of two parallel callers swaps the id; the other reads the new one.
    await env.DB.prepare(
      "UPDATE chat_dm_pairs SET room_id = ?1 WHERE a = ?2 AND b = ?3 AND room_id = ?4",
    )
      .bind(roomIdFor("dm", newRef()), a, b, found)
      .run();
    return (await findDmRoom(env, x, y)) as string;
  }
  await env.DB.prepare(
    "INSERT INTO chat_dm_pairs (a, b, room_id, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (a, b) DO NOTHING",
  )
    .bind(a, b, roomIdFor("dm", newRef()), nowSecs())
    .run();
  return (await findDmRoom(env, x, y)) as string;
}

/** The two wallets of a DM room (server side only). */
export async function dmPeers(
  env: Pick<Env, "DB">,
  room: string,
): Promise<[string, string] | null> {
  const row = await env.DB.prepare("SELECT a, b FROM chat_dm_pairs WHERE room_id = ?")
    .bind(room)
    .first<{ a: string; b: string }>();
  return row ? [row.a, row.b] : null;
}

/** The other wallet of a DM, for `me`. */
export async function peerOf(
  env: Pick<Env, "DB">,
  room: string,
  me: string,
): Promise<string | null> {
  const p = await dmPeers(env, room);
  return p?.find((w) => w !== me) ?? null;
}

export { dmRef };
