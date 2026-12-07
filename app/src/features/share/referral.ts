// Referrals (flag "referrals"). /play/r/<code> sets a first-party cookie on the Worker; the app
// also keeps the code in localStorage for 30 days, for browsers that drop the cookie. After a
// sign-in the app asks the server to attribute this wallet. The server decides (first one wins,
// abuse checks); the app only forwards the code and the wallets this browser linked.

import { normalizeReferralCode, REFERRAL_COOKIE, REFERRAL_TTL_SECS } from "@safecrack/shared/share";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";
import { isFlagOn } from "../../lib/analytics";
import { readJson, writeJson } from "../../lib/storage";
import { loadLinks } from "../../lib/wallets/link";
import { referralHumanToken } from "./turnstile";

const KEY = "safecrack.ref.v1";

interface Stored {
  code: string;
  at: number;
}

/** First touch wins here too: an unexpired code is never replaced. */
export function rememberCode(raw: string, now = Date.now()): string | null {
  const code = normalizeReferralCode(raw);
  if (!code) return null;
  if (!storedCode(now)) writeJson(KEY, { code, at: now } satisfies Stored);
  return code;
}

export function storedCode(now = Date.now()): string | null {
  const s = readJson<Stored | null>(KEY, null);
  if (!s || now - s.at > REFERRAL_TTL_SECS * 1000) return null;
  return normalizeReferralCode(s.code);
}

export const forgetCode = () => writeJson(KEY, null);

function cookieCode(): string | null {
  const hit = document.cookie.split("; ").find((c) => c.startsWith(`${REFERRAL_COOKIE}=`));
  return hit ? normalizeReferralCode(hit.slice(REFERRAL_COOKIE.length + 1)) : null;
}

export async function referralsApi<T>(path: string, init?: RequestInit): Promise<T> {
  const base = accountBase(API);
  if (!base) throw new Error("Invites need the Safecrack server, which this build doesn't use");
  const r = await fetch(`${base}${path}`, { credentials: "include", ...init });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(errorText(j, r.status)), { status: r.status });
  return j as T;
}

/**
 * Called right after a sign-in. Sends the stored code (the cookie travels by itself); a final
 * answer (attributed, rejected, unknown code, ended campaign) forgets it. A busy one (429, retried a few times), a failed
 * human check (403) or a check that couldn't run keeps it for the next sign-in.
 */
/** The referrer's per-minute burst limit clears in 60 s: wait a little longer and ask again. */
const BUSY_RETRY_MS = 65_000;
const BUSY_RETRIES = 3;

export async function claimAfterSignIn(wallet: string, attempt = 0): Promise<void> {
  if (!isFlagOn("referrals")) return;
  const code = storedCode() ?? cookieCode();
  if (!code) return;
  const knownWallets = loadLinks()
    .flatMap((l) => [l.burner, l.wallet])
    .filter((w) => w !== wallet);
  try {
    // The Worker checks this token before it writes anything; no site key, no token.
    const turnstileToken = await referralHumanToken();
    await referralsApi("/referrals/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        knownWallets: [...new Set(knownWallets)].slice(0, 20),
        ...(turnstileToken ? { turnstileToken } : {}),
      }),
    });
    forgetCode();
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 400 || status === 404 || status === 409) forgetCode();
    // Busy (another friend just claimed this link): the code stays and the claim is retried.
    else if (status === 429 && attempt < BUSY_RETRIES) {
      setTimeout(() => void claimAfterSignIn(wallet, attempt + 1), BUSY_RETRY_MS);
    }
  }
}
