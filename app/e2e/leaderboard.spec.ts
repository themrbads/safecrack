// /leaderboard with seeded boards (the leaderboards API mocked in the browser), on a phone
// (400 px, a list) and a desktop (1280 px, a table). With the flag off: the placeholder.

import { expect, type Page, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const wallet = (i: number) => `W${String(i).padStart(3, "0")}${"x".repeat(40)}`;
const rows = Array.from({ length: 12 }, (_, i) => ({
  rank: i + 1,
  wallet: wallet(i),
  handle: i === 0 ? "ace" : null,
  displayName: i === 0 ? "Ace" : null,
  score: 0.8 - i * 0.02,
  calls: 40,
  correct: 34 - i,
  accuracy: (34 - i) / 40,
  tickets: 8,
  perfect: 1,
  streak: 3,
}));

async function seed(page: Page, opts: { empty?: boolean; stale?: boolean } = {}) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  const seen: string[] = [];
  await page.route(/\/api\/v1\/leaderboards\//, (route) => {
    const url = new URL(route.request().url());
    seen.push(url.pathname + url.search);
    if (url.pathname.endsWith("/me")) {
      return route.fulfill({ status: 401, json: { error: { code: "unauthorized", message: "Sign in first" } } });
    }
    const items = opts.empty ? [] : rows;
    return route.fulfill({
      json: {
        scope: "global",
        period: { key: "week:2026-11-30", kind: "week", start: 0, end: 0 },
        metric: url.searchParams.get("metric") ?? "accuracy",
        minCalls: 20,
        computedAt: Math.floor(Date.now() / 1000) - 120,
        stale: !!opts.stale,
        totals: { players: opts.empty ? 3 : 15, eligible: 12, tickets: 120, calls: 600, correct: 400, accuracy: 0.667 },
        items,
        nextCursor: null,
      },
    });
  });
  return seen;
}

test("the board lists ranked players, switches period and metric, and links to profiles", async ({ page }, info) => {
  const seen = await seed(page);
  await page.goto("/play/leaderboard?flags=leaderboards");
  await expect(page.getByRole("heading", { name: "Leaderboard" })).toBeVisible();
  await expect(page.getByText("Updated 2 minutes ago")).toBeVisible();
  const first = page.getByRole("link", { name: "Ace" });
  await expect(first).toHaveAttribute("href", "/play/u/ace");
  await expect(page.getByRole("link", { name: "W001…xxxx" })).toHaveAttribute("href", `/play/u/${wallet(1)}`);
  await expect(page.locator(".lb-table tbody tr")).toHaveCount(12);

  // Phone: a list (no visible column headers); desktop: a table with headers.
  const header = page.getByRole("columnheader", { name: "Calls right" });
  if (info.project.name === "phone") await expect(header).not.toBeInViewport();
  else await expect(header).toBeVisible();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);

  // The radio is controlled by the URL, which the router updates a moment after the click.
  await page.getByRole("radio", { name: "Today" }).click();
  await expect(page.getByRole("radio", { name: "Today" })).toBeChecked();
  await page.getByLabel("Rank by").selectOption("perfect");
  await expect.poll(() => seen).toContain("/api/v1/leaderboards/global/daily?metric=perfect&limit=100");
  await expect(page).toHaveURL(/period=daily/);
  await page.screenshot({ path: `test-results/leaderboard-${info.project.name}.png`, fullPage: true });
});

test("empty and stale boards say so", async ({ page }) => {
  await seed(page, { empty: true, stale: true });
  await page.goto("/play/leaderboard?flags=leaderboards");
  await expect(page.getByText("Not enough calls yet.")).toBeVisible();
  await expect(page.getByText(/3 players so far/)).toBeVisible();
  await expect(page.getByText(/Newer vaults are still being counted/)).toBeVisible();
});

test("with the flag off the route shows the placeholder", async ({ page }) => {
  const seen = await seed(page);
  await page.goto("/play/leaderboard");
  await expect(page.getByText("The leaderboard is coming soon.")).toBeVisible();
  expect(seen).toEqual([]);
});
