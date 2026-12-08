// Owned by workstream: discussions. Feeds, search and the bookmarks list. Every list is one
// indexed query, then blocked, muted and held rows are taken out for the viewer.
import {
  DISCUSSION_LIMITS as L,
  type FeedTab,
  type PostPage,
  parseScope,
  ulidFloor,
} from "@safecrack/shared/discussions";
import { ApiException } from "../lib/errors";
import { deps } from "./deps";
import {
  chunks,
  COLS,
  type DiscussionEnv,
  filterForViewer,
  PCOLS,
  type PostRow,
  page,
  placeholders,
  toViews,
} from "./rows";

/** Bigger than any ULID, so the first page needs no special case. */
const TOP = "~";
const FOLLOWING_WINDOW_MS = 72 * 3600 * 1000;

async function finish(
  env: DiscussionEnv,
  raw: PostRow[],
  viewer: string | undefined,
  limit: number = page,
): Promise<PostPage> {
  const more = raw.length > limit;
  const kept = await filterForViewer(env, raw.slice(0, limit), viewer);
  return {
    items: await toViews(env, kept, viewer),
    nextCursor: more ? (raw[limit - 1]?.id ?? null) : null,
  };
}

// The first page of the public Recent feed for signed-out readers is the busiest read; keep it
// 15 s in this isolate (the Cache API does nothing on *.workers.dev).
const FEED_CACHE_MS = 15_000;
let publicCache: { at: number; rows: PostRow[] } | null = null;
const rankedCache = new Map<string, { at: number; rows: PostRow[] }>();
export const clearFeedCache = () => {
  publicCache = null;
  rankedCache.clear();
};

async function recentRows(
  env: DiscussionEnv,
  scope: { kind: string; id: string },
  viewer: string | undefined,
  cursor: string | undefined,
): Promise<PostRow[]> {
  const cacheable = !viewer && !cursor && scope.kind === "public";
  if (cacheable && publicCache && Date.now() - publicCache.at < FEED_CACHE_MS) {
    return publicCache.rows;
  }
  const { results } = await env.DB.prepare(
    `SELECT ${COLS} FROM posts
     WHERE scope_kind = ? AND scope_id = ? AND parent_id IS NULL AND id < ?
       AND deleted_at IS NULL AND removed_at IS NULL AND (held = 0 OR author = ?)
     ORDER BY id DESC LIMIT ?`,
  )
    .bind(scope.kind, scope.id, cursor ?? TOP, viewer ?? "", page + 1)
    .all<PostRow>();
  if (cacheable) publicCache = { at: Date.now(), rows: results };
  return results;
}

async function rankedRows(
  env: DiscussionEnv,
  kind: "trending" | "popular",
  scope: string,
): Promise<PostRow[]> {
  const hit = rankedCache.get(`${kind}:${scope}`);
  if (hit && Date.now() - hit.at < FEED_CACHE_MS) return hit.rows;
  const { results } = await env.DB.prepare(
    `SELECT ${PCOLS} FROM post_trending t JOIN posts p ON p.id = t.post_id
     WHERE t.kind = ? AND t.scope = ? AND p.deleted_at IS NULL AND p.removed_at IS NULL
       AND p.held = 0
     ORDER BY t.score DESC, t.post_id DESC LIMIT 30`, // the job keeps the top 30 per scope
  )
    .bind(kind, scope)
    .all<PostRow>();
  if (rankedCache.size > 200) rankedCache.clear();
  rankedCache.set(`${kind}:${scope}`, { at: Date.now(), rows: results });
  return results;
}

/** Posts by the wallets `viewer` follows, last 72 hours, no fan-out: chunks of 90 authors. */
async function followingRows(
  env: DiscussionEnv,
  viewer: string,
  cursor: string | undefined,
): Promise<PostRow[]> {
  const ids = await deps.followingIds(env, viewer);
  if (!ids.length) return [];
  const floor = ulidFloor(Date.now() - FOLLOWING_WINDOW_MS);
  const statements: D1PreparedStatement[] = [];
  for (const chunk of chunks(ids, 90)) {
    statements.push(
      env.DB.prepare(
        `SELECT ${COLS} FROM posts
         WHERE author IN (${placeholders(chunk.length)}) AND id < ? AND id > ?
           AND parent_id IS NULL AND scope_kind = 'public' AND held = 0
           AND deleted_at IS NULL AND removed_at IS NULL
         ORDER BY id DESC LIMIT ?`,
      ).bind(...chunk, cursor ?? TOP, floor, page + 1),
    );
  }
  const results = await env.DB.batch<PostRow>(statements);
  return results
    .flatMap((r) => r.results)
    .sort((a, b) => (a.id < b.id ? 1 : -1))
    .slice(0, page + 1);
}

export async function feed(
  env: DiscussionEnv,
  scope: string,
  tab: FeedTab,
  viewer: string | undefined,
  cursor: string | undefined,
): Promise<PostPage> {
  const s = parseScope(scope);
  if (!(await deps.canRead(env, viewer, { kind: s.kind, id: s.id || undefined }))) {
    throw new ApiException("not_found", "This feed isn't available");
  }
  if (tab === "trending" || tab === "popular") {
    // The ranked list is the same for everyone (15 s in this isolate); the cursor is the last post id seen.
    const all = await rankedRows(env, tab, scope);
    const at = cursor ? all.findIndex((r) => r.id === cursor) + 1 : 0;
    const part = all.slice(at, at + page + 1);
    return {
      items: await toViews(env, await filterForViewer(env, part.slice(0, page), viewer), viewer),
      nextCursor: part.length > page ? (part[page - 1]?.id ?? null) : null,
    };
  }
  if (tab === "following") {
    if (!viewer) throw new ApiException("unauthorized", "Sign in first");
    if (s.kind !== "public") throw new ApiException("bad_request", "Following is a public feed");
    return finish(env, await followingRows(env, viewer, cursor), viewer);
  }
  return finish(env, await recentRows(env, s, viewer, cursor), viewer);
}

/**
 * Newest posts across several scopes (social-graph's community feed, F4.4.09). The caller has
 * already checked membership; this still applies blocks, mutes and held rules for `viewer`.
 */
export async function scopedRecentPosts(
  env: DiscussionEnv,
  opts: { scopes: string[]; viewer?: string; cursor?: string; limit?: number },
): Promise<PostPage> {
  const limit = Math.min(opts.limit ?? page, page);
  const parsed = opts.scopes.slice(0, 50).map(parseScope);
  if (!parsed.length) return { items: [], nextCursor: null };
  const statements = parsed.map((s) =>
    env.DB.prepare(
      `SELECT ${COLS} FROM posts
       WHERE scope_kind = ? AND scope_id = ? AND parent_id IS NULL AND id < ?
         AND deleted_at IS NULL AND removed_at IS NULL AND held = 0
       ORDER BY id DESC LIMIT ?`,
    ).bind(s.kind, s.id, opts.cursor ?? TOP, limit + 1),
  );
  const rows = (await env.DB.batch<PostRow>(statements))
    .flatMap((r) => r.results)
    .sort((a, b) => (a.id < b.id ? 1 : -1))
    .slice(0, limit + 1);
  return finish(env, rows, opts.viewer, limit);
}

// ---------------------------------------------------------------------------------------------
// Search (FTS5, public posts only; posts_fts never holds held, deleted or private rows)

/** Each word becomes a quoted FTS5 phrase ("" escapes a quote); the last one matches prefixes. */
export function ftsQuery(words: string[]): string {
  return words
    .map((w, i) => {
      const quoted = `"${w.replace(/"/g, '""')}"`;
      return i === words.length - 1 && w.length >= 2 ? `${quoted}*` : quoted;
    })
    .join(" ");
}

export async function searchPosts(
  env: DiscussionEnv,
  q: string,
  viewer: string | undefined,
  cursor: string | undefined,
): Promise<{ items: PostPage["items"]; nextCursor: string | null }> {
  const parts = q.split(/\s+/).filter(Boolean).slice(0, 8);
  const handles = parts
    .filter((p) => /^@[a-z0-9_]{3,20}$/i.test(p))
    .map((p) => p.slice(1).toLowerCase());
  const words = parts
    .filter((p) => !p.startsWith("@"))
    // Keep letters and digits only; FTS5 syntax characters never reach MATCH unquoted anyway.
    .map((p) => p.replace(/[^\p{L}\p{N}_]+/gu, " ").trim())
    .flatMap((p) => p.split(" "))
    .filter(Boolean);
  let author: string | undefined;
  if (handles.length) {
    author = (await deps.walletsByHandles(env, handles.slice(0, 1))).get(handles[0] as string);
    if (!author) return { items: [], nextCursor: null };
  }
  if (!words.length && !author) return { items: [], nextCursor: null };
  const before = cursor ? Number(cursor) : Number.MAX_SAFE_INTEGER;
  let raw: (PostRow & { seq: number })[];
  if (words.length) {
    const { results } = await env.DB.prepare(
      `SELECT ${PCOLS} FROM posts_fts f JOIN posts p ON p.seq = f.rowid
       WHERE posts_fts MATCH ? AND f.rowid < ? ${author ? "AND p.author = ?" : ""}
       ORDER BY f.rowid DESC LIMIT ?`,
    )
      .bind(ftsQuery(words), before, ...(author ? [author] : []), page + 1)
      .all<PostRow>();
    raw = results;
  } else {
    const { results } = await env.DB.prepare(
      `SELECT ${COLS} FROM posts WHERE author = ? AND seq < ? AND scope_kind = 'public'
         AND held = 0 AND deleted_at IS NULL AND removed_at IS NULL
       ORDER BY id DESC LIMIT ?`,
    )
      .bind(author, before, page + 1)
      .all<PostRow>();
    raw = results;
  }
  const more = raw.length > page;
  const kept = await filterForViewer(env, raw.slice(0, page), viewer);
  return {
    items: await toViews(env, kept, viewer),
    nextCursor: more ? String(raw[page - 1]?.seq) : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Bookmarks list (owner only). Cursor: "<created_at>.<post_id>".

export async function bookmarkPage(
  env: DiscussionEnv,
  wallet: string,
  cursor: string | undefined,
): Promise<PostPage> {
  const [ts, pid] = cursor ? cursor.split(".") : [String(Number.MAX_SAFE_INTEGER), TOP];
  const { results: marks } = await env.DB.prepare(
    `SELECT post_id, created_at FROM bookmarks
     WHERE wallet = ? AND (created_at < ? OR (created_at = ? AND post_id < ?))
     ORDER BY created_at DESC, post_id DESC LIMIT ?`,
  )
    .bind(wallet, Number(ts), Number(ts), pid, page + 1)
    .all<{ post_id: string; created_at: number }>();
  const more = marks.length > page;
  const ids = marks.slice(0, page).map((m) => m.post_id);
  const rows = ids.length
    ? (
        await env.DB.prepare(`SELECT ${COLS} FROM posts WHERE id IN (${placeholders(ids.length)})`)
          .bind(...ids)
          .all<PostRow>()
      ).results
    : [];
  const order = new Map(ids.map((id, i) => [id, i]));
  rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  // A bookmark stays, but a post that became private to someone else, held or blocked doesn't show.
  const visible = await filterForViewer(env, rows, wallet);
  // One canRead per community, not per post.
  const allowed = new Map<string, boolean>();
  for (const r of visible) {
    const k = `${r.scope_kind}:${r.scope_id}`;
    if (r.scope_kind !== "public" && !allowed.has(k)) {
      allowed.set(
        k,
        await deps.canRead(env, wallet, { kind: r.scope_kind as "community", id: r.scope_id }),
      );
    }
  }
  const readable = visible.filter(
    (r) => r.scope_kind === "public" || allowed.get(`${r.scope_kind}:${r.scope_id}`),
  );
  const last = marks[page - 1];
  return {
    items: await toViews(env, readable, wallet),
    nextCursor: more && last ? `${last.created_at}.${last.post_id}` : null,
  };
}

export const SEARCH_LIMIT = L.searchPerMinute;

// ---------------------------------------------------------------------------------------------
// Posts by id (for AI search: Vectorize answers with ids, D1 decides what the viewer may read)

/**
 * The readable posts among `ids`, in the order given. Held, deleted and removed posts, blocked
 * and muted authors and scopes the viewer can't read are dropped, whatever an index remembers.
 */
export async function postsByIds(
  env: DiscussionEnv,
  ids: string[],
  viewer: string | undefined,
): Promise<PostPage["items"]> {
  const unique = [...new Set(ids)].slice(0, 40);
  if (!unique.length) return [];
  const { results } = await env.DB.prepare(
    `SELECT ${COLS} FROM posts
     WHERE id IN (${unique.map(() => "?").join(",")})
       AND held = 0 AND deleted_at IS NULL AND removed_at IS NULL`,
  )
    .bind(...unique)
    .all<PostRow>();
  const order = new Map(unique.map((id, i) => [id, i]));
  const rows = results.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const visible = await filterForViewer(env, rows, viewer);
  const allowed = new Map<string, boolean>();
  for (const r of visible) {
    const k = `${r.scope_kind}:${r.scope_id}`;
    if (r.scope_kind !== "public" && !allowed.has(k)) {
      allowed.set(
        k,
        await deps.canRead(env, viewer, { kind: r.scope_kind as "community", id: r.scope_id }),
      );
    }
  }
  const readable = visible.filter(
    (r) => r.scope_kind === "public" || allowed.get(`${r.scope_kind}:${r.scope_id}`),
  );
  return toViews(env, readable, viewer);
}
