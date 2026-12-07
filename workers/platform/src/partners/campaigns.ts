// Owned by workstream: partners. Campaign requests, the admin step that creates the vault, the
// funding proof from the indexer, and the reward config. The Worker never moves money: a sponsored
// prize is the partner's wallet calling fund_pot, and `PotFunded` in chain_events is the proof
// (ADR 0030). A PotFunded from a wallet that isn't on the partner's team is never credited.
import {
  type CampaignRequest,
  type CampaignStatus,
  NO_REWARDS,
  OPEN_CAMPAIGN_STATUSES,
  PARTNER_LIMITS,
  type PublicCampaign,
  type RewardConfig,
  zRewardConfig,
} from "@safecrack/shared/partners";
import { nowSecs } from "../lib/db";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { audit, checkText, memberWallets, newId, type PartnerRow } from "./store";

export interface CampaignRow {
  id: string;
  partner_id: string;
  title: string;
  theme: string;
  starts_at: number;
  ends_at: number;
  funding_plan: string;
  pool: string | null;
  status: CampaignStatus;
  rewards: string;
  admin_note: string;
  created_at: number;
  updated_at: number;
  decided_by: string | null;
}

const DAY = 86_400;

export const parseRewards = (s: string): RewardConfig => {
  try {
    const r = zRewardConfig.safeParse(JSON.parse(s));
    return r.success ? r.data : NO_REWARDS;
  } catch {
    return NO_REWARDS;
  }
};

export async function campaignById(
  env: Pick<Env, "DB">,
  partnerId: string,
  id: string,
): Promise<CampaignRow | null> {
  return env.DB.prepare("SELECT * FROM partner_campaigns WHERE id = ?1 AND partner_id = ?2")
    .bind(id, partnerId)
    .first<CampaignRow>();
}

export async function listCampaigns(env: Pick<Env, "DB">, partnerId: string) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM partner_campaigns WHERE partner_id = ?1 ORDER BY created_at DESC LIMIT 50",
  )
    .bind(partnerId)
    .all<CampaignRow>();
  return results;
}

export async function requestCampaign(
  env: Env,
  p: PartnerRow,
  wallet: string,
  body: CampaignRequest,
  now = nowSecs(),
): Promise<CampaignRow> {
  if (p.status !== "approved") {
    throw new ApiException("forbidden", "Campaigns open once the partner is approved.");
  }
  if (body.startsAt < now - DAY || body.startsAt > now + PARTNER_LIMITS.startWithinDays * DAY) {
    throw new ApiException("bad_request", "Pick a start within the next 60 days.", {
      field: "startsAt",
    });
  }
  await checkText(env, wallet, [body.title, body.fundingPlan]);
  const id = newId("pc");
  const open = OPEN_CAMPAIGN_STATUSES.map((s) => `'${s}'`).join(",");
  // The 3-open cap is part of the INSERT, so two requests at once can't both slip under it.
  const res = await env.DB.prepare(
    `INSERT INTO partner_campaigns (id, partner_id, title, theme, starts_at, ends_at, funding_plan,
       status, rewards, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'requested', '{}', ?8, ?8
      WHERE (SELECT COUNT(*) FROM partner_campaigns WHERE partner_id = ?2 AND status IN (${open})) < ?9`,
  )
    .bind(
      id,
      p.id,
      body.title,
      body.theme,
      body.startsAt,
      body.startsAt + body.days * DAY,
      body.fundingPlan,
      now,
      PARTNER_LIMITS.openCampaigns,
    )
    .run();
  if (res.meta.changes === 0) {
    throw new ApiException(
      "conflict",
      `You can have ${PARTNER_LIMITS.openCampaigns} campaigns open at once.`,
    );
  }
  await audit(env, p.id, wallet, "campaign_request", id, now);
  return (await campaignById(env, p.id, id)) as CampaignRow;
}

export async function cancelCampaign(
  env: Env,
  p: PartnerRow,
  wallet: string,
  id: string,
  now = nowSecs(),
): Promise<void> {
  // Only a request can be withdrawn; once the vault exists an admin ends it.
  const res = await env.DB.prepare(
    `UPDATE partner_campaigns SET status = 'cancelled', updated_at = ?3
      WHERE id = ?1 AND partner_id = ?2 AND status = 'requested'`,
  )
    .bind(id, p.id, now)
    .run();
  if (res.meta.changes === 0)
    throw new ApiException("conflict", "Only a request can be cancelled.");
  await audit(env, p.id, wallet, "campaign_cancel", id, now);
}

export async function setRewards(
  env: Env,
  p: PartnerRow,
  wallet: string,
  id: string,
  rewards: RewardConfig,
  now = nowSecs(),
): Promise<void> {
  await checkText(env, wallet, [rewards.played.badge, rewards.won.badge]);
  const res = await env.DB.prepare(
    `UPDATE partner_campaigns SET rewards = ?3, updated_at = ?4
      WHERE id = ?1 AND partner_id = ?2 AND status IN ('requested', 'active')`,
  )
    .bind(id, p.id, JSON.stringify(rewards), now)
    .run();
  if (res.meta.changes === 0) throw new ApiException("not_found", "Not available");
  await audit(env, p.id, wallet, "rewards", id, now);
}

// ---------- admin ----------

export async function adminDecideCampaign(
  env: Env,
  admin: string,
  id: string,
  decision: "activate" | "reject" | "end",
  opts: { pool?: string; note: string },
  now = nowSecs(),
): Promise<CampaignRow> {
  const row = await env.DB.prepare(
    `SELECT c.*, p.status AS partner_status FROM partner_campaigns c
       JOIN partners p ON p.id = c.partner_id WHERE c.id = ?1`,
  )
    .bind(id)
    .first<CampaignRow & { partner_status: string }>();
  if (!row) throw new ApiException("not_found", "No such campaign");
  const from: CampaignStatus = decision === "end" ? "active" : "requested";
  if (row.status !== from) {
    throw new ApiException("conflict", `A ${row.status} campaign can't be ${decision}d.`);
  }
  const to: CampaignStatus =
    decision === "activate" ? "active" : decision === "reject" ? "rejected" : "ended";
  if (decision === "activate") {
    if (row.partner_status !== "approved") {
      throw new ApiException("conflict", "The partner isn't approved.");
    }
    if (!opts.pool) throw new ApiException("bad_request", "Give the pool address of the vault.");
    // The vault must exist in the indexer's read model: no pointing a campaign at a made-up pool.
    const pool = await env.DB.prepare("SELECT address FROM pools WHERE address = ?1")
      .bind(opts.pool)
      .first();
    if (!pool) throw new ApiException("bad_request", "That pool is not indexed yet.");
  }
  try {
    await env.DB.prepare(
      `UPDATE partner_campaigns SET status = ?2, pool = COALESCE(?3, pool), admin_note = ?4,
         decided_by = ?5, updated_at = ?6 WHERE id = ?1 AND status = ?7`,
    )
      .bind(
        id,
        to,
        decision === "activate" ? (opts.pool ?? null) : null,
        opts.note,
        admin,
        now,
        from,
      )
      .run();
  } catch (err) {
    if (String(err).includes("UNIQUE")) {
      throw new ApiException("conflict", "That pool already belongs to another campaign.");
    }
    throw err;
  }
  await audit(env, row.partner_id, admin, `campaign_${decision}`, id, now);
  return (await campaignById(env, row.partner_id, id)) as CampaignRow;
}

export async function adminCampaignQueue(env: Env, status: CampaignStatus = "requested") {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.partner_id, p.slug, p.name, c.title, c.theme, c.starts_at, c.ends_at,
        c.funding_plan, c.status, c.pool
       FROM partner_campaigns c JOIN partners p ON p.id = c.partner_id
      WHERE c.status = ?1 ORDER BY c.created_at LIMIT 50`,
  )
    .bind(status)
    .all();
  return results;
}

// ---------- funding proof ----------

export interface FundingRow {
  signature: string;
  funder: string;
  amount: string;
  at: string;
  /** Explorer link, devnet. */
  url: string;
}

const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

/**
 * PotFunded events on the campaign's pool from wallets on the partner's team. A PotFunded from
 * anybody else is somebody else's gift to the pot and is not credited to the partner.
 */
export async function fundingProof(
  env: Env,
  p: PartnerRow,
  c: Pick<CampaignRow, "pool">,
): Promise<{ total: string; rows: FundingRow[] }> {
  if (!c.pool) return { total: "0", rows: [] };
  const wallets = await memberWallets(env, p.id);
  if (!wallets.length) return { total: "0", rows: [] };
  const marks = wallets.map((_, i) => `?${i + 2}`).join(",");
  const { results } = await env.DB.prepare(
    `SELECT signature, occurred_at,
        json_extract(envelope, '$.data.funder') AS funder,
        json_extract(envelope, '$.data.amount') AS amount
       FROM chain_events
      WHERE type = 'PotFunded' AND pool = ?1
        AND json_extract(envelope, '$.data.funder') IN (${marks})
      ORDER BY slot DESC LIMIT 50`,
  )
    .bind(c.pool, ...wallets)
    .all<{ signature: string; occurred_at: string; funder: string; amount: string }>();
  let total = 0n;
  const rows = results.map((r) => {
    total += BigInt(r.amount ?? 0);
    return {
      signature: r.signature,
      funder: r.funder,
      amount: String(r.amount),
      at: r.occurred_at,
      url: explorer(r.signature),
    };
  });
  return { total: total.toString(), rows };
}

/** Funded totals for several campaigns of one partner in one read (public page, no wallets out). */
export async function fundedByPool(
  env: Env,
  p: PartnerRow,
  pools: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!pools.length) return out;
  const wallets = await memberWallets(env, p.id);
  if (!wallets.length) return out;
  const a = pools.map((_, i) => `?${i + 1}`).join(",");
  const b = wallets.map((_, i) => `?${pools.length + i + 1}`).join(",");
  const { results } = await env.DB.prepare(
    `SELECT pool, SUM(CAST(json_extract(envelope, '$.data.amount') AS INTEGER)) AS amount
       FROM chain_events
      WHERE type = 'PotFunded' AND pool IN (${a}) AND json_extract(envelope, '$.data.funder') IN (${b})
      GROUP BY pool`,
  )
    .bind(...pools, ...wallets)
    .all<{ pool: string; amount: number }>();
  for (const r of results) out.set(r.pool, String(r.amount));
  return out;
}

// ---------- public ----------

/** Campaigns a visitor may see: active or ended ones with a vault, never requests. */
export async function publicCampaigns(env: Env, p: PartnerRow): Promise<PublicCampaign[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, title, pool, starts_at, ends_at, status FROM partner_campaigns
      WHERE partner_id = ?1 AND status IN ('active', 'ended') AND pool IS NOT NULL
      ORDER BY starts_at DESC LIMIT 10`,
  )
    .bind(p.id)
    .all<Pick<CampaignRow, "id" | "title" | "pool" | "starts_at" | "ends_at" | "status">>();
  const funded = await fundedByPool(
    env,
    p,
    results.map((r) => r.pool as string),
  );
  const ann = await env.DB.prepare(
    `SELECT title, body, COALESCE(decided_at, created_at) AS at FROM partner_announcements
      WHERE partner_id = ?1 AND status = 'approved' ORDER BY decided_at DESC LIMIT 1`,
  )
    .bind(p.id)
    .first<{ title: string; body: string; at: number }>();
  return results.map((r, i) => ({
    id: r.id,
    title: r.title,
    pool: r.pool,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    status: r.status,
    funded: funded.get(r.pool as string) ?? "0",
    // The newest approved announcement rides with the newest campaign.
    announcement: i === 0 && ann ? ann : null,
  }));
}
