import { env } from "cloudflare:workers";
import type { RawTx } from "../src/indexer/decode";
import { accountsRpc, type Rpc, RpcError, type SignatureInfo } from "../src/indexer/rpc";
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
  "indexer_missing",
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

export const sigOf = (t: RawTx) => t.transaction.signatures[0] as string;

/**
 * An RPC that serves recorded transactions, newest first like getSignaturesForAddress.
 * `down`: every call fails like an outage. `failOnCall`: that getTransaction call (1-based)
 * fails once. `hidden`: signatures getTransaction answers null for.
 */
export function fakeRpc(txs: RawTx[], accounts: Record<string, string | null> = ACCOUNTS) {
  const state = {
    txs: [...txs].sort((a, b) => b.slot - a.slot),
    down: false,
    failOnCall: 0,
    hidden: new Set<string>(),
    getTransactionCalls: 0,
    accountsSlot: null as number | null,
  };
  const rpc: Rpc = {
    async getSignatures(_address, { before, until, limit }) {
      if (state.down) throw new RpcError("getSignaturesForAddress: HTTP 503");
      let list = state.txs;
      if (before) list = list.slice(list.findIndex((t) => sigOf(t) === before) + 1);
      if (until) {
        const i = list.findIndex((t) => sigOf(t) === until);
        if (i >= 0) list = list.slice(0, i);
      }
      return list.slice(0, limit).map(
        (t): SignatureInfo => ({
          signature: sigOf(t),
          slot: t.slot,
          err: t.meta?.err ?? null,
          blockTime: t.blockTime ?? null,
        }),
      );
    },
    async getTransaction(signature) {
      if (state.down) throw new RpcError("getTransaction: HTTP 503");
      state.getTransactionCalls++;
      if (state.getTransactionCalls === state.failOnCall) {
        throw new RpcError("getTransaction: network error");
      }
      if (state.hidden.has(signature)) return null;
      return state.txs.find((t) => sigOf(t) === signature) ?? null;
    },
    async getMultipleAccounts(addresses) {
      const read = await accountsRpc(accounts).getMultipleAccounts(addresses);
      return { ...read, slot: state.accountsSlot };
    },
  };
  return { rpc, state };
}
