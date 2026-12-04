// Shared helpers: Solana RPC from the Worker with @solana/kit (fetch-based, fits Workers).
import {
  createSolanaRpc,
  getBase64EncodedWireTransaction,
  type Signature,
  SolanaError,
  type Transaction,
} from "@solana/kit";
import type { Env } from "../env";
import { ApiException } from "../errors";

export type Rpc = ReturnType<typeof createSolanaRpc>;

let cached: { url: string; rpc: Rpc } | undefined;

/**
 * RPC client for env.RPC_URL (Helius), one per isolate. There is deliberately no public-devnet
 * fallback: api.devnet.solana.com answers 403 to every request carrying the CF-Worker header,
 * which workerd adds to all outbound fetches (wrangler dev too). Locally, point RPC_URL at
 * scripts/devnet-rpc-proxy.mjs.
 */
export function getRpc(env: Pick<Env, "RPC_URL">): Rpc {
  const url = env.RPC_URL;
  if (!url) {
    throw new ApiException(
      "upstream_unavailable",
      "Solana RPC is not configured (set the RPC_URL secret)",
    );
  }
  if (cached?.url !== url) cached = { url, rpc: createSolanaRpc(url) };
  return cached.rpc;
}

/** The program's own error text from simulation logs ("Error Message: Round is locked"), if any. */
export function programErrorMessage(err: unknown): string | null {
  for (let e: unknown = err, depth = 0; e && depth < 4; depth++) {
    const ctx = (e as { context?: { logs?: unknown } }).context;
    const logs = Array.isArray(ctx?.logs) ? (ctx.logs as string[]) : [];
    const line = logs.find((l) => l.includes("Error Message: "));
    if (line) return line.split("Error Message: ")[1] ?? null;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/** Map an RPC send failure: program/simulation errors are the caller's (400), the rest are ours (503). */
export function sendFailure(err: unknown, what: string): ApiException {
  const programMsg = programErrorMessage(err);
  if (programMsg) return new ApiException("bad_request", programMsg);
  if (err instanceof SolanaError && String(err.context?.__code ?? "").length) {
    return new ApiException("bad_request", `${what} failed: ${err.message}`);
  }
  return new ApiException("upstream_unavailable", `${what} failed, the Solana RPC did not answer`);
}

/** Send a signed transaction with preflight simulation (bad tickets fail here, before fees). */
export async function sendSigned(rpc: Rpc, tx: Transaction, what: string): Promise<Signature> {
  try {
    return await rpc
      .sendTransaction(getBase64EncodedWireTransaction(tx), {
        encoding: "base64",
        preflightCommitment: "confirmed",
      })
      .send();
  } catch (err) {
    throw sendFailure(err, what);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll until the signature is confirmed. Returns false on timeout; throws if the tx failed. */
export async function confirmSignature(
  rpc: Rpc,
  signature: Signature,
  { timeoutMs = 20_000, everyMs = 1_000 } = {},
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { value } = await rpc.getSignatureStatuses([signature]).send();
    const status = value[0];
    if (status?.err)
      throw new ApiException("bad_request", "Transaction failed on chain", status.err);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
      return true;
    }
    if (Date.now() + everyMs > deadline) return false;
    await sleep(everyMs);
  }
}
