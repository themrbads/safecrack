import { env } from "cloudflare:workers";
import type { RawTx } from "../src/indexer/decode";
import accounts from "./fixtures/indexer-accounts.json";
import transactions from "./fixtures/indexer-transactions.json";

/** 35 real devnet transactions (trimmed): 3 pools, a settled round, a void round, a manual round. */
export const TXS = transactions as unknown as RawTx[];
/** The same rounds' and pools' accounts, read from devnet after those transactions. */
export const ACCOUNTS = accounts.accounts as Record<string, string>;

export const READ_MODEL_TABLES = [
  "pools",
  "rounds",
  "tickets",
  "price_snapshots",
  "chain_events",
  "indexed_txs",
  "indexer_cursor",
];

export async function resetDb(): Promise<void> {
  await env.DB.batch(READ_MODEL_TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
}

/** Every read-model row, sorted, so two databases can be compared with toEqual. */
export async function snapshot(): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const t of ["pools", "rounds", "tickets", "price_snapshots", "chain_events"]) {
    const rows = await env.DB.prepare(`SELECT * FROM ${t}`).all();
    out[t] = rows.results
      .map((r) => {
        const { locked_emitted: _l, ...rest } = r as Record<string, unknown>;
        return rest;
      })
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  return out;
}
