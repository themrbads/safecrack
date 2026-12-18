// Owned by workstream: chat. Private groups (F5.2.23 to 29): create, invite by handle or wallet,
// accept, leave, kick, roles, ownership transfer. Limits (ADR 0015): 5 groups owned per wallet,
// 50 members each, 20 invites a day per sender, invites lapse after 14 days. Membership lives in
// D1 (chat_members); the ChatRoom object is told when someone's rights change so open sockets
// follow at once. Nobody is named by wallet in a response: members are cards plus a key.
import { CHAT_LIMITS, roomIdFor } from "@safecrack/shared/chat";
import type { Env } from "../lib/env";
import { chatRoom, memberOf } from "./access";
import { notifier, safety } from "./deps";
import { labelFor, walletForWho } from "./people";
import { ensureRoom, postSystemMessage } from "./rooms";
import type { MemberRole } from "./rules";

const nowSecs = () => Math.floor(Date.now() / 1000);

export class GroupRefused extends Error {
  constructor(
    readonly code:
      | "not_found"
      | "forbidden"
      | "conflict"
      | "limit"
      | "bad_request"
      | "sanctioned"
      | "guidelines",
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

/** The group's room id; a malformed id is "not found", never a 500. */
export function groupRoom(groupId: string): string {
  try {
    return roomIdFor("group", groupId);
  } catch {
    throw new GroupRefused("not_found", "Not available");
  }
}

export async function loadGroup(env: Env, id: string): Promise<GroupRow | null> {
  groupRoom(id);
  return env.DB.prepare(
    "SELECT id, owner, name, about, member_count, scope_kind, scope_ref FROM chat_groups WHERE id = ?",
  )
    .bind(id)
    .first<GroupRow>();
}

/** The acting member, active, with one of the given roles; else a GroupRefused. */
async function actor(env: Env, groupId: string, wallet: string, roles: MemberRole[]) {
  const room = groupRoom(groupId);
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

/** Sanctions, guidelines and the content check for text other people will read (names, notes). */
async function checkText(env: Env, wallet: string, text: string): Promise<void> {
  const scope = { kind: "public" } as const;
  const may = await safety.canPostIn(env, wallet, scope, "message");
  if (!may.ok) {
    if (may.reason === "sanctioned")
      throw new GroupRefused("sanctioned", "You can't post right now");
    if (may.reason === "guidelines")
      throw new GroupRefused("guidelines", "Accept the community guidelines first");
    throw new GroupRefused("forbidden", "Not available");
  }
  const check = await safety.checkContent(env, { wallet, scope, kind: "message", text });
  if (check.verdict !== "allow")
    throw new GroupRefused("bad_request", "That text can't be used here");
}

export async function createGroup(
  env: Env,
  owner: string,
  input: { name: string; about?: string },
): Promise<GroupRow> {
  const name = input.name.trim().slice(0, CHAT_LIMITS.groupNameMax);
  if (!name) throw new GroupRefused("bad_request", "Give the group a name");
  const about = input.about?.trim().slice(0, CHAT_LIMITS.groupAboutMax) || null;
  await checkText(env, owner, about ? `${name}\n${about}` : name);
  const owned = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_groups WHERE owner = ?")
    .bind(owner)
    .first<{ n: number }>();
  if ((owned?.n ?? 0) >= CHAT_LIMITS.groupsOwnedMax)
    throw new GroupRefused("limit", `You can own up to ${CHAT_LIMITS.groupsOwnedMax} groups`);
  const id = newGroupId();
  const room = await ensureRoom(env, { kind: "group", ref: id, title: name });
  const now = nowSecs();
  // The cap and the write are one statement, so two parallel creates can't both pass the count;
  // the owner's member row only goes in if the group did.
  const [made] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO chat_groups (id, owner, name, about, member_count, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, 1, ?5, ?5
        WHERE (SELECT COUNT(*) FROM chat_groups WHERE owner = ?2) < ?6`,
    ).bind(id, owner, name, about, now, CHAT_LIMITS.groupsOwnedMax),
    env.DB.prepare(
      `INSERT INTO chat_members (room_id, wallet, role, status, created_at, updated_at)
       SELECT ?1, ?2, 'owner', 'active', ?3, ?3 WHERE EXISTS (SELECT 1 FROM chat_groups WHERE id = ?4)`,
    ).bind(room, owner, now, id),
  ]);
  if (!made?.meta.changes) {
    await env.DB.prepare("DELETE FROM chat_rooms WHERE id = ?").bind(room).run();
    throw new GroupRefused("limit", `You can own up to ${CHAT_LIMITS.groupsOwnedMax} groups`);
  }
  return { id, owner, name, about, member_count: 1, scope_kind: null, scope_ref: null };
}

export interface MemberListRow {
  wallet: string;
  role: MemberRole;
  status: string;
}

/** Active members, and invitees whose invite hasn't lapsed. Wallets stay on the server. */
export async function listMembers(env: Env, groupId: string): Promise<MemberListRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT wallet, role, status FROM chat_members
     WHERE room_id = ?1 AND (status = 'active' OR (status = 'invited' AND created_at > ?2))
     ORDER BY created_at LIMIT 100`,
  )
    .bind(groupRoom(groupId), nowSecs() - CHAT_LIMITS.inviteTtlSecs)
    .all<MemberListRow>();
  return results;
}

/**
 * Owner or admin invites by wallet or @handle. Refused for blocks either way and for a target
 * whose DM setting is "nobody". The caps (20 invites a day, 50 members with the open invites)
 * are part of the one INSERT, so parallel invites can't pass them together. Returns nothing:
 * the caller learns no wallet.
 */
export async function invite(env: Env, by: string, groupId: string, who: string): Promise<void> {
  const group = await loadGroup(env, groupId);
  if (!group) throw new GroupRefused("not_found", "Not available");
  const { room } = await actor(env, groupId, by, ["owner", "admin"]);
  const target = await walletForWho(env, who, by);
  if (!target || target === by) throw new GroupRefused("not_found", "Not available");
  if (
    !(await safety.canInteract(env, by, target, "invite")).ok ||
    !(await safety.canInteract(env, by, target, "dm")).ok
  )
    throw new GroupRefused("not_found", "Not available");
  const may = await safety.canPostIn(env, by, { kind: "public" }, "message");
  if (!may.ok) throw new GroupRefused("forbidden", "You can't invite right now");

  const now = nowSecs();
  const cutoff = now - CHAT_LIMITS.inviteTtlSecs;
  const existing = await memberOf(env, room, target);
  if (existing?.status === "active") throw new GroupRefused("conflict", "Already in the group");
  if (existing?.status === "invited" && existing.created_at > cutoff) return; // idempotent

  const res = await env.DB.prepare(
    `INSERT INTO chat_members (room_id, wallet, role, status, invited_by, created_at, updated_at)
     SELECT ?1, ?2, 'member', 'invited', ?3, ?4, ?4
      WHERE (SELECT COUNT(*) FROM chat_members
              WHERE invited_by = ?3 AND room_id LIKE 'group:%' AND created_at > ?5) < ?6
        AND (SELECT member_count FROM chat_groups WHERE id = ?7)
            + (SELECT COUNT(*) FROM chat_members
                WHERE room_id = ?1 AND status = 'invited' AND created_at > ?8) < ?9
     ON CONFLICT (room_id, wallet) DO UPDATE SET
       role = 'member', status = 'invited', invited_by = ?3, created_at = ?4, updated_at = ?4
       WHERE chat_members.status != 'active'`,
  )
    .bind(
      room,
      target,
      by,
      now,
      now - 86_400,
      CHAT_LIMITS.invitesPerDay,
      groupId,
      cutoff,
      CHAT_LIMITS.groupMembersMax,
    )
    .run();
  if (!res.meta.changes) {
    const row = await memberOf(env, room, target);
    if (row?.status === "active") throw new GroupRefused("conflict", "Already in the group");
    const sent = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM chat_members WHERE invited_by = ? AND room_id LIKE 'group:%' AND created_at > ?",
    )
      .bind(by, now - 86_400)
      .first<{ n: number }>();
    if ((sent?.n ?? 0) >= CHAT_LIMITS.invitesPerDay)
      throw new GroupRefused("limit", `Up to ${CHAT_LIMITS.invitesPerDay} invites a day`);
    throw new GroupRefused("limit", `Groups hold up to ${CHAT_LIMITS.groupMembersMax} players`);
  }
  await notifier.notify(env, {
    kind: "group_invite",
    to: target,
    actor: by,
    ref: { type: "chat_room", id: room },
    // One a day per invitee and group, so a re-invite later notifies again but a double click
    // doesn't (the group's name was content-checked when it was made).
    dedupeKey: `group_invite:${groupId}:${target}:${Math.floor(now / 86_400)}`,
    data: { name: group.name, url: `/groups/${groupId}` },
  });
}

/** The invitee accepts or declines. Accepting twice, or at the same time, joins once. */
export async function respond(
  env: Env,
  me: string,
  groupId: string,
  accept: boolean,
): Promise<void> {
  const room = groupRoom(groupId);
  const m = await memberOf(env, room, me);
  if (accept && m?.status === "active") return; // already in: nothing more to do
  const now = nowSecs();
  const cutoff = now - CHAT_LIMITS.inviteTtlSecs;
  if (m?.status !== "invited" || m.created_at <= cutoff)
    throw new GroupRefused("not_found", "Not available");
  if (!accept) {
    await env.DB.prepare(
      "UPDATE chat_members SET status = 'declined', updated_at = ? WHERE room_id = ? AND wallet = ? AND status = 'invited'",
    )
      .bind(now, room, me)
      .run();
    return;
  }
  // Take the seat first (only one of two parallel accepts changes the row), then count it.
  const joined = await env.DB.prepare(
    `UPDATE chat_members SET status = 'active', updated_at = ?1
      WHERE room_id = ?2 AND wallet = ?3 AND status = 'invited' AND created_at > ?4`,
  )
    .bind(now, room, me, cutoff)
    .run();
  if (!joined.meta.changes) return;
  const counted = await env.DB.prepare(
    `UPDATE chat_groups SET member_count = member_count + 1, updated_at = ?2
     WHERE id = ?1 AND member_count < ?3`,
  )
    .bind(groupId, now, CHAT_LIMITS.groupMembersMax)
    .run();
  if (!counted.meta.changes) {
    await env.DB.prepare(
      "UPDATE chat_members SET status = 'invited', updated_at = ? WHERE room_id = ? AND wallet = ?",
    )
      .bind(now, room, me)
      .run();
    throw new GroupRefused("limit", "The group is full");
  }
  await postSystemMessage(env, room, `${await labelFor(env, me)} joined`, { quiet: true });
}

async function drop(env: Env, groupId: string, wallet: string, status: "left" | "removed") {
  const room = groupRoom(groupId);
  const now = nowSecs();
  const left = await env.DB.prepare(
    `UPDATE chat_members SET status = ?, role = 'member', updated_at = ?
      WHERE room_id = ? AND wallet = ? AND status = 'active'`,
  )
    .bind(status, now, room, wallet)
    .run();
  if (!left.meta.changes) return;
  await env.DB.prepare(
    "UPDATE chat_groups SET member_count = MAX(member_count - 1, 0), updated_at = ? WHERE id = ?",
  )
    .bind(now, groupId)
    .run();
  await chatRoom(env, room).memberChanged(wallet, { gone: true });
  const who = await labelFor(env, wallet);
  await postSystemMessage(env, room, status === "left" ? `${who} left` : `${who} was removed`, {
    quiet: true,
  });
}

/** Leave. The owner must hand the group over first unless they are the last one in it. */
export async function leave(env: Env, me: string, groupId: string): Promise<void> {
  const { room, member } = await actor(env, groupId, me, ["owner", "admin", "member"]);
  if (member.role === "owner") {
    const group = await loadGroup(env, groupId);
    if ((group?.member_count ?? 0) > 1)
      throw new GroupRefused("conflict", "Hand the group over to someone else before leaving");
    // The last member closes it: the group, the room's rows and the room's stored messages go.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM chat_groups WHERE id = ?").bind(groupId),
      env.DB.prepare(
        "UPDATE chat_members SET status = 'left', updated_at = ? WHERE room_id = ? AND wallet = ?",
      ).bind(nowSecs(), room, me),
      env.DB.prepare("UPDATE chat_rooms SET status = 'closed', updated_at = ? WHERE id = ?").bind(
        nowSecs(),
        room,
      ),
    ]);
    await chatRoom(env, room).clear();
    return;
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
  const now = nowSecs();
  // The owned-count check, the hand-over and both role changes are one batch (one
  // transaction), so two parallel transfers can't push the target past the cap.
  const role = env.DB.prepare(
    `UPDATE chat_members SET role = ?1, updated_at = ?2 WHERE room_id = ?5 AND wallet = ?6
      AND EXISTS (SELECT 1 FROM chat_groups WHERE id = ?3 AND owner = ?4)`,
  );
  const [moved] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE chat_groups SET owner = ?4, updated_at = ?2 WHERE id = ?3 AND owner = ?1
         AND (SELECT COUNT(*) FROM chat_groups WHERE owner = ?4) < ?5`,
    ).bind(by, now, groupId, target, CHAT_LIMITS.groupsOwnedMax),
    role.bind("owner", now, groupId, target, room, target),
    role.bind("admin", now, groupId, target, room, by),
  ]);
  if (!moved?.meta.changes)
    throw new GroupRefused("limit", "They already own the most groups allowed");
  const stub = chatRoom(env, room);
  await stub.memberChanged(target, { staff: true });
  await postSystemMessage(env, room, `${await labelFor(env, target)} is the new owner`, {
    quiet: true,
  });
}
