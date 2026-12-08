// Abuse rules for faucet, referral and reward farming (ADR 0036 A). The rule is HOLD, never ban:
// a held reward waits for a timer or a person, the player is told it is on hold, and nothing here
// touches the chain or anyone's tickets. Everything is off unless FEATURE_ABUSE_RULES is "on".
//
// Costs (free tier): the faucet guard is two D1 reads and one write per claim, and a claim is
// already limited to once per 10 minutes per wallet.
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { refundLimit, spendBudget } from "../lib/rate-limit";
import { isNewAccount } from "../safety/accounts";
import { flagOn, utcDay } from "./flags";
import { ipHash } from "./ip-hash";

/** All faucet sends in one UTC day, for everyone: 2,000 x 50 = 100,000 play-USDC. */
export const FAUCET_DAILY_SENDS = 2000;
/** Distinct wallets claiming from one network in one UTC day. Generous: carriers share IPs. */
export const FAUCET_WALLETS_PER_HASH_PER_DAY = 10;
/** riskOf() score at which a wallet's rewards are held for a person to look at. */
export const HOLD_SCORE = 10;
/** How far back signals count. */
export const RISK_WINDOW_DAYS = 7;

export type SignalName =
  | "faucet_claim"
  | "faucet_many_wallets"
  | "referral_ring"
  | "referral_same_network"
  | "reward_burst";

/** What each signal adds to riskOf(). faucet_claim is 0 (0 or 1 for a brand-new wallet). */
export const SIGNAL_WEIGHTS: Record<SignalName, number> = {
  faucet_claim: 0,
  faucet_many_wallets: 5,
  referral_ring: 10,
  referral_same_network: 4,
  reward_burst: 6,
};

export interface Risk {
  score: number;
  level: "ok" | "watch" | "hold";
  signals: { signal: string; weight: number }[];
}

export async function recordSignal(
  env: Env,
  s: { wallet: string; signal: SignalName; weight?: number; ipHash?: string | null; ref?: string },
  now = Math.floor(Date.now() / 1000),
): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO abuse_signals (wallet, signal, weight, day, ip_hash, ref, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
  )
    .bind(
      s.wallet,
      s.signal,
      s.weight ?? SIGNAL_WEIGHTS[s.signal],
      utcDay(now),
      s.ipHash ?? null,
      s.ref ?? "",
      now,
    )
    .run();
}

/** Sum of the wallet's signal weights over the last 7 UTC days. Pure on the rows it is given. */
export function scoreOf(rows: readonly { signal: string; weight: number }[]): Risk {
  const score = rows.reduce((sum, r) => sum + r.weight, 0);
  return {
    score,
    level: score >= HOLD_SCORE ? "hold" : score >= HOLD_SCORE / 2 ? "watch" : "ok",
    signals: rows.filter((r) => r.weight > 0),
  };
}

export async function riskOf(
  env: Env,
  wallet: string,
  now = Math.floor(Date.now() / 1000),
): Promise<Risk> {
  const since = utcDay(now - RISK_WINDOW_DAYS * 86400);
  const { results } = await env.DB.prepare(
    "SELECT signal, weight FROM abuse_signals WHERE wallet = ?1 AND day >= ?2 AND weight > 0",
  )
    .bind(wallet, since)
    .all<{ signal: string; weight: number }>();
  return scoreOf(results ?? []);
}

/** Put a reward on hold (idempotent). It waits for `releaseAt`, or for a person if that is null. */
export async function holdReward(
  env: Env,
  h: { wallet: string; kind: string; ref: string; reason: string; releaseAt?: number | null },
  now = Math.floor(Date.now() / 1000),
): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO abuse_holds (wallet, kind, ref, reason, created_at, release_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
  )
    .bind(h.wallet, h.kind, h.ref, h.reason, now, h.releaseAt ?? null)
    .run();
}

/** The held rewards of one kind that a timer (not a person) may now release. */
export async function dueHolds(env: Env, kind: string, now: number, limit = 50) {
  const { results } = await env.DB.prepare(
    `SELECT id, wallet, ref FROM abuse_holds
      WHERE status = 'held' AND kind = ?1 AND release_at IS NOT NULL AND release_at <= ?2
      ORDER BY release_at LIMIT ?3`,
  )
    .bind(kind, now, limit)
    .all<{ id: number; wallet: string; ref: string }>();
  return results ?? [];
}

/**
 * Called before a faucet send. Off unless FEATURE_ABUSE_RULES is "on". Refuses (never bans) when:
 *  - today's global send budget is spent,
 *  - this network (daily salted hash) already fed too many different wallets today,
 *  - the wallet's risk score is at the hold level.
 * Returns what to undo (give the global budget back) when the send then fails.
 */
export async function faucetGuard(
  env: Env,
  wallet: string,
  ip: string | undefined,
  now = Math.floor(Date.now() / 1000),
): Promise<{ undo: () => Promise<void> }> {
  const none = { undo: async () => {} };
  if (!flagOn(env, "FEATURE_ABUSE_RULES")) return none;
  const day = utcDay(now);
  const hash = await ipHash(env, ip, day);

  const risk = await riskOf(env, wallet, now);
  if (risk.level === "hold") {
    await holdReward(env, { wallet, kind: "faucet", ref: day, reason: `risk ${risk.score}` }, now);
    throw new ApiException(
      "forbidden",
      "The faucet is paused for this wallet while we take a look. Try again tomorrow.",
      { reason: "held" },
    );
  }
  if (hash) {
    const row = await env.DB.prepare(
      `SELECT COUNT(DISTINCT wallet) AS n FROM abuse_signals
        WHERE ip_hash = ?1 AND day = ?2 AND signal = 'faucet_claim' AND wallet != ?3`,
    )
      .bind(hash, day, wallet)
      .first<{ n: number }>();
    if ((row?.n ?? 0) >= FAUCET_WALLETS_PER_HASH_PER_DAY) {
      // Refuse only. The wallet in this request is unauthenticated, so scoring it would let anyone
      // push a victim toward a hold (and shared Wi-Fi would punish real players).
      throw new ApiException(
        "rate_limited",
        "Lots of wallets asked from this network today. Try again tomorrow.",
        { retryAfter: 86400 - (now % 86400) },
      );
    }
  }
  await spendBudget(env, "faucet-daily", FAUCET_DAILY_SENDS);
  // A claim from a brand-new wallet weighs 1; it only matters when many pile up.
  const weight = (await isNewAccount(env, wallet)) ? 1 : 0;
  await recordSignal(env, { wallet, signal: "faucet_claim", weight, ipHash: hash }, now);
  return { undo: () => refundLimit(env, "budget:faucet-daily") };
}

// ---------- referrals (rules; sharing-growth calls these when it lands) ----------

/** A referral reward counts only after the new player has played on this many different days. */
export const REFERRAL_MIN_PLAY_DAYS = 3;
/** After it qualifies, the reward waits this long and can be clawed back. */
export const REFERRAL_HOLD_SECS = 24 * 3600;
/** Rewards one network (daily hash) may produce per day. */
export const REFERRAL_PER_HASH_PER_DAY = 3;
/** Rewards one referrer may collect from one "device cluster" (people on one network) ever. */
export const REFERRAL_PER_CLUSTER = 5;

export interface ReferralFacts {
  referrer: string;
  referred: string;
  /** Distinct UTC days the referred player bought a ticket on. */
  referredPlayDays: number;
  /** When the referred player qualified (their third play day), unix seconds. */
  qualifiedAt: number | null;
  /** Rewards already created today for the referred player's network hash. */
  rewardsForHashToday: number;
  /** Rewards this referrer already collected from referred wallets in the same cluster. */
  rewardsForCluster: number;
  /** Referral edges (referrer -> referred) known so far, to look for rings. */
  edges: readonly { referrer: string; referred: string }[];
}

export type ReferralVerdict =
  | { status: "pending"; reason: "needs_play_days" }
  | { status: "denied"; reason: "self_referral" | "ring" }
  | { status: "hold"; reason: "same_network_cap" | "cluster_cap" | "waiting"; releaseAt: number }
  | { status: "eligible" };

/** True when following referrer -> referred edges from `start` leads back to `start`. */
export function inReferralRing(
  start: string,
  edges: readonly { referrer: string; referred: string }[],
): boolean {
  const next = new Map<string, string[]>();
  for (const e of edges) next.set(e.referrer, [...(next.get(e.referrer) ?? []), e.referred]);
  const seen = new Set<string>();
  const stack = [...(next.get(start) ?? [])];
  while (stack.length) {
    const w = stack.pop() as string;
    if (w === start) return true;
    if (seen.has(w)) continue;
    seen.add(w);
    stack.push(...(next.get(w) ?? []));
  }
  return false;
}

/** Decide what a referral reward does right now. Pure: the caller stores the answer. */
export function judgeReferral(f: ReferralFacts, now: number): ReferralVerdict {
  if (f.referrer === f.referred) return { status: "denied", reason: "self_referral" };
  if (inReferralRing(f.referrer, [...f.edges, { referrer: f.referrer, referred: f.referred }])) {
    return { status: "denied", reason: "ring" };
  }
  if (f.referredPlayDays < REFERRAL_MIN_PLAY_DAYS || f.qualifiedAt === null) {
    return { status: "pending", reason: "needs_play_days" };
  }
  const waitUntil = f.qualifiedAt + REFERRAL_HOLD_SECS;
  if (f.rewardsForHashToday >= REFERRAL_PER_HASH_PER_DAY) {
    return {
      status: "hold",
      reason: "same_network_cap",
      releaseAt: Math.max(waitUntil, now + 86400),
    };
  }
  if (f.rewardsForCluster >= REFERRAL_PER_CLUSTER) {
    return { status: "hold", reason: "cluster_cap", releaseAt: Math.max(waitUntil, now + 86400) };
  }
  if (now < waitUntil) return { status: "hold", reason: "waiting", releaseAt: waitUntil };
  return { status: "eligible" };
}
