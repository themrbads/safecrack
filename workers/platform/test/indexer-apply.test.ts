import { env } from "cloudflare:workers";
import { safecrackEventSchema } from "@safecrack/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { applyTransactions } from "../src/indexer/apply";
import { decodeTransaction, type RawTx } from "../src/indexer/decode";
import { decodeAccount } from "../src/indexer/idl-coder";
import { ACCOUNTS, resetDb, snapshot, TXS } from "./indexer-helpers";

const SETTLED = "21CiKurG";
const VOID = "J2RMSXU7";
const decodeAll = (txs: RawTx[]) => txs.map((t) => decodeTransaction(t));
const roundAddr = (prefix: string) =>
  Object.keys(ACCOUNTS).find((a) => a.startsWith(prefix)) as string;

function shuffled<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

beforeEach(resetDb);

describe("decode (recorded devnet transactions)", () => {
  it("decodes every instruction and attributes events to it", () => {
    const counts: Record<string, number> = {};
    for (const tx of decodeAll(TXS)) {
      expect(tx.ok).toBe(true);
      expect(tx.logsComplete).toBe(true);
      for (const ix of tx.ixs) counts[ix.name] = (counts[ix.name] ?? 0) + 1;
    }
    expect(counts).toEqual({
      create_pool: 3,
      open_round: 3,
      enter: 10,
      record_price: 5,
      resolve_manual: 1,
      settle: 2,
      void_round: 1,
      claim: 10,
    });
    const enter = decodeAll(TXS)
      .flatMap((t) => t.ixs)
      .find((ix) => ix.name === "enter");
    expect(enter?.events[0]?.name).toBe("TicketEntered");
    expect(enter?.events[0]?.data.picks).toBe(enter?.args.picks);
    expect(enter?.events[0]?.data.owner).toBe(enter?.accounts.owner);
  });

  it("works from instruction data alone when there are no logs", () => {
    const tx = structuredClone(TXS.find((t) => decodeTransaction(t).ixs[0]?.name === "claim"));
    if (!tx?.meta) throw new Error("fixture missing");
    tx.meta.logMessages = null;
    const d = decodeTransaction(tx);
    expect(d.logsComplete).toBe(false);
    expect(d.ixs[0]?.name).toBe("claim");
    expect(d.ixs[0]?.events).toEqual([]);
  });
});

describe("apply", () => {
  it("builds pools, rounds, tickets and prices that match the live accounts", async () => {
    const res = await applyTransactions(env.DB, decodeAll(TXS), "backfill");
    expect(res.applied).toBe(TXS.length);

    const counts = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM pools) p, (SELECT COUNT(*) FROM rounds) r,
              (SELECT COUNT(*) FROM tickets) t, (SELECT COUNT(*) FROM price_snapshots) s`,
    ).first();
    expect(counts).toEqual({ p: 3, r: 3, t: 10, s: 5 });

    // Rebuild equals live: every round row agrees with the Round account on devnet.
    for (const [address, data] of Object.entries(ACCOUNTS)) {
      const acct = decodeAccount(data);
      if (acct?.name !== "Round") continue;
      const a = acct.data as Record<string, never>;
      const row = await env.DB.prepare(
        "SELECT *, tickets * (SELECT stake FROM pools WHERE address = rounds.pool) AS stakes FROM rounds WHERE address = ?",
      )
        .bind(address)
        .first<Record<string, number | string>>();
      expect(row, address).toBeTruthy();
      expect(row?.state).toBe(a.state);
      expect(row?.round_id).toBe(Number(a.id));
      expect(row?.lock_ts).toBe(Number(a.lock_ts));
      expect(row?.end_ts).toBe(Number(a.end_ts));
      expect(row?.tickets).toBe(a.tickets);
      expect(row?.stakes).toBe(Number(a.stakes));
      expect(JSON.parse(row?.pick_counts as string)).toEqual(a.pick_counts);
      if (a.state === 1) {
        expect(row?.result_mask).toBe(a.result_mask);
        expect(row?.pot).toBe(Number(a.pot));
        expect(row?.paid_score).toBe(a.paid_score);
        expect(row?.winners).toBe(a.winners);
        expect(row?.share).toBe(Number(a.share));
      }
      const prices = await env.DB.prepare(
        "SELECT phase, feed, price, expo, publish_ts FROM price_snapshots WHERE round = ?",
      )
        .bind(address)
        .all<{ phase: number; feed: number; price: string; expo: number; publish_ts: number }>();
      for (const p of prices.results) {
        const points = (p.phase === 0 ? a.start : a.end) as unknown as Record<string, bigint>[];
        const point = points[p.feed] as Record<string, bigint>;
        expect(p.price).toBe(String(point.price));
        expect(p.publish_ts).toBe(Number(point.publish_ts));
      }
    }

    const outcomes = await env.DB.prepare(
      `SELECT r.address AS round, t.outcome, COUNT(*) AS n, SUM(t.payout_owner) AS paid
       FROM tickets t JOIN rounds r ON r.address = t.round GROUP BY r.address, t.outcome`,
    ).all();
    expect(outcomes.results).toEqual(
      expect.arrayContaining([
        { round: roundAddr(SETTLED), outcome: "lost", n: 5, paid: 0 },
        { round: roundAddr(VOID), outcome: "refunded", n: 5, paid: 25_000_000 },
      ]),
    );
  });

  it("every emitted event is a valid shared envelope with a deterministic id", async () => {
    const res = await applyTransactions(env.DB, decodeAll(TXS), "poll");
    expect(res.newEvents.length).toBeGreaterThan(0);
    for (const ev of res.newEvents) {
      expect(safecrackEventSchema.safeParse(ev).success, JSON.stringify(ev)).toBe(true);
      expect(ev.id).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}:\d+:[A-Za-z]+$/);
    }
    const types = new Set(res.newEvents.map((e) => e.type));
    for (const t of [
      "VaultCreated",
      "VaultOpened",
      "TicketConfirmed",
      "PriceSnapshotRecorded",
      "VaultSettled",
      "VaultVoided",
      "PrizeClaimed",
      "PrizePoolUpdated",
    ]) {
      expect(types.has(t as never), t).toBe(true);
    }
  });

  it("duplicate delivery is a no-op", async () => {
    await applyTransactions(env.DB, decodeAll(TXS), "webhook");
    const before = await snapshot();
    const again = await applyTransactions(env.DB, decodeAll(TXS), "poll");
    expect(again.applied).toBe(0);
    expect(again.newEvents).toEqual([]);
    // Even when the dedupe table is bypassed, the upserts themselves change nothing.
    const forced = await applyTransactions(env.DB, decodeAll(TXS), "poll", { force: true });
    expect(forced.newEvents).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });

  it("out-of-order delivery gives the same read model, and never a wrong event", async () => {
    await applyTransactions(env.DB, decodeAll(TXS), "backfill");
    const { chain_events: inOrderEvents, ...inOrder } = await snapshot();
    const byId = new Map(inOrderEvents?.map((e) => [(e as { id: string }).id, e]));

    const orders = [[...TXS].reverse(), ...[1, 7, 42].map((seed) => shuffled(TXS, seed))];
    for (const order of orders) {
      await resetDb();
      // One transaction at a time, e.g. newest first as a backward backfill sees them.
      for (const tx of order) await applyTransactions(env.DB, [decodeTransaction(tx)], "webhook");
      const { chain_events: events, ...tables } = await snapshot();
      expect(tables).toEqual(inOrder);
      for (const e of events ?? []) expect(e).toEqual(byId.get((e as { id: string }).id));
    }
  });

  it("without event logs, tickets and payouts still come from instruction data", async () => {
    await applyTransactions(env.DB, decodeAll(TXS), "backfill");
    const withLogs = await env.DB.prepare(
      "SELECT address, round, owner, picks, poster, payout_owner, payout_poster, outcome FROM tickets ORDER BY address",
    ).all();

    await resetDb();
    const noLogs = TXS.map((t) => {
      const c = structuredClone(t);
      if (c.meta) c.meta.logMessages = null;
      return c;
    });
    // Settles without events leave the result to reconcile; keep them, drop only claim/enter logs.
    const mixed = noLogs.map((t, i) => {
      const name = decodeTransaction(t).ixs[0]?.name;
      return name === "enter" || name === "claim" ? t : (TXS[i] as RawTx);
    });
    await applyTransactions(env.DB, decodeAll(mixed), "backfill");
    const fromIx = await env.DB.prepare(
      "SELECT address, round, owner, picks, poster, payout_owner, payout_poster, outcome FROM tickets ORDER BY address",
    ).all();
    expect(fromIx.results).toEqual(withLogs.results);
  });

  it("a failed transaction is recorded but changes nothing", async () => {
    const tx = structuredClone(TXS.find((t) => decodeTransaction(t).ixs[0]?.name === "enter"));
    if (!tx?.meta) throw new Error("fixture missing");
    tx.meta.err = { InstructionError: [0, { Custom: 6001 }] };
    const res = await applyTransactions(env.DB, [decodeTransaction(tx)], "poll");
    expect(res.newEvents).toEqual([]);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM tickets").first("n")).toBe(0);
    expect(await env.DB.prepare("SELECT ok FROM indexed_txs").first("ok")).toBe(0);
  });
});
