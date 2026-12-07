// A fake chat server for e2e (workers/platform/src/routes/chat.ts and the ChatRoom object, in
// miniature). One ChatMock is shared by every browser context in a test, so two players really
// see each other's messages. HTTP is answered with page.route, sockets with page.routeWebSocket.
// The real rules are covered by the Workers tests; this only has to speak the same protocol.

import type { BrowserContext, Page, Route, WebSocketRoute } from "@playwright/test";
import { MockApi } from "./mock-api";

export const ALICE = "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti";
export const BOB = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
export const VAULT_ROOM = "vault:HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH";
/** The query string that points the app at the same origin's /api/v1 and turns chat on. */
const ORIGIN = `http://localhost:${4173 + Number(process.env.WT_PORT_OFFSET ?? 0)}`;
export const CHAT_LINK = (flags = "chat,chat_dms,chat_groups") => `?api=${encodeURIComponent(`${ORIGIN}/api/v1/game`)}&flags=${flags}`;

const card = (wallet: string) => ({ wallet, handle: null, name: null, avatar: null, href: null });
interface Msg {
  seq: number;
  id: string;
  from: string;
  author?: { handle: null; name: null; avatar: null; href: null };
  text: string;
  at: number;
  cid?: string;
  reply_to?: number;
}
interface Room {
  id: string;
  kind: string;
  title: string | null;
  ref: string | null;
  msgs: Msg[];
  members?: Map<string, "active" | "request">;
}
interface Conn {
  ws: WebSocketRoute;
  wallet: string;
  room: Room;
}

export class ChatMock {
  rooms = new Map<string, Room>();
  private conns = new Set<Conn>();
  private wallets = new WeakMap<object, string>();
  /** While true, new sockets are closed at once (the network is down). */
  down = false;
  /** Per-wallet DM privacy: those not listed take requests. */
  requestsSent: { from: string; to: string; room: string; text: string }[] = [];

  constructor() {
    this.room("global", "global", null, null);
    this.room(VAULT_ROOM, "vault", "Vault #42", VAULT_ROOM.slice(6));
  }

  private room(id: string, kind: string, title: string | null, ref: string | null): Room {
    const r: Room = { id, kind, title, ref, msgs: [] };
    this.rooms.set(id, r);
    return r;
  }

  /** DM rooms are opaque (`dm:<24 hex>`), made once per pair like the server's chat_dm_pairs. */
  private pairs = new Map<string, string>();
  private peers = new Map<string, [string, string]>();
  dmId(a: string, b: string) {
    const key = [a, b].sort().join("|");
    let id = this.pairs.get(key);
    if (!id) {
      id = `dm:${(this.pairs.size + 1).toString(16).padStart(24, "a")}`;
      this.pairs.set(key, id);
      this.peers.set(id, [a, b]);
    }
    return id;
  }

  private summary(r: Room, me: string | null) {
    const peer = r.kind === "dm" ? this.peers.get(r.id)?.find((w) => w !== me) : undefined;
    return {
      id: r.id,
      kind: r.kind,
      ref: r.ref,
      title: r.title,
      status: "open",
      read_only: false,
      head_seq: r.msgs.length,
      last_message_at: r.msgs.at(-1)?.at ?? null,
      pinned_text: null,
      unread: 0,
      ...(peer ? { peer: card(peer), my_status: r.members?.get(me ?? "") } : {}),
    };
  }

  private post(room: Room, from: string, text: string, extra: Partial<Msg> = {}): Msg {
    const seq = room.msgs.length + 1;
    const m: Msg = { seq, id: `${room.id}#${seq}`, from, author: card(from) as never, text, at: Date.now(), ...extra };
    room.msgs.push(m);
    for (const c of this.conns) if (c.room === room) c.ws.send(JSON.stringify({ t: "msg", ...m }));
    return m;
  }

  /** Sign `page` in as `wallet`, and serve chat to it. */
  async attach(page: Page, wallet: string | null) {
    this.wallets.set(page, wallet ?? "");
    const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", json: body });
    const gone = (route: Route) => json(route, { error: { code: "not_found", message: "Not available" } }, 404);

    await page.route(/\/api\/v1\/me$/, (route) =>
      wallet ? json(route, { wallet }) : json(route, { error: { code: "unauthorized", message: "Sign in" } }, 401),
    );
    await page.route(/\/api\/v1\/blocks$/, (route) => (wallet ? json(route, { blocks: [] }) : gone(route)));
    await page.route(/\/api\/v1\/chat\//, async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/api\/v1\/chat/, "");
      const method = route.request().method();
      const body = method === "POST" ? (route.request().postDataJSON() ?? {}) : {};
      const me = wallet;
      const dec = (s: string) => decodeURIComponent(s);
      let m: RegExpMatchArray | null;

      if (path === "/rooms") {
        const mine = [...this.rooms.values()].filter((r) => r.kind === "dm" && r.members?.get(me ?? "") === "active");
        return json(route, {
          rooms: [...this.rooms.values()].filter((r) => r.kind !== "dm").map((r) => this.summary(r, me)),
          mine: mine.map((r) => this.summary(r, me)),
        });
      }
      if (path === "/unread") {
        const requests = this.requestsSent.filter(
          (r) => r.to === me && this.rooms.get(r.room)?.members?.get(me ?? "") === "request",
        ).length;
        return json(route, { total: 0, rooms: [], requests });
      }
      m = path.match(/^\/rooms\/([^/]+)\/history$/);
      if (m) {
        const r = this.rooms.get(dec(m[1] as string));
        return r ? json(route, { head_seq: r.msgs.length, messages: r.msgs.slice(-50) }) : gone(route);
      }
      m = path.match(/^\/rooms\/([^/]+)$/);
      if (m) {
        const r = this.rooms.get(dec(m[1] as string));
        if (!r || (r.kind === "dm" && !r.members?.has(me ?? ""))) return gone(route);
        return json(route, { room: this.summary(r, me), can_write: !!me, refusal: null, staff: false });
      }
      if (path === "/dm/request" && method === "POST") {
        const to = String(body.who);
        if (!me || to === me) return gone(route);
        const id = this.dmId(me, to);
        const r = this.rooms.get(id) ?? this.room(id, "dm", null, null);
        r.members = new Map([
          [me, "active"],
          [to, "request"],
        ]);
        this.requestsSent.push({ from: me, to, room: id, text: String(body.text) });
        this.post(r, me, String(body.text));
        return json(route, { room: id, state: "request_sent" });
      }
      if (path === "/dm" && method === "POST") {
        const to = String(body.who);
        if (!me || to === me) return gone(route);
        const id = this.pairs.get([me, to].sort().join("|"));
        const r = id ? this.rooms.get(id) : undefined;
        const mine = r?.members?.get(me);
        if (r && mine === "active" && r.members?.get(to) === "active") return json(route, { room: r.id, state: "open" });
        if (r && mine === "active") return json(route, { room: r.id, state: "request_sent" });
        if (r && mine === "request") return json(route, { room: r.id, state: "request_received" });
        return json(route, { room: "", state: "request_new" });
      }
      if (path === "/requests") {
        const open = this.requestsSent.filter((r) => r.to === me && this.rooms.get(r.room)?.members?.get(me ?? "") === "request");
        return json(route, { requests: open.map((r) => ({ from: card(r.from), room: r.room, at: Date.now() })) });
      }
      m = path.match(/^\/requests\/([^/]+)\/(accept|decline)$/);
      if (m) {
        const r = this.rooms.get(dec(m[1] as string));
        if (!r || !me || r.members?.get(me) !== "request") return gone(route);
        if (m[2] === "accept") r.members.set(me, "active");
        else r.members.delete(me);
        return json(route, { ok: true });
      }
      return gone(route);
    });

    await page.routeWebSocket(/\/api\/v1\/chat\/rooms\/[^/]+\/ws$/, (ws) => {
      const id = decodeURIComponent(new URL(ws.url()).pathname.split("/").at(-2) ?? "");
      const room = this.rooms.get(id);
      const allowed = room && (room.kind !== "dm" || room.members?.get(wallet ?? "") === "active");
      if (this.down || !allowed) {
        ws.close({ code: 1011, reason: "down" });
        return;
      }
      const conn: Conn = { ws, wallet: wallet ?? "", room };
      this.conns.add(conn);
      ws.onClose(() => this.conns.delete(conn));
      ws.onMessage((raw) => {
        const f = JSON.parse(String(raw)) as { t: string; text?: string; cid?: string; reply_to?: number };
        if (f.t === "ping") return ws.send('{"t":"pong"}');
        if (f.t === "resume") {
          ws.send(
            JSON.stringify({
              t: "hello",
              room: room.id,
              head_seq: room.msgs.length,
              members_online: [...this.conns].filter((c) => c.room === room).length,
              status: "open",
              read_only: false,
              can_write: !!wallet,
              you: wallet,
              pinned: null,
              receipts: room.kind === "dm",
            }),
          );
          ws.send(JSON.stringify({ t: "snapshot", head_seq: room.msgs.length, messages: room.msgs.slice(-50) }));
          return;
        }
        if (f.t === "send" && wallet) {
          const dup = room.msgs.find((x) => x.cid === f.cid && x.from === wallet);
          if (dup) return ws.send(JSON.stringify({ t: "msg", ...dup }));
          this.post(room, wallet, String(f.text), { cid: f.cid, reply_to: f.reply_to });
        }
      });
    });
  }

  /** Cut every socket and refuse new ones until `restore()`: the network dropped. */
  cut() {
    this.down = true;
    for (const c of [...this.conns]) c.ws.close({ code: 1006, reason: "network" });
    this.conns.clear();
  }
  restore() {
    this.down = false;
  }
  texts(roomId: string) {
    return (this.rooms.get(roomId)?.msgs ?? []).map((m) => m.text);
  }
}

/** Two signed-in players in separate browser contexts, plus one signed-out visitor helper. */
export async function player(context: BrowserContext, chat: ChatMock, wallet: string | null) {
  const page = await context.newPage();
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  await chat.attach(page, wallet);
  await page.emulateMedia({ reducedMotion: "reduce" });
  return page;
}
