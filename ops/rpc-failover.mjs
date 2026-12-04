// A `fetch` for web3.js's Connection that tries RPC endpoints in order and moves on when one is
// rate-limited or down (ADR 0012 G). The crank uses it with RPC_URLS="public,helius"; the fee relayer
// (server.mjs) keeps its own single RPC_URL so a 429 meant for the crank never hits a user's ticket.

const SKIP = (status) => status === 429 || status === 403 || status >= 500;

/** For logs: the host only. A malformed entry is named by position, never printed (it may carry an api key). */
function label(url, i) {
  try {
    return new URL(url).host;
  } catch {
    return `endpoint ${i + 1}`;
  }
}

/**
 * @param urls     endpoints, preferred first
 * @param opts.cooldownMs  how long a failed endpoint is tried last (default 60 s)
 * @param opts.fetch       the real fetch (tests pass a fake)
 * @param opts.log         called with a short message when it switches
 * @param opts.now         clock in ms (tests)
 */
export function failoverFetch(urls, opts = {}) {
  const real = opts.fetch ?? globalThis.fetch;
  const cooldown = opts.cooldownMs ?? 60_000;
  const clock = opts.now ?? Date.now;
  const log = opts.log ?? (() => {});
  const coolUntil = urls.map(() => 0);

  return async (_endpoint, init) => {
    const t = clock();
    // Endpoints not cooling down first, in the given order; then the ones that are, soonest-ready first.
    const order = urls
      .map((_, i) => i)
      .sort((a, b) => (coolUntil[a] > t) - (coolUntil[b] > t) || (coolUntil[a] > t ? coolUntil[a] - coolUntil[b] : a - b));
    let lastRes;
    let lastErr;
    for (const i of order) {
      try {
        const res = await real(urls[i], init);
        if (!SKIP(res.status)) return res;
        lastRes = res;
        log(`rpc ${label(urls[i], i)} answered ${res.status}, trying the next endpoint`);
      } catch (e) {
        lastErr = e;
        log(`rpc ${label(urls[i], i)} failed (${e?.cause?.code ?? e?.message}), trying the next endpoint`);
      }
      coolUntil[i] = clock() + cooldown;
    }
    if (lastRes) return lastRes;
    throw lastErr;
  };
}
