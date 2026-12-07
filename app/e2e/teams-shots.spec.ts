// Teams screens with the API mocked in the browser: every screen and state, no sideways scroll at
// 400 px, no axe violations, and one flow (create a team, invite, a second player joins, a captain
// challenges another team and the match plays out). `TEAMS_SHOTS=1` also saves the screenshots to
// docs/roadmap/screenshots/teams/<screen>-<state>-<1440|400>.png (they go in the PR text).
// Run:  npx vite build && TEAMS_SHOTS=1 npx playwright test teams-shots --project=desktop

import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const SHOTS = process.env.TEAMS_SHOTS ? path.resolve(process.cwd(), "../docs/roadmap/screenshots/teams") : "";
const ME = "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti";

// ---------- seeded data (no wallet appears anywhere in it) ----------

const card = (handle: string | null, displayName: string | null = null) => ({
  handle,
  displayName,
  avatar: "ring-0",
  walletHidden: handle === null,
  private: false,
  hideFromBoards: false,
  href: handle ? `/u/${handle}` : null,
});

const summary = (
  id: string,
  slug: string,
  name: string,
  tag: string,
  colour: string,
  emblem: string,
  members: number,
  rank: number | null,
) => ({
  id,
  slug,
  name,
  tag,
  colour,
  emblem,
  visibility: "public",
  memberCount: members,
  rank,
});

const FOXES = summary("foxes00001", "red-foxes", "Red Foxes", "FOX", "ember", "flame", 7, 3);
const HAWKS = summary("hawks00001", "night-hawks", "Night Hawks", "HWK", "violet", "bolt", 12, 1);
const TIDE = summary("tide000001", "low-tide", "Low Tide", "TDE", "ocean", "wave", 5, 2);
const MINT = summary("mint000001", "mint-condition", "Mint Condition", "MNT", "mint", "leaf", 4, null);
const ALL = [HAWKS, TIDE, FOXES, MINT];

const stats = (rounds: number, accuracy: number | null, ranked: boolean) => ({
  rounds,
  accuracy,
  rankScore: accuracy && accuracy - 0.08,
  ranked,
});

const roster = (viewerRole: string | null) =>
  [
    { ref: "m_cap", role: "captain", joinedAt: 1_764_000_000, card: card("ace", "Ace"), you: viewerRole === "captain" },
    { ref: "m_off", role: "officer", joinedAt: 1_764_500_000, card: card("mira"), you: false },
    { ref: "m_a", role: "member", joinedAt: 1_765_000_000, card: card("jules", "Jules"), you: viewerRole === "member" },
    { ref: "m_b", role: "member", joinedAt: 1_765_100_000, card: card("kofi"), you: false },
    { ref: "m_c", role: "member", joinedAt: 1_765_200_000, card: card(null), you: false },
    { ref: "m_d", role: "member", joinedAt: 1_765_300_000, card: card("sade"), you: false },
    { ref: "m_e", role: "member", joinedAt: 1_765_400_000, card: card("tobi", "Tobi"), you: false },
  ].filter((m) => (viewerRole === "member" ? true : true));

const history = [
  { id: 4, kind: "match", text: "Beat Low Tide 41.2 to 38.6 over 10 vaults", at: 1_765_400_000 },
  { id: 3, kind: "badge", text: "Earned the badge Ten vaults together", at: 1_765_200_000 },
  { id: 2, kind: "milestone", text: "Played 25 vaults together", at: 1_765_100_000 },
  { id: 1, kind: "created", text: "Red Foxes was founded", at: 1_764_000_000 },
];

type Role = "captain" | "officer" | "member" | null;

interface World {
  signedIn: boolean;
  role: Role;
  /** "ok" | "empty" | "error" | "slow" | "off" (404 like a Worker with the flag off) */
  dir: string;
  team: string;
  calls: string[];
  invites: { id: number; kind: string; card: unknown; code: string | null; uses: number; maxUses: number; expiresAt: number }[];
  pendingInvite: boolean;
  created: ReturnType<typeof summary> | null;
  match: Record<string, unknown>;
}

const NOW = () => Math.floor(Date.now() / 1000);

function world(over: Partial<World> = {}): World {
  return {
    signedIn: true,
    role: "captain",
    dir: "ok",
    team: "ok",
    calls: [],
    invites: [
      { id: 1, kind: "link", card: null, code: "Ab3dEf6hJk9mNp2q", uses: 3, maxUses: 25, expiresAt: NOW() + 5 * 86_400 },
      { id: 2, kind: "handle", card: card("wale"), code: null, uses: 0, maxUses: 1, expiresAt: NOW() + 6 * 86_400 },
    ],
    pendingInvite: false,
    created: null,
    match: matchView("live"),
    ...over,
  };
}

function matchView(status: string, id = "mt00000001") {
  const live = status === "live" || status === "final";
  const perRound = live
    ? [
        { n: 1, a: 3.4, b: 3.0 },
        { n: 2, a: 2.8, b: 3.6 },
        { n: 3, a: 4.0, b: 3.2 },
        { n: 4, a: 3.6, b: 3.4 },
      ]
    : [];
  const sum = (k: "a" | "b") => perRound.reduce((n, r) => n + r[k], 0);
  return {
    id,
    a: FOXES,
    b: TIDE,
    rounds: 5,
    startsAt: NOW() + (status === "live" || status === "final" ? -3600 : 7200),
    status,
    aScore: sum("a"),
    bScore: sum("b"),
    roundsDone: perRound.length,
    perRound,
    winner: status === "final" ? "a" : null,
  };
}

const fail = (route: Route, status: number, code: string, message: string) => route.fulfill({ status, json: { error: { code, message } } });

async function mockTeams(page: Page, w: World) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  await page.route(/\/api\/v1\/(me|teams|leaderboards\/team)/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace(/^\/api\/v1/, "");
    const m = req.method();
    w.calls.push(`${m} ${p}`);
    const body = (req.postDataJSON?.() ?? {}) as Record<string, unknown>;

    if (p === "/me") return w.signedIn ? route.fulfill({ json: { wallet: ME } }) : fail(route, 401, "unauthorized", "Sign in first");
    if (w.dir === "off") return fail(route, 404, "not_found", "Route not found");

    if (p.startsWith("/leaderboards/team")) {
      return route.fulfill({
        json: {
          scope: "team:foxes00001",
          period: { key: "all", kind: "all", start: 0, end: 0 },
          metric: "accuracy",
          minCalls: 20,
          computedAt: NOW() - 120,
          stale: false,
          totals: { players: 7, eligible: 4, tickets: 60, calls: 300, correct: 200, accuracy: 0.667 },
          items: [
            {
              rank: 1,
              wallet: null,
              handle: "ace",
              displayName: "Ace",
              href: "/u/ace",
              score: 0.8,
              calls: 60,
              correct: 48,
              accuracy: 0.8,
              tickets: 12,
              perfect: 2,
              streak: 4,
            },
            {
              rank: 2,
              wallet: null,
              handle: "mira",
              displayName: null,
              href: "/u/mira",
              score: 0.7,
              calls: 50,
              correct: 36,
              accuracy: 0.72,
              tickets: 10,
              perfect: 1,
              streak: 3,
            },
            {
              rank: 3,
              wallet: null,
              handle: null,
              displayName: null,
              href: null,
              score: 0.6,
              calls: 40,
              correct: 26,
              accuracy: 0.65,
              tickets: 8,
              perfect: 0,
              streak: 2,
            },
          ],
          nextCursor: null,
        },
      });
    }

    if (p === "/teams" && m === "GET") {
      if (w.dir === "error") return fail(route, 500, "internal", "boom");
      if (w.dir === "slow") return new Promise<void>(() => {});
      return route.fulfill({ json: { teams: w.dir === "empty" ? [] : ALL } });
    }
    if (p === "/teams/leaderboard") {
      if (w.dir === "empty") return route.fulfill({ json: { win: "7d", rows: [] } });
      return route.fulfill({
        json: {
          win: url.searchParams.get("win") ?? "7d",
          rows: [HAWKS, TIDE, FOXES].map((t, i) => ({ team: t, stats: stats(40 - i * 6, 0.74 - i * 0.05, true) })),
        },
      });
    }
    if (p === "/teams/mine") {
      return route.fulfill({
        json: {
          teams: w.created ? [{ team: w.created, role: "captain" }] : w.role ? [{ team: FOXES, role: w.role }] : [],
          invites: w.pendingInvite ? [{ id: 9, team: HAWKS, expiresAt: NOW() + 86_400 * 3 }] : [],
        },
      });
    }
    if (p === "/teams" && m === "POST") {
      const slug = String(body.name ?? "team")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-");
      if (slug === "taken") return fail(route, 409, "conflict", "That team name is taken or looks like one that is.");
      w.created = summary("newteam001", slug, String(body.name), String(body.tag), String(body.colour), String(body.emblem), 1, null);
      w.role = "captain";
      return route.fulfill({ json: { team: w.created } });
    }

    const parts = p.split("/").filter(Boolean); // teams, :slug, ...
    const slug = parts[1] ?? "";
    const rest = parts.slice(2).join("/");
    const team = w.created && w.created.slug === slug ? w.created : slug === "night-hawks" ? HAWKS : FOXES;

    if (rest === "" && m === "GET") {
      if (w.team === "private") return fail(route, 404, "not_found", "Not available");
      if (w.team === "error") return fail(route, 500, "internal", "boom");
      if (w.team === "slow") return new Promise<void>(() => {});
      const member = w.role !== null;
      return route.fulfill({
        json: {
          team: { ...team, bio: "We play every vault together and compare calls over lunch.", createdAt: 1_764_000_000, status: "active" },
          viewerRole: w.role,
          stats: { week: stats(14, 0.71, true), all: stats(62, 0.68, true) },
          members: team.visibility === "public" || member ? roster(w.role) : [],
          history,
        },
      });
    }
    if (rest === "manage") return route.fulfill({ json: { invites: w.invites, invitesLeftToday: 8, roster: roster(w.role) } });
    if (rest === "invites" && m === "POST") return route.fulfill({ json: { ok: true } });
    if (rest === "links" && m === "POST") {
      const invite = { id: 3, kind: "link", card: null, code: "Zx8cVb5nMq2wErTy", uses: 0, maxUses: 25, expiresAt: NOW() + 7 * 86_400 };
      w.invites.unshift(invite);
      return route.fulfill({ json: { invite } });
    }
    if (rest.startsWith("invites/") && m === "DELETE") return route.fulfill({ json: { ok: true } });
    if (rest === "join" && m === "POST") {
      w.role = "member";
      w.pendingInvite = false;
      return route.fulfill({ json: { ok: true, role: "member" } });
    }
    if (["leave", "disband", "transfer", "members/remove", "members/role"].includes(rest)) return route.fulfill({ json: { ok: true } });
    if (rest === "matches" && m === "GET") {
      if (w.team === "nomatches") return route.fulfill({ json: { matches: [] } });
      return route.fulfill({
        json: {
          matches: [
            w.match,
            { ...matchView("proposed", "mt00000002"), a: HAWKS, b: FOXES },
            { ...matchView("final", "mt00000003"), rounds: 10 },
          ],
        },
      });
    }
    if (rest === "matches" && m === "POST") {
      w.match = { ...matchView("proposed", "mt00000004"), b: HAWKS };
      return route.fulfill({ json: { match: w.match } });
    }
    if (rest.startsWith("matches/") && rest.endsWith("/answer")) return route.fulfill({ json: { match: matchView("accepted") } });
    if (rest.startsWith("matches/") && m === "GET") return route.fulfill({ json: { match: w.match } });
    return fail(route, 404, "not_found", "Route not found");
  });
}

// ---------- helpers ----------

type Size = "1440" | "400";
const SIZES: Record<Size, { width: number; height: number }> = { "1440": { width: 1440, height: 900 }, "400": { width: 400, height: 860 } };

async function shoot(page: Page, name: string, size: Size, opts: { full?: boolean } = {}) {
  if (!SHOTS) return;
  await page.screenshot({ path: path.join(SHOTS, `${name}-${size}.png`), fullPage: opts.full ?? false });
}

async function noSideways(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, "no horizontal scroll").toBeLessThanOrEqual(0);
}

async function open(page: Page, w: World, size: Size, url: string, scheme: "light" | "dark" = "light") {
  await mockTeams(page, w);
  await page.setViewportSize(SIZES[size]);
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
  const sep = url.includes("?") ? "&" : "?";
  await page.goto(`/play${url}${sep}flags=teams`);
}

const h1 = (page: Page, name: string | RegExp) => expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
}

// ---------- screens: one test per screen and state, at both widths, light and dark for content ----------

test.describe("screens", () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(info.project.name !== "desktop", "sizes are set in the test");
  });

  for (const size of ["1440", "400"] as const) {
    for (const scheme of ["light", "dark"] as const) {
      const tag = scheme === "dark" ? "-dark" : "";

      test(`directory content ${size} ${scheme}`, async ({ page }) => {
        await open(page, world(), size, "/teams", scheme);
        await h1(page, "Teams");
        await expect(page.getByText("Red Foxes")).toBeVisible();
        await noSideways(page);
        if (scheme === "light") await axe(page);
        await shoot(page, `directory-content${tag}`, size);
      });

      test(`team page content ${size} ${scheme}`, async ({ page }) => {
        await open(page, world(), size, "/team/red-foxes", scheme);
        await h1(page, "Red Foxes");
        await expect(page.getByText("Hidden player")).toBeVisible();
        await noSideways(page);
        if (scheme === "light") await axe(page);
        await shoot(page, `team-content${tag}`, size);
      });

      test(`manage content ${size} ${scheme}`, async ({ page }) => {
        await open(page, world(), size, "/team/red-foxes/manage", scheme);
        await h1(page, "Manage team");
        await expect(page.getByText("Ab3dEf6hJk9mNp2q")).toBeVisible();
        await noSideways(page);
        if (scheme === "light") await axe(page);
        await shoot(page, `manage-content${tag}`, size);
      });
    }

    test(`ranking ${size}`, async ({ page }) => {
      await open(page, world(), size, "/teams", "light");
      await page.getByRole("tab", { name: "Ranking" }).click();
      await expect(page.getByText("Night Hawks")).toBeVisible();
      await noSideways(page);
      await shoot(page, "ranking-content", size);
    });

    test(`create ${size}`, async ({ page }) => {
      await open(page, world(), size, "/teams/new");
      await h1(page, "Start a team");
      await page.getByLabel("Team name").fill("Mint Condition");
      await page.getByLabel("Tag").fill("mnt");
      await page.getByLabel("Ocean").check({ force: true });
      await page.getByLabel("Gem").check({ force: true });
      await noSideways(page);
      await axe(page);
      await shoot(page, "create-content", size);
      // Errors: a name that is too short and no tag.
      await page.getByLabel("Team name").fill("ab");
      await page.getByLabel("Tag").fill("");
      await page.getByRole("button", { name: "Start team" }).click();
      await expect(page.getByText("Use 3 to 32 characters.")).toBeVisible();
      await noSideways(page);
      await shoot(page, "create-error", size);
    });

    test(`matches list and propose sheet ${size}`, async ({ page }) => {
      await open(page, world(), size, "/team/red-foxes/matches");
      await h1(page, "Matches");
      await expect(page.getByText("Waiting for an answer")).toBeVisible();
      await noSideways(page);
      await axe(page);
      await shoot(page, "matches-content", size);
      await page.getByRole("button", { name: "Challenge a team" }).first().click();
      await expect(page.getByRole("dialog", { name: "Challenge a team" })).toBeVisible();
      await shoot(page, "matches-propose-sheet", size);
    });

    test(`match page live ${size}`, async ({ page }) => {
      await open(page, world(), size, "/team/red-foxes/matches/mt00000001");
      await h1(page, "Red Foxes vs Low Tide");
      await expect(page.getByText("4 of 5 vaults counted")).toBeVisible();
      await noSideways(page);
      await axe(page);
      await shoot(page, "match-live", size);
    });

    test(`manage confirm sheet ${size}`, async ({ page }) => {
      await open(page, world(), size, "/team/red-foxes/manage");
      await page.getByRole("button", { name: "Remove" }).first().click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await shoot(page, "manage-confirm-sheet", size);
    });
  }

  // States that only need the phone width.
  test("directory loading, empty and error at 400", async ({ page }) => {
    await open(page, world({ dir: "slow" }), "400", "/teams");
    await h1(page, "Teams");
    await expect(page.getByRole("status", { name: "Loading teams" })).toBeVisible();
    await shoot(page, "directory-loading", "400");
  });
  test("directory empty at 400", async ({ page }) => {
    await open(page, world({ dir: "empty" }), "400", "/teams");
    await expect(page.getByText("No teams yet")).toBeVisible();
    await noSideways(page);
    await shoot(page, "directory-empty", "400");
  });
  test("directory error at 400", async ({ page }) => {
    await open(page, world({ dir: "error" }), "400", "/teams");
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(page.getByText("boom")).toHaveCount(0);
    await shoot(page, "directory-error", "400");
  });
  test("team page loading, error and private at 400", async ({ page }) => {
    await open(page, world({ team: "slow" }), "400", "/team/red-foxes");
    await expect(page.getByRole("status", { name: "Loading the team" })).toBeVisible();
    await shoot(page, "team-loading", "400");
    const p2 = await page.context().newPage();
    await open(p2, world({ team: "error" }), "400", "/team/red-foxes");
    await expect(p2.getByRole("button", { name: "Try again" })).toBeVisible();
    await shoot(p2, "team-error", "400");
    const p3 = await page.context().newPage();
    await open(p3, world({ team: "private", signedIn: false, role: null }), "400", "/team/red-foxes");
    await expect(p3.getByText("This team isn't open to you")).toBeVisible();
    await noSideways(p3);
    await shoot(p3, "team-private", "400");
  });
  test("team page for a visitor with an invite link at 1440", async ({ page }) => {
    await open(page, world({ role: null }), "1440", "/team/red-foxes?code=Ab3dEf6hJk9mNp2q");
    await expect(page.getByRole("button", { name: "Join team" })).toBeVisible();
    await shoot(page, "team-visitor", "1440");
  });
  test("manage as a plain member says who can manage", async ({ page }) => {
    await open(page, world({ role: "member" }), "400", "/team/red-foxes/manage");
    await expect(page.getByText("Only the captain and officers manage a team")).toBeVisible();
    await shoot(page, "manage-denied", "400");
  });
  test("matches empty at 400", async ({ page }) => {
    await open(page, world({ team: "nomatches" }), "400", "/team/red-foxes/matches");
    await expect(page.getByText("No matches yet")).toBeVisible();
    await shoot(page, "matches-empty", "400");
  });
  test("yours: an invite waits at 400", async ({ page }) => {
    await open(page, world({ role: null, pendingInvite: true }), "400", "/teams");
    await page.getByRole("tab", { name: /Yours/ }).click();
    await expect(page.getByRole("button", { name: "Join" })).toBeVisible();
    await shoot(page, "yours-invite", "400");
  });
  test("flag off: every team screen says teams are not open", async ({ page }) => {
    await mockTeams(page, world());
    await page.setViewportSize(SIZES["400"]);
    for (const url of [
      "/play/teams",
      "/play/teams/new",
      "/play/team/red-foxes",
      "/play/team/red-foxes/manage",
      "/play/team/red-foxes/matches",
    ]) {
      await page.goto(url);
      await expect(page.getByText("Teams aren't open yet")).toBeVisible();
    }
    await shoot(page, "flag-off", "400");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
  test("the server says 404 (its flag is off): the directory shows the same state", async ({ page }) => {
    await open(page, world({ dir: "off" }), "400", "/teams");
    await expect(page.getByText("Teams aren't open yet")).toBeVisible();
  });
});

// ---------- the flow ----------

test("create a team, invite, a second player joins, challenge and watch the match", async ({ browser, page }) => {
  const w = world({ role: null, invites: [] });
  await mockTeams(page, w);
  await page.goto("/play/teams/new?flags=teams");
  await page.getByLabel("Team name").fill("Mint Condition");
  await page.getByLabel("Tag").fill("mnt");
  await page.getByRole("button", { name: "Start team" }).click();
  await expect(page).toHaveURL(/\/team\/mint-condition\/manage$/);
  expect(w.calls).toContain("POST /teams");

  // Invite by handle, then make a link.
  await page.getByLabel("Player handle").fill("@wale");
  await page.getByRole("button", { name: "Send invite" }).click();
  await expect.poll(() => w.calls.includes("POST /teams/mint-condition/invites")).toBe(true);
  await page.getByRole("button", { name: "Make a link" }).click();
  await expect.poll(() => w.calls.includes("POST /teams/mint-condition/links")).toBe(true);

  // A second player opens the invite in their own browser and joins.
  const other = await browser.newContext();
  const op = await other.newPage();
  const w2 = world({ role: null, pendingInvite: false });
  await mockTeams(op, w2);
  await op.goto("/play/team/red-foxes?flags=teams&code=Zx8cVb5nMq2wErTy");
  await op.getByRole("button", { name: "Join team" }).click();
  await expect.poll(() => w2.calls.includes("POST /teams/red-foxes/join")).toBe(true);
  await expect(op.getByRole("link", { name: "Matches" })).toBeVisible();
  await other.close();

  // The captain challenges another team and opens the live match.
  w.role = "captain";
  await page.goto("/play/team/red-foxes/matches?flags=teams");
  await page.getByRole("button", { name: "Challenge a team" }).first().click();
  await page.getByLabel("Team address").fill("night-hawks");
  await page.getByRole("button", { name: "Send challenge" }).click();
  await expect.poll(() => w.calls.includes("POST /teams/red-foxes/matches")).toBe(true);
  w.match = matchView("live");
  await page.goto("/play/team/red-foxes/matches/mt00000001?flags=teams");
  await expect(page.getByText("4 of 5 vaults counted")).toBeVisible();
  await expect(page.getByRole("list", { name: "Vault by vault" })).toBeVisible();
  await noSideways(page);
});
