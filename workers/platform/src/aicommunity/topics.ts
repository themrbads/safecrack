// Owned by workstream: ai-market-community. Stores the day's trending terms (F7.4.03) and reads
// them back. Counting is plain code (terms.ts); the model never sees these rows.
import type { TopicView, TrendingTopicsResponse } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { topTerms } from "./terms";

export const TOPICS_KEPT = 10;

/** Statements that replace one scope's terms for one day. Empty days still clear old rows. */
export function topicStatements(
  env: Pick<Env, "DB">,
  scope: string,
  day: string,
  texts: string[],
  minPosts: number,
): D1PreparedStatement[] {
  const terms = topTerms(texts, TOPICS_KEPT, minPosts);
  return [
    env.DB.prepare(`DELETE FROM topic_trends WHERE scope = ?1 AND day = ?2`).bind(scope, day),
    ...terms.map((t, i) =>
      env.DB.prepare(
        `INSERT INTO topic_trends (scope, day, term, posts, rank) VALUES (?1, ?2, ?3, ?4, ?5)`,
      ).bind(scope, day, t.term, t.posts, i + 1),
    ),
  ];
}

/** The newest day's terms for a scope. One indexed read. */
export async function latestTopics(
  env: Pick<Env, "DB">,
  scope: string,
): Promise<TrendingTopicsResponse> {
  const { results } = await env.DB.prepare(
    `SELECT day, term, posts, label, blurb FROM topic_trends
     WHERE scope = ?1 AND day = (SELECT MAX(day) FROM topic_trends WHERE scope = ?1)
     ORDER BY rank LIMIT ?2`,
  )
    .bind(scope, TOPICS_KEPT)
    .all<{ day: string; term: string; posts: number; label: string | null; blurb: string | null }>();
  const topics: TopicView[] = results.map((r) => ({
    term: r.term,
    posts: r.posts,
    ...(r.label ? { label: r.label } : {}),
    ...(r.blurb ? { blurb: r.blurb } : {}),
  }));
  return { scope, day: results[0]?.day ?? "", topics };
}
