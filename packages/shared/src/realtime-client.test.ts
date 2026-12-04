import { describe, expect, it } from "vitest";
import { LIMITS, PING_TEXT, REALTIME_VERSION, serverMessage, type VaultView } from "./realtime";
import {
  applyServerMessage,
  CLIENT_PING_TEXT,
  CLIENT_REALTIME_VERSION,
  livePot,
  type StaleReason,
  VaultRoomClient,
  vaultRoomUrls,
  yesPercents,
} from "./realtime-client";

const POOL = "4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns";
const OWNER = "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti";

const view = (): VaultView => ({
  pool: POOL,
  stake: "5000000",
  carry: "70000000",
  rounds: [
    {
      roundId: "7",
      lockTs: 100,
      endTs: 200,
      status: "open",
      tickets: 0,
      stakes: "0",
      pickCounts: Array(32).fill(0),
      resultMask: null,
      pot: null,
      winners: null,
    },
  ],
  tickets: [],
  watchers: 1,
  chainSyncedAt: 1,
});
const snapshot = (seq: number, epoch = "e1") => ({
  t: "snapshot",
  seq,
  epoch,
  serverTime: 10_000,
  vault: view(),
});
const pot = (seq: number, stakes = "5000000") => ({
  t: "pot",
  seq,
  roundId: "7",
  carry: "70000000",
  stakes,
  total: String(70000000 + Number(stakes)),
  delta: "5000000",
});

const realTimers = globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown };
const flush = () => new Promise<void>((r) => realTimers.setTimeout(r, 0));

/** Manual clock + timers so tests control backoff and heartbeats. */
function harness(opts: { maxFailures?: number; snapshotUrl?: string } = {}) {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const sockets: FakeSocket[] = [];
  const stale: StaleReason[] = [];
  const fetches: string[] = [];
  let fetchBody: unknown = snapshot(50);
  const listeners: Record<string, () => void> = {};
  const network = {
    onLine: true,
    addEventListener: (t: string, fn: () => void) => {
      listeners[t] = fn;
    },
    removeEventListener: (t: string) => {
      delete listeners[t];
    },
  };
  class FakeSocket {
    readyState = 0;
    sent: string[] = [];
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    constructor(readonly url: string) {
      sockets.push(this);
    }
    send(d: string) {
      this.sent.push(d);
    }
    close() {
      this.readyState = 3;
    }
    open() {
      this.readyState = 1;
      this.onopen?.({});
    }
    receive(msg: unknown) {
      this.onmessage?.({ data: typeof msg === "string" ? msg : JSON.stringify(msg) });
    }
    drop() {
      this.readyState = 3;
      this.onclose?.({});
    }
  }
  const client = new VaultRoomClient({
    ...vaultRoomUrls("https://api.test", POOL),
    snapshotUrl: opts.snapshotUrl,
    socket: (url) => new FakeSocket(url),
    fetch: async (url) => {
      fetches.push(url);
      return { ok: true, json: async () => fetchBody };
    },
    network,
    maxFailures: opts.maxFailures ?? 3,
    heartbeatMs: 1_000,
    pollMs: 5_000,
    random: () => 0.5,
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => timers.delete(id as number),
    onStale: (r) => stale.push(r),
  });
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, t]) => t.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
      await flush();
    }
    now = end;
    await flush();
  };
  return {
    client,
    sockets,
    stale,
    fetches,
    network,
    listeners,
    advance,
    last: () => sockets[sockets.length - 1] as FakeSocket,
    setFetchBody: (b: unknown) => {
      fetchBody = b;
    },
  };
}

describe("protocol constants", () => {
  it("client mirrors match the schema module", () => {
    expect(CLIENT_REALTIME_VERSION).toBe(REALTIME_VERSION);
    expect(CLIENT_PING_TEXT).toBe(PING_TEXT);
    expect(LIMITS.ringSize).toBeGreaterThan(0);
  });

  it("builds ws and snapshot urls", () => {
    expect(vaultRoomUrls("https://a.dev/", POOL)).toEqual({
      url: `wss://a.dev/api/v1/vaults/${POOL}/live`,
      snapshotUrl: `https://a.dev/api/v1/vaults/${POOL}/snapshot`,
    });
  });
});

describe("view reducer", () => {
  it("applies ticket, crowd, pot, round and presence messages", () => {
    let v = view();
    const ticket = {
      ticket: OWNER,
      owner: OWNER,
      roundId: "7",
      picks: 3,
      status: "pending" as const,
      at: 5,
    };
    v = applyServerMessage(v, { t: "ticket", seq: 1, ticket });
    v = applyServerMessage(v, {
      t: "ticket",
      seq: 2,
      ticket: { ...ticket, status: "confirmed", at: 9 },
    });
    expect(v.tickets).toHaveLength(1);
    expect(v.tickets[0]).toMatchObject({ status: "confirmed", at: 5 });
    const counts = Array(32).fill(0);
    counts[3] = 1;
    v = applyServerMessage(v, { t: "crowd", seq: 3, roundId: "7", tickets: 1, pickCounts: counts });
    v = applyServerMessage(v, pot(4) as never);
    expect(livePot(v, "7")).toBe(75_000_000n);
    expect(yesPercents(v.rounds[0]?.pickCounts ?? [])).toEqual([100, 100, 0, 0, 0]);
    const settled = {
      ...(v.rounds[0] as VaultView["rounds"][0]),
      status: "settled" as const,
      pot: "75000000",
    };
    v = applyServerMessage(v, { t: "round", seq: 5, round: settled });
    v = applyServerMessage(v, {
      t: "round",
      seq: 6,
      round: { ...settled, roundId: "8", status: "open", pot: null },
    });
    v = applyServerMessage(v, { t: "round", seq: 7, round: { ...settled, roundId: "6" } });
    expect(v.rounds.map((r) => [r.roundId, r.status])).toEqual([
      ["7", "settled"],
      ["8", "open"],
    ]);
    v = applyServerMessage(v, { t: "presence", seq: 7, watchers: 4 });
    expect(v.watchers).toBe(4);
  });

  it("server messages validate against the zod schema", () => {
    expect(serverMessage.safeParse(snapshot(1)).success).toBe(true);
    expect(serverMessage.safeParse(pot(2)).success).toBe(true);
    expect(serverMessage.safeParse({ t: "pot", seq: 1 }).success).toBe(false);
  });

  it("yes percents are 0 with no tickets", () => {
    expect(yesPercents(Array(32).fill(0))).toEqual([0, 0, 0, 0, 0]);
  });
});

describe("VaultRoomClient", () => {
  it("says hello, applies the snapshot and events in order, and ignores duplicates", () => {
    const h = harness();
    h.client.start();
    expect(h.client.getState().status).toBe("connecting");
    h.last().open();
    expect(JSON.parse(h.last().sent[0] as string)).toEqual({ t: "hello", v: 1 });
    h.last().receive(snapshot(10));
    expect(h.client.getState()).toMatchObject({
      status: "live",
      seq: 10,
      epoch: "e1",
      serverOffsetMs: 10_000,
    });
    h.last().receive(pot(11));
    h.last().receive(pot(11, "999")); // duplicate seq
    h.last().receive("garbage");
    h.last().receive({ t: "mystery", seq: 12 });
    expect(h.client.getState().seq).toBe(11);
    expect(h.client.getState().snapshot?.rounds[0]?.stakes).toBe("5000000");
    expect(h.client.getState().lastEvent?.t).toBe("pot");
  });

  it("asks for a replay when it sees a gap, then applies the replay", () => {
    const h = harness();
    h.client.start();
    h.last().open();
    h.last().receive(snapshot(10));
    h.last().receive(pot(13));
    expect(h.stale).toEqual(["gap"]);
    expect(JSON.parse(h.last().sent.at(-1) as string)).toEqual({
      t: "hello",
      v: 1,
      lastSeq: 10,
      epoch: "e1",
    });
    h.last().receive(pot(14)); // still waiting for the replay: no second hello
    expect(h.last().sent.filter((s) => s.includes("hello"))).toHaveLength(2);
    for (const s of [11, 12, 13, 14]) h.last().receive(pot(s));
    expect(h.client.getState().seq).toBe(14);
  });

  it("reconnects with jittered exponential backoff and resumes from lastSeq", async () => {
    const h = harness({ maxFailures: 10 });
    h.client.start();
    h.last().open();
    h.last().receive(snapshot(10));
    h.last().drop();
    expect(h.client.getState().status).toBe("reconnecting");
    expect(h.stale).toEqual(["disconnected"]);
    expect(h.client.backoffDelay(1)).toBe(375); // 500 cap, half + half * 0.5
    expect(h.client.backoffDelay(3)).toBe(1_500);
    expect(h.client.backoffDelay(20)).toBe(22_500); // capped at 30 s
    await h.advance(374);
    expect(h.sockets).toHaveLength(1);
    await h.advance(1);
    expect(h.sockets).toHaveLength(2);
    h.last().drop();
    await h.advance(749);
    expect(h.sockets).toHaveLength(2);
    await h.advance(1);
    expect(h.sockets).toHaveLength(3);
    h.last().open();
    expect(JSON.parse(h.last().sent[0] as string)).toEqual({
      t: "hello",
      v: 1,
      lastSeq: 10,
      epoch: "e1",
    });
    h.last().receive({ t: "presence", seq: 10, watchers: 2 });
    expect(h.client.getState().status).toBe("live");
    expect(h.client.getState().snapshot?.watchers).toBe(2);
  });

  it("falls back to polling after repeated failures and returns to live when the socket works", async () => {
    const h = harness({ maxFailures: 2, snapshotUrl: "https://api.test/snap" });
    h.client.start();
    h.last().drop();
    await h.advance(1_000);
    h.last().drop();
    expect(h.client.getState().status).toBe("polling");
    await h.advance(0);
    expect(h.fetches).toEqual(["https://api.test/snap"]);
    expect(h.client.getState().seq).toBe(50);
    await h.advance(5_000);
    expect(h.fetches).toHaveLength(2);
    h.setFetchBody(null);
    // The socket keeps retrying in the background; once it gets a snapshot, polling stops.
    await h.advance(1_500);
    h.last().open();
    h.last().receive(snapshot(60));
    expect(h.client.getState().status).toBe("live");
    const n = h.fetches.length;
    await h.advance(20_000);
    expect(h.fetches).toHaveLength(n);
  });

  it("when the room is full (upgrade refused, 503), polls instead of retrying hot", async () => {
    const h = harness({ maxFailures: 4, snapshotUrl: "https://api.test/snap" });
    h.client.start();
    // A browser can't see the 503: the socket just fails without opening, every time.
    const refuseAll = async (ms: number) => {
      const end = ms;
      for (let t = 0; t < end; t += 100) {
        const s = h.last();
        if (s.readyState === 0) s.drop();
        await h.advance(100);
      }
    };
    await refuseAll(60_000);
    expect(h.client.getState().status).toBe("polling");
    expect(h.client.getState().snapshot).not.toBeNull();
    // Backoff 0.375, 0.75, 1.5, 3, 6, 12, 22.5 s…: a handful of tries a minute, never a loop.
    expect(h.sockets.length).toBeLessThanOrEqual(9);
    const before = h.sockets.length;
    await refuseAll(60_000);
    expect(h.sockets.length - before).toBeLessThanOrEqual(3);
    // Meanwhile the snapshot poll keeps the page fresh.
    expect(h.fetches.length).toBeGreaterThanOrEqual(15);
  });

  it("reports poll failures as stale", async () => {
    const h = harness({ maxFailures: 1, snapshotUrl: "https://api.test/snap" });
    h.client.start();
    h.setFetchBody(Promise.reject(new Error("down")));
    h.last().drop();
    await h.advance(0);
    expect(h.stale).toContain("poll-failed");
  });

  it("pings on a heartbeat and reconnects when the server goes quiet", async () => {
    const h = harness();
    h.client.start();
    h.last().open();
    h.last().receive(snapshot(1));
    await h.advance(1_000);
    expect(h.last().sent.at(-1)).toBe('{"t":"ping"}');
    await h.advance(1_000);
    expect(h.stale).toEqual([]); // 2 s quiet is still within 2 heartbeats
    await h.advance(1_000);
    expect(h.stale).toContain("heartbeat");
    expect(h.client.getState().status).toBe("reconnecting");
  });

  it("goes offline without retrying, then reconnects at once when back online", async () => {
    const h = harness();
    h.client.start();
    h.last().open();
    h.last().receive(snapshot(1));
    h.listeners.offline?.();
    expect(h.client.getState().status).toBe("offline");
    expect(h.stale).toEqual(["offline"]);
    await h.advance(60_000);
    expect(h.sockets).toHaveLength(1);
    h.listeners.online?.();
    expect(h.sockets).toHaveLength(2);
    expect(h.client.getState().status).toBe("connecting");
  });

  it("starts offline when the browser is offline, and stop() closes everything", () => {
    const h = harness();
    h.network.onLine = false;
    h.client.start();
    expect(h.client.getState().status).toBe("offline");
    expect(h.sockets).toHaveLength(0);
    h.client.stop();
    expect(h.client.getState().status).toBe("closed");
    expect(h.listeners.online).toBeUndefined();
  });

  it("notifies subscribers only on change", () => {
    const h = harness();
    let calls = 0;
    const off = h.client.subscribe(() => calls++);
    h.client.start();
    const before = calls;
    h.last().open();
    h.last().receive(pot(5)); // no snapshot yet: ignored
    expect(calls).toBe(before);
    off();
  });
});
