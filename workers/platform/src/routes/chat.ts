// Owned by workstream: chat. /api/v1/chat/*: rooms, history, the live socket, DMs and requests,
// groups, read markers, unread counts and settings (docs/adr/0015-chat-room-protocol-persistence-dm-rules.md). With FEATURE_CHAT off
// every route answers 404 and no room object is woken; DMs and groups have their own flags.
//
// Nobody is named by wallet in a response: people are cards (profiles-stats' getProfileCards,
// cut down to ChatPerson), DM rooms are opaque ids, group members are a card and a key.
import {
  announceBody,
  CHAT_LIMITS,
  type ChatPerson,
  type ChatRoomSummary,
  chatSettingsBody,
  createGroupBody,
  dmOpenBody,
  dmRequestBody,
  inviteBody,
  memberRoleBody,
  parseRoomId,
  readBody,
  roomIdFor,
} from "@safecrack/shared/chat";
import { type Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import { hashToken, requireSession, SESSION_COOKIE } from "../auth/session";
import {
  type Access,
  accessFor,
  chatRoom,
  flagOn,
  kindEnabled,
  loadRoom,
  publicKind,
  sessionWallet,
} from "../chat/access";
import { adminWallets, safety } from "../chat/deps";
import { answerRequest, DmRefused, listRequests, resolveDm, sendRequest } from "../chat/dm";
import {
  createGroup,
  GroupRefused,
  invite,
  kick,
  leave,
  listMembers,
  loadGroup,
  respond,
  setRole,
  transfer,
} from "../chat/groups";
import { walletForKey, memberKey } from "../chat/ids";
import { peopleFor } from "../chat/people";
import "../chat/policies";
import { peerOf } from "../chat/dm-pairs";
import { postSystemMessage } from "../chat/rooms";
import { KIND_RULES, receiptsOn, scopeFor } from "../chat/rules";
import type { AppBindings, Env } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit } from "../lib/rate-limit";
import { jsonBody } from "../lib/validate";
import { originAllowed, WindowCounter } from "../realtime/logic";
import { addBlock, blockRefFor } from "../safety/blocks";

export const chatRoutes = new Hono<AppBindings>();

type C = Context<AppBindings>;

/** Per-IP connects in this isolate, checked before a room is reached (as for vault sockets). */
const connects = new WindowCounter(CHAT_LIMITS.connectsPerIpPerMinute, 60_000);
/** Public history pages reused for a few seconds, so polling readers rarely wake a room. */
const historyCache = new Map<string, { at: number; body: string }>();
const HISTORY_CACHE_MS = 3_000;

const notAvailable = (c: C) => errorResponse(c, "not_found", "Not available");
const nowSecs = () => Math.floor(Date.now() / 1000);

chatRoutes.use("/chat/*", async (c, next) => {
  if (!flagOn(c.env.FEATURE_CHAT)) return errorResponse(c, "not_found", "Route not found");
  await next();
});

const dmsOn = (env: Env) => flagOn(env.FEATURE_CHAT_DMS);
const groupsOn = (env: Env) => flagOn(env.FEATURE_CHAT_GROUPS);

/** The room in the URL with this caller's access, or a response to send instead. */
async function roomAccess(c: C, needWallet: boolean): Promise<Access | Response> {
  // Hono has already decoded the path parameter; decoding again turns a stray "%" into a 500.
  const roomId = c.req.param("roomId") ?? "";
  const parsed = parseRoomId(roomId);
  if (!parsed || !kindEnabled(c.env, parsed.kind)) return notAvailable(c);
  const wallet = await sessionWallet(c);
  if (!wallet && (needWallet || KIND_RULES[parsed.kind].membersOnly))
    return errorResponse(c, "unauthorized", "Sign in first");
  const room = await loadRoom(c.env, roomId);
  if (!room) return notAvailable(c);
  const access = await accessFor(c.env, room, wallet);
  if (!access.read) return notAvailable(c);
  return access;
}

type RoomListRow = {
  id: string;
  kind: string;
  ref: string | null;
  title: string | null;
  status: string;
  read_only: number;
  head_seq: number;
  last_message_at: number | null;
  pinned_text: string | null;
  last_read_seq?: number | null;
  my_status?: string | null;
  /** DMs: the pair (server side only; the response carries the other one's card). */
  pa?: string | null;
  pb?: string | null;
};

/** Room row → what the app lists. `peer` is filled in by `withPeers`. */
function summary(r: RoomListRow): ChatRoomSummary {
  const invited = r.my_status === "invited";
  const s: ChatRoomSummary = {
    id: r.id,
    kind: r.kind as ChatRoomSummary["kind"],
    ref: r.ref,
    title: r.title,
    status: r.status as ChatRoomSummary["status"],
    read_only: !!r.read_only,
    // An invitee gets the group's name, not what is said in it.
    head_seq: invited ? 0 : r.head_seq,
    last_message_at: invited ? null : r.last_message_at,
    pinned_text: invited ? null : r.pinned_text,
  };
  if (!invited && r.last_read_seq !== undefined && r.last_read_seq !== null)
    s.unread = Math.max(0, r.head_seq - r.last_read_seq);
  if (r.my_status) s.my_status = r.my_status;
  return s;
}

/** Adds each DM's other player (a card: handle, name, avatar, link; a wallet only if shown). */
async function withPeers(
  env: Env,
  rows: RoomListRow[],
  me: string,
): Promise<{ list: ChatRoomSummary[]; peers: (string | null)[] }> {
  const peerWallets = rows.map((r) =>
    r.kind === "dm" ? ((r.pa === me ? r.pb : r.pa) ?? null) : null,
  );
  const wanted = peerWallets.filter((w): w is string => !!w);
  const people = wanted.length ? await peopleFor(env, wanted, me) : [];
  let next = 0;
  const list = rows.map((r, i) => {
    const s = summary(r);
    if (peerWallets[i]) s.peer = people[next++] as ChatPerson;
    return s;
  });
  return { list, peers: peerWallets };
}

// ------------------------------------------------------------------ rooms

describeRoute({
  method: "get",
  path: "/api/v1/chat/rooms",
  summary: "Public rooms, plus your DMs, groups and community rooms with unread counts",
  tags: ["chat"],
});
chatRoutes.get("/chat/rooms", async (c) => {
  const me = await sessionWallet(c);
  // Public rooms keep no read marker on the server (the browser does), so no unread here.
  const pub = await c.env.DB.prepare(
    `SELECT id, kind, ref, title, status, read_only, head_seq, last_message_at, pinned_text
       FROM chat_rooms
      WHERE kind IN ('global', 'asset', 'vault') AND status != 'closed'
      ORDER BY kind = 'global' DESC, kind = 'asset' DESC, created_at DESC LIMIT 30`,
  ).all<RoomListRow>();
  const rooms = pub.results.map(summary);
  // Global and the asset rooms always show, even before their first message.
  for (const id of ["global", "asset:SOL", "asset:BTC"]) {
    if (!rooms.some((r) => r.id === id)) {
      const p = parseRoomId(id);
      rooms.push(
        summary({
          id,
          kind: p?.kind ?? "global",
          ref: p?.ref ?? null,
          title: null,
          status: "open",
          read_only: 0,
          head_seq: 0,
          last_message_at: null,
          pinned_text: null,
        }),
      );
    }
  }
  if (!me) return c.json({ rooms, mine: [] });
  const kinds = ["'community'", "'tournament'"];
  if (dmsOn(c.env)) kinds.push("'dm'");
  if (groupsOn(c.env)) kinds.push("'group'");
  const own = await c.env.DB.prepare(
    `SELECT r.id, r.kind, r.ref, r.title, r.status, r.read_only, r.head_seq, r.last_message_at,
            r.pinned_text, m.last_read_seq, m.status AS my_status, p.a AS pa, p.b AS pb
       FROM chat_members m JOIN chat_rooms r ON r.id = m.room_id
       LEFT JOIN chat_dm_pairs p ON p.room_id = r.id
      WHERE m.wallet = ?1 AND r.status != 'closed' AND r.kind IN (${kinds.join(", ")})
        AND (m.status = 'active' OR (m.status = 'invited' AND m.created_at > ?2))
      ORDER BY COALESCE(r.last_message_at, r.created_at) DESC LIMIT 100`,
  )
    .bind(me, nowSecs() - CHAT_LIMITS.inviteTtlSecs)
    .all<RoomListRow>();
  const blocked = await safety.blockedSet(c.env, me);
  const kept = own.results.filter((r) => {
    const peer = r.kind === "dm" ? (r.pa === me ? r.pb : r.pa) : null;
    return !(peer && blocked.has(peer));
  });
  const { list } = await withPeers(c.env, kept, me);
  return c.json({ rooms, mine: list });
});

describeRoute({
  method: "get",
  path: "/api/v1/chat/rooms/{roomId}",
  summary: "One room: its state and whether you can write",
  tags: ["chat"],
});
chatRoutes.get("/chat/rooms/:roomId", async (c) => {
  const a = await roomAccess(c, false);
  if (a instanceof Response) return a;
  const s = summary({ ...a.room, last_read_seq: a.member?.last_read_seq ?? null });
  if (a.room.kind === "dm" && a.wallet) {
    const peer = await peerOf(c.env, a.room.id, a.wallet);
    if (peer) s.peer = (await peopleFor(c.env, [peer], a.wallet))[0];
  }
  return c.json({
    room: s,
    can_write: a.refusal === null,
    refusal: a.refusal,
    staff: a.staff,
  });
});

/** DMs and groups: the wallets this reader and the room should not hear from each other. */
async function blockedHeader(env: Env, wallet: string | null, kind: string): Promise<string> {
  if (!wallet || !KIND_RULES[kind as keyof typeof KIND_RULES]?.membersOnly) return "";
  return [...(await safety.blockedSet(env, wallet))].slice(0, 100).join(",");
}

describeRoute({
  method: "get",
  path: "/api/v1/chat/rooms/{roomId}/history",
  summary: "50 messages before `before_seq` (or after `after_seq`), newest last",
  tags: ["chat"],
});
chatRoutes.get("/chat/rooms/:roomId/history", async (c) => {
  const a = await roomAccess(c, false);
  if (a instanceof Response) return a;
  const qs = new URLSearchParams();
  for (const k of ["before_seq", "after_seq"]) {
    const v = c.req.query(k);
    if (v !== undefined) {
      if (!/^\d{1,12}$/.test(v)) return errorResponse(c, "bad_request", `Bad ${k}`);
      qs.set(k, v);
    }
  }
  const key = `${a.room.id}?${qs}`;
  const cacheable = publicKind(a.room.kind);
  const hit = cacheable ? historyCache.get(key) : undefined;
  if (hit && Date.now() - hit.at < HISTORY_CACHE_MS)
    return c.body(hit.body, 200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
  const headers = new Headers();
  const blocked = await blockedHeader(c.env, a.wallet, a.room.kind);
  if (blocked) headers.set("x-chat-blocked", blocked);
  const res = await chatRoom(c.env, a.room.id).fetch(
    new Request(`https://chat-room/history?${qs}`, { headers }),
  );
  const body = await res.text();
  if (cacheable && res.ok) {
    if (historyCache.size > 200) historyCache.clear();
    historyCache.set(key, { at: Date.now(), body });
  }
  return c.body(body, res.ok ? 200 : 503, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
});

describeRoute({
  method: "get",
  path: "/api/v1/chat/rooms/{roomId}/ws",
  summary: "Live room (WebSocket). Public rooms are readable signed out; writing needs a session",
  tags: ["chat"],
});
chatRoutes.get("/chat/rooms/:roomId/ws", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket")
    return errorResponse(c, "bad_request", "Expected a WebSocket upgrade");
  const extra = (c.env as Env & { REALTIME_ORIGINS?: string }).REALTIME_ORIGINS;
  if (!originAllowed(c.req.header("origin") ?? null, c.req.url, extra))
    return errorResponse(c, "forbidden", "Origin not allowed");
  if (!connects.hit(c.req.header("cf-connecting-ip") ?? "local", Date.now()))
    return errorResponse(c, "rate_limited", "Too many connects, slow down");
  const a = await roomAccess(c, false);
  if (a instanceof Response) return a;
  // The room trusts these headers; anything a client sent under x-chat-* is dropped first.
  const headers = new Headers();
  for (const [k, v] of c.req.raw.headers)
    if (!k.toLowerCase().startsWith("x-chat-")) headers.set(k, v);
  if (a.wallet) {
    headers.set("x-chat-wallet", a.wallet);
    // The room re-checks the session every few minutes, so a logout ends the socket too.
    const token = getCookie(c, SESSION_COOKIE);
    if (token) headers.set("x-chat-sid", await hashToken(token));
  }
  headers.set("x-chat-write", a.refusal ?? "");
  headers.set("x-chat-status", a.room.status);
  headers.set("x-chat-readonly", a.room.read_only ? "1" : "0");
  headers.set("x-chat-read", String(a.member?.last_read_seq ?? 0));
  if (a.staff) headers.set("x-chat-staff", "1");
  const blocked = await blockedHeader(c.env, a.wallet, a.room.kind);
  if (blocked) headers.set("x-chat-blocked", blocked);
  if (KIND_RULES[a.room.kind].receipts && a.wallet) {
    let on = true;
    if (a.room.kind === "group") {
      const g = await loadGroup(c.env, a.room.ref ?? "");
      on = receiptsOn("group", g?.member_count ?? 0);
    }
    if (on) {
      const pref = await c.env.DB.prepare(
        "SELECT read_receipts FROM chat_settings WHERE wallet = ?",
      )
        .bind(a.wallet)
        .first<{ read_receipts: number }>();
      on = pref?.read_receipts !== 0;
    }
    if (!on) headers.set("x-chat-receipts", "0");
  }
  return chatRoom(c.env, a.room.id).fetch(
    new Request("https://chat-room/ws", { method: "GET", headers }),
  );
});

describeRoute({
  method: "post",
  path: "/api/v1/chat/rooms/{roomId}/read",
  summary: "Read marker for clients without a socket (DMs and groups; public rooms keep it local)",
  tags: ["chat"],
});
chatRoutes.post("/chat/rooms/:roomId/read", requireSession, jsonBody(readBody), async (c) => {
  const a = await roomAccess(c, true);
  if (a instanceof Response) return a;
  // Public rooms keep no marker on the server: one D1 write per reader per flush would be most
  // of the day's budget. The app keeps its own (localStorage).
  if (!KIND_RULES[a.room.kind].membersOnly) return c.json({ ok: true, local: true });
  // Six a minute per reader and room, counted by the rate-limit object so it holds everywhere.
  try {
    await rateLimit(c.env, `chat:read:${a.wallet}:${a.room.id}`, 6, 60);
  } catch (err) {
    if (err instanceof ApiException && err.code === "rate_limited")
      return c.json({ ok: true, skipped: true });
    throw err;
  }
  // The room's own head, not D1's copy (up to 30 s old), so a polling reader reaches 0 unread.
  const head = await chatRoom(c.env, a.room.id).headSeqNow();
  const upto = Math.min(c.req.valid("json").upto, head);
  await c.env.DB.prepare(
    `UPDATE chat_members SET last_read_seq = MAX(last_read_seq, ?1), updated_at = ?2
      WHERE room_id = ?3 AND wallet = ?4`,
  )
    .bind(upto, nowSecs(), a.room.id, a.wallet)
    .run();
  return c.json({ ok: true });
});

describeRoute({
  method: "post",
  path: "/api/v1/chat/rooms/{roomId}/announce",
  summary: "Post an announcement as the room (staff, group owners and admins, community mods)",
  tags: ["chat"],
});
chatRoutes.post(
  "/chat/rooms/:roomId/announce",
  requireSession,
  jsonBody(announceBody),
  async (c) => {
    const a = await roomAccess(c, true);
    if (a instanceof Response) return a;
    if (!a.staff) return errorResponse(c, "forbidden", "Only the room's admins can announce");
    const { text, pinned } = c.req.valid("json");
    // An announcement is text everybody in the room reads: it passes the same checks a message does
    // (the staff member's own sanctions, and the content check on the text).
    const scope = scopeFor(a.room.kind, a.room.ref);
    const may = await safety.canPostIn(c.env, a.wallet as string, scope, "message");
    if (!may.ok) return errorResponse(c, "forbidden", "You can't post right now");
    const check = await safety.checkContent(c.env, {
      wallet: a.wallet as string,
      scope,
      kind: "message",
      text,
    });
    if (check.verdict !== "allow")
      return errorResponse(c, "bad_request", "That text can't be posted here");
    await postSystemMessage(c.env, a.room.id, text, { pinned });
    return c.json({ ok: true });
  },
);

describeRoute({
  method: "delete",
  path: "/api/v1/chat/rooms/{roomId}/messages/{seq}",
  summary: "Delete a message: your own, or any as the room's admin",
  tags: ["chat"],
});
chatRoutes.delete("/chat/rooms/:roomId/messages/:seq", requireSession, async (c) => {
  const a = await roomAccess(c, true);
  if (a instanceof Response) return a;
  const seq = Number(c.req.param("seq"));
  if (!Number.isInteger(seq) || seq < 1) return errorResponse(c, "bad_request", "Bad seq");
  const room = chatRoom(c.env, a.room.id);
  const msg = await room.getMessage(seq);
  if (!msg) return notAvailable(c);
  await rateLimit(c.env, `chat:msg-delete:${a.wallet}`, 120, 3600);
  const own = msg.from === a.wallet;
  if (!own && !a.staff)
    return errorResponse(c, "forbidden", "You can only delete your own messages");
  // An author deleting their own message keeps nothing; an admin's removal keeps the original
  // for moderators (restore, reports) until retention drops it.
  await room.remove(seq, false, { dropOriginal: own });
  return c.json({ ok: true });
});

describeRoute({
  method: "post",
  path: "/api/v1/chat/rooms/{roomId}/messages/{seq}/block",
  summary: "Block the author of a message, without learning who they are",
  tags: ["chat"],
});
chatRoutes.post("/chat/rooms/:roomId/messages/:seq/block", requireSession, async (c) => {
  const a = await roomAccess(c, true);
  if (a instanceof Response) return a;
  const seq = Number(c.req.param("seq"));
  if (!Number.isInteger(seq) || seq < 1) return errorResponse(c, "bad_request", "Bad seq");
  const msg = await chatRoom(c.env, a.room.id).getMessage(seq);
  if (!msg || msg.from === a.wallet || msg.from === "system") return notAvailable(c);
  await rateLimit(c.env, `blocks:${a.wallet}`, 20, 3600);
  const blocker = a.wallet as string;
  await addBlock(c.env, blocker, msg.from, nowSecs());
  return c.json({ ok: true, ref: await blockRefFor(c.env, blocker, msg.from) });
});

// ------------------------------------------------------------------ unread and settings

describeRoute({
  method: "get",
  path: "/api/v1/chat/unread",
  summary:
    "Unread messages per DM and group (head_seq minus your read marker) and pending requests",
  tags: ["chat"],
});
chatRoutes.get("/chat/unread", requireSession, async (c) => {
  const me = c.var.wallet as string;
  const [rooms, reqs] = await c.env.DB.batch<{
    room_id?: string;
    kind?: string;
    unread?: number;
    n?: number;
  }>([
    c.env.DB.prepare(
      `SELECT m.room_id, r.kind, r.head_seq - m.last_read_seq AS unread
         FROM chat_members m JOIN chat_rooms r ON r.id = m.room_id
        WHERE m.wallet = ? AND m.status = 'active' AND r.status != 'closed'
          AND r.head_seq > m.last_read_seq
        ORDER BY r.last_message_at DESC LIMIT 20`,
    ).bind(me),
    c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM chat_requests WHERE recipient = ? AND status = 'pending'",
    ).bind(me),
  ]);
  const top = (rooms?.results ?? []).filter(
    (r) => (r.kind !== "dm" || dmsOn(c.env)) && (r.kind !== "group" || groupsOn(c.env)),
  );
  return c.json({
    total: top.reduce((n, r) => n + (r.unread ?? 0), 0),
    rooms: top.map((r) => ({ room: r.room_id, unread: r.unread })),
    requests: dmsOn(c.env) ? (reqs?.results[0]?.n ?? 0) : 0,
  });
});

chatRoutes.get("/chat/settings", requireSession, async (c) => {
  const row = await c.env.DB.prepare("SELECT read_receipts FROM chat_settings WHERE wallet = ?")
    .bind(c.var.wallet)
    .first<{ read_receipts: number }>();
  return c.json({ read_receipts: row?.read_receipts !== 0 });
});

chatRoutes.put("/chat/settings", requireSession, jsonBody(chatSettingsBody), async (c) => {
  const { read_receipts } = c.req.valid("json");
  await rateLimit(c.env, `chat:settings:${c.var.wallet}`, 10, 3600);
  await c.env.DB.prepare(
    `INSERT INTO chat_settings (wallet, read_receipts, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (wallet) DO UPDATE SET read_receipts = ?2, updated_at = ?3`,
  )
    .bind(c.var.wallet, read_receipts ? 1 : 0, nowSecs())
    .run();
  return c.json({ read_receipts });
});

// ------------------------------------------------------------------ direct messages

const dmGuard = async (c: C, next: () => Promise<void>) => {
  if (!dmsOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  await next();
};

function dmError(c: C, err: unknown): Response {
  if (!(err instanceof DmRefused)) throw err;
  if (err.code === "request_pending")
    return errorResponse(c, "conflict", "Waiting for them to accept", { reason: err.code });
  if (err.code === "request_limit")
    return errorResponse(c, "rate_limited", "You've sent a lot of requests. Try again tomorrow", {
      reason: err.code,
    });
  if (err.code === "bad_text")
    return errorResponse(c, "bad_request", "Message requests are 1 to 300 characters", {
      reason: err.message,
    });
  if (err.code === "blocked_content")
    return errorResponse(c, "bad_request", "That message can't be sent", { reason: err.code });
  if (err.code === "sanctioned" || err.code === "guidelines")
    return errorResponse(c, "forbidden", "You can't send messages right now", {
      reason: err.code,
    });
  return notAvailable(c);
}

describeRoute({
  method: "post",
  path: "/api/v1/chat/dm",
  summary:
    "Find or open the DM with a wallet or handle (in the body): open, request_new, request_sent or request_received",
  tags: ["chat"],
});
chatRoutes.post("/chat/dm", dmGuard, requireSession, jsonBody(dmOpenBody), async (c) => {
  try {
    // Opening a DM writes rows, so it is limited like any write: 60 an hour per player.
    await rateLimit(c.env, `chat:dm-open:${c.var.wallet}`, 60, 3600);
    return c.json(await resolveDm(c.env, c.var.wallet as string, c.req.valid("json").who));
  } catch (err) {
    return dmError(c, err);
  }
});

describeRoute({
  method: "post",
  path: "/api/v1/chat/dm/request",
  summary: "Send a message request (one message, up to 300 characters)",
  tags: ["chat"],
});
chatRoutes.post("/chat/dm/request", dmGuard, requireSession, jsonBody(dmRequestBody), async (c) => {
  try {
    await rateLimit(c.env, `chat:dm-request:${c.var.wallet}`, 30, 3600);
    const { who, text } = c.req.valid("json");
    return c.json(await sendRequest(c.env, c.var.wallet as string, who, text));
  } catch (err) {
    return dmError(c, err);
  }
});

chatRoutes.get("/chat/requests", dmGuard, requireSession, async (c) =>
  c.json({ requests: await listRequests(c.env, c.var.wallet as string) }),
);

for (const [path, accept] of [
  ["accept", true],
  ["decline", false],
] as const) {
  chatRoutes.post(`/chat/requests/:roomId/${path}`, dmGuard, requireSession, async (c) => {
    try {
      await rateLimit(c.env, `chat:request-answer:${c.var.wallet}`, 60, 3600);
      await answerRequest(c.env, c.var.wallet as string, c.req.param("roomId"), accept);
      return c.json({ ok: true });
    } catch (err) {
      return dmError(c, err);
    }
  });
}

// ------------------------------------------------------------------ groups

const groupGuard = async (c: C, next: () => Promise<void>) => {
  if (!groupsOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  await next();
};

async function groupCall(c: C, fn: () => Promise<unknown>): Promise<Response> {
  try {
    const out = await fn();
    return c.json(out ?? { ok: true });
  } catch (err) {
    if (err instanceof GroupRefused) {
      const code =
        err.code === "limit"
          ? "conflict"
          : err.code === "sanctioned" || err.code === "guidelines"
            ? "forbidden"
            : err.code;
      return errorResponse(c, code, err.message, { reason: err.code });
    }
    throw err;
  }
}

/** A group as a response: no owner wallet (the owner is a member like the rest). */
const publicGroup = (g: {
  id: string;
  name: string;
  about: string | null;
  member_count: number;
}) => ({
  id: g.id,
  name: g.name,
  about: g.about,
  member_count: g.member_count,
});

describeRoute({
  method: "post",
  path: "/api/v1/chat/groups",
  summary: "Create a private group (up to 5 owned, 50 members each)",
  tags: ["chat"],
});
chatRoutes.post("/chat/groups", groupGuard, requireSession, jsonBody(createGroupBody), (c) =>
  groupCall(c, async () => {
    await rateLimit(c.env, `chat:group-create:${c.var.wallet}`, 10, 3600);
    const g = await createGroup(c.env, c.var.wallet as string, c.req.valid("json"));
    return { group: publicGroup(g), room: roomIdFor("group", g.id) };
  }),
);

chatRoutes.get("/chat/groups/:id", groupGuard, requireSession, async (c) => {
  const id = c.req.param("id");
  let g: Awaited<ReturnType<typeof loadGroup>>;
  try {
    g = await loadGroup(c.env, id);
  } catch {
    return notAvailable(c);
  }
  if (!g) return notAvailable(c);
  const me = c.var.wallet as string;
  const members = await listMembers(c.env, id);
  const mine = members.find((m) => m.wallet === me);
  if (!mine && !adminWallets(c.env).has(me)) return notAvailable(c);
  // An invitee sees the group's name and size, and who it is from, not who else is in it.
  const shown = mine?.status === "active" ? members : [];
  const people = await peopleFor(
    c.env,
    shown.map((m) => m.wallet),
    me,
  );
  const list = await Promise.all(
    shown.map(async (m, i) => ({
      key: await memberKey(c.env, id, m.wallet),
      role: m.role,
      status: m.status,
      you: m.wallet === me,
      person: people[i] as ChatPerson,
    })),
  );
  return c.json({
    group: publicGroup(g),
    room: roomIdFor("group", id),
    me: mine ? { role: mine.role, status: mine.status } : null,
    members: list,
  });
});

/** The wallet a member key names in this group (the caller must belong to it). */
async function memberFromKey(c: C, groupId: string, key: string): Promise<string> {
  const members = await listMembers(c.env, groupId);
  const wallet = await walletForKey(
    c.env,
    groupId,
    key,
    members.map((m) => m.wallet),
  );
  if (!wallet) throw new GroupRefused("not_found", "Not in the group");
  return wallet;
}

chatRoutes.post("/chat/groups/:id/invite", groupGuard, requireSession, jsonBody(inviteBody), (c) =>
  groupCall(c, async () => {
    await rateLimit(c.env, `chat:invite:${c.var.wallet}`, 60, 3600);
    await invite(c.env, c.var.wallet as string, c.req.param("id"), c.req.valid("json").who);
    return { invited: true };
  }),
);
chatRoutes.post("/chat/groups/:id/accept", groupGuard, requireSession, (c) =>
  groupCall(c, async () => {
    await rateLimit(c.env, `chat:group-act:${c.var.wallet}`, 60, 3600);
    return respond(c.env, c.var.wallet as string, c.req.param("id"), true);
  }),
);
chatRoutes.post("/chat/groups/:id/decline", groupGuard, requireSession, (c) =>
  groupCall(c, async () => {
    await rateLimit(c.env, `chat:group-act:${c.var.wallet}`, 60, 3600);
    return respond(c.env, c.var.wallet as string, c.req.param("id"), false);
  }),
);
chatRoutes.post("/chat/groups/:id/leave", groupGuard, requireSession, (c) =>
  groupCall(c, async () => {
    await rateLimit(c.env, `chat:group-act:${c.var.wallet}`, 60, 3600);
    return leave(c.env, c.var.wallet as string, c.req.param("id"));
  }),
);
chatRoutes.post("/chat/groups/:id/members/:member/remove", groupGuard, requireSession, (c) =>
  groupCall(c, async () => {
    await rateLimit(c.env, `chat:group-admin:${c.var.wallet}`, 120, 3600);
    return kick(
      c.env,
      c.var.wallet as string,
      c.req.param("id"),
      await memberFromKey(c, c.req.param("id"), c.req.param("member")),
    );
  }),
);
chatRoutes.post(
  "/chat/groups/:id/members/:member/role",
  groupGuard,
  requireSession,
  jsonBody(memberRoleBody),
  (c) =>
    groupCall(c, async () => {
      await rateLimit(c.env, `chat:group-admin:${c.var.wallet}`, 120, 3600);
      return setRole(
        c.env,
        c.var.wallet as string,
        c.req.param("id"),
        await memberFromKey(c, c.req.param("id"), c.req.param("member")),
        c.req.valid("json").role,
      );
    }),
);
chatRoutes.post("/chat/groups/:id/transfer/:member", groupGuard, requireSession, (c) =>
  groupCall(c, async () => {
    await rateLimit(c.env, `chat:group-admin:${c.var.wallet}`, 120, 3600);
    return transfer(
      c.env,
      c.var.wallet as string,
      c.req.param("id"),
      await memberFromKey(c, c.req.param("id"), c.req.param("member")),
    );
  }),
);
