// /admin/analytics and /assistant/how-it-works (workstream: analytics-data) against the production
// build, with the admin API answered here. Covers: both flags off, content, empty, error, loading and
// "Not available" (the server's 404 for non-admins); axe; no sideways scroll at 400 and 1280 px.
// `UI_SHOTS=dir npx playwright test analytics` also saves screenshots to dir for the PR.

import AxeBuilder from "@axe-core/playwright";
import { expect as baseExpect, type Page, type Route, test } from "@playwright/test";
import { MockApi } from "./mock-api";

// Pages here lazy-load their code; allow for a busy machine.
const expect = baseExpect.configure({ timeout: 15_000 });
const shots = process.env.UI_SHOTS;
// axe reads the whole page; give it room on a busy machine.
test.setTimeout(120_000);
// The app sends the session cookie to this API, so the answer must name the page's origin (not *).
const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: { "access-control-allow-origin": route.request().headers().origin ?? "*", "access-control-allow-credentials": "true" },
    body: JSON.stringify(body),
  });
const day = (i: number) => `2026-11-${String(10 + i).padStart(2, "0")}`;

const PLAYERS = {
  days: Array.from({ length: 14 }, (_, i) => ({
    day: day(i),
    dau: 20 + ((i * 7) % 15),
    wau: 60 + i,
    mau: 120 + i,
    newPlayers: 3 + (i % 4),
    returningPlayers: 17 + (i % 9),
    tickets: 55 + i * 3,
  })),
  ticketsPerPlayer: 3.4,
  byMode: [
    { mode: "classic", tickets: 640, playerDays: 210 },
    { mode: "sprint", tickets: 120, playerDays: 48 },
  ],
  vaults: {
    total: 96,
    sizes: [
      { bucket: "1-4", vaults: 30 },
      { bucket: "5-9", vaults: 41 },
      { bucket: "10-24", vaults: 22 },
      { bucket: "25+", vaults: 3 },
    ],
  },
  updatedAt: Math.floor(Date.now() / 1000) - 600,
};
const RETENTION = {
  cohorts: [
    { week: "2026-11-02", size: 31, d1: { retained: 14, base: 31 }, d7: { retained: 9, base: 31 }, d30: { retained: 0, base: 0 } },
    { week: "2026-11-09", size: 24, d1: { retained: 11, base: 24 }, d7: { retained: 6, base: 20 }, d30: { retained: 0, base: 0 } },
    { week: "other", size: 4, d1: { retained: 1, base: 4 }, d7: { retained: 0, base: 0 }, d30: { retained: 0, base: 0 } },
  ],
  churn: { day: "2026-11-23", total: 180, active: 92, churned: 88 },
  updatedAt: Math.floor(Date.now() / 1000) - 600,
};
const FUNNEL = {
  weeks: [{ week: "2026-11-02", signedIn: 60, firstTicket: 31, avgDaysToFirstTicket: 1.4, secondDay: 18, regular: 9 }],
  updatedAt: 1,
};
const CROWD = {
  days: Array.from({ length: 7 }, (_, i) => ({ day: day(i), rounds: 90, yesShare: 0.52, consensusShare: 0.31, majorityRightShare: 0.58 })),
  updatedAt: 1,
};
const ENGAGEMENT = {
  days: Array.from({ length: 7 }, (_, i) => ({ day: day(i), joins: 3, posts: 5, publicPosts: 12 })),
  communities: [
    { id: "sol-watchers", joins: 14, posts: 22 },
    { id: "other", joins: 7, posts: 9 },
  ],
  tournaments: { live: false, entries: 0 },
  updatedAt: 1,
};
const AI = {
  day: "2026-11-23",
  neurons: [
    { bucket: "assistant", used: 3200, cap: 6000, calls: 80 },
    { bucket: "moderation", used: 900, cap: 2000, calls: 40 },
  ],
  totalUsed: 4100,
  totalCap: 10000,
  askers: 12,
  questions: 31,
  cacheHitRate: 0.42,
  fallbackRate: 0.08,
  thumbs: { up: 20, down: 3 },
  evalPassRate: 0.93,
  evalRunAt: 1_795_000_000,
  available: true,
};

type Mode = "content" | "empty" | "error" | "denied" | "slow";
async function setup(page: Page, mode: Mode) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  const body = (kind: string) =>
    mode === "empty"
      ? kind === "players"
        ? { ...PLAYERS, days: [], byMode: [], vaults: { total: 0, sizes: [] } }
        : kind === "retention"
          ? { cohorts: [], churn: null, updatedAt: null }
          : kind === "funnel"
            ? { weeks: [], updatedAt: null }
            : kind === "crowd"
              ? { days: [], updatedAt: null }
              : kind === "engagement"
                ? { days: [], communities: [], tournaments: { live: false, entries: 0 }, updatedAt: null }
                : { ...AI, available: false }
      : { players: PLAYERS, retention: RETENTION, funnel: FUNNEL, crowd: CROWD, engagement: ENGAGEMENT, ai: AI }[kind];
  await page.route(/\/api\/v1\/admin\/analytics\/(\w+)/, async (route) => {
    const kind = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    if (mode === "denied") return json(route, { error: { code: "not_found", message: "Route not found" } }, 404);
    if (mode === "error") return json(route, { error: { code: "busy", message: "Try again soon" } }, 503);
    if (mode === "slow") await new Promise((r) => setTimeout(r, 4000));
    return json(route, body(kind));
  });
}

const noSideways = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
};
const axe = async (page: Page) => {
  const r = await new AxeBuilder({ page }).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
};
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}-${test.info().project.name}.png`, fullPage: true });
};

test("with the flags off both pages say Not available and call nothing", async ({ page }) => {
  await setup(page, "content");
  let calls = 0;
  page.on("request", (r) => /\/api\/v1\/admin\/analytics/.test(r.url()) && calls++);
  await page.goto("/play/admin/analytics");
  await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
  await expect(page.getByText("Not available").first()).toBeVisible();
  await page.goto("/play/assistant/how-it-works");
  await expect(page.getByRole("heading", { level: 1, name: "How the assistant works" })).toBeVisible();
  await expect(page.getByText("Not available").first()).toBeVisible();
  expect(calls).toBe(0);
});

const TABS = [
  ["Players", "Players and tickets by day"],
  ["Retention", "Other weeks"],
  ["Crowd", "Calls with 70% agreement"],
  ["Communities", "Other communities"],
  ["AI health", "Neurons used today"],
] as const;
for (const [tab, text] of TABS) {
  for (const scheme of ["light", "dark"] as const) {
    test(`${tab} tab in ${scheme}: content, no axe violations, no sideways scroll`, async ({ page }) => {
      await setup(page, "content");
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
      await page.goto("/play/admin/analytics?flags=analytics_admin");
      await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
      if (tab !== "Players") await page.getByRole("tab", { name: tab }).click();
      await expect(page.getByText(text).first()).toBeVisible();
      await noSideways(page);
      await axe(page);
      // Shots: every tab in light, the first tab in dark too (attach to the PR).
      if (scheme === "light" || tab === "Players") await shot(page, `analytics-${tab.toLowerCase().replace(" ", "-")}-${scheme}`);
    });
  }
}

test("no wallet, handle or address appears anywhere on the dashboard", async ({ page }) => {
  await setup(page, "content");
  await page.goto("/play/admin/analytics?flags=analytics_admin");
  await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
  for (const tab of ["Players", "Retention", "Crowd", "Communities", "AI health"]) {
    await page.getByRole("tab", { name: tab }).click();
    const text = await page.locator("main").innerText();
    expect(text).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
    expect(text).not.toMatch(/@\w+/);
  }
});

test("the period changes the numbers asked for", async ({ page }) => {
  await setup(page, "content");
  const asked: string[] = [];
  page.on("request", (r) => /analytics\/players/.test(r.url()) && asked.push(new URL(r.url()).searchParams.get("days") ?? ""));
  await page.goto("/play/admin/analytics?flags=analytics_admin");
  await expect(page.getByRole("region", { name: "Players and tickets by day" })).toBeVisible();
  await page.getByLabel("Period").selectOption("90");
  await expect.poll(() => asked).toContain("90");
  expect(asked[0]).toBe("30");
});

test("empty, error, denied and loading states", async ({ page }) => {
  await setup(page, "empty");
  await page.goto("/play/admin/analytics?flags=analytics_admin");
  await expect(page.getByText("No players yet")).toBeVisible();
  await axe(page);
  await shot(page, "analytics-empty");
  await page.getByRole("tab", { name: "AI health" }).click();
  await expect(page.getByText("The assistant is not reporting yet")).toBeVisible();

  const err = await page.context().newPage();
  await setup(err, "error");
  await err.goto("/play/admin/analytics?flags=analytics_admin");
  await expect(err.getByText("Couldn't load these numbers")).toBeVisible();
  await expect(err.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(await err.locator("main").innerText()).not.toMatch(/503|busy|Try again soon/);
  await shot(err, "analytics-error");

  const denied = await page.context().newPage();
  await setup(denied, "denied");
  await denied.goto("/play/admin/analytics?flags=analytics_admin");
  await expect(denied.getByText("Not available").first()).toBeVisible();
  expect(await denied.locator("main").innerText()).not.toMatch(/404|not_found|Route not found/);

  const slow = await page.context().newPage();
  await setup(slow, "slow");
  await slow.goto("/play/admin/analytics?flags=analytics_admin");
  await expect(slow.getByRole("status", { name: "Loading" })).toBeVisible();
  await shot(slow, "analytics-loading");
});

for (const scheme of ["light", "dark"] as const) {
  test(`how it works in ${scheme}: trace, validator toggle, axe, no sideways scroll`, async ({ page }) => {
    await setup(page, "content");
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
    await page.goto("/play/assistant/how-it-works?flags=how_it_works");
    await expect(page.getByRole("heading", { level: 1, name: "How the assistant works" })).toBeVisible();
    await expect(page.getByText("Every number matches")).toBeVisible();
    await expect(page.getByRole("list", { name: "Pipeline, in order" })).toBeVisible();
    await noSideways(page);
    await axe(page);
    await shot(page, `how-it-works-${scheme}`);
    await page.getByRole("switch", { name: "Pretend the model got a number wrong" }).click();
    await expect(page.getByText("The validator caught a number that no tool returned")).toBeVisible();
    await expect(page.getByText("Sent instead, from a template")).toBeVisible();
    await noSideways(page);
    await axe(page);
    if (scheme === "light") await shot(page, "how-it-works-fallback-light");
  });
}
