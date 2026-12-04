// Shared helpers: the platform hot key (docs/adr/0002-platform-core.md). It pays fees and ticket
// rent for relayed tickets and holds the faucet's play-USDC. It is NOT the crank's ops key and
// has no mint or pool authority, so a leak costs only its devnet balance.
import { createKeyPairSignerFromBytes, type KeyPairSigner } from "@solana/kit";
import type { Env } from "../env";
import { ApiException } from "../errors";

let cached: { raw: string; signer: Promise<KeyPairSigner> } | undefined;

export function getHotKey(env: Pick<Env, "HOT_KEY">): Promise<KeyPairSigner> {
  const raw = env.HOT_KEY;
  if (!raw) throw new ApiException("upstream_unavailable", "The relayer is not set up yet");
  if (cached?.raw !== raw) {
    const bytes = Uint8Array.from(JSON.parse(raw) as number[]);
    cached = { raw, signer: createKeyPairSignerFromBytes(bytes) };
  }
  return cached.signer;
}
