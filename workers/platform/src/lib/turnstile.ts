// Shared helpers: Cloudflare Turnstile server-side check (free bot check for the faucet).
// With TURNSTILE_SECRET set, every faucet request needs a token. Without it, staging and dev stay
// open (the current app doesn't render the widget yet) but production refuses: fail closed.
// Tokens are single-use and valid for 300 s; we also check the hostname and the widget's action.
import type { Env } from "./env";
import { ApiException } from "./errors";
import { log } from "./log";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

interface SiteverifyResult {
  success: boolean;
  "error-codes"?: string[];
  hostname?: string;
  action?: string;
}

export interface TurnstileCheck {
  token: string | undefined;
  ip: string;
  /** Host the request came to; the widget must have run on the same site. */
  hostname: string;
  /** The widget's data-action, e.g. "faucet". */
  action: string;
}

export async function verifyTurnstile(
  env: Pick<Env, "TURNSTILE_SECRET" | "ENVIRONMENT">,
  check: TurnstileCheck,
): Promise<void> {
  if (!env.TURNSTILE_SECRET) {
    if (env.ENVIRONMENT === "production") {
      log("error", "TURNSTILE_SECRET is missing in production");
      throw new ApiException("upstream_unavailable", "Human check is not set up yet");
    }
    return;
  }
  if (!check.token) throw new ApiException("forbidden", "Complete the human check first");
  let result: SiteverifyResult;
  try {
    const res = await fetch(SITEVERIFY, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        secret: env.TURNSTILE_SECRET,
        response: check.token,
        remoteip: check.ip,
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
  if (result.hostname !== check.hostname || result.action !== check.action) {
    log("warn", "turnstile token for another site or action", {
      hostname: result.hostname,
      action: result.action,
    });
    throw new ApiException("forbidden", "Human check failed, try again");
  }
}
