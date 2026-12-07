import {
  CHAT_LIMITS,
  CHAT_PING,
  type ChatErrorCode,
  type ChatMessage,
  type ChatServerFrame,
  cleanMessage,
  type RoomStatus,
  type TextProblem,
} from "./chat";
import type { LiveStatus, SocketFactory, StaleReason } from "./realtime-client";
import { SPECTATE_LIMITS } from "./spectate";

/**
 * Framework-free client for one chat room (ADR 0015). Same connection rules as the vault
 * room's `VaultRoomClient` (ADR 0005): equal-jitter backoff from 0.5 s to 30 s, polling after
 * 4 failed connects, offline/online handling, a 25 s heartbeat and a 50 s silence timeout.
 * On top of that it keeps the message list in `seq` order, resumes after a gap with
 * `since_seq`, and holds one pending send (`cid`) until the room echoes it back.
 */

type SocketLike = ReturnType<SocketFactory>;

interface NetworkLike {
  readonly onLine?: boolean;
  addEventListener(type: "online" | "offline", fn: () => void): void;
  removeEventListener(type: "online" | "offline", fn: () => void): void;
}

type Fetch = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

export interface PendingSend {
  cid: string;
  text: string;
  reply_to?: number;
  /** Times it was put on the wire. */
  tries: number;
}

/** A message the content check held: only its author sees it, outside the numbered list. */
export interface HeldMessage {
  id: string;
  text: string;
  at: number;
}

export interface ChatState {
  status: LiveStatus;
  /** Messages in `seq` order, without duplicates (newest last). */
  messages: ChatMessage[];
  /** Highest `seq` applied without a gap; 0 before the first snapshot. */
  lastSeq: number;
  headSeq: number;
  /** More history exists before `messages[0]`. */
  hasOlder: boolean;
  online: number;
  typing: string[];
  roomStatus: RoomStatus;
  readOnly: boolean;
  canWrite: boolean;
  you: string | null;
  pinned: ChatMessage | null;
  receipts: boolean;
  /** Read markers others shared (DMs, small groups): wallet → seq. */
  reads: Record<string, number>;
  pending: PendingSend | null;
  held: HeldMessage[];
  lastError: { code: ChatErrorCode | TextProblem | "busy"; at: number } | null;
}

export interface ChatRoomClientOptions {
  /** wss://host/api/v1/chat/rooms/<roomId>/ws */
  url: string;
  /** https://host/api/v1/chat/rooms/<roomId>/history (polling fallback and older pages). */
  historyUrl?: string;
  socket?: SocketFactory;
  fetch?: Fetch;
  network?: NetworkLike | null;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  maxFailures?: number;
  pollMs?: number;
  heartbeatMs?: number;
  /** Messages kept in memory. */
  keep?: number;
  random?: () => number;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
  onStale?: (reason: StaleReason) => void;
  /** Spectator reactions: the counts of the last 5 s window (never stored, never replayed). */
  onReactions?: (counts: Record<string, number>) => void;
  /** Makes a client message id (tests pass a counter). */
  makeCid?: () => string;
}

const timers = globalThis as unknown as {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
};

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;

/** Codes after which the same send is tried again (the rest drop it and show why). */
const RETRYABLE = new Set<ChatErrorCode>(["storage", "slow", "rate"]);

function randomCid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return (c?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`)
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 24);
}

/** Inserts messages by seq, replacing ones it already has (deletes, edits by moderators). */
export function mergeMessages(
  list: ChatMessage[],
  incoming: ChatMessage[],
  keep: number = 500,
): ChatMessage[] {
  if (!incoming.length) return list;
  const bySeq = new Map(list.map((m) => [m.seq, m]));
  for (const m of incoming) bySeq.set(m.seq, m);
  const out = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  return out.length > keep ? out.slice(out.length - keep) : out;
}

export class ChatRoomClient {
  private state: ChatState = {
    status: "idle",
    messages: [],
    lastSeq: 0,
    headSeq: 0,
    hasOlder: false,
    online: 0,
    typing: [],
    roomStatus: "open",
    readOnly: false,
    canWrite: false,
    you: null,
    pinned: null,
    receipts: false,
    reads: {},
    pending: null,
    held: [],
    lastError: null,
  };
  private listeners = new Set<() => void>();
  private ws: SocketLike | null = null;
  private failures = 0;
  private resyncing = false;
  /** Got hello + first sync on this socket. */
  private synced = false;
  private lastHeard = 0;
  private lastTypingSent = Number.NEGATIVE_INFINITY;
  private readSent = 0;
  private readSentAt = Number.NEGATIVE_INFINITY;
  private readTimer: unknown = null;
  private readWant = 0;
  private reconnectTimer: unknown = null;
  private heartbeatTimer: unknown = null;
  private pollTimer: unknown = null;
  private retryTimer: unknown = null;
  private typingTimer: unknown = null;
  private lastReactSent = 0;
  private polling = false;
  private stopped = false;
  private readonly o: Required<
    Omit<ChatRoomClientOptions, "historyUrl" | "onStale" | "onReactions" | "network">
  > &
    Pick<ChatRoomClientOptions, "historyUrl" | "onStale" | "onReactions"> & {
      network: NetworkLike | null;
    };

  constructor(opts: ChatRoomClientOptions) {
    const g = globalThis as unknown as {
      WebSocket?: new (url: string) => SocketLike;
      fetch?: Fetch;
      addEventListener?: unknown;
    };
    this.o = {
      socket:
        opts.socket ??
        ((url) => {
          if (!g.WebSocket) throw new Error("WebSocket unavailable");
          return new g.WebSocket(url);
        }),
      fetch: opts.fetch ?? ((url) => (g.fetch as Fetch)(url)),
      network:
        opts.network !== undefined
          ? opts.network
          : typeof g.addEventListener === "function"
            ? (globalThis as unknown as NetworkLike)
            : null,
      backoffBaseMs: opts.backoffBaseMs ?? 500,
      backoffMaxMs: opts.backoffMaxMs ?? 30_000,
      maxFailures: opts.maxFailures ?? 4,
      pollMs: opts.pollMs ?? 15_000,
      heartbeatMs: opts.heartbeatMs ?? 25_000,
      keep: opts.keep ?? 500,
      random: opts.random ?? Math.random,
      now: opts.now ?? (() => Date.now()),
      setTimeout: opts.setTimeout ?? ((fn, ms) => timers.setTimeout(fn, ms)),
      clearTimeout: opts.clearTimeout ?? ((id) => timers.clearTimeout(id)),
      makeCid: opts.makeCid ?? randomCid,
      url: opts.url,
      historyUrl: opts.historyUrl,
      onStale: opts.onStale,
      onReactions: opts.onReactions,
    };
  }

  getState = (): ChatState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  start(): void {
    this.stopped = false;
    this.o.network?.addEventListener("online", this.onOnline);
    this.o.network?.addEventListener("offline", this.onOffline);
    if (this.isOffline()) this.set({ status: "offline" });
    else this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.o.network?.removeEventListener("online", this.onOnline);
    this.o.network?.removeEventListener("offline", this.onOffline);
    this.teardown();
    this.stopPolling();
    this.clearRetry();
    if (this.typingTimer !== null) this.o.clearTimeout(this.typingTimer);
    this.typingTimer = null;
    this.set({ status: "closed" });
  }

  /** Same formula as VaultRoomClient.backoffDelay: equal jitter, capped. */
  backoffDelay(n: number): number {
    const cap = Math.min(this.o.backoffMaxMs, this.o.backoffBaseMs * 2 ** Math.max(0, n - 1));
    return Math.round(cap / 2 + this.o.random() * (cap / 2));
  }

  /**
   * Queues a message. Only one may wait at a time (the offline queue is one slot). It goes out
   * now if the socket is live, else right after the next reconnect, with the same `cid`.
   */
  send(
    raw: string,
    replyTo?: number,
  ): { ok: true; cid: string } | { ok: false; reason: TextProblem | "busy" } {
    if (this.state.pending) return this.fail("busy");
    const { text, problem } = cleanMessage(raw);
    if (problem) return this.fail(problem);
    const pending: PendingSend = { cid: this.o.makeCid(), text, tries: 0 };
    if (replyTo) pending.reply_to = replyTo;
    this.set({ pending, lastError: null });
    this.flushPending();
    return { ok: true, cid: pending.cid };
  }

  /** Drops the pending message (the user gave up on it). */
  cancelPending(): void {
    this.clearRetry();
    this.set({ pending: null });
  }

  /** Call on every keystroke; sends at most one `typing` frame per 3 s. */
  typing(): void {
    const now = this.o.now();
    if (now - this.lastTypingSent < CHAT_LIMITS.typingEveryMs) return;
    if (this.raw(JSON.stringify({ t: "typing" }))) this.lastTypingSent = now;
  }

  /** Sends one spectator reaction; at most one per second per client (the room enforces it too). */
  react(emoji: string): boolean {
    const now = this.o.now();
    if (now - this.lastReactSent < SPECTATE_LIMITS.reactionEveryMs) return false;
    if (!this.raw(JSON.stringify({ t: "react", emoji }))) return false;
    this.lastReactSent = now;
    return true;
  }

  /** Tells the room you've read up to `upto` (only ever forwards). */
  markRead(upto: number = this.state.lastSeq): void {
    if (upto <= this.readSent) return;
    // One frame per receiptEveryMs, not one per message: the first goes at once, the rest are
    // folded into a single trailing frame that carries the newest seq.
    const wait = this.readSentAt + CHAT_LIMITS.receiptEveryMs - this.o.now();
    if (wait > 0) {
      this.readWant = Math.max(this.readWant, upto);
      if (this.readTimer === null)
        this.readTimer = this.o.setTimeout(() => {
          this.readTimer = null;
          const want = this.readWant;
          this.readWant = 0;
          if (want) this.markRead(want);
        }, wait);
      return;
    }
    if (this.raw(JSON.stringify({ t: "read", upto }))) {
      this.readSent = upto;
      this.readSentAt = this.o.now();
    }
  }

  /** Loads the page before the oldest message held. Returns how many arrived. */
  async loadOlder(): Promise<number> {
    const first = this.state.messages[0]?.seq;
    if (!this.o.historyUrl || first === undefined || first <= 1) return 0;
    const body = await this.getJson(`${this.o.historyUrl}?before_seq=${first}`);
    const msgs = Array.isArray(body?.messages) ? (body.messages as ChatMessage[]) : [];
    this.set({
      messages: mergeMessages(this.state.messages, msgs, this.o.keep + msgs.length),
      hasOlder: msgs.length >= CHAT_LIMITS.pageSize && (msgs[0]?.seq ?? 1) > 1,
    });
    return msgs.length;
  }

  // ---- internals

  private fail(reason: TextProblem | "busy") {
    this.set({ lastError: { code: reason, at: this.o.now() } });
    return { ok: false as const, reason };
  }

  private set(patch: Partial<ChatState>): void {
    const next = { ...this.state, ...patch };
    const changed = (Object.keys(patch) as (keyof ChatState)[]).some(
      (k) => next[k] !== this.state[k],
    );
    if (!changed) return;
    this.state = next;
    for (const fn of this.listeners) fn();
  }

  private raw(text: string): boolean {
    if (!this.ws || !this.synced) return false;
    try {
      this.ws.send(text);
      return true;
    } catch {
      return false;
    }
  }

  private flushPending(): void {
    const p = this.state.pending;
    if (!p || !this.state.canWrite) return;
    const frame: Record<string, unknown> = { t: "send", cid: p.cid, text: p.text };
    if (p.reply_to) frame.reply_to = p.reply_to;
    if (this.raw(JSON.stringify(frame))) this.set({ pending: { ...p, tries: p.tries + 1 } });
  }

  private isOffline(): boolean {
    const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
    return (this.o.network?.onLine ?? nav?.onLine) === false;
  }

  private onOnline = () => {
    if (this.stopped) return;
    this.failures = 0;
    this.clearReconnect();
    this.connect();
  };

  private onOffline = () => {
    if (this.stopped) return;
    this.teardown();
    this.stopPolling();
    this.set({ status: "offline" });
    this.o.onStale?.("offline");
  };

  private connect(): void {
    if (this.stopped) return;
    this.teardown();
    if (!this.polling) this.set({ status: this.failures > 0 ? "reconnecting" : "connecting" });
    let ws: SocketLike;
    try {
      ws = this.o.socket(this.o.url);
    } catch {
      this.onSocketGone(null);
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.lastHeard = this.o.now();
      this.resume(ws);
      this.armHeartbeat();
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.lastHeard = this.o.now();
      this.onFrame(ev.data);
    };
    ws.onclose = () => this.onSocketGone(ws);
    ws.onerror = () => this.onSocketGone(ws);
  }

  private resume(ws: SocketLike | null = this.ws): void {
    try {
      ws?.send(JSON.stringify({ t: "resume", since_seq: this.state.lastSeq }));
    } catch {
      /* close handler reconnects */
    }
  }

  private onFrame(data: unknown): void {
    if (typeof data !== "string") return;
    let f: ChatServerFrame;
    try {
      f = JSON.parse(data) as ChatServerFrame;
    } catch {
      return;
    }
    if (!isObj(f) || typeof f.t !== "string") return;
    switch (f.t) {
      case "pong":
        return;
      case "hello":
        this.set({
          headSeq: f.head_seq,
          online: f.members_online,
          roomStatus: f.status,
          readOnly: f.read_only,
          canWrite: f.can_write,
          you: f.you,
          pinned: f.pinned,
          receipts: f.receipts,
        });
        this.synced = true;
        this.markLive();
        this.flushPending();
        return;
      case "snapshot": {
        const msgs = f.messages ?? [];
        this.resyncing = false;
        // A snapshot means the gap was too big: start the list again from it.
        this.set({
          messages: mergeMessages([], msgs, this.o.keep),
          lastSeq: f.head_seq,
          headSeq: f.head_seq,
          hasOlder: (msgs[0]?.seq ?? 1) > 1,
        });
        this.markLive();
        return;
      }
      case "msg":
        this.onMessage(f);
        return;
      case "del": {
        const msgs = this.state.messages.map((m) =>
          m.seq === f.seq ? { ...m, text: "", deleted: true } : m,
        );
        this.set({
          messages: msgs,
          pinned: this.state.pinned?.seq === f.seq ? null : this.state.pinned,
        });
        return;
      }
      case "typing":
        this.set({ typing: (f.who ?? []).filter((w) => w !== this.state.you) });
        this.expireTyping();
        return;
      case "reactions":
        this.o.onReactions?.(f.counts);
        return;
      case "read":
        this.set({ reads: { ...this.state.reads, [f.who]: f.upto } });
        return;
      case "presence":
        this.set({ online: f.count });
        return;
      case "state":
        this.set({
          roomStatus: f.status,
          readOnly: f.read_only,
          canWrite: this.state.canWrite && f.status === "open" && !f.read_only,
        });
        return;
      case "error":
        this.onError(f.code, f.cid, f.retry_ms);
        return;
      case "held":
        if (f.cid && f.cid === this.state.pending?.cid) {
          this.clearRetry();
          this.set({ pending: null });
        }
        if (!this.state.held.some((h) => h.id === f.id))
          this.set({ held: [...this.state.held, { id: f.id, text: f.text, at: f.at }] });
        return;
    }
  }

  private onMessage(m: ChatMessage & { t: "msg" }): void {
    const { t: _t, ...msg } = m;
    if (typeof msg.seq !== "number") return;
    if (msg.pinned) this.set({ pinned: msg });
    if (msg.cid && msg.cid === this.state.pending?.cid) {
      this.clearRetry();
      this.set({ pending: null });
    }
    if (msg.seq <= this.state.lastSeq) {
      // Replayed or changed (deleted): replace in place, never add twice.
      if (this.state.messages.some((x) => x.seq === msg.seq))
        this.set({ messages: mergeMessages(this.state.messages, [msg], this.o.keep) });
      return;
    }
    if (msg.seq > this.state.lastSeq + 1) {
      // Missed something: ask for everything after what we have (or a snapshot).
      if (!this.resyncing) {
        this.resyncing = true;
        this.o.onStale?.("gap");
        this.resume();
      }
      return;
    }
    this.resyncing = false;
    this.set({
      messages: mergeMessages(this.state.messages, [msg], this.o.keep),
      lastSeq: msg.seq,
      headSeq: Math.max(this.state.headSeq, msg.seq),
    });
    this.markLive();
  }

  private onError(code: ChatErrorCode, cid?: string, retryMs?: number): void {
    const now = this.o.now();
    this.set({ lastError: { code, at: now } });
    const p = this.state.pending;
    if (!p || (cid && cid !== p.cid)) return;
    if (RETRYABLE.has(code) && p.tries < 3) {
      this.clearRetry();
      this.retryTimer = this.o.setTimeout(
        () => {
          this.retryTimer = null;
          this.flushPending();
        },
        Math.max(500, retryMs ?? 3_000),
      );
      return;
    }
    if (code === "read_only" || code === "not_available") this.set({ canWrite: false });
    this.set({ pending: null });
  }

  private markLive(): void {
    this.failures = 0;
    this.stopPolling();
    this.set({ status: "live" });
  }

  private onSocketGone(ws: SocketLike | null): void {
    if (ws && this.ws !== ws) return;
    const wasLive = this.state.status === "live";
    this.teardown();
    if (this.stopped || this.state.status === "offline") return;
    this.failures += 1;
    if (wasLive) this.o.onStale?.("disconnected");
    if (this.failures >= this.o.maxFailures && this.o.historyUrl) this.startPolling();
    if (!this.polling) this.set({ status: "reconnecting" });
    this.clearReconnect();
    this.reconnectTimer = this.o.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.backoffDelay(this.failures));
  }

  private armHeartbeat(): void {
    this.clearHeartbeat();
    this.heartbeatTimer = this.o.setTimeout(() => {
      this.heartbeatTimer = null;
      const ws = this.ws;
      if (!ws) return;
      if (this.o.now() - this.lastHeard > 2 * this.o.heartbeatMs) {
        this.o.onStale?.("heartbeat");
        try {
          ws.close(4000, "heartbeat timeout");
        } catch {
          /* already closing */
        }
        this.onSocketGone(ws);
        return;
      }
      try {
        ws.send(CHAT_PING);
      } catch {
        /* close handler reconnects */
      }
      this.armHeartbeat();
    }, this.o.heartbeatMs);
  }

  private async getJson(url: string): Promise<Record<string, unknown> | null> {
    const res = await this.o.fetch(url);
    if (!res.ok) throw new Error("bad status");
    const body = await res.json();
    return isObj(body) ? body : null;
  }

  private startPolling(): void {
    if (this.polling || !this.o.historyUrl) return;
    this.polling = true;
    this.set({ status: "polling" });
    void this.pollOnce();
  }

  private async pollOnce(): Promise<void> {
    if (!this.polling || this.stopped) return;
    try {
      const body = await this.getJson(`${this.o.historyUrl}?after_seq=${this.state.lastSeq}`);
      const msgs = Array.isArray(body?.messages) ? (body.messages as ChatMessage[]) : [];
      const head = typeof body?.head_seq === "number" ? body.head_seq : this.state.headSeq;
      if (this.polling) {
        const gapless = msgs.length && msgs[0] && msgs[0].seq > this.state.lastSeq + 1;
        this.set({
          messages: gapless
            ? mergeMessages([], msgs, this.o.keep)
            : mergeMessages(this.state.messages, msgs, this.o.keep),
          lastSeq: Math.max(this.state.lastSeq, msgs.at(-1)?.seq ?? 0),
          headSeq: head,
        });
      }
    } catch {
      this.o.onStale?.("poll-failed");
    }
    if (!this.polling || this.stopped) return;
    this.pollTimer = this.o.setTimeout(() => {
      this.pollTimer = null;
      void this.pollOnce();
    }, this.o.pollMs);
  }

  private stopPolling(): void {
    this.polling = false;
    if (this.pollTimer !== null) this.o.clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  /** The room only sends `typing` when the list changes; clear it if nothing follows. */
  private expireTyping(): void {
    if (this.typingTimer !== null) this.o.clearTimeout(this.typingTimer);
    this.typingTimer = null;
    if (!this.state.typing.length) return;
    this.typingTimer = this.o.setTimeout(() => {
      this.typingTimer = null;
      if (this.state.typing.length) this.set({ typing: [] });
    }, CHAT_LIMITS.typingTtlMs);
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) this.o.clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) this.o.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) this.o.clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private teardown(): void {
    this.clearHeartbeat();
    this.clearReconnect();
    this.synced = false;
    this.resyncing = false;
    this.readSent = 0;
    this.readSentAt = Number.NEGATIVE_INFINITY;
    this.readWant = 0;
    if (this.readTimer !== null) this.o.clearTimeout(this.readTimer);
    this.readTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close(1000, "bye");
    } catch {
      /* already closed */
    }
  }
}

/** URLs for a room given the API origin ("" for same origin in the browser). */
export function chatRoomUrls(
  apiOrigin: string,
  roomId: string,
): { url: string; historyUrl: string } {
  const base =
    apiOrigin ||
    ((globalThis as { location?: { origin?: string } }).location?.origin ?? "http://localhost");
  const http = `${base.replace(/\/$/, "")}/api/v1/chat/rooms/${encodeURIComponent(roomId)}`;
  return { url: `${http.replace(/^http/, "ws")}/ws`, historyUrl: `${http}/history` };
}
