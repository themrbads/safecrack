// Owned by workstream: realtime. One VaultRoom per pool: live pot, tickets, crowd and presence
// over hibernating WebSockets (ADR 0002, docs/research/realtime-durable-objects.md).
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
import { type ChainSource, DEFAULT_RPC_URL, roundPda, rpcChainSource } from "./chain";
import {
  type Draft,
  chainDrafts,
  emptyView,
  eventDrafts,
  expiredPendingDrafts,
  type KnownTicket,
  nextPendingExpiry,
  roundsWithNewTickets,
} from "./logic";

export type RealtimeEnv = Env & { RPC_URL?: string; REALTIME_PUBLISH_TOKEN?: string };

/** Chain poll while the indexer is quiet (the fallback). */
export const POLL_FAST_MS = 5_000;
/** Chain poll while indexer events keep arriving (a sanity check; lets the room hibernate). */
export const POLL_SLOW_MS = 60_000;
/** The indexer counts as quiet after this long without a chain event. */
export const INDEXER_QUIET_MS = 120_000;
/** The snapshot endpoint re-reads chain if the view is older than this. */
const SNAPSHOT_FRESH_MS = 10_000;
/** Event ids remembered for dedupe. */
const SEEN_TTL_MS = 24 * 60 * 60 * 1000;

interface RoomState {
  epoch: string;
  seq: number;
  view: VaultView;
  lastChainEventAt: number;
  lastPollAt: number;
  lastPresenceAt: number;
  presenceDirty: boolean;
}

interface SocketAttachment {
  /** Rate-limit window start (ms) and messages in it. */
  w: number;
  n: number;
  /** Has said hello (and so has a snapshot to apply events to). */
  h?: true;
}

export class VaultRoom extends DurableObject<RealtimeEnv> {
  private s: RoomState | null = null;
  private polling: Promise<void> | null = null;
  /** Replaced in tests. */
  chain: ChainSource;

  constructor(ctx: DurableObjectState, env: RealtimeEnv) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS ring (seq INTEGER PRIMARY KEY, msg TEXT NOT NULL)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS tickets (ticket TEXT PRIMARY KEY, round_id TEXT NOT NULL, status TEXT NOT NULL)",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, at INTEGER NOT NULL)");
    // Heartbeats are answered by the runtime without waking the room (no duration, no request).
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING_TEXT, PONG_TEXT));
    this.chain = rpcChainSource(env.RPC_URL || DEFAULT_RPC_URL);
  }

  // ------------------------------------------------------------------ entry points

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pool = request.headers.get("x-vault-pool");
    if (!pool) return new Response("missing pool", { status: 400 });
    const s = this.load(pool);
    if (url.pathname.endsWith("/live")) return await this.upgrade(request, s);
    if (url.pathname.endsWith("/snapshot") && request.method === "GET") {
      if (Date.now() - (s.view.chainSyncedAt ?? 0) > SNAPSHOT_FRESH_MS) await this.poll();
      return Response.json(this.snapshotMessage(), { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname.endsWith("/event") && request.method === "POST") {
      const body = await request.json().catch(() => null);
      return Response.json(await this.publish(pool, body));
    }
    return new Response("not found", { status: 404 });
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
    const data = ev.data as { pool?: string };
    if (data.pool !== undefined && data.pool !== pool)
      return { ok: false, messages: 0, reason: "wrong pool" };
    const s = this.load(pool);
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT 1 FROM seen WHERE id = ?", ev.id).toArray().length) {
      return { ok: true, messages: 0, reason: "duplicate" };
    }
    const now = Date.now();
    sql.exec("INSERT INTO seen (id, at) VALUES (?, ?)", ev.id, now);
    if (ev.source === "chain") s.lastChainEventAt = now;
    const drafts = eventDrafts(s.view, ev, this.known, now);
    this.emit(drafts);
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
    if (s.view.chainSyncedAt === null) await this.poll();
    if (!att.h) ws.serializeAttachment({ ...att, h: true } satisfies SocketAttachment);
    this.hello(ws, msg.data.lastSeq, msg.data.epoch);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      /* already closed */
    }
    await this.socketsChanged(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.socketsChanged(ws);
  }

  async alarm(): Promise<void> {
    const s = this.state();
    if (!s) return;
    const now = Date.now();
    if (this.sockets().length === 0) {
      // Room is empty: stop polling. Nothing is rescheduled until someone connects.
      s.presenceDirty = false;
      s.view = { ...s.view, watchers: 0 };
      this.save();
      return;
    }
    this.emit(expiredPendingDrafts(s.view, now, LIMITS.pendingTtlMs));
    if (now >= s.lastPollAt + this.pollInterval()) await this.poll();
    this.maybePresence(Date.now());
    if (Math.random() < 0.02)
      this.ctx.storage.sql.exec("DELETE FROM seen WHERE at < ?", now - SEEN_TTL_MS);
    await this.schedule();
  }

  // ------------------------------------------------------------------ sockets

  private async upgrade(request: Request, s: RoomState): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    if (this.sockets().length >= LIMITS.maxSockets) {
      return new Response("room full, use /snapshot", { status: 503 });
    }
    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ w: Date.now(), n: 0 } satisfies SocketAttachment);
    s.presenceDirty = true;
    await this.socketsChanged(null);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private sockets(except?: WebSocket | null): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter(
        (ws) =>
          ws !== except &&
          ws.readyState !== WebSocket.CLOSING &&
          ws.readyState !== WebSocket.CLOSED,
      );
  }

  private async socketsChanged(gone: WebSocket | null): Promise<void> {
    const s = this.state();
    if (!s) return;
    s.presenceDirty = true;
    this.maybePresence(Date.now(), gone);
    await this.schedule(gone);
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
  private broadcast(text: string, except?: WebSocket | null): void {
    for (const ws of this.sockets(except)) {
      if ((ws.deserializeAttachment() as SocketAttachment | null)?.h) this.send(ws, text);
    }
  }

  private maybePresence(now: number, gone?: WebSocket | null): void {
    const s = this.state() as RoomState;
    if (!s.presenceDirty || now - s.lastPresenceAt < LIMITS.presenceThrottleMs) return;
    const watchers = this.sockets(gone).length;
    s.presenceDirty = false;
    s.lastPresenceAt = now;
    if (watchers !== s.view.watchers) {
      s.view = { ...s.view, watchers };
      this.broadcast(JSON.stringify({ t: "presence", seq: s.seq, watchers }), gone);
    }
    this.save();
  }

  // ------------------------------------------------------------------ chain

  private pollInterval(): number {
    const s = this.state() as RoomState;
    return Date.now() - s.lastChainEventAt < INDEXER_QUIET_MS ? POLL_SLOW_MS : POLL_FAST_MS;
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
      const roundIdByAddress = new Map<string, string>();
      await Promise.all(
        grown.map(async (id) => roundIdByAddress.set(await roundPda(pool, BigInt(id)), id)),
      );
      // Re-read state: events may have arrived while we waited on the network.
      const now = Date.now();
      const st = this.state() as RoomState;
      const before = st.view;
      st.view = { ...st.view, stake: chain.pool.stake.toString(), chainSyncedAt: now };
      st.lastPollAt = now;
      const drafts = chainDrafts(st.view, chain, lists.flat(), roundIdByAddress, this.known, now);
      this.emit(drafts);
      // Pot messages carry the carry; this covers the gap when no round is open.
      st.view = { ...st.view, carry: chain.pool.carry.toString() };
      // A read that changed nothing is not written (saves SQLite row writes; lastPollAt and
      // chainSyncedAt only matter while the room is awake).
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
      log("warn", "vault_room_poll_failed", { pool, err: String(err) });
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
  }

  /** Next wake-up: chain poll, throttled presence, pending expiry. None when the room is empty. */
  private async schedule(gone?: WebSocket | null): Promise<void> {
    const s = this.state() as RoomState;
    const current = await this.ctx.storage.getAlarm();
    if (this.sockets(gone).length === 0) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    const times = [s.lastPollAt + this.pollInterval()];
    if (s.presenceDirty) times.push(s.lastPresenceAt + LIMITS.presenceThrottleMs);
    const expiry = nextPendingExpiry(s.view, LIMITS.pendingTtlMs);
    if (expiry !== null) times.push(expiry);
    const next = Math.max(Date.now() + 250, Math.min(...times));
    if (current === null || current > next) await this.ctx.storage.setAlarm(next);
  }
}
