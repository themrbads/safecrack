# 0016. Discussions: one post model, depth cap, trending formula, images behind a flag

- Status: accepted (2026-12-04)
- Decides: roadmap Part 5.1 (tracker rows F5.1.*), the discussions brief
- Deciders: discussions workstream, under ADR 0001 (free tiers only) and ADR 0002 (D1, SIWS sessions)
- Research: [threaded-discussions-on-d1](../research/threaded-discussions-on-d1.md), [trending-ranking](../research/trending-ranking.md), [r2-media-safety](../research/r2-media-safety.md)

## Context

Safecrack needs a public board and community boards where players talk about vaults. It must run free on D1, be safe to run twice, respect blocks, privacy and moderation, and never let off-chain state decide money (AGENTS.md, roadmap 17.1). Nothing here touches the program.

## Decision

1. **One kind of row.** Posts, comments and replies are the same `posts` row (migration 0014). A row with no parent is a post. IDs are ULIDs, so id order is time order and a cursor is just an id. `seq` is a separate integer for FTS.
2. **Adjacency list with `root_id`, stored depth capped at 4.** A reply to a depth-4 post becomes a sibling with `reply_to` set. Counters live on the row and change in the same batch as the write, guarded so a retry changes nothing.
3. **Scope.** `public` or `community:<id>`. Reads and writes go through the community scope policy and moderation's `canInteract` / `canPostIn` / `checkContent`. Reposts and quotes are public-only. Private posts are never in FTS, trending or the public feed.
4. **Idempotent writes.** Every create has a `clientId`; a partial unique index makes a retry return the first post. Reactions, reposts and bookmarks are keyed by (post, wallet) and set/unset is safe to repeat.
5. **Safety.** Bodies are plain text with control and bidi characters stripped. Only https links (no credentials, host with a dot) and `@handle` mentions are parsed; at most 2 links and 5 mentions. Shorteners and listed hold domains put the post on hold (visible only to its author until a moderator approves). Duplicate text within 24 h is refused. New accounts (under 1 hour) get lower hourly limits. Posts can be edited for 15 minutes (10 edits an hour) and deleted (tombstone; the text is kept for moderators until the retention job drops it). Taking back a reaction, repost or bookmark is limited to 60 an hour. One new post makes at most 6 notify() calls in total (reply, comment, mentions and community members share the budget), to stay inside the Worker's 50-subrequest budget. Notifications and activity rows carry no post text, because nothing can clear them when a post is removed. Edits go through the same sanction and membership check as posting (without spending a new-account hit) and an edit that gets held is reported to the moderator queue. Cheap refusals (duplicate, bad ticket or image, hourly limit) come before `canPostIn`, so they never spend a new account's daily hits. The signed-out feed ETag hashes the whole body, and removals clear the in-isolate feed caches.
6. **Search** is FTS5 over public, live, unheld posts, with user input quoted word by word so FTS syntax is never executed.
7. **Trending and popular** use `(weighted reactions + 2·repliers + 3·reposters) / (age_hours + 2)^gravity`, only counting accounts older than 1 hour, never the author, never flagged authors. A cron job (every 15 minutes, popular hourly, off with the feature) writes the top 30 per scope to `post_trending`, touching only rows that appeared, left, or moved 10% or more; tabs read that table, 20 per page. Gravity 1.5 over 48 h for trending, 0.5 over 7 d for popular.
8. **Images** are stored in R2 (`FILES` binding), behind the Worker var `FEATURE_DISCUSSION_IMAGES` (off by default) and the app flag `discussions_images`. The Worker checks magic bytes (WebP, PNG, JPEG), 600 KB, daily and global caps, and serves them by id with nosniff and a sandbox CSP. Without R2 the upload answers 503 and text posting is unaffected. R2 may need a card, so this stays off until Heris agrees (HUMAN-NEEDED H-W3).
9. **No server-side link previews.** Fetching URLs for users is an SSRF and CPU risk. Links render as host-only text.
10. **Flags.** Worker var `FEATURE_DISCUSSIONS` (a 404 when not "on": production off, staging on) and the PostHog flag `discussions` for the app (off by default, placeholder shown).
11. **Cross-workstream seams** are in one file, `workers/platform/src/discussions/deps.ts`: notifications `notify()`, social-graph `followingIds` / `mutedSet` / `recordActivity`, communities' scope policy, profiles' cards. Moderation's contract (PR #31) is a local stand-in with the same signatures until it merges.

## Consequences

- Reads are cheap (partial indexes, cached public feed, precomputed trending). Writes are a few statements in one batch.
- A post that is later moderated is hidden by state (`held`, `removed_at`) and its counters adjust, so feeds never need a rebuild.
- Trending can still be gamed by many aged wallets. Reports and the flagged-author rule are the answer, not more code here.
- Image safety rests on the app re-encoding (EXIF) and on moderation reports (illegal content) until a scanner is possible for free.

## Alternatives rejected

- Materialised path or closure table: more write cost, no benefit without moving posts.
- Separate tables for posts and comments: two code paths for every action.
- Scoring trending on every page view: burns D1 reads.
- Public bucket URLs for images: can't be taken down at once and can't be rate-limited.
