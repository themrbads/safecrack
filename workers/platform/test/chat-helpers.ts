// Test helpers for chat: users with sessions, sockets on a room object or through the Worker.
import { acceptGuidelines } from "../src/safety";
import { env } from "cloudflare:workers";
import { handleKey } from "@safecrack/shared/handles";
import { expect } from "vitest";
import { hashToken, SESSION_COOKIE } from "../src/auth/session";
import { chatRoom } from "../src/chat/access";
import { api, randomAddress } from "./helpers";

// biome-ignore lint/suspicious/noExplicitAny: test frames are loose JSON
export type Msg = any;

export interface User {
  wallet: string;
  cookie: string;
}

/** A wallet with a live session row (no sign-in dance). */
export async function user(wallet = randomAddress()): Promise<User> {
  const now = Math.floor(Date.now() / 1000);
  const token = `tok-${crypto.randomUUID()}`;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO players (wallet, created_at, last_seen) VALUES (?, ?, ?)",
    ).bind(wallet, now, now),
    env.DB.prepare(
      "INSERT INTO sessions (id, wallet, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)",
    ).bind(await hashToken(token), wallet, now, now + 3600, now),
  ]);
  await acceptGuidelines(env, wallet);
  return { wallet, cookie: `${SESSION_COOKIE}=${token}` };
}

export async function until(cond: () => boolean, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

export interface Client {
  ws: WebSocket;
  msgs: Msg[];
  closed: () => number | null;
  of: (t: string) => Msg[];
  send: (frame: Record<string, unknown>) => void;
  resume: (since?: number) => Promise<Msg[]>;
}

export function wrap(ws: WebSocket): Client {
  ws.accept();
  const msgs: Msg[] = [];
  let closed: number | null = null;
  ws.addEventListener("message", (e) => {
    msgs.push(JSON.parse(e.data as string));
  });
  ws.addEventListener("close", (e) => {
    closed = e.code;
  });
  const c: Client = {
    ws,
    msgs,
    closed: () => closed,
    of: (t) => msgs.filter((m) => m.t === t),
    send: (f) => ws.send(JSON.stringify(f)),
    async resume(since = 0) {
      const n = msgs.length;
      c.send({ t: "resume", since_seq: since });
      await until(() => msgs.slice(n).some((m) => m.t === "hello"));
      await new Promise((r) => setTimeout(r, 15));
      return msgs.slice(n);
    },
  };
  return c;
}

/** Connect straight to a room object, with the headers the Worker route would set. */
export async function connectRoom(
  roomId: string,
  who: string | null,
  headers: Record<string, string> = {},
): Promise<Client> {
  if (who) await acceptGuidelines(env, who); // moderation's guidelines gate
  const res = await chatRoom(env, roomId).fetch("https://chat-room/ws", {
    headers: {
      Upgrade: "websocket",
      ...(who ? { "x-chat-wallet": who } : {}),
      "x-chat-write": who ? "" : "signed_out",
      "x-chat-status": "open",
      "x-chat-readonly": "0",
      ...headers,
    },
  });
  expect(res.status).toBe(101);
  return wrap(res.webSocket as WebSocket);
}

/** Connect through the Worker (origin, session and access checks included). */
export async function connectApi(
  roomId: string,
  u: User | null,
  headers: Record<string, string> = {},
) {
  const res = await api(`/api/v1/chat/rooms/${encodeURIComponent(roomId)}/ws`, {
    cookie: u?.cookie,
    headers: { Upgrade: "websocket", ...headers },
  });
  return res;
}

let c = 0;
export const cid = () => `cid-test-${++c}-${Math.random().toString(36).slice(2, 8)}`;
export const say = (cl: Client, text: string, extra: Record<string, unknown> = {}) =>
  cl.send({ t: "send", cid: cid(), text, ...extra });

/** Gives a wallet a profile that hides its wallet; returns the handle it shows instead. */
export async function hideWallet(wallet: string, handle?: string): Promise<string> {
  const h = handle ?? `ghost_${Math.random().toString(36).slice(2, 8)}`;
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT OR REPLACE INTO profiles (wallet, handle, handle_key, display_name, wallet_visibility,
       profile_visibility, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, 'hidden', 'public', ?5, ?5)`,
  )
    .bind(wallet, h, handleKey(h), `Name ${h}`, now)
    .run();
  return h;
}
