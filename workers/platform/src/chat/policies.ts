// Owned by workstream: chat. What chat registers with moderation at module load: the `group`
// and `dm` scope policies (private scopes fail closed without one), the `message` content
// adapter (reports, holds, removals reach a message through its room object), and the block
// hook (a block removes the DM for both sides and silently declines a pending request).
import { parseMessageId, parseRoomId, roomIdFor } from "@safecrack/shared/chat";
import { type Permission, permissionsFor } from "@safecrack/shared/safety";
import type { Env } from "../lib/env";
import { chatRoom, kindEnabled, memberOf } from "./access";
import { safety, type Verdict } from "./deps";
import { dmRoomFor, findDmRoom, REQUEST_RESERVATION_SECS } from "./dm-pairs";
import { scopeFor } from "./rules";

const OK: Verdict = { ok: true };
const nowSecs = () => Math.floor(Date.now() / 1000);
const PRUNE_ROOMS_PER_TICK = 3;

async function groupMember(env: Env, wallet: string | null, groupId: string | undefined) {
  if (!wallet || !groupId) return null;
  const m = await memberOf(env, roomIdFor("group", groupId), wallet);
  return m?.status === "active" ? m : null;
}

/**
 * "The reporter is a participant of the room that holds that message": the id is
 * `<roomId>#<seq>`, so the room is in it and no scope id is needed (moderation's createReport
 * prefers this over canRead; a DM's scope has no id).
 */
async function participantOf(env: Env, reporter: string, targetId: string): Promise<boolean> {
  const p = parseMessageId(targetId);
  if (!p) return false;
  const kind = parseRoomId(p.roomId)?.kind;
  if (kind !== "dm" && kind !== "group") return false;
  const m = await memberOf(env, p.roomId, reporter);
  // A DM recipient deciding on a request may report it before accepting.
  if (m?.status === "active" || (kind === "dm" && m?.status === "request")) return true;
  // A block closed the DM, but its messages stay for 7 days so the blocked-by side can still report.
  if (kind !== "dm" || m?.status !== "removed") return false;
  const row = await env.DB.prepare(
    "SELECT updated_at FROM chat_members WHERE room_id = ? AND wallet = ?",
  )
    .bind(p.roomId, reporter)
    .first<{ updated_at: number }>();
  return !!row && row.updated_at > nowSecs() - 7 * 86_400;
}

export const groupPolicy = {
  async canRead(env: Env, wallet: string | null, groupId: string | undefined) {
    return !!(await groupMember(env, wallet, groupId));
  },
  async canPost(env: Env, wallet: string, groupId: string | undefined): Promise<Verdict> {
    return (await groupMember(env, wallet, groupId)) ? OK : { ok: false, reason: "privacy" };
  },
  async canModerate(env: Env, wallet: string, groupId: string | undefined, permission: string) {
    const m = await groupMember(env, wallet, groupId);
    return !!m && permissionsFor(m.role).includes(permission as Permission);
  },
  async roleOf(env: Env, wallet: string, groupId: string | undefined) {
    return (await groupMember(env, wallet, groupId))?.role ?? null;
  },
  canReport: (env: Env, reporter: string, _groupId: string | undefined, targetId: string) =>
    participantOf(env, reporter, targetId),
};

/**
 * All DMs share the scope {kind: "dm"} (a DM id is longer than a scope id). Membership, requests
 * and blocks are checked by chat itself; nobody but global staff moderates a DM, and they see
 * only what was reported.
 */
export const dmPolicy = {
  async canRead() {
    return false;
  },
  async canPost(): Promise<Verdict> {
    return OK;
  },
  async canModerate() {
    return false;
  },
  /** Nobody holds a role in a DM; both sides are plain participants. */
  async roleOf(_env: Env, _wallet: string, _scopeId: string | undefined) {
    return null;
  },
  canReport: (env: Env, reporter: string, _scopeId: string | undefined, targetId: string) =>
    participantOf(env, reporter, targetId),
};

async function reportableMessage(env: Env, id: string) {
  const target = parseMessageId(id);
  const room = target && parseRoomId(target.roomId);
  if (!target || !room || !kindEnabled(env, room.kind)) return null;
  const exists = await env.DB.prepare("SELECT 1 FROM chat_rooms WHERE id = ? AND kind = ?")
    .bind(target.roomId, room.kind)
    .first();
  return exists ? { target, room } : null;
}

/** Message ids are "<roomId>#<seq>" (or "#h<n>" for a held one). */
export const messageAdapter = {
  async authorizeReport(env: Env, reporter: string, id: string): Promise<boolean> {
    const parsed = await reportableMessage(env, id);
    if (!parsed) return false;
    const { room } = parsed;
    if (room.kind === "dm" || room.kind === "group") return participantOf(env, reporter, id);
    const scope = scopeFor(room.kind, room.ref);
    return safety.scopePolicy(scope.kind).canRead(env, reporter, scope.id);
  },
  async describe(env: Env, id: string) {
    const parsed = await reportableMessage(env, id);
    if (!parsed) return null;
    const { target: p, room } = parsed;
    const m = await chatRoom(env, p.roomId).getMessage(p.seq, p.held);
    if (!m) return null;
    return {
      author: m.from,
      scope: scopeFor(room.kind, room.ref),
      text: m.orig ?? m.text,
      createdAt: Math.floor(m.at / 1000),
      url: `/chat/${encodeURIComponent(p.roomId)}`,
      removed: !!m.deleted,
      held: !!m.held,
    };
  },
  async remove(env: Env, id: string) {
    const p = parseMessageId(id);
    if (p) await chatRoom(env, p.roomId).remove(p.seq, p.held);
  },
  async restore(env: Env, id: string) {
    const p = parseMessageId(id);
    if (p) await chatRoom(env, p.roomId).restore(p.seq, p.held);
  },
  /**
   * Retention: rooms flag themselves (`chat_rooms.prune_at`) when they remove or hold a message;
   * only those are woken, oldest first, and each drops what is past its cutoff.
   */
  async prune(
    env: Env,
    cutoffs: { removed: number; held: number; deleted: number },
    limit: number,
  ) {
    // prune_at is "wake me at": the room works out when its next item expires. Each room woken is
    // a Durable Object request, so a tick wakes at most 3 (the rest wait for the next one).
    const now = nowSecs();
    const { results } = await env.DB.prepare(
      `SELECT id, kind, status, closes_at FROM chat_rooms
        WHERE prune_at IS NOT NULL AND prune_at <= ? ORDER BY prune_at LIMIT ?`,
    )
      .bind(now, Math.min(limit, PRUNE_ROOMS_PER_TICK))
      .all<{ id: string; kind: string; status: string; closes_at: number | null }>();
    let changed = 0;
    for (const r of results) {
      const stub = chatRoom(env, r.id);
      if (r.kind === "dm" && (await retireAbandonedRequest(env, r.id, now))) {
        await stub.clear();
        changed++;
      } else if (
        r.kind === "dm" &&
        r.status === "closed" &&
        r.closes_at !== null &&
        r.closes_at <= now
      ) {
        await stub.clear();
        changed++;
      } else {
        changed += await stub.prune(cutoffs, limit - changed);
      }
    }
    return changed;
  },
};

/**
 * A first DM message that was stored but never published (a lost worker, a failed write) is
 * dropped once its reservation lapses: the pair moves to a fresh room and gets the attempt back.
 * True when the old room was retired and should be cleared.
 */
async function retireAbandonedRequest(env: Env, room: string, now: number): Promise<boolean> {
  const stale = await env.DB.prepare(
    `SELECT sender, recipient FROM chat_requests
      WHERE room_id = ?1 AND status = 'preparing' AND updated_at <= ?2 LIMIT 1`,
  )
    .bind(room, now - REQUEST_RESERVATION_SECS)
    .first<{ sender: string; recipient: string }>();
  if (!stale) return false;
  await dmRoomFor(env, stale.sender, stale.recipient); // rotates the pair off this room
  const closed = await env.DB.prepare("SELECT 1 FROM chat_rooms WHERE id = ? AND status = 'closed'")
    .bind(room)
    .first();
  return closed !== null;
}

/**
 * A block between two wallets: their DM is closed for both (its messages are kept out of sight
 * for 7 days for reports, then dropped) and any request is declined. In a group both belong to, each stops receiving the other's messages
 * at once (the room filters per reader; neither is removed, the owner decides that).
 */
export async function onBlock(env: Env, blocker: string, blocked: string): Promise<void> {
  if (blocker === blocked) return;
  const now = nowSecs();
  const room = await findDmRoom(env, blocker, blocked);
  if (room) {
    const res = await env.DB.batch([
      env.DB.prepare(
        `UPDATE chat_members SET status = 'removed', updated_at = ?2
         WHERE room_id = ?1 AND status != 'removed'`,
      ).bind(room, now),
      env.DB.prepare(
        `UPDATE chat_requests SET status = 'declined', updated_at = ?2
         WHERE room_id = ?1 AND status IN ('preparing', 'pending')`,
      ).bind(room, now),
      env.DB.prepare(
        "UPDATE chat_rooms SET status = 'closed' WHERE id = ? AND status != 'closed'",
      ).bind(room),
    ]);
    if (res.some((r) => r.meta.changes)) {
      const stub = chatRoom(env, room);
      for (const w of [blocker, blocked]) await stub.memberChanged(w, { gone: true });
      // Not clear(): a harasser could erase the evidence before the other side reports. The
      // room closes now and drops its messages 7 days later (ChatRoom.prune).
      await stub.retire();
    }
  }
  const { results } = await env.DB.prepare(
    `SELECT a.room_id FROM chat_members a JOIN chat_members b ON b.room_id = a.room_id
      WHERE a.wallet = ?1 AND b.wallet = ?2 AND a.status = 'active' AND b.status = 'active'
        AND a.room_id LIKE 'group:%' LIMIT 50`,
  )
    .bind(blocker, blocked)
    .all<{ room_id: string }>();
  for (const g of results) {
    const stub = chatRoom(env, g.room_id);
    await stub.memberChanged(blocker, { blocks: [blocked] });
    await stub.memberChanged(blocked, { blocks: [blocker] });
  }
}

safety.registerScopePolicy("group", groupPolicy);
safety.registerScopePolicy("dm", dmPolicy);
safety.registerContentAdapter("message", messageAdapter);
safety.registerBlockHook(onBlock);
