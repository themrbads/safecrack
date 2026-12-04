// Discussions: the review round. Rate limits on cheap writes, the reaction race, kept text of
// deleted posts, the hidden-wallet ticket, the community fan-out cap.
import { env } from "cloudflare:test";
import type { PostView } from "@safecrack/shared/discussions";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type NotifyInput, resetDeps, setDeps } from "../src/discussions/deps";
import { postAdapter } from "../src/discussions/posts";
import { call, community, get, player, post, recount } from "./discussions-helpers";

afterEach(() => resetDeps());

describe("rate limits on cheap writes", () => {
  it("edits: 10 an hour, then 429", async () => {
    const a = await player();
    const p = (await post(a)).post;
    for (let i = 0; i < 10; i++) {
      expect(
        (await call("PATCH", `/api/v1/posts/${p.id}`, a, { body: `edit ${i} ${p.id}` })).status,
      ).toBe(200);
    }
    expect((await call("PATCH", `/api/v1/posts/${p.id}`, a, { body: "one more" })).status).toBe(
      429,
    );
  });

  it("unreact, unrepost and bookmark toggles: 60 an hour, then 429", async () => {
    const a = await player();
    const b = await player();
    const p = (await post(a)).post;
    for (let i = 0; i < 60; i++) {
      expect((await call("DELETE", `/api/v1/posts/${p.id}/reaction`, b)).status).toBe(200);
    }
    expect((await call("DELETE", `/api/v1/posts/${p.id}/reaction`, b)).status).toBe(429);
    expect((await call("PUT", `/api/v1/bookmarks/${p.id}`, b)).status).toBe(429);
    expect((await call("DELETE", `/api/v1/posts/${p.id}/repost`, b)).status).toBe(429);
  });
});

describe("reactions under concurrency", () => {
  it("two switches at once leave the counts equal to the rows", async () => {
    const a = await player();
    const b = await player();
    const p = (await post(a)).post;
    const path = `/api/v1/posts/${p.id}/reaction`;
    await call("PUT", path, b, { kind: "like" });
    await Promise.all([
      call("PUT", path, b, { kind: "fire" }),
      call("PUT", path, b, { kind: "bull" }),
      call("DELETE", path, b),
      call("PUT", path, b, { kind: "fire" }),
    ]);
    const c = await recount(p.id);
    expect(c.got).toEqual(c.want);
    const row = await env.DB.prepare("SELECT reaction_counts FROM posts WHERE id = ?")
      .bind(p.id)
      .first<{ reaction_counts: string }>();
    const counts = JSON.parse(row?.reaction_counts ?? "{}") as Record<string, number>;
    const mine = await env.DB.prepare("SELECT kind FROM reactions WHERE post_id = ? AND wallet = ?")
      .bind(p.id, b.wallet)
      .first<{ kind: string }>();
    for (const [k, n] of Object.entries(counts)) expect(n).toBe(mine?.kind === k ? 1 : 0);
  });
});

describe("deleted posts keep their text for moderators", () => {
  it("describe still shows it, and prune drops it after the deleted cutoff", async () => {
    const a = await player();
    const p = (await post(a, { body: "something I regret saying" })).post;
    await call("DELETE", `/api/v1/posts/${p.id}`, a);
    const seen = await get<{ post: PostView }>(`/api/v1/posts/${p.id}`);
    expect(seen.body.post.body).toBe("");
    const info = await postAdapter.describe(env as never, p.id);
    expect(info?.text).toBe("something I regret saying");
    // A removal by a moderator keeps the same text, not an empty one.
    await postAdapter.remove(env as never, p.id, "spam");
    expect((await postAdapter.describe(env as never, p.id))?.text).toBe(
      "something I regret saying",
    );
    const now = Math.floor(Date.now() / 1000);
    // Removed posts follow the `removed` cutoff; this one is removed, so `deleted` leaves it alone.
    await postAdapter.prune(env as never, { removed: 0, held: 0, deleted: now + 10 }, 50);
    expect((await postAdapter.describe(env as never, p.id))?.text).toBe(
      "something I regret saying",
    );
    const q = (await post(a, { body: "another one" })).post;
    await call("DELETE", `/api/v1/posts/${q.id}`, a);
    expect(
      await postAdapter.prune(env as never, { removed: 0, held: 0, deleted: now - 10 }, 50),
    ).toBe(0);
    expect(
      await postAdapter.prune(env as never, { removed: 0, held: 0, deleted: now + 10 }, 50),
    ).toBe(1);
    expect(await postAdapter.describe(env as never, q.id)).toBeNull();
  });
});

describe("hidden wallets and tickets", () => {
  it("a hidden-wallet author's ticket is shown to its owner only", async () => {
    const a = await player();
    const other = await player();
    const ticket = "TicketHiddenAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO tickets (address, round, pool, owner) VALUES (?, 'r', 'p', ?)",
      ).bind(ticket, a.wallet),
      env.DB.prepare(
        `INSERT INTO profiles (wallet, handle, wallet_visibility, created_at, updated_at)
         VALUES (?, ?, 'hidden', 0, 0)`,
      ).bind(a.wallet, `hid_${crypto.randomUUID().slice(0, 6)}`),
    ]);
    const made = await post(a, { ticket });
    expect(made.status).toBe(201);
    expect(made.post.ticket).toBe(ticket); // the owner
    const id = made.post.id;
    expect((await get<{ post: PostView }>(`/api/v1/posts/${id}`, a)).body.post.ticket).toBe(ticket);
    expect(
      (await get<{ post: PostView }>(`/api/v1/posts/${id}`, other)).body.post.ticket,
    ).toBeNull();
    expect((await get<{ post: PostView }>(`/api/v1/posts/${id}`)).body.post.ticket).toBeNull();
    // A public wallet still shows it.
    const b = await player();
    await env.DB.prepare(
      "INSERT INTO tickets (address, round, pool, owner) VALUES ('TicketKnownBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', 'r', 'p', ?)",
    )
      .bind(b.wallet)
      .run();
    const open = await post(b, { ticket: "TicketKnownBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" });
    expect(
      (await get<{ post: PostView }>(`/api/v1/posts/${open.post.id}`, other)).body.post.ticket,
    ).toBe("TicketKnownBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB");
  });
});

describe("community post fan-out", () => {
  it("tells at most 5 members, so one post stays under the subrequest cap", async () => {
    const owner = await player();
    const members = await Promise.all(Array.from({ length: 9 }, () => player()));
    const scope = await community(
      "bigclub",
      owner.wallet,
      "public",
      members.map((m) => ({ wallet: m.wallet, notify: "all" as const })),
    );
    const sent: NotifyInput[] = [];
    setDeps({ notify: async (_e, n) => void sent.push(n) });
    await post(owner, { scope });
    await vi.waitFor(() =>
      expect(sent.filter((s) => s.kind === "community_post").length).toBeGreaterThan(0),
    );
    expect(sent.filter((s) => s.kind === "community_post")).toHaveLength(5);
  });
});

describe("community media", () => {
  it("is for members only and never cached by shared caches", async () => {
    // Needs the image flag and a bucket: both are on in the test env.
    const owner = await player();
    const outsider = await player();
    const scope = await community("pics", owner.wallet, "private");
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const { exports } = await import("cloudflare:workers");
    const res = await exports.default.fetch("https://safecrack.test/api/v1/media", {
      method: "POST",
      headers: { "content-type": "image/png", cookie: owner.cookie },
      body: bytes,
    });
    const { id } = (await res.json()) as { id: string };
    expect((await post(owner, { scope, media: [id] })).status).toBe(201);
    const get1 = (cookie?: string) =>
      exports.default.fetch(`https://safecrack.test/api/v1/media/${id}`, {
        headers: cookie ? { cookie } : {},
      });
    const mine = await get1(owner.cookie);
    expect(mine.status).toBe(200);
    expect(mine.headers.get("cache-control")).toBe("private, no-store");
    expect((await get1(outsider.cookie)).status).toBe(404);
    expect((await get1()).status).toBe(404);
  });
});
