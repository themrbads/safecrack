// Owned by workstream: platform-core. Stateless sign-in nonces: random bytes plus an HMAC over the
// fields we put in the SIWS message, so POST /auth/nonce writes nothing. /auth/verify recomputes
// the HMAC to know we issued it, and stores the nonce only once a signed sign-in succeeds (that
// row is what makes it single-use). Secret: NONCE_SECRET (wrangler secret put NONCE_SECRET).
import { ApiException } from "../lib/errors";

export interface NonceFields {
  address: string;
  domain: string;
  uri: string;
  issuedAt: string;
  expirationTime: string;
}

const RAND_HEX = 16;
const MAC_HEX = 64;
const NONCE_RE = new RegExp(`^[0-9a-f]{${RAND_HEX + MAC_HEX}}$`);

const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => Number.parseInt(h, 16));

let keyCache: { secret: string; key: Promise<CryptoKey> } | undefined;

function hmacKey(secret: string | undefined): Promise<CryptoKey> {
  if (!secret) {
    throw new ApiException("upstream_unavailable", "Sign-in is not set up yet (NONCE_SECRET)");
  }
  if (keyCache?.secret !== secret) {
    const key = crypto.subtle.importKey(
      "raw",
      enc.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    );
    keyCache = { secret, key };
  }
  return keyCache.key;
}

// Fields are joined with a newline, which none of them can contain (the SIWS parser rejects it).
const payload = (rand: string, f: NonceFields) =>
  enc.encode([rand, f.address, f.domain, f.uri, f.issuedAt, f.expirationTime].join("\n"));

/** 80 hex characters: 8 random bytes, then HMAC-SHA256 over them and the message fields. */
export async function makeNonce(secret: string | undefined, f: NonceFields): Promise<string> {
  const key = await hmacKey(secret);
  const rand = hex(crypto.getRandomValues(new Uint8Array(RAND_HEX / 2)));
  return rand + hex(await crypto.subtle.sign("HMAC", key, payload(rand, f)));
}

/** True when we issued `nonce` for exactly these fields (constant-time compare). */
export async function checkNonce(
  secret: string | undefined,
  nonce: string,
  f: NonceFields,
): Promise<boolean> {
  const key = await hmacKey(secret);
  if (!NONCE_RE.test(nonce)) return false;
  const rand = nonce.slice(0, RAND_HEX);
  return crypto.subtle.verify("HMAC", key, unhex(nonce.slice(RAND_HEX)), payload(rand, f));
}
