// Shared helpers: the platform hot key (docs/adr/0002-platform-core.md). It pays fees and ticket
// rent for relayed tickets and holds the faucet's play-USDC. It is NOT the crank's ops key and
// has no mint or pool authority, so a leak costs only its devnet balance.
import { createKeyPairSignerFromBytes, type KeyPairSigner } from "@solana/kit";
import type { Env } from "../env";
import { ApiException } from "../errors";

let cached: { raw: string; signer: Promise<KeyPairSigner> } | undefined;

const notSetUp = () => new ApiException("upstream_unavailable", "The relayer is not set up yet");

async function parse(raw: string): Promise<KeyPairSigner> {
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(JSON.parse(raw) as number[]);
  } catch {
    // Never let the parser's message (it can quote the secret) reach logs or callers.
    throw new ApiException("internal", "HOT_KEY is not a JSON array of 64 bytes");
  }
  try {
    return await createKeyPairSignerFromBytes(bytes);
  } catch {
    throw new ApiException("internal", "HOT_KEY is not a valid key pair");
  }
}

export function getHotKey(env: Pick<Env, "HOT_KEY">): Promise<KeyPairSigner> {
  const raw = env.HOT_KEY;
  if (!raw) return Promise.reject(notSetUp());
  if (cached?.raw !== raw) {
    const signer = parse(raw);
    cached = { raw, signer };
    // Don't keep a failed parse: the next request tries again (e.g. after the secret is fixed).
    signer.catch(() => {
      if (cached?.signer === signer) cached = undefined;
    });
  }
  return cached.signer;
}
