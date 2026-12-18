// Owned by workstream: partners. Campaign counts (ADR 0032): counts only, never a player row.
//
// Views and link clicks are counted in the isolate that served them and written at most once a
// minute from that isolate (`bump`), as additions, so two isolates never overwrite each other.
// Tickets, players, sign-ups and pot added are rolled up by the cron job from the indexer's
// tables. Readers get rows through `maskDay`, which hides any cell under 5 players.
import { type DayCounts, maskDay } from "@safecrack/shared/partners";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import type { PartnerRow } from "./store";

const DAY = 86_400;
export const dayOf = (unix: number): string => new Date(unix * 1000).toISOString().slice(0, 10);

type Counter = "views" | "embed_views" | "link_clicks";
const FLUSH_EVERY_MS = 60_000;
/** Most partner/day keys one isolate holds before it drops the oldest (memory bound). */
const MAX_KEYS = 500;

const pending = new Map<string, number>();
let lastFlush = 0;

const keyOf = (partnerId: string, campaignId: string, day: string, field: Counter) =>
  `${partnerId}|${campaignId}|${day}|${field}`;

export function resetCounters(): void {
  pending.clear();
  lastFlush = 0;
}

/**
 * Count one view or click. No cookie, no IP, no wallet. Flushes to D1 at most once a minute per
 * isolate through `ctx.waitUntil`; counts held when an isolate is evicted are lost, which is fine
 * for numbers that are shown approximately.
 */
export function bump(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  partnerId: string,
  field: Counter,
  campaignId = "",
  now = Date.now(),
): void {
  const k = keyOf(partnerId, campaignId, dayOf(now / 1000), field);
  if (!pending.has(k) && pending.size >= MAX_KEYS) {
    const oldest = pending.keys().next().value as string;
    pending.delete(oldest);
  }
  pending.set(k, (pending.get(k) ?? 0) + 1);
  if (now - lastFlush >= FLUSH_EVERY_MS) {
    lastFlush = now;
    ctx.waitUntil(
      flush(env, now).catch((err) => log("warn", "partners.flush_failed", { err: String(err) })),
    );
  }
}

/** Writes the held counters as additions (one batch, one subrequest). */
export async function flush(env: Env, now = Date.now()): Promise<number> {
  if (pending.size === 0) return 0;
  const taken = [...pending.entries()];
  pending.clear();
  const stmts = taken.map(([k, n]) => {
    const [partnerId, campaignId, day, field] = k.split("|") as [string, string, string, Counter];
    return env.DB.prepare(
      `INSERT INTO partner_campaign_daily (partner_id, campaign_id, day, ${field}, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (partner_id, campaign_id, day) DO UPDATE SET ${field} = ${field} + excluded.${field},
         updated_at = excluded.updated_at`,
    ).bind(partnerId, campaignId, day, n, Math.floor(now / 1000));
  });
  try {
    await env.DB.batch(stmts);
  } catch (err) {
    // Put them back so the next flush tries again.
    for (const [k, n] of taken) pending.set(k, (pending.get(k) ?? 0) + n);
    throw err;
  }
  return taken.length;
}

/** The open campaign a view belongs to, if exactly one is live now; else the partner page row (''). */
export async function campaignForViews(env: Env, partnerId: string, now: number): Promise<string> {
  const { results } = await env.DB.prepare(
    `SELECT id FROM partner_campaigns
      WHERE partner_id = ?1 AND status = 'active' AND starts_at <= ?2 AND ends_at > ?2 LIMIT 2`,
  )
    .bind(partnerId, now)
    .all<{ id: string }>();
  return results.length === 1 ? (results[0] as { id: string }).id : "";
}

// ---------- rollup (cron, minute % 10) ----------

/** Active campaigns per tick; the least recently rolled up go first, so none starves. */
const ROLLUP_PAGE = 20;

/**
 * Recomputes today's tickets, players, sign-ups and pot added for each active campaign from the
 * indexer's read model, in at most two D1 calls: one to list campaigns, one batch of upserts.
 * Pot added counts only PotFunded from the partner owner's wallet (ADR 0030).
 */
export async function runRollup(env: Env, now: number): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.partner_id, c.pool FROM partner_campaigns c
       JOIN partners p ON p.id = c.partner_id
       LEFT JOIN partner_campaign_daily d
         ON d.partner_id = c.partner_id AND d.campaign_id = c.id AND d.day = ?1
      WHERE c.status = 'active' AND c.pool IS NOT NULL AND p.status = 'approved'
      ORDER BY COALESCE(d.updated_at, 0), c.id LIMIT ?2`,
  )
    .bind(dayOf(now), ROLLUP_PAGE)
    .all<{ id: string; partner_id: string; pool: string }>();
  if (!results.length) return 0;
  const from = now - (now % DAY);
  const to = from + DAY;
  const day = dayOf(now);
  const stmts = results.map((c) =>
    env.DB.prepare(
      `INSERT INTO partner_campaign_daily
         (partner_id, campaign_id, day, tickets, players, signups, pot_added, updated_at)
       SELECT ?1, ?2, ?3,
         (SELECT COUNT(*) FROM tickets WHERE pool = ?4 AND entry_at >= ?5 AND entry_at < ?6),
         (SELECT COUNT(DISTINCT owner) FROM tickets WHERE pool = ?4 AND entry_at >= ?5 AND entry_at < ?6),
         (SELECT COUNT(DISTINCT t.owner) FROM tickets t
           WHERE t.pool = ?4 AND t.entry_at >= ?5 AND t.entry_at < ?6
             AND NOT EXISTS (SELECT 1 FROM tickets o WHERE o.owner = t.owner AND o.entry_at < ?5)),
         COALESCE((SELECT SUM(CAST(json_extract(e.envelope, '$.data.amount') AS INTEGER))
                     FROM chain_events e
                    WHERE e.type = 'PotFunded' AND e.pool = ?4 AND e.occurred_at >= ?7 AND e.occurred_at < ?8
                      AND json_extract(e.envelope, '$.data.funder') IN
                          (SELECT wallet FROM partner_members WHERE partner_id = ?1 AND role = 'owner')), 0),
         ?9
       ON CONFLICT (partner_id, campaign_id, day) DO UPDATE SET
         tickets = excluded.tickets, players = excluded.players, signups = excluded.signups,
         pot_added = excluded.pot_added, updated_at = excluded.updated_at`,
    ).bind(
      c.partner_id,
      c.id,
      day,
      c.pool,
      from,
      to,
      new Date(from * 1000).toISOString(),
      new Date(to * 1000).toISOString(),
      now,
    ),
  );
  await env.DB.batch(stmts);
  return stmts.length;
}

// ---------- read ----------

interface DailyRow {
  day: string;
  views: number;
  embed_views: number;
  link_clicks: number;
  signups: number;
  tickets: number;
  players: number;
  pot_added: number;
}

/** Last `days` days for one campaign, with the small-count rule applied. Never carries a wallet. */
export async function campaignAnalytics(
  env: Env,
  p: PartnerRow,
  campaignId: string,
  days = 30,
): Promise<{ days: DayCounts[]; totals: Omit<DayCounts, "day"> }> {
  const since = dayOf(Date.now() / 1000 - days * DAY);
  const { results } = await env.DB.prepare(
    `SELECT day, views, embed_views, link_clicks, signups, tickets, players, pot_added
       FROM partner_campaign_daily
      WHERE partner_id = ?1 AND campaign_id IN (?2, '') AND day >= ?3 ORDER BY day`,
  )
    .bind(p.id, campaignId, since)
    .all<DailyRow & { campaign_id?: string }>();
  // The campaign row and the partner page row share a day; add them.
  const byDay = new Map<string, DailyRow>();
  for (const r of results) {
    const cur = byDay.get(r.day);
    if (!cur) byDay.set(r.day, { ...r });
    else {
      cur.views += r.views;
      cur.embed_views += r.embed_views;
      cur.link_clicks += r.link_clicks;
      cur.signups += r.signups;
      cur.tickets += r.tickets;
      cur.players += r.players;
      cur.pot_added += r.pot_added;
    }
  }
  const rows = [...byDay.values()].map((r) =>
    maskDay({
      day: r.day,
      views: r.views,
      embedViews: r.embed_views,
      linkClicks: r.link_clicks,
      signups: r.signups,
      tickets: r.tickets,
      players: r.players,
      potAdded: r.pot_added,
    }),
  );
  const sum = (f: (r: DayCounts) => number | null) => rows.reduce((a, r) => a + (f(r) ?? 0), 0);
  // Unique players across days can't be added (the same player returns), so the total is
  // the biggest single day, honest as a lower bound, and hidden like any cell under 5.
  const peak = Math.max(0, ...rows.map((r) => r.players ?? 0));
  return {
    days: rows,
    totals: {
      views: sum((r) => r.views),
      embedViews: sum((r) => r.embedViews),
      linkClicks: sum((r) => r.linkClicks),
      signups: sum((r) => r.signups),
      tickets: sum((r) => r.tickets),
      players: peak >= 5 ? peak : null,
      potAdded: String(rows.reduce((a, r) => a + BigInt(r.potAdded), 0n)),
    },
  };
}
