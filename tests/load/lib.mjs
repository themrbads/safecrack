// Load-test rules, as pure functions so they are unit-tested (lib.test.mjs): which target a run
// may hit, what it will cost against the free daily quotas, and the plan it prints first.

/** Daily free limits (AGENTS.md; the same numbers as workers/platform/src/observability/quota.ts). */
export const FREE_DAILY = { requests: 100_000, d1Reads: 5_000_000, d1Writes: 100_000, doRequests: 100_000 };
/** A staging run may use at most this share of any one daily quota (the brief's hard cap). */
export const STAGING_CAP_PCT = 5;
/** Plans are estimates, so the cap is checked against double the estimate. */
export const SAFETY_FACTOR = 2;

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * May this run hit `target`? Local hosts always. Anything else only if it is exactly the URL in
 * LOAD_TARGET, is a staging worker (host starts `safecrack-staging`), and is not listed in
 * LOAD_PRODUCTION_HOSTS. Production is never allowed: a host that is not clearly staging is refused.
 */
export function checkTarget(target, env = {}) {
  let url;
  try {
    url = new URL(target);
  } catch {
    return { ok: false, reason: "not a URL" };
  }
  if (!/^https?:$/.test(url.protocol)) return { ok: false, reason: "only http and https" };
  if (LOCAL.has(url.hostname)) return { ok: true, local: true, origin: url.origin };
  const blocked = String(env.LOAD_PRODUCTION_HOSTS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (blocked.includes(url.hostname.toLowerCase())) return { ok: false, reason: "that is a production host" };
  if (!env.LOAD_TARGET) return { ok: false, reason: "only localhost is allowed unless LOAD_TARGET names the staging URL" };
  let allowed;
  try {
    allowed = new URL(env.LOAD_TARGET);
  } catch {
    return { ok: false, reason: "LOAD_TARGET is not a URL" };
  }
  if (allowed.origin !== url.origin) return { ok: false, reason: "target differs from LOAD_TARGET" };
  if (!url.hostname.startsWith("safecrack-staging")) return { ok: false, reason: "not a staging host (must start safecrack-staging)" };
  if (url.protocol !== "https:") return { ok: false, reason: "staging needs https" };
  return { ok: true, local: false, origin: url.origin };
}

const zero = () => ({ requests: 0, d1Reads: 0, d1Writes: 0, doRequests: 0 });

/**
 * What each scenario costs per unit, as ESTIMATES read from the code (see docs/ops/capacity.md).
 * Wrong in either direction is fine: the cap uses SAFETY_FACTOR, and the real figures come from
 * the Cloudflare dashboard after a run.
 */
export const COST = {
  sockets: { requests: 1, doRequests: 1 }, // one upgrade each; messages are billed 20:1 and ignored here
  relay: { requests: 1 }, // garbage transactions are rejected before any D1, DO or RPC work
  reads: { requests: 1, d1Reads: 25 }, // state, leaderboard and config reads, cached or small
  cron: { requests: 1, d1Reads: 500, d1Writes: 10 }, // one scheduled tick
};

/** Total estimated use of `units` of each scenario, e.g. { sockets: 200, reads: 300 }. */
export function estimate(units) {
  const sum = zero();
  for (const [name, n] of Object.entries(units)) {
    const cost = COST[name];
    if (!cost) throw new Error(`unknown scenario ${name}`);
    for (const k of Object.keys(sum)) sum[k] += (cost[k] ?? 0) * n;
  }
  return sum;
}

/** Cap check. `usedToday` is what the dashboard already shows for today (staging only). */
export function checkCap(plan, { local, usedToday = {} } = {}) {
  const rows = Object.keys(FREE_DAILY).map((k) => {
    const cap = (FREE_DAILY[k] * STAGING_CAP_PCT) / 100;
    const need = plan[k] * SAFETY_FACTOR + (usedToday[k] ?? 0);
    return { metric: k, estimate: plan[k], cap, ok: local || need <= cap };
  });
  return { ok: rows.every((r) => r.ok), rows };
}

export const planTable = (rows) =>
  rows.map((r) => `  ${r.metric.padEnd(11)} ~${String(r.estimate).padStart(8)}  cap ${String(r.cap).padStart(8)}  ${r.ok ? "ok" : "OVER"}`).join("\n");

export function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

export function summarize(ms, statuses) {
  const s = [...ms].sort((a, b) => a - b);
  return { n: s.length, p50: percentile(s, 50), p95: percentile(s, 95), p99: percentile(s, 99), max: s.at(-1) ?? null, statuses };
}
