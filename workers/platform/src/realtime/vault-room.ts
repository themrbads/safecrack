// Owned by workstream: realtime. One VaultRoom per pool: live pot, tickets, crowd and presence
// over hibernating WebSockets (ADR 0005, docs/research/durable-objects-realtime.md).
import { DurableObject } from "cloudflare:workers";
import { type SafecrackEvent, safecrackEventSchema } from "@safecrack/shared/events";
import {
  clientMessage,
  type EventMessage,
  LIMITS,
  PING_TEXT,
  PONG_TEXT,
  type SnapshotMessage,
  type VaultView,
} from "@safecrack/shared/realtime";
import { applyServerMessage } from "@safecrack/shared/realtime-client";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { type ChainSource, DEFAULT_RPC_URL, PROGRAM_ID, rpcChainSource } from "./chain";
import {
  type Draft,
  chainDrafts,
  emptyView,
  eventDrafts,
  expiredPendingDrafts,
  type KnownTicket,
  nextPendingExpiry,
  roundsWithNewTickets,
  WindowCounter,
} from "./logic";

export type RealtimeEnv = Env & { RPC_URL?: string; REALTIME_PUBLISH_TOKEN?: string };

/** Chain poll while the indexer is quiet (the fallback). */
export const POLL_FAST_MS = 5_000;
/** Chain poll while indexer events keep arriving (a sanity check; lets the room hibernate). */
export const POLL_SLOW_MS = 60_000;
/** The indexer counts as quiet after this long without a chain event. */
export const INDEXER_QUIET_MS = 120_000;
/** Longest wait between chain reads after failures (5 s, 10 s, 20 s … up to this). */
export const POLL_MAX_BACKOFF_MS = 300_000;
/** The snapshot endpoint re-reads chain if the view is older than this. */
const SNAPSHOT_FRESH_MS = 10_000;
/** Event ids remembered for dedupe. */
const SEEN_TTL_MS = 24 * 60 * 60 * 1000;
/** Derived round addresses kept in SQLite (a day of rounds is 96). */
const PDA_ROWS = 512;
/** The runtime may hibernate a room after this long with no events (memory is lost). */
const HIBERNATE_AFTER_MS = 10_000;

interface RoomState {
  epoch: string;
  seq: number;
  view: VaultView;
  lastChainEventAt: number;
  lastPollAt: number;
  lastPresenceAt: number;
  presenceDirty: boolean;
  /** Chain reads that failed in a row (drives the backoff). */
  pollFailures?: number;
}

interface SocketAttachment {
  /** Rate-limit window start (ms) and messages in it. */
  w: number;
  n: number;
  /** Connected at, and last message at (ms). Exact pings are seen via the auto-response time. */
  c?: number;
  a?: number;
  /** Has said hello (and so has a snapshot to apply events to). */
  h?: true;
}

export class VaultRoom extends DurableObject<RealtimeEnv> {
  private s: RoomState | null = null;
  /** Memory-only state changed since the last save (poll and presence times, watchers). */
  private dirty = false;
  /** The alarm as last set by this instance; undefined until read once. */
  private alarmAt: number | null | undefined = undefined;
  private polling: Promise<void> | null = null;
  private readonly connects = new WindowCounter(LIMITS.connectsPerIpPerMinute, 60_000);
  /** Replaced in tests. */
  chain: ChainSource;
  /** Replaced in tests. */
  idleMs: number = LIMITS.socketIdleMs;

  constructor(ctx: DurableObjectState, env: RealtimeEnv) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS ring (seq INTEGER PRIMARY KEY, msg TEXT NOT NULL)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS tickets (ticket TEXT PRIMARY KEY, round_id TEXT NOT NULL, status TEXT NOT NULL)",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, at INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS pdas (k TEXT PRIMARY KEY, addr TEXT NOT NULL)");
    // Heartbeats are answered by the runtime without waking the room (no duration, no request).
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING_TEXT, PONG_TEXT));
    this.chain = rpcChainSource(
      env.RPC_URL || DEFAULT_RPC_URL,
      PROGRAM_ID,
      {
        get: (k) =>
          sql.exec<{ addr: string }>("SELECT addr FROM pdas WHERE k = ?", k).toArray()[0]?.addr,
        set: (k, addr) => {
          sql.exec("INSERT OR REPLACE INTO pdas (k, addr) VALUES (?, ?)", k, addr);
        },
      },
      env.DB,
    );
  }

  // ------------------------------------------------------------------ entry points

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/event") && request.method === "POST") return this.intake(request);
    const pool = request.headers.get("x-vault-pool");
    if (!pool) return new Response("missing pool", { status: 400 });
    const s = this.load(pool);
    if (url.pathname.endsWith("/live")) return await this.upgrade(request);
    if (url.pathname.endsWith("/snapshot") && request.method === "GET") {
      const now = Date.now();
      if (
        now - (s.view.chainSyncedAt ?? 0) > SNAPSHOT_FRESH_MS &&
        now >= this.nextPollAt(SNAPSHOT_FRESH_MS)
      ) {
        await this.poll();
        if (this.dirty) this.save(); // nothing may wake this room again soon
      }
      return Response.json(this.snapshotMessage(), { headers: { "cache-control": "no-store" } });
    }
    return new Response("not found", { status: 404 });
  }

  /**
   * POST /event from the indexer: `{ events: SafecrackEvent[] }`, all for this room's pool (a
   * single event works too). Answers 200 with counts even when some events are rejected, since
   * resending them would not help; 400 only when the batch is for another pool.
   */
  private async intake(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as { events?: unknown } | null;
    const list = Array.isArray(body?.events) ? (body.events as unknown[]) : [body];
    const first = (list[0] as { data?: { pool?: unknown } } | null)?.data?.pool;
    const pool = request.headers.get("x-vault-pool") ?? (typeof first === "string" ? first : null);
    const name = this.ctx.id.name;
    if (!pool || (name !== undefined && name !== pool))
      return Response.json({ ok: false, messages: 0, reason: "wrong pool" }, { status: 400 });
    if (list.length > 500)
      return Response.json({ ok: false, messages: 0, reason: "batch too big" }, { status: 413 });
    let messages = 0;
    let rejected = 0;
    for (const ev of list) {
      const r = await this.publish(pool, ev);
      messages += r.messages;
      if (!r.ok) rejected += 1;
    }
    return Response.json({ ok: rejected === 0, messages, rejected });
  }

  /** Called by the indexer and the relay route (in-Worker RPC). Safe to call twice. */
  async publish(
    pool: string,
    event: unknown,
  ): Promise<{ ok: boolean; messages: number; reason?: string }> {
    const parsed = safecrackEventSchema.safeParse(event);
    if (!parsed.success) {
      log("warn", "vault_room_bad_event", { issues: parsed.error.issues.slice(0, 3) });
      return { ok: false, messages: 0, reason: "invalid event" };
    }
    const ev = parsed.data as SafecrackEvent;
    const rawPicks = (event as { data?: { picks?: unknown } }).data?.picks;
    if (
      ev.type === "TicketConfirmed" &&
      Number.isInteger(rawPicks) &&
      (rawPicks as number) >= 0 &&
      (rawPicks as number) <= 31
    ) {
      // The indexer adds `picks` (optional, additive in the shared schema); keep it if this
      // build's schema predates the field and stripped it.
      (ev.data as { picks?: number }).picks = rawPicks as number;
    }
    const data = ev.data as { pool?: string };
    if (data.pool !== undefined && data.pool !== pool)
      return { ok: false, messages: 0, reason: "wrong pool" };
    const s = this.load(pool);
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT 1 FROM seen WHERE id = ?", ev.id).toArray().length) {
      return { ok: true, messages: 0, reason: "duplicate" };
    }
    const now = Date.now();
    if (ev.source === "chain") {
      s.lastChainEventAt = now;
      this.dirty = true;
    }
    const drafts = eventDrafts(s.view, ev, this.known, now);
    this.emit(drafts);
    // Marked seen only once its messages are stored, so a failed emit can be retried.
    sql.exec("INSERT INTO seen (id, at) VALUES (?, ?)", ev.id, now);
    if (Math.random() < 0.02) this.prune(now);
    if (this.dirty) this.save();
    await this.schedule();
    return { ok: true, messages: drafts.length };
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const now = Date.now();
    const att = (ws.deserializeAttachment() as SocketAttachment | null) ?? { w: now, n: 0 };
    if (now - att.w >= LIMITS.inboundWindowMs) {
      att.w = now;
      att.n = 0;
    }
    att.n += 1;
    att.a = now;
    ws.serializeAttachment(att);
    if (att.n > LIMITS.inboundHardCap) {
      ws.close(1008, "too many messages");
      return;
    }
    if (att.n > LIMITS.inboundPerWindow) return;
    if (typeof raw !== "string" || raw.length > LIMITS.maxInboundBytes) return;

    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const msg = clientMessage.safeParse(json);
    if (!msg.success) return; // unknown or malformed: ignore

    if (msg.data.t === "ping") {
      this.send(ws, PONG_TEXT);
      return;
    }
    const s = this.state();
    if (!s) return;
    if (s.view.chainSyncedAt === null && now >= this.nextPollAt(0)) await this.poll();
    if (!att.h) ws.serializeAttachment({ ...att, h: true } satisfies SocketAttachment);
    this.hello(ws, msg.data.lastSeq, msg.data.epoch);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      /* already closed */
    }
    await this.socketsChanged();
  }

  async webSocketError(): Promise<void> {
    await this.socketsChanged();
  }

  async alarm(): Promise<void> {
    this.alarmAt = null; // it just fired
    const s = this.state();
    if (!s) return;
    const now = Date.now();
    this.closeIdleSockets(now);
    if (this.sockets().length === 0) {
      // Room is empty: stop polling. Nothing is rescheduled until someone connects.
      s.presenceDirty = false;
      if (s.view.watchers !== 0) s.view = { ...s.view, watchers: 0 };
      this.save();
      return;
    }
    this.emit(expiredPendingDrafts(s.view, now, LIMITS.pendingTtlMs));
    if (now >= this.nextPollAt()) await this.poll();
    this.maybePresence(Date.now());
    if (Math.random() < 0.02) this.prune(now);
    const next = await this.schedule();
    // Save the poll and presence times only if the room may hibernate before the next alarm;
    // an awake room keeps them in memory (a 5 s poll would otherwise write a row every time).
    if (this.dirty && (next === null || next - Date.now() >= HIBERNATE_AFTER_MS)) this.save();
  }

  // ------------------------------------------------------------------ sockets

  private async upgrade(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const ip = request.headers.get("cf-connecting-ip") ?? "local";
    if (!this.connects.hit(ip, Date.now())) {
      return new Response("too many connects, slow down", { status: 429 });
    }
    if (this.sockets().length >= LIMITS.maxSockets) {
      return new Response("room full, use /snapshot", { status: 503 });
    }
    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    const now = Date.now();
    server.serializeAttachment({ w: now, n: 0, c: now } satisfies SocketAttachment);
    await this.socketsChanged();
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private sockets(): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws.readyState !== WebSocket.CLOSING && ws.readyState !== WebSocket.CLOSED);
  }

  /**
   * Connect and close touch no storage: presence goes out from the next alarm, which is
   * usually set already. A room that empties keeps its alarm; that run sees no sockets and stops.
   */
  private async socketsChanged(): Promise<void> {
    const s = this.state();
    if (!s) return;
    s.presenceDirty = true;
    await this.schedule();
  }

  /**
   * Closes sockets that said nothing for `idleMs`: a phone that slept or lost signal never sends
   * a close frame, and its socket would keep the room polling. Live clients ping every 25 s.
   */
  private closeIdleSockets(now: number): void {
    for (const ws of this.sockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      const last = Math.max(att?.a ?? 0, att?.c ?? att?.w ?? 0, pinged);
      if (now - last > this.idleMs) {
        try {
          ws.close(1001, "idle");
        } catch {
          /* already closing */
        }
        const s = this.state();
        if (s) s.presenceDirty = true;
      }
    }
  }

  private hello(ws: WebSocket, lastSeq: number | undefined, epoch: string | undefined): void {
    const s = this.state() as RoomState;
    this.emit(expiredPendingDrafts(s.view, Date.now(), LIMITS.pendingTtlMs));
    const canReplay = lastSeq !== undefined && epoch === s.epoch && lastSeq <= s.seq;
    if (canReplay && lastSeq < s.seq) {
      const rows = this.ctx.storage.sql
        .exec<{ msg: string }>("SELECT msg FROM ring WHERE seq > ? ORDER BY seq", lastSeq)
        .toArray();
      if (rows.length === s.seq - lastSeq) {
        for (const r of rows) this.send(ws, r.msg);
        this.send(ws, JSON.stringify({ t: "presence", seq: s.seq, watchers: s.view.watchers }));
        return;
      }
    } else if (canReplay) {
      this.send(ws, JSON.stringify({ t: "presence", seq: s.seq, watchers: s.view.watchers }));
      return;
    }
    // First connect, other epoch, or the gap is older than the ring: fresh snapshot.
    this.send(ws, JSON.stringify(this.snapshotMessage()));
  }

  private send(ws: WebSocket, text: string): void {
    try {
      ws.send(text);
    } catch {
      /* socket is closing; its close handler cleans up */
    }
  }

  /** Sends to sockets that said hello; the others get a snapshot when they do. */
  private broadcast(text: string): void {
    for (const ws of this.sockets()) {
      if ((ws.deserializeAttachment() as SocketAttachment | null)?.h) this.send(ws, text);
    }
  }

  /** Throttled watcher count, sent only when it changed. Counts sockets, so it heals itself. */
  private maybePresence(now: number): void {
    const s = this.state() as RoomState;
    if (now - s.lastPresenceAt < LIMITS.presenceThrottleMs) return;
    const watchers = this.sockets().length;
    s.presenceDirty = false;
    if (watchers === s.view.watchers) return;
    s.lastPresenceAt = now;
    s.view = { ...s.view, watchers };
    this.dirty = true;
    this.broadcast(JSON.stringify({ t: "presence", seq: s.seq, watchers }));
  }

  // ------------------------------------------------------------------ chain

  private pollInterval(): number {
    const s = this.state() as RoomState;
    return Date.now() - s.lastChainEventAt < INDEXER_QUIET_MS ? POLL_SLOW_MS : POLL_FAST_MS;
  }

  /** When the next chain read is due: `base` after the last one, longer after failures. */
  private nextPollAt(base = this.pollInterval()): number {
    const s = this.state() as RoomState;
    const f = s.pollFailures ?? 0;
    const wait = f
      ? Math.min(POLL_MAX_BACKOFF_MS, Math.max(base, POLL_FAST_MS * 2 ** Math.min(f, 10)))
      : base;
    return s.lastPollAt + wait;
  }

  /** One chain read at a time; callers share the in-flight one. */
  private poll(): Promise<void> {
    this.polling ??= this.doPoll().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async doPoll(): Promise<void> {
    const s = this.state() as RoomState;
    const pool = s.view.pool;
    const openIds = s.view.rounds
      .filter((r) => r.status === "open" || r.status === "locked")
      .map((r) => r.roundId);
    try {
      const chain = await this.chain.readVault(pool, openIds);
      const grown = roundsWithNewTickets(s.view, chain).slice(0, 3);
      const lists = await Promise.all(grown.map((id) => this.chain.ticketsOfRound(pool, id)));
      // Each list was read for one round, so its tickets' round address maps to that id.
      const roundIdByAddress = new Map<string, string>();
      grown.forEach((id, i) => {
        for (const t of lists[i] ?? []) roundIdByAddress.set(t.round, id);
      });
      // Re-read state: events may have arrived while we waited on the network.
      const now = Date.now();
      const st = this.state() as RoomState;
      const before = st.view;
      st.view = { ...st.view, stake: chain.pool.stake.toString(), chainSyncedAt: now };
      st.lastPollAt = now;
      st.pollFailures = 0;
      this.dirty = true;
      const drafts = chainDrafts(st.view, chain, lists.flat(), roundIdByAddress, this.known, now);
      this.emit(drafts);
      // Pot messages carry the carry; this covers the gap when no round is open.
      st.view = { ...st.view, carry: chain.pool.carry.toString() };
      // A read that changed nothing is not written here (saves SQLite row writes); the alarm
      // saves the times when the room may hibernate.
      if (
        drafts.length ||
        before.stake !== st.view.stake ||
        before.carry !== st.view.carry ||
        before.chainSyncedAt === null
      ) {
        this.save();
      }
    } catch (err) {
      const st = this.state() as RoomState;
      st.lastPollAt = Date.now();
      st.pollFailures = (st.pollFailures ?? 0) + 1;
      this.dirty = true;
      log("warn", "vault_room_poll_failed", { pool, failures: st.pollFailures, err: String(err) });
    }
  }

  // ------------------------------------------------------------------ state

  private known: KnownTicket = (ticket) => {
    const row = this.ctx.storage.sql
      .exec<{ status: string }>("SELECT status FROM tickets WHERE ticket = ?", ticket)
      .toArray()[0];
    return (row?.status as ReturnType<KnownTicket>) ?? null;
  };

  /** Numbers drafts, applies them to the view, stores them for replay and sends them. */
  private emit(drafts: Draft[]): void {
    if (!drafts.length) return;
    const s = this.state() as RoomState;
    const sql = this.ctx.storage.sql;
    for (const d of drafts) {
      s.seq += 1;
      const msg = { ...d, seq: s.seq } as EventMessage;
      s.view = applyServerMessage(s.view, msg);
      const text = JSON.stringify(msg);
      sql.exec("INSERT INTO ring (seq, msg) VALUES (?, ?)", s.seq, text);
      if (msg.t === "ticket") {
        sql.exec(
          "INSERT INTO tickets (ticket, round_id, status) VALUES (?, ?, ?) ON CONFLICT(ticket) DO UPDATE SET status = excluded.status",
          msg.ticket.ticket,
          msg.ticket.roundId,
          msg.ticket.status,
        );
      }
      this.broadcast(text);
    }
    sql.exec("DELETE FROM ring WHERE seq <= ?", s.seq - LIMITS.ringSize);
    const live = s.view.rounds.map((r) => r.roundId);
    if (drafts.some((d) => d.t === "round")) {
      sql.exec(
        `DELETE FROM tickets WHERE round_id NOT IN (${live.map(() => "?").join(",") || "''"})`,
        ...live,
      );
    }
    this.save();
  }

  /** Drops old event ids and old derived addresses. Run now and then, not on every call. */
  private prune(now: number): void {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM seen WHERE at < ?", now - SEEN_TTL_MS);
    sql.exec(
      "DELETE FROM pdas WHERE rowid NOT IN (SELECT rowid FROM pdas ORDER BY rowid DESC LIMIT ?)",
      PDA_ROWS,
    );
  }

  private snapshotMessage(): SnapshotMessage {
    const s = this.state() as RoomState;
    return { t: "snapshot", seq: s.seq, epoch: s.epoch, serverTime: Date.now(), vault: s.view };
  }

  private state(): RoomState | null {
    if (this.s) return this.s;
    const row = this.ctx.storage.sql
      .exec<{ v: string }>("SELECT v FROM meta WHERE k = 'state'")
      .toArray()[0];
    this.s = row ? (JSON.parse(row.v) as RoomState) : null;
    return this.s;
  }

  private load(pool: string): RoomState {
    const s = this.state();
    if (s) return s;
    this.s = {
      epoch: crypto.randomUUID().slice(0, 8),
      seq: 0,
      view: emptyView(pool),
      lastChainEventAt: 0,
      lastPollAt: 0,
      lastPresenceAt: 0,
      presenceDirty: false,
      pollFailures: 0,
    };
    this.save();
    return this.s;
  }

  private save(): void {
    if (!this.s) return;
    this.ctx.storage.sql.exec(
      "INSERT INTO meta (k, v) VALUES ('state', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      JSON.stringify(this.s),
    );
    this.dirty = false;
  }

  /**
   * Next wake-up: chain poll, throttled presence, pending expiry. Moves the alarm only when it
   * must come sooner, so a connect or close under an existing alarm costs no storage write.
   * Returns the alarm time, or null for an empty room (its last alarm finds it empty and stops).
   */
  private async schedule(): Promise<number | null> {
    const s = this.state() as RoomState;
    if (this.sockets().length === 0) return null;
    const times = [this.nextPollAt()];
    if (s.presenceDirty) times.push(s.lastPresenceAt + LIMITS.presenceThrottleMs);
    const expiry = nextPendingExpiry(s.view, LIMITS.pendingTtlMs);
    if (expiry !== null) times.push(expiry);
    const next = Math.max(Date.now() + 250, Math.min(...times));
    if (this.alarmAt === undefined) this.alarmAt = await this.ctx.storage.getAlarm();
    if (this.alarmAt === null || this.alarmAt > next) {
      await this.ctx.storage.setAlarm(next);
      this.alarmAt = next;
    }
    return this.alarmAt;
  }
}
