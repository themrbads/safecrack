// Owned by workstream: chat. Keys that let a client name a person without knowing their wallet
// (group members a hidden player can still be removed or promoted by). An HMAC of the wallet with
// the platform secret, scoped to the group, so nobody can compute it from a guessed wallet.
import type { Env } from "../lib/env";

const hex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");

export async function memberKey(env: Env, groupId: string, wallet: string): Promise<string> {
  const secret = env.NONCE_SECRET;
  if (!secret) throw new Error("NONCE_SECRET is not set");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`chat-member:${groupId}:${wallet}`),
  );
  return hex(sig).slice(0, 20);
}

/** The wallet among `wallets` whose key is `key`, or null. */
export async function walletForKey(
  env: Env,
  groupId: string,
  key: string,
  wallets: readonly string[],
): Promise<string | null> {
  for (const w of wallets) if ((await memberKey(env, groupId, w)) === key) return w;
  return null;
}
