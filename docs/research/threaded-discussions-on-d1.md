# Threaded discussions and search on D1

Written 2026-12-04 by the discussions workstream. Used by [ADR 0016](../adr/0016-discussions-post-model-trending-images.md).

## The problem

A discussion board needs a feed, nested replies, reactions, bookmarks and search. It has to run on Cloudflare D1 (SQLite) inside the free limits (5M row reads and 100k row writes a day, 10 ms CPU per request) and stay correct when two requests race or a client double-submits.

## How threads are stored

Three ways to store a tree in SQL, and what each costs:

| Model | Read a thread | Insert | Move | Verdict |
|---|---|---|---|---|
| Adjacency list (`parent_id`) | recursive CTE, or one query per level | one row | one row | **Used.** Simple, and we never move posts. |
| Materialised path (`/a/b/c`) | `LIKE 'path%'`, index prefix scan | one row, needs parent's path | rewrite subtree | Fine, but paths grow and give nothing we need. |
| Closure table | one join | rows = depth | many rows | Write cost grows with depth. Not worth it. |

We use the adjacency list plus a `root_id` on every row, so "all replies in this thread" is one index scan on `root_id` and the ancestors of a post are one recursive CTE (at most 4 hops, because depth is capped).

**Depth cap 4.** Deep chains are unreadable on a phone. A reply to a depth-4 post is stored as a sibling (its parent is the depth-4 post's parent) with `reply_to` set to the author it answers, so the UI can say "replying to X". No row is ever deeper than 4, so the CTE and the indent are bounded.

**Reading a branch.** `GET /posts/:id/thread` returns the root, its ancestors, the first 20 replies (oldest first) and up to 2 children of each, taken with `ROW_NUMBER() OVER (PARTITION BY parent_id)`. "Show more" calls `/posts/:id/replies` for one branch. Cursors are the post id, which is a ULID, so they sort by time and need no offset.

## Counters

`reply_count` (direct children), `comment_count` (all replies in the thread), `reaction_count`, `repost_count`, `bookmark_count` live on the post row so a feed page never counts. Every change runs in one `db.batch` (a transaction in D1) with the row insert, and each counter update is guarded by `EXISTS` or `NOT EXISTS` on the row it follows. A retry therefore changes nothing a second time. Tests recount from the rows after every step and compare.

Held posts (waiting for a moderator) are never counted; approving one adds its counts.

## Idempotency

A client sends a `clientId` with every post. A partial unique index on `(author, client_id)` plus `INSERT OR IGNORE` makes a double tap, a retry after a dropped response and a double submit all give one post; the second call returns the first post with 200 instead of 201.

## Search: FTS5

D1 supports FTS5. We use a plain FTS5 table (not external-content) so deletes and edits are simple, filled by triggers that only index posts that are public, not held, not deleted and not removed. So a held, private-community or removed post can never be found, whatever the query. The join key is the post's `seq` integer (a stable rowid), which is also the search cursor.

User input is never passed to MATCH raw. Each word is wrapped in double quotes (a double quote inside is doubled), so `OR`, `NOT`, `NEAR`, `*`, `:` and parentheses are plain words. The last word gets a `*` prefix match so search-as-you-type works. Queries are 2 to 60 characters and limited to 30 a minute per caller.

Cost: a five-hit query reads fewer than 100 rows (asserted in `discussions-feeds.test.ts`), because the FTS index returns rowids and we fetch only the page of posts.

## D1 limits we hit

- **100 bound parameters per statement.** `IN (…)` lists are chunked to 90 (45 where the ids are bound twice). Found by test, not docs.
- **Row reads are billed per row scanned**, so every feed query has a partial index that matches its WHERE and ORDER BY (`idx_posts_scope` for roots by scope, `idx_posts_parent`, `idx_posts_root`, `idx_posts_author`).
- A 15-second isolate cache plus an ETag on the signed-out public feed absorbs refresh storms without touching D1.

## Safety on the read path

Every list drops posts from authors the viewer blocked or muted, and other people's held posts. A private-community post is readable only if the community policy says so; reposting and quoting are public-only, so a private post can't be copied out.

## Sources (read 2026-12-04)

- Cloudflare D1 limits and pricing: https://developers.cloudflare.com/d1/platform/limits/ and https://developers.cloudflare.com/d1/platform/pricing/
- D1 SQL and FTS5 support: https://developers.cloudflare.com/d1/sql-api/sql-statements/
- SQLite FTS5: https://www.sqlite.org/fts5.html
- SQLite recursive CTEs and window functions: https://www.sqlite.org/lang_with.html, https://www.sqlite.org/windowfunctions.html
- ULID spec: https://github.com/ulid/spec
