// Owned by workstream: chat. Vault room lifecycle (F5.2.05 to 09), one room per round
// (`vault:<roundAddress>`), because rounds of one pool overlap (a new one opens every 15 minutes
// while the last is still locked). A minute job reads the indexer's `rounds` table:
//
//   round open, before lock  → room open (players discuss their calls)
//   round open, after lock   → read-only (waiting for results)
//   settled or void          → open again for 10 minutes (react to the results)
//   10 minutes after that    → closed: the room object clears itself and closes its sockets
//
// It only touches rooms of pools that pass isLivePool (the same check as VaultRoom), and it calls
// a room object only on a change, so a quiet round costs about four object requests in total.
import type { RoomStatus } from "@safecrack/shared/chat";
import { CHAT_LIMITS, roomIdFor } from "@safecrack/shared/chat";
import type { Job } from "../jobs";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { isLivePool } from "../realtime";
import { chatRoom, flagOn } from "./access";

export interface RoundRow {
  address: string;
  pool: string;
  round_id: number | null;
  lock_ts: number | null;
  state: number;
  closed_at: number | null;
}

export interface VaultRoomState {
  status: RoomStatus;
  readOnly: boolean;
  closesAt: number | null;
}

const COOLDOWN_SECS = CHAT_LIMITS.vaultCooldownMs / 1000;

/** What a round's room should be at `now` (unix seconds). Pure, table-tested. */
export function vaultRoomState(r: RoundRow, now: number): VaultRoomState {
  if (r.state !== 0) {
    const closesAt = (r.closed_at ?? now) + COOLDOWN_SECS;
    return now >= closesAt
      ? { status: "closed", readOnly: true, closesAt }
      : { status: "open", readOnly: false, closesAt };
  }
  if (r.lock_ts !== null && now >= r.lock_ts)
    return { status: "locked", readOnly: true, closesAt: null };
  return { status: "open", readOnly: false, closesAt: null };
}

/** System line for a change, or null. */
function note(from: RoomStatus | null, to: VaultRoomState, round: RoundRow): string | null {
  if (to.status === "locked" && from === "open")
    return "Vault locked. Calls are in, waiting for results.";
  if (to.status === "open" && from === "locked")
    return round.state === 1
      ? "Results are in. This room closes in 10 minutes."
      : "Round voided. This room closes in 10 minutes.";
  return null;
}

interface RoomRow {
  id: string;
  status: RoomStatus;
  read_only: number;
  closes_at: number | null;
}

/** Room objects woken per tick at most (the rest wait for the next tick, in a rotating order). */
export const MAX_ROOM_CALLS = 8;
/** New room rows per tick (one batched write); the rest are made on the next tick. */
export const MAX_NEW_ROOMS = 4;

/** The same list starting somewhere else each minute, so no room waits behind the same ones. */
const rotate = <T>(list: T[], nowSecs: number): T[] => {
  if (list.length < 2) return list;
  const at = Math.floor(nowSecs / 60) % list.length;
  return [...list.slice(at), ...list.slice(0, at)];
};

export async function syncVaultRooms(
  env: Env,
  nowMs: number,
  ensureWrite?: () => void,
): Promise<number> {
  if (!flagOn(env.FEATURE_CHAT)) return 0;
  const now = Math.floor(nowMs / 1000);
  // Open rounds that lock within the next day or locked in the last 2 h, and rounds closed
  // in the last hour (their rooms still need closing). Both use rounds_by_state_lock.
  const [rounds, rooms] = await env.DB.batch<RoundRow | RoomRow>([
    env.DB.prepare(
      `SELECT address, pool, round_id, lock_ts, state, closed_at FROM rounds
         WHERE state = 0 AND lock_ts > ?1 - 7200 AND lock_ts < ?1 + 86400
       UNION ALL
       SELECT address, pool, round_id, lock_ts, state, closed_at FROM rounds
         WHERE state IN (1, 2) AND lock_ts > ?1 - 172800 AND closed_at > ?1 - 3600
       LIMIT 100`,
    ).bind(now),
    // Name the statuses: `!= 'closed'` cannot use idx_chat_rooms_kind past `kind`, so it read every
    // vault room ever made, once a minute.
    env.DB.prepare(
      "SELECT id, status, read_only, closes_at FROM chat_rooms WHERE kind = 'vault' AND status IN ('open', 'locked') LIMIT 200",
    ),
  ]);
  const existing = new Map(((rooms?.results ?? []) as RoomRow[]).map((r) => [r.id, r]));
  let changed = 0;
  let calls = 0;
  const seen = new Set<string>();
  const fresh: D1PreparedStatement[] = [];
  const live = ((rounds?.results ?? []) as RoundRow[]).filter((r) => isLivePool(env, r.pool));
  for (const round of rotate(live, now)) {
    const id = roomIdFor("vault", round.address);
    seen.add(id);
    const want = vaultRoomState(round, now);
    const have = existing.get(id);
    if (!have) {
      if (want.status === "closed") continue; // nobody ever needed this room
      if (fresh.length >= MAX_NEW_ROOMS) continue;
      fresh.push(
        env.DB.prepare(
          `INSERT INTO chat_rooms (id, kind, ref, title, read_only, status, closes_at, meta, created_at, updated_at)
           VALUES (?1, 'vault', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
           ON CONFLICT (id) DO NOTHING`,
        ).bind(
          id,
          round.address,
          round.round_id === null ? "Vault" : `Vault #${round.round_id}`,
          want.readOnly ? 1 : 0,
          want.status,
          want.closesAt,
          JSON.stringify({ pool: round.pool, round: round.round_id }),
          now,
        ),
      );
      continue;
    }
    if (have.status === want.status && !!have.read_only === want.readOnly) continue;
    if (calls >= MAX_ROOM_CALLS) continue; // D1 keeps the old state: the next tick gets it
    ensureWrite?.();
    calls++;
    try {
      const stub = chatRoom(env, id);
      if (want.status === "closed") await stub.clear();
      else
        await stub.setState(
          want.status,
          want.readOnly,
          note(have.status, want, round) ?? undefined,
        );
    } catch (err) {
      log("warn", "chat.vault_room_failed", { room: id, err: String(err) });
      continue; // D1 keeps the old state, so the next tick tries again
    }
    await env.DB.prepare(
      "UPDATE chat_rooms SET status = ?, read_only = ?, closes_at = ?, updated_at = ? WHERE id = ?",
    )
      .bind(want.status, want.readOnly ? 1 : 0, want.closesAt, now, id)
      .run();
    changed++;
  }
  // A room whose round fell out of the window (missed ticks): close it once its time is up.
  for (const room of rotate([...existing.values()], now)) {
    if (seen.has(room.id) || room.closes_at === null || room.closes_at > now) continue;
    if (calls >= MAX_ROOM_CALLS) break;
    ensureWrite?.();
    calls++;
    try {
      await chatRoom(env, room.id).clear();
    } catch (err) {
      log("warn", "chat.vault_room_failed", { room: room.id, err: String(err) });
      continue;
    }
    await env.DB.prepare(
      "UPDATE chat_rooms SET status = 'closed', read_only = 1, updated_at = ? WHERE id = ?",
    )
      .bind(now, room.id)
      .run();
    changed++;
  }
  if (fresh.length) {
    await env.DB.batch(fresh);
    changed += fresh.length;
  }
  // Worst case a tick: 2 D1 batches, then 8 room calls with a D1 update each = 18 subrequests.
  return changed;
}

export const vaultRoomsJob: Job = {
  name: "chat-vault-rooms",
  run: async (env, _ctx, scheduledTime, budget) => {
    await syncVaultRooms(env, scheduledTime, budget ? () => budget.d1.require(1) : undefined);
  },
};
