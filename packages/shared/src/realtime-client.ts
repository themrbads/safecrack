/**
 * Framework-free client for the live vault socket (ADR 0002). Used by the app's
 * `useVaultRoom` hook and by the VaultRoom Durable Object (which shares `applyServerMessage`
 * so the server's view and every client's view are built by the same code).
 *
 * Imports from ./realtime are type-only, so this file pulls no zod into the app bundle.
 */
import type {
  EventMessage,
  LiveRound,
  LiveTicket,
  ServerMessage,
  SnapshotMessage,
  VaultView,
} from "./realtime";

// Mirrors of ./realtime constants (kept here so the bundle stays zod-free; a test checks they match).
export const CLIENT_REALTIME_VERSION = 1;
export const CLIENT_PING_TEXT = '{"t":"ping"}';
const RECENT_TICKETS = 30;

// ---------------------------------------------------------------- view reducer

const byRoundId = (a: LiveRound, b: LiveRound) => {
  const x = BigInt(a.roundId);
  const y = BigInt(b.roundId);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** Keeps open/locked rounds and only the newest settled or voided one. */
export function pruneRounds(rounds: LiveRound[]): LiveRound[] {
  const sorted = [...rounds].sort(byRoundId);
  const closed = sorted.filter((r) => r.status === "settled" || r.status === "voided");
  const lastClosed = closed[closed.length - 1];
  return sorted.filter((r) => r.status === "open" || r.status === "locked" || r === lastClosed);
}

function upsertTicket(tickets: LiveTicket[], t: LiveTicket): LiveTicket[] {
  const i = tickets.findIndex((x) => x.ticket === t.ticket);
  if (i >= 0) {
    const next = [...tickets];
    next[i] = { ...t, at: tickets[i]?.at ?? t.at };
    return next;
  }
  return [t, ...tickets].slice(0, RECENT_TICKETS);
}

function patchRound(view: VaultView, roundId: string, patch: Partial<LiveRound>): LiveRound[] {
  return view.rounds.map((r) => (r.roundId === roundId ? { ...r, ...patch } : r));
}

/** Pure: the view after one server message. Unknown or irrelevant messages return `view` as is. */
export function applyServerMessage(view: VaultView, msg: ServerMessage): VaultView {
  switch (msg.t) {
    case "snapshot":
      return msg.vault;
    case "ticket":
      return { ...view, tickets: upsertTicket(view.tickets, msg.ticket) };
    case "pot":
      return {
        ...view,
        carry: msg.carry,
        rounds: patchRound(view, msg.roundId, { stakes: msg.stakes }),
      };
    case "crowd":
      return {
        ...view,
        rounds: patchRound(view, msg.roundId, { tickets: msg.tickets, pickCounts: msg.pickCounts }),
      };
    case "round": {
      const others = view.rounds.filter((r) => r.roundId !== msg.round.roundId);
      return { ...view, rounds: pruneRounds([...others, msg.round]) };
    }
    case "presence":
      return view.watchers === msg.watchers ? view : { ...view, watchers: msg.watchers };
    default:
      return view;
  }
}

/** Share of tickets saying YES on each of the 5 calls, 0..100 (0 when there are no tickets). */
export function yesPercents(pickCounts: readonly number[]): number[] {
  const total = pickCounts.reduce((a, b) => a + b, 0);
  return [0, 1, 2, 3, 4].map((leg) => {
    if (total === 0) return 0;
    let yes = 0;
    pickCounts.forEach((n, mask) => {
      if (mask & (1 << leg)) yes += n;
    });
    return Math.round((yes / total) * 1000) / 10;
  });
}

/** Live pot of a round: carry plus confirmed stakes (or the final pot once settled). */
export function livePot(view: VaultView, roundId: string): bigint | null {
  const r = view.rounds.find((x) => x.roundId === roundId);
  if (!r) return null;
  if (r.pot !== null) return BigInt(r.pot);
  return BigInt(view.carry) + BigInt(r.stakes);
}

// ---------------------------------------------------------------- connection client

export type LiveStatus =
  | "idle"
  | "connecting"
  | "live"
  | "reconnecting"
  | "polling"
  | "offline"
  | "closed";

export type StaleReason = "disconnected" | "gap" | "heartbeat" | "offline" | "poll-failed";

export interface LiveState {
  status: LiveStatus;
  snapshot: VaultView | null;
  lastEvent: EventMessage | null;
  /** Last applied event seq (-1 before the first snapshot). */
  seq: number;
  epoch: string | null;
  /** serverTime - local time at the last snapshot; add it to Date.now() for countdowns. */
  serverOffsetMs: number;
}

interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type SocketFactory = (url: string) => SocketLike;

interface NetworkLike {
  readonly onLine?: boolean;
  addEventListener(type: "online" | "offline", fn: () => void): void;
  removeEventListener(type: "online" | "offline", fn: () => void): void;
}

export interface VaultRoomClientOptions {
  /** ws(s)://host/api/v1/vaults/<pool>/live */
  url: string;
  /** https://host/api/v1/vaults/<pool>/snapshot, for the polling fallback. */
  snapshotUrl?: string;
  socket?: SocketFactory;
  fetch?: (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
  /** Defaults to `window` when present. `onLine` is read from `navigator` if missing. */
  network?: NetworkLike | null;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** Socket failures in a row before polling starts (the socket keeps retrying). */
  maxFailures?: number;
  pollMs?: number;
  heartbeatMs?: number;
  random?: () => number;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
  /** Data on screen may be out of date (socket lost, missed events, offline...). */
  onStale?: (reason: StaleReason) => void;
}

const timers = globalThis as unknown as {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
};

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;

export class VaultRoomClient {
  private state: LiveState = {
    status: "idle",
    snapshot: null,
    lastEvent: null,
    seq: -1,
    epoch: null,
    serverOffsetMs: 0,
  };
  private listeners = new Set<() => void>();
  private ws: SocketLike | null = null;
  private failures = 0;
  private resyncing = false;
  private lastHeard = 0;
  private reconnectTimer: unknown = null;
  private heartbeatTimer: unknown = null;
  private pollTimer: unknown = null;
  private polling = false;
  private stopped = false;
  private readonly o: Required<
    Omit<VaultRoomClientOptions, "snapshotUrl" | "onStale" | "network">
  > &
    Pick<VaultRoomClientOptions, "snapshotUrl" | "onStale"> & { network: NetworkLike | null };

  constructor(opts: VaultRoomClientOptions) {
    const g = globalThis as unknown as {
      WebSocket?: new (url: string) => SocketLike;
      fetch?: VaultRoomClientOptions["fetch"];
      addEventListener?: unknown;
    };
    this.o = {
      socket:
        opts.socket ??
        ((url) => {
          if (!g.WebSocket) throw new Error("WebSocket unavailable");
          return new g.WebSocket(url);
        }),
      fetch: opts.fetch ?? ((url) => (g.fetch as NonNullable<typeof g.fetch>)(url)),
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
      random: opts.random ?? Math.random,
      now: opts.now ?? (() => Date.now()),
      setTimeout: opts.setTimeout ?? ((fn, ms) => timers.setTimeout(fn, ms)),
      clearTimeout: opts.clearTimeout ?? ((id) => timers.clearTimeout(id)),
      url: opts.url,
      snapshotUrl: opts.snapshotUrl,
      onStale: opts.onStale,
    };
  }

  getState = (): LiveState => this.state;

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
    this.set({ status: "closed" });
  }

  /** Backoff delay before reconnect attempt n (1-based): "equal jitter", capped. */
  backoffDelay(n: number): number {
    const cap = Math.min(this.o.backoffMaxMs, this.o.backoffBaseMs * 2 ** Math.max(0, n - 1));
    return Math.round(cap / 2 + this.o.random() * (cap / 2));
  }

  // ---- internals

  private set(patch: Partial<LiveState>): void {
    const next = { ...this.state, ...patch };
    const changed = (Object.keys(patch) as (keyof LiveState)[]).some(
      (k) => next[k] !== this.state[k],
    );
    if (!changed) return;
    this.state = next;
    for (const fn of this.listeners) fn();
  }

  private stale(reason: StaleReason): void {
    this.o.onStale?.(reason);
  }

  private isOffline(): boolean {
    const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
    const online = this.o.network?.onLine ?? nav?.onLine;
    return online === false;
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
    this.stale("offline");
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
      this.sendHello();
      this.armHeartbeat();
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.lastHeard = this.o.now();
      this.onMessage(ev.data);
    };
    ws.onclose = () => this.onSocketGone(ws);
    ws.onerror = () => this.onSocketGone(ws);
  }

  private sendHello(): void {
    const hello: Record<string, unknown> = { t: "hello", v: CLIENT_REALTIME_VERSION };
    if (this.state.seq >= 0 && this.state.epoch) {
      hello.lastSeq = this.state.seq;
      hello.epoch = this.state.epoch;
    }
    this.ws?.send(JSON.stringify(hello));
  }

  private onMessage(data: unknown): void {
    if (typeof data !== "string") return;
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (!isObj(msg) || typeof msg.t !== "string") return;
    if (msg.t === "pong") return;
    if (msg.t === "snapshot") {
      this.applySnapshot(msg as unknown as SnapshotMessage);
      this.markLive();
      return;
    }
    const view = this.state.snapshot;
    if (!view || typeof msg.seq !== "number") return;
    if (msg.t === "presence") {
      this.set({ snapshot: applyServerMessage(view, msg as unknown as ServerMessage) });
      if (!this.resyncing) this.markLive();
      return;
    }
    if (msg.t !== "ticket" && msg.t !== "pot" && msg.t !== "crowd" && msg.t !== "round") return;
    if (msg.seq <= this.state.seq) return; // duplicate from a replay
    if (msg.seq > this.state.seq + 1) {
      // Missed something: ask the room to replay from our seq (or send a fresh snapshot).
      if (!this.resyncing) {
        this.resyncing = true;
        this.stale("gap");
        this.sendHello();
      }
      return;
    }
    this.resyncing = false;
    const event = msg as unknown as EventMessage;
    this.set({ snapshot: applyServerMessage(view, event), seq: event.seq, lastEvent: event });
    this.markLive();
  }

  private applySnapshot(msg: SnapshotMessage): void {
    this.resyncing = false;
    this.set({
      snapshot: msg.vault,
      seq: msg.seq,
      epoch: msg.epoch,
      serverOffsetMs: msg.serverTime - this.o.now(),
    });
  }

  private markLive(): void {
    this.failures = 0;
    this.stopPolling();
    this.set({ status: "live" });
  }

  private onSocketGone(ws: SocketLike | null): void {
    if (ws && this.ws !== ws) return; // an old socket
    const wasLive = this.state.status === "live";
    this.teardown();
    if (this.stopped || this.state.status === "offline") return;
    this.failures += 1;
    if (wasLive) this.stale("disconnected");
    if (this.failures >= this.o.maxFailures && this.o.snapshotUrl) this.startPolling();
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
        this.stale("heartbeat");
        try {
          ws.close(4000, "heartbeat timeout");
        } catch {
          /* already closing */
        }
        this.onSocketGone(ws);
        return;
      }
      try {
        ws.send(CLIENT_PING_TEXT);
      } catch {
        /* close handler will reconnect */
      }
      this.armHeartbeat();
    }, this.o.heartbeatMs);
  }

  private startPolling(): void {
    if (this.polling || !this.o.snapshotUrl) return;
    this.polling = true;
    this.set({ status: "polling" });
    void this.pollOnce();
  }

  private async pollOnce(): Promise<void> {
    if (!this.polling || this.stopped) return;
    try {
      const res = await this.o.fetch(this.o.snapshotUrl as string);
      if (!res.ok) throw new Error("bad status");
      const body = await res.json();
      if (this.polling && isObj(body) && body.t === "snapshot")
        this.applySnapshot(body as unknown as SnapshotMessage);
    } catch {
      this.stale("poll-failed");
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

/** URLs for a pool given the API origin (e.g. "https://safecrack.example.workers.dev"). */
export function vaultRoomUrls(
  apiOrigin: string,
  pool: string,
): { url: string; snapshotUrl: string } {
  const base = apiOrigin.replace(/\/$/, "");
  const http = `${base}/api/v1/vaults/${pool}`;
  return { url: `${http.replace(/^http/, "ws")}/live`, snapshotUrl: `${http}/snapshot` };
}

export type { LiveRound, LiveTicket, VaultView, EventMessage, ServerMessage };
