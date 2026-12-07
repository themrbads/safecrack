import { z } from "zod";

/**
 * Chat (workstream: chat, ADR 0015). Every room kind is served by one `ChatRoom` Durable Object
 * class, named by its room id. This file is shared by the Worker and the app.
 *
 * Room ids (contract 4 in docs/roadmap/briefs/wave3-contracts.md):
 *   global · vault:<pool> · asset:<SYMBOL> · tournament:<id> · community:<id> · group:<id> · team:<id>
 *   dm:<24 hex>              (opaque: random, kept with the two wallets in D1 `chat_dm_pairs`, so a
 *                             room id, URL or log line never names a wallet)
 */
export const ROOM_KINDS = [
  "global",
  "vault",
  "asset",
  "tournament",
  "community",
  "group",
  "dm",
  "team",
] as const;
export const roomKind = z.enum(ROOM_KINDS);
export type RoomKind = z.infer<typeof roomKind>;

/** Asset rooms that exist from day one (F5.2.10 to 12). More are added here. */
export const ASSET_ROOMS = ["SOL", "BTC"] as const;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SLUG = /^[A-Za-z0-9_-]{1,64}$/;
const SYMBOL = /^[A-Z0-9]{2,10}$/;

export const isWallet = (s: string): boolean => BASE58.test(s);

const DM_REF = /^[a-f0-9]{24}$/;

/** Sorted `a:b`: the key of a pair of wallets (D1 `chat_dm_pairs`), never part of a room id. */
export function dmRef(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/**
 * Room id for a kind and its ref. Throws on a ref that doesn't fit the kind, so a bad id never
 * reaches `idFromName`. `dm` takes the 24-hex ref `chat_dm_pairs` made for the pair.
 */
export function roomIdFor(kind: RoomKind, ref?: string): string {
  switch (kind) {
    case "global":
      return "global";
    case "vault":
      if (ref && BASE58.test(ref)) return `vault:${ref}`;
      break;
    case "asset": {
      const sym = ref?.toUpperCase();
      if (sym && SYMBOL.test(sym)) return `asset:${sym}`;
      break;
    }
    case "tournament":
    case "community":
    case "group":
    case "team":
      if (ref && SLUG.test(ref)) return `${kind}:${ref}`;
      break;
    case "dm":
      if (ref && DM_REF.test(ref)) return `dm:${ref}`;
      break;
  }
  throw new Error(`bad chat room ref for ${kind}: ${String(ref)}`);
}

/** The kind and ref of a room id, or null if it isn't one `roomIdFor` makes. */
export function parseRoomId(id: string): { kind: RoomKind; ref?: string } | null {
  if (id === "global") return { kind: "global" };
  const i = id.indexOf(":");
  if (i <= 0) return null;
  const kind = roomKind.safeParse(id.slice(0, i));
  if (!kind.success || kind.data === "global") return null;
  const ref = id.slice(i + 1);
  try {
    return roomIdFor(kind.data, ref) === id ? { kind: kind.data, ref } : null;
  } catch {
    return null;
  }
}

/** Sender id of messages the platform posts (announcements, joins, kicks). */
export const SYSTEM_SENDER = "system";

// ---------------------------------------------------------------- limits

/** Every number the room, the routes and the app agree on (ADR 0015). */
export const CHAT_LIMITS = {
  /** Message text: 1 to 1,000 characters, at most 6 line breaks. */
  textMax: 1_000,
  newlinesMax: 6,
  /** A DM request: one message of at most 300 characters until the recipient accepts. */
  requestTextMax: 300,
  /** Largest inbound frame in bytes; bigger closes the socket with 1009 (1,000 quotes escape to 2,000+). */
  maxFrameBytes: 4_096,
  /** Messages per history page and per snapshot. */
  pageSize: 50,
  /** A resume gap bigger than this gets a snapshot instead of a replay. */
  resumeMaxGap: 200,
  /** Messages kept by public rooms (a ring), and by global. */
  publicKeep: 300,
  globalKeep: 500,
  /** DMs and groups are rings too, so storage can't grow without bound. */
  dmKeep: 2_000,
  groupKeep: 3_000,
  /** Messages one wallet may post in one room per UTC day (kept in the room, not the socket). */
  dailyPerWalletPrivate: 300,
  dailyPerWalletPublic: 600,
  /** Held messages kept per room (the oldest go first). */
  heldMax: 200,
  /** Held messages per wallet and room per day; past it the wallet is muted there until tomorrow. */
  heldPerWalletPerDay: 20,
  /** Recent removals a reconnecting client is told about (it may have missed the `del`). */
  removalLog: 50,
  /** Sends per socket and wallet: 5 per 10 s. Global also has a 3 s slow mode. */
  sendsPerWindow: 5,
  sendWindowMs: 10_000,
  globalSlowModeMs: 3_000,
  /** Typing frames: at most 30 a minute accepted, sent every 3 s, shown for 5 s. */
  typingPerMinute: 30,
  typingEveryMs: 3_000,
  typingTtlMs: 5_000,
  /** Three limit hits in five minutes: disconnected, and refused for 60 s. */
  strikesMax: 3,
  strikeWindowMs: 300_000,
  cooldownMs: 60_000,
  /** Sockets: per room, per wallet per room. Connects per IP per minute. */
  maxSockets: 300,
  socketsPerWallet: 2,
  connectsPerIpPerMinute: 30,
  /** A socket silent this long is closed by the room (clients ping every 25 s). */
  socketIdleMs: 90_000,
  /** The room's alarm: zombie reaping, typing expiry, D1 flushes. Only while sockets exist. */
  alarmMs: 30_000,
  /** The same alarm when nothing waits for it (no head to flush, nobody typing, no receipt). */
  alarmIdleMs: 120_000,
  /** D1 writes per room (head): at most one per this. */
  flushMs: 30_000,
  /** Public rooms have no unread, so D1 hears about their head at most this often (and when they empty). */
  publicFlushMs: 300_000,
  /**
   * Read markers go to D1 only for DMs and groups: when the reader leaves, and at most this often
   * while they stay. Public rooms keep their marker in the browser (no D1 write at all).
   */
  readFlushMs: 600_000,
  /** A reader's receipt reaches the others at most this often (the last one waits for the alarm). */
  receiptEveryMs: 5_000,
  /** Sockets are checked against the session table this often (logout and revocation). */
  sessionCheckMs: 300_000,
  /** Blocks are re-checked in DMs every this many messages. */
  blockRecheckEvery: 20,
  /** Groups. */
  groupsOwnedMax: 5,
  groupMembersMax: 50,
  groupNameMax: 40,
  groupAboutMax: 200,
  invitesPerDay: 20,
  /** A group invite not answered in this long is gone. */
  inviteTtlSecs: 14 * 86_400,
  /** Read receipts are off in groups bigger than this. */
  receiptsMaxMembers: 20,
  /** DM requests. */
  requestsPerDay: 10,
  requestsPerPairEver: 3,
  /** Vault rooms stay readable this long after settlement, then clear. */
  vaultCooldownMs: 600_000,
  /** A normal DM notifies at most once per this window per room. */
  dmNotifyBucketMs: 300_000,
} as const;

// ---------------------------------------------------------------- messages

export const chatMessage = z.object({
  seq: z.number().int().min(1),
  /** `<roomId>#<seq>`: the id moderation and reports use. */
  id: z.string(),
  /**
   * Author id, or "system". The sender's wallet when they show it, else a `~` alias that is
   * different in every room, so a hidden wallet never leaves the server.
   */
  from: z.string(),
  /** How to show the author (handle, name, avatar, link); never a wallet. */
  author: z
    .object({
      handle: z.string().nullable(),
      name: z.string().nullable(),
      avatar: z.string().nullable(),
      href: z.string().nullable(),
    })
    .optional(),
  text: z.string(),
  /** Server time, ms. */
  at: z.number().int(),
  reply_to: z.number().int().min(1).optional(),
  /** The sender's client id, echoed so the sender can match its pending send. */
  cid: z.string().optional(),
  /** Announcement kept at the top of the room. */
  pinned: z.boolean().optional(),
  /** Held for review: only its author receives it. */
  held: z.boolean().optional(),
  /** Removed by a moderator or an admin; text is empty. */
  deleted: z.boolean().optional(),
});
export type ChatMessage = z.infer<typeof chatMessage>;

export const messageId = (roomId: string, seq: number) => `${roomId}#${seq}`;

/** Held messages have no seq; their ids are `<roomId>#h<n>`. */
export const heldMessageId = (roomId: string, n: number) => `${roomId}#h${n}`;

export function parseMessageId(id: string): { roomId: string; seq: number; held: boolean } | null {
  const i = id.lastIndexOf("#");
  if (i <= 0) return null;
  const tail = id.slice(i + 1);
  const held = tail.startsWith("h");
  const seq = Number(held ? tail.slice(1) : tail);
  const roomId = id.slice(0, i);
  if (!/^h?\d+$/.test(tail) || !Number.isSafeInteger(seq) || seq < 1 || !parseRoomId(roomId))
    return null;
  return { roomId, seq, held };
}

export type TextProblem = "empty" | "too_long" | "too_many_lines";

// C0 controls except \n, DEL, and the bidi overrides used to disguise text.
// biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
const STRIP = /[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Cleans message text (plain text only: control characters dropped, outer space trimmed, runs
 * of blank lines squeezed) and says what's wrong with it, if anything. The app never renders
 * HTML from messages, so nothing is escaped here.
 */
export function cleanMessage(
  raw: string,
  max: number = CHAT_LIMITS.textMax,
): { text: string; problem: TextProblem | null } {
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(STRIP, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) return { text, problem: "empty" };
  if ([...text].length > max) return { text, problem: "too_long" };
  if ((text.match(/\n/g)?.length ?? 0) > CHAT_LIMITS.newlinesMax)
    return { text, problem: "too_many_lines" };
  return { text, problem: null };
}

// ---------------------------------------------------------------- frames

/** Exact heartbeat text; the room's runtime answers it without waking the room. */
export const CHAT_PING = '{"t":"ping"}';
export const CHAT_PONG = '{"t":"pong"}';

const cid = z.string().regex(/^[A-Za-z0-9_-]{6,40}$/);

/** Client → room. */
export const chatClientFrame = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("send"),
    cid,
    text: z.string().max(4_000),
    reply_to: z.number().int().min(1).optional(),
  }),
  z.object({ t: z.literal("typing") }),
  /** Spectator reaction (vault and tournament rooms, FEATURE_SPECTATOR). Never stored. */
  z.object({ t: z.literal("react"), emoji: z.string().max(8) }),
  z.object({ t: z.literal("read"), upto: z.number().int().min(0) }),
  z.object({ t: z.literal("resume"), since_seq: z.number().int().min(0) }),
  z.object({ t: z.literal("ping") }),
]);
export type ChatClientFrame = z.infer<typeof chatClientFrame>;

export const ROOM_STATUSES = ["open", "locked", "closed"] as const;
export type RoomStatus = (typeof ROOM_STATUSES)[number];

export const CHAT_ERROR_CODES = [
  "bad_frame",
  "empty",
  "too_long",
  "too_many_lines",
  "rate", // over 5 per 10 s, or 30 typing frames a minute
  "slow", // slow mode
  "read_only", // locked vault, announcement room, or a signed-out reader
  "not_available", // blocked, privacy, or not a member (never says which)
  "request_pending", // DM request sent, waiting for the recipient to accept
  "sanctioned",
  "guidelines",
  "blocked_content", // the content check refused it
  "daily_limit", // posted the most this room allows a wallet in one day
  "storage", // the room couldn't store the message; resend later
  "cooldown", // disconnected for repeated limit hits
  "muted", // too many held messages today in this room: no more posts until tomorrow
] as const;
export type ChatErrorCode = (typeof CHAT_ERROR_CODES)[number];

/** Room → client. `msg` and `del` carry `seq`; the rest are ephemeral. */
export type ChatServerFrame =
  | {
      t: "hello";
      room: string;
      head_seq: number;
      members_online: number;
      status: RoomStatus;
      read_only: boolean;
      /** Can this socket post right now (signed in, allowed, room open)? */
      can_write: boolean;
      you: string | null;
      pinned: ChatMessage | null;
      /** Read receipts are on in this room (DMs, small groups). */
      receipts: boolean;
    }
  | { t: "snapshot"; head_seq: number; messages: ChatMessage[] }
  | ({ t: "msg" } & ChatMessage)
  | { t: "del"; seq: number; id: string }
  /** Your message was held for review: only you see it, it has no seq. */
  | { t: "held"; id: string; cid?: string; text: string; at: number }
  | { t: "typing"; who: string[] }
  /** Reaction counts of the last 5 s window (spectator mode). Counts only, never stored. */
  | { t: "reactions"; counts: Record<string, number> }
  | { t: "read"; who: string; upto: number }
  | { t: "presence"; count: number }
  | { t: "state"; status: RoomStatus; read_only: boolean }
  | { t: "error"; code: ChatErrorCode; cid?: string; retry_ms?: number }
  | { t: "pong" };

// ---------------------------------------------------------------- HTTP shapes

/** A player as chat shows them in lists. `wallet` is null when they hide it. */
export interface ChatPerson {
  wallet: string | null;
  handle: string | null;
  name: string | null;
  avatar: string | null;
  href: string | null;
}

export interface ChatRoomSummary {
  id: string;
  kind: RoomKind;
  ref: string | null;
  title: string | null;
  status: RoomStatus;
  read_only: boolean;
  head_seq: number;
  last_message_at: number | null;
  pinned_text: string | null;
  /** Signed in only: head minus your read marker. */
  unread?: number;
  /** DMs: the other player, as they chose to show themselves. */
  peer?: ChatPerson;
  /** DMs and groups: your membership status (active, request, invited). */
  my_status?: string;
}

export const createGroupBody = z.object({
  name: z.string().trim().min(1).max(CHAT_LIMITS.groupNameMax),
  about: z.string().trim().max(CHAT_LIMITS.groupAboutMax).optional(),
});
export const inviteBody = z.object({
  /** A wallet or a handle. */
  who: z.string().trim().min(3).max(44),
});
/** Open a DM, or send its message request: the wallet or handle goes in the body, not the URL. */
export const dmOpenBody = z.object({ who: z.string().trim().min(3).max(44) });
export const dmRequestBody = z.object({
  who: z.string().trim().min(3).max(44),
  text: z.string().max(4000),
});
export const memberRoleBody = z.object({ role: z.enum(["admin", "member"]) });
export const chatSettingsBody = z.object({ read_receipts: z.boolean() });
export const announceBody = z.object({
  text: z.string().trim().min(1).max(CHAT_LIMITS.textMax),
  /** Keep it on top of the room and the room list (F5.2.04, F5.2.16, F5.2.27). */
  pinned: z.boolean().optional(),
});
/** Read marker for clients without a socket (polling fallback). */
export const readBody = z.object({ upto: z.number().int().min(0) });
export type DmState = "open" | "request_new" | "request_sent" | "request_received";
