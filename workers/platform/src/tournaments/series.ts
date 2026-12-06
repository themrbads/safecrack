// Series and finals (ADR 0020 C). When a qualifier closes, its top N are copied once into
// tournament_qualifiers (one seat per wallet, the best rank kept). When the last qualifier of a
// series has closed, the final's entry list is filled from those seats. Every statement is an
// upsert, so a retried tick changes nothing.
import { TOURNAMENT_LIMITS } from "@safecrack/shared";
import type { Env } from "../lib/env";
import type { TournamentRow } from "./store";

export async function copyQualifiers(
  env: Pick<Env, "DB">,
  t: TournamentRow,
  now: number,
): Promise<{ finalSeeded: boolean }> {
  if (!t.series_id) return { finalSeeded: false };
  const series = await env.DB.prepare(
    "SELECT id, final_id, top_n FROM tournament_series WHERE id = ?1",
  )
    .bind(t.series_id)
    .first<{ id: string; final_id: string | null; top_n: number }>();
  if (!series || series.final_id === t.id) return { finalSeeded: false };
  const copy = env.DB.prepare(
    `INSERT INTO tournament_qualifiers (series_id, wallet, from_tournament, rank)
     SELECT ?1, wallet, ?2, rank FROM tournament_scores
      WHERE tournament_id = ?2 AND qualified = 1 AND rank BETWEEN 1 AND ?3
     ON CONFLICT (series_id, wallet) DO UPDATE SET
       from_tournament = CASE WHEN excluded.rank < rank THEN excluded.from_tournament ELSE from_tournament END,
       rank = MIN(rank, excluded.rank)`,
  ).bind(series.id, t.id, series.top_n);
  if (!series.final_id) {
    await copy.run();
    return { finalSeeded: false };
  }
  // The final fills up only once every qualifier has closed (step 1 done).
  const [, open] = await env.DB.batch([
    copy,
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM tournaments
        WHERE series_id = ?1 AND id <> ?2 AND id <> ?3 AND final_step < 1 AND status <> 'cancelled'`,
    ).bind(series.id, series.final_id, t.id),
  ]);
  if (((open?.results?.[0] as { n: number } | undefined)?.n ?? 1) > 0)
    return { finalSeeded: false };
  const cap = Math.min(series.top_n, TOURNAMENT_LIMITS.maxEntrants);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO tournament_entries (tournament_id, wallet, registered_at)
       SELECT ?2, wallet, ?3 FROM tournament_qualifiers WHERE series_id = ?1
        ORDER BY rank, wallet LIMIT ?4
       ON CONFLICT (tournament_id, wallet) DO NOTHING`,
    ).bind(series.id, series.final_id, now, cap),
    env.DB.prepare(
      `INSERT INTO tournament_scores (tournament_id, wallet, updated_at)
       SELECT tournament_id, wallet, ?2 FROM tournament_entries WHERE tournament_id = ?1
       ON CONFLICT (tournament_id, wallet) DO NOTHING`,
    ).bind(series.final_id, now),
    env.DB.prepare(
      `UPDATE tournaments SET entrants = (SELECT COUNT(*) FROM tournament_entries WHERE tournament_id = ?1),
              updated_at = ?2 WHERE id = ?1`,
    ).bind(series.final_id, now),
  ]);
  return { finalSeeded: true };
}
