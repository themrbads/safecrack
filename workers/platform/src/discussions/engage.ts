// Owned by workstream: discussions. Reactions, reposts and bookmarks.
//
// Every write is one db.batch (a transaction) whose counter statements are guarded by the
// current row state (EXISTS / NOT EXISTS), so sending the same request twice changes nothing
// the second time and counters always equal the rows.
import {
  DISCUSSION_LIMITS as L,
  type PostView,
  type ReactionKind,
} from "@safecrack/shared/discussions";
import { nowSecs } from "../lib/db";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { deps, notifySafe } from "./deps";
import { accountAgeSecs, hourlyLimit, toggleLimit, type WaitUntil } from "./posts";
import {
  type DiscussionEnv,
  getRow,
  isGone,
  NOT_AVAILABLE,
  type PostRow,
  toViews,
  visibleRow,
} from "./rows";

async function target(
  env: DiscussionEnv,
  wallet: string,
  id: string,
  action: "react" | "reply",
): Promise<PostRow> {
  const row = await visibleRow(env, id, wallet);
  if (isGone(row)) throw new ApiException("conflict", "That post was deleted");
  if (row.held) throw new ApiException("conflict", "That post is waiting for a moderator");
  const v = await deps.canInteract(env, wallet, row.author, action);
  if (!v.ok) throw new ApiException("forbidden", NOT_AVAILABLE);
  return row;
}

const view = async (env: DiscussionEnv, id: string, wallet: string) =>
  (await toViews(env, [(await getRow(env, id)) as PostRow], wallet))[0] as PostView;

/** Set (or switch) the viewer's reaction. Same kind again: no change. */
export async function react(
  env: DiscussionEnv,
  ctx: WaitUntil,
  wallet: string,
  id: string,
  kind: ReactionKind,
): Promise<PostView> {
  const row = await target(env, wallet, id, "react");
  await hourlyLimit(env, wallet, "reaction", await accountAgeSecs(env, wallet));
  const had = await env.DB.prepare("SELECT kind FROM reactions WHERE post_id = ? AND wallet = ?")
    .bind(id, wallet)
    .first<{ kind: ReactionKind }>();
  const db = env.DB;
  // The old kind is read inside each statement, not above: two requests in flight can't both
  // act on the same stale value, because D1 runs the batches one after the other.
  const old = "(SELECT kind FROM reactions WHERE post_id = ?1 AND wallet = ?2)";
  await db.batch([
    // Take the old kind off the counts if it differs.
    db
      .prepare(
        `UPDATE posts SET reaction_count = MAX(reaction_count - 1, 0),
           reaction_counts = json_set(reaction_counts, '$.' || ${old},
             MAX(COALESCE(json_extract(reaction_counts, '$.' || ${old}), 0) - 1, 0))
         WHERE id = ?1 AND ${old} IS NOT NULL AND ${old} != ?3`,
      )
      .bind(id, wallet, kind),
    // Add the new kind unless it's already there.
    db
      .prepare(
        `UPDATE posts SET reaction_count = reaction_count + 1,
           reaction_counts = json_set(reaction_counts, '$.' || ?3,
             COALESCE(json_extract(reaction_counts, '$.' || ?3), 0) + 1)
         WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM reactions WHERE post_id = ?1 AND wallet = ?2
           AND kind = ?3)`,
      )
      .bind(id, wallet, kind),
    db
      .prepare(
        `INSERT INTO reactions (post_id, wallet, kind, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (post_id, wallet) DO UPDATE SET kind = excluded.kind`,
      )
      .bind(id, wallet, kind, nowSecs()),
  ]);
  if (!had && row.author !== wallet) {
    ctx.waitUntil(
      notifySafe(env, {
        kind: "reaction_summary",
        to: row.author,
        actor: wallet,
        ref: { type: "post", id },
        dedupeKey: `reaction:${id}:${wallet}`,
        groupKey: `reactions:${id}`,
        data: { kind },
      }),
    );
  }
  return view(env, id, wallet);
}

/** Take the viewer's reaction off. Nothing there: no change. */
export async function unreact(env: DiscussionEnv, wallet: string, id: string): Promise<PostView> {
  await visibleRow(env, id, wallet);
  await toggleLimit(env, wallet);
  const old = "(SELECT kind FROM reactions WHERE post_id = ?1 AND wallet = ?2)";
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE posts SET reaction_count = MAX(reaction_count - 1, 0),
         reaction_counts = json_set(reaction_counts, '$.' || ${old},
           MAX(COALESCE(json_extract(reaction_counts, '$.' || ${old}), 0) - 1, 0))
       WHERE id = ?1 AND ${old} IS NOT NULL`,
    ).bind(id, wallet),
    env.DB.prepare("DELETE FROM reactions WHERE post_id = ? AND wallet = ?").bind(id, wallet),
  ]);
  return view(env, id, wallet);
}

/** A plain repost of a public post. One per wallet per post. */
export async function repost(env: DiscussionEnv, wallet: string, id: string): Promise<PostView> {
  const row = await target(env, wallet, id, "reply");
  if (row.scope_kind !== "public") {
    throw new ApiException("forbidden", "Posts in a community can't be reposted");
  }
  await hourlyLimit(env, wallet, "reaction", await accountAgeSecs(env, wallet));
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE posts SET repost_count = repost_count + 1 WHERE id = ?1
       AND NOT EXISTS (SELECT 1 FROM reposts WHERE post_id = ?1 AND wallet = ?2)`,
    ).bind(id, wallet),
    env.DB.prepare(
      "INSERT OR IGNORE INTO reposts (post_id, wallet, created_at) VALUES (?, ?, ?)",
    ).bind(id, wallet, nowSecs()),
  ]);
  return view(env, id, wallet);
}

export async function unrepost(env: DiscussionEnv, wallet: string, id: string): Promise<PostView> {
  await visibleRow(env, id, wallet);
  await toggleLimit(env, wallet);
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE posts SET repost_count = MAX(repost_count - 1, 0) WHERE id = ?1
       AND EXISTS (SELECT 1 FROM reposts WHERE post_id = ?1 AND wallet = ?2)`,
    ).bind(id, wallet),
    env.DB.prepare("DELETE FROM reposts WHERE post_id = ? AND wallet = ?").bind(id, wallet),
  ]);
  return view(env, id, wallet);
}

/** Bookmark a post the viewer can see. Capped at 500; the same bookmark twice is one. */
export async function bookmark(env: DiscussionEnv, wallet: string, id: string): Promise<void> {
  await visibleRow(env, id, wallet);
  await toggleLimit(env, wallet);
  const under = `(SELECT COUNT(*) FROM bookmarks WHERE wallet = ?2) < ${L.bookmarkCap}`;
  const [, inserted] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE posts SET bookmark_count = bookmark_count + 1 WHERE id = ?1
       AND NOT EXISTS (SELECT 1 FROM bookmarks WHERE wallet = ?2 AND post_id = ?1) AND ${under}`,
    ).bind(id, wallet),
    env.DB.prepare(
      `INSERT OR IGNORE INTO bookmarks (wallet, post_id, created_at)
       SELECT ?2, ?1, ?3 WHERE ${under}`,
    ).bind(id, wallet, nowSecs()),
  ]);
  if (inserted?.meta.changes) return;
  const exists = await env.DB.prepare(
    "SELECT 1 AS x FROM bookmarks WHERE wallet = ? AND post_id = ?",
  )
    .bind(wallet, id)
    .first();
  if (!exists) {
    log("info", "discussions.bookmark_cap", { wallet });
    throw new ApiException(
      "conflict",
      `You have ${L.bookmarkCap} bookmarks. Remove a few to add more`,
    );
  }
}

/** Remove a bookmark. Works even when the post itself is gone or hidden now. */
export async function unbookmark(env: DiscussionEnv, wallet: string, id: string): Promise<void> {
  await toggleLimit(env, wallet);
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE posts SET bookmark_count = MAX(bookmark_count - 1, 0) WHERE id = ?1
       AND EXISTS (SELECT 1 FROM bookmarks WHERE wallet = ?2 AND post_id = ?1)`,
    ).bind(id, wallet),
    env.DB.prepare("DELETE FROM bookmarks WHERE wallet = ? AND post_id = ?").bind(wallet, id),
  ]);
}
