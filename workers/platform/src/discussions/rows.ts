// Owned by workstream: discussions. Post rows, who may see them, and rows -> API views.
import {
  DISCUSSION_LIMITS,
  type PostView,
  type ReactionKind,
  scopeString,
} from "@safecrack/shared/discussions";
import type { Env } from "../lib/env";
import { cardFor } from "../profiles/cards";
import { ApiException } from "../lib/errors";
import { deps } from "./deps";

export interface DiscussionEnv extends Env {
  /** R2 bucket safecrack-files; absent until the orchestrator creates it (HUMAN-NEEDED H-W3). */
  FILES?: R2Bucket;
  /** "on" opens the discussion API. Anything else: 404. */
  FEATURE_DISCUSSIONS?: string;
  /** "on" (and FILES bound) allows image uploads. */
  FEATURE_DISCUSSION_IMAGES?: string;
  ADMIN_WALLETS?: string;
}

export interface PostRow {
  seq: number;
  id: string;
  author: string;
  scope_kind: string;
  scope_id: string;
  root_id: string;
  parent_id: string | null;
  depth: number;
  reply_to: string | null;
  quote_id: string | null;
  body: string;
  attachments: string;
  ticket_ref: string | null;
  round_ref: string | null;
  reply_count: number;
  comment_count: number;
  reaction_count: number;
  reaction_counts: string;
  repost_count: number;
  held: number;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
  removed_at: number | null;
}

/** Every column a view needs (never removed_body or client_id). */
export const COLS = `seq, id, author, scope_kind, scope_id, root_id, parent_id, depth, reply_to,
  quote_id, body, attachments, ticket_ref, round_ref, reply_count, comment_count, reaction_count,
  reaction_counts, repost_count, held, created_at, edited_at, deleted_at, removed_at`;

/** Same, prefixed for joins. */
export const PCOLS = COLS.split(",")
  .map((c) => `p.${c.trim()}`)
  .join(", ");

export const page = DISCUSSION_LIMITS.pageSize;
export const NOT_AVAILABLE = "This post isn't available";
export const notAvailable = () => new ApiException("not_found", NOT_AVAILABLE);

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(",");
export { placeholders };

/** D1 binds at most 100 values per statement: split long IN lists. */
export function chunks<T>(list: T[], size = 90): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export const scopeOf = (r: Pick<PostRow, "scope_kind" | "scope_id">) =>
  scopeString(r.scope_kind, r.scope_id);
export const scopeRef = (r: Pick<PostRow, "scope_kind" | "scope_id">) =>
  ({ kind: r.scope_kind, id: r.scope_id || undefined }) as {
    kind: "public" | "community";
    id?: string;
  };
export const isGone = (r: PostRow) => r.deleted_at !== null || r.removed_at !== null;

export async function getRow(env: Env, id: string): Promise<PostRow | null> {
  return env.DB.prepare(`SELECT ${COLS} FROM posts WHERE id = ?`).bind(id).first<PostRow>();
}

/**
 * The row if `viewer` may see it: held posts are the author's alone, private scopes need the
 * scope's read policy, and blocked pairs never see each other. Otherwise "not available".
 */
export async function visibleRow(
  env: Env,
  id: string,
  viewer: string | undefined,
): Promise<PostRow> {
  const row = await getRow(env, id);
  if (!row) throw notAvailable();
  if (row.held && row.author !== viewer) throw notAvailable();
  if (!(await deps.canRead(env, viewer, scopeRef(row)))) throw notAvailable();
  if (viewer && viewer !== row.author) {
    const blocked = await deps.blockedSet(env, viewer);
    if (blocked.has(row.author)) throw notAvailable();
  }
  return row;
}

/** Remove rows `viewer` must not see in a list (blocked or muted authors, others' held posts). */
export async function filterForViewer(
  env: Env,
  rows: PostRow[],
  viewer: string | undefined,
): Promise<PostRow[]> {
  if (!viewer) return rows.filter((r) => !r.held);
  const [blocked, muted] = await Promise.all([
    deps.blockedSet(env, viewer),
    deps.mutedSet(env, viewer, "feed"),
  ]);
  return rows.filter(
    (r) =>
      (!r.held || r.author === viewer) &&
      (r.author === viewer || (!blocked.has(r.author) && !muted.has(r.author))),
  );
}

interface MyState {
  reactions: Map<string, ReactionKind>;
  bookmarks: Set<string>;
  reposts: Set<string>;
}

async function myState(env: Env, viewer: string, ids: string[]): Promise<MyState> {
  const s: MyState = { reactions: new Map(), bookmarks: new Set(), reposts: new Set() };
  if (!ids.length) return s;
  const statements: D1PreparedStatement[] = [];
  for (const part of chunks(ids, 90)) {
    const q = placeholders(part.length);
    for (const table of ["reactions", "bookmarks", "reposts"]) {
      const cols = table === "reactions" ? "post_id, kind" : "post_id";
      statements.push(
        env.DB.prepare(`SELECT ${cols} FROM ${table} WHERE wallet = ? AND post_id IN (${q})`).bind(
          viewer,
          ...part,
        ),
      );
    }
  }
  const res = await env.DB.batch(statements);
  const part = (i: number) => res.filter((_, j) => j % 3 === i).flatMap((x) => x.results);
  const [r, b, p] = [{ results: part(0) }, { results: part(1) }, { results: part(2) }];
  for (const x of (r?.results ?? []) as { post_id: string; kind: ReactionKind }[]) {
    s.reactions.set(x.post_id, x.kind);
  }
  for (const x of (b?.results ?? []) as { post_id: string }[]) s.bookmarks.add(x.post_id);
  for (const x of (p?.results ?? []) as { post_id: string }[]) s.reposts.add(x.post_id);
  return s;
}

function stateOf(r: PostRow): PostView["state"] {
  if (r.removed_at !== null) return "removed";
  if (r.deleted_at !== null) return "deleted";
  return r.held ? "held" : "ok";
}

/**
 * Rows -> views in three reads at most: profile cards (one IN query), quoted posts, and the
 * viewer's own reaction, bookmark and repost (one batch). `children` attaches thread previews.
 */
export async function toViews(
  env: Env,
  rows: PostRow[],
  viewer: string | undefined,
  children: Map<string, PostRow[]> = new Map(),
): Promise<PostView[]> {
  const all = [...rows, ...[...children.values()].flat()];
  const quoteIds = [...new Set(all.flatMap((r) => (r.quote_id ? [r.quote_id] : [])))];
  let quotes: PostRow[] = [];
  if (quoteIds.length) {
    const res = await env.DB.batch<PostRow>(
      chunks(quoteIds).map((part) =>
        env.DB.prepare(`SELECT ${COLS} FROM posts WHERE id IN (${placeholders(part.length)})`).bind(
          ...part,
        ),
      ),
    );
    const results = res.flatMap((x) => x.results);
    // Quotes only ever point at public posts; still drop anything this viewer can't see.
    quotes = await filterForViewer(
      env,
      results.filter((q) => q.scope_kind === "public"),
      viewer,
    );
  }
  const everyone = [...all, ...quotes];
  const wallets = everyone.flatMap((r) => (r.reply_to ? [r.author, r.reply_to] : [r.author]));
  const [cards, my] = await Promise.all([
    deps.getProfileCards(env, wallets, viewer),
    viewer
      ? myState(
          env,
          viewer,
          everyone.map((r) => r.id),
        )
      : Promise.resolve(null),
  ]);
  const card = (w: string) => cards.get(w) ?? cardFor(w, null, viewer);
  const quoteById = new Map(quotes.map((q) => [q.id, q]));

  const one = (r: PostRow, withQuote: boolean): PostView => {
    const gone = isGone(r);
    const v: PostView = {
      id: r.id,
      author: card(r.author),
      mine: viewer === r.author,
      scope: scopeOf(r),
      rootId: r.root_id,
      parentId: r.parent_id,
      depth: r.depth,
      replyTo: r.reply_to ? card(r.reply_to) : null,
      quoteId: r.quote_id,
      body: gone ? "" : r.body,
      media: gone ? [] : (JSON.parse(r.attachments) as string[]),
      // The ticket account ties a hidden wallet to its posts: only its owner sees it then.
      ticket: gone || (card(r.author).walletHidden && viewer !== r.author) ? null : r.ticket_ref,
      round: gone ? null : r.round_ref,
      replyCount: r.reply_count,
      commentCount: r.comment_count,
      reactionCount: r.reaction_count,
      reactions: JSON.parse(r.reaction_counts) as PostView["reactions"],
      repostCount: r.repost_count,
      createdAt: r.created_at,
      editedAt: r.edited_at,
      state: stateOf(r),
    };
    if (withQuote && r.quote_id) {
      const q = quoteById.get(r.quote_id);
      v.quote = q ? one(q, false) : null;
    }
    if (my) {
      v.my = {
        reaction: my.reactions.get(r.id) ?? null,
        bookmarked: my.bookmarks.has(r.id),
        reposted: my.reposts.has(r.id),
      };
    }
    const kids = children.get(r.id);
    if (kids) v.children = kids.map((k) => one(k, true));
    return v;
  };
  return rows.map((r) => one(r, true));
}
