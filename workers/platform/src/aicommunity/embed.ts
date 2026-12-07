// Owned by workstream: ai-market-community. Keeping the Vectorize index `safecrack-posts` in step
// with public posts (F7.4.07, ADR 0026 decision 7). The index holds an id and `{postId, scope,
// createdAt}` per post: no text and no wallet. Three rules keep it safe:
//   - only public, readable posts go in (held, deleted, removed, sanctioned authors never do);
//   - a search re-reads every hit from D1 and re-checks it for the viewer, so a stale vector can
//     never show a post (see search.ts);
//   - a slow sweep takes out vectors whose post was held, deleted or removed, and the oldest ones
//     once the index is past `INDEX_KEEP_SEQ` posts, so it stays under the free dimension limit.
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { aiDeps } from "../aimarket/gateway";
import { cleanPostText } from "./sanitize";

export const EMBED_BATCH = 10;
/** bge-small-en-v1.5. */
export const EMBED_DIMENSIONS = 384;
/** Neurons one batch may use (about 1 in practice; the gateway's `embed` bucket is the stop). */
export const EMBED_MAX_NEURONS = 5;
/** Vectors kept: only posts within this many `seq` numbers of the newest (10,000 x 384 = 3.84 M). */
export const INDEX_KEEP_SEQ = 10_000;
export const SWEEP_PAGE = 200;
export const CURSOR_KEY = "embed:cursor";
export const SWEEP_KEY = "embed:sweep";
export const EMBED_REST_KEY = "embed:rest";
/** A budget "no" parks embedding for this long. */
const REST_SECS = 900;
/** Shorter than this is a greeting, not something to search for. */
const MIN_CHARS = 12;

/** Params: 1 now, 2 limit. Posts after the cursor, oldest first. */
export const EMBED_SQL = `SELECT p.seq AS seq, p.id AS id, p.scope_kind AS scope,
    p.created_at AS createdAt, p.body AS body
  FROM posts p
  WHERE p.seq > COALESCE((SELECT CAST(value AS INTEGER) FROM ai_job_state WHERE name = '${CURSOR_KEY}'), 0)
    AND p.scope_kind = 'public' AND p.held = 0 AND p.deleted_at IS NULL AND p.removed_at IS NULL
    AND p.body != ''
    AND p.author NOT IN (SELECT wallet FROM sanctions
                         WHERE lifted_at IS NULL AND (expires_at IS NULL OR expires_at > ?1)
                           AND scope IN ('global', 'public'))
  ORDER BY p.seq ASC LIMIT ?2`;

export interface EmbedRow {
  seq: number;
  id: string;
  scope: string;
  createdAt: number;
  body: string;
}

export interface VectorizeLike {
  upsert(
    vectors: { id: string; values: number[]; metadata?: Record<string, string | number> }[],
  ): Promise<unknown>;
  deleteByIds(ids: string[]): Promise<unknown>;
}

const upsertState = (env: Pick<Env, "DB">, name: string, value: string, now: number) =>
  env.DB.prepare(
    `INSERT INTO ai_job_state (name, value, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(name, value, now);

/**
 * Embed one batch and write it to the index. Returns how many posts were indexed (0 when the
 * model is resting or down: the cursor stays and the next tick tries again).
 * D1 calls: 1 (the write) plus the gateway's own. Subrequests: 1 model call and 1 Vectorize call.
 */
export async function embedBatch(env: Env, rows: EmbedRow[], now: number): Promise<number> {
  const index = env.VECTORIZE as unknown as VectorizeLike | undefined;
  if (!index || !rows.length) return 0;
  const usable = rows
    .map((r) => ({ row: r, text: cleanPostText(r.body) }))
    .filter((r) => r.text.length >= MIN_CHARS);
  const last = rows[rows.length - 1] as EmbedRow;
  if (!usable.length) {
    // Nothing worth indexing in this page: just move on.
    await upsertState(env, CURSOR_KEY, String(last.seq), now).run();
    return 0;
  }
  const res = await aiDeps.embed(env, {
    bucket: "embed",
    texts: usable.map((u) => u.text),
    maxNeurons: EMBED_MAX_NEURONS,
  });
  if (!res.ok) {
    // Budget empty or the gateway is off: park embedding for a while (one row, not one per tick).
    if (res.reason !== "model_error") {
      await upsertState(env, EMBED_REST_KEY, String(now + REST_SECS), now).run();
    }
    return 0;
  }
  if (res.vectors.length !== usable.length) return 0;
  if (res.vectors.some((v) => v.length !== EMBED_DIMENSIONS)) {
    log("error", "aicommunity.embed_dimensions", { got: res.vectors[0]?.length });
    return 0;
  }
  await index.upsert(
    usable.map((u, i) => ({
      id: u.row.id,
      values: res.vectors[i] as number[],
      metadata: { postId: u.row.id, scope: u.row.scope, createdAt: u.row.createdAt },
    })),
  );
  await env.DB.batch([
    ...usable.map((u) =>
      env.DB.prepare(
        `INSERT INTO post_vectors (post_id, seq, scope, embedded_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (post_id) DO UPDATE SET embedded_at = excluded.embedded_at`,
      ).bind(u.row.id, u.row.seq, u.row.scope, now),
    ),
    upsertState(env, CURSOR_KEY, String(last.seq), now),
  ]);
  return usable.length;
}

/**
 * Look at the next page of indexed posts and remove the ones that should no longer be findable.
 * D1 calls: 2 (read a page, write the cursor and the deletes together). Subrequests: 0 or 1.
 */
export async function sweepIndex(env: Env, now: number): Promise<number> {
  const index = env.VECTORIZE as unknown as VectorizeLike | undefined;
  if (!index) return 0;
  const [cursorRow, newest] = await env.DB.batch([
    env.DB.prepare(`SELECT value FROM ai_job_state WHERE name = ?1`).bind(SWEEP_KEY),
    env.DB.prepare(`SELECT value FROM ai_job_state WHERE name = ?1`).bind(CURSOR_KEY),
  ]);
  const from = Number((cursorRow?.results?.[0] as { value?: string } | undefined)?.value ?? 0);
  const head = Number((newest?.results?.[0] as { value?: string } | undefined)?.value ?? 0);
  const { results } = await env.DB.prepare(
    `SELECT pv.post_id AS id, pv.seq AS seq,
       CASE WHEN p.id IS NULL OR p.held = 1 OR p.deleted_at IS NOT NULL OR p.removed_at IS NOT NULL
              OR pv.seq < ?3 THEN 1 ELSE 0 END AS stale
     FROM post_vectors pv LEFT JOIN posts p ON p.id = pv.post_id
     WHERE pv.seq > ?1 ORDER BY pv.seq ASC LIMIT ?2`,
  )
    .bind(from, SWEEP_PAGE, head - INDEX_KEEP_SEQ)
    .all<{ id: string; seq: number; stale: number }>();
  const stale = results.filter((r) => r.stale === 1).map((r) => r.id);
  if (stale.length) await index.deleteByIds(stale);
  // A short page means the sweep reached the end: start again from the oldest next time.
  const next = results.length < SWEEP_PAGE ? 0 : (results[results.length - 1]?.seq ?? 0);
  await env.DB.batch([
    upsertState(env, SWEEP_KEY, String(next), now),
    ...stale.map((id) => env.DB.prepare(`DELETE FROM post_vectors WHERE post_id = ?1`).bind(id)),
  ]);
  return stale.length;
}
