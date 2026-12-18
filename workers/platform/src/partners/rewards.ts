// Owned by workstream: partners. Rewards for "played the sponsored vault" and "won it": XP and a
// badge, handed to progression as external events with deterministic ids
// (`partner:<campaign>:<wallet>:<played|won>`), so a replay is a no-op. No money or tokens ever
// leave the Worker (ADR 0030). The partner never learns who earned one.
import { type RewardConfig, rewardEventId } from "@safecrack/shared/partners";
import type { Env } from "../lib/env";
import { parseRewards } from "./campaigns";

const PAGE = 25;

interface Candidate {
  campaign: string;
  wallet: string;
  kind: "played" | "won";
  rewards: string;
  slug: string;
  at: number;
}

/**
 * One pass: finds up to PAGE (campaign, wallet, kind) with a ticket in the sponsored pool and no
 * reward sent yet, then writes the progression events and the "sent" marks in one batch. Two D1
 * calls. Returns events written. Safe to run twice: both inserts are idempotent.
 */
export async function runRewardPass(env: Env, now: number, page = PAGE): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT campaign, wallet, kind, rewards, slug, at FROM (
       SELECT c.id AS campaign, t.owner AS wallet, 'played' AS kind, c.rewards, p.slug,
              MIN(t.entry_at) AS at
         FROM partner_campaigns c
         JOIN partners p ON p.id = c.partner_id AND p.status = 'approved'
         JOIN tickets t ON t.pool = c.pool AND t.owner IS NOT NULL
                       AND t.entry_at >= c.starts_at AND t.entry_at < c.ends_at
        WHERE c.status = 'active' AND c.rewards != '{}'
          AND NOT EXISTS (SELECT 1 FROM partner_rewards_sent s
                           WHERE s.campaign_id = c.id AND s.wallet = t.owner AND s.kind = 'played')
        GROUP BY c.id, t.owner
       UNION ALL
       SELECT c.id, t.owner, 'won', c.rewards, p.slug, MIN(t.entry_at)
         FROM partner_campaigns c
         JOIN partners p ON p.id = c.partner_id AND p.status = 'approved'
         JOIN tickets t ON t.pool = c.pool AND t.owner IS NOT NULL AND t.outcome = 'won'
                       AND t.entry_at >= c.starts_at AND t.entry_at < c.ends_at
        WHERE c.status = 'active' AND c.rewards != '{}'
          AND NOT EXISTS (SELECT 1 FROM partner_rewards_sent s
                           WHERE s.campaign_id = c.id AND s.wallet = t.owner AND s.kind = 'won')
        GROUP BY c.id, t.owner
     ) LIMIT ?1`,
  )
    .bind(page)
    .all<Candidate>();
  if (!results.length) return 0;
  const stmts: D1PreparedStatement[] = [];
  let events = 0;
  for (const r of results) {
    const cfg: RewardConfig = parseRewards(r.rewards);
    const part = cfg[r.kind];
    stmts.push(
      env.DB.prepare(
        "INSERT OR IGNORE INTO partner_rewards_sent (campaign_id, wallet, kind, sent_at) VALUES (?1, ?2, ?3, ?4)",
      ).bind(r.campaign, r.wallet, r.kind, now),
    );
    // A kind with nothing configured is still marked sent, so it isn't looked at again.
    if (part.xp <= 0 && !part.badge) continue;
    events += 1;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO progression_events (id, wallet, type, occurred_at, data, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(id) DO NOTHING`,
      ).bind(
        rewardEventId(r.campaign, r.wallet, r.kind),
        r.wallet,
        `partner.${r.kind}`,
        r.at ?? now,
        JSON.stringify({ campaign: r.campaign, partner: r.slug, xp: part.xp, badge: part.badge }),
        now,
      ),
    );
  }
  await env.DB.batch(stmts);
  return events;
}
