// Discussions: feeds (recent, following, trending, popular), search and the trending job.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { type PostPage, type PostView, ulidFloor } from "@safecrack/shared/discussions";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetDeps, setDeps } from "../src/discussions/deps";
import { clearFeedCache, ftsQuery } from "../src/discussions/feed";
import { ulid } from "../src/discussions/posts";
import {
  computeTrending,
  runTrending,
  trendingJob,
  writeTrending,
} from "../src/discussions/trending";
import { resetLocalLimits } from "../src/lib/rate-limit";
import { call, get, type Player, player, post } from "./discussions-helpers";
import worker from "../src/index";
import { api, BASE } from "./helpers";

beforeEach(async () => {
  clearFeedCache();
  resetLocalLimits();
  await env.DB.exec("DELETE FROM posts; DELETE FROM reactions; DELETE FROM post_trending;");
});
afterEach(() => resetDeps());

/** A cron tick at minute 15 of an hour: trending is due, popular (minute 30) is not. */
const quarterPast = () => Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 15 * 60_000;

const ids = (p: { items: PostView[] }) => p.items.map((x) => x.id);

/** A post written straight to D1 `ageHours` ago (the API can only write "now"). */
async function oldPost(author: string, ageHours: number, body = "old news", nowMs = Date.now()) {
  const id = ulid(nowMs - ageHours * 3_600_000);
  await env.DB.prepare(
    `INSERT INTO posts (id, author, scope_kind, scope_id, root_id, body, created_at)
     VALUES (?, ?, 'public', '', ?, ?, ?)`,
  )
    .bind(id, author, id, body, Math.floor(nowMs / 1000 - ageHours * 3600))
    .run();
  return id;
}

async function reactAs(who: Player[], id: string, kind = "like") {
  for (const w of who) {
    expect((await call("PUT", `/api/v1/posts/${id}/reaction`, w, { kind })).status).toBe(200);
  }
}

describe("public feed", () => {
  it("newest first, 20 a page, cursor by id, deleted posts left out", async () => {
    const people = await Promise.all(Array.from({ length: 5 }, () => player()));
    const made: string[] = [];
    for (let i = 0; i < 22; i++) made.push((await post(people[i % 5] as Player)).post.id);
    await call("DELETE", `/api/v1/posts/${made[21]}`, people[1] as Player);
    const p1 = (await get<PostPage>("/api/v1/feed/public")).body;
    expect(ids(p1)).toEqual(made.slice(1, 21).reverse());
    const p2 = (await get<PostPage>(`/api/v1/feed/public?cursor=${p1.nextCursor}`)).body;
    expect(ids(p2)).toEqual([made[0]]);
    expect(p2.nextCursor).toBeNull();
  });

  it("removes blocked and muted authors for the viewer", async () => {
    const [a, b, c, viewer] = await Promise.all([player(), player(), player(), player()]);
    const pa = (await post(a as Player)).post.id;
    const pb = (await post(b as Player)).post.id;
    const pc = (await post(c as Player)).post.id;
    setDeps({
      blockedSet: async () => new Set([(a as Player).wallet]),
      mutedSet: async () => new Set([(b as Player).wallet]),
    });
    const seen = ids((await get<PostPage>("/api/v1/feed/public", viewer)).body);
    expect(seen).toEqual([pc]);
    resetDeps();
    expect(ids((await get<PostPage>("/api/v1/feed/public")).body)).toEqual([pc, pb, pa]);
  });

  it("answers 304 to a matching ETag for signed-out readers", async () => {
    await post(await player());
    const first = await api("/api/v1/feed/public");
    const etag = first.headers.get("etag") as string;
    expect(etag).toBeTruthy();
    const again = await api("/api/v1/feed/public", { headers: { "if-none-match": etag } });
    expect(again.status).toBe(304);
  });

  it("following tab: only followed authors, last 72 hours; needs sign-in", async () => {
    const [me, f1, f2, other] = await Promise.all([player(), player(), player(), player()]);
    const p1 = (await post(f1 as Player)).post.id;
    await oldPost((f2 as Player).wallet, 80);
    const p2 = (await post(f2 as Player)).post.id;
    await post(other as Player);
    setDeps({ followingIds: async () => [(f1 as Player).wallet, (f2 as Player).wallet] });
    const feed = await get<PostPage>("/api/v1/feed/public?tab=following", me);
    expect(ids(feed.body)).toEqual([p2, p1]);
    expect((await get("/api/v1/feed/public?tab=following")).status).toBe(401);
  });

  it("is a 404 when the feature flag is off", async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${BASE}/api/v1/feed/public`) as Parameters<typeof worker.fetch>[0],
      { ...env, FEATURE_DISCUSSIONS: undefined } as typeof env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(404);
  });
});

describe("trending", () => {
  it("ranks by distinct, aged, unflagged engagement with time decay", async () => {
    const now = Date.now();
    const author = await player();
    const fans = await Promise.all(Array.from({ length: 4 }, () => player()));
    const fresh = await Promise.all(Array.from({ length: 6 }, () => player(60)));
    const hot = (await post(author)).post.id;
    const stale = await oldPost(author.wallet, 30, "yesterday's call", now);
    const spammed = (await post(fans[0] as Player)).post.id;
    await reactAs(fans.slice(0, 3), hot, "fire");
    await reactAs(fans.slice(0, 3), stale, "fire");
    // New accounts (under an hour old) pile on: they don't count.
    await reactAs(fresh, spammed, "fire");
    await reactAs([fans[1] as Player], spammed);
    // The author reacting to their own post doesn't count either.
    await reactAs([fans[0] as Player], spammed);

    const rows = await computeTrending(env, "trending", now + 1000);
    const order = rows.map((r) => r.post_id);
    expect(order[0]).toBe(hot);
    expect(order).toContain(stale);
    expect(order.indexOf(hot)).toBeLessThan(order.indexOf(stale));
    // spammed has 8 reactions but only one counts.
    const s = rows.find((r) => r.post_id === spammed);
    const h = rows.find((r) => r.post_id === hot);
    expect(s?.score ?? 0).toBeLessThan((h?.score ?? 0) / 3);
  });

  it("leaves out authors with a held post in the last 7 days", async () => {
    const author = await player();
    const fans = await Promise.all(Array.from({ length: 3 }, () => player()));
    const p = (await post(author)).post.id;
    await reactAs(fans, p);
    expect(
      (await computeTrending(env, "trending", Date.now() + 1000)).map((r) => r.post_id),
    ).toContain(p);
    await post(author, { body: "my notes https://bit.ly/x" });
    expect(
      (await computeTrending(env, "trending", Date.now() + 1000)).map((r) => r.post_id),
    ).not.toContain(p);
  });

  it("a re-run for the same tick writes identical rows; the tab reads them", async () => {
    const author = await player();
    const fans = await Promise.all(Array.from({ length: 2 }, () => player()));
    const p = (await post(author)).post.id;
    await reactAs(fans, p);
    const tick = quarterPast(); // minute 15: only trending is due
    await runTrending(env, tick);
    const first = await env.DB.prepare("SELECT * FROM post_trending ORDER BY post_id").all();
    await runTrending(env, tick);
    const second = await env.DB.prepare("SELECT * FROM post_trending ORDER BY post_id").all();
    expect(second.results).toEqual(first.results);
    expect(first.results).toHaveLength(1);
    const tab = await get<PostPage>("/api/v1/feed/public?tab=trending");
    expect(ids(tab.body)).toEqual([p]);
  });

  it("writes only what changed: new rows, dropped rows, and scores that moved 10% or more", async () => {
    const row = (i: number, score: number) => ({
      kind: "popular" as const,
      scope: "public",
      post_id: ulidFloor(1000 + i),
      score,
    });
    const first = [row(1, 10), row(2, 8), row(3, 6)];
    expect(await writeTrending(env, "popular", first, 100)).toBe(3);
    // Same input again: nothing to write. A 5% drift on one row: still nothing.
    expect(await writeTrending(env, "popular", first, 200)).toBe(0);
    expect(await writeTrending(env, "popular", [row(1, 10.5), row(2, 8), row(3, 6)], 200)).toBe(0);
    // One row moved 50%, one dropped out, one is new: 3 writes.
    const next = [row(1, 15), row(2, 8), row(4, 5)];
    expect(await writeTrending(env, "popular", next, 300)).toBe(3);
    const { results } = await env.DB.prepare(
      "SELECT post_id, score, computed_at FROM post_trending ORDER BY post_id",
    ).all<{ post_id: string; score: number; computed_at: number }>();
    expect(results.map((r) => [r.post_id, r.score, r.computed_at])).toEqual([
      [ulidFloor(1001), 15, 300],
      [ulidFloor(1002), 8, 100], // kept as it was
      [ulidFloor(1004), 5, 300],
    ]);
  });

  it("the jobs do nothing while the feature is off", async () => {
    const author = await player();
    const fans = await Promise.all(Array.from({ length: 2 }, () => player()));
    const p = (await post(author)).post.id;
    await reactAs(fans, p);
    const at = quarterPast();
    await trendingJob.run({ ...env, FEATURE_DISCUSSIONS: "off" } as never, {} as never, at);
    const none = await env.DB.prepare("SELECT COUNT(*) AS n FROM post_trending").first<{
      n: number;
    }>();
    expect(none?.n).toBe(0);
    await trendingJob.run(env as never, {} as never, at);
    const some = await env.DB.prepare("SELECT COUNT(*) AS n FROM post_trending").first<{
      n: number;
    }>();
    expect(some?.n).toBe(1);
  });

  it("pages the trending tab 20 at a time", async () => {
    const now = Math.floor(Date.now() / 1000);
    const author = await player();
    const rows: string[] = [];
    for (let i = 0; i < 25; i++) {
      const id = await oldPost(author.wallet, 1 + i / 100, `ranked ${i}`);
      rows.push(`('trending', 'public', '${id}', ${100 - i}, ${now})`);
    }
    await env.DB.exec(
      `INSERT INTO post_trending (kind, scope, post_id, score, computed_at) VALUES ${rows.join(",")}`,
    );
    clearFeedCache();
    const p1 = (await get<PostPage>("/api/v1/feed/public?tab=trending")).body;
    expect(p1.items).toHaveLength(20);
    expect(p1.items[0]?.body).toBe("ranked 0");
    const p2 = (await get<PostPage>(`/api/v1/feed/public?tab=trending&cursor=${p1.nextCursor}`))
      .body;
    expect(p2.items.map((x) => x.body)).toEqual([
      "ranked 20",
      "ranked 21",
      "ranked 22",
      "ranked 23",
      "ranked 24",
    ]);
    expect(p2.nextCursor).toBeNull();
  });
});

describe("search", () => {
  it("finds public posts, hides held and private ones, escapes FTS syntax", async () => {
    const a = await player();
    const hit = (await post(a, { body: "Bullish on SOL into the weekend" })).post.id;
    await post(a, { body: "SOL pump https://bit.ly/sol" }); // held
    const deleted = (await post(a, { body: "SOL thoughts I regret" })).post.id;
    await call("DELETE", `/api/v1/posts/${deleted}`, a);
    const res = await get<PostPage>("/api/v1/search/posts?q=sol");
    expect(ids(res.body)).toEqual([hit]);
    // Prefix match on the last word.
    expect(ids((await get<PostPage>("/api/v1/search/posts?q=weeke")).body)).toEqual([hit]);
    // FTS operators are plain words, not syntax.
    for (const q of ['sol" OR "x', "NOT sol", "sol*", "body:sol", "(sol", "NEAR(sol weekend)"]) {
      const r = await get<PostPage>(`/api/v1/search/posts?q=${encodeURIComponent(q)}`);
      expect(r.status).toBe(200);
    }
    expect(ftsQuery(['a"b', "cd"])).toBe('"a""b" "cd"*');
    expect((await get("/api/v1/search/posts?q=s")).status).toBe(400);
    expect((await get(`/api/v1/search/posts?q=${"x".repeat(61)}`)).status).toBe(400);
  });

  it("edits re-index and private scopes are never searchable", async () => {
    const a = await player();
    const p = (await post(a, { body: "first words" })).post.id;
    await call("PATCH", `/api/v1/posts/${p}`, a, { body: "second thoughts" });
    expect(ids((await get<PostPage>("/api/v1/search/posts?q=first")).body)).toEqual([]);
    expect(ids((await get<PostPage>("/api/v1/search/posts?q=second")).body)).toEqual([p]);
    const priv = await get<PostPage>("/api/v1/search/posts?q=second&scope=community:club");
    expect(priv.body.items).toEqual([]);
  });

  it("is rate limited to 30 a minute", async () => {
    // The shared counter (a Durable Object), keyed by IP for signed-out readers.
    const search = () =>
      api("/api/v1/search/posts?q=hello", { headers: { "cf-connecting-ip": "203.0.113.77" } });
    for (let i = 0; i < 30; i++) expect((await search()).status).toBe(200);
    expect((await search()).status).toBe(429);
    // Another reader is unaffected.
    expect((await get("/api/v1/search/posts?q=hello")).status).toBe(200);
  });

  it("reads few rows per query (D1 meta)", async () => {
    const a = await player();
    for (let i = 0; i < 5; i++) await post(a, { body: `vault talk number ${i}` });
    const r = await env.DB.prepare(
      `SELECT p.id FROM posts_fts f JOIN posts p ON p.seq = f.rowid
       WHERE posts_fts MATCH ? ORDER BY f.rowid DESC LIMIT 21`,
    )
      .bind('"vault"')
      .all();
    expect(r.results).toHaveLength(5);
    expect(r.meta.rows_read).toBeLessThan(100);
  });
});
