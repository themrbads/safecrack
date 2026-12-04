// Owned by workstream: chat. Private groups (F5.2.23 to 29): create, invite by handle or wallet,
// accept, leave, kick, roles, ownership transfer. Limits (ADR 0015): 5 groups owned per wallet,
// 50 members each, 20 invites a day per sender. Membership lives in D1 (chat_members); the
// ChatRoom object is told when someone's rights change so open sockets follow at once.
import { CHAT_LIMITS, isWallet, roomIdFor } from "@safecrack/shared/chat";
import type { Env } from "../lib/env";
import { chatRoom, memberOf } from "./access";
import { notifier, safety, walletForHandle } from "./deps";
import { ensureRoom, postSystemMessage } from "./rooms";
import type { MemberRole } from "./rules";

const nowSecs = () => Math.floor(Date.now() / 1000);
/** "AbCd…WxYz": system lines name wallets short; the app shows handles where it has them. */
export const shortWallet = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;

export class GroupRefused extends Error {
  constructor(
    readonly code: "not_found" | "forbidden" | "conflict" | "limit" | "bad_request",
    message: string,
  ) {
    super(message);
  }
}

export interface GroupRow {
  id: string;
  owner: string;
  name: string;
  about: string | null;
  member_count: number;
  scope_kind: string | null;
  scope_ref: string | null;
}

export async function loadGroup(env: Env, id: string): Promise<GroupRow | null> {
  return env.DB.prepare(
    "SELECT id, owner, name, about, member_count, scope_kind, scope_ref FROM chat_groups WHERE id = ?",
  )
    .bind(id)
    .first<GroupRow>();
}

/** The acting member, active, with one of the given roles; else a GroupRefused. */
async function actor(env: Env, groupId: string, wallet: string, roles: MemberRole[]) {
  const room = roomIdFor("group", groupId);
  const m = await memberOf(env, room, wallet);
  if (m?.status !== "active") throw new GroupRefused("not_found", "Not available");
  if (!roles.includes(m.role))
    throw new GroupRefused("forbidden", "Only the group's admins can do that");
  return { room, member: m };
}

const newGroupId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return [...bytes]
    .map((b) => b.toString(36).padStart(2, "0"))
    .join("")
    .slice(0, 14);
};

export async function createGroup(
  env: Env,
  owner: string,
  input: { name: string; about?: string },
): Promise<GroupRow> {
  const name = input.name.trim().slice(0, CHAT_LIMITS.groupNameMax);
  if (!name) throw new GroupRefused("bad_request", "Give the group a name");
  const owned = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_groups WHERE owner = ?")
    .bind(owner)
    .first<{ n: number }>();
  if ((owned?.n ?? 0) >= CHAT_LIMITS.groupsOwnedMax)
    throw new GroupRefused("limit", `You can own up to ${CHAT_LIMITS.groupsOwnedMax} groups`);
  const id = newGroupId();
  const about = input.about?.trim().slice(0, CHAT_LIMITS.groupAboutMax) || null;
  const room = await ensureRoom(env, { kind: "group", ref: id, title: name });
  const now = nowSecs();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO chat_groups (id, owner, name, about, member_count, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)`,
    ).bind(id, owner, name, about, now),
    env.DB.prepare(
      `INSERT INTO chat_members (room_id, wallet, role, status, created_at, updated_at)
       VALUES (?1, ?2, 'owner', 'active', ?3, ?3)`,
    ).bind(room, owner, now),
  ]);
  return { id, owner, name, about, member_count: 1, scope_kind: null, scope_ref: null };
}

export async function listMembers(env: Env, groupId: string) {
  const { results } = await env.DB.prepare(
    `SELECT wallet, role, status FROM chat_members
     WHERE room_id = ? AND status IN ('active', 'invited') ORDER BY created_at LIMIT 100`,
  )
    .bind(roomIdFor("group", groupId))
    .all<{ wallet: string; role: MemberRole; status: string }>();
  return results;
}

/** Owner or admin invites by wallet or @handle. Refused for blocks either way. */
export async function invite(env: Env, by: string, groupId: string, who: string): Promise<string> {
  const group = await loadGroup(env, groupId);
  if (!group) throw new GroupRefused("not_found", "Not available");
  const { room } = await actor(env, groupId, by, ["owner", "admin"]);
  const target = isWallet(who) ? who : await walletForHandle(env, who);
  if (!target || target === by) throw new GroupRefused("not_found", "Not available");
  if (!(await safety.canInteract(env, by, target, "invite")).ok)
    throw new GroupRefused("not_found", "Not available");
  const now = nowSecs();
  const [sent, pending, existing] = await env.DB.batch<{ n?: number; status?: string }>([
    env.DB.prepare(
      "SELECT COUNT(*) AS n FROM chat_members WHERE invited_by = ? AND created_at > ?",
    ).bind(by, now - 86_400),
    env.DB.prepare(
      "SELECT COUNT(*) AS n FROM chat_members WHERE room_id = ? AND status = 'invited'",
    ).bind(room),
    env.DB.prepare("SELECT status FROM chat_members WHERE room_id = ? AND wallet = ?").bind(
      room,
      target,
    ),
  ]);
  const status = existing?.results[0]?.status;
  if (status === "active") throw new GroupRefused("conflict", "Already in the group");
  if (status === "invited") return target; // idempotent
  if ((sent?.results[0]?.n ?? 0) >= CHAT_LIMITS.invitesPerDay)
    throw new GroupRefused("limit", `Up to ${CHAT_LIMITS.invitesPerDay} invites a day`);
  if (group.member_count + (pending?.results[0]?.n ?? 0) >= CHAT_LIMITS.groupMembersMax)
    throw new GroupRefused("limit", `Groups hold up to ${CHAT_LIMITS.groupMembersMax} players`);
  // Re-inviting someone who left or was removed refreshes created_at, so it counts as today's.
  await env.DB.prepare(
    `INSERT INTO chat_members (room_id, wallet, role, status, invited_by, created_at, updated_at)
     VALUES (?1, ?2, 'member', 'invited', ?3, ?4, ?4)
     ON CONFLICT (room_id, wallet) DO UPDATE SET
       role = 'member', status = 'invited', invited_by = ?3, created_at = ?4, updated_at = ?4`,
  )
    .bind(room, target, by, now)
    .run();
  await notifier.notify(env, {
    kind: "group_invite",
    to: target,
    actor: by,
    ref: { type: "chat_room", id: room },
    dedupeKey: `group_invite:${groupId}:${target}:${now}`,
    data: { name: group.name, url: `/groups/${groupId}` },
  });
  return target;
}

/** The invitee accepts or declines. */
export async function respond(
  env: Env,
  me: string,
  groupId: string,
  accept: boolean,
): Promise<void> {
  const room = roomIdFor("group", groupId);
  const m = await memberOf(env, room, me);
  if (m?.status !== "invited") throw new GroupRefused("not_found", "Not available");
  const now = nowSecs();
  if (!accept) {
    await env.DB.prepare(
      "UPDATE chat_members SET status = 'declined', updated_at = ? WHERE room_id = ? AND wallet = ?",
    )
      .bind(now, room, me)
      .run();
    return;
  }
  // Count and join in one statement each, guarded so two accepts can't pass the cap together.
  const res = await env.DB.prepare(
    `UPDATE chat_groups SET member_count = member_count + 1, updated_at = ?2
     WHERE id = ?1 AND member_count < ?3`,
  )
    .bind(groupId, now, CHAT_LIMITS.groupMembersMax)
    .run();
  if (!res.meta.changes) throw new GroupRefused("limit", "The group is full");
  await env.DB.prepare(
    "UPDATE chat_members SET status = 'active', updated_at = ? WHERE room_id = ? AND wallet = ?",
  )
    .bind(now, room, me)
    .run();
  await postSystemMessage(env, room, `${shortWallet(me)} joined`);
}

async function drop(env: Env, groupId: string, wallet: string, status: "left" | "removed") {
  const room = roomIdFor("group", groupId);
  const now = nowSecs();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE chat_members SET status = ?, role = 'member', updated_at = ? WHERE room_id = ? AND wallet = ?",
    ).bind(status, now, room, wallet),
    env.DB.prepare(
      "UPDATE chat_groups SET member_count = MAX(member_count - 1, 0), updated_at = ? WHERE id = ?",
    ).bind(now, groupId),
  ]);
  await chatRoom(env, room).memberChanged(wallet, { gone: true });
  await postSystemMessage(
    env,
    room,
    status === "left" ? `${shortWallet(wallet)} left` : `${shortWallet(wallet)} was removed`,
  );
}

/** Leave. The owner must hand the group over first unless they are the last one in it. */
export async function leave(env: Env, me: string, groupId: string): Promise<void> {
  const { member } = await actor(env, groupId, me, ["owner", "admin", "member"]);
  if (member.role === "owner") {
    const group = await loadGroup(env, groupId);
    if ((group?.member_count ?? 0) > 1)
      throw new GroupRefused("conflict", "Hand the group to someone else before leaving");
    await env.DB.prepare("DELETE FROM chat_groups WHERE id = ?").bind(groupId).run();
    await env.DB.prepare("UPDATE chat_rooms SET status = 'closed', updated_at = ? WHERE id = ?")
      .bind(nowSecs(), roomIdFor("group", groupId))
      .run();
  }
  await drop(env, groupId, me, "left");
}

/** Owner removes anyone; admins remove members (not other admins). */
export async function kick(env: Env, by: string, groupId: string, target: string): Promise<void> {
  const { room, member } = await actor(env, groupId, by, ["owner", "admin"]);
  const t = await memberOf(env, room, target);
  if (!t || (t.status !== "active" && t.status !== "invited"))
    throw new GroupRefused("not_found", "Not in the group");
  if (t.role === "owner" || (t.role === "admin" && member.role !== "owner"))
    throw new GroupRefused("forbidden", "You can't remove them");
  if (t.status === "invited") {
    await env.DB.prepare(
      "UPDATE chat_members SET status = 'removed', updated_at = ? WHERE room_id = ? AND wallet = ?",
    )
      .bind(nowSecs(), room, target)
      .run();
    return;
  }
  await drop(env, groupId, target, "removed");
}

/** Owner makes a member an admin or back. */
export async function setRole(
  env: Env,
  by: string,
  groupId: string,
  target: string,
  role: "admin" | "member",
): Promise<void> {
  const { room } = await actor(env, groupId, by, ["owner"]);
  const t = await memberOf(env, room, target);
  if (t?.status !== "active" || t.role === "owner")
    throw new GroupRefused("not_found", "Not in the group");
  await env.DB.prepare(
    "UPDATE chat_members SET role = ?, updated_at = ? WHERE room_id = ? AND wallet = ?",
  )
    .bind(role, nowSecs(), room, target)
    .run();
  await chatRoom(env, room).memberChanged(target, { staff: role === "admin" });
}

/** Owner hands the group to an active member; the old owner stays as an admin. */
export async function transfer(
  env: Env,
  by: string,
  groupId: string,
  target: string,
): Promise<void> {
  const { room } = await actor(env, groupId, by, ["owner"]);
  const t = await memberOf(env, room, target);
  if (t?.status !== "active") throw new GroupRefused("not_found", "Not in the group");
  const owned = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_groups WHERE owner = ?")
    .bind(target)
    .first<{ n: number }>();
  if ((owned?.n ?? 0) >= CHAT_LIMITS.groupsOwnedMax)
    throw new GroupRefused("limit", "They already own the most groups allowed");
  const now = nowSecs();
  const role = env.DB.prepare(
    "UPDATE chat_members SET role = ?, updated_at = ? WHERE room_id = ? AND wallet = ?",
  );
  await env.DB.batch([
    role.bind("owner", now, room, target),
    role.bind("admin", now, room, by),
    env.DB.prepare("UPDATE chat_groups SET owner = ?, updated_at = ? WHERE id = ?").bind(
      target,
      now,
      groupId,
    ),
  ]);
  const stub = chatRoom(env, room);
  await stub.memberChanged(target, { staff: true });
  await postSystemMessage(env, room, `${shortWallet(target)} is the new owner`);
}
