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
import { dmRoomFor, findDmRoom, REQUEST_RESERVATION_SECS } from "./dm-pairs";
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
  const minTime = now - 86_400;
  const previous = env.DB.prepare(
    "SELECT status, room_id, attempts FROM chat_requests WHERE sender = ? AND recipient = ?",
  ).bind(me, other);
  type Attempt = { status: string; room_id: string; attempts: number };
  const existing = await previous.first<Attempt>();
  // A retry can finish a reservation even after the sender reaches the daily cap.
  if (existing?.status !== "preparing") {
    const today = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM chat_requests WHERE sender = ? AND updated_at > ?",
    )
      .bind(me, minTime)
      .first<{ n: number }>();
    if ((today?.n ?? 0) >= CHAT_LIMITS.requestsPerDay) throw new DmRefused("request_limit");
  }

  const room = await dmRoomFor(env, me, other);
  await ensureRoom(env, { kind: "dm", ref: room.slice(3) });
  // Claim the limits in D1 before writing text. Preparing requests have no members and
  // are invisible to the recipient. Retries resume the same attempt, including across workers.
  const claimed =
    existing?.status === "preparing" && existing.room_id === room
      ? existing
      : await env.DB.prepare(
          `INSERT INTO chat_requests (sender, recipient, room_id, status, attempts, created_at, updated_at)
         SELECT ?1, ?2, ?3, 'preparing', 1, ?4, ?4
          WHERE (SELECT COUNT(*) FROM chat_requests WHERE sender = ?1 AND updated_at > ?5) < ?6
            AND COALESCE((SELECT attempts FROM chat_requests WHERE sender = ?1 AND recipient = ?2), 0) < ?7
            AND NOT EXISTS (SELECT 1 FROM chat_requests WHERE sender = ?2 AND recipient = ?1
                             AND room_id = ?3 AND status IN ('preparing', 'pending'))
            AND EXISTS (SELECT 1 FROM chat_rooms WHERE id = ?3 AND status = 'open')
            AND NOT EXISTS (SELECT 1 FROM chat_members WHERE room_id = ?3 AND wallet = ?2
                             AND status IN ('active', 'removed'))
            AND NOT EXISTS (SELECT 1 FROM blocks WHERE (blocker = ?1 AND blocked = ?2)
                             OR (blocker = ?2 AND blocked = ?1))
         ON CONFLICT (sender, recipient) DO UPDATE SET
           status = 'preparing', room_id = excluded.room_id, attempts = attempts + 1,
           updated_at = excluded.updated_at
         WHERE chat_requests.status IN ('accepted', 'declined')
         RETURNING status, room_id, attempts`,
        )
          .bind(
            me,
            other,
            room,
            now,
            minTime,
            CHAT_LIMITS.requestsPerDay,
            CHAT_LIMITS.requestsPerPairEver,
          )
          .first<Attempt>();
  const reservation = claimed ?? (await previous.first<Attempt>());
  if (reservation?.status !== "preparing" || reservation.room_id !== room) {
    if (reservation?.status === "pending") throw new DmRefused("request_pending");
    if ((reservation?.attempts ?? 0) >= CHAT_LIMITS.requestsPerPairEver)
      throw new DmRefused("request_limit");
    const used = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM chat_requests WHERE sender = ? AND updated_at > ?",
    )
      .bind(me, minTime)
      .first<{ n: number }>();
    if ((used?.n ?? 0) >= CHAT_LIMITS.requestsPerDay) throw new DmRefused("request_limit");
    throw new DmRefused("not_available");
  }

  const attempt = reservation.attempts;
  const stub = chatRoom(env, room);
  // If this attempt is never published, the retention tick wakes the room after the reservation
  // lapses, drops the unseen text and gives the attempt back.
  await env.DB.prepare(
    "UPDATE chat_rooms SET prune_at = MIN(COALESCE(prune_at, ?1), ?1) WHERE id = ?2",
  )
    .bind(now + REQUEST_RESERVATION_SECS + 1, room)
    .run();
  if (!(await stub.requestMessage(me, other, clean.text, attempt))) {
    const row = await previous.first<Attempt>();
    if (row?.status === "pending") throw new DmRefused("request_pending");
    throw new DmRefused("not_available");
  }

  // Publish the request and both memberships together after the room confirms it has the
  // message. The predicates prevent a concurrent accept, block or retry from resurrecting it.
  const mayPublish = `status = 'preparing' AND chat_requests.updated_at > ?9
    AND EXISTS (SELECT 1 FROM chat_dm_pairs WHERE room_id = ?3)
    AND EXISTS (SELECT 1 FROM chat_rooms WHERE id = ?3 AND status = 'open')
    AND NOT EXISTS (SELECT 1 FROM blocks WHERE (blocker = ?1 AND blocked = ?2)
      OR (blocker = ?2 AND blocked = ?1))`;
  const member = env.DB.prepare(
    `INSERT INTO chat_members (room_id, wallet, role, status, invited_by, created_at, updated_at)
     SELECT ?3, ?5, 'member', ?6, ?7, ?8, ?8 WHERE EXISTS (
       SELECT 1 FROM chat_requests WHERE sender = ?1 AND recipient = ?2 AND room_id = ?3
        AND attempts = ?4 AND ${mayPublish})
     ON CONFLICT (room_id, wallet) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
  );
  const cutoff = nowSecs() - REQUEST_RESERVATION_SECS;
  const [, , published] = await env.DB.batch([
    member.bind(me, other, room, attempt, me, "active", null, now, cutoff),
    member.bind(me, other, room, attempt, other, "request", me, now, cutoff),
    env.DB.prepare(
      `UPDATE chat_requests SET status = 'pending' WHERE sender = ?1 AND recipient = ?2
        AND room_id = ?3 AND attempts = ?4 AND ${mayPublish.replace("?9", "?5")}`,
    ).bind(me, other, room, attempt, cutoff),
  ]);
  if (!published?.meta.changes) {
    const row = await previous.first<Attempt>();
    if (row?.status === "pending") throw new DmRefused("request_pending");
    throw new DmRefused("not_available");
  }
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
