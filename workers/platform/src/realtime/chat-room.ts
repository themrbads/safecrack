// Owned by workstream: chat. One ChatRoom Durable Object per room id (global, vault:<round>,
// asset:SOL, dm:<opaque>, group:<id> ...), over hibernating WebSockets. Patterns copied from
// vault-room.ts (ADR 0005); protocol, storage and costs in ADR 0015.
//
// Trust: the Worker route checks Origin, session, read access and the per-IP connect limit, then
// forwards the upgrade with the wallet and its rights in x-chat-* headers. This object is not
// reachable from outside, and the route strips any x-chat-* header a client sent.
//
// Wallets stay in here. Every frame that leaves goes through `view`, which swaps the stored wallet
// for an author id (the wallet if its owner shows it, else a `~` alias that differs per room) and
// the profile's card; typing and read frames use the same ids.
//
// Storage (this object's SQLite), shaped so one message costs one row write:
//   msgs(slot PK, seq, body)  a ring: slot = seq % keep (300 public, 500 global, 2,000 DMs,
//                             3,000 groups), so nothing grows and nothing needs deleting
//   held(n PK, wallet, at, body)  messages the content check held (author-only, no seq, 200 kept)
//   held_day(wallet PK, day, n)   held messages per wallet per UTC day (the daily mute counts these)
//   meta(k PK, v)             room state, written on state changes and every 32 messages
//   cooldown(wallet PK, until)
//   quota(wallet PK, day, n)  posts per wallet per UTC day, saved every 10th post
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
  heldMessageId,
  messageId,
  parseRoomId,
  type RoomKind,
  type RoomStatus,
  SYSTEM_SENDER,
} from "@safecrack/shared/chat";
import { isSpectateEmoji, SPECTATE_LIMITS } from "@safecrack/shared/spectate";
import { dmPeers, REQUEST_RESERVATION_SECS } from "../chat/dm-pairs";
import { notifier, safety } from "../chat/deps";
import { KIND_RULES, scopeFor } from "../chat/rules";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { getProfileCards, PRIVACY_LAG_MS } from "../profiles/cards";

/** Head is saved to meta at least every this many messages; wake-up scans at most this many. */
const HEAD_CHECKPOINT = 32;
/** Frames of any kind per socket per minute before it is closed (1008). */
const FRAMES_PER_MINUTE = 120;
/** The daily post count is saved every this many posts (and padded by this much after a wake-up). */
const QUOTA_SAVE_EVERY = 10;
/** A profile card (and so a hidden-wallet alias) is looked up again after this long. */
const AUTHOR_TTL_MS = PRIVACY_LAG_MS;
const DAY_MS = 86_400_000;

interface Removal {
  seq: number;
  id: string;
  at: number;
  /** The author deleted it themselves: the original is kept for moderators for 7 days only. */
  ad?: 1;
}

/**
 * What a moderator can still see after a block erased a DM, or an author deleted a message:
 * a harasser must not be able to destroy the evidence before the other side reports. The
 * victim of a blocked DM can report for the same time (`participantOf`).
 */
const EVIDENCE_KEEP_MS = 7 * 86_400_000;

interface Meta {
  status: RoomStatus;
  readOnly: boolean;
  pinned: ChatMessage | null;
  /** Head as of the last checkpoint (the real head is found on wake-up, see loadHead). */
  head: number;
  /** Newest message that isn't a join/leave line: what D1's head_seq (and so unread) follows. */
  loud?: number;
  /** Head last written to D1, and when. */
  flushedHead: number;
  flushedAt: number;
  /** Read markers last written to D1 (DMs and groups only). */
  readFlushedAt?: number;
  /** Held messages so far (ids h1, h2 ...). */
  heldN: number;
  /** DM request in progress: the sender may post `sent` < 1 message until accepted. */
  request: { from: string; sent: number; attempt?: number } | null;
  /** Last head at which the DM block check ran. */
  blockCheckedAt?: number;
  /** Secret salt of this room's hidden-wallet aliases. */
  salt?: string;
  /** The latest removals, so a client that reconnects learns about the ones it missed. */
  removed?: Removal[];
  /** A block closed this DM: nobody can open it, and the messages are dropped 7 days later. */
  retiredAt?: number;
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
  /** Last accepted reaction (ms). */
  rl?: number;
  /** Limit hits (ms), last 5 minutes. */
  k: number[];
  /** Read marker: latest seen, latest written to D1. */
  ru: number;
  rf: number;
  /** Receipt: last one broadcast (ms), and one is waiting for the alarm. */
  rb: number;
  rp?: 1;
  /** Said resume (gets the hello and the replay). */
  h?: 1;
  /** Receipts off: their own setting, or a group of over 20 (the route decides). */
  nr?: 1;
  /** Session id (hash) and when it was last checked against the session table. */
  sid?: string;
  sk: number;
  /** DMs and groups: wallets this reader blocked or was blocked by; their messages are not sent. */
  bl?: string[];
}

type StoredMessage = ChatMessage & {
  orig?: string;
  q?: 1;
  removedAt?: number;
  authorDeleted?: 1;
};

type Author = NonNullable<ChatMessage["author"]>;

/** Held rows keep the sender and their client id (retries must not make a second row). */
type HeldMessage = StoredMessage & { cid?: string };

const toPublic = (m: StoredMessage): ChatMessage => {
  const { orig: _o, q: _q, removedAt: _r, authorDeleted: _a, ...rest } = m;
  return rest;
};

const hex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");

export class ChatRoom extends DurableObject<Env> {
  private meta: Meta | null = null;
  private headSeq: number | null = null;
  private loudSeq = 0;
  /** Recent messages in memory: cid dedupe and fast replay. */
  private recent: StoredMessage[] | null = null;
  private typingUntil = new Map<string, number>();
  /** Reaction counts of the open window (never stored) and when the window closes (ms, 0 = none). */
  private reactions = new Map<string, number>();
  private reactionAt = 0;
  private alarmAt: number | null | undefined = undefined;
  private lastPresence = -1;
  /** wallet → how to show them (id and card), looked up through profiles' cards. */
  private authors = new Map<string, { at: number; id: string; card: Author }>();
  /** `wallet:cid` of sends being checked right now. */
  private inflight = new Set<string>();
  private quota = new Map<string, { day: number; n: number; saved: number }>();
  private requestVersion = 0;
  private peers: [string, string] | null | undefined;
  /** Sockets that said resume (rebuilt from their attachments once after a wake-up). */
  private resumed: Set<WebSocket> | null = null;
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
    sql.exec(
      "CREATE INDEX IF NOT EXISTS msgs_with_original ON msgs (seq) WHERE body ->> 'orig' IS NOT NULL",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS held (n INTEGER PRIMARY KEY, wallet TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL)",
    );
    sql.exec("CREATE INDEX IF NOT EXISTS held_wallet ON held (wallet, at)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS held_day (wallet TEXT PRIMARY KEY, day INTEGER NOT NULL, n INTEGER NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS cooldown (wallet TEXT PRIMARY KEY, until INTEGER NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS quota (wallet TEXT PRIMARY KEY, day INTEGER NOT NULL, n INTEGER NOT NULL)",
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

  private get membersOnly(): boolean {
    return KIND_RULES[this.kind].membersOnly;
  }

  // ------------------------------------------------------------------ how authors are shown

  private async alias(wallet: string): Promise<string> {
    const m = this.state();
    if (!m.salt) {
      m.salt = hex(crypto.getRandomValues(new Uint8Array(16)).buffer as ArrayBuffer);
      this.saveMeta();
    }
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${m.salt}:${wallet}`),
    );
    return `~${hex(digest).slice(0, 12)}`;
  }

  /** Looks up the cards of these wallets (one D1 batch for cards past their TTL). */
  private async prime(wallets: Iterable<string>): Promise<void> {
    const now = Date.now();
    const need = [...new Set([...wallets].filter((w) => w && w !== SYSTEM_SENDER))].filter(
      (w) => (this.authors.get(w)?.at ?? 0) < now - AUTHOR_TTL_MS,
    );
    if (!need.length) return;
    let cards: Awaited<ReturnType<typeof getProfileCards>>;
    try {
      cards = await getProfileCards(this.env, need);
    } catch (e) {
      // Fail closed: an expired card is not reused, and nobody is shown under an alias that a
      // reader's block (by wallet) would not match. Their messages wait until cards load again.
      log("warn", "chat.cards_failed", { err: String(e) });
      for (const w of need) this.authors.delete(w);
      return;
    }
    for (const w of need) {
      const c = cards.get(w);
      const id = c?.wallet ? w : await this.alias(w);
      this.authors.set(w, {
        at: now,
        id,
        card: c
          ? { handle: c.handle, name: c.displayName, avatar: c.avatar, href: c.href }
          : { handle: null, name: null, avatar: null, href: null },
      });
    }
  }

  /** A stored message as the client gets it. Call `prime` for its author first. */
  private view(m: StoredMessage): ChatMessage {
    const pub = toPublic(m);
    if (pub.from === SYSTEM_SENDER) return pub;
    const a = this.authors.get(pub.from);
    return { ...pub, from: a?.id ?? "~unknown", author: a?.card };
  }

  private async views(msgs: StoredMessage[], bl?: string[]): Promise<ChatMessage[]> {
    const shown = bl?.length ? msgs.filter((m) => !bl.includes(m.from)) : msgs;
    await this.prime(shown.map((m) => m.from));
    return shown.filter((m) => this.known(m.from)).map((m) => this.view(m));
  }

  /** Is this author resolved (after `prime`)? A system line always is. */
  private known(wallet: string): boolean {
    return wallet === SYSTEM_SENDER || this.authors.has(wallet);
  }

  /** The id other clients see for this wallet (after `prime`). */
  private idOf(wallet: string): string | null {
    return this.authors.get(wallet)?.id ?? null;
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
      let raw: StoredMessage[];
      if (Number.isInteger(after) && url.searchParams.has("after_seq")) {
        raw = this.rawRange(after + 1, Math.min(head, after + CHAT_LIMITS.pageSize));
      } else {
        const to = Number.isInteger(before) && before > 0 ? Math.min(before - 1, head) : head;
        raw = this.rawRange(to - CHAT_LIMITS.pageSize + 1, to);
      }
      const bl = (request.headers.get("x-chat-blocked") ?? "").split(",").filter(Boolean);
      const messages = await this.views(raw, this.membersOnly ? bl : undefined);
      return Response.json(
        { head_seq: head, messages, pinned: this.pinnedView() },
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
    // Bytes, not characters: a string of 4,000 emoji is 16,000 bytes on the wire.
    const size =
      typeof raw !== "string"
        ? raw.byteLength
        : raw.length * 3 <= CHAT_LIMITS.maxFrameBytes
          ? raw.length
          : new TextEncoder().encode(raw).byteLength;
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
        await this.resume(ws, att, f.data.since_seq);
        return;
      case "read":
        await this.read(ws, att, f.data.upto, now);
        return;
      case "typing":
        await this.typing(ws, att, now);
        return;
      case "react":
        await this.react(ws, att, f.data.emoji, now);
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
    await this.checkSessions(now);
    this.expireTyping(now);
    this.flushReactions(now);
    await this.sendPendingReceipts(now);
    const live = this.sockets();
    if (live.length) await this.prime(live.map((s) => this.att(s)?.w ?? ""));
    if (live.length !== this.lastPresence) this.presence();
    await this.flush(now);
    if (Math.random() < 0.05) {
      this.ctx.storage.sql.exec("DELETE FROM cooldown WHERE until < ?", now);
      this.ctx.storage.sql.exec("DELETE FROM quota WHERE day < ?", Math.floor(now / DAY_MS));
      this.ctx.storage.sql.exec("DELETE FROM held_day WHERE day < ?", Math.floor(now / DAY_MS));
    }
    if (live.length) await this.schedule(now + this.alarmDelay());
    // No sockets: nothing is rescheduled; the room sleeps until someone connects.
  }

  // ------------------------------------------------------------------ RPC (from the Worker)

  /** The real head, for read markers sent over HTTP (D1's copy can be 30 s old). */
  async headSeqNow(): Promise<number> {
    return this.head();
  }

  /**
   * An announcement or a join/leave line, sender "system". Pinned ones stay on top. A `quiet`
   * line (join, leave) takes a seq but doesn't count as unread.
   */
  async system(
    text: string,
    opts: { pinned?: boolean; quiet?: boolean } = {},
  ): Promise<ChatMessage | null> {
    const { text: body, problem } = cleanMessage(text, CHAT_LIMITS.textMax);
    if (problem) return null;
    const msg = this.store({
      from: SYSTEM_SENDER,
      text: body,
      pinned: opts.pinned || undefined,
      quiet: opts.quiet,
    });
    if (opts.pinned) {
      this.state().pinned = msg;
      this.saveMeta();
    }
    await this.fanout(msg);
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

  /**
   * Drops everything and closes every socket: vault rooms after their cooldown, a group that was
   * closed, a DM that was removed. D1's head and read markers go back to zero with it.
   */
  async clear(): Promise<void> {
    for (const ws of this.sockets()) {
      // Their close handlers must not write an old read marker back over the zero below.
      try {
        const a = this.att(ws);
        if (a) {
          a.ru = 0;
          a.rf = 0;
          ws.serializeAttachment(a);
        }
      } catch {
        /* closing already */
      }
      this.close(ws, 1000, "room closed");
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.initSchema(); // closing sockets still run their close handlers
    this.meta = null;
    this.headSeq = null;
    this.loudSeq = 0;
    this.recent = null;
    this.alarmAt = null;
    this.authors.clear();
    this.resumed = null;
    this.quota.clear();
    this.inflight.clear();
    try {
      await this.env.DB.batch([
        this.env.DB.prepare(
          "UPDATE chat_rooms SET head_seq = 0, last_message_at = NULL, pinned_text = NULL, prune_at = NULL WHERE id = ?",
        ).bind(this.roomId),
        this.env.DB.prepare("UPDATE chat_members SET last_read_seq = 0 WHERE room_id = ?").bind(
          this.roomId,
        ),
      ]);
    } catch (e) {
      log("warn", "chat.clear_d1_failed", { err: String(e) });
    }
  }

  /**
   * Store the one message for a D1 reservation. Its sender and attempt identify the
   * durable receipt, so a lost RPC response can be retried without storing new text.
   */
  async requestMessage(from: string, to: string, text: string, attempt: number): Promise<boolean> {
    const version = this.requestVersion;
    const allowed = await this.env.DB.prepare(
      `SELECT 1 FROM chat_requests WHERE sender = ?1 AND recipient = ?2 AND room_id = ?3
        AND attempts = ?4 AND status = 'preparing' AND updated_at > ?5`,
    )
      .bind(
        from,
        to,
        this.roomId,
        attempt,
        Math.floor(Date.now() / 1000) - REQUEST_RESERVATION_SECS,
      )
      .first();
    const state = this.state();
    if (!allowed || state.retiredAt || version !== this.requestVersion) return false;
    const current = state.request;
    if (current?.from === from && (current.attempt ?? 1) === attempt) return true;
    const { text: body, problem } = cleanMessage(text, CHAT_LIMITS.requestTextMax);
    if (problem) return false;
    try {
      this.ctx.storage.transactionSync(() => {
        this.store({ from, text: body });
        state.request = { from, sent: 1, attempt };
        this.saveMeta();
      });
    } catch (err) {
      // The transaction also rolls back the message when writing its receipt fails.
      // Reload the caches before the next retry reads the head or receipt.
      this.meta = null;
      this.headSeq = null;
      this.loudSeq = 0;
      this.recent = null;
      throw err;
    }
    return true;
  }

  /** The recipient accepted (or the request is gone): normal chat from now on. */
  async clearRequest(): Promise<void> {
    this.requestVersion++;
    if (!this.state().request) return;
    this.state().request = null;
    this.saveMeta();
  }

  /**
   * A member's rights changed (DM accepted, group kick, leave, role, block). `cw` "" means they
   * may post now. "gone" closes their sockets. `blocks` adds wallets whose messages they no
   * longer get (a block in a group both are in).
   */
  async memberChanged(
    wallet: string,
    change: { cw?: string; staff?: boolean; gone?: boolean; blocks?: string[] },
  ) {
    for (const ws of this.ctx.getWebSockets(wallet)) {
      if (change.gone) {
        this.close(ws, 4003, "not available");
        continue;
      }
      const att = this.att(ws);
      if (!att) continue;
      if (change.cw !== undefined) att.cw = change.cw;
      if (change.staff !== undefined) att.st = change.staff ? 1 : undefined;
      if (change.blocks?.length)
        att.bl = [...new Set([...(att.bl ?? []), ...change.blocks])].slice(0, MAX_BLOCKED);
      ws.serializeAttachment(att);
      if (att.h) await this.hello(ws, att);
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
    const message = this.rawRange(seq, seq)[0];
    if (message?.orig === undefined) return message ?? null;
    const legacy =
      message.removedAt === undefined
        ? this.state().removed?.find((r) => r.seq === seq)
        : undefined;
    const removedAt = message.removedAt ?? legacy?.at ?? 0;
    if (
      (!message.authorDeleted && !legacy?.ad && removedAt > 0) ||
      removedAt > Date.now() - EVIDENCE_KEEP_MS
    )
      return message;
    const { orig: _original, ...tombstone } = message;
    return tombstone;
  }

  /**
   * Moderator or room admin removal: a tombstone and a `del` frame, the original kept for a
   * moderator to restore. An author's own deletion keeps evidence for seven days and cannot be
   * reversed.
   * Idempotent.
   */
  async remove(seq: number, held = false, opts: { dropOriginal?: boolean } = {}): Promise<boolean> {
    if (held) {
      this.ctx.storage.sql.exec("DELETE FROM held WHERE n = ?", seq);
      return true;
    }
    const m = this.rawRange(seq, seq)[0];
    if (!m) return false;
    const meta = this.state();
    // Already removed: an author deleting after a moderator keeps the moderator's longer window
    // (and its restore), so a deletion can't cut the evidence of a report.
    if (m.deleted) return true;
    // Everybody but moderators stops seeing the text at once. The original stays (7 days for the
    // author's own delete, moderation's retention for a removal) so a report still has evidence.
    const { orig: _o, ...rest } = m;
    const at = Date.now();
    const authorDeleted = opts.dropOriginal ? (1 as const) : undefined;
    this.writeMessage({
      ...rest,
      deleted: true,
      text: "",
      orig: m.orig ?? m.text,
      removedAt: at,
      authorDeleted,
    });
    meta.removed = [
      ...(meta.removed ?? []).filter((r) => r.seq !== seq),
      { seq, id: m.id, at, ...(authorDeleted ? { ad: authorDeleted } : {}) },
    ].slice(-CHAT_LIMITS.removalLog);
    const wasPinned = meta.pinned?.seq === seq;
    if (wasPinned) meta.pinned = null;
    this.saveMeta();
    this.broadcast({ t: "del", seq, id: m.id });
    this.ctx.waitUntil(this.markD1(wasPinned, true));
    return true;
  }

  /** D1 follows a removal: the room list's pinned text, and when retention should look here. */
  private async markD1(clearPinned: boolean, prune: boolean): Promise<void> {
    try {
      await this.env.DB.prepare(
        `UPDATE chat_rooms SET pinned_text = CASE WHEN ?2 THEN NULL ELSE pinned_text END,
                               prune_at = CASE WHEN ?3 THEN MIN(COALESCE(prune_at, ?4), ?4) ELSE prune_at END
          WHERE id = ?1`,
      )
        .bind(
          this.roomId,
          clearPinned ? 1 : 0,
          prune ? 1 : 0,
          Math.floor((Date.now() + EVIDENCE_KEEP_MS) / 1000), // wake-up time: the shortest retention
        )
        .run();
    } catch (e) {
      log("warn", "chat.mark_failed", { err: String(e) });
    }
  }

  /** Undo a removal, or publish a held message (it gets a new seq). Idempotent. */
  async restore(seq: number, held = false): Promise<boolean> {
    if (held) {
      const h = await this.getMessage(seq, true);
      if (!h) return false;
      this.ctx.storage.sql.exec("DELETE FROM held WHERE n = ?", seq);
      const msg = this.store({ from: h.from, text: h.text, reply_to: h.reply_to });
      await this.fanout(msg);
      return true;
    }
    const m = this.rawRange(seq, seq)[0];
    if (!m?.deleted || m.orig === undefined) return !!m;
    const legacyRemoval =
      m.removedAt === undefined ? this.state().removed?.find((r) => r.seq === seq) : undefined;
    // Old tombstones that fell out of the replay log cannot be classified safely.
    if (m.authorDeleted || legacyRemoval?.ad || (m.removedAt === undefined && !legacyRemoval))
      return false;
    const { orig, deleted: _d, removedAt: _r, authorDeleted: _a, ...rest } = m;
    const back: StoredMessage = { ...rest, text: orig };
    this.writeMessage(back);
    const meta = this.state();
    meta.removed = (meta.removed ?? []).filter((r) => r.seq !== seq);
    this.saveMeta();
    await this.fanout(back);
    return true;
  }

  /**
   * Retention: held messages older than `cutoffs.held` go, and so does the original text of
   * messages removed before `cutoffs.removed` (unix seconds; an author's own delete after 7 days
   * if that is sooner). A DM a block closed is dropped 7 days after. Returns how many changed,
   * and tells D1 when to wake this room next (`chat_rooms.prune_at`, unix seconds, or none).
   */
  async prune(cutoffs: { removed: number; held: number }, limit: number): Promise<number> {
    let changed = 0;
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const meta = this.state();
    if (meta.retiredAt && meta.retiredAt <= now - EVIDENCE_KEEP_MS) {
      await this.clear();
      return 1;
    }
    const removedLen = now - cutoffs.removed * 1000;
    const heldLen = now - cutoffs.held * 1000;
    const cut = sql.exec("DELETE FROM held WHERE at < ?", cutoffs.held * 1000);
    changed += cut.rowsWritten;

    // The partial index scans only tombstones with original text, bounded by the ring size.
    // New rows carry their own deadline inputs. The log supplies dates for older rows.
    const legacy = JSON.stringify(meta.removed ?? []);
    const selfDeleteMs = Math.min(removedLen, EVIDENCE_KEEP_MS);
    const removalDeadlines = `
      WITH legacy AS (
        SELECT value ->> 'seq' AS seq, value ->> 'at' AS at, value ->> 'ad' AS author_deleted
        FROM json_each(?1)
      ), removals AS (
        SELECT msgs.body, COALESCE(msgs.body ->> 'removedAt', legacy.at, 0)
          + CASE WHEN COALESCE(msgs.body ->> 'authorDeleted', legacy.author_deleted, 0) = 1
                 THEN ?2 ELSE ?3 END AS deadline
        FROM msgs LEFT JOIN legacy ON msgs.seq = legacy.seq
        WHERE msgs.body ->> 'orig' IS NOT NULL
      )`;
    const remaining = Math.max(0, limit - changed);
    const candidates = sql
      .exec<{ body: string; deadline: number }>(
        `${removalDeadlines} SELECT body, deadline FROM removals ORDER BY deadline LIMIT ?4`,
        legacy,
        selfDeleteMs,
        removedLen,
        remaining + 1,
      )
      .toArray();
    let next = Infinity;
    for (const [index, row] of candidates.entries()) {
      if (index >= remaining || row.deadline > now) {
        next = row.deadline;
        break;
      }
      const {
        orig: _o,
        removedAt: _r,
        authorDeleted: _a,
        ...rest
      } = JSON.parse(row.body) as StoredMessage;
      this.writeMessage(rest);
      changed++;
    }
    const oldestHeld = sql.exec<{ at: number | null }>("SELECT MIN(at) AS at FROM held").one().at;
    if (oldestHeld !== null) next = Math.min(next, oldestHeld + heldLen);
    if (meta.retiredAt) next = Math.min(next, meta.retiredAt + EVIDENCE_KEEP_MS);
    try {
      await this.env.DB.prepare("UPDATE chat_rooms SET prune_at = ?1 WHERE id = ?2")
        .bind(Number.isFinite(next) ? Math.ceil(next / 1000) : null, this.roomId)
        .run();
    } catch {
      /* the next run tries again */
    }
    return changed;
  }

  /**
   * A block closed this DM: sockets close and nobody opens it again, but the messages stay for 7
   * days so a report made after the block still has its evidence (see `prune`). Idempotent.
   */
  async retire(): Promise<void> {
    const meta = this.state();
    for (const ws of this.sockets()) {
      try {
        const a = this.att(ws);
        if (a) {
          a.ru = 0;
          a.rf = 0;
          ws.serializeAttachment(a);
        }
      } catch {
        /* closing already */
      }
      this.close(ws, 1000, "room closed");
    }
    await this.ctx.storage.deleteAlarm();
    this.alarmAt = null;
    this.typingUntil.clear();
    if (!meta.retiredAt) {
      meta.retiredAt = Date.now();
      this.saveMeta();
    }
    try {
      await this.env.DB.prepare(
        "UPDATE chat_rooms SET prune_at = MIN(COALESCE(prune_at, ?1), ?1) WHERE id = ?2",
      )
        .bind(Math.floor((meta.retiredAt + EVIDENCE_KEEP_MS) / 1000), this.roomId)
        .run();
    } catch (e) {
      log("warn", "chat.retire_d1_failed", { err: String(e) });
    }
  }

  // ------------------------------------------------------------------ sockets

  private async upgrade(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("expected websocket", { status: 426 });
    if (this.state().retiredAt) return new Response("not available", { status: 404 });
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
      rb: 0,
      sk: now,
    };
    if (request.headers.get("x-chat-staff") === "1") att.st = 1;
    if (request.headers.get("x-chat-receipts") === "0") att.nr = 1;
    const sid = request.headers.get("x-chat-sid");
    if (wallet && sid) att.sid = sid;
    if (this.membersOnly) {
      const bl = (request.headers.get("x-chat-blocked") ?? "").split(",").filter(Boolean);
      if (bl.length) att.bl = bl.slice(0, MAX_BLOCKED);
    }
    att.ru = att.rf;
    server.serializeAttachment(att);
    await this.schedule(now + this.alarmDelay());
    if (this.sockets().length <= 50) this.presence(server);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private sockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter(open);
  }

  /** The sockets that get broadcasts: no attachment is read per frame, so a busy room stays cheap. */
  private listeners(): WebSocket[] {
    if (!this.resumed) this.resumed = new Set(this.sockets().filter((ws) => this.att(ws)?.h));
    return [...this.resumed].filter(open);
  }

  private att(ws: WebSocket): Att | null {
    return ws.deserializeAttachment() as Att | null;
  }

  private async socketGone(ws: WebSocket): Promise<void> {
    const att = this.att(ws);
    this.resumed?.delete(ws);
    // A DM or group reader's marker is written once when they leave; public rooms keep no marker.
    if (att?.w && this.membersOnly && att.ru > att.rf) {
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

  /**
   * A socket outlives the request that opened it, so a logout, a revoked or an expired session
   * would keep working. Every 5 minutes the sessions of the signed-in sockets are looked up in D1
   * (one batch); a socket whose session is gone is closed (4001) and reconnects signed out.
   */
  private async checkSessions(now: number): Promise<void> {
    const due: { ws: WebSocket; att: Att }[] = [];
    for (const ws of this.sockets()) {
      const att = this.att(ws);
      if (att?.sid && now - att.sk >= CHAT_LIMITS.sessionCheckMs) due.push({ ws, att });
    }
    if (!due.length) return;
    const ids = [...new Set(due.map((d) => d.att.sid as string))];
    const alive = new Set<string>();
    try {
      for (let i = 0; i < ids.length; i += 90) {
        const chunk = ids.slice(i, i + 90);
        const { results } = await this.env.DB.prepare(
          `SELECT id FROM sessions WHERE expires_at > ? AND id IN (${chunk.map(() => "?").join(",")})`,
        )
          .bind(Math.floor(now / 1000), ...chunk)
          .all<{ id: string }>();
        for (const r of results) alive.add(r.id);
      }
    } catch (e) {
      log("warn", "chat.session_check_failed", { err: String(e) });
      return; // checked again on the next alarm
    }
    for (const { ws, att } of due) {
      if (!alive.has(att.sid as string)) {
        this.close(ws, 4001, "session ended");
        continue;
      }
      att.sk = now;
      ws.serializeAttachment(att);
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

  /**
   * To every socket that said resume (the others get history when they do). In a DM or group,
   * `from` is the wallet of whoever the frame is about: a reader who blocked them (or was blocked
   * by them) doesn't get it.
   */
  private broadcast(frame: ChatServerFrame, except?: WebSocket, from?: string): void {
    const text = JSON.stringify(frame);
    const filter = !!from && this.membersOnly;
    for (const ws of this.listeners()) {
      if (ws === except) continue;
      if (filter && this.att(ws)?.bl?.includes(from as string)) continue;
      this.sendText(ws, text);
    }
  }

  /** A stored message to everyone in the room, each as the client should see it. */
  private async fanout(msg: StoredMessage, except?: WebSocket): Promise<void> {
    await this.prime([msg.from]);
    // Stored either way: an unresolved author's line reaches clients with their next history.
    if (!this.known(msg.from)) return;
    this.broadcast({ t: "msg", ...this.view(msg) }, except, msg.from);
  }

  private presence(_extra?: WebSocket, gone?: WebSocket): void {
    const count = this.sockets().filter((s) => s !== gone).length;
    this.lastPresence = count;
    this.broadcast({ t: "presence", count }, gone);
  }

  private pinnedView(): ChatMessage | null {
    const p = this.state().pinned;
    return p && this.known(p.from) ? this.view(p) : null;
  }

  private async hello(ws: WebSocket, att: Att): Promise<void> {
    const m = this.state();
    await this.prime(att.w ? [att.w] : []);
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
      you: att.w ? this.idOf(att.w) : null,
      pinned: this.pinnedView(),
      receipts: KIND_RULES[this.kind].receipts && !att.nr,
    });
  }

  // ------------------------------------------------------------------ frames

  private async resume(ws: WebSocket, att: Att, since: number): Promise<void> {
    const first = !att.h;
    att.h = 1;
    ws.serializeAttachment(att);
    this.listeners(); // build the set before adding to it
    this.resumed?.add(ws);
    await this.hello(ws, att);
    const head = this.head();
    if (since > head) since = 0; // the room was cleared or the client is confused
    if (since === 0 || head - since > CHAT_LIMITS.resumeMaxGap) {
      await this.snapshot(ws, att, head);
    } else if (since < head) {
      const missed = this.rawRange(since + 1, head);
      // Replay only if the room still has every message of the gap; else a snapshot.
      if (missed.length && missed[0]?.seq === since + 1) {
        for (const m of await this.views(missed, att.bl)) this.send(ws, { t: "msg", ...m });
      } else await this.snapshot(ws, att, head);
    }
    // Removals the client may have missed while it was away (idempotent for it).
    if (since > 0)
      for (const r of this.state().removed ?? [])
        if (r.seq <= since) this.send(ws, { t: "del", seq: r.seq, id: r.id });
    if (first && att.w) {
      // The author's own held messages (only they see them).
      const rows = this.ctx.storage.sql
        .exec<{ body: string }>(
          "SELECT body FROM held WHERE wallet = ? ORDER BY n DESC LIMIT 20",
          att.w,
        )
        .toArray();
      for (const r of rows.reverse()) {
        const h = JSON.parse(r.body) as StoredMessage;
        this.send(ws, { t: "held", id: h.id, text: h.text, at: h.at });
      }
    }
  }

  private async snapshot(ws: WebSocket, att: Att, head: number): Promise<void> {
    this.send(ws, {
      t: "snapshot",
      head_seq: head,
      messages: await this.views(
        this.rawRange(head - CHAT_LIMITS.pageSize + 1, head),
        this.membersOnly ? att.bl : undefined,
      ),
    });
  }

  private async read(ws: WebSocket, att: Att, upto: number, now: number): Promise<void> {
    if (!att.w) return;
    const head = this.head();
    const v = Math.min(upto, head);
    if (v <= att.ru) return;
    att.ru = v;
    // Receipts: DMs and small groups only, never for signed-out readers, and at most one a few
    // seconds apart per reader (the newest waits for the alarm), so a busy group isn't a fan-out.
    if (KIND_RULES[this.kind].receipts && !att.nr) {
      if (now - att.rb >= CHAT_LIMITS.receiptEveryMs) {
        att.rb = now;
        att.rp = undefined;
        ws.serializeAttachment(att);
        await this.receipt(ws, att);
        return;
      }
      att.rp = 1;
    }
    ws.serializeAttachment(att);
  }

  private async receipt(ws: WebSocket, att: Att): Promise<void> {
    if (!att.w) return;
    await this.prime([att.w]);
    const who = this.idOf(att.w);
    if (who) this.broadcast({ t: "read", who, upto: att.ru }, ws, att.w);
  }

  private async sendPendingReceipts(now: number): Promise<void> {
    for (const ws of this.sockets()) {
      const att = this.att(ws);
      if (!att?.rp || !att.w) continue;
      att.rp = undefined;
      att.rb = now;
      ws.serializeAttachment(att);
      await this.receipt(ws, att);
    }
  }

  private async typing(ws: WebSocket, att: Att, now: number): Promise<void> {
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
    if (!had) {
      await this.prime([...this.typingUntil.keys()]);
      this.broadcastTyping(now, ws);
    }
  }

  /**
   * A spectator reaction (ADR 0025). Signed in, allowed to post, a vault or tournament room that
   * isn't closed, one of the six emoji, at most one a second per socket (extras are dropped, not
   * strikes). The count lives in memory; the first of a window moves the alarm to the window's end
   * and one `reactions` frame goes to everyone then, however many reactions came.
   */
  private async react(ws: WebSocket, att: Att, emoji: string, now: number): Promise<void> {
    if (this.env.FEATURE_SPECTATOR !== "on") return;
    if (!att.w || att.cw !== "") return;
    if (this.kind !== "vault" && this.kind !== "tournament") return;
    if (this.state().status === "closed" || !isSpectateEmoji(emoji)) return;
    if (now - (att.rl ?? 0) < SPECTATE_LIMITS.reactionEveryMs) return;
    att.rl = now;
    ws.serializeAttachment(att);
    this.reactions.set(
      emoji,
      Math.min((this.reactions.get(emoji) ?? 0) + 1, SPECTATE_LIMITS.reactionCountMax),
    );
    if (!this.reactionAt) {
      this.reactionAt = now + SPECTATE_LIMITS.reactionWindowMs;
      await this.schedule(this.reactionAt);
    }
  }

  /** Sends the window's counts once it has closed (called from the alarm). */
  private flushReactions(now: number): void {
    if (!this.reactionAt || now < this.reactionAt - 50) return;
    const counts = Object.fromEntries(this.reactions);
    this.reactions.clear();
    this.reactionAt = 0;
    if (Object.keys(counts).length) this.broadcast({ t: "reactions", counts });
  }

  private broadcastTyping(now: number, except?: WebSocket): void {
    const typers = [...this.typingUntil.entries()].filter(([, t]) => t > now);
    // Per reader: someone they blocked (or who blocked them) never shows as typing.
    for (const ws of this.listeners()) {
      if (ws === except) continue;
      const bl = this.membersOnly ? this.att(ws)?.bl : undefined;
      const who = typers
        .filter(([w]) => !bl?.includes(w))
        .map(([w]) => this.idOf(w))
        .filter((id): id is string => !!id);
      this.send(ws, { t: "typing", who: who.slice(0, 10) });
    }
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

  /** Why this socket can't post right now, from its (current) attachment and the room's state. */
  private postRefusal(att: Att): ChatErrorCode | null {
    const m = this.state();
    if (att.cw === "not_available") return "not_available";
    const staffWrite = !!att.st && (att.cw === "" || att.cw === "read_only");
    if (m.status !== "open" || (m.readOnly && !att.st) || (att.cw !== "" && !staffWrite))
      return "read_only";
    return null;
  }

  // ------------------------------------------------------------------ the daily cap

  /**
   * Posts by this wallet today. Kept here (not on the socket, which a reconnect replaces) and
   * saved every 10th post, so it costs a tenth of a row write. After a wake-up the unsaved
   * count (0 to 9) is lost, so it starts 1 above the saved one: a wallet could gain a few free
   * posts per wake-up (each needs the room to sleep, and the 5 per 10 s rate still applies), but
   * a quiet DM no longer loses 9 of its 300 every time it wakes.
   */
  private quotaOf(wallet: string, now: number) {
    const day = Math.floor(now / DAY_MS);
    let q = this.quota.get(wallet);
    if (!q || q.day !== day) {
      const row = q
        ? undefined
        : this.ctx.storage.sql
            .exec<{ day: number; n: number }>("SELECT day, n FROM quota WHERE wallet = ?", wallet)
            .toArray()[0];
      const saved = row?.day === day ? row.n : 0;
      q = { day, n: saved ? saved + 1 : 0, saved };
      this.quota.set(wallet, q);
    }
    return q;
  }

  private countPost(wallet: string, now: number): void {
    const q = this.quotaOf(wallet, now);
    q.n += 1;
    if (q.n - q.saved >= QUOTA_SAVE_EVERY || q.saved === 0) {
      q.saved = q.n;
      this.ctx.storage.sql.exec(
        "INSERT INTO quota (wallet, day, n) VALUES (?, ?, ?) ON CONFLICT(wallet) DO UPDATE SET day = excluded.day, n = excluded.n",
        wallet,
        q.day,
        q.n,
      );
    }
  }

  private get dailyCap(): number {
    return this.membersOnly ? CHAT_LIMITS.dailyPerWalletPrivate : CHAT_LIMITS.dailyPerWalletPublic;
  }

  // ------------------------------------------------------------------ sending

  private async onSend(
    ws: WebSocket,
    att: Att,
    cid: string,
    rawText: string,
    replyTo: number | undefined,
    now: number,
  ): Promise<void> {
    const wallet = att.w;
    if (!wallet) return this.send(ws, { t: "error", code: "read_only", cid });
    // A retried send with the same cid gets the original back, not a second copy: whether the
    // first one is stored, held, or still being checked (then its answer is on its way).
    const dup = this.recentMessages().find((x) => x.from === wallet && x.cid === cid);
    if (dup) {
      await this.prime([wallet]);
      return this.send(ws, { t: "msg", ...this.view(dup) });
    }
    const held = this.heldByCid(wallet, cid);
    if (held) return this.send(ws, { t: "held", id: held.id, cid, text: held.text, at: held.at });
    const key = `${wallet}:${cid}`;
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    try {
      await this.process(ws, att, cid, rawText, replyTo, now);
    } finally {
      this.inflight.delete(key);
    }
  }

  private async process(
    ws: WebSocket,
    att: Att,
    cid: string,
    rawText: string,
    replyTo: number | undefined,
    now: number,
  ): Promise<void> {
    const err = (code: ChatErrorCode, retryMs?: number) =>
      this.send(ws, { t: "error", code, cid, retry_ms: retryMs });
    const wallet = att.w as string;
    const m = this.state();
    const refusal = this.postRefusal(att);
    if (refusal) return err(refusal);

    // DM request: one message, 300 characters, until the recipient accepts.
    const req = this.kind === "dm" && m.request?.from === wallet ? m.request : null;
    if (req && req.sent >= 1) return err("request_pending");
    const { text, problem } = cleanMessage(
      rawText,
      req ? CHAT_LIMITS.requestTextMax : CHAT_LIMITS.textMax,
    );
    if (problem) return err(problem);

    // Posts per wallet per day in this room (a reconnect doesn't reset it).
    if (this.quotaOf(wallet, now).n >= this.dailyCap)
      return err("daily_limit", (Math.floor(now / DAY_MS) + 1) * DAY_MS - now);

    // A wallet whose messages keep being held can't fill the review queue: muted here for the day.
    const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
    // Counted in its own row, so the 200-message trim of `held` can't shrink it.
    const heldToday =
      this.ctx.storage.sql
        .exec<{ n: number }>(
          "SELECT n FROM held_day WHERE wallet = ? AND day = ?",
          wallet,
          Math.floor(now / DAY_MS),
        )
        .toArray()[0]?.n ?? 0;
    if (heldToday >= CHAT_LIMITS.heldPerWalletPerDay) return err("muted", dayStart + DAY_MS - now);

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
    let held: { labels: string[] } | null = null;
    try {
      // Replies are chat messages like any other: the new-account limit is for kinds like posts.
      const v = await safety.canPostIn(this.env, wallet, scope, "message");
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
          const peer = await this.peerOf(wallet);
          const ok = peer
            ? await safety.canInteract(this.env, wallet, peer, "reply")
            : { ok: false };
          m.blockCheckedAt = head;
          if (!ok.ok) {
            for (const s of this.sockets()) this.close(s, 4003, "not available");
            return;
          }
        }
      }
      const check = await safety.checkContent(this.env, { wallet, scope, kind: "message", text });
      if (check.verdict === "block") return err("blocked_content");
      if (check.verdict === "hold") held = { labels: check.labels };
    } catch (e) {
      log("warn", "chat.safety_failed", { room: this.kind, err: String(e) });
      return err("storage", 3_000);
    }

    // The checks above awaited: the socket may have been removed or demoted meanwhile, and the
    // same message may have arrived twice. Look again at the socket as it is now.
    const cur = this.att(ws);
    if (!cur) return;
    const nowRefusal = this.postRefusal(cur);
    if (nowRefusal) return err(nowRefusal);

    if (held) {
      const h = this.storeHeld({ from: wallet, text, reply_to: replyTo, cid });
      this.countPost(wallet, now);
      this.send(ws, { t: "held", id: h.id, cid, text: h.text, at: h.at });
      this.ctx.waitUntil(
        safety
          .reportHeld(this.env, {
            kind: "message",
            id: h.id,
            scope,
            author: wallet,
            text,
            labels: held.labels,
          })
          .catch((e) => log("warn", "chat.report_held_failed", { err: String(e) })),
      );
      return;
    }

    let msg: StoredMessage;
    try {
      msg = this.store({ from: wallet, text, reply_to: replyTo, cid });
    } catch (e) {
      // Storage failed: tell the sender (the client resends the same cid) and keep the socket.
      log("error", "chat.store_failed", { room: this.kind, err: String(e) });
      return err("storage", 3_000);
    }
    this.countPost(wallet, now);
    if (req) {
      req.sent += 1;
      this.saveMeta();
    }
    this.typingUntil.delete(wallet);
    await this.fanout(msg);
    // The sender has read their own message (the attachment as it is now, not our stale copy).
    const fresh = this.att(ws);
    if (fresh) {
      if (!fresh.h) this.send(ws, { t: "msg", ...this.view(msg) });
      fresh.ru = Math.max(fresh.ru, msg.seq);
      ws.serializeAttachment(fresh);
    }
    if (this.kind === "dm" && !req) this.ctx.waitUntil(this.notifyDm(wallet, msg.seq));
  }

  /** The other wallet of this DM (server side; the room id doesn't contain it). */
  private async peerOf(wallet: string): Promise<string | null> {
    if (this.peers === undefined) this.peers = await dmPeers(this.env, this.roomId);
    return this.peers?.find((w) => w !== wallet) ?? null;
  }

  /** A normal DM notifies only a recipient with no live socket here, once per 5-minute bucket. */
  private async notifyDm(from: string, seq: number): Promise<void> {
    const peer = await this.peerOf(from);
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
    m.loud = Math.max(m.loud ?? 0, this.loudSeq);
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
    const m = this.state();
    const base = m.head;
    let head = base;
    let loud = m.loud ?? 0;
    for (const r of this.slotRows(base + 1, base + HEAD_CHECKPOINT)) {
      if (r.seq <= base) continue; // an older lap of the ring
      head = Math.max(head, r.seq);
      if (!(JSON.parse(r.body) as StoredMessage).q) loud = Math.max(loud, r.seq);
    }
    this.headSeq = head;
    this.loudSeq = Math.max(this.loudSeq, loud);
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
    quiet?: boolean;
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
    if (input.quiet) msg.q = 1;
    this.writeMessage(msg);
    this.headSeq = seq;
    if (!input.quiet) this.loudSeq = seq;
    const recent = this.recentMessages();
    if (recent.at(-1)?.seq !== seq) recent.push(msg);
    if (recent.length > CHAT_LIMITS.pageSize)
      recent.splice(0, recent.length - CHAT_LIMITS.pageSize);
    if (seq - this.state().head >= HEAD_CHECKPOINT) this.saveMeta();
    return msg;
  }

  private heldByCid(wallet: string, cid: string): HeldMessage | null {
    const rows = this.ctx.storage.sql
      .exec<{ body: string }>(
        "SELECT body FROM held WHERE wallet = ? ORDER BY n DESC LIMIT 20",
        wallet,
      )
      .toArray();
    for (const r of rows) {
      const h = JSON.parse(r.body) as HeldMessage;
      if (h.cid === cid) return h;
    }
    return null;
  }

  private storeHeld(input: {
    from: string;
    text: string;
    reply_to?: number;
    cid?: string;
  }): HeldMessage {
    const m = this.state();
    m.heldN += 1;
    const msg: HeldMessage = {
      seq: m.heldN,
      id: heldMessageId(this.roomId, m.heldN),
      from: input.from,
      text: input.text,
      at: Date.now(),
      held: true,
    };
    if (input.reply_to) msg.reply_to = input.reply_to;
    if (input.cid) msg.cid = input.cid;
    const sql = this.ctx.storage.sql;
    sql.exec(
      "INSERT INTO held (n, wallet, at, body) VALUES (?, ?, ?, ?)",
      m.heldN,
      msg.from,
      msg.at,
      JSON.stringify(msg),
    );
    sql.exec(
      `INSERT INTO held_day (wallet, day, n) VALUES (?1, ?2, 1)
       ON CONFLICT (wallet) DO UPDATE SET n = CASE WHEN day = ?2 THEN n + 1 ELSE 1 END, day = ?2`,
      msg.from,
      Math.floor(msg.at / DAY_MS),
    );
    // Only the newest 200 are kept (a held message nobody reviewed isn't worth unbounded rows).
    if (m.heldN > CHAT_LIMITS.heldMax)
      sql.exec("DELETE FROM held WHERE n <= ?", m.heldN - CHAT_LIMITS.heldMax);
    this.saveMeta();
    this.ctx.waitUntil(this.markD1(false, true));
    return msg;
  }

  // ------------------------------------------------------------------ D1 batches

  /**
   * Writes the room head to D1 at most once per 30 s (unless `force`: the room emptied), and
   * DM and group read markers at most once per 10 minutes (and when a reader leaves). Public
   * rooms write no read marker at all: the browser keeps it. D1 down: live chat keeps working and
   * the next alarm retries.
   */
  private async flush(now: number, force = false): Promise<void> {
    const m = this.state();
    this.head();
    const loud = Math.max(this.loudSeq, m.loud ?? 0);
    const stmts: D1PreparedStatement[] = [];
    const db = this.env.DB;
    const headEvery = this.membersOnly ? CHAT_LIMITS.flushMs : CHAT_LIMITS.publicFlushMs;
    const headDue = loud > m.flushedHead && (force || now - m.flushedAt >= headEvery);
    if (headDue) {
      const last = [...this.recentMessages()].reverse().find((x) => !x.q);
      stmts.push(
        db
          .prepare(
            "UPDATE chat_rooms SET head_seq = MAX(head_seq, ?1), last_message_at = ?2, updated_at = ?3 WHERE id = ?4",
          )
          .bind(loud, Math.floor((last?.at ?? now) / 1000), Math.floor(now / 1000), this.roomId),
      );
    }
    const reads: { wallet: string; upto: number }[] = [];
    const readsDue =
      this.membersOnly && (force || now - (m.readFlushedAt ?? 0) >= CHAT_LIMITS.readFlushMs);
    if (readsDue) {
      for (const ws of this.sockets()) {
        const att = this.att(ws);
        if (att?.w && att.ru > att.rf) reads.push({ wallet: att.w, upto: att.ru });
      }
      stmts.push(...this.readStatements(reads, now));
    }
    if (!stmts.length) return;
    try {
      await db.batch(stmts);
    } catch (e) {
      log("warn", "chat.flush_failed", { room: this.kind, err: String(e) });
      return; // retried on the next alarm
    }
    if (reads.length) {
      for (const ws of this.sockets()) {
        const att = this.att(ws);
        if (att?.w && att.ru > att.rf) {
          att.rf = att.ru;
          ws.serializeAttachment(att);
        }
      }
    }
    if (readsDue) m.readFlushedAt = now;
    if (headDue) {
      m.flushedHead = loud;
      m.flushedAt = now;
    }
    this.saveMeta();
  }

  private readStatements(
    reads: { wallet: string; upto: number }[],
    now: number,
  ): D1PreparedStatement[] {
    if (!this.membersOnly) return [];
    const t = Math.floor(now / 1000);
    return reads.map((r) =>
      this.env.DB.prepare(
        "UPDATE chat_members SET last_read_seq = MAX(last_read_seq, ?1), updated_at = ?2 WHERE room_id = ?3 AND wallet = ?4",
      ).bind(r.upto, t, this.roomId, r.wallet),
    );
  }

  private async flushReads(reads: { wallet: string; upto: number }[]): Promise<void> {
    const stmts = this.readStatements(reads, Date.now());
    if (!stmts.length) return;
    try {
      await this.env.DB.batch(stmts);
    } catch (e) {
      log("warn", "chat.read_flush_failed", { err: String(e) });
    }
  }

  /**
   * 30 s while something waits for the alarm (a head to flush to D1, a typing indicator to
   * expire, a read receipt), 2 minutes when nothing does: a room with open sockets and no
   * traffic costs 720 alarms a day, not 2,880, so about 135 always-open rooms fit in the free
   * 100,000 requests a day instead of 35. Zombie sockets are reaped up to 2 minutes later.
   */
  private alarmDelay(): number {
    if (this.reactionAt) return Math.max(250, this.reactionAt - Date.now());
    const m = this.state();
    const pending =
      this.typingUntil.size > 0 ||
      (this.membersOnly && Math.max(this.loudSeq, m.loud ?? 0) > m.flushedHead) ||
      this.sockets().some((s) => !!this.att(s)?.rp);
    return pending ? CHAT_LIMITS.alarmMs : CHAT_LIMITS.alarmIdleMs;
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

/** Most wallets a reader's attachment carries as blocked (the attachment is 16 KB at most). */
const MAX_BLOCKED = 100;

const open = (ws: WebSocket) =>
  ws.readyState !== WebSocket.CLOSING && ws.readyState !== WebSocket.CLOSED;
