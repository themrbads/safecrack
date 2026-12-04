// Wallet privacy in staff views. Site staff (global role) see raw wallets; community staff
// get an opaque ref per wallet and scope instead, and act on a reported thing (targetKind +
// targetId) rather than on a wallet. A ref is HMAC-SHA256(secret, scope + wallet), so it can't
// be matched by hashing known wallets (wallets are public), and the same wallet has a different
// ref in every scope. The secret is NONCE_SECRET with a domain prefix (no new secret); without it
// community staff get an error, never a raw wallet.
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { globalRole } from "./sanctions";

const WALLET_KEYS = new Set(["author", "wallet", "targetWallet", "actor", "issuedBy", "reporter"]);
/** Actors that are the system itself, not a person. */
const NOT_A_USER = new Set(["system", "retention"]);

const enc = new TextEncoder();
let keyCache: { secret: string; key: Promise<CryptoKey> } | undefined;

function refKey(env: Env): Promise<CryptoKey> {
  const secret = env.NONCE_SECRET;
  if (!secret) {
    throw new ApiException("upstream_unavailable", "Staff views are not set up yet (NONCE_SECRET)");
  }
  if (keyCache?.secret !== secret) {
    keyCache = {
      secret,
      key: crypto.subtle.importKey(
        "raw",
        enc.encode(`staff-ref:${secret}`),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      ),
    };
  }
  return keyCache.key;
}

/** The opaque ref staff in `scope` see for `wallet`. */
export async function refOf(env: Env, scope: string, wallet: string): Promise<string> {
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", await refKey(env), enc.encode(`${scope}\n${wallet}`)),
  );
  let hex = "";
  for (const b of mac.slice(0, 8)) hex += b.toString(16).padStart(2, "0");
  return `user-${hex}`;
}

async function walk(
  env: Env,
  value: unknown,
  viewer: string,
  scope: string,
  cache: Map<string, string>,
): Promise<unknown> {
  if (Array.isArray(value)) {
    return Promise.all(value.map((v) => walk(env, v, viewer, scope, cache)));
  }
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    // A row's own scope applies to everything inside it (an appeal's nested sanction too).
    const here = typeof rec.scope === "string" ? rec.scope : scope;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      // Log rows about a person keep their wallet in targetId.
      const isWallet = WALLET_KEYS.has(k) || (k === "targetId" && rec.targetKind === "user");
      if (isWallet && typeof v === "string") {
        if (v === viewer || NOT_A_USER.has(v)) {
          out[k] = v;
          continue;
        }
        const ck = `${here}\n${v}`;
        let ref = cache.get(ck);
        if (!ref) {
          ref = await refOf(env, here, v);
          cache.set(ck, ref);
        }
        out[k] = ref;
      } else {
        out[k] = await walk(env, v, viewer, here, cache);
      }
    }
    return out;
  }
  return value;
}

/** Site staff get `value` as is; everyone else gets wallet fields swapped for opaque refs. */
export async function forStaff<T>(env: Env, viewer: string, value: T): Promise<T> {
  if (await globalRole(env, viewer)) return value;
  return (await walk(env, value, viewer, "", new Map())) as T;
}
