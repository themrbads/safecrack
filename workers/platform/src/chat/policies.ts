// Owned by workstream: chat. What chat registers with moderation at module load: the `group`
// and `dm` scope policies (private scopes fail closed without one), the `message` content
// adapter (reports, holds, removals reach a message through its room object), and the block
// hook (a block removes the DM for both sides and silently declines a pending request).
import { dmMembers, dmRef, parseMessageId, parseRoomId, roomIdFor } from "@safecrack/shared/chat";
// TODO(chat-shim): permissionsFor comes from @safecrack/shared/safety once moderation merges.
import { type Permission, permissionsFor } from "../communities/safety-shim";
import type { Env } from "../lib/env";
import { chatRoom, memberOf } from "./access";
import { safety, type Verdict } from "./deps";
import { scopeFor } from "./rules";

const OK: Verdict = { ok: true };
const nowSecs = () => Math.floor(Date.now() / 1000);

async function groupMember(env: Env, wallet: string | null, groupId: string | undefined) {
  if (!wallet || !groupId) return null;
  const m = await memberOf(env, roomIdFor("group", groupId), wallet);
  return m?.status === "active" ? m : null;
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
};

/** Message ids are "<roomId>#<seq>" (or "#h<n>" for a held one). */
export const messageAdapter = {
  async describe(env: Env, id: string) {
    const p = parseMessageId(id);
    const room = p && parseRoomId(p.roomId);
    if (!p || !room) return null;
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
};

/** A block between two wallets: their DM is removed for both and any request is declined. */
export async function onBlock(env: Env, blocker: string, blocked: string): Promise<void> {
  if (blocker === blocked) return;
  const room = roomIdFor("dm", dmRef(blocker, blocked));
  const now = nowSecs();
  const res = await env.DB.batch([
    env.DB.prepare(
      `UPDATE chat_members SET status = 'removed', updated_at = ?2
       WHERE room_id = ?1 AND status != 'removed'`,
    ).bind(room, now),
    env.DB.prepare(
      `UPDATE chat_requests SET status = 'declined', updated_at = ?2
       WHERE room_id = ?1 AND status = 'pending'`,
    ).bind(room, now),
  ]);
  if (!res[0]?.meta.changes) return; // no DM between them (or already removed)
  const stub = chatRoom(env, room);
  for (const w of dmMembers(room) ?? []) await stub.memberChanged(w, { gone: true });
}

safety.registerScopePolicy("group", groupPolicy);
safety.registerScopePolicy("dm", dmPolicy);
safety.registerContentAdapter("message", messageAdapter);
safety.registerBlockHook(onBlock);
