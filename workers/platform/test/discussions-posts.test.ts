// Discussions: posts, replies, threads, counters, edit and delete, safety wiring.
import { env } from "cloudflare:test";
import type { PostView } from "@safecrack/shared/discussions";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type NotifyInput, resetDeps, setDeps } from "../src/discussions/deps";
import { postAdapter } from "../src/discussions/posts";
import { acceptGuidelines } from "../src/safety";
import { clearAccountCaches } from "../src/safety/accounts";
import { clearBlockCache } from "../src/safety/blocks";
import { clearSanctionCaches } from "../src/safety/sanctions";
import { api } from "./helpers";
import { call, cid, community, get, player, post, recount } from "./discussions-helpers";

type Thread = {
  post: PostView;
  ancestors: PostView[];
  items: PostView[];
  nextCursor: string | null;
};

afterEach(() => {
  resetDeps();
  vi.useRealTimers();
});

describe("posting", () => {
  it("needs a session (401) and the feature flag", async () => {
    const res = await api("/api/v1/posts", { body: { clientId: cid(), body: "hi" } });
    expect(res.status).toBe(401);
  });

  it("creates a post, and the same client id twice is one post", async () => {
    const a = await player();
    const clientId = cid();
    const first = await post(a, { clientId, body: "gm vault" });
    expect(first.status).toBe(201);
    expect(first.post).toMatchObject({ body: "gm vault", depth: 0, state: "ok", mine: true });
    expect(first.post.rootId).toBe(first.post.id);
    const again = await post(a, { clientId, body: "gm vault" });
    expect(again.status).toBe(200);
    expect(again.post.id).toBe(first.post.id);
    const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM posts WHERE author = ?")
      .bind(a.wallet)
      .first<{ n: number }>()) as { n: number };
    expect(n).toBe(1);
  });

  it("refuses empty, too long, duplicate text and bad links", async () => {
    const a = await player();
    expect((await post(a, { body: "   " })).status).toBe(400);
    expect((await post(a, { body: "x".repeat(1501) })).status).toBe(400);
    expect((await post(a, { body: "same words" })).status).toBe(201);
    expect((await post(a, { body: "same words" })).status).toBe(409);
    const js = await post(a, { body: "click javascript:alert(1)" });
    expect(js.status).toBe(400);
    const three = await post(a, { body: "https://a.com https://b.com https://c.com" });
    expect(three.error?.message).toMatch(/At most 2 links/);
  });

  it("holds posts with shortener links: visible to the author only, not in the feed", async () => {
    const a = await player();
    const other = await player();
    const held = await post(a, { body: "my notes https://bit.ly/xyz" });
    expect(held.status).toBe(201);
    expect(held.post.state).toBe("held");
    expect((await get(`/api/v1/posts/${held.post.id}`, a)).status).toBe(200);
    expect((await get(`/api/v1/posts/${held.post.id}`, other)).status).toBe(404);
    expect((await get(`/api/v1/posts/${held.post.id}`)).status).toBe(404);
    const feed = await get<{ items: PostView[] }>("/api/v1/feed/public", other);
    expect(feed.body.items.some((p) => p.id === held.post.id)).toBe(false);
    const own = await get<{ items: PostView[] }>("/api/v1/feed/public", a);
    expect(own.body.items.some((p) => p.id === held.post.id)).toBe(true);
  });

  it("checkContent: hold stores held, block refuses with a plain message", async () => {
    const a = await player();
    setDeps({ checkContent: async () => ({ verdict: "hold", labels: ["spam"], score: 0.7 }) });
    expect((await post(a)).post.state).toBe("held");
    setDeps({ checkContent: async () => ({ verdict: "block", labels: ["abuse"], score: 1 }) });
    const blocked = await post(a);
    expect(blocked.status).toBe(400);
    expect(blocked.error?.message).toMatch(/guidelines/);
  });

  it("a sanctioned wallet can't post (canPostIn)", async () => {
    const a = await player();
    setDeps({ canPostIn: async () => ({ ok: false, reason: "sanctioned" }) });
    expect((await post(a)).status).toBe(403);
  });

  it("the real safety module: guidelines first, a real mute refuses, a real block hides the reply", async () => {
    const fresh = await player();
    await env.DB.prepare("DELETE FROM safety_acceptances WHERE wallet = ?")
      .bind(fresh.wallet)
      .run();
    clearAccountCaches();
    const refused = await post(fresh);
    expect(refused.status).toBe(403);
    expect(refused.error?.message).toMatch(/guidelines/);
    await acceptGuidelines(env, fresh.wallet);
    expect((await post(fresh)).status).toBe(201);

    const muted = await player();
    await env.DB.prepare(
      `INSERT INTO sanctions (wallet, scope, kind, reason, issued_by, created_at)
       VALUES (?, 'global', 'mute', 'spam', 'mod', ?)`,
    )
      .bind(muted.wallet, Math.floor(Date.now() / 1000))
      .run();
    clearSanctionCaches();
    expect((await post(muted)).status).toBe(403);

    const a = await player();
    const b = await player();
    const root = (await post(a)).post;
    await env.DB.prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?1, ?2, 0)")
      .bind(a.wallet, b.wallet)
      .run();
    clearBlockCache();
    expect((await post(b, { parentId: root.id })).status).toBe(404); // "Not available", no hint who blocked
  });

  it("community posts: members only, and a private community is invisible to others", async () => {
    const owner = await player();
    const member = await player();
    const outsider = await player();
    expect((await post(owner, { scope: "community:nope" })).status).toBe(404);
    const scope = await community("pclub", owner.wallet, "private", [{ wallet: member.wallet }]);
    const p = await post(member, { scope });
    expect(p.status).toBe(201);
    expect(p.post.scope).toBe(scope);
    expect((await post(outsider, { scope })).status).toBe(404);
    expect((await post(outsider, { parentId: p.post.id })).status).toBe(404);
    expect((await get(`/api/v1/posts/${p.post.id}`, outsider)).status).toBe(404);
    expect((await get(`/api/v1/posts?scope=${scope}`, outsider)).status).toBe(404);
    const feed = await get<{ items: PostView[] }>(`/api/v1/posts?scope=${scope}`, owner);
    expect(feed.body.items.map((x) => x.id)).toEqual([p.post.id]);
    // Never in the public feed.
    const pub = await get<{ items: PostView[] }>("/api/v1/feed/public", member);
    expect(pub.body.items.some((x) => x.id === p.post.id)).toBe(false);
  });

  it("rate limits new accounts harder (2 posts in the first hour)", async () => {
    const fresh = await player(60);
    expect((await post(fresh)).status).toBe(201);
    expect((await post(fresh)).status).toBe(201);
    const third = await post(fresh);
    expect(third.status).toBe(429);
    expect(third.error?.message).toMatch(/New accounts/);
  });

  it("checks attached tickets belong to the author", async () => {
    const a = await player();
    const b = await player();
    await env.DB.prepare(
      "INSERT INTO tickets (address, round, pool, owner) VALUES ('TicketAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'r', 'p', ?)",
    )
      .bind(a.wallet)
      .run();
    const ticket = "TicketAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    expect((await post(b, { ticket })).status).toBe(400);
    const ok = await post(a, { ticket });
    expect(ok.status).toBe(201);
    expect(ok.post.ticket).toBe(ticket);
  });
});

describe("threads", () => {
  it("caps depth at 4 and flattens deeper replies with an 'in reply to' label", async () => {
    const people = await Promise.all([1, 2, 3, 4, 5, 6].map(() => player()));
    let parent = (await post(people[0] as never)).post;
    const chain = [parent];
    for (let d = 1; d <= 5; d++) {
      parent = (await post(people[d] as never, { parentId: parent.id })).post;
      chain.push(parent);
    }
    const [, d1, d2, d3, d4, d5] = chain as PostView[];
    expect([d1, d2, d3, d4].map((p) => p?.depth)).toEqual([1, 2, 3, 4]);
    // Replying to depth 4 stores a sibling at depth 4 that answers d4's author.
    expect(d5?.depth).toBe(4);
    expect(d5?.parentId).toBe(d3?.id);
    expect(d5?.replyTo?.wallet).toBe(people[4]?.wallet);
    const root = chain[0] as PostView;
    const c = await recount(root.id);
    expect(c.got).toEqual(c.want);
    expect(c.got.comment).toBe(5);
    const d3c = await recount(d3?.id as string);
    expect(d3c.got.reply).toBe(2);
  });

  it("loads the thread: replies oldest first, 2 children each, then the branch", async () => {
    const a = await player();
    const others = await Promise.all([1, 2, 3].map(() => player()));
    const root = (await post(a)).post;
    const r1 = (await post(others[0] as never, { parentId: root.id })).post;
    const r2 = (await post(others[1] as never, { parentId: root.id })).post;
    for (const o of others) await post(o, { parentId: r1.id });
    const t = await get<Thread>(`/api/v1/posts/${root.id}/thread`);
    expect(t.status).toBe(200);
    expect(t.body.items.map((p) => p.id)).toEqual([r1.id, r2.id]);
    expect(t.body.items[0]?.children).toHaveLength(2);
    expect(t.body.items[0]?.replyCount).toBe(3);
    const branch = await get<{ items: PostView[] }>(`/api/v1/posts/${r1.id}/replies`);
    expect(branch.body.items).toHaveLength(3);
    // A deep link to a reply shows the way up.
    const deep = await get<Thread>(`/api/v1/posts/${branch.body.items[0]?.id}/thread`);
    expect(deep.body.ancestors.map((p) => p.id)).toEqual([root.id, r1.id]);
  });

  it("pages replies 20 at a time", async () => {
    const a = await player();
    const root = (await post(a)).post;
    const repliers = await Promise.all([1, 2].map(() => player()));
    for (let i = 0; i < 21; i++) await post(repliers[i % 2] as never, { parentId: root.id });
    const p1 = await get<Thread>(`/api/v1/posts/${root.id}/thread`);
    expect(p1.body.items).toHaveLength(20);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await get<Thread>(`/api/v1/posts/${root.id}/thread?cursor=${p1.body.nextCursor}`);
    expect(p2.body.items).toHaveLength(1);
    expect(p2.body.nextCursor).toBeNull();
  });

  it("hides a blocked author's replies, and blocked pairs can't reply", async () => {
    const a = await player();
    const b = await player();
    const c = await player();
    const root = (await post(a)).post;
    const fromB = (await post(b, { parentId: root.id })).post;
    const fromC = (await post(c, { parentId: root.id })).post;
    setDeps({
      blockedSet: async (_e, w) =>
        new Set(w === a.wallet ? [b.wallet] : w === b.wallet ? [a.wallet] : []),
    });
    const t = await get<Thread>(`/api/v1/posts/${root.id}/thread`, a);
    expect(t.body.items.map((p) => p.id)).toEqual([fromC.id]);
    expect((await get(`/api/v1/posts/${fromB.id}`, a)).status).toBe(404);
    const reply = await post(b, { parentId: root.id });
    expect(reply.status).toBe(404);
    expect(reply.error?.message).toBe("This post isn't available");
  });
});

describe("edit and delete", () => {
  it("edits within 15 minutes only, by the author only", async () => {
    const a = await player();
    const b = await player();
    const p = (await post(a)).post;
    expect((await call("PATCH", `/api/v1/posts/${p.id}`, b, { body: "mine now" })).status).toBe(
      403,
    );
    const ok = await call("PATCH", `/api/v1/posts/${p.id}`, a, { body: "fixed typo" });
    expect(ok.status).toBe(200);
    const edited = ((await ok.json()) as { post: PostView }).post;
    expect(edited.body).toBe("fixed typo");
    expect(edited.editedAt).not.toBeNull();
    await env.DB.prepare("UPDATE posts SET created_at = created_at - 901 WHERE id = ?")
      .bind(p.id)
      .run();
    const late = await call("PATCH", `/api/v1/posts/${p.id}`, a, { body: "too late" });
    expect(late.status).toBe(403);
  });

  it("delete is a tombstone: replies keep their place and counters stay right", async () => {
    const a = await player();
    const b = await player();
    const root = (await post(a)).post;
    const reply = (await post(b, { parentId: root.id })).post;
    await post(a, { parentId: reply.id });
    expect((await call("DELETE", `/api/v1/posts/${reply.id}`, a)).status).toBe(403);
    expect((await call("DELETE", `/api/v1/posts/${reply.id}`, b)).status).toBe(200);
    expect((await call("DELETE", `/api/v1/posts/${reply.id}`, b)).status).toBe(200);
    const t = await get<Thread>(`/api/v1/posts/${root.id}/thread`);
    expect(t.body.items[0]).toMatchObject({ id: reply.id, state: "deleted", body: "" });
    expect(t.body.items[0]?.children).toHaveLength(1);
    for (const id of [root.id, reply.id]) {
      const c = await recount(id);
      expect(c.got).toEqual(c.want);
    }
  });

  it("moderation adapter: remove hides, restore brings back and approves held replies", async () => {
    const a = await player();
    const b = await player();
    const root = (await post(a)).post;
    setDeps({ checkContent: async () => ({ verdict: "hold", labels: [], score: 0.5 }) });
    const held = (await post(b, { parentId: root.id })).post;
    resetDeps();
    expect((await recount(root.id)).got.reply).toBe(0);
    await postAdapter.restore(env as never, held.id);
    const after = await recount(root.id);
    expect(after.got).toEqual(after.want);
    expect(after.got.reply).toBe(1);
    await postAdapter.remove(env as never, root.id, "spam");
    const removed = await get<{ post: PostView }>(`/api/v1/posts/${root.id}`);
    expect(removed.body.post).toMatchObject({ state: "removed", body: "" });
    expect(((await postAdapter.describe(env as never, root.id)) as { text: string }).text).toBe(
      root.body,
    );
    await postAdapter.restore(env as never, root.id);
    expect((await get<{ post: PostView }>(`/api/v1/posts/${root.id}`)).body.post.body).toBe(
      root.body,
    );
  });
});

describe("notifications", () => {
  it("sends reply, comment and mention through notify(), never to blocked users", async () => {
    const sent: NotifyInput[] = [];
    const a = await player();
    const b = await player();
    const c = await player();
    const d = await player();
    const e = await player();
    const tag = crypto.randomUUID().replace(/-/g, "").slice(0, 6);
    const [dh, eh] = [`dee_${tag}`, `eee_${tag}`];
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO profiles (wallet, handle, created_at, updated_at) VALUES (?, ?, 0, 0)",
      ).bind(d.wallet, dh),
      env.DB.prepare(
        `INSERT INTO profiles (wallet, handle, wallet_visibility, created_at, updated_at)
         VALUES (?, ?, 'hidden', 0, 0)`,
      ).bind(e.wallet, eh),
    ]);
    setDeps({
      notify: async (_e, n) => void sent.push(n),
    });
    // A real block (moderation's table): c blocked e, so c's reply must not mention e.
    await env.DB.prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?1, ?2, 0)")
      .bind(c.wallet, e.wallet)
      .run();
    const root = (await post(a)).post;
    const r1 = (await post(b, { parentId: root.id })).post;
    const r2 = (await post(c, { parentId: r1.id, body: `hey @${dh} and @${eh}` })).post;
    await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(4));
    const kinds = sent.map((s) => `${s.kind}:${s.to}`);
    expect(kinds).toContain(`reply:${a.wallet}`);
    expect(kinds).toContain(`reply:${b.wallet}`);
    expect(kinds).toContain(`comment:${a.wallet}`);
    expect(kinds).toContain(`mention:${d.wallet}`);
    expect(kinds).not.toContain(`mention:${e.wallet}`);
    const t = await get<Thread>(`/api/v1/posts/${r2.id}/thread`);
    expect(t.body.post.body).toContain(`@${dh}`);
    // A hidden wallet never reaches the card.
    const byE = (await post(e)).post;
    expect(byE.author.wallet).toBe(e.wallet); // the owner sees their own
    const seen = (await get<{ post: PostView }>(`/api/v1/posts/${byE.id}`)).body.post;
    expect(seen.author.wallet).toBeNull();
    expect(seen.author.handle).toBe(eh);
  });
});
