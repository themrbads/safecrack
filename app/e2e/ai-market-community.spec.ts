// The AI summaries on screen (workstream: ai-market-community): the price brief on /insights and the
// vault page, a community digest, trending terms and "ask the board" on /discuss, and the moderator's
// "why held" row on /mod. The Worker is faked in the browser. Every state is checked for axe
// violations and sideways scroll at 1440 and 400 px; with UI_SHOTS=dir it also saves screenshots.
import AxeBuilder from "@axe-core/playwright";
import { expect as baseExpect, type Page, type Route, test } from "@playwright/test";
import { MockApi } from "./mock-api";

// The first paint of a Worker-backed page can be slow on a busy machine.
const expect = baseExpect.configure({ timeout: 20_000 });
const shots = process.env.UI_SHOTS;
const SIZES = [
  { n: "1440", width: 1440, height: 900 },
  { n: "400", width: 400, height: 800 },
] as const;
const now = () => Math.floor(Date.now() / 1000);
const WALLET = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const DISCLAIMER = "Description of the past, not a forecast.";

const brief = (asset: "SOL" | "BTC", source: "ai" | "template", over: Record<string, unknown> = {}) => ({
  asset,
  roundId: 41,
  source,
  headline:
    source === "ai"
      ? `${asset} slipped about half a percent in the last hour on a quiet tape`
      : `${asset} is ${asset === "SOL" ? "$142.50" : "$97,310.00"}, down 0.40% over the last hour`,
  bullets: [
    "Down 0.40% in the last hour and up 1.20% over 24 hours.",
    "The 24 hour range was narrow: $140.10 to $144.80.",
    "3 of 5 calls in the last vault resolved YES.",
  ],
  volatility: "calm",
  caveat: DISCLAIMER,
  asOf: now() - 300,
  updatedAt: now() - 300,
  price: asset === "SOL" ? 142.5 : 97310,
  change: { m15: -0.1, h1: -0.4, h24: 1.2, d7: 3.4 },
  ...over,
});
const briefs = (source: "ai" | "template") => ({
  briefs: [brief("SOL", source), brief("BTC", source, { volatility: "normal" })],
  disclaimer: DISCLAIMER,
});

const card = (handle: string) => ({
  wallet: WALLET,
  handle,
  displayName: null,
  avatar: "ring-0",
  walletHidden: false,
  private: false,
  hideFromBoards: false,
  href: `/u/${handle}`,
});
const post = (id: string, body: string) => ({
  id,
  author: card(`player_${id}`),
  mine: false,
  scope: "public",
  rootId: id,
  parentId: null,
  depth: 0,
  replyTo: null,
  quoteId: null,
  body,
  media: [],
  ticket: null,
  round: null,
  replyCount: 2,
  commentCount: 2,
  reactionCount: 3,
  reactions: { fire: 3 },
  repostCount: 0,
  createdAt: now() - 1800,
  editedAt: null,
  state: "ok",
  my: null,
});
const community = (over: Record<string, unknown> = {}) => ({
  id: "solo",
  slug: "solo",
  name: "SOL watchers",
  description: "People who call SOL every 15 minutes.",
  image: "crest-1",
  visibility: "public",
  joinMode: "open",
  tags: ["sol"],
  kind: "starter",
  verifiedCreator: false,
  memberCount: 128,
  rules: ["Be kind."],
  rulesVersion: 1,
  owner: null,
  archived: false,
  me: null,
  can: [],
  stats: null,
  chatRoomId: "community:solo",
  assetRoomId: null,
  pendingTransfer: null,
  restricted: false,
  ...over,
});
const digest = (source: "ai" | "template" = "ai") => ({
  scope: "community:solo",
  kind: "community",
  source,
  headline: "A busy day: the 15 minute vault drove most of the talk",
  bullets: [
    "Most posts compared how late people lock their ticket.",
    "Two new members asked how a pot is split between perfect tickets.",
    "One event is coming up this week.",
  ],
  posts: 14,
  newMembers: 2,
  events: 1,
  announcements: 0,
  updatedAt: now() - 3 * 3600,
});
const trending = {
  scope: "public",
  day: "2026-12-07",
  topics: [
    { term: "lock window", posts: 9, label: "When to lock", blurb: "People compare locking early with locking at the last minute." },
    { term: "btc", posts: 7, label: "BTC calls", blurb: "Mixed views on the 15 minute BTC call." },
    { term: "pot split", posts: 5 },
    { term: "streak", posts: 4 },
    { term: "faucet", posts: 3 },
  ],
};

interface Scenario {
  market?: unknown | "hang" | 500 | 404;
  digest?: unknown | 404;
  trending?: unknown | 404;
  search?: { status?: number; body: unknown };
  notes?: unknown;
  feedback?: unknown[];
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function fake(page: Page, sc: Scenario) {
  const hits = { market: 0, digest: 0, other: 0 };
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  // The app finds the Worker through ?api=, so every page opens pointing at this fake Worker.
  const origin = new URL(test.info().project.use.baseURL ?? "http://localhost:4173").origin;
  const open = page.goto.bind(page);
  page.goto = (url, opts) => open(`${url}&api=${origin}/api/v1/game`, opts);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(/\/api\/v1\/(?!game)/, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/v1", "");
    if (path === "/me") return json(route, { wallet: WALLET });
    if (path === "/market/brief") {
      hits.market++;
      if (sc.market === "hang") return; // never answers: the loading state stays
      if (sc.market === 500 || sc.market === 404) return json(route, { error: { message: "x" } }, sc.market);
      return json(route, sc.market ?? briefs("ai"));
    }
    if (path === "/communities/solo") return json(route, { community: community() });
    if (path === "/communities/solo/digest") {
      hits.digest++;
      if (sc.digest === 404) return json(route, { error: { message: "Community not found" } }, 404);
      return json(route, { digest: sc.digest ?? null });
    }
    if (path === "/communities/solo/events") return json(route, { events: [] });
    if (path === "/communities/solo/announcements") return json(route, { announcements: [] });
    if (path === "/digest/trending") {
      if (sc.trending === 404) return json(route, { error: { message: "Route not found" } }, 404);
      return json(route, sc.trending ?? { scope: "public", day: "d", topics: [] });
    }
    if (path === "/discussions/ask-search")
      return json(route, sc.search?.body ?? { mode: "semantic", items: [], remaining: 19 }, sc.search?.status);
    if (path === "/feed/public")
      return json(route, {
        items: [post("f1", "Locked early on the SOL call and it paid off."), post("f2", "Anyone else watching the BTC range today?")],
        nextCursor: null,
      });
    if (path === "/admin/moderation/me") return json(route, { role: "mod", permissions: [] });
    if (path === "/admin/moderation/queue")
      return json(route, {
        items: ["p1", "p2"].map((id, i) => ({
          targetKind: "post",
          targetId: id,
          scope: "public",
          author: WALLET,
          status: "open",
          openReports: i + 1,
          weight: 1,
          held: true,
          labels: ["classifier"],
          snapshot: {
            text:
              i === 0
                ? "Free SOL for the first 100 wallets, send yours to sol-drop.xyz"
                : "I strongly disagree with your BTC call, and here is why.",
          },
          reasons: { spam: 1 },
          notes: [],
          firstAt: 1,
          lastAt: 1,
        })),
        next: null,
      });
    if (path === "/admin/moderation/ai-notes") return json(route, sc.notes ?? { notes: [] });
    if (path === "/admin/moderation/ai-feedback") {
      sc.feedback?.push(JSON.parse(req.postData() ?? "{}"));
      return json(route, { ok: true });
    }
    hits.other++;
    return json(route, { error: { message: "not mocked" } }, 404);
  });
  return hits;
}

async function checks(page: Page, name: string, shot: { n: string; scheme: string } | null, scope?: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  let axe = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]);
  if (scope) axe = axe.include(scope);
  const { violations } = await axe.analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  if (shots && shot) await page.screenshot({ path: `${shots}/${name}-${shot.n}-${shot.scheme}.png`, fullPage: true });
}

/** Run `body` at 1440 and 400 px, in light (and dark when `dark`). One project only: sizes are set here. */
function states(title: string, o: { dark?: boolean }, body: (page: Page, shot: { n: string; scheme: string }) => Promise<void>) {
  for (const size of SIZES)
    for (const scheme of o.dark ? (["light", "dark"] as const) : (["light"] as const))
      test(`${title} @${size.n} ${scheme}`, async ({ page }, info) => {
        test.skip(info.project.name !== "desktop", "sizes are set inside the test");
        test.setTimeout(90_000);
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
        await body(page, { n: size.n, scheme });
      });
}

// ---------------------------------------------------------------- price brief

const panel = (page: Page) => page.getByRole("region", { name: "SOL and BTC price brief" });

states("brief: AI written", { dark: true }, async (page, s) => {
  await fake(page, { market: briefs("ai") });
  await page.goto("/play/insights?flags=insights,ai_market");
  await expect(panel(page).getByRole("heading", { level: 3, name: "SOL" })).toBeVisible();
  await expect(panel(page).getByText("AI", { exact: true })).toHaveCount(2);
  await expect(panel(page).getByText(DISCLAIMER).first()).toBeVisible();
  await expect(panel(page).getByText("Plain-facts version")).toHaveCount(0);
  // axe covers the new panel only: the vault history Search button on this page already fails contrast in dark (not this PR).
  await checks(page, "brief-ai", s, ".page.ins > .ui-section");
});

states("brief: template while the written summary rests", { dark: false }, async (page, s) => {
  await fake(page, { market: briefs("template") });
  await page.goto("/play/insights?flags=insights,ai_market");
  await expect(panel(page).getByText("Plain-facts version. The written summary is resting.").first()).toBeVisible();
  await expect(panel(page).getByText("Template", { exact: true })).toHaveCount(2);
  await checks(page, "brief-template-resting", s);
});

states("brief: loading", { dark: false }, async (page, s) => {
  await fake(page, { market: "hang" });
  await page.goto("/play/insights?flags=insights,ai_market");
  await expect(panel(page).getByRole("status", { name: "Loading the price brief" }).first()).toBeVisible();
  await checks(page, "brief-loading", s);
});

states("brief: error with Try again", { dark: false }, async (page, s) => {
  await fake(page, { market: 500 });
  await page.goto("/play/insights?flags=insights,ai_market");
  await expect(panel(page).getByText("Couldn't load the price brief")).toBeVisible({ timeout: 8000 });
  await expect(panel(page).getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(panel(page)).not.toContainText("500");
  await checks(page, "brief-error", s);
});

states("brief: empty before the first vault settles", { dark: false }, async (page, s) => {
  await fake(page, { market: { briefs: [], disclaimer: DISCLAIMER } });
  await page.goto("/play/insights?flags=insights,ai_market");
  await expect(panel(page).getByText("No brief yet")).toBeVisible();
  await checks(page, "brief-empty", s);
});

states("brief: flag off shows nothing and asks nothing", { dark: false }, async (page, s) => {
  const hits = await fake(page, { market: briefs("ai") });
  await page.goto("/play/insights?flags=insights");
  await expect(page.getByRole("heading", { name: "Insights" })).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  expect(hits.market).toBe(0);
  await checks(page, "brief-flag-off", s);
});

test("brief: a 404 from the Worker (its flag is off) shows nothing", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  const hits = await fake(page, { market: 404 });
  await page.goto("/play/insights?flags=insights,ai_market");
  await expect.poll(() => hits.market).toBeGreaterThan(0);
  await expect(page.getByRole("heading", { name: "Insights" })).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
});

// ---------------------------------------------------------------- community digest

const digestCard = (page: Page) => page.locator("div.ui-card", { has: page.getByRole("heading", { name: "Today in this community" }) });

states("community: digest", { dark: true }, async (page, s) => {
  await fake(page, { digest: digest("ai") });
  await page.goto("/play/c/solo?flags=communities,ai_community");
  await expect(page.getByText("A busy day: the 15 minute vault drove most of the talk")).toBeVisible();
  await expect(page.getByText("Summarised from 14 public posts, updated 3 h ago.", { exact: false })).toBeVisible();
  await checks(page, "community-digest", s);
});

states("community: nothing to summarise yet", { dark: false }, async (page, s) => {
  await fake(page, { digest: null });
  await page.goto("/play/c/solo?flags=communities,ai_community");
  await expect(digestCard(page).getByText("Nothing to summarise yet")).toBeVisible();
  await checks(page, "community-empty", s);
});

test("community: a 404 digest (private or flag off) shows nothing", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  const hits = await fake(page, { digest: 404 });
  await page.goto("/play/c/solo?flags=communities,ai_community");
  await expect.poll(() => hits.digest).toBeGreaterThan(0);
  await expect(page.getByRole("heading", { name: "SOL watchers" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Today in this community" })).toHaveCount(0);
});

// ---------------------------------------------------------------- trending and search

const ask = async (page: Page, q: string) => {
  await page.getByLabel("Your question").fill(q);
  await page.getByRole("button", { name: "Ask", exact: true }).click();
};

states("discuss: trending strip and the search box", { dark: true }, async (page, s) => {
  await fake(page, { trending });
  await page.goto("/play/discuss?flags=discussions,ai_community");
  await expect(page.getByText("lock window · 9")).toBeVisible();
  await expect(page.getByText("When to lock")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ask the board" })).toBeVisible();
  await checks(page, "discuss-trending", s);
});

states("discuss: search results (meaning search)", { dark: true }, async (page, s) => {
  await fake(page, {
    trending,
    search: {
      body: {
        mode: "semantic",
        items: [
          post("s1", "Locking in the last two minutes worked best for me on SOL."),
          post("s2", "I lock early so I don't forget the ticket."),
        ],
        remaining: 18,
      },
    },
  });
  await page.goto("/play/discuss?flags=discussions,ai_community");
  await ask(page, "when do people lock their ticket?");
  await expect(page.getByText("Locking in the last two minutes")).toBeVisible();
  await expect(page.getByText("meaning search")).toBeVisible();
  await checks(page, "search-results", s);
});

states("discuss: search with no results", { dark: false }, async (page, s) => {
  await fake(page, { search: { body: { mode: "keyword", items: [], remaining: 17 } } });
  await page.goto("/play/discuss?flags=discussions,ai_community");
  await ask(page, "zzzz qqqq");
  await expect(page.getByText("No posts match that")).toBeVisible();
  await expect(page.getByText("keyword search")).toBeVisible();
  await checks(page, "search-no-results", s);
});

states("discuss: daily search cap reached", { dark: false }, async (page, s) => {
  await fake(page, { search: { status: 429, body: { error: { message: "Too many" } } } });
  await page.goto("/play/discuss?flags=discussions,ai_community");
  await ask(page, "anything at all");
  await expect(page.getByText(/You've used today's 20 searches/)).toBeVisible();
  await checks(page, "search-cap", s);
});

states("discuss: flag off has no strip and no search box", { dark: false }, async (page, s) => {
  await fake(page, { trending });
  await page.goto("/play/discuss?flags=discussions");
  await expect(page.getByRole("heading", { name: "Discuss" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ask the board" })).toHaveCount(0);
  await expect(page.getByText("lock window")).toHaveCount(0);
  await checks(page, "discuss-flag-off", s);
});

// ---------------------------------------------------------------- moderator row

const note = {
  kind: "post",
  id: "p1",
  labels: ["spam", "scam"],
  why: "Reads like a repeated giveaway with an unknown link. The helper only holds a post for review; a moderator decides.",
  verdict: null,
};

states("mod: the AI row on a held post, then mark it wrong", { dark: true }, async (page, s) => {
  const sent: unknown[] = [];
  await fake(page, { notes: { notes: [note] }, feedback: sent });
  await page.goto("/play/mod?flags=moderation_tools,ai_moderation");
  const row = page.getByRole("heading", { name: "Why this was held" });
  await expect(row).toHaveCount(1);
  await expect(page.getByText("Scam", { exact: true })).toBeVisible();
  await checks(page, "mod-row", s);
  await page.getByRole("button", { name: "Hold was wrong" }).click();
  await expect(page.getByText("Marked wrong")).toBeVisible();
  expect(sent).toEqual([{ kind: "post", id: "p1", verdict: "wrong" }]);
});

states("mod: flag off has no AI row", { dark: false }, async (page, s) => {
  await fake(page, { notes: { notes: [note] } });
  await page.goto("/play/mod?flags=moderation_tools");
  await expect(page.getByText("Free SOL for the first 100 wallets")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Why this was held" })).toHaveCount(0);
  await checks(page, "mod-flag-off", s);
});

test("the new screens never use words the brand avoids", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  await fake(page, { market: briefs("ai") });
  await page.goto("/play/insights?flags=insights,ai_market");
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByText(/\b(bet|wager|odds|gamble)\b/i)).toHaveCount(0);
});
