// Owned by workstream: chat. One ChatRoom Durable Object per room id (global, vault:<round>,
// asset:SOL, dm:<a>:<b>, group:<id> ...), over hibernating WebSockets. Patterns copied from
// vault-room.ts (ADR 0005); protocol, storage and costs in ADR 0015.
//
// Trust: the Worker route checks Origin, session, read access and the per-IP connect limit, then
// forwards the upgrade with the wallet and its rights in x-chat-* headers. This object is not
// reachable from outside, and the route strips any x-chat-* header a client sent.
//
// Storage (this object's SQLite), shaped so one message costs one row write:
//   msgs(slot PK, seq, body)  public rooms: slot = seq % keep (a ring, no deletes);
//                             DMs and groups: slot = seq (full history)
//   held(n PK, body)          messages the content check held (author-only, no seq)
//   meta(k PK, v)             room state, written on state changes and every 32 messages
//   cooldown(wallet PK, until)
import { DurableObject } from "cloudflare:workers";
import {
  CHAT_LIMITS,
  CHAT_PING,
  CHAT_PONG,
  type ChatErrorCode,
  type ChatMessage,
  type ChatServerFrame,
  chatClientFrame,
  cleanMessage,
  dmMembers,
  heldMessageId,
  messageId,
  parseRoomId,
  type RoomKind,
  type RoomStatus,
  SYSTEM_SENDER,
} from "@safecrack/shared/chat";
import { notifier, safety } from "../chat/deps";
import { KIND_RULES, scopeFor } from "../chat/rules";
import type { Env } from "../lib/env";
import { log } from "../lib/log";

/** Head is saved to meta at least every this many messages; wake-up scans at most this many. */
const HEAD_CHECKPOINT = 32;
/** Frames of any kind per socket per minute before it is closed (1008). */
const FRAMES_PER_MINUTE = 120;

interface Meta {
  status: RoomStatus;
  readOnly: boolean;
  pinned: ChatMessage | null;
  /** Head as of the last checkpoint (the real head is found on wake-up, see loadHead). */
  head: number;
  /** Head last written to D1, and when. */
  flushedHead: number;
  flushedAt: number;
  /** Held messages so far (ids h1, h2 ...). */
  heldN: number;
  /** DM request in progress: the sender may post `sent` < 1 message until accepted. */
  request: { from: string; sent: number } | null;
  /** Last head at which the DM block check ran. */
  blockCheckedAt?: number;
}

/** Per socket, kept through hibernation (serializeAttachment, max 16 KB). */
interface Att {
  /** Wallet, or null for a signed-out reader. */
  w: string | null;
  /** Why this socket can't post ("" = it can). */
  cw: string;
  /** Staff or room admin (posts in read-only rooms, pins). */
  st?: 1;
  /** Connected at, last frame at (ms). */
  c: number;
  a: number;
  /** All frames: window start and count. */
  fw: number;
  fn: number;
  /** Sends: window start, count, last send. */
  sw: number;
  sn: number;
  ls: number;
  /** Typing frames: window start and count. */
  tw: number;
  tn: number;
  /** Limit hits (ms), last 5 minutes. */
  k: number[];
  /** Read marker: latest seen, latest written to D1. */
  ru: number;
  rf: number;
  /** Said resume (gets broadcasts). */
  h?: 1;
  /** Receipts off: their own setting, or a group of over 20 (the route decides). */
  nr?: 1;
}

type StoredMessage = ChatMessage & { orig?: string };

const toPublic = (m: StoredMessage): ChatMessage => {
  const { orig: _o, ...rest } = m;
  return rest;
};

export class ChatRoom extends DurableObject<Env> {
  private meta: Meta | null = null;
  private headSeq: number | null = null;
  /** Recent messages in memory: cid dedupe and fast replay. */
  private recent: StoredMessage[] | null = null;
  private typingUntil = new Map<string, number>();
  private alarmAt: number | null | undefined = undefined;
  private lastPresence = -1;
  /** Replaced in tests. */
  idleMs: number = CHAT_LIMITS.socketIdleMs;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.initSchema();
    // Heartbeats are answered by the runtime without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(CHAT_PING, CHAT_PONG));
  }

  private initSchema(): void {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS msgs (slot INTEGER PRIMARY KEY, seq INTEGER NOT NULL, body TEXT NOT NULL)",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS held (n INTEGER PRIMARY KEY, body TEXT NOT NULL)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS cooldown (wallet TEXT PRIMARY KEY, until INTEGER NOT NULL)",
    );
  }

  // ------------------------------------------------------------------ identity

  get roomId(): string {
    return this.ctx.id.name ?? "global";
  }

  private get kind(): RoomKind {
    return parseRoomId(this.roomId)?.kind ?? "global";
  }

  private get keep(): number | null {
    return KIND_RULES[this.kind].keep;
  }

  // ------------------------------------------------------------------ entry points

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    this.syncFromHeaders(request.headers);
    if (url.pathname.endsWith("/ws")) return this.upgrade(request);
    if (url.pathname.endsWith("/history") && request.method === "GET") {
      const before = Number(url.searchParams.get("before_seq") ?? "");
      const after = Number(url.searchParams.get("after_seq") ?? "");
      const head = this.head();
      let messages: ChatMessage[];
      if (Number.isInteger(after) && url.searchParams.has("after_seq")) {
        messages = this.range(after + 1, Math.min(head, after + CHAT_LIMITS.pageSize));
      } else {
        const to = Number.isInteger(before) && before > 0 ? Math.min(before - 1, head) : head;
        messages = this.range(to - CHAT_LIMITS.pageSize + 1, to);
      }
      return Response.json(
        { head_seq: head, messages, pinned: this.state().pinned },
        { headers: { "cache-control": "no-store" } },
      );
    }
    return new Response("not found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const now = Date.now();
    const att = this.att(ws);
    if (!att) return;
    att.a = now;
    if (now - att.fw >= 60_000) {
      att.fw = now;
      att.fn = 0;
    }
    att.fn += 1;
    if (att.fn > FRAMES_PER_MINUTE) {
      ws.serializeAttachment(att);
      this.close(ws, 1008, "too many frames");
      return;
    }
    const size = typeof raw === "string" ? raw.length : raw.byteLength;
    if (size > CHAT_LIMITS.maxFrameBytes) {
      this.close(ws, 1009, "frame too big");
      return;
    }
    ws.serializeAttachment(att);
    if (typeof raw !== "string") return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      this.send(ws, { t: "error", code: "bad_frame" });
      return;
    }
    const f = chatClientFrame.safeParse(json);
    if (!f.success) {
      this.send(ws, { t: "error", code: "bad_frame" });
      return;
    }
    switch (f.data.t) {
      case "ping":
        this.sendText(ws, CHAT_PONG);
        return;
      case "resume":
        this.resume(ws, att, f.data.since_seq);
        return;
      case "read":
        this.read(ws, att, f.data.upto);
        return;
      case "typing":
        this.typing(ws, att, now);
        return;
      case "send":
        await this.onSend(ws, att, f.data.cid, f.data.text, f.data.reply_to, now);
        return;
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      /* already closed */
    }
    await this.socketGone(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.socketGone(ws);
  }

  async alarm(): Promise<void> {
    this.alarmAt = null; // it just fired
    const now = Date.now();
    this.closeIdleSockets(now);
    this.expireTyping(now);
    const live = this.sockets();
    if (live.length !== this.lastPresence) this.presence();
    await this.flush(now);
    if (Math.random() < 0.05)
      this.ctx.storage.sql.exec("DELETE FROM cooldown WHERE until < ?", now);
    if (live.length) await this.schedule(now + CHAT_LIMITS.alarmMs);
    // No sockets: nothing is rescheduled; the room sleeps until someone connects.
  }

  // ------------------------------------------------------------------ RPC (from the Worker)

  /** An announcement or a join/leave line, sender "system". Pinned ones stay on top. */
  async system(text: string, opts: { pinned?: boolean } = {}): Promise<ChatMessage | null> {
    const { text: body, problem } = cleanMessage(text, CHAT_LIMITS.textMax);
    if (problem) return null;
    const msg = this.store({ from: SYSTEM_SENDER, text: body, pinned: opts.pinned || undefined });
    if (opts.pinned) {
      this.state().pinned = msg;
      this.saveMeta();
    }
    this.broadcast({ t: "msg", ...toPublic(msg) });
    if (!this.sockets().length) await this.flush(Date.now(), true);
    return toPublic(msg);
  }

  /** Room status from the vault job or the room's owner. Broadcasts `state` when it changed. */
  async setState(status: RoomStatus, readOnly: boolean, note?: string): Promise<void> {
    const m = this.state();
    if (m.status !== status || m.readOnly !== readOnly) {
      m.status = status;
      m.readOnly = readOnly;
      this.saveMeta();
      this.broadcast({ t: "state", status, read_only: readOnly });
    }
    if (note) await this.system(note);
  }

  /** Vault rooms after their cooldown: drop everything and close every socket. */
  async clear(): Promise<void> {
    for (const ws of this.sockets()) this.close(ws, 1000, "room closed");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.initSchema(); // closing sockets still run their close handlers
    this.meta = null;
    this.headSeq = null;
    this.recent = null;
    this.alarmAt = null;
  }

  /**
   * A DM request's one message (route-checked: privacy, blocks, daily and per-pair caps). Until
   * the recipient accepts, the sender's further sends get `request_pending`. Null if the text
   * is refused (empty, over 300 characters, too many lines).
   */
  async requestMessage(from: string, text: string): Promise<ChatMessage | null> {
    const { text: body, problem } = cleanMessage(text, CHAT_LIMITS.requestTextMax);
    if (problem) return null;
    const msg = this.store({ from, text: body });
    this.state().request = { from, sent: 1 };
    this.saveMeta();
    this.broadcast({ t: "msg", ...toPublic(msg) });
    return toPublic(msg);
  }

  /** The recipient accepted (or the request is gone): normal chat from now on. */
  async clearRequest(): Promise<void> {
    if (!this.state().request) return;
    this.state().request = null;
    this.saveMeta();
  }

  /**
   * A member's rights changed (DM accepted, group kick, leave, role, block). `cw` "" means they
   * may post now. "gone" closes their sockets.
   */
  async memberChanged(wallet: string, change: { cw?: string; staff?: boolean; gone?: boolean }) {
    for (const ws of this.ctx.getWebSockets(wallet)) {
      if (change.gone) {
        this.close(ws, 4003, "not available");
        continue;
      }
      const att = this.att(ws);
      if (!att) continue;
      if (change.cw !== undefined) att.cw = change.cw;
      if (change.staff !== undefined) att.st = change.staff ? 1 : undefined;
      ws.serializeAttachment(att);
      if (att.h) this.hello(ws, att);
    }
  }

  /** Is this wallet connected right now (DM notifications only go to absent recipients)? */
  async isOnline(wallet: string): Promise<boolean> {
    return this.ctx.getWebSockets(wallet).some((ws) => ws.readyState === WebSocket.OPEN);
  }

  /** One message (or held message) for moderation's adapter, with its original text. */
  async getMessage(seq: number, held = false): Promise<StoredMessage | null> {
    if (held) {
      const row = this.ctx.storage.sql
        .exec<{ body: string }>("SELECT body FROM held WHERE n = ?", seq)
        .toArray()[0];
      return row ? (JSON.parse(row.body) as StoredMessage) : null;
    }
    return this.rawRange(seq, seq)[0] ?? null;
  }

  /** Moderator or room admin removal: a tombstone and a `del` frame. Idempotent. */
  async remove(seq: number, held = false): Promise<boolean> {
    if (held) {
      this.ctx.storage.sql.exec("DELETE FROM held WHERE n = ?", seq);
      return true;
    }
    const m = this.rawRange(seq, seq)[0];
    if (!m) return false;
    if (m.deleted) return true;
    this.writeMessage({ ...m, deleted: true, orig: m.text, text: "" });
    if (this.state().pinned?.seq === seq) {
      this.state().pinned = null;
      this.saveMeta();
    }
    this.broadcast({ t: "del", seq, id: m.id });
    return true;
  }

  /** Undo a removal, or publish a held message (it gets a new seq). Idempotent. */
  async restore(seq: number, held = false): Promise<boolean> {
    if (held) {
      const h = await this.getMessage(seq, true);
      if (!h) return false;
      this.ctx.storage.sql.exec("DELETE FROM held WHERE n = ?", seq);
      const msg = this.store({ from: h.from, text: h.text, reply_to: h.reply_to });
      this.broadcast({ t: "msg", ...toPublic(msg) });
      return true;
    }
    const m = this.rawRange(seq, seq)[0];
    if (!m?.deleted || m.orig === undefined) return !!m;
    const { orig, deleted: _d, ...rest } = m;
    const back: StoredMessage = { ...rest, text: orig };
    this.writeMessage(back);
    this.broadcast({ t: "msg", ...toPublic(back) });
    return true;
  }

  // ------------------------------------------------------------------ sockets

  private async upgrade(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("expected websocket", { status: 426 });
    const wallet = request.headers.get("x-chat-wallet") || null;
    const now = Date.now();
    if (wallet) {
      const cd = this.ctx.storage.sql
        .exec<{ until: number }>("SELECT until FROM cooldown WHERE wallet = ?", wallet)
        .toArray()[0];
      if (cd && cd.until > now) return new Response("cooling down", { status: 429 });
      if (this.ctx.getWebSockets(wallet).filter(open).length >= CHAT_LIMITS.socketsPerWallet)
        return new Response("too many sockets for this wallet", { status: 429 });
    }
    if (this.sockets().length >= CHAT_LIMITS.maxSockets)
      return new Response("room full", { status: 503 });
    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server, wallet ? [wallet] : []);
    const att: Att = {
      w: wallet,
      cw: request.headers.get("x-chat-write") ?? "signed_out",
      c: now,
      a: now,
      fw: now,
      fn: 0,
      sw: now,
      sn: 0,
      ls: 0,
      tw: now,
      tn: 0,
      k: [],
      ru: 0,
      rf: Number(request.headers.get("x-chat-read") ?? 0) || 0,
    };
    if (request.headers.get("x-chat-staff") === "1") att.st = 1;
    if (request.headers.get("x-chat-receipts") === "0") att.nr = 1;
    att.ru = att.rf;
    server.serializeAttachment(att);
    await this.schedule(now + CHAT_LIMITS.alarmMs);
    if (this.sockets().length <= 50) this.presence(server);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private sockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter(open);
  }

  private att(ws: WebSocket): Att | null {
    return ws.deserializeAttachment() as Att | null;
  }

  private async socketGone(ws: WebSocket): Promise<void> {
    const att = this.att(ws);
    // Write this reader's marker once on leave (D1), and the head if the room just emptied.
    if (att?.w && att.ru > att.rf) {
      att.rf = att.ru;
      ws.serializeAttachment(att);
      await this.flushReads([{ wallet: att.w, upto: att.ru }]);
    }
    if (att?.w) this.typingUntil.delete(att.w);
    const left = this.sockets().filter((s) => s !== ws);
    if (!left.length) await this.flush(Date.now(), true);
    else if (left.length <= 50) this.presence(undefined, ws);
  }

  /**
   * Closes sockets silent for 90 s: a phone that slept never sends a close frame. Live clients
   * ping every 25 s; the runtime answers and records when (no wake-up).
   */
  private closeIdleSockets(now: number): void {
    for (const ws of this.sockets()) {
      const att = this.att(ws);
      const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      const last = Math.max(att?.a ?? 0, att?.c ?? 0, pinged);
      if (now - last > this.idleMs) this.close(ws, 1001, "idle");
    }
  }

  private close(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      /* already closing */
    }
  }

  private sendText(ws: WebSocket, text: string): void {
    try {
      ws.send(text);
    } catch {
      /* closing; its close handler cleans up */
    }
  }

  private send(ws: WebSocket, frame: ChatServerFrame): void {
    this.sendText(ws, JSON.stringify(frame));
  }

  /** To every socket that said resume (the others get history when they do). */
  private broadcast(frame: ChatServerFrame, except?: WebSocket): void {
    const text = JSON.stringify(frame);
    for (const ws of this.sockets()) {
      if (ws !== except && this.att(ws)?.h) this.sendText(ws, text);
    }
  }

  private presence(extra?: WebSocket, gone?: WebSocket): void {
    const count = this.sockets().filter((s) => s !== gone).length;
    this.lastPresence = count;
    this.broadcast({ t: "presence", count }, gone);
    if (extra && !this.att(extra)?.h) return;
  }

  private hello(ws: WebSocket, att: Att): void {
    const m = this.state();
    const canWrite =
      !!att.w &&
      (att.cw === "" || (att.cw === "read_only" && !!att.st)) &&
      m.status === "open" &&
      (!m.readOnly || !!att.st);
    this.send(ws, {
      t: "hello",
      room: this.roomId,
      head_seq: this.head(),
      members_online: this.sockets().length,
      status: m.status,
      read_only: m.readOnly,
      can_write: canWrite,
      you: att.w,
      pinned: m.pinned ? toPublic(m.pinned) : null,
      receipts: KIND_RULES[this.kind].receipts && !att.nr,
    });
  }

  // ------------------------------------------------------------------ frames

  private resume(ws: WebSocket, att: Att, since: number): void {
    const first = !att.h;
    att.h = 1;
    ws.serializeAttachment(att);
    this.hello(ws, att);
    const head = this.head();
    if (since > head) since = 0; // the room was cleared or the client is confused
    if (since === 0 || head - since > CHAT_LIMITS.resumeMaxGap) {
      this.snapshot(ws, head);
    } else if (since < head) {
      const missed = this.range(since + 1, head);
      // Replay only if the room still has every message of the gap; else a snapshot.
      if (missed.length && missed[0]?.seq === since + 1) {
        for (const m of missed) this.send(ws, { t: "msg", ...m });
      } else this.snapshot(ws, head);
    }
    if (first && att.w) {
      // The author's own held messages (only they see them).
      const rows = this.ctx.storage.sql
        .exec<{ body: string }>("SELECT body FROM held ORDER BY n DESC LIMIT 20")
        .toArray();
      for (const r of rows.reverse()) {
        const h = JSON.parse(r.body) as StoredMessage;
        if (h.from === att.w) this.send(ws, { t: "held", id: h.id, text: h.text, at: h.at });
      }
    }
  }

  private snapshot(ws: WebSocket, head: number): void {
    this.send(ws, {
      t: "snapshot",
      head_seq: head,
      messages: this.range(head - CHAT_LIMITS.pageSize + 1, head),
    });
  }

  private read(ws: WebSocket, att: Att, upto: number): void {
    if (!att.w) return;
    const head = this.head();
    const v = Math.min(upto, head);
    if (v <= att.ru) return;
    att.ru = v;
    ws.serializeAttachment(att);
    // Receipts: DMs and small groups only, never for signed-out readers.
    if (KIND_RULES[this.kind].receipts && !att.nr)
      this.broadcast({ t: "read", who: att.w, upto: v }, ws);
  }

  private typing(ws: WebSocket, att: Att, now: number): void {
    if (!att.w || att.cw !== "") return;
    if (now - att.tw >= 60_000) {
      att.tw = now;
      att.tn = 0;
    }
    att.tn += 1;
    ws.serializeAttachment(att);
    if (att.tn > CHAT_LIMITS.typingPerMinute) {
      this.strike(ws, att, now, "rate");
      return;
    }
    const had = (this.typingUntil.get(att.w) ?? 0) > now;
    this.typingUntil.set(att.w, now + CHAT_LIMITS.typingTtlMs);
    if (!had) this.broadcastTyping(now, ws);
  }

  private broadcastTyping(now: number, except?: WebSocket): void {
    const who = [...this.typingUntil.entries()].filter(([, t]) => t > now).map(([w]) => w);
    this.broadcast({ t: "typing", who: who.slice(0, 10) }, except);
  }

  private expireTyping(now: number): void {
    let changed = false;
    for (const [w, t] of this.typingUntil) {
      if (t <= now) {
        this.typingUntil.delete(w);
        changed = true;
      }
    }
    if (changed) this.broadcastTyping(now);
  }

  /** A limit hit: an error frame; the third in five minutes disconnects for 60 s. */
  private strike(
    ws: WebSocket,
    att: Att,
    now: number,
    code: ChatErrorCode,
    cid?: string,
    retryMs?: number,
  ) {
    att.k = [...att.k.filter((t) => now - t < CHAT_LIMITS.strikeWindowMs), now];
    ws.serializeAttachment(att);
    if (att.k.length >= CHAT_LIMITS.strikesMax && att.w) {
      this.ctx.storage.sql.exec(
        "INSERT INTO cooldown (wallet, until) VALUES (?, ?) ON CONFLICT(wallet) DO UPDATE SET until = excluded.until",
        att.w,
        now + CHAT_LIMITS.cooldownMs,
      );
      for (const s of this.ctx.getWebSockets(att.w)) {
        this.send(s, { t: "error", code: "cooldown", retry_ms: CHAT_LIMITS.cooldownMs });
        this.close(s, 4008, "cooldown");
      }
      return;
    }
    this.send(ws, { t: "error", code, cid, retry_ms: retryMs });
  }

  private async onSend(
    ws: WebSocket,
    att: Att,
    cid: string,
    rawText: string,
    replyTo: number | undefined,
    now: number,
  ): Promise<void> {
    const err = (code: ChatErrorCode, retryMs?: number) =>
      this.send(ws, { t: "error", code, cid, retry_ms: retryMs });
    const wallet = att.w;
    const m = this.state();
    if (!wallet) return err("read_only");
    // A retried send with the same cid gets the original message back, not a second copy.
    const dup = this.recentMessages().find((x) => x.from === wallet && x.cid === cid);
    if (dup) return this.send(ws, { t: "msg", ...toPublic(dup) });
    if (att.cw === "not_available") return err("not_available");
    const staffWrite = !!att.st && (att.cw === "" || att.cw === "read_only");
    if (m.status !== "open" || (m.readOnly && !att.st) || (att.cw !== "" && !staffWrite))
      return err("read_only");

    // DM request: one message, 300 characters, until the recipient accepts.
    const req = this.kind === "dm" && m.request?.from === wallet ? m.request : null;
    if (req && req.sent >= 1) return err("request_pending");
    const { text, problem } = cleanMessage(
      rawText,
      req ? CHAT_LIMITS.requestTextMax : CHAT_LIMITS.textMax,
    );
    if (problem) return err(problem);

    // Rate: 5 per 10 s across this wallet's sockets; slow mode by kind.
    const mine = this.ctx.getWebSockets(wallet).map((s) => (s === ws ? att : this.att(s)));
    let inWindow = 0;
    let lastSend = 0;
    for (const a of mine) {
      if (!a) continue;
      if (now - a.sw < CHAT_LIMITS.sendWindowMs) inWindow += a.sn;
      lastSend = Math.max(lastSend, a.ls);
    }
    if (now - att.sw >= CHAT_LIMITS.sendWindowMs) {
      att.sw = now;
      att.sn = 0;
    }
    if (inWindow >= CHAT_LIMITS.sendsPerWindow)
      return this.strike(ws, att, now, "rate", cid, att.sw + CHAT_LIMITS.sendWindowMs - now);
    const slow = KIND_RULES[this.kind].slowModeMs;
    if (slow && now - lastSend < slow)
      return this.strike(ws, att, now, "slow", cid, lastSend + slow - now);
    att.sn += 1;
    att.ls = now;
    ws.serializeAttachment(att);

    // Safety: sanctions and scope policy, the DM block re-check, then the content check.
    const scope = scopeFor(this.kind, parseRoomId(this.roomId)?.ref);
    try {
      const v = await safety.canPostIn(this.env, wallet, scope, replyTo ? "reply" : "message");
      if (!v.ok) {
        return err(
          v.reason === "sanctioned"
            ? "sanctioned"
            : v.reason === "guidelines"
              ? "guidelines"
              : v.reason === "rate"
                ? "rate"
                : "not_available",
        );
      }
      if (this.kind === "dm") {
        const head = this.head();
        if (head - (m.blockCheckedAt ?? 0) >= CHAT_LIMITS.blockRecheckEvery) {
          const peer = dmMembers(this.roomId)?.find((w) => w !== wallet) ?? "";
          const ok = await safety.canInteract(this.env, wallet, peer, "reply");
          m.blockCheckedAt = head;
          if (!ok.ok) {
            for (const s of this.sockets()) this.close(s, 4003, "not available");
            return;
          }
        }
      }
      const check = await safety.checkContent(this.env, { wallet, scope, kind: "message", text });
      if (check.verdict === "block") return err("blocked_content");
      if (check.verdict === "hold") {
        const h = this.storeHeld({ from: wallet, text, reply_to: replyTo, cid });
        this.send(ws, { t: "held", id: h.id, cid, text: h.text, at: h.at });
        this.ctx.waitUntil(
          safety
            .reportHeld(this.env, {
              kind: "message",
              id: h.id,
              scope,
              author: wallet,
              text,
              labels: check.labels,
            })
            .catch((e) => log("warn", "chat.report_held_failed", { err: String(e) })),
        );
        return;
      }
    } catch (e) {
      log("warn", "chat.safety_failed", { room: this.kind, err: String(e) });
      return err("storage", 3_000);
    }

    let msg: StoredMessage;
    try {
      msg = this.store({ from: wallet, text, reply_to: replyTo, cid });
    } catch (e) {
      // Storage failed: tell the sender (the client resends the same cid) and keep the socket.
      log("error", "chat.store_failed", { room: this.kind, err: String(e) });
      return err("storage", 3_000);
    }
    if (req) {
      req.sent += 1;
      this.saveMeta();
    }
    this.typingUntil.delete(wallet);
    this.broadcast({ t: "msg", ...toPublic(msg) });
    if (!att.h) this.send(ws, { t: "msg", ...toPublic(msg) });
    // The sender has read their own message.
    att.ru = Math.max(att.ru, msg.seq);
    ws.serializeAttachment(att);
    if (this.kind === "dm" && !req) this.ctx.waitUntil(this.notifyDm(wallet, msg.seq));
  }

  /** A normal DM notifies only a recipient with no live socket here, once per 5-minute bucket. */
  private async notifyDm(from: string, seq: number): Promise<void> {
    const peer = dmMembers(this.roomId)?.find((w) => w !== from);
    if (!peer || this.ctx.getWebSockets(peer).some(open)) return;
    const bucket = Math.floor(Date.now() / CHAT_LIMITS.dmNotifyBucketMs);
    await notifier.notify(this.env, {
      kind: "dm",
      to: peer,
      actor: from,
      ref: { type: "chat_room", id: this.roomId },
      dedupeKey: `dm:${this.roomId}:${bucket}`,
      groupKey: `dm:${this.roomId}`,
      // Never the text: DMs stay out of notifications (dm-requests-and-harassment.md).
      data: { seq, url: `/chat/${encodeURIComponent(this.roomId)}` },
    });
  }

  // ------------------------------------------------------------------ storage

  private state(): Meta {
    if (this.meta) return this.meta;
    const row = this.ctx.storage.sql
      .exec<{ v: string }>("SELECT v FROM meta WHERE k = 'room'")
      .toArray()[0];
    this.meta = row
      ? (JSON.parse(row.v) as Meta)
      : {
          status: "open",
          readOnly: false,
          pinned: null,
          head: 0,
          flushedHead: 0,
          flushedAt: 0,
          heldN: 0,
          request: null,
        };
    return this.meta;
  }

  private saveMeta(): void {
    const m = this.state();
    m.head = Math.max(m.head, this.headSeq ?? 0);
    this.ctx.storage.sql.exec(
      "INSERT INTO meta (k, v) VALUES ('room', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      JSON.stringify(m),
    );
  }

  /** Room status and read-only flag as D1 has them (the route sends them on every connect). */
  private syncFromHeaders(h: Headers): void {
    const status = h.get("x-chat-status") as RoomStatus | null;
    if (!status) return;
    const readOnly = h.get("x-chat-readonly") === "1";
    const m = this.state();
    if (m.status !== status || m.readOnly !== readOnly) {
      m.status = status;
      m.readOnly = readOnly;
      this.saveMeta();
    }
  }

  private slot(seq: number): number {
    const keep = this.keep;
    return keep ? seq % keep : seq;
  }

  /**
   * Newest seq. Kept in memory; after a wake-up it is the last checkpoint plus whatever the next
   * 32 slots hold (the head is checkpointed at least every 32 messages), so no index is needed.
   */
  private head(): number {
    if (this.headSeq !== null) return this.headSeq;
    const base = this.state().head;
    let head = base;
    for (const r of this.slotRows(base + 1, base + HEAD_CHECKPOINT)) head = Math.max(head, r.seq);
    this.headSeq = head;
    return head;
  }

  /** Rows in the slots of seqs from..to (the ring may hold older laps; callers check seq). */
  private slotRows(from: number, to: number): { seq: number; body: string }[] {
    if (to < from) return [];
    const sql = this.ctx.storage.sql;
    const keep = this.keep;
    if (!keep || to - from + 1 >= keep) {
      const lo = keep ? 0 : from;
      const hi = keep ? keep - 1 : to;
      return sql
        .exec<{ seq: number; body: string }>(
          "SELECT seq, body FROM msgs WHERE slot BETWEEN ? AND ?",
          lo,
          hi,
        )
        .toArray();
    }
    const a = from % keep;
    const b = to % keep;
    const q = "SELECT seq, body FROM msgs WHERE slot BETWEEN ? AND ?";
    return a <= b
      ? sql.exec<{ seq: number; body: string }>(q, a, b).toArray()
      : [
          ...sql.exec<{ seq: number; body: string }>(q, a, keep - 1).toArray(),
          ...sql.exec<{ seq: number; body: string }>(q, 0, b).toArray(),
        ];
  }

  /** Stored messages with from ≤ seq ≤ to, in order (with moderators' original text). */
  private rawRange(from: number, to: number): StoredMessage[] {
    const lo = Math.max(1, from);
    if (to < lo) return [];
    return this.slotRows(lo, to)
      .filter((r) => r.seq >= lo && r.seq <= to)
      .sort((x, y) => x.seq - y.seq)
      .map((r) => JSON.parse(r.body) as StoredMessage);
  }

  private range(from: number, to: number): ChatMessage[] {
    return this.rawRange(from, to).map(toPublic);
  }

  private recentMessages(): StoredMessage[] {
    if (!this.recent) {
      const head = this.head();
      this.recent = this.rawRange(head - CHAT_LIMITS.pageSize + 1, head);
    }
    return this.recent;
  }

  private writeMessage(m: StoredMessage): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO msgs (slot, seq, body) VALUES (?, ?, ?) ON CONFLICT(slot) DO UPDATE SET seq = excluded.seq, body = excluded.body",
      this.slot(m.seq),
      m.seq,
      JSON.stringify(m),
    );
    if (this.recent) {
      const i = this.recent.findIndex((x) => x.seq === m.seq);
      if (i >= 0) this.recent[i] = m;
    }
  }

  /** Numbers, stores (one row write) and returns a new message. Throws if storage fails. */
  private store(input: {
    from: string;
    text: string;
    reply_to?: number;
    cid?: string;
    pinned?: boolean;
  }): StoredMessage {
    const seq = this.head() + 1;
    const msg: StoredMessage = {
      seq,
      id: messageId(this.roomId, seq),
      from: input.from,
      text: input.text,
      at: Date.now(),
    };
    if (input.reply_to && input.reply_to < seq) msg.reply_to = input.reply_to;
    if (input.cid) msg.cid = input.cid;
    if (input.pinned) msg.pinned = true;
    this.writeMessage(msg);
    this.headSeq = seq;
    const recent = this.recentMessages();
    if (recent.at(-1)?.seq !== seq) recent.push(msg);
    if (recent.length > CHAT_LIMITS.pageSize)
      recent.splice(0, recent.length - CHAT_LIMITS.pageSize);
    if (seq - this.state().head >= HEAD_CHECKPOINT) this.saveMeta();
    return msg;
  }

  private storeHeld(input: {
    from: string;
    text: string;
    reply_to?: number;
    cid?: string;
  }): StoredMessage {
    const m = this.state();
    m.heldN += 1;
    const msg: StoredMessage = {
      seq: m.heldN,
      id: heldMessageId(this.roomId, m.heldN),
      from: input.from,
      text: input.text,
      at: Date.now(),
      held: true,
    };
    if (input.reply_to) msg.reply_to = input.reply_to;
    this.ctx.storage.sql.exec(
      "INSERT INTO held (n, body) VALUES (?, ?)",
      m.heldN,
      JSON.stringify(msg),
    );
    this.saveMeta();
    return msg;
  }

  // ------------------------------------------------------------------ D1 batches

  /**
   * Writes the room head (and every reader's marker) to D1, at most once per 30 s unless
   * `force` (room emptied). D1 down: live chat keeps working and the next alarm retries.
   */
  private async flush(now: number, force = false): Promise<void> {
    const m = this.state();
    const head = this.head();
    const reads: { wallet: string; upto: number }[] = [];
    for (const ws of this.sockets()) {
      const att = this.att(ws);
      if (att?.w && att.ru > att.rf) reads.push({ wallet: att.w, upto: att.ru });
    }
    if (head <= m.flushedHead && !reads.length) return;
    if (!force && now - m.flushedAt < CHAT_LIMITS.flushMs) return;
    const db = this.env.DB;
    const stmts: D1PreparedStatement[] = [];
    if (head > m.flushedHead) {
      const last = this.recentMessages().at(-1);
      stmts.push(
        db
          .prepare(
            "UPDATE chat_rooms SET head_seq = MAX(head_seq, ?1), last_message_at = ?2, updated_at = ?3 WHERE id = ?4",
          )
          .bind(head, Math.floor((last?.at ?? now) / 1000), Math.floor(now / 1000), this.roomId),
      );
    }
    stmts.push(...this.readStatements(reads, now));
    try {
      await db.batch(stmts);
    } catch (e) {
      log("warn", "chat.flush_failed", { room: this.kind, err: String(e) });
      return; // retried on the next alarm
    }
    for (const ws of this.sockets()) {
      const att = this.att(ws);
      if (att?.w && att.ru > att.rf) {
        att.rf = att.ru;
        ws.serializeAttachment(att);
      }
    }
    m.flushedHead = head;
    m.flushedAt = now;
    this.saveMeta();
  }

  private readStatements(
    reads: { wallet: string; upto: number }[],
    now: number,
  ): D1PreparedStatement[] {
    const t = Math.floor(now / 1000);
    const membersOnly = KIND_RULES[this.kind].membersOnly;
    return reads.map((r) =>
      membersOnly
        ? this.env.DB.prepare(
            "UPDATE chat_members SET last_read_seq = MAX(last_read_seq, ?1), updated_at = ?2 WHERE room_id = ?3 AND wallet = ?4",
          ).bind(r.upto, t, this.roomId, r.wallet)
        : this.env.DB.prepare(
            `INSERT INTO chat_members (room_id, wallet, role, status, last_read_seq, created_at, updated_at)
             VALUES (?3, ?4, 'member', 'active', ?1, ?2, ?2)
             ON CONFLICT (room_id, wallet) DO UPDATE SET
               last_read_seq = MAX(last_read_seq, excluded.last_read_seq), updated_at = excluded.updated_at`,
          ).bind(r.upto, t, this.roomId, r.wallet),
    );
  }

  private async flushReads(reads: { wallet: string; upto: number }[]): Promise<void> {
    try {
      await this.env.DB.batch(this.readStatements(reads, Date.now()));
    } catch (e) {
      log("warn", "chat.read_flush_failed", { err: String(e) });
    }
  }

  /** Moves the alarm only when it must come sooner (no storage write under an existing alarm). */
  private async schedule(at: number): Promise<void> {
    if (this.alarmAt === undefined) this.alarmAt = await this.ctx.storage.getAlarm();
    if (this.alarmAt === null || this.alarmAt > at) {
      await this.ctx.storage.setAlarm(at);
      this.alarmAt = at;
    }
  }
}

const open = (ws: WebSocket) =>
  ws.readyState !== WebSocket.CLOSING && ws.readyState !== WebSocket.CLOSED;
