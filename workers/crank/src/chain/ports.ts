// What the crank needs from the chain, as an interface so tests can run the whole loop against a fake
// chain and the Worker can use real JSON-RPC (chain/rpc.ts). Addresses are base58 strings.
import type { EndpointStats } from "@safecrack/shared/rpc-failover";

export interface RawAccount {
  data: Uint8Array;
  lamports: number;
}

export interface Blockhash {
  blockhash: string;
  lastValidBlockHeight: bigint;
  /** Which endpoint answered: the send goes to the same one. */
  endpoint: number;
}

export type SignatureState = "confirmed" | "failed" | "pending" | "unknown";

export interface ChainPort {
  /** Accounts in the order asked; null = does not exist. `slot` is the answer's context slot. */
  accounts(keys: readonly string[]): Promise<{ slot: number; items: (RawAccount | null)[] }>;
  /** Addresses of the Ticket accounts of a round (they close when claimed). */
  ticketAddresses(round: string): Promise<string[]>;
  blockhash(): Promise<Blockhash>;
  blockHeight(): Promise<bigint>;
  /** `wire` is a signed transaction, base64. Returns the signature. Program errors throw RpcError. */
  send(wire: string, endpoint: number): Promise<string>;
  state(signature: string): Promise<SignatureState>;
  recentSignatures(
    address: string,
    limit: number,
  ): Promise<{ signature: string; blockTime: number | null; failed: boolean }[]>;
  stats(): EndpointStats[];
}
