// Owned by workstream: discussions. Writing posts and reading threads (ADR 0016).
//
// Counters (reply_count on the parent, comment_count on the post at the root, repost_count on a
// quoted post) count replies and quotes that are not held. They change in the same db.batch as
// the row they count, guarded by EXISTS so a skipped insert (double submit) changes nothing.
import {
  type CreatePost,
  checkBody,
  cleanBody,
  DISCUSSION_LIMITS as L,
  MEDIA_LIMITS,
  type PostView,
  parseScope,
  ulidFloor,
} from "@safecrack/shared/discussions";
import { nowSecs } from "../lib/db";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { rateLimit } from "../lib/rate-limit";
import {
  type ContentInfo,
  deps,
  notifySafe,
  type RefusalReason,
  registerContentAdapter,
  type ScopeRef,
} from "./deps";
import { clearFeedCache } from "./feed";
import {
  COLS,
  type DiscussionEnv,
  filterForViewer,
  getRow,
  isGone,
  NOT_AVAILABLE,
  notAvailable,
  type PostRow,
  page,
  placeholders,
  scopeRef,
  toViews,
  visibleRow,
} from "./rows";

/** What a handler needs from its ExecutionContext (Hono and the runtime type it differently). */
export type WaitUntil = { waitUntil(p: Promise<unknown>): void };

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ULID: 10 chars of time, 16 random. */
export function ulid(ms = Date.now()): string {
  const rand = crypto.getRandomValues(new Uint8Array(16));
  let tail = "";
  for (const b of rand) tail += CROCKFORD[b % 32];
  return ulidFloor(ms).slice(0, 10) + tail;
}

/** Account age decides the lower limits for brand-new wallets. */
export async function accountAgeSecs(env: DiscussionEnv, wallet: string): Promise<number> {
  const row = await env.DB.prepare("SELECT created_at FROM players WHERE wallet = ?")
    .bind(wallet)
    .first<{ created_at: number }>();
  return row ? nowSecs() - row.created_at : 0;
}

export async function hourlyLimit(
  env: DiscussionEnv,
  wallet: string,
  what: keyof typeof L.perHour,
  ageSecs: number,
): Promise<void> {
  const tier = ageSecs < L.newAccountSecs ? "new" : "normal";
  await rateLimit(
    env,
    `disc:${what}:${wallet}`,
    L.perHour[what][tier],
    3600,
    tier === "new"
      ? "New accounts can post a little less for their first hour"
      : "Slow down a little",
  );
}

/**
 * notify() calls per new post, shared by replies, mentions and community members (see afterPost):
 * a Worker invocation gets 50 subrequests and every notify() spends about 4.
 */
const NOTIFY_BUDGET = 6;

/** Taking things back (unreact, unrepost, bookmarks): 60 an hour, so a script can't spin the counters. */
export const toggleLimit = (env: DiscussionEnv, wallet: string) =>
  rateLimit(env, `disc:toggle:${wallet}`, 60, 3600, "Slow down a little");

const REFUSALS: Record<RefusalReason, string> = {
  blocked: NOT_AVAILABLE,
  privacy: NOT_AVAILABLE,
  sanctioned: "You can't post right now",
  rate: "Slow down a little",
  held: "Your last post is waiting for a moderator",
  guidelines: "Read and accept the community guidelines first",
};

/** Same mapping as moderation's assertAllowed(): a blocked pair never learns who blocked whom. */
function refuse(reason: RefusalReason): never {
  if (reason === "blocked" || reason === "privacy") throw notAvailable();
  if (reason === "rate") throw new ApiException("rate_limited", REFUSALS.rate);
  throw new ApiException("forbidden", REFUSALS[reason], { reason });
}

/** Statements that move a reply's or quote's counters by `d` (only while the row exists). */
function counterStatements(env: DiscussionEnv, r: PostRow, d: 1 | -1): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  if (r.parent_id) {
    out.push(
      env.DB.prepare(
        "UPDATE posts SET reply_count = MAX(reply_count + ?, 0) WHERE id = ? AND EXISTS (SELECT 1 FROM posts WHERE id = ?)",
      ).bind(d, r.parent_id, r.id),
      env.DB.prepare(
        "UPDATE posts SET comment_count = MAX(comment_count + ?, 0) WHERE id = ? AND EXISTS (SELECT 1 FROM posts WHERE id = ?)",
      ).bind(d, r.root_id, r.id),
    );
  }
  if (r.quote_id) {
    out.push(
      env.DB.prepare(
        "UPDATE posts SET repost_count = MAX(repost_count + ?, 0) WHERE id = ? AND EXISTS (SELECT 1 FROM posts WHERE id = ?)",
      ).bind(d, r.quote_id, r.id),
    );
  }
  return out;
}

async function verifyRefs(
  env: DiscussionEnv,
  author: string,
  ticket?: string,
  round?: string,
): Promise<void> {
  if (ticket) {
    const t = await env.DB.prepare("SELECT owner FROM tickets WHERE address = ?")
      .bind(ticket)
      .first<{ owner: string | null }>();
    if (!t || t.owner !== author) {
      throw new ApiException("bad_request", "You can only attach your own tickets");
    }
  }
  if (round) {
    const r = await env.DB.prepare("SELECT 1 AS x FROM rounds WHERE address = ?")
      .bind(round)
      .first();
    if (!r) throw new ApiException("bad_request", "That vault round doesn't exist");
  }
}

export const imagesOn = (env: DiscussionEnv) =>
  env.FEATURE_DISCUSSION_IMAGES === "on" && Boolean(env.FILES);

async function checkMedia(env: DiscussionEnv, author: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  if (!imagesOn(env)) throw new ApiException("bad_request", "Images are off for now");
  if (ids.length > L.maxImages) {
    throw new ApiException("bad_request", `At most ${L.maxImages} images in a post`);
  }
  const { results } = await env.DB.prepare(
    `SELECT id FROM media WHERE id IN (${placeholders(ids.length)}) AND owner = ?
     AND post_id IS NULL AND status = 'live'`,
  )
    .bind(...ids, author)
    .all<{ id: string }>();
  if (results.length !== new Set(ids).size) {
    throw new ApiException("bad_request", "Upload the image again");
  }
}

export interface CreateResult {
  post: PostView;
  created: boolean;
}

export async function createPost(
  env: DiscussionEnv,
  ctx: WaitUntil,
  author: string,
  input: CreatePost,
): Promise<CreateResult> {
  // Same client id again (a retry or a double tap): the post that already exists.
  const again = await env.DB.prepare(`SELECT ${COLS} FROM posts WHERE author = ? AND client_id = ?`)
    .bind(author, input.clientId)
    .first<PostRow>();
  if (again) return { post: (await toViews(env, [again], author))[0] as PostView, created: false };

  const body = cleanBody(input.body);
  const media = [...new Set(input.media ?? [])];
  const isReply = Boolean(input.parentId);
  const max = isReply ? L.replyChars : L.postChars;
  if (!body && !media.length) throw new ApiException("bad_request", "Write something first");
  if (body.length > max) throw new ApiException("bad_request", `At most ${max} characters`);
  const rules = checkBody(body);
  if (!rules.ok) throw new ApiException("bad_request", rules.message as string);

  // Where it goes: a reply inherits its parent's scope.
  let scope: ScopeRef;
  let parent: PostRow | null = null;
  if (input.parentId) {
    parent = await visibleRow(env, input.parentId, author);
    if (isGone(parent)) throw new ApiException("conflict", "That post was deleted");
    if (parent.held) throw new ApiException("conflict", "You can reply once the post is approved");
    scope = scopeRef(parent);
    const v = await deps.canInteract(env, author, parent.author, "reply");
    if (!v.ok) refuse(v.reason);
  } else {
    const s = parseScope(input.scope);
    scope = { kind: s.kind, id: s.id || undefined };
  }
  let quote: PostRow | null = null;
  if (input.quoteId) {
    // A quote counts on the public original, so it can only come from a public post.
    if (scope.kind !== "public") {
      throw new ApiException("bad_request", "Only public posts can quote");
    }
    quote = await visibleRow(env, input.quoteId, author);
    if (quote.scope_kind !== "public" || quote.held || isGone(quote)) {
      throw new ApiException("bad_request", "Only public posts can be quoted");
    }
    const v = await deps.canInteract(env, author, quote.author, "reply");
    if (!v.ok) refuse(v.reason);
  }

  // Cheap refusals first (duplicate, bad ticket, bad image, hourly limit): canPostIn spends one of
  // a new account's 3 daily hits, so none of those may reach it.
  if (body) {
    const dup = await env.DB.prepare(
      "SELECT 1 AS x FROM posts WHERE author = ? AND id > ? AND body = ? LIMIT 1",
    )
      .bind(author, ulidFloor(Date.now() - L.duplicateWindowSecs * 1000), body)
      .first();
    if (dup) throw new ApiException("conflict", "You already posted that");
  }
  await verifyRefs(env, author, input.ticket, input.round);
  await checkMedia(env, author, media);

  const age = await accountAgeSecs(env, author);
  await hourlyLimit(env, author, isReply ? "reply" : "post", age);

  const posted = await deps.canPostIn(env, author, scope, isReply ? "reply" : "post");
  if (!posted.ok) refuse(posted.reason);

  // No `links`: checkContent finds the links in the text itself, and passing them again counts twice.
  const content = await deps.checkContent(env, {
    wallet: author,
    scope,
    kind: isReply ? "reply" : "post",
    text: body,
  });
  if (content.verdict === "block") {
    throw new ApiException("bad_request", "This can't be posted. Check the community guidelines");
  }
  const held = content.verdict === "hold" || rules.hold ? 1 : 0;

  // Depth cap: a reply to a depth-4 reply sits next to it, labelled "in reply to".
  let parentId: string | null = null;
  let depth = 0;
  let replyTo: string | null = null;
  if (parent) {
    if (parent.depth >= L.maxDepth) {
      parentId = parent.parent_id;
      depth = L.maxDepth;
      replyTo = parent.author;
    } else {
      parentId = parent.id;
      depth = parent.depth + 1;
    }
  }
  const now = nowSecs();
  const id = ulid();
  const row: PostRow = {
    seq: 0,
    id,
    author,
    scope_kind: scope.kind,
    scope_id: scope.id ?? "",
    root_id: parent ? parent.root_id : id,
    parent_id: parentId,
    depth,
    reply_to: replyTo,
    quote_id: quote?.id ?? null,
    body,
    attachments: JSON.stringify(media),
    ticket_ref: input.ticket ?? null,
    round_ref: input.round ?? null,
    reply_count: 0,
    comment_count: 0,
    reaction_count: 0,
    reaction_counts: "{}",
    repost_count: 0,
    held,
    created_at: now,
    edited_at: null,
    deleted_at: null,
    removed_at: null,
  };
  const statements = [
    env.DB.prepare(
      `INSERT OR IGNORE INTO posts (id, author, scope_kind, scope_id, root_id, parent_id, depth,
         reply_to, quote_id, body, attachments, ticket_ref, round_ref, client_id, held, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      author,
      row.scope_kind,
      row.scope_id,
      row.root_id,
      parentId,
      depth,
      replyTo,
      row.quote_id,
      body,
      row.attachments,
      row.ticket_ref,
      row.round_ref,
      input.clientId,
      held,
      now,
    ),
    ...(held ? [] : counterStatements(env, row, 1)),
  ];
  if (media.length) {
    statements.push(
      env.DB.prepare(
        `UPDATE media SET post_id = ? WHERE id IN (${placeholders(media.length)}) AND owner = ?
         AND post_id IS NULL AND EXISTS (SELECT 1 FROM posts WHERE id = ?)`,
      ).bind(id, ...media, author, id),
    );
  }
  const [inserted] = await env.DB.batch(statements);
  if (!inserted?.meta.changes) {
    // Lost a race with the same client id: return the winner.
    const winner = await env.DB.prepare(
      `SELECT ${COLS} FROM posts WHERE author = ? AND client_id = ?`,
    )
      .bind(author, input.clientId)
      .first<PostRow>();
    if (!winner) throw new ApiException("conflict", "Try again");
    return { post: (await toViews(env, [winner], author))[0] as PostView, created: false };
  }
  const saved = (await getRow(env, id)) as PostRow;
  if (!held) ctx.waitUntil(afterPost(env, saved, parent, rules.mentions));
  else {
    ctx.waitUntil(
      deps.reportHeld(env, {
        kind: "post", // a reply is a post to moderators
        id,
        scope,
        author,
        text: body,
        labels: rules.hold ? [...content.labels, "link_hold"] : content.labels,
      }),
    );
  }
  return { post: (await toViews(env, [saved], author))[0] as PostView, created: true };
}

/** Notifications and the activity row; runs in waitUntil and never throws. */
export async function afterPost(
  env: DiscussionEnv,
  post: PostRow,
  parent: PostRow | null,
  mentions: string[],
): Promise<void> {
  try {
    const isPublic = post.scope_kind === "public";
    const ref = { type: "post", id: post.id };
    const told = new Set<string>([post.author]);
    // No post text in a notification, public or private: inbox rows and push payloads outlive a
    // removal, and nothing here could clear them. They say who and where; the link has the text.
    const url = `/discuss/${post.id}`;
    const data: Record<string, unknown> = isPublic
      ? { url }
      : { url, community: post.scope_id, communityId: post.scope_id };
    const jobs: Promise<void>[] = [];
    let budget = NOTIFY_BUDGET;
    if (parent) {
      const to = post.reply_to ?? parent.author;
      told.add(to);
      budget--;
      jobs.push(
        notifySafe(env, {
          kind: "reply",
          to,
          actor: post.author,
          ref,
          dedupeKey: `reply:${post.id}`,
          data,
        }),
      );
      if (post.root_id !== parent.id || post.reply_to) {
        const root = await getRow(env, post.root_id);
        if (root && !told.has(root.author)) {
          told.add(root.author);
          budget--;
          jobs.push(
            notifySafe(env, {
              kind: "comment",
              to: root.author,
              actor: post.author,
              ref: { type: "post", id: root.id },
              dedupeKey: `comment:${post.id}`,
              groupKey: `comment:${root.id}`,
              data: { ...data, url: `/discuss/${root.id}` },
            }),
          );
        }
      }
    }
    if (mentions.length && budget > 0) {
      const wallets = await deps.walletsByHandles(env, mentions);
      for (const to of wallets.values()) {
        if (budget <= 0) break;
        if (told.has(to)) continue;
        told.add(to);
        const v = await deps.canInteract(env, post.author, to, "mention");
        if (!v.ok) continue;
        if (!isPublic && !(await deps.canRead(env, to, scopeRef(post)))) continue;
        budget--;
        jobs.push(
          notifySafe(env, {
            kind: "mention",
            to,
            actor: post.author,
            ref,
            dedupeKey: `mention:${post.id}:${to}`,
            data,
          }),
        );
      }
    }
    if (!parent && post.scope_kind === "community" && budget > 0) {
      // Whatever the budget has left after replies and mentions.
      for (const to of await deps.communityNotifyIds(env, post.scope_id)) {
        if (budget <= 0) break;
        if (told.has(to)) continue;
        told.add(to);
        budget--;
        jobs.push(
          notifySafe(env, {
            kind: "community_post",
            to,
            actor: post.author,
            ref,
            dedupeKey: `community_post:${post.id}:${to}`,
            groupKey: `community_post:${post.scope_id}`,
            data,
          }),
        );
      }
    }
    if (!parent && isPublic) {
      jobs.push(
        deps.recordActivity(env, {
          actor: post.author,
          kind: "post",
          ref: { type: "post", id: post.id },
          payload: { scope: "public" },
          dedupeKey: `post:${post.id}`,
        }),
      );
    }
    await Promise.all(jobs);
  } catch (err) {
    log("warn", "discussions.after_post_failed", { post: post.id, err: String(err) });
  }
}

async function ownRow(env: DiscussionEnv, wallet: string, id: string): Promise<PostRow> {
  const row = await getRow(env, id);
  if (!row || (row.held && row.author !== wallet)) throw notAvailable();
  if (row.author !== wallet) throw new ApiException("forbidden", "Only the author can do that");
  return row;
}

export async function editPost(
  env: DiscussionEnv,
  wallet: string,
  id: string,
  rawBody: string,
): Promise<PostView> {
  const row = await ownRow(env, wallet, id);
  if (isGone(row)) throw new ApiException("conflict", "That post was deleted");
  if (nowSecs() - row.created_at > L.editWindowSecs) {
    throw new ApiException("forbidden", "Posts can be edited for 15 minutes");
  }
  // A muted, banned or removed member can't edit either (no new-account hit is spent).
  const may = await deps.canEdit(env, wallet, scopeRef(row), row.parent_id ? "reply" : "post");
  if (!may.ok) refuse(may.reason);
  // Each edit rewrites the search row, so it is limited on its own: 10 an hour.
  await rateLimit(env, `disc:edit:${wallet}`, 10, 3600, "Too many edits. Try again later");
  const body = cleanBody(rawBody);
  const max = row.parent_id ? L.replyChars : L.postChars;
  if (!body && row.attachments === "[]")
    throw new ApiException("bad_request", "Write something first");
  if (body.length > max) throw new ApiException("bad_request", `At most ${max} characters`);
  const rules = checkBody(body);
  if (!rules.ok) throw new ApiException("bad_request", rules.message as string);
  // No `links`: checkContent finds the links in the text itself, and passing them again counts twice.
  const content = await deps.checkContent(env, {
    wallet,
    scope: scopeRef(row),
    kind: row.parent_id ? "reply" : "post",
    text: body,
  });
  if (content.verdict === "block") {
    throw new ApiException("bad_request", "This can't be posted. Check the community guidelines");
  }
  const held = row.held || content.verdict === "hold" || rules.hold ? 1 : 0;
  // A post that becomes held stops counting on its parent.
  const uncount = !row.held && held ? counterStatements(env, row, -1) : [];
  await env.DB.batch([
    ...uncount,
    env.DB.prepare("UPDATE posts SET body = ?, held = ?, edited_at = ? WHERE id = ?").bind(
      body,
      held,
      nowSecs(),
      id,
    ),
  ]);
  if (held && !row.held) {
    clearFeedCache(); // the feed caches in this isolate must stop showing it
    await deps.reportHeld(env, {
      kind: "post", // a reply is a post to moderators
      id,
      scope: scopeRef(row),
      author: wallet,
      text: body,
      labels: rules.hold ? [...content.labels, "link_hold"] : content.labels,
    });
  }
  return (await toViews(env, [(await getRow(env, id)) as PostRow], wallet))[0] as PostView;
}

/** Author delete: a tombstone, so replies keep their place. Images go on the next media job. */
export async function deletePost(env: DiscussionEnv, wallet: string, id: string): Promise<void> {
  const row = await ownRow(env, wallet, id);
  if (row.deleted_at !== null) return;
  const now = nowSecs();
  await env.DB.batch([
    // The text is kept (removed_body) so a moderator can still read a held or reported post; the
    // retention job drops it after the `deleted` cutoff.
    env.DB.prepare(
      "UPDATE posts SET removed_body = COALESCE(removed_body, body), body = '', deleted_at = ? WHERE id = ?",
    ).bind(now, id),
    env.DB.prepare(
      "UPDATE media SET status = 'removed', removed_at = ? WHERE post_id = ? AND status = 'live'",
    ).bind(now - MEDIA_LIMITS.removedRetentionSecs, id),
  ]);
  clearFeedCache();
}

// ---------------------------------------------------------------------------------------------
// Threads

/** Replies under `parentId`, oldest first, 20 a page, each with its first 2 children. */
export async function replyPage(
  env: DiscussionEnv,
  parentId: string,
  viewer: string | undefined,
  cursor: string | undefined,
): Promise<{ items: PostView[]; nextCursor: string | null }> {
  const { results } = await env.DB.prepare(
    `SELECT ${COLS} FROM posts WHERE parent_id = ? AND id > ? AND (held = 0 OR author = ?)
     ORDER BY id LIMIT ?`,
  )
    .bind(parentId, cursor ?? "", viewer ?? "", page + 1)
    .all<PostRow>();
  const more = results.length > page;
  const rows = await filterForViewer(env, results.slice(0, page), viewer);
  const children = new Map<string, PostRow[]>();
  const withKids = rows.filter((r) => r.reply_count > 0 || r.author === viewer).map((r) => r.id);
  if (withKids.length) {
    // One bounded lookup per parent (each stops after 2 rows) instead of a window over every
    // child of every parent.
    const kids = await env.DB.prepare(
      withKids
        .map(
          () =>
            `SELECT * FROM (SELECT ${COLS} FROM posts WHERE parent_id = ? AND (held = 0 OR author = ?)
               ORDER BY id LIMIT ${L.childrenPreview})`,
        )
        .join(" UNION ALL "),
    )
      .bind(...withKids.flatMap((id) => [id, viewer ?? ""]))
      .all<PostRow>();
    for (const k of await filterForViewer(env, kids.results, viewer)) {
      const list = children.get(k.parent_id as string) ?? [];
      list.push(k);
      children.set(k.parent_id as string, list);
    }
  }
  return {
    items: await toViews(env, rows, viewer, children),
    nextCursor: more ? (results[page - 1]?.id ?? null) : null,
  };
}

export async function thread(
  env: DiscussionEnv,
  id: string,
  viewer: string | undefined,
  cursor: string | undefined,
) {
  const row = await visibleRow(env, id, viewer);
  // The way up to the post, oldest first (at most 4 rows, each a primary-key lookup).
  const up = row.parent_id
    ? (
        await env.DB.prepare(
          `WITH RECURSIVE up(id, parent_id, n) AS (
             SELECT id, parent_id, 0 FROM posts WHERE id = ?
             UNION ALL SELECT p.id, p.parent_id, up.n + 1 FROM posts p JOIN up ON p.id = up.parent_id
             WHERE up.n < ?)
           SELECT ${COLS} FROM posts WHERE id IN (SELECT id FROM up) ORDER BY depth`,
        )
          .bind(row.parent_id, L.maxDepth + 1)
          .all<PostRow>()
      ).results
    : [];
  const [post] = await toViews(env, [row], viewer);
  const ancestors = await toViews(env, await filterForViewer(env, up, viewer), viewer);
  const replies = await replyPage(env, row.id, viewer, cursor);
  return { post, ancestors, ...replies };
}

// ---------------------------------------------------------------------------------------------
// Moderation adapter: remove = tombstone + hide images, restore = put it back (also how a held
// post is approved). Counters follow `held`, not removal, so recounts stay exact.

async function describePost(env: DiscussionEnv, id: string): Promise<ContentInfo | null> {
  const r = await env.DB.prepare(
    `SELECT author, scope_kind, scope_id, body, removed_body, held, created_at, deleted_at,
       removed_at FROM posts WHERE id = ?`,
  )
    .bind(id)
    .first<{
      author: string;
      body: string;
      removed_body: string | null;
      scope_kind: string;
      scope_id: string;
      held: number;
      created_at: number;
      deleted_at: number | null;
      removed_at: number | null;
    }>();
  // Deleted by the author: still readable by moderators until the retention job drops the text.
  if (!r || (r.deleted_at !== null && r.removed_body === null)) return null;
  return {
    author: r.author,
    scope: scopeRef(r),
    text: r.removed_body ?? r.body,
    createdAt: r.created_at,
    url: `/discuss/${id}`,
    removed: r.removed_at !== null,
    held: r.held === 1,
  };
}

export const postAdapter = {
  describe: describePost,
  async remove(env: DiscussionEnv, id: string, reason: string) {
    const now = nowSecs();
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE posts SET removed_body = COALESCE(removed_body, body), body = '', removed_at = ?
         WHERE id = ? AND removed_at IS NULL`,
      ).bind(now, id),
      env.DB.prepare(
        "UPDATE media SET status = 'removed', removed_at = ? WHERE post_id = ? AND status = 'live'",
      ).bind(now, id),
    ]);
    clearFeedCache(); // this isolate stops serving the text at once; others within 15 s
    log("info", "discussions.removed", { post: id, reason });
  },
  /** Undo a remove or a hold. A post that comes out of hold counts and notifies now. */
  async restore(env: DiscussionEnv, id: string) {
    const row = await getRow(env, id);
    if (!row) return;
    await env.DB.batch([
      ...(row.held ? counterStatements(env, row, 1) : []),
      env.DB.prepare(
        `UPDATE posts SET body = COALESCE(removed_body, body), removed_body = NULL,
           removed_at = NULL, held = 0 WHERE id = ?`,
      ).bind(id),
      env.DB.prepare(
        "UPDATE media SET status = 'live', removed_at = NULL WHERE post_id = ? AND status = 'removed'",
      ).bind(id),
    ]);
    if (row.held) {
      const saved = (await getRow(env, id)) as PostRow;
      const parent = saved.parent_id ? await getRow(env, saved.parent_id) : null;
      await afterPost(env, saved, parent, checkBody(saved.body).mentions);
    }
  },
  /** Report brigading: hide from everyone but the author until a moderator decides. */
  async hold(env: DiscussionEnv, id: string) {
    const row = await getRow(env, id);
    if (!row || row.held) return;
    await env.DB.batch([
      ...counterStatements(env, row, -1),
      env.DB.prepare("UPDATE posts SET held = 1 WHERE id = ?").bind(id),
    ]);
    clearFeedCache();
  },
  /** Retention: drop kept text of posts removed or held (unreviewed) before the cutoffs. */
  async prune(
    env: DiscussionEnv,
    cutoffs: { removed: number; held: number; deleted: number },
    limit: number,
  ): Promise<number> {
    const [removed, held, deleted] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE posts SET removed_body = NULL WHERE seq IN (SELECT seq FROM posts
           WHERE removed_at IS NOT NULL AND removed_at < ? AND removed_body IS NOT NULL LIMIT ?)`,
      ).bind(cutoffs.removed, limit),
      env.DB.prepare(
        `UPDATE posts SET body = '', removed_at = created_at WHERE seq IN (SELECT seq FROM posts
           WHERE held = 1 AND removed_at IS NULL AND created_at < ? LIMIT ?)`,
      ).bind(cutoffs.held, limit),
      env.DB.prepare(
        `UPDATE posts SET removed_body = NULL WHERE seq IN (SELECT seq FROM posts
           WHERE deleted_at IS NOT NULL AND removed_at IS NULL AND deleted_at < ?
             AND removed_body IS NOT NULL LIMIT ?)`,
      ).bind(cutoffs.deleted, limit),
    ]);
    return (removed?.meta.changes ?? 0) + (held?.meta.changes ?? 0) + (deleted?.meta.changes ?? 0);
  },
};

registerContentAdapter("post", postAdapter);
