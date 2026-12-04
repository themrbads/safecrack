// Shared helpers: Cloudflare Turnstile server-side check (free bot check for the faucet).
// Enforced only when the TURNSTILE_SECRET secret is set, so the current app keeps working
// until it renders the widget. Tokens are single-use and valid for 300 s.
import type { Env } from "./env";
import { ApiException } from "./errors";
import { log } from "./log";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

interface SiteverifyResult {
  success: boolean;
  "error-codes"?: string[];
  hostname?: string;
}

export async function verifyTurnstile(
  env: Env,
  token: string | undefined,
  ip: string,
): Promise<void> {
  if (!env.TURNSTILE_SECRET) return;
  if (!token) throw new ApiException("forbidden", "Complete the human check first");
  let result: SiteverifyResult;
  try {
    const res = await fetch(SITEVERIFY, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        secret: env.TURNSTILE_SECRET,
        response: token,
        remoteip: ip,
        idempotency_key: crypto.randomUUID(),
      }),
    });
    result = (await res.json()) as SiteverifyResult;
  } catch (err) {
    log("warn", "turnstile unreachable", { err: String(err) });
    throw new ApiException("upstream_unavailable", "Human check is unavailable, try again");
  }
  if (!result.success) {
    throw new ApiException("forbidden", "Human check failed, try again", {
      errors: result["error-codes"] ?? [],
    });
  }
}
