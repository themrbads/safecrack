// Discussions: reactions, reposts and bookmarks. Every toggle is idempotent and counters equal
// a recount of the rows after every step.
import { env } from "cloudflare:test";
import type { PostPage, PostView } from "@safecrack/shared/discussions";
import { afterEach, describe, expect, it } from "vitest";
import { resetDeps, setDeps } from "../src/discussions/deps";
import { call, cid, get, player, post, recount } from "./discussions-helpers";

afterEach(() => resetDeps());

const json = async (res: Response) => ((await res.json()) as { post: PostView }).post;

async function exact(id: string) {
  const c = await recount(id);
  expect(c.got).toEqual(c.want);
  return c.got;
}

describe("reactions", () => {
  it("one per wallet: setting twice is one, switching replaces, removing twice is safe", async () => {
    const a = await player();
    const b = await player();
    const p = (await post(a)).post;
    const path = `/api/v1/posts/${p.id}/reaction`;
    await call("PUT", path, b, { kind: "fire" });
    const twice = await json(await call("PUT", path, b, { kind: "fire" }));
    expect(twice.reactions).toEqual({ fire: 1 });
    expect(twice.my?.reaction).toBe("fire");
    expect((await exact(p.id)).reaction).toBe(1);
    const switched = await json(await call("PUT", path, b, { kind: "bull" }));
    expect(switched.reactions).toEqual({ fire: 0, bull: 1 });
    expect(switched.reactionCount).toBe(1);
    await call("PUT", path, a, { kind: "bull" });
    expect((await exact(p.id)).reaction).toBe(2);
    await call("DELETE", path, b);
    const gone = await json(await call("DELETE", path, b));
    expect(gone.reactions).toEqual({ fire: 0, bull: 1 });
    expect(gone.my?.reaction).toBeNull();
    expect((await exact(p.id)).reaction).toBe(1);
  });

  it("refuses unknown kinds, signed-out callers and blocked pairs", async () => {
    const a = await player();
    const b = await player();
    const p = (await post(a)).post;
    const path = `/api/v1/posts/${p.id}/reaction`;
    expect((await call("PUT", path, b, { kind: "heart" })).status).toBe(400);
    expect((await call("PUT", path, { wallet: "", cookie: "" }, { kind: "like" })).status).toBe(
      401,
    );
    setDeps({ canInteract: async () => ({ ok: false, reason: "blocked" }) });
    const res = await call("PUT", path, b, { kind: "like" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(
      "This post isn't available",
    );
  });
});

describe("reposts and quotes", () => {
  it("one repost per wallet; a quote is a post with quote_id and counts too", async () => {
    const a = await player();
    const b = await player();
    const p = (await post(a)).post;
    const path = `/api/v1/posts/${p.id}/repost`;
    await call("POST", path, b, {});
    expect((await json(await call("POST", path, b, {}))).repostCount).toBe(1);
    const quote = await call("POST", path, b, { comment: "this call aged well", clientId: cid() });
    expect(quote.status).toBe(201);
    const q = await json(quote);
    expect(q.quoteId).toBe(p.id);
    expect(q.quote?.id).toBe(p.id);
    expect((await exact(p.id)).repost).toBe(2);
    await call("DELETE", path, b);
    await call("DELETE", path, b);
    expect((await exact(p.id)).repost).toBe(1);
  });

  it("refuses reposts and quotes of private-scope posts", async () => {
    const a = await player();
    const b = await player();
    // Write a community post directly (no community policy exists yet).
    await env.DB.prepare(
      `INSERT INTO posts (id, author, scope_kind, scope_id, root_id, body, created_at)
       VALUES ('01JPRVATE0000000000000000A', ?, 'community', 'club', '01JPRVATE0000000000000000A',
       'members only', unixepoch())`,
    )
      .bind(a.wallet)
      .run();
    const { registerScopePolicy, clearScopePolicies } = await import("../src/discussions/deps");
    registerScopePolicy("community", {
      canRead: async () => true,
      canPost: async () => true,
      canModerate: async () => false,
    });
    try {
      const res = await call("POST", "/api/v1/posts/01JPRVATE0000000000000000A/repost", b, {});
      expect(res.status).toBe(403);
      const quote = await post(b, { quoteId: "01JPRVATE0000000000000000A" });
      expect(quote.status).toBe(400);
    } finally {
      clearScopePolicies();
    }
  });
});

describe("bookmarks", () => {
  it("private to the owner, idempotent, newest first", async () => {
    const a = await player();
    const b = await player();
    const p1 = (await post(a)).post;
    const p2 = (await post(a)).post;
    expect((await call("PUT", `/api/v1/bookmarks/${p1.id}`, b)).status).toBe(200);
    expect((await call("PUT", `/api/v1/bookmarks/${p1.id}`, b)).status).toBe(200);
    await env.DB.prepare("UPDATE bookmarks SET created_at = created_at - 10 WHERE post_id = ?")
      .bind(p1.id)
      .run();
    await call("PUT", `/api/v1/bookmarks/${p2.id}`, b);
    const mine = await get<PostPage>("/api/v1/bookmarks", b);
    expect(mine.body.items.map((p) => p.id)).toEqual([p2.id, p1.id]);
    expect(mine.body.items[0]?.my?.bookmarked).toBe(true);
    expect((await get<PostPage>("/api/v1/bookmarks", a)).body.items).toEqual([]);
    expect((await get("/api/v1/bookmarks")).status).toBe(401);
    expect((await exact(p1.id)).bookmark).toBe(1);
    await call("DELETE", `/api/v1/bookmarks/${p1.id}`, b);
    await call("DELETE", `/api/v1/bookmarks/${p1.id}`, b);
    expect((await exact(p1.id)).bookmark).toBe(0);
  });

  it("caps at 500 bookmarks", async () => {
    const a = await player();
    const b = await player();
    const p = (await post(a)).post;
    const now = Math.floor(Date.now() / 1000);
    // 500 bookmarks of other ids, written directly.
    const rows = Array.from({ length: 500 }, (_, i) => `('${b.wallet}', 'X${i}', ${now})`);
    for (let i = 0; i < rows.length; i += 100) {
      await env.DB.exec(
        `INSERT INTO bookmarks (wallet, post_id, created_at) VALUES ${rows.slice(i, i + 100).join(",")}`,
      );
    }
    const res = await call("PUT", `/api/v1/bookmarks/${p.id}`, b);
    expect(res.status).toBe(409);
    expect((await exact(p.id)).bookmark).toBe(0);
  });
});
