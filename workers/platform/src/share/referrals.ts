// Owned by workstream: sharing-growth. Referral codes, attribution, qualification and rewards
// (docs/adr/0007-sharing-and-referrals.md has the rules and why).
//
// - A wallet gets one code per campaign (NULL = its everyday code).
// - Attribution happens once, at the first sign-in after landing on /play/r/<code>: the first
//   claim for a wallet writes its row and nothing ever overwrites it (pending or rejected).
// - A pending referral qualifies when the indexer has a ticket owned by the referred wallet.
// - Qualifying writes a reward row (id "referral:<referred>") in the same D1 batch as the status
//   change (so one can't exist without the other), then sends ReferralQualified to the
//   EVENTS queue; progression's ledger turns it into XP for the referrer (no badge). Rewards are never money.
// - Abuse checks reject and record a reason; patterns across a referrer's players raise a flag for
//   an admin to review. Nothing here bans anyone automatically.
import {
  levelForXp,
  REFERRAL_ALPHABET,
  REFERRAL_CODE_LENGTH,
  RULES_VERSION,
  type SafecrackEvent,
} from "@safecrack/shared";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { rateLimit } from "../lib/rate-limit";
import { getHotKey } from "../lib/solana/hot-key";

/** A referrer gets at most a short burst of new attributions a minute, and 20 a day, whatever the campaign. */
/** A burst of new invites one referrer can take in a minute; a second friend right behind the first still counts. */
export const REFERRER_BURST_PER_MINUTE = 5;
export const REFERRALS_PER_REFERRER_PER_DAY = 20;
/** A wallet counts as new if its first sign-in was this recent and it had no earlier ticket. */
export const NEW_PLAYER_SECS = 3600;
/** Cron safety net: pending referrals looked at per run, and referrers abuse-checked per run (50 shared subrequests). */
export const CRON_QUALIFY_ROWS = 10;
export const MAX_FLAG_CHECKS = 5;
/** Flag a referrer once this many qualified players look like one person. */
export const FLAG_MIN_PLAYERS = 3;

export type RejectReason = "self_referral" | "linked_wallet" | "existing_player" | "same_ip_bucket";

const now = () => Math.floor(Date.now() / 1000);

// ---------- IP buckets ----------

/** The /24 of an IPv4 address or the /48 of an IPv6 one (one home or office network). */
export function ipPrefix(ip: string): string {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip.split(".").slice(0, 3).join(".");
  if (ip.includes(":")) {
    const [head = "", tail = ""] = ip.toLowerCase().split("::");
    const left = head ? head.split(":") : [];
    const right = tail ? tail.split(":") : [];
    const full = [
      ...left,
      ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"),
      ...right,
    ];
    return full
      .slice(0, 3)
      .map((g) => g.replace(/^0+(?=.)/, ""))
      .join(":");
  }
  return ip;
}

/** Keyed hash of the IP's prefix: equal buckets compare, but D1 never holds an IP. */
export async function ipBucket(
  env: Pick<Env, "NONCE_SECRET" | "ENVIRONMENT">,
  ip: string,
): Promise<string> {
  // Without a secret the hash could be recomputed from an IP guess, so production refuses
  // instead of using a public key. Staging and dev fall back to a fixed one.
  if (!env.NONCE_SECRET && env.ENVIRONMENT === "production") {
    log("error", "NONCE_SECRET is missing in production");
    throw new ApiException("upstream_unavailable", "Invites are not set up yet");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`referral-ip:${env.NONCE_SECRET ?? "dev"}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ipPrefix(ip))),
  );
  return [...mac.subarray(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function rememberBucket(env: Env, wallet: string, bucket: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO referral_ip_buckets (wallet, bucket, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
  )
    .bind(wallet, bucket, now())
    .run();
}

// ---------- codes ----------

function randomCode(): string {
  // Rejection sampling keeps every character equally likely (30 doesn't divide 256).
  const out: string[] = [];
  while (out.length < REFERRAL_CODE_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 240 && out.length < REFERRAL_CODE_LENGTH)
        out.push(REFERRAL_ALPHABET[b % 30] as string);
    }
  }
  return out.join("");
}

export interface Campaign {
  id: string;
  name: string;
  starts_at: number;
  ends_at: number | null;
  daily_cap: number | null;
  total_cap: number | null;
}

export async function campaignById(env: Env, id: string): Promise<Campaign | null> {
  return env.DB.prepare(
    "SELECT id, name, starts_at, ends_at, daily_cap, total_cap FROM referral_campaigns WHERE id = ?",
  )
    .bind(id)
    .first<Campaign>();
}

export const campaignLive = (c: Campaign, at = now()) =>
  c.starts_at <= at && (c.ends_at === null || c.ends_at > at);

/** The wallet's code for a campaign (null = everyday code), made on first ask. */
export async function codeFor(env: Env, wallet: string, campaign: string | null): Promise<string> {
  const find = () =>
    env.DB.prepare("SELECT code FROM referral_codes WHERE wallet = ? AND IFNULL(campaign, '') = ?")
      .bind(wallet, campaign ?? "")
      .first<{ code: string }>();
  const found = await find();
  if (found) return found.code;
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare(
      `INSERT INTO referral_codes (code, wallet, campaign, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT DO NOTHING RETURNING code`,
    )
      .bind(randomCode(), wallet, campaign, now())
      .first<{ code: string }>();
    if (row) return row.code;
    // Either a code collision (try another) or a parallel request made this wallet's code.
    const raced = await find();
    if (raced) return raced.code;
  }
  throw new ApiException("internal", "Couldn't make an invite code, try again");
}

interface CodeRow {
  code: string;
  wallet: string;
  campaign: string | null;
}

export async function codeRow(env: Env, code: string): Promise<CodeRow | null> {
  return env.DB.prepare("SELECT code, wallet, campaign FROM referral_codes WHERE code = ?")
    .bind(code)
    .first<CodeRow>();
}

// ---------- attribution ----------

export interface ClaimInput {
  wallet: string;
  code: string;
  bucket: string;
  /** Wallets the app says this person linked (client-side list, a hint, not proof). */
  knownWallets: string[];
}

export interface ReferralView {
  referrer: string;
  code: string;
  campaign: string | null;
  status: "pending" | "qualified" | "rejected";
  reason: string | null;
}

async function existingReferral(env: Env, wallet: string): Promise<ReferralView | null> {
  return env.DB.prepare(
    "SELECT referrer, code, campaign, status, reason FROM referrals WHERE referred = ?",
  )
    .bind(wallet)
    .first<ReferralView>();
}

async function rejectReason(
  env: Env,
  input: ClaimInput,
  referrer: string,
): Promise<RejectReason | null> {
  if (referrer === input.wallet) return "self_referral";
  if (input.knownWallets.includes(referrer)) return "linked_wallet";
  const t = now();
  const [player, earlier, shared] = await env.DB.batch<{ v: number | null }>([
    env.DB.prepare("SELECT created_at AS v FROM players WHERE wallet = ?").bind(input.wallet),
    env.DB.prepare(
      `SELECT COUNT(*) AS v FROM tickets WHERE owner = ? AND entry_slot IS NOT NULL
         AND entry_at < COALESCE((SELECT created_at FROM players WHERE wallet = ?), ?)`,
    ).bind(input.wallet, input.wallet, t),
    env.DB.prepare(
      "SELECT COUNT(*) AS v FROM referral_ip_buckets WHERE wallet = ? AND bucket = ?",
    ).bind(referrer, input.bucket),
  ]);
  const createdAt = player?.results[0]?.v ?? t;
  if (createdAt < t - NEW_PLAYER_SECS || (earlier?.results[0]?.v ?? 0) > 0)
    return "existing_player";
  if ((shared?.results[0]?.v ?? 0) > 0) return "same_ip_bucket";
  return null;
}

async function insertReferral(
  env: Env,
  input: ClaimInput,
  code: CodeRow,
  status: "pending" | "rejected",
  reason: RejectReason | null,
): Promise<ReferralView> {
  const t = now();
  await env.DB.prepare(
    `INSERT INTO referrals (referred, referrer, code, campaign, ip_bucket, status, reason, first_seen, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
  )
    .bind(input.wallet, code.wallet, code.code, code.campaign, input.bucket, status, reason, t, t)
    .run();
  // Whatever got there first is the answer (a parallel claim may have won).
  return (await existingReferral(env, input.wallet)) as ReferralView;
}

async function checkCampaignCaps(env: Env, referrer: string, campaign: Campaign): Promise<void> {
  const t = now();
  const dayStart = t - (t % 86_400);
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS total, COALESCE(SUM(created_at >= ?), 0) AS today FROM referrals
     WHERE referrer = ? AND campaign = ? AND status != 'rejected'`,
  )
    .bind(dayStart, referrer, campaign.id)
    .first<{ total: number; today: number }>();
  const over =
    (campaign.total_cap !== null && (row?.total ?? 0) >= campaign.total_cap) ||
    (campaign.daily_cap !== null && (row?.today ?? 0) >= campaign.daily_cap);
  if (over)
    throw new ApiException("rate_limited", "This invite link has reached its limit for now");
}

/**
 * Attribute `input.wallet` to the code's owner, once. Returns the stored referral (an earlier one
 * if there is one). Throws 404 for an unknown code, 409 for an ended campaign, 429 over a cap;
 * those write nothing, so a later valid link can still count.
 */
export async function claimReferral(env: Env, input: ClaimInput): Promise<ReferralView> {
  const earlier = await existingReferral(env, input.wallet);
  if (earlier) return earlier;
  const code = await codeRow(env, input.code);
  if (!code) throw new ApiException("not_found", "Unknown invite code");

  const reason = await rejectReason(env, input, code.wallet);
  if (reason) {
    log("info", "referral rejected", { reason, code: code.code });
    return insertReferral(env, input, code, "rejected", reason);
  }
  if (code.campaign) {
    const campaign = await campaignById(env, code.campaign);
    if (!campaign || !campaignLive(campaign)) {
      throw new ApiException("conflict", "This invite campaign has ended");
    }
    await checkCampaignCaps(env, code.wallet, campaign);
  }
  await rateLimit(
    env,
    `ref:burst:${code.wallet}`,
    REFERRER_BURST_PER_MINUTE,
    60,
    "This invite link is busy, try again in a minute",
  );
  await rateLimit(
    env,
    `ref:day:${code.wallet}`,
    REFERRALS_PER_REFERRER_PER_DAY,
    86_400,
    "This invite link has reached its limit for today",
  );
  return insertReferral(env, input, code, "pending", null);
}

// ---------- qualification and rewards ----------

interface Qualified {
  referred: string;
  referrer: string;
  code: string;
  campaign: string | null;
  qualifying_ticket: string;
}

/**
 * Qualify pending referrals whose referred wallet now has an indexed ticket. `wallets` limits it
 * to those wallets (queue consumer, /me); without it, the oldest few pending ones that have a ticket (cron). Safe to run
 * any number of times: a row leaves `pending` once, and rewards are keyed by the referred wallet.
 */
export async function qualifyReferrals(env: Env, wallets?: string[]): Promise<number> {
  if (wallets && !wallets.length) return 0;
  const t = now();
  const scope = wallets
    ? `referred IN (${wallets.map(() => "?").join(",")})`
    : `referred IN (SELECT referred FROM referrals p WHERE status = 'pending' AND first_seen > ${t - 7 * 86_400}
         AND EXISTS (SELECT 1 FROM tickets x WHERE x.owner = p.referred AND x.entry_slot IS NOT NULL)
         ORDER BY first_seen LIMIT ${CRON_QUALIFY_ROWS})`;
  const first =
    "SELECT t.address FROM tickets t WHERE t.owner = referrals.referred AND t.entry_slot IS NOT NULL ORDER BY t.entry_slot LIMIT 1";
  const due = `r.status = 'pending' AND r.${scope} AND EXISTS (${first.replaceAll("referrals.", "r.")})`;
  // One D1 batch is one transaction: the reward row is written together with the status change,
  // so a referral can never end up qualified without its reward (and never twice).
  const [, res] = await env.DB.batch<Qualified>([
    env.DB.prepare(
      `INSERT INTO referral_rewards (id, referrer, referred, created_at)
       SELECT 'referral:' || r.referred, r.referrer, r.referred, ? FROM referrals r WHERE ${due}
       ON CONFLICT DO NOTHING`,
    ).bind(t, ...(wallets ?? [])),
    env.DB.prepare(
      `UPDATE referrals SET status = 'qualified', qualified_at = ?, qualifying_ticket = (${first})
       WHERE status = 'pending' AND ${scope} AND EXISTS (${first})
       RETURNING referred, referrer, code, campaign, qualifying_ticket`,
    ).bind(t, ...(wallets ?? [])),
  ]);
  const rows = res?.results ?? [];
  if (!rows.length) return 0;
  await sendRewards(
    env,
    rows.map((r) => `referral:${r.referred}`),
  );
  const relayer = env.HOT_KEY ? (await getHotKey(env)).address : null;
  // Each check is a D1 call; the rest are checked when their referrer next qualifies someone.
  for (const referrer of [...new Set(rows.map((r) => r.referrer))].slice(0, MAX_FLAG_CHECKS))
    await flagIfSuspicious(env, referrer, relayer);
  return rows.length;
}

/** A qualified referral always has a reward row; this repairs any that lost it (rows from before the batch). */
export async function backfillRewards(env: Env): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO referral_rewards (id, referrer, referred, created_at)
     SELECT 'referral:' || r.referred, r.referrer, r.referred, COALESCE(r.qualified_at, ?) FROM referrals r
     WHERE r.status = 'qualified' AND NOT EXISTS (SELECT 1 FROM referral_rewards w WHERE w.referred = r.referred)
     LIMIT 20 ON CONFLICT DO NOTHING`,
  )
    .bind(now())
    .run();
}

/** Send ReferralQualified for unsent rewards (given ids, or the oldest 20). Marks them sent. */
export async function sendRewards(env: Env, ids?: string[]): Promise<number> {
  const scope = ids ? `w.id IN (${ids.map(() => "?").join(",")})` : "1 = 1";
  const { results } = await env.DB.prepare(
    `SELECT w.id, w.referrer, w.referred, w.created_at, r.code, r.campaign, r.qualifying_ticket
     FROM referral_rewards w JOIN referrals r ON r.referred = w.referred
     WHERE w.sent_at IS NULL AND ${scope} ORDER BY w.created_at LIMIT 20`,
  )
    .bind(...(ids ?? []))
    .all<{
      id: string;
      referrer: string;
      referred: string;
      created_at: number;
      code: string;
      campaign: string | null;
      qualifying_ticket: string;
    }>();
  if (!results.length) return 0;
  const events: SafecrackEvent[] = results.map((r) => ({
    id: r.id,
    type: "ReferralQualified",
    version: 1,
    occurredAt: new Date(r.created_at * 1000).toISOString(),
    source: "app",
    data: {
      referrer: r.referrer,
      referred: r.referred,
      code: r.code,
      campaign: r.campaign,
      ticket: r.qualifying_ticket,
    },
  }));
  try {
    await env.EVENTS.send({ events });
  } catch (err) {
    // Left unsent: the cron job tries again. Consumers dedupe on the id if both get through.
    log("error", "referral reward send failed", { err: String(err), count: events.length });
    return 0;
  }
  const t = now();
  await env.DB.batch(
    results.map((r) =>
      env.DB.prepare("UPDATE referral_rewards SET sent_at = ? WHERE id = ?").bind(t, r.id),
    ),
  );
  return results.length;
}

/**
 * Flag a referrer whose qualified players all share one IP bucket, or whose qualifying tickets
 * were all paid for by one other wallet (not the player, not our relayer). For review only.
 */
export async function flagIfSuspicious(
  env: Env,
  referrer: string,
  relayer: string | null,
): Promise<void> {
  const [buckets, payers] = await env.DB.batch<{
    n: number;
    distinct_n: number;
    top: string | null;
  }>([
    env.DB.prepare(
      `SELECT COUNT(*) AS n, COUNT(DISTINCT ip_bucket) AS distinct_n, MAX(ip_bucket) AS top
       FROM referrals WHERE referrer = ? AND status = 'qualified'`,
    ).bind(referrer),
    env.DB.prepare(
      `SELECT COUNT(*) AS n, COUNT(DISTINCT t.payer) AS distinct_n, MAX(t.payer) AS top
       FROM referrals r JOIN tickets t ON t.address = r.qualifying_ticket
       WHERE r.referrer = ? AND r.status = 'qualified' AND t.payer IS NOT NULL AND t.payer != t.owner
         AND t.payer != ?`,
    ).bind(referrer, relayer ?? ""),
  ]);
  const b = buckets?.results[0];
  const p = payers?.results[0];
  const total = b?.n ?? 0;
  let reason: string | null = null;
  let details: unknown = null;
  if (total >= FLAG_MIN_PLAYERS && b?.distinct_n === 1) {
    reason = "one_ip_bucket";
    details = { players: total, bucket: b.top };
  } else if (total >= FLAG_MIN_PLAYERS && p && p.n === total && p.distinct_n === 1) {
    reason = "one_funding_wallet";
    details = { players: total, payer: p.top };
  }
  if (!reason) return;
  await env.DB.prepare(
    "INSERT INTO referral_flags (referrer, reason, details, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
  )
    .bind(referrer, reason, JSON.stringify(details), now())
    .run();
}

/** XP for the referrer when someone they invited qualifies, and the most referrals that pay it. */
export const REFERRAL_XP = 50;
export const REFERRAL_XP_MAX_GRANTS = 20;

/**
 * Grant referrers XP for ReferralQualified events. Goes in progression's ledger the way a quest
 * claim does (source "quest", which a refold keeps and sums into xp_quests), keyed by the referred
 * wallet, so a second delivery changes nothing. Badges are not granted here: progression derives
 * them from play, and a refold would delete one added from outside.
 *
 * Three D1 calls for the whole list, however long it is (the queue hands over up to 20 events and
 * a Worker gets 50 subrequests): one batch of every insert and total update, one read of the new
 * totals, one batch of level updates. Returns how many events granted XP.
 */
export async function grantReferralXpMany(env: Env, events: SafecrackEvent[]): Promise<number> {
  const qualified = events.flatMap((e) => (e.type === "ReferralQualified" ? [e] : []));
  if (!qualified.length) return 0;
  const referrers = [...new Set(qualified.map((e) => e.data.referrer))];
  const quests =
    "(SELECT COALESCE(SUM(amount), 0) FROM xp_ledger WHERE wallet = ? AND source = 'quest')";
  const results = await env.DB.batch([
    ...qualified.map((e) =>
      env.DB.prepare(
        `INSERT INTO xp_ledger (id, wallet, source, source_id, amount, reason, signature, rules_version, created_at)
         SELECT ?1 || ':quest:' || ?2, ?1, 'quest', ?2, ?3, 'invited a friend who played', NULL, ?4, ?5
         WHERE (SELECT COUNT(*) FROM xp_ledger WHERE wallet = ?1 AND source_id LIKE 'referral.%') < ?6
         ON CONFLICT(id) DO NOTHING RETURNING id`,
      ).bind(
        e.data.referrer,
        `referral.${e.data.referred}`,
        REFERRAL_XP,
        RULES_VERSION,
        Math.floor(Date.parse(e.occurredAt) / 1000) || now(),
        REFERRAL_XP_MAX_GRANTS,
      ),
    ),
    // After every insert, so each referrer's totals see all of their new rows.
    ...referrers.map((referrer) =>
      env.DB.prepare(
        `UPDATE player_progress SET xp_quests = ${quests}, xp_total = xp_derived + ${quests}, updated_at = ?
         WHERE wallet = ? AND xp_quests IS NOT ${quests}`,
      ).bind(referrer, referrer, now(), referrer, referrer),
    ),
  ]);
  const paid = qualified.filter((_, i) => (results[i]?.results?.length ?? 0) > 0);
  if (!paid.length) return 0;
  const granted = new Set(paid.map((e) => e.data.referrer));
  const who = [...granted];
  const totals = await env.DB.prepare(
    `SELECT wallet, xp_total FROM player_progress WHERE wallet IN (${who.map(() => "?").join(",")})`,
  )
    .bind(...who)
    .all<{ wallet: string; xp_total: number }>();
  if (totals.results.length) {
    await env.DB.batch(
      totals.results.map((r) =>
        env.DB.prepare(
          "UPDATE player_progress SET level = ?1 WHERE wallet = ?2 AND level IS NOT ?1",
        ).bind(levelForXp(r.xp_total), r.wallet),
      ),
    );
  }
  return paid.length;
}

/** One event's worth of {@link grantReferralXpMany}: true when it granted XP. */
export async function grantReferralXp(env: Env, e: SafecrackEvent): Promise<boolean> {
  return (await grantReferralXpMany(env, [e])) > 0;
}

/**
 * Queue consumer: a confirmed ticket may qualify its owner's referral, and a qualified referral
 * pays its XP. Both are safe to repeat (the queue delivers at least once).
 */
export async function referralConsumer(events: SafecrackEvent[], env: Env): Promise<void> {
  if (env.FEATURE_REFERRALS !== "on") return;
  const owners = new Set<string>();
  for (const e of events) if (e.type === "TicketConfirmed") owners.add(e.data.owner);
  await grantReferralXpMany(env, events);
  if (owners.size) await qualifyReferrals(env, [...owners].slice(0, 90));
}

/** Cron safety net (every 10 minutes): qualify what the queue missed, resend unsent rewards. */
export const referralsJob = {
  name: "referrals",
  async run(env: Env, _ctx: ExecutionContext, scheduledTime: number): Promise<void> {
    if (env.FEATURE_REFERRALS !== "on") return;
    if (Math.floor(scheduledTime / 60_000) % 10 !== 0) return;
    await qualifyReferrals(env);
    await backfillRewards(env);
    await sendRewards(env);
  },
};

// ---------- analytics ----------

export interface InviteStats {
  code: string;
  /** Totals only: why an invite didn't count stays private so nobody can tune around the checks. */
  counts: Record<"pending" | "qualified" | "rejected", number>;
  campaigns: {
    id: string;
    name: string;
    code: string;
    pending: number;
    qualified: number;
    live: boolean;
  }[];
}

export async function inviteStats(env: Env, wallet: string): Promise<InviteStats> {
  const code = await codeFor(env, wallet, null);
  const [byStatus, byCampaign] = await env.DB.batch<{
    status: string;
    reason: string | null;
    campaign: string | null;
    n: number;
  }>([
    env.DB.prepare(
      "SELECT status, NULL AS reason, NULL AS campaign, COUNT(*) AS n FROM referrals WHERE referrer = ? GROUP BY status",
    ).bind(wallet),
    env.DB.prepare(
      "SELECT status, NULL AS reason, campaign, COUNT(*) AS n FROM referrals WHERE referrer = ? AND campaign IS NOT NULL GROUP BY campaign, status",
    ).bind(wallet),
  ]);
  const counts = { pending: 0, qualified: 0, rejected: 0 };
  for (const r of byStatus?.results ?? []) {
    counts[r.status as keyof typeof counts] += r.n;
  }
  const codes = await env.DB.prepare(
    `SELECT k.code, c.id, c.name, c.starts_at, c.ends_at, c.daily_cap, c.total_cap FROM referral_codes k
     JOIN referral_campaigns c ON c.id = k.campaign WHERE k.wallet = ? ORDER BY c.starts_at DESC LIMIT 20`,
  )
    .bind(wallet)
    .all<Campaign & { code: string }>();
  const campaigns = codes.results.map((c) => {
    const rows = (byCampaign?.results ?? []).filter((r) => r.campaign === c.id);
    const n = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
    return {
      id: c.id,
      name: c.name,
      code: c.code,
      pending: n("pending"),
      qualified: n("qualified"),
      live: campaignLive(c),
    };
  });
  return { code, counts, campaigns };
}
