// Secret rotation windows (docs/security/secrets.md). To rotate NONCE_SECRET or
// HELIUS_WEBHOOK_SECRET: set the old value as <NAME>_PREVIOUS, set the new value as <NAME>, and
// delete <NAME>_PREVIOUS after 24 h (a nonce lives 10 minutes; Helius is updated by hand).
// Nothing about the previous value is logged or returned.

/** Constant-time compare of two strings (hash first so lengths don't leak). */
export async function sameSecret(given: string | undefined, expected: string | undefined) {
  if (!expected || given === undefined) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** True when `given` equals the current secret or, during a rotation, the previous one. */
export async function matchesEither(
  given: string | undefined,
  current: string | undefined,
  previous: string | undefined,
): Promise<boolean> {
  const [now, before] = await Promise.all([
    sameSecret(given, current),
    sameSecret(given, previous),
  ]);
  return now || before;
}

/** Run `check` with the current secret, then with the previous one when it is set. */
export async function checkWithEither(
  current: string | undefined,
  previous: string | undefined,
  check: (secret: string | undefined) => Promise<boolean>,
): Promise<boolean> {
  if (await check(current)) return true;
  return previous ? check(previous) : false;
}
