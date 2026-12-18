// Owned by workstream: ai-market-community. Stores the day's trending terms (F7.4.03) and reads
// them back. Counting is plain code (terms.ts); the model never sees these rows.
import type { TopicView, TrendingTopicsResponse } from "@safecrack/shared";
import { scoreText } from "../safety/heuristics";
import { SAFETY_THRESHOLDS } from "@safecrack/shared/safety";
import type { Env } from "../lib/env";
import { aiDeps } from "../aimarket/gateway";
import { parseJsonObject } from "../aimarket/validate";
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
    .all<{
      day: string;
      term: string;
      posts: number;
      label: string | null;
      blurb: string | null;
    }>();
  const topics: TopicView[] = results.map((r) => ({
    term: r.term,
    posts: r.posts,
    ...(r.label ? { label: r.label } : {}),
    ...(r.blurb ? { blurb: r.blurb } : {}),
  }));
  return { scope, day: results[0]?.day ?? "", topics };
}

export const NAMED_KEY = "topics:named";
export const TOPICS_REST_KEY = "topics:rest";
/** A budget "no" parks the step for this long: one write per 15 minutes, not one per tick. */
const REST_SECS = 900;
export const NAME_MAX_NEURONS = 20;
const NAMED_TOPICS = 3;
const LINK_OR_HANDLE = /https?:\/\/|www\.|@[a-z0-9_]{2,}|\b[1-9A-HJ-NP-Za-km-z]{32,44}\b|\d/i;

/** Params: 1 day. The top terms of the public scope that have no name yet, unless today's try is done. */
export const UNNAMED_SQL = `SELECT term, posts FROM topic_trends
  WHERE scope = 'public' AND day = ?1 AND rank <= ${NAMED_TOPICS} AND label IS NULL
    AND NOT EXISTS (SELECT 1 FROM ai_job_state WHERE name = '${NAMED_KEY}' AND value = ?1)
  ORDER BY rank`;

export interface UnnamedTerm {
  term: string;
  posts: number;
}

/** The model only gets the counted terms: no post text, no author. */
export function nameMessages(terms: UnnamedTerm[]) {
  return [
    {
      role: "system" as const,
      content:
        'You give short names to discussion topics for a prediction game community. You get a JSON list of terms with post counts. Reply with JSON only: {"topics":[{"term": the term unchanged, "label": 2 to 4 words, "blurb": one plain sentence under 100 characters about why people might be talking about it}]}. Describe, never predict. No numbers, no links, no names.',
    },
    { role: "user" as const, content: JSON.stringify(terms) },
  ];
}

export interface TopicName {
  term: string;
  label: string;
  blurb: string;
}

/** Keep only entries for the terms we asked about, short, clean and free of numbers and links. */
export function validateNames(raw: unknown, terms: UnnamedTerm[]): TopicName[] {
  const list = (raw as { topics?: unknown } | null)?.topics;
  if (!Array.isArray(list)) return [];
  const asked = new Set(terms.map((t) => t.term));
  const out: TopicName[] = [];
  for (const e of list) {
    const { term, label, blurb } = (e ?? {}) as Record<string, unknown>;
    if (typeof term !== "string" || !asked.has(term) || out.some((o) => o.term === term)) continue;
    if (typeof label !== "string" || typeof blurb !== "string") continue;
    const l = label.trim();
    const b = blurb.trim();
    if (l.length < 2 || l.length > 40 || b.length < 3 || b.length > 140) continue;
    if (LINK_OR_HANDLE.test(`${l} ${b}`)) continue;
    if (scoreText(`${l} ${b}`, { isNewAccount: false }).score >= SAFETY_THRESHOLDS.hold) continue;
    out.push({ term, label: l, blurb: b });
  }
  return out;
}

/**
 * Ask for names for the day's top terms, once. The try is recorded whatever happens, so a model
 * that is down or wrong costs one call a day, not one a tick. D1 calls: 1 plus the gateway's own.
 */
export async function nameTopics(
  env: Env,
  terms: UnnamedTerm[],
  day: string,
  now: number,
): Promise<number> {
  const res = await aiDeps.runAi(env, {
    bucket: "community",
    messages: nameMessages(terms),
    maxNeurons: NAME_MAX_NEURONS,
    maxTokens: 220,
    json: true,
  });
  // A resting budget is not a try: park the step for a while instead of marking the day done.
  if (!res.ok && res.reason !== "model_error") {
    await env.DB.prepare(
      `INSERT INTO ai_job_state (name, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
      .bind(TOPICS_REST_KEY, String(now + REST_SECS), now)
      .run();
    return 0;
  }
  const names = res.ok ? validateNames(parseJsonObject(res.text), terms) : [];
  await env.DB.batch([
    ...names.map((n) =>
      env.DB.prepare(
        `UPDATE topic_trends SET label = ?3, blurb = ?4 WHERE scope = 'public' AND day = ?1 AND term = ?2`,
      ).bind(day, n.term, n.label, n.blurb),
    ),
    env.DB.prepare(
      `INSERT INTO ai_job_state (name, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(NAMED_KEY, day, now),
  ]);
  return names.length;
}
