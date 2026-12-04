// Owned by workstream: chat. /api/v1/chat/*: rooms, history, the live socket, DMs and requests,
// groups, read markers, unread counts and settings (docs/adr/0015-chat.md). With FEATURE_CHAT off
// every route answers 404 and no room object is woken; DMs and groups have their own flags.
import {
  announceBody,
  CHAT_LIMITS,
  type ChatRoomSummary,
  chatSettingsBody,
  createGroupBody,
  dmMembers,
  dmRequestBody,
  inviteBody,
  isWallet,
  memberRoleBody,
  parseRoomId,
  readBody,
  roomIdFor,
} from "@safecrack/shared/chat";
import { type Context, Hono } from "hono";
import { requireSession } from "../auth/session";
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
import "../chat/policies";
import { postSystemMessage } from "../chat/rooms";
import { KIND_RULES, receiptsOn } from "../chat/rules";
import type { AppBindings, Env } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { jsonBody } from "../lib/validate";
import { originAllowed, WindowCounter } from "../realtime/logic";

export const chatRoutes = new Hono<AppBindings>();

type C = Context<AppBindings>;

/** Per-IP connects in this isolate, checked before a room is reached (as for vault sockets). */
const connects = new WindowCounter(CHAT_LIMITS.connectsPerIpPerMinute, 60_000);
/** Read markers over HTTP (polling clients): a few a minute per wallet is plenty. */
const readMarks = new WindowCounter(6, 60_000);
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
  const roomId = decodeURIComponent(c.req.param("roomId") ?? "");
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

/** Room row → what the app lists. */
function summary(
  r: {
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
  },
  me: string | null,
): ChatRoomSummary {
  const s: ChatRoomSummary = {
    id: r.id,
    kind: r.kind as ChatRoomSummary["kind"],
    ref: r.ref,
    title: r.title,
    status: r.status as ChatRoomSummary["status"],
    read_only: !!r.read_only,
    head_seq: r.head_seq,
    last_message_at: r.last_message_at,
    pinned_text: r.pinned_text,
  };
  if (r.last_read_seq !== undefined && r.last_read_seq !== null)
    s.unread = Math.max(0, r.head_seq - r.last_read_seq);
  if (r.kind === "dm" && me) s.peer = dmMembers(r.id)?.find((w) => w !== me);
  if (r.my_status) s.my_status = r.my_status;
  return s;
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
  const pub = await c.env.DB.prepare(
    `SELECT r.id, r.kind, r.ref, r.title, r.status, r.read_only, r.head_seq, r.last_message_at,
            r.pinned_text, m.last_read_seq
       FROM chat_rooms r LEFT JOIN chat_members m ON m.room_id = r.id AND m.wallet = ?1
      WHERE r.kind IN ('global', 'asset', 'vault') AND r.status != 'closed'
      ORDER BY r.kind = 'global' DESC, r.kind = 'asset' DESC, r.created_at DESC LIMIT 30`,
  )
    .bind(me ?? "")
    .all();
  const rooms = (pub.results as Parameters<typeof summary>[0][]).map((r) => summary(r, me));
  // Global and the asset rooms always show, even before their first message.
  for (const id of ["global", "asset:SOL", "asset:BTC"]) {
    if (!rooms.some((r) => r.id === id)) {
      const p = parseRoomId(id);
      rooms.push(
        summary(
          {
            id,
            kind: p?.kind ?? "global",
            ref: p?.ref ?? null,
            title: null,
            status: "open",
            read_only: 0,
            head_seq: 0,
            last_message_at: null,
            pinned_text: null,
          },
          me,
        ),
      );
    }
  }
  if (!me) return c.json({ rooms, mine: [] });
  const kinds = ["'community'", "'tournament'"];
  if (dmsOn(c.env)) kinds.push("'dm'");
  if (groupsOn(c.env)) kinds.push("'group'");
  const own = await c.env.DB.prepare(
    `SELECT r.id, r.kind, r.ref, r.title, r.status, r.read_only, r.head_seq, r.last_message_at,
            r.pinned_text, m.last_read_seq, m.status AS my_status
       FROM chat_members m JOIN chat_rooms r ON r.id = m.room_id
      WHERE m.wallet = ? AND m.status IN ('active', 'invited') AND r.status != 'closed'
        AND r.kind IN (${kinds.join(", ")})
      ORDER BY COALESCE(r.last_message_at, r.created_at) DESC LIMIT 100`,
  )
    .bind(me)
    .all();
  const blocked = await safety.blockedSet(c.env, me);
  const mine = (own.results as Parameters<typeof summary>[0][])
    .map((r) => summary(r, me))
    .filter((r) => !(r.peer && blocked.has(r.peer)));
  return c.json({ rooms, mine });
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
  return c.json({
    room: summary({ ...a.room, last_read_seq: a.member?.last_read_seq ?? null }, a.wallet),
    can_write: a.refusal === null,
    refusal: a.refusal,
    staff: a.staff,
  });
});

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
  const res = await chatRoom(c.env, a.room.id).fetch(`https://chat-room/history?${qs}`);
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
  if (a.wallet) headers.set("x-chat-wallet", a.wallet);
  headers.set("x-chat-write", a.refusal ?? "");
  headers.set("x-chat-status", a.room.status);
  headers.set("x-chat-readonly", a.room.read_only ? "1" : "0");
  headers.set("x-chat-read", String(a.member?.last_read_seq ?? 0));
  if (a.staff) headers.set("x-chat-staff", "1");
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
  summary: "Read marker for clients without a socket",
  tags: ["chat"],
});
chatRoutes.post("/chat/rooms/:roomId/read", requireSession, jsonBody(readBody), async (c) => {
  const a = await roomAccess(c, true);
  if (a instanceof Response) return a;
  if (!readMarks.hit(a.wallet ?? "", Date.now())) return c.json({ ok: true, skipped: true });
  const upto = Math.min(c.req.valid("json").upto, a.room.head_seq);
  const now = nowSecs();
  await c.env.DB.prepare(
    KIND_RULES[a.room.kind].membersOnly
      ? `UPDATE chat_members SET last_read_seq = MAX(last_read_seq, ?1), updated_at = ?2
         WHERE room_id = ?3 AND wallet = ?4`
      : `INSERT INTO chat_members (room_id, wallet, role, status, last_read_seq, created_at, updated_at)
         VALUES (?3, ?4, 'member', 'active', ?1, ?2, ?2)
         ON CONFLICT (room_id, wallet) DO UPDATE SET
           last_read_seq = MAX(last_read_seq, excluded.last_read_seq), updated_at = excluded.updated_at`,
  )
    .bind(upto, now, a.room.id, a.wallet)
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
  if (msg.from !== a.wallet && !a.staff)
    return errorResponse(c, "forbidden", "You can only delete your own messages");
  await room.remove(seq);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ unread and settings

describeRoute({
  method: "get",
  path: "/api/v1/chat/unread",
  summary: "Unread messages per room (head_seq minus your read marker) and pending requests",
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
  return notAvailable(c);
}

describeRoute({
  method: "get",
  path: "/api/v1/chat/dm/{wallet}",
  summary: "Find or open the DM with a wallet: open, request_new, request_sent or request_received",
  tags: ["chat"],
});
chatRoutes.get("/chat/dm/:wallet", dmGuard, requireSession, async (c) => {
  try {
    return c.json(await resolveDm(c.env, c.var.wallet as string, c.req.param("wallet")));
  } catch (err) {
    return dmError(c, err);
  }
});

describeRoute({
  method: "post",
  path: "/api/v1/chat/dm/{wallet}/request",
  summary: "Send a message request (one message, up to 300 characters)",
  tags: ["chat"],
});
chatRoutes.post(
  "/chat/dm/:wallet/request",
  dmGuard,
  requireSession,
  jsonBody(dmRequestBody),
  async (c) => {
    try {
      const out = await sendRequest(
        c.env,
        c.var.wallet as string,
        c.req.param("wallet"),
        c.req.valid("json").text,
      );
      return c.json(out);
    } catch (err) {
      return dmError(c, err);
    }
  },
);

chatRoutes.get("/chat/requests", dmGuard, requireSession, async (c) =>
  c.json({ requests: await listRequests(c.env, c.var.wallet as string) }),
);

for (const [path, accept] of [
  ["accept", true],
  ["decline", false],
] as const) {
  chatRoutes.post(`/chat/requests/:roomId/${path}`, dmGuard, requireSession, async (c) => {
    try {
      await answerRequest(
        c.env,
        c.var.wallet as string,
        decodeURIComponent(c.req.param("roomId")),
        accept,
      );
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
      const code = err.code === "limit" ? "conflict" : err.code;
      return errorResponse(c, code, err.message, { reason: err.code });
    }
    throw err;
  }
}

describeRoute({
  method: "post",
  path: "/api/v1/chat/groups",
  summary: "Create a private group (up to 5 owned, 50 members each)",
  tags: ["chat"],
});
chatRoutes.post("/chat/groups", groupGuard, requireSession, jsonBody(createGroupBody), (c) =>
  groupCall(c, async () => {
    const g = await createGroup(c.env, c.var.wallet as string, c.req.valid("json"));
    return { group: g, room: roomIdFor("group", g.id) };
  }),
);

chatRoutes.get("/chat/groups/:id", groupGuard, requireSession, async (c) => {
  const id = c.req.param("id");
  const g = await loadGroup(c.env, id);
  if (!g) return notAvailable(c);
  const members = await listMembers(c.env, id);
  const me = members.find((m) => m.wallet === c.var.wallet);
  if (!me && !adminWallets(c.env).has(c.var.wallet as string)) return notAvailable(c);
  return c.json({
    group: g,
    room: roomIdFor("group", id),
    me: me ?? null,
    // An invitee sees who's in it only after joining.
    members: me?.status === "active" ? members : [],
  });
});

chatRoutes.post("/chat/groups/:id/invite", groupGuard, requireSession, jsonBody(inviteBody), (c) =>
  groupCall(c, async () => ({
    invited: await invite(
      c.env,
      c.var.wallet as string,
      c.req.param("id"),
      c.req.valid("json").who,
    ),
  })),
);
chatRoutes.post("/chat/groups/:id/accept", groupGuard, requireSession, (c) =>
  groupCall(c, () => respond(c.env, c.var.wallet as string, c.req.param("id"), true)),
);
chatRoutes.post("/chat/groups/:id/decline", groupGuard, requireSession, (c) =>
  groupCall(c, () => respond(c.env, c.var.wallet as string, c.req.param("id"), false)),
);
chatRoutes.post("/chat/groups/:id/leave", groupGuard, requireSession, (c) =>
  groupCall(c, () => leave(c.env, c.var.wallet as string, c.req.param("id"))),
);
chatRoutes.post("/chat/groups/:id/members/:wallet/remove", groupGuard, requireSession, (c) =>
  groupCall(c, () => kick(c.env, c.var.wallet as string, c.req.param("id"), c.req.param("wallet"))),
);
chatRoutes.post(
  "/chat/groups/:id/members/:wallet/role",
  groupGuard,
  requireSession,
  jsonBody(memberRoleBody),
  (c) =>
    groupCall(c, () =>
      setRole(
        c.env,
        c.var.wallet as string,
        c.req.param("id"),
        c.req.param("wallet"),
        c.req.valid("json").role,
      ),
    ),
);
chatRoutes.post("/chat/groups/:id/transfer/:wallet", groupGuard, requireSession, (c) =>
  groupCall(c, () => {
    const target = c.req.param("wallet");
    if (!isWallet(target)) throw new ApiException("bad_request", "Not a wallet");
    return transfer(c.env, c.var.wallet as string, c.req.param("id"), target);
  }),
);
