// Insights (workstream: insights) against the production build: /insights with the crowd record,
// compare and history; a search; a CSV export; a vault page; the flag off. The game API is the
// usual MockApi, the insights endpoints are answered here. Runs at 400 and 1280 px.

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const POOL = "4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns";
const LOCK = 1_793_577_600;
const share = (correct: number, total: number) => ({ correct, total, pct: total ? Math.round((correct / total) * 100) : null });

const CROWD = {
  from: "2026-11-04",
  days: 30,
  rounds: 120,
  tickets: 900,
  majority: share(390, 560),
  minority: share(170, 560),
  ties: 40,
  consensus: share(150, 180),
  perfectRounds: 9,
  byAsset: [
    { asset: "SOL", rounds: 120, majority: share(160, 240) },
    { asset: "BTC", rounds: 120, majority: share(150, 220) },
    { asset: "pair", rounds: 120, majority: share(80, 110) },
  ],
  byMode: [{ mode: "classic", rounds: 120, majority: share(390, 560) }],
  daily: Array.from({ length: 10 }, (_, i) => ({ day: `2026-11-${String(20 + i)}`, rounds: 12, majority: share(30 + (i % 4), 50) })),
};

const COMPARE = {
  wallet: "x",
  rounds: 6,
  tickets: 7,
  perfectTickets: 1,
  you: share(22, 35),
  crowd: share(20, 30),
  withMajority: { ...share(15, 20), share: 57 },
  againstMajority: share(7, 15),
  tieCalls: 2,
};

const item = (id: number, extra: Record<string, unknown> = {}) => ({
  address: `Round${id}`.padEnd(32, "1"),
  pool: POOL,
  roundId: String(id),
  mode: "classic",
  state: "settled",
  lockTs: LOCK - (100 - id) * 900,
  tickets: 8,
  yesPct: [63, 50, 38, 75, 25],
  majority: ["yes", "tie", "no", "yes", "no"],
  result: "YNNYY",
  majorityRight: 3,
  calls: 4,
  crowdWrong: true,
  market: "normal",
  pot: "40000000",
  winners: 0,
  ...extra,
});

const ROUND = {
  address: "Round41".padEnd(32, "1"),
  pool: POOL,
  roundId: "41",
  state: "settled",
  lockTs: LOCK,
  endTs: LOCK + 900,
  questions: ["SOL ends higher", "BTC ends higher", "SOL beats BTC", "SOL moves more than 0.17%", "BTC moves more than 0.13%"].map(
    (label, i) => ({ n: i + 1, label, asset: i === 0 || i === 3 ? "SOL" : i === 2 ? "pair" : "BTC", result: i % 2 ? "no" : "yes" }),
  ),
  prices: [
    { feed: 0, asset: "SOL", start: { value: 182.31, publishTs: LOCK }, end: { value: 183.02, publishTs: LOCK + 900 }, moveBps: 39 },
    { feed: 1, asset: "BTC", start: { value: 97100, publishTs: LOCK }, end: { value: 96950, publishTs: LOCK + 900 }, moveBps: -15 },
  ],
  crowd: {
    tickets: 8,
    legs: [
      { yes: 5, no: 3, yesPct: 63, majority: "yes", consensus: false, majorityRight: true },
      { yes: 4, no: 4, yesPct: 50, majority: "tie", consensus: false, majorityRight: null },
      { yes: 2, no: 6, yesPct: 25, majority: "no", consensus: true, majorityRight: false },
      { yes: 6, no: 2, yesPct: 75, majority: "yes", consensus: true, majorityRight: false },
      { yes: 3, no: 5, yesPct: 38, majority: "no", consensus: false, majorityRight: false },
    ],
    majorityRight: 1,
    calls: 4,
    crowdWrong: true,
    curve: [
      { minutesBefore: 20, tickets: 3, yesPct: [67, 33, 33, 67, 33] },
      { minutesBefore: 6, tickets: 6, yesPct: [50, 50, 33, 67, 33] },
      { minutesBefore: 0, tickets: 8, yesPct: [63, 50, 25, 75, 38] },
    ],
    shift: { early: 3, late: 5, shift: [-7, 27, -13, 13, 7] },
  },
  outcome: { result: "YNYNY", resultMask: 0b10101, pot: "40000000", winners: 1, paidScore: 5 },
  mine: [],
};

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) });

/** Answers /api/v1/insights, /rounds and /exports; records each request's URL. */
async function insightsApi(page: Page) {
  const seen: URL[] = [];
  await page.route(/\/api\/v1\/(insights|rounds|exports)\b/, (route) => {
    const url = new URL(route.request().url());
    seen.push(url);
    const p = url.pathname.replace(/^.*\/api\/v1/, "");
    if (p === "/insights/crowd") return json(route, CROWD);
    if (p === "/insights/compare") return json(route, COMPARE);
    if (p === "/rounds") {
      if (url.searchParams.get("crowd") === "right") return json(route, { items: [], nextCursor: null });
      if (url.searchParams.get("q") === "BTC") return json(route, { items: [item(41, { crowdWrong: false })], nextCursor: null });
      if (url.searchParams.get("cursor")) return json(route, { items: [item(38), item(37)], nextCursor: null });
      return json(route, { items: [item(41), item(40), item(39)], nextCursor: "next-page" });
    }
    if (p.startsWith("/rounds/")) return json(route, ROUND);
    return json(route, { error: { code: "not_found", message: "nope" } }, 404);
  });
  return seen;
}

async function setup(page: Page) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  return insightsApi(page);
}

test("insights: crowd record, compare, search, more pages and a CSV export", async ({ page }) => {
  const seen = await setup(page);
  await page.goto("/play/insights?flags=insights");

  await expect(page.getByRole("heading", { name: "Insights", level: 2 })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Insights" })).toBeVisible();
  // the crowd record and the open vault's split bars
  await expect(page.getByText("Majority right", { exact: true })).toBeVisible();
  await expect(page.getByText("70%", { exact: true })).toBeVisible();
  await expect(page.locator(".ins-spark")).toBeVisible();
  await expect(page.locator(".ins-legs .ins-split").first()).toBeVisible();
  // compare, with the comparisons that aren't built yet saying so
  await expect(page.getByText("Your calls right")).toBeVisible();
  await expect(page.getByText("Players you follow · coming soon")).toBeVisible();

  // history: three vaults, then the next page
  const rows = page.locator(".ins-rows > li");
  await expect(rows).toHaveCount(3);
  await page.getByRole("button", { name: "More vaults" }).click();
  await expect(rows).toHaveCount(5);

  // a search: keyword plus a date range; the filters reach the API
  await page.getByLabel("Calls about").fill("BTC");
  await page.getByLabel("From").fill("2026-11-01");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByText("Crowd swept")).toBeVisible();
  const search = seen.filter((u) => u.pathname.endsWith("/rounds")).at(-1);
  expect(search?.searchParams.get("q")).toBe("BTC");
  expect(search?.searchParams.get("from")).toBe("2026-11-01");

  // nothing matches
  await page.getByRole("combobox", { name: /^Crowd/ }).selectOption("right");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("No vaults match")).toBeVisible();

  // CSV export over the searched range
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Vaults .csv" }).click()]);
  // Chrome fetches a download outside page.route, so check what it asked for rather than the file.
  const exp = new URL(download.url());
  expect(exp.pathname).toMatch(/\/api\/v1\/exports\/rounds\.csv$/);
  expect(exp.searchParams.get("from")).toBe("2026-11-01");
  expect(exp.searchParams.get("to")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await download.cancel();

  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  // no sideways scrolling at either width
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/insights-${test.info().project.name}.png`, fullPage: true });
});

test("vault page: calls, crowd curve, outcome, prices", async ({ page }) => {
  const seen = await setup(page);
  await page.goto("/play/insights?flags=insights");
  await page.locator(".ins-rows > li").first().getByRole("link").click();

  await expect(page).toHaveURL(/\/play\/vault\/41$/);
  await expect(page.getByRole("heading", { name: /Vault #41/, level: 2 })).toBeVisible();
  await expect(page.getByText("SOL ends higher?")).toBeVisible();
  await expect(page.getByRole("img", { name: /BTC ends higher: yes 50%, no 50%, a tie/ })).toBeVisible();
  await expect(page.getByText("crowd right")).toBeVisible();
  await expect(page.locator(".ins-curve path.ins-leg")).toHaveCount(5);
  await expect(page.getByText("1 ticket paid.")).toBeVisible();
  await expect(page.getByText("+0.39%")).toBeVisible();
  await expect(page.getByText("You had no ticket in this vault.")).toBeVisible();
  const req = seen.find((u) => u.pathname.endsWith("/rounds/41"));
  expect(req?.searchParams.get("pool")).toBe(POOL);
  expect(req?.searchParams.has("wallet")).toBe(false);

  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/round-${test.info().project.name}.png`, fullPage: true });
});

test("an API error shows a message, not a blank card", async ({ page }) => {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  await page.route(/\/api\/v1\/(insights|rounds)\b/, (route) => json(route, { error: { code: "busy", message: "Try again soon" } }, 503));
  await page.goto("/play/insights?flags=insights");
  await expect(page.getByText(/Couldn't load the crowd record/)).toBeVisible();
  await expect(page.getByText(/Couldn't search/)).toBeVisible();
});

test("flag off: placeholder, no tab, no insights calls", async ({ page }) => {
  const seen = await setup(page);
  await page.goto("/play/insights");
  await expect(page.getByText("Insights is coming soon.")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Insights" })).toHaveCount(0);
  await page.goto("/play/vault/41");
  await expect(page.getByRole("heading", { name: /Vault #41/ })).toBeVisible();
  await expect(page.locator(".ins-curve")).toHaveCount(0);
  expect(seen).toEqual([]);
});

test("signed in: the compare card asks for 'me' (so a private profile sees its own card)", async ({ page }) => {
  const seen = await setup(page);
  await page.route(/\/api\/v1\/me$/, (route) => json(route, { wallet: "Me11111111111111111111111111111111111111111" }));
  await page.goto("/play/insights?flags=insights");
  await expect(page.getByText("You vs the crowd")).toBeVisible();
  await expect.poll(() => seen.some((u) => u.pathname.endsWith("/insights/compare") && u.searchParams.get("wallet") === "me")).toBe(true);
  await expect(page.getByText("Your calls right")).toBeVisible();
});
