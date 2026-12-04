// Owned by workstream: chat. Direct messages and message requests (F5.2.17 to 22, P09.05).
// Rules in docs/research/dm-requests-and-harassment.md and ADR 0015:
//   recipient privacy  | sender follows | sender doesn't follow
//   everyone           | open           | open
//   followers          | open           | not available
//   requests (default) | open           | request: one message, 300 chars, until accepted
//   nobody / blocked   | not available  | not available
// Every refusal looks the same ("not available"), so a block or a privacy setting reveals nothing.
import { CHAT_LIMITS, cleanMessage, dmRef, isWallet, roomIdFor } from "@safecrack/shared/chat";
import type { Env } from "../lib/env";
import { chatRoom, memberOf } from "./access";
import { graph, notifier, safety } from "./deps";
import { ensureRoom } from "./rooms";

import type { DmState } from "@safecrack/shared/chat";
export type { DmState };

export interface DmResult {
  room: string;
  state: DmState;
}

const nowSecs = () => Math.floor(Date.now() / 1000);

export class DmRefused extends Error {
  constructor(
    readonly code: "not_available" | "request_pending" | "request_limit" | "bad_text",
    detail: string = code,
  ) {
    super(detail);
  }
}

async function rows(env: Env, room: string): Promise<Map<string, string>> {
  const { results } = await env.DB.prepare(
    "SELECT wallet, status FROM chat_members WHERE room_id = ?",
  )
    .bind(room)
    .all<{ wallet: string; status: string }>();
  return new Map(results.map((r) => [r.wallet, r.status]));
}

/** Both sides active, the request (if any) accepted, the room told. Idempotent. */
async function openRoom(env: Env, room: string, a: string, b: string): Promise<void> {
  await ensureRoom(env, { kind: "dm", ref: dmRef(a, b) });
  const now = nowSecs();
  const member = env.DB.prepare(
    `INSERT INTO chat_members (room_id, wallet, role, status, created_at, updated_at)
     VALUES (?1, ?2, 'member', 'active', ?3, ?3)
     ON CONFLICT (room_id, wallet) DO UPDATE SET status = 'active', updated_at = ?3`,
  );
  await env.DB.batch([
    member.bind(room, a, now),
    member.bind(room, b, now),
    env.DB.prepare(
      `UPDATE chat_requests SET status = 'accepted', updated_at = ?2
       WHERE room_id = ?1 AND status != 'accepted'`,
    ).bind(room, now),
  ]);
  const stub = chatRoom(env, room);
  await stub.clearRequest();
  await stub.memberChanged(a, { cw: "" });
  await stub.memberChanged(b, { cw: "" });
}

/**
 * Finds the DM between `me` and `other`, or opens it when the recipient's privacy allows a direct
 * chat. A pair that needs a request gets `request_new` and nothing is written until
 * sendRequest. Throws DmRefused("not_available") for self, a bad wallet, a block, `nobody`, or
 * `followers` from a non-follower.
 */
export async function resolveDm(env: Env, me: string, other: string): Promise<DmResult> {
  if (me === other || !isWallet(other)) throw new DmRefused("not_available");
  if (!(await safety.canInteract(env, me, other, "dm")).ok) throw new DmRefused("not_available");
  const room = roomIdFor("dm", dmRef(me, other));
  const members = await rows(env, room);
  const mine = members.get(me);
  const theirs = members.get(other);
  if (mine === "active" && theirs === "active") return { room, state: "open" };
  if (mine === "active" && (theirs === "request" || theirs === "declined"))
    return { room, state: "request_sent" }; // a decline is silent: still "sent"
  if (mine === "request") return { room, state: "request_received" };
  if (mine === "declined" && theirs === "active") {
    // They asked, I declined, now I'm opening it myself: that's accepting.
    await openRoom(env, room, me, other);
    return { room, state: "open" };
  }
  const privacy = (await graph.getPrivacy(env, other)).dm;
  if (privacy === "nobody") throw new DmRefused("not_available");
  const follows = privacy === "everyone" ? true : await graph.isFollowing(env, me, other);
  if (privacy === "everyone" || follows) {
    await openRoom(env, room, me, other);
    return { room, state: "open" };
  }
  if (privacy === "followers") throw new DmRefused("not_available");
  return { room, state: "request_new" };
}

/**
 * Sends the one message of a new request. Limits: 10 new requests a day per sender, 3 per pair
 * ever. Notifies the recipient once (`dm_request`).
 */
export async function sendRequest(
  env: Env,
  me: string,
  other: string,
  text: string,
): Promise<DmResult> {
  const { state, room } = await resolveDm(env, me, other);
  if (state === "open" || state === "request_received") return { room, state };
  if (state === "request_sent") throw new DmRefused("request_pending");
  const clean = cleanMessage(text, CHAT_LIMITS.requestTextMax);
  if (clean.problem) throw new DmRefused("bad_text", clean.problem);
  const now = nowSecs();
  const [today, pair] = await env.DB.batch<{ n: number; attempts?: number; status?: string }>([
    env.DB.prepare(
      "SELECT COUNT(*) AS n FROM chat_requests WHERE sender = ? AND updated_at > ?",
    ).bind(me, now - 86_400),
    env.DB.prepare(
      "SELECT 1 AS n, attempts, status FROM chat_requests WHERE sender = ? AND recipient = ?",
    ).bind(me, other),
  ]);
  if ((today?.results[0]?.n ?? 0) >= CHAT_LIMITS.requestsPerDay)
    throw new DmRefused("request_limit");
  const prev = pair?.results[0];
  if (prev?.status === "pending") throw new DmRefused("request_pending");
  if ((prev?.attempts ?? 0) >= CHAT_LIMITS.requestsPerPairEver)
    throw new DmRefused("request_limit");

  await ensureRoom(env, { kind: "dm", ref: dmRef(me, other) });
  const member = env.DB.prepare(
    `INSERT INTO chat_members (room_id, wallet, role, status, invited_by, created_at, updated_at)
     VALUES (?1, ?2, 'member', ?3, ?4, ?5, ?5)
     ON CONFLICT (room_id, wallet) DO UPDATE SET status = ?3, updated_at = ?5`,
  );
  await env.DB.batch([
    member.bind(room, me, "active", null, now),
    member.bind(room, other, "request", me, now),
    env.DB.prepare(
      `INSERT INTO chat_requests (sender, recipient, room_id, status, attempts, created_at, updated_at)
       VALUES (?1, ?2, ?3, 'pending', 1, ?4, ?4)
       ON CONFLICT (sender, recipient) DO UPDATE SET
         status = 'pending', attempts = attempts + 1, updated_at = ?4`,
    ).bind(me, other, room, now),
  ]);
  const stub = chatRoom(env, room);
  await stub.requestMessage(me, clean.text);
  await stub.memberChanged(other, { cw: "read_only" });
  await notifier.notify(env, {
    kind: "dm_request",
    to: other,
    actor: me,
    ref: { type: "chat_room", id: room },
    dedupeKey: `dm_request:${room}:${(prev?.attempts ?? 0) + 1}`,
    data: { url: "/messages/requests" },
  });
  return { room, state: "request_sent" };
}

/** Incoming requests, newest first. */
export async function listRequests(env: Env, me: string) {
  const { results } = await env.DB.prepare(
    `SELECT sender, room_id, updated_at FROM chat_requests
     WHERE recipient = ? AND status = 'pending' ORDER BY updated_at DESC LIMIT 50`,
  )
    .bind(me)
    .all<{ sender: string; room_id: string; updated_at: number }>();
  const blocked = await safety.blockedSet(env, me);
  return results
    .filter((r) => !blocked.has(r.sender))
    .map((r) => ({ from: r.sender, room: r.room_id, at: r.updated_at }));
}

/** Accept or decline a request I received. Decline is silent: the sender is never told. */
export async function answerRequest(
  env: Env,
  me: string,
  room: string,
  accept: boolean,
): Promise<void> {
  const m = await memberOf(env, room, me);
  if (m?.status !== "request") throw new DmRefused("not_available");
  const req = await env.DB.prepare(
    "SELECT sender FROM chat_requests WHERE recipient = ? AND room_id = ?",
  )
    .bind(me, room)
    .first<{ sender: string }>();
  if (!req) throw new DmRefused("not_available");
  if (accept) {
    if (!(await safety.canInteract(env, me, req.sender, "reply")).ok)
      throw new DmRefused("not_available");
    await openRoom(env, room, me, req.sender);
    return;
  }
  const now = nowSecs();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE chat_members SET status = 'declined', updated_at = ? WHERE room_id = ? AND wallet = ?",
    ).bind(now, room, me),
    env.DB.prepare(
      "UPDATE chat_requests SET status = 'declined', updated_at = ? WHERE recipient = ? AND room_id = ?",
    ).bind(now, me, room),
  ]);
  await chatRoom(env, room).memberChanged(me, { gone: true });
}
