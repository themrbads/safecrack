// Stats rollup over the indexer's read model, using the 35 recorded devnet transactions:
// hand-counted wallets, run twice = same rows, rebuild = incremental, late tickets, pending
// vaults, a crash half-way, two writers, and a read-model reset.
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { applyTransactions } from "../src/indexer/apply";
import { decodeTransaction } from "../src/indexer/decode";
import type { RawTx } from "../src/indexer/decode";
import { drain, rebuildStats, rollupStep, STATS_TABLES } from "../src/profiles/rollup";
import { resetDb, TXS } from "./indexer-helpers";

const NOW = 1_800_000_000;
const SETTLED = "21CiKurG34GoN1KtRw6wYweTeUMX8n4NRY3StCLszNTA"; // result mask 0b11100
// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
type Json = any;

const apply = (txs: RawTx[]) =>
  applyTransactions(
    env.DB,
    txs.map((t) => decodeTransaction(t)),
    "backfill",
  );

async function resetAll() {
  await resetDb();
  await env.DB.batch(STATS_TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
}

/** Every stats row, sorted, without write times, so two runs can be compared with toEqual. */
async function statsSnapshot() {
  const out: Record<string, unknown[]> = {};
  for (const t of ["stats_tickets", "player_stats", "player_stats_daily"]) {
    const rows = (await env.DB.prepare(`SELECT * FROM ${t}`).all()).results.map((r) => {
      const {
        created_at: _c,
        updated_at: _u,
        version: _v,
        summary,
        ...rest
      } = r as Record<string, unknown>;
      // summary embeds updatedAt; compare it without that.
      if (typeof summary === "string") {
        const { updatedAt: _t, ...s } = JSON.parse(summary);
        rest.summary = s;
      }
      return rest;
    });
    out[t] = rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  return out;
}

const statsOf = (wallet: string) =>
  env.DB.prepare("SELECT * FROM player_stats WHERE wallet = ?").bind(wallet).first<Json>();

beforeEach(resetAll);

describe("backfilled stats equal a hand count", () => {
  it("matches three devnet wallets counted by hand from /players/:wallet/tickets", async () => {
    await apply(TXS);
    await drain(env.DB, NOW);

    // Hand count. Result 0b11100: legs 2, 3, 4 resolved YES; legs 0, 1 NO.
    // Legs: 0 SOL up, 1 BTC up, 2 SOL beats BTC (pair), 3 SOL moves, 4 BTC moves.
    const cases = [
      {
        // picks 0b10101 = YES on 0, 2, 4: leg 0 wrong, 1 right, 2 right, 3 wrong, 4 right.
        wallet: "8vAsEStQmbaaNGyZipGjbhvbfYjarX9ZjK81ruUYtWTh",
        picks: [21],
        expect: {
          tickets: 1,
          voided: 0,
          vaults: 1,
          calls: 5,
          correct: 3,
          sol: [0, 2],
          btc: [2, 2],
        },
        streak: [1, 1],
      },
      {
        // picks 0b01001 = YES on 0, 3: leg 0 wrong, 1 right, 2 wrong, 3 right, 4 wrong.
        wallet: "3SRDqfkz8WodNBxKL1bByRYckziP54jcBcGCRGaLnQjR",
        picks: [9],
        expect: {
          tickets: 1,
          voided: 0,
          vaults: 1,
          calls: 5,
          correct: 2,
          sol: [1, 2],
          btc: [1, 2],
        },
        streak: [0, 0],
      },
      {
        // Two tickets in a voided vault: refunded, counted apart, never in accuracy.
        wallet: "4J5m1wbPdM8NpFVGNjgRi3LPg6S6ko49c2sPiNHn6nvZ",
        picks: null,
        expect: {
          tickets: 0,
          voided: 2,
          vaults: 0,
          calls: 0,
          correct: 0,
          sol: [0, 0],
          btc: [0, 0],
        },
        streak: [0, 0],
      },
    ];
    for (const c of cases) {
      const res = await exports.default.fetch(
        `http://x/api/v1/players/${c.wallet}/tickets?limit=100`,
      );
      const items = ((await res.json()) as Json).items as Json[];
      if (c.picks) {
        expect(items.map((i) => i.picks)).toEqual(c.picks);
        expect(items.every((i) => i.round === SETTLED)).toBe(true);
      } else {
        expect(items.map((i) => i.outcome)).toEqual(["refunded", "refunded"]);
      }
      const s = await statsOf(c.wallet);
      expect({
        tickets: s.tickets,
        voided: s.voided,
        vaults: s.vaults,
        calls: s.calls,
        correct: s.correct,
        sol: [s.sol_correct, s.sol_calls],
        btc: [s.btc_correct, s.btc_calls],
      }).toEqual(c.expect);
      expect([s.current_streak, s.best_streak]).toEqual(c.streak);
    }
    const summary = JSON.parse(
      (await statsOf("8vAsEStQmbaaNGyZipGjbhvbfYjarX9ZjK81ruUYtWTh")).summary,
    );
    expect(summary.accuracy.overall).toEqual({ correct: 3, total: 5, pct: 60 });
    expect(summary.accuracy.byAsset.pair).toEqual({ correct: 1, total: 1, pct: 100 });
    expect(summary.tendencies.yes).toEqual({ correct: 2, total: 3, pct: 67 });
    expect(summary.consistency).toBeNull(); // under 20 tickets
  });
});

describe("idempotency", () => {
  it("running the rollup twice gives the same rows", async () => {
    await apply(TXS);
    await drain(env.DB, NOW);
    const once = await statsSnapshot();
    const again = await rollupStep(env.DB, { now: NOW, catchUp: true });
    expect(again.facts).toBe(0);
    expect(await statsSnapshot()).toEqual(once);
    // Even replaying the whole change feed from the start counts nothing twice.
    await env.DB.prepare("DELETE FROM stats_cursor").run();
    await drain(env.DB, NOW);
    expect(await statsSnapshot()).toEqual(once);
  });

  it("rebuild equals incremental, fed a few transactions at a time", async () => {
    for (let i = 0; i < TXS.length; i += 3) {
      await apply(TXS.slice(i, i + 3));
      await rollupStep(env.DB, { now: NOW, catchUp: i % 2 === 0 });
    }
    await drain(env.DB, NOW);
    const incremental = await statsSnapshot();
    expect(incremental.stats_tickets).toHaveLength(10);
    await rebuildStats(env.DB, NOW);
    expect(await statsSnapshot()).toEqual(incremental);
  });

  it("a ticket that arrives after its vault settled is counted (backfill order)", async () => {
    const late = TXS.find((t) => {
      const ix = decodeTransaction(t).ixs.find((x) => x.name === "enter");
      return ix?.accounts.round === SETTLED;
    }) as RawTx;
    await apply(TXS.filter((t) => t !== late));
    await drain(env.DB, NOW);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM stats_tickets").first("n")).toBe(9);
    await apply([late]);
    await drain(env.DB, NOW);
    const incremental = await statsSnapshot();
    expect(incremental.stats_tickets).toHaveLength(10);
    await rebuildStats(env.DB, NOW);
    expect(await statsSnapshot()).toEqual(incremental);
  });
});

describe("failure paths", () => {
  it("a run that dies half-way resumes from its cursor and counts nothing twice", async () => {
    await apply(TXS);
    await expect(
      rollupStep(env.DB, {
        now: NOW,
        walletsPerBatch: 2,
        beforeBatch: (i) => {
          if (i === 2) throw new Error("worker killed");
        },
      }),
    ).rejects.toThrow("worker killed");
    // Batches 0 and 1 landed (4 wallets), the cursor did not move.
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM player_stats").first("n")).toBe(4);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM stats_cursor").first("n")).toBe(0);
    await drain(env.DB, NOW);
    const resumed = await statsSnapshot();
    await rebuildStats(env.DB, NOW);
    expect(await statsSnapshot()).toEqual(resumed);
  });

  it("a second writer that touched the same wallet aborts the whole batch", async () => {
    await apply(TXS);
    await expect(
      rollupStep(env.DB, {
        now: NOW,
        beforeBatch: async () => {
          // Someone else wrote the wallet between our read and our write.
          await env.DB.prepare(
            `INSERT INTO player_stats (wallet, vaults, tickets, voided, calls, correct, perfect,
               sol_calls, sol_correct, btc_calls, btc_correct, yes_calls, no_calls, current_streak,
               best_streak, payout, totals, summary, version, created_at, updated_at)
             VALUES ('3SRDqfkz8WodNBxKL1bByRYckziP54jcBcGCRGaLnQjR', 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,'{}','{}',7,0,0)`,
          ).run();
        },
      }),
    ).rejects.toThrow();
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM stats_tickets").first("n")).toBe(0);
  });

  it("vaults whose pool isn't indexed yet wait as pending, then count", async () => {
    const poolTx = TXS.filter((t) =>
      decodeTransaction(t).ixs.some((x) => x.name === "create_pool"),
    );
    expect(poolTx.length).toBeGreaterThan(0);
    await apply(TXS);
    const saved = (await env.DB.prepare("SELECT * FROM pools").all()).results;
    await env.DB.prepare("DELETE FROM pools").run();
    const first = await rollupStep(env.DB, { now: NOW });
    expect(first.facts).toBe(0);
    expect(first.pending).toBeGreaterThan(0);
    // The pools come back (as when the backfill reaches them); the catch-up pass counts the vaults.
    for (const p of saved) {
      const cols = Object.keys(p);
      await env.DB.prepare(
        `INSERT INTO pools (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`,
      )
        .bind(...Object.values(p))
        .run();
    }
    const second = await rollupStep(env.DB, { now: NOW, catchUp: true });
    expect(second.facts).toBe(10);
    expect(second.pending).toBe(0);
  });

  it("rebuilds stats when the read model was reset underneath it", async () => {
    await apply(TXS);
    await drain(env.DB, NOW);
    const before = await statsSnapshot();
    await resetDb(); // indexer read model wiped (rowids restart), stats tables untouched
    await apply(TXS.slice(0, 20));
    const r = await rollupStep(env.DB, { now: NOW });
    expect(r.reset).toBe(true);
    await apply(TXS.slice(20));
    await drain(env.DB, NOW);
    expect(await statsSnapshot()).toEqual(before);
  });
});
