// Discussions e2e: post, reply twice deep, react, bookmark and search, at phone and desktop width,
// against a small fake of the Worker's discussions API. The flag decides whether the board shows.

import { expect, type Page, test } from "@playwright/test";
import { MockApi } from "./mock-api";

type Post = {
  id: string;
  parentId: string | null;
  rootId: string;
  depth: number;
  body: string;
  reaction: string | null;
  bookmarked: boolean;
};

/** Just enough of /api/v1 for the board: posts, threads, reactions, bookmarks and search. */
async function fakeDiscussions(page: Page, origin: string) {
  const posts: Post[] = [];
  let n = 0;
  const view = (p: Post) => {
    const kids = posts.filter((c) => c.parentId === p.id);
    const reactions = p.reaction ? { [p.reaction]: 1 } : {};
    return {
      id: p.id,
      author: {
        wallet: "W1",
        handle: "me_player",
        displayName: null,
        avatar: "ring-0",
        walletHidden: false,
        private: false,
        hideFromBoards: false,
        href: "/u/me_player",
      },
      mine: true,
      scope: "public",
      rootId: p.rootId,
      parentId: p.parentId,
      depth: p.depth,
      replyTo: null,
      quoteId: null,
      body: p.body,
      media: [],
      ticket: null,
      round: null,
      replyCount: kids.length,
      commentCount: posts.filter((c) => c.rootId === p.id && c.id !== p.id).length,
      reactionCount: p.reaction ? 1 : 0,
      reactions,
      repostCount: 0,
      createdAt: Math.floor(Date.now() / 1000),
      editedAt: null,
      state: "ok",
      my: { reaction: p.reaction, bookmarked: p.bookmarked, reposted: false },
    };
  };
  const json = (route: Parameters<Parameters<Page["route"]>[1]>[0], body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", json: body });
  const find = (id: string) => posts.find((p) => p.id === id);

  await page.route(new RegExp(`${origin}/api/v1/(me|feed|posts|bookmarks|search|media)`), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace("/api/v1", "");
    const body = req.postDataJSON?.() ?? {};
    if (path === "/me") return json(route, { wallet: "W1" });
    if (path === "/feed/public") {
      const roots = posts.filter((p) => !p.parentId).reverse();
      return json(route, { items: roots.map(view), nextCursor: null });
    }
    if (path === "/bookmarks") return json(route, { items: posts.filter((p) => p.bookmarked).map(view), nextCursor: null });
    if (path === "/search/posts") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      return json(route, { items: posts.filter((p) => p.body.toLowerCase().includes(q)).map(view), nextCursor: null });
    }
    if (path === "/posts" && req.method() === "POST") {
      const parent = body.parentId ? find(body.parentId) : undefined;
      const id = `P${++n}`;
      posts.push({
        id,
        parentId: parent?.id ?? null,
        rootId: parent?.rootId ?? id,
        depth: parent ? parent.depth + 1 : 0,
        body: body.body,
        reaction: null,
        bookmarked: false,
      });
      return json(route, { post: view(find(id) as Post) }, 201);
    }
    const m = path.match(/^\/posts\/(\w+)(?:\/(thread|reaction))?$/);
    const post = m && find(m[1] as string);
    if (!m || !post) return json(route, { error: { code: "not_found", message: "This post isn't available" } }, 404);
    if (m[2] === "thread") {
      const withKids = (p: Post): unknown => ({ ...view(p), children: posts.filter((c) => c.parentId === p.id).map(withKids) });
      return json(route, {
        post: view(post),
        ancestors: [],
        items: posts.filter((c) => c.parentId === post.id).map(withKids),
        nextCursor: null,
      });
    }
    if (m[2] === "reaction") {
      post.reaction = req.method() === "PUT" ? body.kind : null;
      return json(route, { post: view(post) });
    }
    return json(route, { post: view(post) });
  });
  await page.route(new RegExp(`${origin}/api/v1/bookmarks/\\w+`), async (route) => {
    const post = find(new URL(route.request().url()).pathname.split("/").pop() ?? "");
    if (post) post.bookmarked = route.request().method() === "PUT";
    return json(route, { post: post ? view(post) : null });
  });
}

const open = async (page: Page, baseURL: string, flags: string) => {
  const origin = new URL(baseURL).origin;
  await new MockApi({ funded: true }).attach(page);
  await fakeDiscussions(page, origin);
  await page.goto(`/play/discuss?api=${origin}/api/v1/game&flags=${flags}`);
};

test("flag off: the board is a placeholder", async ({ page, baseURL }) => {
  await open(page, baseURL as string, "-discussions");
  await expect(page.getByText("The discussion board is coming soon.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Discuss" })).toHaveCount(0);
});

test("post, reply twice deep, react, bookmark and search", async ({ page, baseURL }) => {
  await open(page, baseURL as string, "discussions");
  await expect(page.getByRole("heading", { name: "Discuss" })).toBeVisible();
  await expect(page.getByText("No posts yet")).toBeVisible();

  await page.getByLabel("Your post").fill("SOL looks strong into the lock");
  await page.getByRole("button", { name: "Post", exact: true }).click();
  const card = page.locator("[data-post]").filter({ hasText: "SOL looks strong" });
  await expect(card).toBeVisible();

  // Into the thread, then a reply and a reply to that reply.
  await card.getByRole("link", { name: /SOL looks strong/ }).click();
  await expect(page.getByRole("heading", { name: "Thread" })).toBeVisible();
  await page.getByLabel("Your reply").first().fill("agree, BTC too");
  await page.getByRole("button", { name: "Reply", exact: true }).first().click();
  const reply = page.locator("[data-post]").filter({ hasText: "agree, BTC too" });
  await expect(reply).toBeVisible();
  await page.locator(".dz-branch-actions").getByRole("button", { name: "Reply" }).first().click();
  await page.getByLabel("Your reply").last().fill("not so sure about BTC");
  await page.getByRole("button", { name: "Reply", exact: true }).last().click();
  await expect(page.locator("[data-post]").filter({ hasText: "not so sure about BTC" })).toBeVisible();

  // React (optimistic, then the server's answer) and bookmark.
  await reply.getByRole("button", { name: "React" }).click();
  await page.getByRole("button", { name: "fire" }).click();
  await expect(reply.getByRole("button", { name: /You reacted fire/ })).toBeVisible();
  await reply.getByRole("button", { name: "Bookmark" }).click();
  await expect(reply.getByRole("button", { name: "Remove bookmark" })).toBeVisible();

  // The page never scrolls sideways, at any width.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByRole("link", { name: "Back to the board" }).first().click();
  await page.getByRole("button", { name: "Search", exact: true }).waitFor();
  await page.getByLabel("Search posts").fill("strong");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Search: strong" })).toBeVisible();
  await expect(page.locator("[data-post]")).toHaveCount(1);

  await page.getByRole("link", { name: "Bookmarks" }).click();
  await page.getByLabel("Search posts").fill("");
  await expect(page.getByRole("heading", { name: "Bookmarks" })).toBeVisible();
});

test("an old notification link /p/:id lands on the thread", async ({ page, baseURL }) => {
  await open(page, baseURL as string, "discussions");
  await page.goto("/play/p/P404");
  await expect(page).toHaveURL(/\/play\/discuss\/P404$/);
  await expect(page.getByText("This post isn't available.")).toBeVisible();
});
