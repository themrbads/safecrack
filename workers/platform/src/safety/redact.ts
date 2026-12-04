// Wallet privacy in staff views. Site staff (global role) see raw wallets; community staff
// get a stable opaque ref per wallet instead, and act on a reported thing (targetKind +
// targetId) rather than on a wallet. A ref cannot be turned back into a wallet.
import type { Env } from "../lib/env";
import { globalRole } from "./sanctions";

const WALLET_KEYS = new Set(["author", "wallet", "targetWallet", "actor", "issuedBy", "reporter"]);

async function refOf(wallet: string): Promise<string> {
  const data = new TextEncoder().encode(`safecrack-ref:${wallet}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  let hex = "";
  for (const b of hash.slice(0, 6)) hex += b.toString(16).padStart(2, "0");
  return `user-${hex}`;
}

async function walk(value: unknown, viewer: string, cache: Map<string, string>): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map((v) => walk(v, viewer, cache)));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      // Log rows about a person keep their wallet in targetId.
      const isWallet =
        WALLET_KEYS.has(k) ||
        (k === "targetId" && (value as { targetKind?: unknown }).targetKind === "user");
      if (isWallet && typeof v === "string") {
        if (v === viewer) {
          out[k] = v;
          continue;
        }
        let ref = cache.get(v);
        if (!ref) {
          ref = await refOf(v);
          cache.set(v, ref);
        }
        out[k] = ref;
      } else {
        out[k] = await walk(v, viewer, cache);
      }
    }
    return out;
  }
  return value;
}

/** Site staff get `value` as is; everyone else gets wallet fields swapped for opaque refs. */
export async function forStaff<T>(env: Env, viewer: string, value: T): Promise<T> {
  if (await globalRole(env, viewer)) return value;
  return (await walk(value, viewer, new Map())) as T;
}
