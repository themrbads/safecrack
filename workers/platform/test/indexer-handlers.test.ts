import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { applyTransactions } from "../src/indexer/apply";
import { decodeTransaction } from "../src/indexer/decode";
import { type ChainHandlerModule, MODULES, runChainHandlers } from "../src/indexer/handlers";
import { resetDb, TXS } from "./indexer-helpers";

beforeEach(resetDb);

const txs = () => TXS.map((t) => decodeTransaction(t));

describe("indexer handler registry", () => {
  it("calls a registered handler once per matching instruction, with its args and accounts", async () => {
    const seen: { sig: string; pool: string | undefined }[] = [];
    const mod: ChainHandlerModule = {
      create_pool: ({ tx, ix }) => void seen.push({ sig: tx.signature, pool: ix.accounts.pool }),
    };
    MODULES.push(mod);
    try {
      await applyTransactions(env.DB, txs(), "backfill");
    } finally {
      MODULES.splice(MODULES.indexOf(mod), 1);
    }
    expect(seen).toHaveLength(3);
    expect(seen.every((s) => s.pool)).toBe(true);
  });

  it("writes through the shared batch and stays idempotent when the same transactions replay", async () => {
    await env.DB.exec(
      "CREATE TABLE IF NOT EXISTS handler_probe (pool TEXT PRIMARY KEY, n INTEGER)",
    );
    await env.DB.exec("DELETE FROM handler_probe");
    const mod: ChainHandlerModule = {
      create_pool: ({ ix, writer }) =>
        writer.add(
          "INSERT INTO handler_probe (pool, n) VALUES (?, 1) ON CONFLICT(pool) DO NOTHING",
          [ix.accounts.pool],
        ),
    };
    MODULES.push(mod);
    try {
      await applyTransactions(env.DB, txs(), "backfill");
      await applyTransactions(env.DB, txs(), "backfill", { force: true });
    } finally {
      MODULES.splice(MODULES.indexOf(mod), 1);
    }
    const rows = await env.DB.prepare("SELECT n FROM handler_probe").all<{ n: number }>();
    expect(rows.results).toEqual([{ n: 1 }, { n: 1 }, { n: 1 }]);
  });

  it("drops a throwing handler's statements and still indexes the core rows", async () => {
    const mod: ChainHandlerModule = {
      create_pool: ({ writer }) => {
        writer.add("INSERT INTO handler_probe_missing (x) VALUES (1)", []);
        throw new Error("boom");
      },
    };
    MODULES.push(mod);
    try {
      const res = await applyTransactions(env.DB, txs(), "backfill");
      expect(res.applied).toBe(TXS.length);
    } finally {
      MODULES.splice(MODULES.indexOf(mod), 1);
    }
    const pools = await env.DB.prepare("SELECT COUNT(*) AS n FROM pools").first<{ n: number }>();
    expect(pools?.n).toBe(3);
  });

  it("keeps the core rows when a handler's SQL fails at batch time (missing table), and the other statements still run", async () => {
    await env.DB.exec(
      "CREATE TABLE IF NOT EXISTS handler_probe (pool TEXT PRIMARY KEY, n INTEGER)",
    );
    await env.DB.exec("DELETE FROM handler_probe");
    const mod: ChainHandlerModule = {
      create_pool: ({ ix, writer }) => {
        writer.add("INSERT INTO feature_table_that_is_not_migrated (x) VALUES (?)", [1]);
        writer.add(
          "INSERT INTO handler_probe (pool, n) VALUES (?, 1) ON CONFLICT(pool) DO NOTHING",
          [ix.accounts.pool],
        );
      },
    };
    MODULES.push(mod);
    try {
      const res = await applyTransactions(env.DB, txs(), "backfill");
      expect(res.applied).toBe(TXS.length);
    } finally {
      MODULES.splice(MODULES.indexOf(mod), 1);
    }
    const pools = await env.DB.prepare("SELECT COUNT(*) AS n FROM pools").first<{ n: number }>();
    expect(pools?.n).toBe(3);
    const done = await env.DB.prepare("SELECT COUNT(*) AS n FROM indexed_txs").first<{
      n: number;
    }>();
    expect(done?.n).toBe(TXS.length);
    const probe = await env.DB.prepare("SELECT COUNT(*) AS n FROM handler_probe").first<{
      n: number;
    }>();
    expect(probe?.n).toBe(3);
  });

  it("ignores instructions no module handles and an empty registry", () => {
    const [first] = txs();
    const ix = first?.ixs[0];
    if (!first || !ix) throw new Error("fixture");
    const added: unknown[] = [];
    runChainHandlers({ tx: first, ix, writer: { add: (...a) => void added.push(a) } }, []);
    expect(added).toEqual([]);
  });
});
