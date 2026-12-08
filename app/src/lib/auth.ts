// Sign In With Solana against the Worker's /api/v1/auth (platform-core). The server sends a
// one-time message, the wallet signs it, and the server checks the signature and sets an
// HttpOnly session cookie. Wallets with `solana:signIn` build and sign the message themselves;
// others (and the burner) sign the server's text. Same-origin only: the cookie is first-party,
// so this works where the Worker serves the app, not from the GitHub Pages copy.

import { Buffer } from "buffer";
import type { SolanaSignInInput } from "@solana/wallet-standard-features";
import { API, errorText } from "./api";

/** ".../api/v1/game" → ".../api/v1"; null for the old ops server, which has no sign-in. */
export const accountBase = (api: string) => (api.endsWith("/api/v1/game") ? api.slice(0, -"/game".length) : null);

export interface SignInSigner {
  address: string;
  /** Sign raw bytes (the burner, or a wallet's solana:signMessage). */
  sign(message: Uint8Array): Promise<Uint8Array> | Uint8Array;
  /** The wallet's solana:signIn, when it has one; null if it declined to use it. */
  siws?(input: SolanaSignInInput): Promise<{ address: string; message: Uint8Array; signature: Uint8Array } | null>;
}

async function post<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText(j, r.status));
  return j as T;
}

/** Called after every successful sign-in (the age gate uses it to record the player's acceptance). */
export const signInListeners = new Set<() => void>();

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** Sign in; resolves to the address the server now knows this browser as. */
export async function signInWithServer(signer: SignInSigner, base = accountBase(API)): Promise<string> {
  if (!base) throw new Error("Sign-in needs the Safecrack server, which this build doesn't use");
  const { message, input } = await post<{ nonce: string; message: string; input: SolanaSignInInput }>(`${base}/auth/nonce`, {
    address: signer.address,
  });
  const siws = signer.siws ? await signer.siws(input) : null;
  const signed = siws
    ? { address: siws.address, message: new TextDecoder().decode(siws.message), signature: b64(siws.signature) }
    : { address: signer.address, message, signature: b64(await signer.sign(new TextEncoder().encode(message))) };
  await post(`${base}/auth/verify`, signed);
  for (const fn of signInListeners) fn();
  return signed.address;
}

/** Who the session cookie says this is, or null when signed out (or no server sign-in). */
export async function currentAccount(base = accountBase(API)): Promise<string | null> {
  if (!base) return null;
  const r = await fetch(`${base}/me`, { credentials: "include" }).catch(() => null);
  if (!r?.ok) return null;
  const j = (await r.json().catch(() => null)) as { wallet?: string } | null;
  return j?.wallet ?? null;
}

export async function signOut(base = accountBase(API)) {
  if (base) await post(`${base}/auth/logout`).catch(() => {});
}
