// Review follow-ups (PR #13): D1 write cost, a signature the RPC can't return, a cron that
// dies half-way, request caps, reconcile never moving backwards, event attribution.
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { applyTransactions } from "../src/indexer/apply";
import { type DecodedTx, decodeTransaction, type RawTx } from "../src/indexer/decode";
import { PROGRAM_ID } from "../src/indexer/idl-coder";
import { reconcile } from "../src/indexer/reconcile";
import { accountsRpc } from "../src/indexer/rpc";
import {
  eventsOf,
  MISSING_MIN_AGE_SECS,
  readCursor,
  retryMissing,
  syncStep,
} from "../src/indexer/sync";
import { lockDueRounds } from "../src/indexer/publish";
import { CRON_D1_LIMIT, CronBudget, CronBudgetExceeded } from "../src/lib/cron-budget";
import { WEBHOOK_MAX_TXS } from "../src/routes/chain";
import { ACCOUNTS, fakeRpc, resetDb, sigOf, snapshot, TXS } from "./indexer-helpers";

const BASE = "http://example.com/api/v1";
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  exports.default.fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const ADMIN = { authorization: "Bearer test-admin-secret" };
const HELIUS = { authorization: "test-webhook-secret" };

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
type Json = any;

const bySlot = [...TXS].sort((a, b) => a.slot - b.slot);
const decoded = bySlot.map((t) => decodeTransaction(t));
const deps = (rpc: ReturnType<typeof fakeRpc>["rpc"]) => ({
  db: env.DB,
  rpc,
  programId: PROGRAM_ID,
});
const SETTLED = Object.keys(ACCOUNTS).find((a) => a.startsWith("21CiKurG")) as string;
const count = (sql: string) => env.DB.prepare(sql).first<number>("n");

/** A D1Database that adds up `meta.rows_written` of everything run through it. */
function countingDb(db: D1Database) {
  // `log` names the statements that wrote, so a failing bound says which one grew.
  const stats = { written: 0, log: [] as string[] };
  const sqlOf = new WeakMap<object, string>();
  const add = (r: { meta?: { rows_written?: number } }, sql = "") => {
    const n = r.meta?.rows_written ?? 0;
    if (n) stats.log.push(`${n} ${sql.replace(/\s+/g, " ").slice(0, 70)}`);
    stats.written += n;
  };
  const inner = new WeakMap<object, D1PreparedStatement>();
  const wrap = (s: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const w = {
      bind: (...a: unknown[]) => wrap(s.bind(...a), sql),
      all: async () => {
        const r = await s.all();
        add(r, sql);
        return r;
      },
      run: async () => {
        const r = await s.run();
        add(r, sql);
        return r;
      },
      first: async (col?: string) => {
        const r = await s.all<Record<string, unknown>>();
        add(r, sql);
        const row = r.results[0] ?? null;
        return row && col ? row[col] : row;
      },
    } as unknown as D1PreparedStatement;
    inner.set(w, s);
    sqlOf.set(w, sql);
    return w;
  };
  const proxy = {
    prepare: (sql: string) => wrap(db.prepare(sql), sql),
    batch: async (stmts: D1PreparedStatement[]) => {
      const rs = await db.batch(stmts.map((x) => inner.get(x) ?? x));
      for (const [i, r] of rs.entries()) add(r, sqlOf.get(stmts[i] as object));
      return rs;
    },
  } as unknown as D1Database;
  return { db: proxy, stats };
}

/** A copy of a decoded transaction with its own signature and slot. */
function copyTx(tx: DecodedTx, n: number, patch: (ix: DecodedTx["ixs"][number]) => void) {
  const c = structuredClone(tx);
  c.signature = `${tx.signature.slice(0, 40)}${String(n).padStart(8, "0")}`;
  c.slot = tx.slot + n;
  for (const ix of c.ixs) patch(ix);
  return c;
}
const fakeKey = (tag: string, n: number) => `${tag}${String(n).padStart(43 - tag.length, "z")}`;

beforeEach(resetDb);

describe("D1 write cost", () => {
  it("stays linear for a 100-ticket round: enter, settle and claim each write a few rows", async () => {
    const round = decoded.filter((t) => t.ixs.some((ix) => ix.accounts.round === SETTLED));
    const setup = decoded.filter((t) =>
      ["create_pool", "open_round"].includes(t.ixs[0]?.name ?? ""),
    );
    const enter = round.find((t) => t.ixs[0]?.name === "enter") as DecodedTx;
    const settle = round.find((t) => t.ixs[0]?.name === "settle") as DecodedTx;
    const claim = round.find((t) => t.ixs[0]?.name === "claim") as DecodedTx;
    await applyTransactions(env.DB, setup, "backfill");

    const { db, stats } = countingDb(env.DB);
    const perEnter: number[] = [];
    for (let i = 0; i < 100; i++) {
      const before = stats.written;
      const tx = copyTx(enter, 1 + i, (ix) => {
        ix.accounts.ticket = fakeKey("T", i);
        ix.args.picks = i % 32;
      });
      await applyTransactions(db, [tx], "webhook");
      perEnter.push(stats.written - before);
    }
    expect(await count(`SELECT tickets AS n FROM rounds WHERE address = '${SETTLED}'`)).toBe(100);
    // The 100th ticket costs what the first did: nothing rewrites the earlier tickets.
    expect(perEnter[99]).toBeLessThanOrEqual((perEnter[0] as number) + 1);
    const enters = stats.written;

    await applyTransactions(db, [copyTx(settle, 500, () => {})], "webhook");
    const settleCost = stats.written - enters;

    for (let i = 0; i < 100; i++) {
      const tx = copyTx(claim, 1000 + i, (ix) => {
        ix.accounts.ticket = fakeKey("T", i);
      });
      await applyTransactions(db, [tx], "webhook");
    }
    const claims = stats.written - enters - settleCost;
    console.log(`rows written: enters ${enters}, settle ${settleCost}, claims ${claims}`);
    // Before the fix: ~5,050 outcome rewrites for the enters alone (1 + 2 + ... + 100).
    // 15 rows an enter today: tickets (table + 6 indexes, two of them for partner and analytics
    // time scans), chain_events (5), indexed_txs (2), rounds (1). D1 counts index writes, and
    // 100k free writes a day still covers ~6,600 tickets a day. A new index must raise this on purpose.
    expect(enters).toBeLessThanOrEqual(100 * 15);
    expect(settleCost).toBeLessThan(100 + 30); // one outcome per ticket + the round
    expect(claims).toBeLessThan(100 * 15);
  });

  it("re-deriving an unchanged round writes nothing", async () => {
    await applyTransactions(env.DB, decoded, "backfill");
    const { db, stats } = countingDb(env.DB);
    const { deriveRounds, derivePools } = await import("../src/indexer/apply");
    const rounds = (
      await env.DB.prepare("SELECT address FROM rounds").all<{ address: string }>()
    ).results.map((r) => r.address);
    const pools = (
      await env.DB.prepare("SELECT address FROM pools").all<{ address: string }>()
    ).results.map((r) => r.address);
    await deriveRounds(db, rounds, { rounds, tickets: [] });
    await derivePools(db, pools);
    expect(stats.written).toBe(0);
    // A reconcile pass over rounds that already match writes no round rows either: the only
    // write is its saved report (an upsert, which D1 counts as 2).
    await reconcile(db, accountsRpc(ACCOUNTS), { all: true });
    expect(stats.log).toEqual([expect.stringMatching(/^2 INSERT INTO indexer_cursor/)]);
  });
});

describe("the cron keeps going", () => {
  it("resumes after dying half-way through a batch, keeping what it applied", async () => {
    await applyTransactions(env.DB, decoded, "backfill");
    const { chain_events: _e, ...direct } = await snapshot();
    await resetDb();

    const { rpc, state } = fakeRpc(TXS);
    state.failOnCall = 5; // the 5th getTransaction fails like a dropped connection
    await syncStep(deps(rpc), { maxTx: 10 }).catch(() => {});
    const after = await count("SELECT COUNT(*) n FROM indexed_txs");
    expect(after).toBe(4); // the newest + 3 before the failure were kept
    expect((await readCursor(env.DB)).backfillBefore).not.toBeNull();
    while (!(await syncStep(deps(rpc), { maxTx: 10 })).backfill.done) {}
    const { chain_events: _e2, ...synced } = await snapshot();
    expect(synced).toEqual(direct);
  });

  it("returns live events already applied before the shared fetch budget runs out", async () => {
    const { rpc, state } = fakeRpc(bySlot.slice(0, 20));
    while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}
    state.txs = [...bySlot].reverse();
    const getTransaction = rpc.getTransaction;
    let remaining = 2;
    const capped = {
      ...rpc,
      async getTransaction(...args: Parameters<typeof getTransaction>) {
        if (remaining-- === 0) throw new CronBudgetExceeded();
        return getTransaction(...args);
      },
    };
    const first = await syncStep(deps(capped), { maxTx: 10 });
    expect(first.deferred).toBe(true);
    expect(first.forward.applied).toBe(2);
    expect(first.newEvents.length).toBeGreaterThan(0);
    expect(await count("SELECT COUNT(*) n FROM indexer_missing")).toBe(0);
    expect((await readCursor(env.DB)).head).toBe(sigOf(bySlot[21] as RawTx));
    const next = await syncStep(deps(rpc), { maxTx: 40 });
    expect(next.forward.applied).toBe(bySlot.length - 22);
  });

  it("does not apply a forward page when its D1 writes and cursor cannot finish together", async () => {
    const { rpc, state } = fakeRpc(bySlot.slice(0, 20));
    while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}
    state.txs = [...bySlot].reverse();
    const baseline = await snapshot();
    const before = await readCursor(env.DB);
    const budget = new CronBudget();
    const db = budget.d1.bind(env.DB, 2);
    while (budget.d1.remaining > 8) await db.prepare("SELECT 1").run();
    await expect(
      syncStep(
        {
          ...deps(rpc),
          db,
          ensureD1: (calls) => budget.d1.require(calls, 2),
        },
        { maxTx: 2 },
      ),
    ).rejects.toBeInstanceOf(CronBudgetExceeded);
    expect(await snapshot()).toEqual(baseline);
    expect(await readCursor(env.DB)).toEqual(before);

    const next = await syncStep(deps(rpc), { maxTx: 2 });
    expect(next.forward.applied).toBe(2);
    expect(next.newEvents.length).toBeGreaterThan(0);
    expect((await readCursor(env.DB)).head).toBe(sigOf(bySlot[21] as RawTx));
  });

  it("returns committed forward events when the backfill page cannot start", async () => {
    const { rpc, state } = fakeRpc(bySlot.slice(0, 20));
    await syncStep(deps(rpc), { maxTx: 1 });
    const before = await readCursor(env.DB);
    expect(before.backfillDone).toBe(false);
    state.txs = bySlot.slice(0, 22).reverse();
    let backfill = false;
    const watched = {
      ...rpc,
      getSignatures: (...args: Parameters<typeof rpc.getSignatures>) => {
        if (args[1].commitment === "finalized" && args[1].before) backfill = true;
        return rpc.getSignatures(...args);
      },
    };
    const result = await syncStep(
      {
        ...deps(watched),
        ensureD1: () => {
          if (backfill) throw new CronBudgetExceeded("D1");
        },
      },
      { maxTx: 3 },
    );
    expect(result.deferred).toBe(true);
    expect(result.forward.applied).toBe(2);
    expect(result.newEvents.length).toBeGreaterThan(0);
    expect(await readCursor(env.DB)).toMatchObject({
      head: sigOf(bySlot[21] as RawTx),
      backfillBefore: before.backfillBefore,
      backfillDone: false,
    });
  });

  it("waits for a signature it can't fetch, then skips it, and a retry applies it later", async () => {
    const { rpc, state } = fakeRpc(bySlot.slice(0, 20));
    while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}
    state.txs = [...bySlot].reverse();
    const stuck = bySlot[22] as RawTx;
    state.hidden.add(sigOf(stuck));
    const blockTime = stuck.blockTime as number;

    // Fresh: the step stops at the missing one and waits (the cursor sits just before it).
    for (let i = 0; i < 3; i++) await syncStep(deps(rpc), { maxTx: 40, now: blockTime + 10 });
    expect((await readCursor(env.DB)).head).toBe(sigOf(bySlot[21] as RawTx));
    const row = await env.DB.prepare("SELECT attempts, skipped FROM indexer_missing").first();
    expect(row).toEqual({ attempts: 3, skipped: 0 });

    // Old enough and tried enough: skipped, and the step carries on to the newest.
    await syncStep(deps(rpc), { maxTx: 40, now: blockTime + MISSING_MIN_AGE_SECS + 1 });
    expect((await readCursor(env.DB)).head).toBe(sigOf(bySlot[34] as RawTx));
    expect(await count("SELECT COUNT(*) n FROM indexer_missing WHERE skipped = 1")).toBe(1);
    expect(await count("SELECT COUNT(*) n FROM indexed_txs")).toBe(34);

    // Once the RPC can serve it, the reconcile tick's retry applies it.
    state.hidden.clear();
    const r = await retryMissing(deps(rpc));
    expect(r).toMatchObject({ retried: 1, applied: 1 });
    expect(await count("SELECT COUNT(*) n FROM indexer_missing")).toBe(0);
    expect(await count("SELECT COUNT(*) n FROM indexed_txs")).toBe(35);
  });

  it("hands back the events already applied when the RPC fails part-way", async () => {
    const { rpc, state } = fakeRpc(bySlot.slice(0, 20));
    while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}
    state.txs = [...bySlot].reverse();
    state.getTransactionCalls = 0;
    state.failOnCall = 4;
    const err = await syncStep(deps(rpc), { maxTx: 40 }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    expect(eventsOf(err).length).toBeGreaterThan(0);
    expect((await readCursor(env.DB)).head).toBe(sigOf(bySlot[22] as RawTx));
  });

  it("does not count a deferred apply as a missing-signature attempt", async () => {
    const { rpc, state } = fakeRpc(bySlot.slice(0, 20));
    while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}
    state.txs = [...bySlot].reverse();
    const stuck = bySlot[22] as RawTx;
    state.hidden.add(sigOf(stuck));
    const deferred = () => {
      throw new CronBudgetExceeded("D1");
    };
    for (let i = 0; i < 5; i++) {
      await expect(
        syncStep({ ...deps(rpc), ensureD1: deferred }, { maxTx: 40, now: Number.MAX_SAFE_INTEGER }),
      ).rejects.toBeInstanceOf(CronBudgetExceeded);
    }
    expect(await count("SELECT COUNT(*) n FROM indexer_missing")).toBe(0);
    expect((await readCursor(env.DB)).head).toBe(sigOf(bySlot[19] as RawTx));

    // Skipped once it is old enough and tried enough; the deferral did not use those tries.
    await syncStep(deps(rpc), { maxTx: 40, now: (stuck.blockTime as number) + 10 });
    expect(await env.DB.prepare("SELECT attempts FROM indexer_missing").first("attempts")).toBe(1);
  });

  it("retryMissing leaves the attempts alone when its apply is deferred", async () => {
    const { rpc, state } = fakeRpc(bySlot.slice(0, 20));
    while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}
    state.txs = [...bySlot].reverse();
    const stuck = bySlot[22] as RawTx;
    state.hidden.add(sigOf(stuck));
    const blockTime = stuck.blockTime as number;
    for (let i = 0; i < 3; i++) await syncStep(deps(rpc), { maxTx: 40, now: blockTime + 10 });
    await syncStep(deps(rpc), { maxTx: 40, now: blockTime + MISSING_MIN_AGE_SECS + 1 });
    const attempts = () => env.DB.prepare("SELECT attempts FROM indexer_missing").first("attempts");
    expect(await attempts()).toBe(4);

    const r = await retryMissing({
      ...deps(rpc),
      ensureD1: () => {
        throw new CronBudgetExceeded("D1");
      },
    });
    expect(r).toMatchObject({ retried: 0, deferred: true });
    expect(await attempts()).toBe(4);
    await retryMissing(deps(rpc)); // still hidden: now it counts
    expect(await attempts()).toBe(5);
  });

  it("still returns the events when clearing recovered signatures fails", async () => {
    const { rpc, state } = fakeRpc(bySlot.slice(0, 20));
    while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}
    state.txs = [...bySlot].reverse();
    const stuck = bySlot[22] as RawTx;
    state.hidden.add(sigOf(stuck));
    await syncStep(deps(rpc), { maxTx: 40, now: (stuck.blockTime as number) + 10 });
    expect(await count("SELECT COUNT(*) n FROM indexer_missing")).toBe(1);

    state.hidden.clear();
    // Every other statement works; the DELETE of recovered rows fails like a transient D1 error.
    class Tagged {
      constructor(
        readonly inner: D1PreparedStatement,
        readonly sql: string,
      ) {}
      bind = (...a: unknown[]) => new Tagged(this.inner.bind(...a), this.sql);
      all = () => this.inner.all();
      first = (column?: string) => (column ? this.inner.first(column) : this.inner.first());
      run = () => this.inner.run();
      raw = () => this.inner.raw();
    }
    const flaky = {
      prepare: (sql: string) => new Tagged(env.DB.prepare(sql), sql),
      batch: async (stmts: Tagged[]) => {
        if (stmts.some((st) => st.sql.startsWith("DELETE FROM indexer_missing"))) {
          throw new Error("D1 hiccup");
        }
        return env.DB.batch(stmts.map((st) => st.inner));
      },
    } as unknown as D1Database;
    const step = await syncStep({ ...deps(rpc), db: flaky }, { maxTx: 40 });
    expect(step.forward.applied).toBe(bySlot.length - 22); // two went in before the stuck one
    expect(step.newEvents.length).toBeGreaterThan(0);
    expect((await readCursor(env.DB)).head).toBe(sigOf(bySlot[34] as RawTx));
    expect(await count("SELECT COUNT(*) n FROM indexed_txs")).toBe(35);
  });

  it("records failed transactions (ok = 0) without fetching them, like the webhook", async () => {
    const failed = structuredClone(bySlot[5] as RawTx);
    failed.transaction.signatures = [`${sigOf(failed).slice(0, 80)}FAILED`];
    failed.slot += 1;
    (failed.meta as { err: unknown }).err = { InstructionError: [1, { Custom: 6000 }] };
    const { rpc, state } = fakeRpc([...TXS, failed]);
    while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}
    expect(
      await count(`SELECT ok AS n FROM indexed_txs WHERE signature = '${sigOf(failed)}'`),
    ).toBe(0);
    expect(state.getTransactionCalls).toBe(TXS.length);

    await resetDb();
    await post("/internal/helius", [failed], HELIUS);
    expect(
      await count(`SELECT ok AS n FROM indexed_txs WHERE signature = '${sigOf(failed)}'`),
    ).toBe(0);
  });
});

describe("request caps", () => {
  it("applies at most WEBHOOK_MAX_TXS per delivery and lets Helius's retry finish the rest", async () => {
    const batch = TXS.slice(0, WEBHOOK_MAX_TXS + 5);
    const first = await post("/internal/helius", batch, HELIUS);
    expect(first.status).toBe(503);
    expect(await first.json()).toMatchObject({ applied: WEBHOOK_MAX_TXS, remaining: 5 });
    const retry = await post("/internal/helius", batch, HELIUS);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({
      applied: 5,
      skipped: WEBHOOK_MAX_TXS,
      remaining: 0,
    });
    const again = (await (await post("/internal/helius", batch, HELIUS)).json()) as Json;
    expect(again).toMatchObject({ applied: 0, remaining: 0 }); // duplicate delivery: no-op
  });

  it("refuses oversized bodies before reading them", async () => {
    const big = JSON.stringify({ txs: [], pad: "x".repeat(2_100_000) });
    const res = await exports.default.fetch(`${BASE}/internal/indexer/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json", ...ADMIN },
      body: big,
    });
    expect(res.status).toBe(413);
    // Other API routes keep platform-core's 16 KB limit.
    const other = await exports.default.fetch(`${BASE}/health`, { method: "POST", body: big });
    expect(other.status).not.toBe(200);
  });

  it("only moves the cursor to a transaction it holds, and never marks the backfill done by default", async () => {
    const head = sigOf(TXS[3] as RawTx);
    expect((await post("/internal/indexer/cursor", { head }, ADMIN)).status).toBe(400);
    await applyTransactions(env.DB, decoded, "backfill");
    const res = (await (await post("/internal/indexer/cursor", { head }, ADMIN)).json()) as Json;
    expect(res.cursor).toEqual({ head, backfillBefore: head, backfillDone: false });
  });
});

describe("reconcile never moves backwards", () => {
  it("keeps a settled round settled when the account read is older", async () => {
    await applyTransactions(env.DB, decoded, "backfill");
    const before = await env.DB.prepare("SELECT * FROM rounds WHERE address = ?")
      .bind(SETTLED)
      .first();
    // The same account as it looked before settle: state byte (offset 72) back to open.
    const bytes = Uint8Array.from(atob(ACCOUNTS[SETTLED] as string), (c) => c.charCodeAt(0));
    bytes[72] = 0;
    const stale = btoa(String.fromCharCode(...bytes));
    const report = await reconcile(env.DB, accountsRpc({ ...ACCOUNTS, [SETTLED]: stale }), {
      all: true,
    });
    expect(report.drift).toContainEqual({
      kind: "stale_account",
      address: SETTLED,
      d1: 1,
      chain: 0,
    });
    const after = await env.DB.prepare("SELECT * FROM rounds WHERE address = ?")
      .bind(SETTLED)
      .first();
    expect(after).toEqual(before);
  });

  it("fills closed_slot from the read when it repairs a round whose settle it never saw", async () => {
    await applyTransactions(env.DB, decoded, "backfill");
    await env.DB.prepare(
      "UPDATE rounds SET state = 0, closed_sig = NULL, closed_slot = NULL WHERE address = ?",
    )
      .bind(SETTLED)
      .run();
    const { rpc, state } = fakeRpc(TXS);
    state.accountsSlot = 600_000_000;
    await reconcile(env.DB, rpc);
    const row = await env.DB.prepare("SELECT state, closed_slot FROM rounds WHERE address = ?")
      .bind(SETTLED)
      .first();
    expect(row).toEqual({ state: 1, closed_slot: 600_000_000 });
    // Its tickets' outcomes were recomputed with the state change.
    expect(
      await count(`SELECT COUNT(*) n FROM tickets WHERE round = '${SETTLED}' AND outcome IS NULL`),
    ).toBe(0);
  });
});

describe("verify from Node", () => {
  it("uses the slot the script read the accounts at to fill closed_slot", async () => {
    await applyTransactions(env.DB, decoded, "backfill");
    await env.DB.prepare("UPDATE rounds SET state = 0, closed_slot = NULL WHERE address = ?")
      .bind(SETTLED)
      .run();
    const accounts = { [SETTLED]: ACCOUNTS[SETTLED] as string };
    const res = await post("/internal/indexer/verify", { accounts, slot: 600_000_123 }, ADMIN);
    expect(res.status).toBe(200);
    const row = await env.DB.prepare("SELECT state, closed_slot FROM rounds WHERE address = ?")
      .bind(SETTLED)
      .first();
    expect(row).toEqual({ state: 1, closed_slot: 600_000_123 });
  });
});

describe("logs and events", () => {
  it("flags a round for reconcile when its log was truncated, even before the round is known", async () => {
    const settle = structuredClone(
      bySlot.find((t) => decodeTransaction(t).ixs[0]?.name === "settle") as RawTx,
    );
    const meta = settle.meta as { logMessages: string[] };
    meta.logMessages = [...meta.logMessages.slice(0, 3), "Log truncated"];
    const tx = decodeTransaction(settle);
    expect(tx.logsComplete).toBe(false);
    await applyTransactions(env.DB, [tx], "webhook");
    const round = tx.ixs[0]?.accounts.round as string;
    const row = await env.DB.prepare(
      "SELECT round_id, state, needs_refresh FROM rounds WHERE address = ?",
    )
      .bind(round)
      .first();
    expect(row).toEqual({ round_id: null, state: 1, needs_refresh: 1 });
    // Placeholder rows don't show up as vaults; reconcile fills them from the account.
    await applyTransactions(env.DB, decoded, "backfill");
    await reconcile(env.DB, accountsRpc(ACCOUNTS));
    const fixed = await env.DB.prepare(
      "SELECT round_id, needs_refresh FROM rounds WHERE address = ?",
    )
      .bind(round)
      .first<{ round_id: number; needs_refresh: number }>();
    expect(fixed?.needs_refresh).toBe(0);
    expect(fixed?.round_id).not.toBeNull();
  });

  it("gives each Safecrack call inside one CPI group its own events and event ids", async () => {
    const enters = bySlot.filter((t) => decodeTransaction(t).ixs[0]?.name === "enter");
    const a = structuredClone(enters[0] as RawTx);
    const b = enters[1] as RawTx;
    const dataLine = (t: RawTx) =>
      (t.meta?.logMessages ?? []).find((l) => l.startsWith("Program data: ")) as string;
    const keys = a.transaction.message.accountKeys as string[];
    const ix = a.transaction.message.instructions.find(
      (i) => keys[i.programIdIndex] === PROGRAM_ID,
    );
    const router = "Router1111111111111111111111111111111111111";
    keys.push(router);
    a.transaction.message.instructions = [
      { programIdIndex: keys.length - 1, accounts: [], data: "" },
    ];
    (a.meta as { innerInstructions: unknown }).innerInstructions = [
      { index: 0, instructions: [ix, ix] },
    ];
    (a.meta as { logMessages: string[] }).logMessages = [
      `Program ${router} invoke [1]`,
      `Program ${PROGRAM_ID} invoke [2]`,
      dataLine(a),
      `Program ${PROGRAM_ID} success`,
      `Program ${PROGRAM_ID} invoke [2]`,
      dataLine(b),
      `Program ${PROGRAM_ID} success`,
      `Program ${router} success`,
    ];
    const tx = decodeTransaction(a);
    expect(tx.ixs.map((i) => [i.ixIndex, i.call, i.inner])).toEqual([
      [0, 0, true],
      [0, 1, true],
    ]);
    const ticketOf = (i: number) => tx.ixs[i]?.events[0]?.data.ticket;
    expect(ticketOf(0)).toBe(decodeTransaction(enters[0] as RawTx).ixs[0]?.events[0]?.data.ticket);
    expect(ticketOf(1)).toBe(decodeTransaction(b).ixs[0]?.events[0]?.data.ticket);

    await applyTransactions(env.DB, decoded.slice(0, 3), "backfill"); // pools + open_round
    const r = await applyTransactions(env.DB, [tx], "webhook");
    expect(r.newEvents.map((e) => e.id)).toEqual([
      `${tx.signature}:0:TicketConfirmed`,
      `${tx.signature}:0.1:TicketConfirmed`,
    ]);
  });
});

describe("the shared D1 budget", () => {
  const LOCK_RESERVE = 2;
  const used = (budget: CronBudget) => CRON_D1_LIMIT - budget.d1.remaining;
  const metered = (rpc: ReturnType<typeof fakeRpc>["rpc"], budget: CronBudget) => ({
    db: budget.d1.bind(env.DB, LOCK_RESERVE),
    rpc,
    programId: PROGRAM_ID,
    ensureD1: (calls: number) => budget.d1.require(calls, LOCK_RESERVE),
  });

  /** What the last ensureD1 promised against what the step then really spent. */
  async function promised(
    rpc: ReturnType<typeof fakeRpc>["rpc"],
    opts: Parameters<typeof syncStep>[1],
  ) {
    const budget = new CronBudget();
    const asked: { calls: number; at: number }[] = [];
    const base = metered(rpc, budget);
    await syncStep(
      {
        ...base,
        ensureD1: (calls) => {
          asked.push({ calls, at: used(budget) });
          base.ensureD1(calls);
        },
      },
      opts,
    );
    const last = asked[asked.length - 1] as { calls: number; at: number };
    return { estimate: last.calls, spent: used(budget) - last.at };
  }

  it("never promises less than a forward page, a backfill page or a recovery really spends", async () => {
    const { rpc, state } = fakeRpc(bySlot.slice(0, 20));
    // Backfill page: the first step reads the newest signature, then walks one page back.
    const backfill = await promised(rpc, { maxTx: 10 });
    expect(backfill.spent).toBeGreaterThan(0);
    expect(backfill.estimate).toBeGreaterThanOrEqual(backfill.spent);
    while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}

    // Forward page of ten new transactions.
    state.txs = [...bySlot].reverse();
    const forward = await promised(rpc, { maxTx: 10, backfill: false });
    expect(forward.spent).toBeGreaterThan(0);
    expect(forward.estimate).toBeGreaterThanOrEqual(forward.spent);

    // A page with a signature the RPC can't return (skip record) and a recovered one (cleanup).
    const stuck = bySlot[32] as RawTx;
    state.hidden.add(sigOf(stuck));
    await syncStep(deps(rpc), { maxTx: 40, now: (stuck.blockTime as number) + 10 });
    state.hidden.clear();
    const recovery = await promised(rpc, { maxTx: 10 });
    expect(recovery.estimate).toBeGreaterThanOrEqual(recovery.spent);
  });

  it("a lock plus a full indexer step stays within the 50 calls, whatever was spent before", async () => {
    const now = 1_800_000_000;
    for (let before = 0; before <= CRON_D1_LIMIT - LOCK_RESERVE; before += 4) {
      await resetDb();
      const { rpc, state } = fakeRpc(bySlot.slice(0, 20));
      while (!(await syncStep(deps(rpc), { maxTx: 40 })).backfill.done) {}
      state.txs = [...bySlot].reverse();
      await env.DB.prepare(
        "INSERT INTO rounds (address, pool, round_id, state, lock_ts) VALUES (?, 'budget-pool', 35, 0, ?)",
      )
        .bind(`budget-lock-${before}`, now)
        .run();

      const budget = new CronBudget();
      const burner = budget.d1.bind(env.DB);
      while (used(budget) < before) await burner.prepare("SELECT 1").run();
      try {
        await syncStep(metered(rpc, budget), { maxTx: 10 });
      } catch (err) {
        expect(err).toBeInstanceOf(CronBudgetExceeded); // deferred, never half-applied
      }
      const locked = await lockDueRounds(budget.d1.bind(env.DB), now);
      expect(locked.map((e) => e.id)).toEqual([`budget-lock-${before}:lock:VaultLocked`]);
      expect(used(budget)).toBeLessThanOrEqual(CRON_D1_LIMIT);
    }
  });
});
