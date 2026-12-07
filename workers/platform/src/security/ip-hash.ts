// The only form in which an IP address is kept: HMAC-SHA256(secret, "ip:" + day + ":" + ip),
// hex, cut to 32 characters. The day is part of the input, so the same address gives a different
// value every UTC day: it can count a network inside one day and can't follow anyone across days.
// Secret: IP_HASH_SECRET, or NONCE_SECRET under a domain prefix when that isn't set (docs/security/secrets.md).
import type { Env } from "../lib/env";

const enc = new TextEncoder();

export async function ipHash(
  env: Pick<Env, "IP_HASH_SECRET" | "NONCE_SECRET">,
  ip: string | undefined,
  day: string,
): Promise<string | null> {
  const secret = env.IP_HASH_SECRET ?? (env.NONCE_SECRET ? `ip-hash:${env.NONCE_SECRET}` : null);
  if (!secret || !ip || ip === "local") return null;
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`ip:${day}:${ip}`)));
  return [...mac]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}
