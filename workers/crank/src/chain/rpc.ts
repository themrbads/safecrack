// ChainPort over JSON-RPC with endpoint failover (ADR 0022). Reads use `confirmed` commitment, like the old crank.
import { RpcPool, type RpcPoolOptions } from "@safecrack/shared/rpc-failover";
import { getBase58Decoder, getBase64Encoder } from "@solana/kit";
import type { Blockhash, ChainPort, RawAccount, SignatureState } from "./ports";
import { PROGRAM } from "./instructions";

const TICKET_DISCRIMINATOR = [41, 228, 24, 165, 78, 90, 235, 200];
/** `getMultipleAccounts` takes at most 100 keys. */
const MAX_KEYS = 100;

interface AccountValue {
  data: [string, string];
  lamports: number;
}

export class RpcChain implements ChainPort {
  readonly pool: RpcPool;
  constructor(urls: readonly string[], opts: RpcPoolOptions = {}) {
    this.pool = new RpcPool(urls, opts);
  }

  async accounts(keys: readonly string[]) {
    const items: (RawAccount | null)[] = [];
    let slot = 0;
    for (let i = 0; i < keys.length; i += MAX_KEYS) {
      const { value } = await this.pool.call<{
        context: { slot: number };
        value: (AccountValue | null)[];
      }>("getMultipleAccounts", [
        keys.slice(i, i + MAX_KEYS),
        { encoding: "base64", commitment: "confirmed" },
      ]);
      slot = Math.max(slot, value.context.slot);
      for (const v of value.value)
        items.push(
          v
            ? { data: new Uint8Array(getBase64Encoder().encode(v.data[0])), lamports: v.lamports }
            : null,
        );
    }
    return { slot, items };
  }

  async ticketAddresses(round: string): Promise<string[]> {
    const { value } = await this.pool.call<{ pubkey: string }[]>("getProgramAccounts", [
      PROGRAM,
      {
        encoding: "base64",
        commitment: "confirmed",
        dataSlice: { offset: 0, length: 0 },
        filters: [
          {
            memcmp: {
              offset: 0,
              bytes: getBase58Decoder().decode(Uint8Array.from(TICKET_DISCRIMINATOR)),
              encoding: "base58",
            },
          },
          { memcmp: { offset: 8, bytes: round, encoding: "base58" } },
        ],
      },
    ]);
    return value.map((v) => v.pubkey);
  }

  async blockhash(): Promise<Blockhash> {
    const { value, endpoint } = await this.pool.call<{
      value: { blockhash: string; lastValidBlockHeight: number };
    }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    return {
      blockhash: value.value.blockhash,
      lastValidBlockHeight: BigInt(value.value.lastValidBlockHeight),
      endpoint,
    };
  }

  async blockHeight(): Promise<bigint> {
    const { value } = await this.pool.call<number>("getBlockHeight", [{ commitment: "confirmed" }]);
    return BigInt(value);
  }

  async send(wire: string, endpoint: number): Promise<string> {
    // Preflight stays on: a price that is not valid yet fails here, before any fee is paid.
    const { value } = await this.pool.call<string>(
      "sendTransaction",
      [wire, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }],
      { prefer: endpoint, only: true },
    );
    return value;
  }

  async state(signature: string): Promise<SignatureState> {
    const { value } = await this.pool.call<{
      value: ({ err: unknown; confirmationStatus?: string } | null)[];
    }>("getSignatureStatuses", [[signature]]);
    const s = value.value[0];
    if (!s) return "unknown";
    if (s.err) return "failed";
    return s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized"
      ? "confirmed"
      : "pending";
  }

  async recentSignatures(address: string, limit: number) {
    const { value } = await this.pool.call<
      { signature: string; blockTime: number | null; err: unknown }[]
    >("getSignaturesForAddress", [address, { limit, commitment: "confirmed" }]);
    return value.map((s) => ({
      signature: s.signature,
      blockTime: s.blockTime,
      failed: s.err !== null,
    }));
  }

  stats() {
    return this.pool.stats();
  }
}
