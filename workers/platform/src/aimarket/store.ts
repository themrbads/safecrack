// Owned by workstream: ai-market-community. Reads and writes of market_summaries.
import {
  type BriefText,
  type BriefTier,
  isBigMove,
  MARKET_ASSETS,
  type MarketAsset,
  type MarketBriefView,
  type MarketFacts,
  type SummarySource,
} from "@safecrack/shared";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import type { AnchorRound } from "./facts";
import { factsHash } from "./facts";
import { templateBrief } from "./template";

/** Which rounds may get an AI brief: the big moves first, then the first round of each hour. */
export function tierOf(facts: MarketFacts, lockTs: number): BriefTier {
  if (facts.volatility.label === "wild" || isBigMove(facts.asset, facts.change.m15)) return "big";
  return lockTs % 3600 < 900 ? "hourly" : "normal";
}

/**
 * Write the template brief for each asset of one round. First writer wins (ON CONFLICT DO NOTHING),
 * so running the job twice, or two isolates at once, leaves one row per asset per round.
 * D1 calls: 1.
 */
export async function writeTemplates(
  env: Pick<Env, "DB">,
  anchor: AnchorRound,
  facts: Map<MarketAsset, MarketFacts>,
  now: number,
): Promise<number> {
  const stmts: D1PreparedStatement[] = [];
  for (const [asset, f] of facts) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO market_summaries (asset, round, round_id, lock_ts, source, tier, facts_json,
           facts_hash, text_json, model, neurons, created_at)
         VALUES (?1, ?2, ?3, ?4, 'template', ?5, ?6, ?7, ?8, NULL, 0, ?9)
         ON CONFLICT (asset, round) DO NOTHING`,
      ).bind(
        asset,
        anchor.round,
        anchor.roundId,
        anchor.lockTs,
        tierOf(f, anchor.lockTs),
        JSON.stringify(f),
        await factsHash(f),
        JSON.stringify(templateBrief(f)),
        now,
      ),
    );
  }
  if (!stmts.length) return 0;
  const res = await env.DB.batch(stmts);
  return res.reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
}

interface SummaryRow {
  asset: string;
  round_id: number | null;
  source: SummarySource;
  facts_json: string;
  text_json: string;
  created_at: number;
  upgraded_at: number | null;
}

export function viewOf(row: SummaryRow): MarketBriefView | null {
  try {
    const facts = JSON.parse(row.facts_json) as MarketFacts;
    const text = JSON.parse(row.text_json) as BriefText;
    return {
      asset: facts.asset,
      roundId: row.round_id,
      source: row.source,
      headline: text.headline,
      bullets: text.bullets,
      volatility: text.volatility,
      caveat: text.caveat,
      asOf: facts.asOf,
      updatedAt: row.upgraded_at ?? row.created_at,
      price: facts.price,
      change: facts.change,
    };
  } catch (err) {
    log("warn", "aimarket.bad_row", { asset: row.asset, err: String(err) });
    return null;
  }
}

/** The newest brief for each asset (or only `only`). One batch, indexed reads. */
export async function latestBriefs(
  env: Pick<Env, "DB">,
  only?: MarketAsset,
): Promise<MarketBriefView[]> {
  const assets = only ? [only] : MARKET_ASSETS;
  const res = await env.DB.batch(
    assets.map((a) =>
      env.DB.prepare(
        `SELECT asset, round_id, source, facts_json, text_json, created_at, upgraded_at
         FROM market_summaries WHERE asset = ?1 ORDER BY lock_ts DESC LIMIT 1`,
      ).bind(a),
    ),
  );
  const out: MarketBriefView[] = [];
  for (const r of res) {
    const row = (r.results?.[0] ?? null) as SummaryRow | null;
    const view = row ? viewOf(row) : null;
    if (view) out.push(view);
  }
  return out;
}
