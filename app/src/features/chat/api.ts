// Chat HTTP calls (workers/platform/src/routes/chat.ts) and the pieces every chat screen shares.
// Chat lives on the Worker, next to /api/v1/game; the old round server has none, so `chatOrigin`
// is null there and the screens say chat isn't available here.
import { useQuery, useQueryClient } from "@tanstack/react-query";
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

interface BlockEntry {
  wallet: string | null;
  ref?: string;
}

/** Public message authors are filtered locally; hidden ones use the room's own alias. */
export function useBlocked(me: string | null | undefined) {
  const queryClient = useQueryClient();
  const queryKey = ["chat", "blocks", me] as const;
  const q = useQuery({
    queryKey,
    queryFn: async () => {
      const r = await fetch(`${base}/blocks`, { credentials: "include" });
      if (!r.ok) throw new Error("Couldn't load the blocks.");
      const { blocks } = (await r.json()) as { blocks: BlockEntry[] };
      return blocks;
    },
    enabled: !!base && !!me,
    staleTime: 60_000,
  });
  return {
    wallets: new Set(q.data?.flatMap(({ wallet }) => (wallet ? [wallet] : []))),
    activeRefs: q.data && new Set(q.data.map(({ ref }) => ref)),
    remember(block: BlockEntry) {
      queryClient.setQueryData<BlockEntry[]>(queryKey, (rows) =>
        rows && !rows.some(({ ref }) => ref === block.ref) ? [...rows, block] : rows,
      );
      void queryClient.invalidateQueries({ queryKey });
    },
  };
}

interface AliasBlock {
  alias: string;
  ref: string;
}

const aliasKey = (viewer: string, roomId: string) => `chat.blocked-aliases:${viewer}:${roomId}`;

export function readAliasBlocks(viewer: string | null, roomId: string): AliasBlock[] {
  if (!viewer) return [];
  try {
    const v = JSON.parse(localStorage.getItem(aliasKey(viewer, roomId)) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is AliasBlock => typeof x?.alias === "string" && typeof x?.ref === "string") : [];
  } catch {
    return [];
  }
}

export function addAliasBlock(viewer: string, roomId: string, block: AliasBlock): AliasBlock[] {
  const next = [...readAliasBlocks(viewer, roomId).filter((x) => x.alias !== block.alias), block].slice(-200);
  try {
    localStorage.setItem(aliasKey(viewer, roomId), JSON.stringify(next));
  } catch {
    /* The server-side block still applies in private rooms. */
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
