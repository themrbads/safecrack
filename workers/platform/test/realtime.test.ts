import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { LIMITS } from "@safecrack/shared/realtime";
import { describe, expect, it } from "vitest";
import deployment from "../../../deployments/devnet.json";
import type { ChainRound, ChainSource, ChainTicket, ChainVault } from "../src/realtime/chain";
import { roundPda } from "../src/realtime/chain";
import type { VaultRoom } from "../src/realtime/vault-room";
import fx from "./fixtures/devnet-accounts.json";

// Any valid addresses work as room names; each test uses its own room.
const POOLS = [
  ...fx.extraPdas.map((p) => p.address),
  ...fx.rounds.map((r) => r.address),
  fx.ticket.decoded.round,
  fx.ticket.decoded.owner,
  fx.ticket.address,
];
const OWNER = fx.pool.decoded.creator;
const TICKETS = [fx.ticket.address, ...fx.rounds.map((r) => r.address)];
const ns = env.VAULT_ROOM as unknown as DurableObjectNamespace<VaultRoom>;
const stubFor = (pool: string) => ns.get(ns.idFromName(pool));

// biome-ignore lint/suspicious/noExplicitAny: test messages are loose JSON
type Msg = any;

function round(id: number, patch: Partial<ChainRound> = {}): ChainRound {
  return {
    id: BigInt(id),
    prev: BigInt(id - 1),
    lockTs: Math.floor(Date.now() / 1000) + 600,
    endTs: Math.floor(Date.now() / 1000) + 1500,
    state: 0,
    hasResult: false,
    resultMask: 0,
    pickCounts: Array(32).fill(0),
    tickets: 0,
    stakes: 0n,
    pot: 0n,
    winners: 0,
    ...patch,
  };
}

/** In-memory chain the test edits; counts reads so tests can see when the room polls. */
function fakeChain(rounds: ChainRound[] = [round(7)]) {
  const chain = {
    carry: 70_000_000n,
    rounds,
    tickets: [] as ChainTicket[],
    reads: 0,
    fail: false,
    source: {
      async readVault(): Promise<ChainVault> {
        chain.reads += 1;
        if (chain.fail) throw new Error("rpc down");
        const last = chain.rounds[chain.rounds.length - 1] as ChainRound;
        return {
          pool: {
            stake: 5_000_000n,
            carry: chain.carry,
            nextRound: last.id + 1n,
            lastOpened: last.id,
            lastClosed: last.id - 1n,
          },
          rounds: new Map(chain.rounds.map((r) => [r.id.toString(), r])),
        };
      },
      async ticketsOfRound(): Promise<ChainTicket[]> {
        return chain.tickets;
      },
    } satisfies ChainSource,
  };
  return chain;
}

async function useChain(pool: string, chain: ReturnType<typeof fakeChain>) {
  await runInDurableObject(stubFor(pool), (room: VaultRoom) => {
    room.chain = chain.source;
  });
}

/** Makes the next alarm read chain now, then runs it. */
async function pollNow(pool: string) {
  await runInDurableObject(stubFor(pool), async (room: VaultRoom) => {
    (room as unknown as { s: { lastPollAt: number } }).s.lastPollAt = 0;
    await room.alarm();
  });
}

async function until(cond: () => boolean, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function connect(pool: string) {
  const res = await stubFor(pool).fetch("https://vault-room/live", {
    headers: { Upgrade: "websocket", "x-vault-pool": pool },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket as WebSocket;
  ws.accept();
  const msgs: Msg[] = [];
  let closed: number | null = null;
  ws.addEventListener("message", (e) => msgs.push(JSON.parse(e.data as string)));
  ws.addEventListener("close", (e) => {
    closed = e.code;
  });
  const client = {
    ws,
    msgs,
    closed: () => closed,
    events: () => msgs.filter((m) => ["ticket", "pot", "crowd", "round"].includes(m.t)),
    async hello(extra: Record<string, unknown> = {}) {
      const n = msgs.length;
      ws.send(JSON.stringify({ t: "hello", v: 1, ...extra }));
      await until(() => msgs.slice(n).some((m) => m.t === "snapshot" || m.t === "presence"));
      return msgs.slice(n);
    },
  };
  return client;
}

let n = 0;
function ev(pool: string, type: string, data: Record<string, unknown>, source = "chain") {
  n += 1;
  return {
    id: `sig${n}:0:${type}`,
    type,
    version: 1,
    occurredAt: new Date().toISOString(),
    source,
    data: { pool, ...data },
  };
}
const ticketEv = (pool: string, i: number, picks = 3, source = "chain") =>
  ev(pool, "TicketSubmitted", { roundId: "7", ticket: TICKETS[i], owner: OWNER, picks }, source);

describe("VaultRoom", () => {
  it("sends a snapshot on hello, read from chain the first time", async () => {
    const pool = POOLS[0] as string;
    const chain = fakeChain();
    await useChain(pool, chain);
    const a = await connect(pool);
    const [snap] = await a.hello();
    expect(snap.t).toBe("snapshot");
    expect(snap.vault.pool).toBe(pool);
    expect(snap.vault.carry).toBe("70000000");
    expect(snap.vault.stake).toBe("5000000");
    expect(snap.vault.rounds.map((r: Msg) => [r.roundId, r.status])).toEqual([["7", "open"]]);
    expect(typeof snap.serverTime).toBe("number");
    expect(chain.reads).toBe(1);
    a.ws.close();
  });

  it("gives two clients the same ordered events", async () => {
    const pool = POOLS[1] as string;
    await useChain(pool, fakeChain());
    const a = await connect(pool);
    const b = await connect(pool);
    const [snapA] = await a.hello();
    await b.hello();
    const pub = (e: unknown) => stubFor(pool).publish(pool, e);
    expect((await pub(ticketEv(pool, 0, 5))).messages).toBe(3); // ticket, crowd, pot
    await pub(ticketEv(pool, 1, 5));
    await pub(ev(pool, "PrizePoolUpdated", { carry: "80000000" }));
    await until(() => a.events().length === 7 && b.events().length === 7);
    expect(a.events()).toEqual(b.events());
    const seqs = a.events().map((m) => m.seq);
    expect(seqs).toEqual(seqs.map((_, i) => snapA.seq + 1 + i));
    const crowd = a.events().filter((m) => m.t === "crowd");
    expect(crowd.at(-1).tickets).toBe(2);
    expect(crowd.at(-1).pickCounts[5]).toBe(2);
    const pots = a.events().filter((m) => m.t === "pot");
    expect(pots.map((p) => [p.total, p.delta])).toEqual([
      ["75000000", "5000000"],
      ["80000000", "5000000"],
      ["90000000", "10000000"],
    ]);
    a.ws.close();
    b.ws.close();
  });

  it("replays missed events to a client that reconnects with lastSeq", async () => {
    const pool = POOLS[2] as string;
    await useChain(pool, fakeChain());
    const a = await connect(pool);
    const [snap] = await a.hello();
    a.ws.close();
    await stubFor(pool).publish(pool, ticketEv(pool, 0));
    await stubFor(pool).publish(pool, ev(pool, "PrizePoolUpdated", { carry: "1" }));
    const a2 = await connect(pool);
    const got = await a2.hello({ lastSeq: snap.seq, epoch: snap.epoch });
    expect(got.map((m) => m.t)).toEqual(["ticket", "crowd", "pot", "pot", "presence"]);
    expect(got.slice(0, 4).map((m) => m.seq)).toEqual([1, 2, 3, 4].map((i) => snap.seq + i));
    // Nothing missed: just presence, no snapshot.
    const a3 = await connect(pool);
    const none = await a3.hello({ lastSeq: snap.seq + 4, epoch: snap.epoch });
    expect(none.map((m) => m.t)).toEqual(["presence"]);
    a2.ws.close();
    a3.ws.close();
  });

  it("sends a fresh snapshot when the gap is larger than the ring, or the epoch differs", async () => {
    const pool = POOLS[3] as string;
    await useChain(pool, fakeChain());
    const a = await connect(pool);
    const [snap] = await a.hello();
    a.ws.close();
    for (let i = 0; i <= LIMITS.ringSize; i++) {
      await stubFor(pool).publish(pool, ev(pool, "PrizePoolUpdated", { carry: String(i + 1) }));
    }
    const a2 = await connect(pool);
    const [fresh] = await a2.hello({ lastSeq: snap.seq, epoch: snap.epoch });
    expect(fresh.t).toBe("snapshot");
    expect(fresh.seq).toBe(snap.seq + LIMITS.ringSize + 1);
    expect(fresh.vault.carry).toBe(String(LIMITS.ringSize + 1));
    const [other] = await a2.hello({ lastSeq: fresh.seq, epoch: "another" });
    expect(other.t).toBe("snapshot");
    a2.ws.close();
  });

  it("ignores malformed, unknown and oversized messages", async () => {
    const pool = POOLS[4] as string;
    await useChain(pool, fakeChain());
    const a = await connect(pool);
    a.ws.send("not json");
    a.ws.send('{"t":"subscribe","all":true}');
    a.ws.send('{"t":"hello","v":99}');
    a.ws.send(JSON.stringify({ t: "hello", v: 1, pad: "x".repeat(LIMITS.maxInboundBytes) }));
    a.ws.send(new Uint8Array([1, 2, 3]));
    const [snap] = await a.hello();
    expect(snap.t).toBe("snapshot");
    expect(a.msgs.filter((m) => m.t === "snapshot")).toHaveLength(1);
    expect(a.closed()).toBeNull();
    a.ws.close();
  });

  it("rejects invalid, duplicate and wrong-pool events", async () => {
    const pool = POOLS[9] as string;
    const stub = stubFor(pool);
    expect(await stub.publish(pool, { nope: 1 })).toMatchObject({
      ok: false,
      reason: "invalid event",
    });
    const e = ticketEv(pool, 2);
    expect((await stub.publish(pool, e)).ok).toBe(true);
    expect(await stub.publish(pool, e)).toMatchObject({
      ok: true,
      messages: 0,
      reason: "duplicate",
    });
    const other = ticketEv(POOLS[1] as string, 2);
    expect(await stub.publish(pool, other)).toMatchObject({ ok: false, reason: "wrong pool" });
  });

  it("shows a relayed ticket as pending, then counts it once when it confirms", async () => {
    const pool = POOLS[5] as string;
    const chain = fakeChain();
    await useChain(pool, chain);
    const a = await connect(pool);
    await a.hello();
    const stub = stubFor(pool);
    await stub.publish(pool, ticketEv(pool, 0, 9, "app"));
    await until(() => a.events().length === 1);
    expect(a.events()[0].ticket.status).toBe("pending");
    // Indexer confirms it; the chain poll then sees the same ticket and must not double count.
    await stub.publish(pool, ticketEv(pool, 0, 9, "chain"));
    await until(() => a.events().length === 4);
    expect(a.events()[1].ticket.status).toBe("confirmed");
    chain.rounds = [
      round(7, {
        tickets: 1,
        stakes: 5_000_000n,
        pickCounts: [...Array(9).fill(0), 1, ...Array(22).fill(0)],
      }),
    ];
    chain.tickets = [
      { ticket: TICKETS[0] as string, round: await roundPda(pool, 7n), owner: OWNER, picks: 9 },
    ];
    const reads = chain.reads;
    await pollNow(pool);
    expect(chain.reads).toBe(reads + 1);
    expect(a.events()).toHaveLength(4);
    a.ws.close();
  });

  it("picks up tickets from the chain poll when no indexer event came", async () => {
    const pool = POOLS[6] as string;
    const chain = fakeChain();
    await useChain(pool, chain);
    const a = await connect(pool);
    await a.hello();
    chain.rounds = [
      round(7, { tickets: 1, stakes: 5_000_000n, pickCounts: [0, 1, ...Array(30).fill(0)] }),
    ];
    chain.tickets = [
      { ticket: TICKETS[1] as string, round: await roundPda(pool, 7n), owner: OWNER, picks: 1 },
    ];
    await pollNow(pool);
    await until(() => a.events().length === 3);
    expect(a.events().map((m) => m.t)).toEqual(["ticket", "crowd", "pot"]);
    expect(a.events()[2].total).toBe("75000000");
    // A failing RPC is logged and retried later; the socket stays up.
    chain.fail = true;
    await pollNow(pool);
    expect(a.closed()).toBeNull();
    expect(
      await runInDurableObject(stubFor(pool), (_r, st) => st.storage.getAlarm()),
    ).not.toBeNull();
    a.ws.close();
  });

  it("stops the alarm when the room empties", async () => {
    const pool = POOLS[7] as string;
    const chain = fakeChain();
    await useChain(pool, chain);
    const stub = stubFor(pool);
    const a = await connect(pool);
    await a.hello();
    const alarmOf = () => runInDurableObject(stub, (_r, state) => state.storage.getAlarm());
    expect(await alarmOf()).not.toBeNull();
    a.ws.close(1000, "bye");
    await until(() => a.closed() !== null).catch(() => {});
    await new Promise((r) => setTimeout(r, 50));
    // Either the close handler already removed it, or the next run finds the room empty.
    await runDurableObjectAlarm(stub);
    expect(await alarmOf()).toBeNull();
    const reads = chain.reads;
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    expect(chain.reads).toBe(reads);
  });

  it("broadcasts presence, throttled, as watchers join and leave", async () => {
    const pool = POOLS[0] as string;
    await useChain(pool, fakeChain());
    const a = await connect(pool);
    await a.hello();
    const b = await connect(pool);
    await b.hello();
    const presence = () => a.msgs.filter((m) => m.t === "presence");
    const presenceDue = () =>
      runInDurableObject(stubFor(pool), async (room: VaultRoom) => {
        (room as unknown as { s: { lastPresenceAt: number } }).s.lastPresenceAt = 0;
        await room.alarm();
      });
    // Inside the throttle window nothing is sent; the alarm sends it.
    await presenceDue();
    await until(() => presence().at(-1)?.watchers === 2);
    b.ws.close();
    await new Promise((r) => setTimeout(r, 50));
    await presenceDue();
    await until(() => presence().at(-1)?.watchers === 1);
    // Presence never advances seq.
    expect(new Set(presence().map((m) => m.seq)).size).toBe(1);
    a.ws.close();
  });

  it("closes a socket that floods messages", async () => {
    const pool = POOLS[8] as string;
    await useChain(pool, fakeChain());
    const a = await connect(pool);
    // A ping with a space is not the auto-response text, so it reaches the handler.
    for (let i = 0; i <= LIMITS.inboundHardCap; i++) a.ws.send('{"t": "ping"}');
    await until(() => a.closed() !== null);
    expect(a.closed()).toBe(1008);
    expect(a.msgs.filter((m) => m.t === "pong").length).toBe(LIMITS.inboundPerWindow);
  });
});

describe("live routes", () => {
  const pool = deployment.cryptoPool.address;

  it("rejects unknown pools and plain GETs", async () => {
    const unknown = await exports.default.fetch(`http://x/api/v1/vaults/${OWNER}/live`, {
      headers: { Upgrade: "websocket" },
    });
    expect(unknown.status).toBe(404);
    const plain = await exports.default.fetch(`http://x/api/v1/vaults/${pool}/live`);
    expect(plain.status).toBe(400);
  });

  it("upgrades through the Worker and serves a snapshot for polling", async () => {
    await useChain(pool, fakeChain());
    const res = await exports.default.fetch(`http://x/api/v1/vaults/${pool}/live`, {
      headers: { Upgrade: "websocket" },
    });
    expect(res.status).toBe(101);
    res.webSocket?.accept();
    res.webSocket?.close();
    const snap = await exports.default.fetch(`http://x/api/v1/vaults/${pool}/snapshot`);
    expect(snap.status).toBe(200);
    const body = (await snap.json()) as Msg;
    expect(body.t).toBe("snapshot");
    expect(body.vault.pool).toBe(pool);
  });

  it("keeps the event intake off without a publish token", async () => {
    const res = await exports.default.fetch(`http://x/api/v1/vaults/${pool}/event`, {
      method: "POST",
      body: JSON.stringify(ticketEv(pool, 0)),
    });
    expect(res.status).toBe(404);
  });
});
