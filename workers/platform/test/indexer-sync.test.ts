import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { applyTransactions } from "../src/indexer/apply";
import { decodeTransaction, type RawTx } from "../src/indexer/decode";
import { PROGRAM_ID } from "../src/indexer/idl-coder";
import { handleQueue, lockDueRounds, publish } from "../src/indexer/publish";
import { consumers } from "../src/indexer/publish";
import { reconcile } from "../src/indexer/reconcile";
import { accountsRpc, type Rpc, RpcError, type SignatureInfo } from "../src/indexer/rpc";
import { readCursor, syncStep } from "../src/indexer/sync";
import type { VaultRoom } from "../src/realtime/vault-room";
import { ACCOUNTS, resetDb, snapshot, TXS } from "./indexer-helpers";
import deployment from "../../../deployments/devnet.json";

const rooms = env.VAULT_ROOM as unknown as DurableObjectNamespace<VaultRoom>;

/** An RPC that serves the recorded fixtures, newest first, like getSignaturesForAddress. */
function fakeRpc(txs: RawTx[]) {
  const state = {
    txs: [...txs].sort((a, b) => b.slot - a.slot),
    down: false,
    getTransactionCalls: 0,
  };
  const sig = (t: RawTx) => t.transaction.signatures[0] as string;
  const rpc: Rpc = {
    async getSignatures(_address, { before, until, limit }) {
      if (state.down) throw new RpcError("getSignaturesForAddress: HTTP 503");
      let list = state.txs;
      if (before) list = list.slice(list.findIndex((t) => sig(t) === before) + 1);
      if (until) {
        const i = list.findIndex((t) => sig(t) === until);
        if (i >= 0) list = list.slice(0, i);
      }
      return list
        .slice(0, limit)
        .map((t): SignatureInfo => ({ signature: sig(t), slot: t.slot, err: t.meta?.err ?? null }));
    },
    async getTransaction(signature) {
      if (state.down) throw new RpcError("getTransaction: HTTP 503");
      state.getTransactionCalls++;
      return state.txs.find((t) => sig(t) === signature) ?? null;
    },
    getMultipleAccounts: accountsRpc(ACCOUNTS).getMultipleAccounts,
  };
  return { rpc, state };
}

const bySlot = [...TXS].sort((a, b) => a.slot - b.slot);
const deps = (rpc: Rpc) => ({ db: env.DB, rpc, programId: PROGRAM_ID });

beforeEach(resetDb);

describe("sync step", () => {
  it("backfills the whole history in bounded steps and equals a direct apply", async () => {
    await applyTransactions(
      env.DB,
      TXS.map((t) => decodeTransaction(t)),
      "backfill",
    );
    const { chain_events: _e, ...direct } = await snapshot();
    await resetDb();

    const { rpc } = fakeRpc(TXS);
    let steps = 0;
    for (;;) {
      const r = await syncStep(deps(rpc), { maxTx: 7 });
      steps++;
      expect(r.newEvents).toEqual([]); // history is never published
      if (r.backfill.done) break;
      expect(steps).toBeLessThan(20);
    }
    expect(steps).toBe(Math.ceil(TXS.length / 7) + (TXS.length % 7 === 0 ? 1 : 0));
    const { chain_events: _e2, ...synced } = await snapshot();
    expect(synced).toEqual(direct);
  });

  it("picks up new transactions going forward, oldest first, and publishes their events", async () => {
    const { rpc, state } = fakeRpc(bySlot.slice(0, 30));
    while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}
    const head = (await readCursor(env.DB)).head;
    expect(head).toBe(bySlot[29]?.transaction.signatures[0]);

    state.txs = [...bySlot].reverse(); // five newer transactions land on chain
    const r = await syncStep(deps(rpc), { maxTx: 3 });
    expect(r.forward).toEqual({ pending: 5, applied: 3 });
    expect(r.newEvents.length).toBeGreaterThan(0);
    const r2 = await syncStep(deps(rpc), { maxTx: 3 });
    expect(r2.forward).toEqual({ pending: 2, applied: 2 });
    expect((await readCursor(env.DB)).head).toBe(bySlot[34]?.transaction.signatures[0]);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM indexed_txs").first("n")).toBe(35);
  });

  it("an RPC outage leaves the cursor alone and the next step catches up", async () => {
    const { rpc, state } = fakeRpc(TXS);
    await syncStep(deps(rpc), { maxTx: 10 });
    const before = await readCursor(env.DB);
    state.down = true;
    await expect(syncStep(deps(rpc), { maxTx: 10 })).rejects.toThrow(RpcError);
    expect(await readCursor(env.DB)).toEqual(before);
    state.down = false;
    while (!(await syncStep(deps(rpc), { maxTx: 10 })).backfill.done) {}
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM indexed_txs").first("n")).toBe(TXS.length);
  });

  it("does not refetch transactions the webhook already delivered", async () => {
    const { rpc, state } = fakeRpc(bySlot.slice(0, 30));
    while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}
    const newer = bySlot.slice(30);
    await applyTransactions(
      env.DB,
      newer.map((t) => decodeTransaction(t)),
      "webhook",
    );
    state.txs = [...bySlot].reverse();
    state.getTransactionCalls = 0;
    const r = await syncStep(deps(rpc), { maxTx: 10 });
    expect(r.forward.applied).toBe(0);
    expect(state.getTransactionCalls).toBe(0);
    expect((await readCursor(env.DB)).head).toBe(bySlot[34]?.transaction.signatures[0]);
  });

  it("an empty program history finishes immediately", async () => {
    const { rpc } = fakeRpc([]);
    const r = await syncStep(deps(rpc));
    expect(r.backfill.done).toBe(true);
  });
});

describe("reconcile", () => {
  it("finds no round drift after a full apply, and repairs a round D1 got wrong", async () => {
    await applyTransactions(
      env.DB,
      TXS.map((t) => decodeTransaction(t)),
      "backfill",
    );
    const clean = await reconcile(env.DB, accountsRpc(ACCOUNTS), { all: true });
    expect(clean.checkedRounds).toBe(3);
    expect(clean.drift.filter((d) => d.kind.startsWith("round_"))).toEqual([]);
    expect(clean.chain).toEqual({ tickets: 10, settled: 2, void: 1 });

    const settled = Object.keys(ACCOUNTS).find((a) => a.startsWith("21CiKurG")) as string;
    await env.DB.prepare("UPDATE rounds SET state = 0, result_mask = NULL WHERE address = ?")
      .bind(settled)
      .run();
    const report = await reconcile(env.DB, accountsRpc(ACCOUNTS));
    expect(report.drift).toContainEqual({ kind: "round_state", address: settled, d1: 0, chain: 1 });
    const row = await env.DB.prepare("SELECT state, result_mask FROM rounds WHERE address = ?")
      .bind(settled)
      .first();
    expect(row).toEqual({ state: 1, result_mask: 28 });
  });

  it("fills a round from its account when its transactions had no event logs", async () => {
    const noLogs = TXS.map((t) => {
      const c = structuredClone(t);
      const name = decodeTransaction(c).ixs[0]?.name;
      if (c.meta && (name === "settle" || name === "record_price")) c.meta.logMessages = null;
      return c;
    });
    await applyTransactions(
      env.DB,
      noLogs.map((t) => decodeTransaction(t)),
      "backfill",
    );
    const settled = Object.keys(ACCOUNTS).find((a) => a.startsWith("21CiKurG")) as string;
    const before = await env.DB.prepare("SELECT needs_refresh, pot FROM rounds WHERE address = ?")
      .bind(settled)
      .first();
    expect(before).toEqual({ needs_refresh: 1, pot: null });
    await reconcile(env.DB, accountsRpc(ACCOUNTS));
    const after = await env.DB.prepare(
      "SELECT needs_refresh, pot, result_mask FROM rounds WHERE address = ?",
    )
      .bind(settled)
      .first();
    expect(after).toEqual({ needs_refresh: 0, pot: 45_000_000, result_mask: 28 });
    expect(
      await env.DB.prepare("SELECT COUNT(*) n FROM price_snapshots WHERE round = ?")
        .bind(settled)
        .first("n"),
    ).toBe(4);
  });
});

describe("VaultLocked and the events queue", () => {
  it("emits VaultLocked once when a round's lock time passes", async () => {
    const now = 1_800_000_000;
    await env.DB.prepare(
      "INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts) VALUES ('R1111111111111111111111111111111', 'P1111111111111111111111111111111', 9, ?, ?)",
    )
      .bind(now - 5, now + 895)
      .run();
    const first = await lockDueRounds(env.DB, now);
    expect(first.map((e) => [e.type, e.id])).toEqual([
      ["VaultLocked", "R1111111111111111111111111111111:lock:VaultLocked"],
    ]);
    expect(await lockDueRounds(env.DB, now + 60)).toEqual([]);
  });

  it("validates queued events, acks good batches and retries failed consumers", async () => {
    const seen: string[] = [];
    let fail = false;
    consumers.push(async (events) => {
      if (fail) throw new Error("consumer down");
      seen.push(...events.map((e) => e.id));
    });
    try {
      const good = {
        id: "sig:0:VaultLocked",
        type: "VaultLocked",
        version: 1,
        occurredAt: "2026-12-04T00:00:00.000Z",
        source: "chain",
        data: { pool: "P1111111111111111111111111111111", roundId: "1" },
      };
      const acks: string[] = [];
      const msg = (id: string, body: unknown) => ({
        id,
        body,
        attempts: 1,
        timestamp: new Date(),
        ack: () => acks.push(`ack:${id}`),
        retry: () => acks.push(`retry:${id}`),
      });
      const batch = (m: ReturnType<typeof msg>[]) =>
        ({ messages: m, queue: "q", ackAll() {}, retryAll() {} }) as unknown as MessageBatch<{
          events: unknown[];
        }>;

      await handleQueue(batch([msg("m1", { events: [good, { id: "junk" }] })]), env);
      expect(seen).toEqual(["sig:0:VaultLocked"]);
      fail = true;
      await handleQueue(batch([msg("m2", { events: [good] })]), env);
      expect(acks).toEqual(["ack:m1", "retry:m2"]);
    } finally {
      consumers.pop();
    }
  });
});

describe("VaultRoom delivery (realtime's merged room)", () => {
  it("sends a live pool's new events to its room once, and skips pools without a room", async () => {
    const r = await applyTransactions(
      env.DB,
      TXS.map((t) => decodeTransaction(t)),
      "webhook",
    );
    const poolOf = (e: { data: unknown }) => (e.data as { pool?: string }).pool;
    const live = r.newEvents.filter((e) => poolOf(e) === deployment.cryptoPool.address);
    const other = r.newEvents.filter((e) => poolOf(e) !== deployment.cryptoPool.address);
    expect(live.length).toBeGreaterThan(0);
    expect(other.length).toBeGreaterThan(0);

    await publish(env, r.newEvents);
    await publish(env, r.newEvents); // a second delivery is deduped by the room
    const seen = (pool: string) =>
      runInDurableObject(rooms.get(rooms.idFromName(pool)), (_room, state) =>
        state.storage.sql
          .exec("SELECT id FROM seen")
          .toArray()
          .map((x) => x.id),
      );
    expect((await seen(deployment.cryptoPool.address)).sort()).toEqual(
      live.map((e) => e.id).sort(),
    );
    // A pool with no live room (an old devnet test pool) is never sent anything.
    const stale = other.map(poolOf).find((p) => p && p !== deployment.sportsPool.address);
    if (stale) expect(await seen(stale)).toEqual([]);
  });
});
