// Owned by workstream: indexer. The three Solana JSON-RPC calls the indexer needs, behind an
// interface so tests can serve recorded data. Calls are spaced out to stay under Helius free
// (10 requests per second); every call costs 1 Helius credit.
import type { RawTx } from "./decode";

export interface SignatureInfo {
  signature: string;
  slot: number;
  err: unknown;
  blockTime?: number | null;
}

export interface Rpc {
  /** Newest first, like `getSignaturesForAddress`. */
  getSignatures(
    address: string,
    opts: { before?: string; until?: string; limit: number },
  ): Promise<SignatureInfo[]>;
  getTransaction(signature: string): Promise<RawTx | null>;
  /** Base64 account data per address, null for accounts that don't exist. */
  getMultipleAccounts(addresses: string[]): Promise<(string | null)[]>;
}

export class RpcError extends Error {}

/** Rpc that serves accounts handed to it (e.g. read by scripts/reindex.mjs in Node). */
export function accountsRpc(accounts: Record<string, string | null>): Rpc {
  const unsupported = () => Promise.reject(new RpcError("not available"));
  return {
    getSignatures: unsupported,
    getTransaction: unsupported,
    getMultipleAccounts: async (addresses) => addresses.map((a) => accounts[a] ?? null),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function httpRpc(
  url: string,
  opts: { minIntervalMs?: number; fetch?: typeof fetch } = {},
): Rpc {
  const minInterval = opts.minIntervalMs ?? 110;
  const doFetch = opts.fetch ?? fetch;
  let last = 0;

  async function call<T>(method: string, params: unknown[]): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const wait = last + minInterval - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      let res: Response;
      try {
        res = await doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
      } catch (err) {
        throw new RpcError(`${method}: network error: ${String(err)}`);
      }
      if (res.status === 429 && attempt < 2) {
        await sleep(1000 * (attempt + 1));
        continue;
      }
      if (!res.ok) throw new RpcError(`${method}: HTTP ${res.status}`);
      const body = (await res.json()) as { result?: T; error?: { code: number; message: string } };
      if (body.error) throw new RpcError(`${method}: ${body.error.code} ${body.error.message}`);
      return body.result as T;
    }
  }

  return {
    getSignatures: (address, { before, until, limit }) =>
      call("getSignaturesForAddress", [address, { before, until, limit, commitment: "confirmed" }]),
    getTransaction: (signature) =>
      call("getTransaction", [
        signature,
        { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
      ]),
    async getMultipleAccounts(addresses) {
      const out: (string | null)[] = [];
      for (let i = 0; i < addresses.length; i += 100) {
        const res = await call<{ value: ({ data: [string, string] } | null)[] }>(
          "getMultipleAccounts",
          [addresses.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }],
        );
        out.push(...res.value.map((v) => (v ? v.data[0] : null)));
      }
      return out;
    },
  };
}
