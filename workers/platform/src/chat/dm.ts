// Owned by workstream: chat. Direct messages and message requests (F5.2.17 to 22, P09.05).
// Rules in docs/research/dm-requests-and-harassment.md and ADR 0015:
//   recipient privacy  | the recipient follows the sender | otherwise
//   everyone           | open                             | open
//   followers          | open (the sender follows them)   | not available
//   requests (default) | open                             | request: one message, 300 chars
//   nobody / blocked   | not available                    | not available
// Every refusal looks the same ("not available"), so a block or a privacy setting reveals nothing.
// Nobody is named by wallet in a response, a URL or a room id (rooms are `dm:<opaque>`).
import {
  CHAT_LIMITS,
  type ChatPerson,
  cleanMessage,
  type DmState,
  isWallet,
} from "@safecrack/shared/chat";
import type { Env } from "../lib/env";
import { chatRoom, memberOf } from "./access";
import { graph, notifier, safety } from "./deps";
import { dmRoomFor, findDmRoom } from "./dm-pairs";
import { peopleFor, walletForWho } from "./people";
import { ensureRoom } from "./rooms";

export type { DmState };

export interface DmResult {
  /** The DM room id; empty while a request still has to be sent (no room exists yet). */
  room: string;
  state: DmState;
}

const nowSecs = () => Math.floor(Date.now() / 1000);

export class DmRefused extends Error {
  constructor(
    readonly code:
      | "not_available"
      | "request_pending"
      | "request_limit"
      | "bad_text"
      | "sanctioned"
      | "guidelines"
      | "blocked_content",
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
async function openRoom(env: Env, me: string, other: string): Promise<string> {
  const room = await dmRoomFor(env, me, other);
  await ensureRoom(env, { kind: "dm", ref: room.slice(3) });
  const now = nowSecs();
  const member = env.DB.prepare(
    `INSERT INTO chat_members (room_id, wallet, role, status, created_at, updated_at)
     VALUES (?1, ?2, 'member', 'active', ?3, ?3)
     ON CONFLICT (room_id, wallet) DO UPDATE SET status = 'active', updated_at = ?3`,
  );
  await env.DB.batch([
    member.bind(room, me, now),
    member.bind(room, other, now),
    env.DB.prepare(
      `UPDATE chat_requests SET status = 'accepted', updated_at = ?2
       WHERE room_id = ?1 AND status != 'accepted'`,
    ).bind(room, now),
  ]);
  const stub = chatRoom(env, room);
  await stub.clearRequest();
  await stub.memberChanged(me, { cw: "" });
  await stub.memberChanged(other, { cw: "" });
  return room;
}

async function resolveWallet(env: Env, me: string, other: string): Promise<DmResult> {
  if (!(await safety.canInteract(env, me, other, "dm")).ok) throw new DmRefused("not_available");
  const found = await findDmRoom(env, me, other);
  const members = found ? await rows(env, found) : new Map<string, string>();
  const room = found ?? "";
  const mine = members.get(me);
  const theirs = members.get(other);
  if (mine === "active" && theirs === "active") return { room, state: "open" };
  if (mine === "active" && (theirs === "request" || theirs === "declined"))
    return { room, state: "request_sent" }; // a decline is silent: still "sent"
  if (mine === "request") return { room, state: "request_received" };
  if (mine === "declined" && theirs === "active") {
    // They asked, I declined, now I'm opening it myself: that's accepting.
    return { room: await openRoom(env, me, other), state: "open" };
  }
  const privacy = (await graph.getPrivacy(env, other)).dm;
  if (privacy === "nobody") throw new DmRefused("not_available");
  // `followers` was checked by canInteract (the sender follows them). With `requests`, someone
  // the recipient follows doesn't need a request; a stranger, or someone who only follows the
  // recipient, does (following is one-way and anyone can do it).
  const open =
    privacy === "everyone" || privacy === "followers" || (await graph.isFollowing(env, other, me));
  if (open) return { room: await openRoom(env, me, other), state: "open" };
  return { room: "", state: "request_new" };
}

/**
 * Finds the DM between `me` and `who` (a wallet or a handle), or opens it when the recipient's
 * privacy allows a direct chat. A pair that needs a request gets `request_new` and nothing is
 * written until sendRequest. Throws DmRefused("not_available") for self, an unknown or private
 * handle, a block, `nobody`, or `followers` from a non-follower.
 */
export async function resolveDm(env: Env, me: string, who: string): Promise<DmResult> {
  const other = await walletForWho(env, who, me);
  if (!other || other === me) throw new DmRefused("not_available");
  return resolveWallet(env, me, other);
}

/**
 * Sends the one message of a new request. Checked like any message: sanctions, guidelines and
 * the scope policy, then the content check. Limits: 10 new requests a day per sender, 3 per pair
 * ever, enforced by one conditional write so parallel requests can't pass together. Notifies the
 * recipient once (`dm_request`).
 */
export async function sendRequest(
  env: Env,
  me: string,
  who: string,
  text: string,
): Promise<DmResult> {
  const other = await walletForWho(env, who, me);
  if (!other || other === me) throw new DmRefused("not_available");
  const { state, room: known } = await resolveWallet(env, me, other);
  if (state === "open" || state === "request_received") return { room: known, state };
  if (state === "request_sent") throw new DmRefused("request_pending");
  const clean = cleanMessage(text, CHAT_LIMITS.requestTextMax);
  if (clean.problem) throw new DmRefused("bad_text", clean.problem);

  const scope = { kind: "dm" } as const;
  const may = await safety.canPostIn(env, me, scope, "message");
  if (!may.ok)
    throw new DmRefused(
      may.reason === "sanctioned"
        ? "sanctioned"
        : may.reason === "guidelines"
          ? "guidelines"
          : "not_available",
    );
  const verdict = await safety.checkContent(env, {
    wallet: me,
    scope,
    kind: "message",
    text: clean.text,
  });
  // A held request is not delivered either: there is nobody to hold it for but the recipient.
  if (verdict.verdict !== "allow") throw new DmRefused("blocked_content");

  const now = nowSecs();
  // Cheap early refusal, so a sender at the limit doesn't make a room per target.
  const today = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM chat_requests WHERE sender = ? AND updated_at > ?",
  )
    .bind(me, now - 86_400)
    .first<{ n: number }>();
  if ((today?.n ?? 0) >= CHAT_LIMITS.requestsPerDay) throw new DmRefused("request_limit");

  const room = await dmRoomFor(env, me, other);
  await ensureRoom(env, { kind: "dm", ref: room.slice(3) });
  // The limits, the request and both member rows are one batch (one transaction): either the
  // request exists with its two rows, or nothing was written. The count and the write are one
  // statement, so two parallel requests can't both pass the limits.
  const member = env.DB.prepare(
    `INSERT INTO chat_members (room_id, wallet, role, status, invited_by, created_at, updated_at)
     SELECT ?1, ?2, 'member', ?3, ?4, ?5, ?5
      WHERE EXISTS (SELECT 1 FROM chat_requests
                     WHERE sender = ?6 AND recipient = ?7 AND room_id = ?1
                       AND status = 'pending' AND updated_at = ?5)
     ON CONFLICT (room_id, wallet) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
  );
  const [claimed] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO chat_requests (sender, recipient, room_id, status, attempts, created_at, updated_at)
       SELECT ?1, ?2, ?3, 'pending', 1, ?4, ?4
        WHERE (SELECT COUNT(*) FROM chat_requests WHERE sender = ?1 AND updated_at > ?5) < ?6
          AND COALESCE((SELECT attempts FROM chat_requests WHERE sender = ?1 AND recipient = ?2), 0) < ?7
       ON CONFLICT (sender, recipient) DO UPDATE SET
         status = 'pending', room_id = excluded.room_id, attempts = attempts + 1, updated_at = ?4
         WHERE chat_requests.status != 'pending'`,
    ).bind(
      me,
      other,
      room,
      now,
      now - 86_400,
      CHAT_LIMITS.requestsPerDay,
      CHAT_LIMITS.requestsPerPairEver,
    ),
    member.bind(room, me, "active", null, now, me, other),
    member.bind(room, other, "request", me, now, me, other),
  ]);
  if (!claimed?.meta.changes) {
    const row = await env.DB.prepare(
      "SELECT status FROM chat_requests WHERE sender = ? AND recipient = ?",
    )
      .bind(me, other)
      .first<{ status: string }>();
    throw new DmRefused(row?.status === "pending" ? "request_pending" : "request_limit");
  }
  const attempt =
    (
      await env.DB.prepare("SELECT attempts FROM chat_requests WHERE sender = ? AND recipient = ?")
        .bind(me, other)
        .first<{ attempts: number }>()
    )?.attempts ?? 1;

  const stub = chatRoom(env, room);
  await stub.requestMessage(me, clean.text, attempt);
  await stub.memberChanged(other, { cw: "read_only" });
  await notifier.notify(env, {
    kind: "dm_request",
    to: other,
    actor: me,
    ref: { type: "chat_room", id: room },
    dedupeKey: `dm_request:${room}:${attempt}`,
    data: { url: "/messages/requests" },
  });
  return { room, state: "request_sent" };
}

export interface IncomingRequest {
  from: ChatPerson;
  room: string;
  at: number;
}

/** Incoming requests, newest first, with the sender as they chose to show themselves. */
export async function listRequests(env: Env, me: string): Promise<IncomingRequest[]> {
  const { results } = await env.DB.prepare(
    `SELECT sender, room_id, updated_at FROM chat_requests
     WHERE recipient = ? AND status = 'pending' ORDER BY updated_at DESC LIMIT 50`,
  )
    .bind(me)
    .all<{ sender: string; room_id: string; updated_at: number }>();
  const blocked = await safety.blockedSet(env, me);
  const shown = results.filter((r) => !blocked.has(r.sender));
  const people = await peopleFor(
    env,
    shown.map((r) => r.sender),
    me,
  );
  return shown.map((r, i) => ({
    from: people[i] as ChatPerson,
    room: r.room_id,
    at: r.updated_at,
  }));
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
  if (!req || !isWallet(req.sender)) throw new DmRefused("not_available");
  if (accept) {
    if (!(await safety.canInteract(env, me, req.sender, "reply")).ok)
      throw new DmRefused("not_available");
    await openRoom(env, me, req.sender);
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
