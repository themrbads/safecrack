// Chat HTTP calls (workers/platform/src/routes/chat.ts) and the pieces every chat screen shares.
// Chat lives on the Worker, next to /api/v1/game; the old round server has none, so `chatOrigin`
// is null there and the screens say chat isn't available here.
import { useQuery } from "@tanstack/react-query";
import type { ChatPerson, ChatRoomSummary, DmState } from "../../../../packages/shared/src/chat";
import { accountBase, currentAccount } from "../../lib/auth";
import { API, errorText } from "../../lib/api";

export type { ChatPerson, ChatRoomSummary, DmState };

export const chatOrigin: string | null = API.endsWith("/api/v1/game") ? new URL(API, location.href).origin : null;
const base = accountBase(API);

/** A refused call. `reason` is the server's `details.reason` ("guidelines", "request_pending", ...). */
export class ChatError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason?: string,
  ) {
    super(message);
  }
}

export async function chatCall<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  if (!base) throw new ChatError("Chat needs the Safecrack server", 0);
  const r = await fetch(`${base}/chat${path}`, {
    method,
    credentials: "include",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = (await r.json().catch(() => ({}))) as { error?: { details?: { reason?: string } } };
  if (!r.ok) throw new ChatError(errorText(j, r.status), r.status, j.error?.details?.reason);
  return j as T;
}

export interface RoomList {
  rooms: ChatRoomSummary[];
  mine: ChatRoomSummary[];
}
export interface RoomInfo {
  room: ChatRoomSummary;
  can_write: boolean;
  refusal: string | null;
  staff: boolean;
}
export interface Unread {
  total: number;
  rooms: { room: string; unread: number }[];
  requests: number;
}
export interface DmRequest {
  /** How the sender shows themselves; the wallet is null when they hide it. */
  from: ChatPerson;
  room: string;
  at: number;
}
/** A group member as the server names them: a key for the manage calls, never a wallet. */
export interface GroupMember {
  key: string;
  role: "owner" | "admin" | "member";
  status: "active" | "invited";
  you: boolean;
  person: ChatPerson;
}
export interface GroupInfo {
  group: { id: string; name: string; about: string | null; member_count: number };
  room: string;
  me: { role: "owner" | "admin" | "member"; status: "active" | "invited" } | null;
  members: GroupMember[];
}

/** The signed-in wallet, or null. One lookup shared by every chat screen. */
export function useSession() {
  return useQuery({ queryKey: ["chat", "session"], queryFn: () => currentAccount(), staleTime: 60_000 });
}

export function useRoomList(me: string | null | undefined) {
  return useQuery({
    queryKey: ["chat", "rooms", me ?? ""],
    queryFn: () => chatCall<RoomList>("/rooms"),
    refetchInterval: 30_000,
    enabled: !!chatOrigin,
  });
}

export function useUnread(me: string | null | undefined) {
  return useQuery({
    queryKey: ["chat", "unread", me],
    queryFn: () => chatCall<Unread>("/unread"),
    refetchInterval: 30_000,
    enabled: !!chatOrigin && !!me,
  });
}

/** Authors the player blocked (public rooms hide them client-side: ADR 0015). */
export function useBlocked(me: string | null | undefined): Set<string> {
  const q = useQuery({
    queryKey: ["chat", "blocks", me],
    queryFn: async () => {
      const r = await fetch(`${base}/blocks`, { credentials: "include" });
      if (!r.ok) return [];
      const j = (await r.json().catch(() => ({}))) as { blocks?: (string | { wallet: string })[] };
      return (j.blocks ?? []).map((b) => (typeof b === "string" ? b : b.wallet));
    },
    enabled: !!base && !!me,
    staleTime: 60_000,
  });
  return new Set(q.data ?? []);
}

/** Authors you blocked from a message whose wallet is hidden: the alias is stable per room. */
const aliasKey = (roomId: string) => `chat.blocked-aliases:${roomId}`;
export function readAliasBlocks(roomId: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(aliasKey(roomId)) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
export function addAliasBlock(roomId: string, alias: string): string[] {
  const next = [...new Set([...readAliasBlocks(roomId), alias])].slice(-200);
  try {
    localStorage.setItem(aliasKey(roomId), JSON.stringify(next));
  } catch {
    /* private mode: the server-side block still holds for groups and DMs */
  }
  return next;
}

/** Public rooms keep no read marker on the server (it would cost a D1 write per reader). */
const readKey = (roomId: string) => `chat.read:${roomId}`;
export function localRead(roomId: string): number {
  try {
    return Number(localStorage.getItem(readKey(roomId))) || 0;
  } catch {
    return 0;
  }
}
export function saveLocalRead(roomId: string, seq: number): void {
  try {
    if (seq > localRead(roomId)) localStorage.setItem(readKey(roomId), String(seq));
  } catch {
    /* ignore */
  }
}

/** Human text for the codes a send can fail with. */
export const SEND_ERRORS: Record<string, string> = {
  empty: "Write something first.",
  too_long: "That's over 1,000 characters.",
  too_many_lines: "Too many line breaks. Keep it to 7 lines.",
  rate: "Slow down a little.",
  slow: "Slow mode is on. Wait a few seconds.",
  read_only: "This room is read-only right now.",
  not_available: "Not available.",
  request_pending: "Waiting for them to accept your request.",
  request_limit: "You've sent a lot of requests. Try again tomorrow.",
  sanctioned: "Chat is paused for your account.",
  guidelines: "Accept the community guidelines to chat.",
  blocked_content: "That message can't be sent.",
  storage: "Couldn't save that. Trying again.",
  cooldown: "You sent too fast. Try again in a minute.",
  busy: "Your last message is still sending.",
  bad_frame: "That didn't send.",
  muted: "You can't post in this room until tomorrow.",
  daily_limit: "You've hit today's limit for this room. Try again tomorrow.",
};

/** Report a message to moderation. TODO(chat-shim): the body follows moderation's reports route
 *  (shared `zReportBody`); swap this and ReportMessage for `ReportButton` from features/safety once it lands. */
export async function reportMessage(id: string): Promise<void> {
  const r = await fetch(`${base}/reports`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ targetKind: "message", targetId: id, reason: "other" }),
  });
  if (!r.ok) throw new ChatError("Couldn't send the report", r.status);
}

export function useRoomInfo(roomId: string) {
  return useQuery({
    queryKey: ["chat", "room", roomId],
    queryFn: () => chatCall<RoomInfo>(`/rooms/${encodeURIComponent(roomId)}`),
    enabled: !!chatOrigin,
    retry: false,
  });
}
