// The human check for the referral claim uses the app's one Turnstile widget (lib/turnstile.ts,
// drawn by components/HumanCheck), asking for the "referral" action the Worker verifies
// (src/routes/share.ts). With no site key or the "turnstile" flag off there is no token: staging
// and dev still work, and production's Worker refuses (fails closed) until TURNSTILE_SECRET and
// VITE_TURNSTILE_SITE_KEY are set (HUMAN-NEEDED H-W2S).
import { getHumanToken, humanCheckOn } from "../../lib/turnstile";

/**
 * A fresh human-check token for the referral claim, or undefined when this build has no check.
 * Rejects when the check can't run (blocked script, failed or timed-out challenge), so the caller
 * keeps the invite code and tries again at the next sign-in.
 */
export const referralHumanToken = (): Promise<string | undefined> =>
  humanCheckOn() ? getHumanToken("referral") : Promise.resolve(undefined);
