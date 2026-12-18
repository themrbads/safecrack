// Owned by workstream: chat. Who may read and write a room: loads the room and member rows from
// D1, asks the scope policies, and feeds the pure rules in rules.ts. The Worker route runs this
// before anything reaches the ChatRoom object (the object trusts the headers the route sets).
import { getCookie } from "hono/cookie";
import type { Context } from "hono";
import { ASSET_ROOMS, parseRoomId, type RoomKind, type RoomStatus } from "@safecrack/shared/chat";
import { hashToken, SESSION_COOKIE } from "../auth/session";
import type { AppBindings, Env } from "../lib/env";
import type { ChatRoom } from "../realtime/chat-room";
import { adminWallets, safety } from "./deps";
import { peerOf } from "./dm-pairs";
import { ensureRoom } from "./rooms";
import {
  canRead,
  KIND_RULES,
  type MemberRole,
  type MemberStatus,
  scopeFor,
  type WriteRefusal,
  writeRefusal,
} from "./rules";

/** Worker flags are exactly "on"; anything else (a typo, "off", "1") is off. */
export const flagOn = (v: string | undefined): boolean => v === "on";

/** Which flag gates a room kind: DMs and groups have their own on top of `chat`. */
export function kindEnabled(env: Env, kind: RoomKind): boolean {
  if (!flagOn(env.FEATURE_CHAT)) return false;
  if (kind === "dm") return flagOn(env.FEATURE_CHAT_DMS);
  if (kind === "group") return flagOn(env.FEATURE_CHAT_GROUPS);
  return true;
}

export function chatRoom(env: Pick<Env, "CHAT_ROOM">, roomId: string): DurableObjectStub<ChatRoom> {
  return env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName(roomId));
}

const nowSecs = () => Math.floor(Date.now() / 1000);

/**
 * The signed-in wallet, or null. Like requireSession but optional (public rooms are readable
 * signed out) and read-only: it never extends the session, so reads stay one D1 query.
 */
export async function sessionWallet(c: Context<AppBindings>): Promise<string | null> {
  if (c.var.wallet) return c.var.wallet;
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const row = await c.env.DB.prepare("SELECT wallet FROM sessions WHERE id = ? AND expires_at > ?")
    .bind(await hashToken(token), nowSecs())
    .first<{ wallet: string }>();
  if (row) c.set("wallet", row.wallet);
  return row?.wallet ?? null;
}

export interface RoomRow {
  id: string;
  kind: RoomKind;
  ref: string | null;
  title: string | null;
  read_only: number;
  status: RoomStatus;
  head_seq: number;
  last_message_at: number | null;
  pinned_text: string | null;
  closes_at: number | null;
  meta: string | null;
}

/**
 * The room's metadata row. Global and asset rooms always exist (made on first use). Every other
 * kind exists only once its owner made it: vault rooms by the lifecycle job, DMs and groups by
 * their routes, community and tournament rooms through ensureRoom.
 */
export async function loadRoom(env: Env, roomId: string): Promise<RoomRow | null> {
  const parsed = parseRoomId(roomId);
  if (!parsed) return null;
  const row = await env.DB.prepare(
    `SELECT id, kind, ref, title, read_only, status, head_seq, last_message_at, pinned_text,
            closes_at, meta FROM chat_rooms WHERE id = ?`,
  )
    .bind(roomId)
    .first<RoomRow>();
  if (row) return row;
  const permanent =
    parsed.kind === "global" ||
    (parsed.kind === "asset" && (ASSET_ROOMS as readonly string[]).includes(parsed.ref ?? ""));
  if (!permanent) return null;
  await ensureRoom(env, { kind: parsed.kind, ref: parsed.ref ?? undefined });
  return {
    id: roomId,
    kind: parsed.kind,
    ref: parsed.ref ?? null,
    title: null,
    read_only: 0,
    status: "open",
    head_seq: 0,
    last_message_at: null,
    pinned_text: null,
    closes_at: null,
    meta: null,
  };
}

export interface MemberRow {
  status: MemberStatus;
  role: MemberRole;
  last_read_seq: number;
  created_at: number;
}

export function memberOf(env: Env, roomId: string, wallet: string): Promise<MemberRow | null> {
  return env.DB.prepare(
    "SELECT status, role, last_read_seq, created_at FROM chat_members WHERE room_id = ? AND wallet = ?",
  )
    .bind(roomId, wallet)
    .first<MemberRow>();
}

export interface Access {
  room: RoomRow;
  wallet: string | null;
  member: MemberRow | null;
  read: boolean;
  /** Null when they may post now. */
  refusal: WriteRefusal | null;
  /** Staff, a group owner or admin, or a community moderator: announce, pin, remove. */
  staff: boolean;
}

/** Everything the route needs to decide, in at most three small D1 reads. */
export async function accessFor(env: Env, room: RoomRow, wallet: string | null): Promise<Access> {
  const member = wallet ? await memberOf(env, room.id, wallet) : null;
  const scope = scopeFor(room.kind, room.ref);
  const policy =
    scope.kind === "community" || scope.kind === "tournament" || scope.kind === "team"
      ? safety.scopePolicy(scope.kind)
      : undefined;
  let policyRead: boolean | undefined;
  let policyWrite: boolean | undefined;
  let staff = !!wallet && adminWallets(env).has(wallet);
  if (member?.role === "owner" || member?.role === "admin") staff = true;
  if (policy) {
    policyRead = await policy.canRead(env, wallet, scope.id);
    if (wallet && policyRead) {
      policyWrite = (await policy.canPost(env, wallet, scope.id, "message")).ok;
      if (!staff) staff = await policy.canModerate(env, wallet, scope.id, "pin");
    }
  }
  let blocked = false;
  if (room.kind === "dm" && wallet && member) {
    const peer = await peerOf(env, room.id, wallet);
    if (peer) blocked = !(await safety.canInteract(env, wallet, peer, "reply")).ok;
  }
  const input = {
    kind: room.kind,
    wallet,
    status: room.status,
    readOnly: !!room.read_only,
    member: member ? { status: member.status, role: member.role } : null,
    policyRead,
    policyWrite,
    staff,
  };
  const read = !blocked && canRead(input);
  return {
    room,
    wallet,
    member,
    read,
    refusal: read ? writeRefusal(input) : "not_available",
    staff,
  };
}

/** Rooms whose history and socket are public (no cookie needed), so responses can be cached. */
export const publicKind = (kind: RoomKind): boolean =>
  KIND_RULES[kind].readPublic && kind !== "community";
