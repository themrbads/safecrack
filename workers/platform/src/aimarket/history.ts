// Owned by workstream: ai-market-community. Daily SOL and BTC closes from CoinGecko's public API
// (F7.2.04, 08). One fetch per asset per UTC day, stored in market_history, so readers and the
// brief job never call out. A failure just means briefs carry no history lines.
import type { MarketAsset } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { log } from "../lib/log";

const COIN_ID: Record<MarketAsset, string> = { SOL: "solana", BTC: "bitcoin" };
const DAY_MS = 86_400_000;
const HISTORY_DAYS = 31;
/** After a failed fetch, wait this long before trying again (CoinGecko rate-limits the free API). */
export const RETRY_AFTER_SECS = 30 * 60;

export interface CloseRow {
  day: string;
  close: number;
}

/**
 * CoinGecko `market_chart?interval=daily` returns `prices: [[ms, usd], ...]` with one point at
 * 00:00 UTC per day and a last point for "now". The 00:00 price on day D is the close of D - 1.
 * Points that are not on midnight (the live one) and malformed ones are skipped.
 */
export function closesFromChart(body: unknown): CloseRow[] {
  const prices = (body as { prices?: unknown } | null)?.prices;
  if (!Array.isArray(prices)) return [];
  const out = new Map<string, number>();
  for (const p of prices) {
    if (!Array.isArray(p)) continue;
    const [ts, price] = p as [unknown, unknown];
    if (typeof ts !== "number" || typeof price !== "number") continue;
    if (!(price > 0) || !Number.isFinite(price) || ts % DAY_MS !== 0) continue;
    out.set(new Date(ts - DAY_MS).toISOString().slice(0, 10), price);
  }
  return [...out].map(([day, close]) => ({ day, close })).sort((a, b) => (a.day < b.day ? -1 : 1));
}

/** Fetch one asset's daily closes. Null on any failure (never throws). */
export async function fetchCloses(
  env: Pick<Env, "COINGECKO_API_KEY">,
  asset: MarketAsset,
  send: typeof fetch = fetch,
) {
  const url = `https://api.coingecko.com/api/v3/coins/${COIN_ID[asset]}/market_chart?vs_currency=usd&days=${HISTORY_DAYS}&interval=daily`;
  try {
    const res = await send(url, {
      headers: {
        accept: "application/json",
        ...(env.COINGECKO_API_KEY ? { "x-cg-demo-api-key": env.COINGECKO_API_KEY } : {}),
      },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      log("warn", "aimarket.history_http", { asset, status: res.status });
      return null;
    }
    const closes = closesFromChart(await res.json());
    return closes.length ? closes : null;
  } catch (err) {
    log("warn", "aimarket.history_failed", { asset, err: String(err) });
    return null;
  }
}

/** Whether `asset` is due: not fetched for today's UTC date and not in a retry back-off. */
export function historyDue(
  state: Map<string, { value: string; updated_at: number }>,
  asset: MarketAsset,
  now: number,
): boolean {
  const today = new Date(now * 1000).toISOString().slice(0, 10);
  if (state.get(`history:${asset}`)?.value === today) return false;
  const failed = state.get(`history_retry:${asset}`);
  if (failed && now - failed.updated_at < RETRY_AFTER_SECS) return false;
  // Give the day a few minutes to roll over on CoinGecko's side.
  return now % 86_400 >= 600;
}

/** Upsert closes and mark the asset done for today (one D1 batch). */
export async function storeCloses(
  env: Pick<Env, "DB">,
  asset: MarketAsset,
  closes: CloseRow[],
  now: number,
): Promise<void> {
  const today = new Date(now * 1000).toISOString().slice(0, 10);
  const stmts = closes.map((c) =>
    env.DB.prepare(
      `INSERT INTO market_history (asset, day, close, fetched_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (asset, day) DO UPDATE SET close = ?3, fetched_at = ?4 WHERE close != ?3`,
    ).bind(asset, c.day, c.close, now),
  );
  stmts.push(
    env.DB.prepare(
      `INSERT INTO ai_job_state (name, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (name) DO UPDATE SET value = ?2, updated_at = ?3`,
    ).bind(`history:${asset}`, today, now),
  );
  await env.DB.batch(stmts);
}

export async function markHistoryFailed(
  env: Pick<Env, "DB">,
  asset: MarketAsset,
  now: number,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO ai_job_state (name, value, updated_at) VALUES (?1, 'fail', ?2)
     ON CONFLICT (name) DO UPDATE SET value = 'fail', updated_at = ?2`,
  )
    .bind(`history_retry:${asset}`, now)
    .run();
}
