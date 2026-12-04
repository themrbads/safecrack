// Owned by workstream: discussions. Public discussion board (roadmap 5.1), ADR 0016.
//   GET    /feed/public?tab=recent|trending|popular|following&cursor
//   GET    /posts?scope=community:<id>&tab&cursor   scoped feed (read policy from the scope)
//   POST   /posts                                   post, reply (parentId) or quote (quoteId)
//   GET    /posts/:id  ·  /posts/:id/thread?cursor  ·  /posts/:id/replies?cursor
//   PATCH  /posts/:id (15 min)  ·  DELETE /posts/:id (tombstone)
//   PUT    /posts/:id/reaction {kind}  ·  DELETE /posts/:id/reaction
//   POST   /posts/:id/repost {comment?, clientId?}  ·  DELETE /posts/:id/repost
//   GET    /bookmarks?cursor  ·  PUT /bookmarks/:postId  ·  DELETE /bookmarks/:postId
//   GET    /search/posts?q&scope&cursor
//   GET    /media/config  ·  POST /media (raw image bytes)  ·  GET /media/:id
// Everything answers 404 until FEATURE_DISCUSSIONS is "on".
import {
  createPostSchema,
  editPostSchema,
  feedQuerySchema,
  MEDIA_LIMITS,
  pageQuerySchema,
  postIdSchema,
  reactSchema,
  repostSchema,
  scopeSchema,
  searchQuerySchema,
} from "@safecrack/shared/discussions";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import { optionalWallet } from "../discussions";
import { bookmark, react, repost, unbookmark, unreact, unrepost } from "../discussions/engage";
import { bookmarkPage, feed, SEARCH_LIMIT, searchPosts } from "../discussions/feed";
import { serveMedia, uploadMedia } from "../discussions/media";
import {
  createPost,
  deletePost,
  editPost,
  imagesOn,
  replyPage,
  thread,
} from "../discussions/posts";
import { type DiscussionEnv, visibleRow, toViews } from "../discussions/rows";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit } from "../lib/rate-limit";
import { jsonBody, queryParams } from "../lib/validate";

export const discussions = new Hono<AppBindings>();

const env = (c: Context<AppBindings>) => c.env as DiscussionEnv;
const me = (c: Context<AppBindings>) => c.get("wallet") as string;

const gate: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (env(c).FEATURE_DISCUSSIONS !== "on") {
    throw new ApiException("not_found", "Discussions aren't open yet");
  }
  await next();
};
// Path-scoped: a bare use("*") here would also run for every other router mounted at "/".
for (const path of [
  "/feed/public",
  "/posts",
  "/posts/*",
  "/bookmarks",
  "/bookmarks/*",
  "/search/posts",
  "/media",
  "/media/*",
]) {
  discussions.use(path, gate);
}

const idParam = (c: Context<AppBindings>, name = "id") => {
  const r = postIdSchema.safeParse(c.req.param(name));
  if (!r.success) throw new ApiException("not_found", "This post isn't available");
  return r.data;
};

const T = ["discussions"];
const doc = (
  method: "get" | "post" | "put" | "patch" | "delete",
  path: string,
  summary: string,
  extra = {},
) => describeRoute({ method, path: `/api/v1${path}`, summary, tags: T, ...extra });

/** First 16 hex digits of the SHA-256 of `text`. */
async function digest(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// --- feeds ---------------------------------------------------------------------------------

doc("get", "/feed/public", "Public discussion feed (recent, trending, popular, following)", {
  query: feedQuerySchema,
});
discussions.get("/feed/public", queryParams(feedQuerySchema), async (c) => {
  const q = c.req.valid("query");
  const viewer = await optionalWallet(c);
  const body = await feed(env(c), "public", q.tab, viewer, q.cursor);
  // Signed-out readers share the first page: let the browser revalidate it cheaply.
  // The tag is a hash of the whole body, so a removed or edited post can never hide behind a 304.
  c.header("vary", "Cookie");
  if (!viewer) {
    const text = JSON.stringify(body);
    const etag = `W/"${await digest(text)}"`;
    if (c.req.header("if-none-match") === etag) return c.body(null, 304);
    c.header("etag", etag);
    c.header("cache-control", "public, max-age=15");
    c.header("content-type", "application/json");
    return c.body(text);
  }
  c.header("cache-control", "private, no-store");
  return c.json(body);
});

const scopedQuery = feedQuerySchema.extend({ scope: scopeSchema });
doc("get", "/posts", "Posts in a scope (community:<id>)", { query: scopedQuery });
discussions.get("/posts", queryParams(scopedQuery), async (c) => {
  const q = c.req.valid("query");
  c.header("cache-control", "private, no-store");
  return c.json(await feed(env(c), q.scope, q.tab, await optionalWallet(c), q.cursor));
});

// --- posts ---------------------------------------------------------------------------------

doc("post", "/posts", "Write a post, a reply (parentId) or a quote (quoteId)", {
  body: createPostSchema,
  auth: true,
});
discussions.post("/posts", requireSession, jsonBody(createPostSchema), async (c) => {
  const r = await createPost(env(c), c.executionCtx, me(c), c.req.valid("json"));
  return c.json({ post: r.post }, r.created ? 201 : 200);
});

doc("get", "/posts/{id}", "One post");
discussions.get("/posts/:id", async (c) => {
  const viewer = await optionalWallet(c);
  const row = await visibleRow(env(c), idParam(c), viewer);
  const [post] = await toViews(env(c), [row], viewer);
  return c.json({ post });
});

doc("get", "/posts/{id}/thread", "A post, the way up to it, and its replies (20 a page)", {
  query: pageQuerySchema,
});
discussions.get("/posts/:id/thread", queryParams(pageQuerySchema), async (c) => {
  const viewer = await optionalWallet(c);
  return c.json(await thread(env(c), idParam(c), viewer, c.req.valid("query").cursor));
});

doc("get", "/posts/{id}/replies", "More replies under one post (a branch)", {
  query: pageQuerySchema,
});
discussions.get("/posts/:id/replies", queryParams(pageQuerySchema), async (c) => {
  const viewer = await optionalWallet(c);
  const id = idParam(c);
  await visibleRow(env(c), id, viewer);
  return c.json(await replyPage(env(c), id, viewer, c.req.valid("query").cursor));
});

doc("patch", "/posts/{id}", "Edit your post (within 15 minutes)", {
  body: editPostSchema,
  auth: true,
});
discussions.patch("/posts/:id", requireSession, jsonBody(editPostSchema), async (c) => {
  const post = await editPost(env(c), me(c), idParam(c), c.req.valid("json").body);
  return c.json({ post });
});

doc("delete", "/posts/{id}", "Delete your post (replies stay)", { auth: true });
discussions.delete("/posts/:id", requireSession, async (c) => {
  await deletePost(env(c), me(c), idParam(c));
  return c.json({ ok: true });
});

// --- reactions and reposts -------------------------------------------------------------------

doc("put", "/posts/{id}/reaction", "Set or switch your reaction", {
  body: reactSchema,
  auth: true,
});
discussions.put("/posts/:id/reaction", requireSession, jsonBody(reactSchema), async (c) => {
  const post = await react(env(c), c.executionCtx, me(c), idParam(c), c.req.valid("json").kind);
  return c.json({ post });
});
doc("delete", "/posts/{id}/reaction", "Remove your reaction", { auth: true });
discussions.delete("/posts/:id/reaction", requireSession, async (c) => {
  return c.json({ post: await unreact(env(c), me(c), idParam(c)) });
});

doc("post", "/posts/{id}/repost", "Repost a public post; with a comment it's a quote", {
  body: repostSchema,
  auth: true,
});
discussions.post("/posts/:id/repost", requireSession, jsonBody(repostSchema), async (c) => {
  const id = idParam(c);
  const { comment, clientId } = c.req.valid("json");
  if (comment?.trim()) {
    if (!clientId) throw new ApiException("bad_request", "clientId is required for a quote");
    const r = await createPost(env(c), c.executionCtx, me(c), {
      clientId,
      body: comment,
      scope: "public",
      quoteId: id,
    });
    return c.json({ post: r.post }, r.created ? 201 : 200);
  }
  return c.json({ post: await repost(env(c), me(c), id) });
});
doc("delete", "/posts/{id}/repost", "Undo your repost", { auth: true });
discussions.delete("/posts/:id/repost", requireSession, async (c) => {
  return c.json({ post: await unrepost(env(c), me(c), idParam(c)) });
});

// --- bookmarks -------------------------------------------------------------------------------

const bookmarkQuery = z.object({
  cursor: z
    .string()
    .regex(/^\d{1,12}\.[0-9A-Z]{26}$/)
    .optional(),
});
doc("get", "/bookmarks", "Your bookmarks, newest first", { query: bookmarkQuery, auth: true });
discussions.get("/bookmarks", requireSession, queryParams(bookmarkQuery), async (c) => {
  c.header("cache-control", "private, no-store");
  return c.json(await bookmarkPage(env(c), me(c), c.req.valid("query").cursor));
});
doc("put", "/bookmarks/{postId}", "Bookmark a post", { auth: true });
discussions.put("/bookmarks/:postId", requireSession, async (c) => {
  await bookmark(env(c), me(c), idParam(c, "postId"));
  return c.json({ ok: true });
});
doc("delete", "/bookmarks/{postId}", "Remove a bookmark", { auth: true });
discussions.delete("/bookmarks/:postId", requireSession, async (c) => {
  await unbookmark(env(c), me(c), idParam(c, "postId"));
  return c.json({ ok: true });
});

// --- search ----------------------------------------------------------------------------------

doc("get", "/search/posts", "Search public posts (words, or @handle for one author)", {
  query: searchQuerySchema,
});
discussions.get("/search/posts", queryParams(searchQuerySchema), async (c) => {
  const q = c.req.valid("query");
  const viewer = await optionalWallet(c);
  // The shared counter (a Durable Object), not one per isolate: a script can't dodge it by
  // landing on another isolate. Signed-out readers are counted by IP.
  await rateLimit(
    env(c),
    `disc:search:${viewer ?? c.req.header("cf-connecting-ip") ?? "local"}`,
    SEARCH_LIMIT,
    60,
  );
  // Only public posts are ever indexed; private scopes are not searchable.
  if (q.scope !== "public") return c.json({ items: [], nextCursor: null });
  return c.json(await searchPosts(env(c), q.q, viewer, q.cursor));
});

// --- media -----------------------------------------------------------------------------------

doc("get", "/media/config", "Whether image uploads are on, and their limits");
discussions.get("/media/config", (c) =>
  c.json({
    enabled: imagesOn(env(c)),
    maxBytes: MEDIA_LIMITS.maxBytes,
    maxSide: MEDIA_LIMITS.maxSide,
  }),
);
doc("post", "/media", "Upload one image (WebP, PNG or JPEG bytes, at most 600 KB)", { auth: true });
discussions.post("/media", requireSession, async (c) => {
  return c.json(await uploadMedia(env(c), me(c), c.req.raw), 201);
});
doc("get", "/media/{id}", "One image");
discussions.get("/media/:id", async (c) => serveMedia(env(c), idParam(c), await optionalWallet(c)));
