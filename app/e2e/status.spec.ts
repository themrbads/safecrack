// /status and the degraded banner against a fake status API, plus the failure modes of
// docs/ops/runbooks (a dependency down, the status API itself down, a double submit): the app
// still plays. `UI_SHOTS=dir npx playwright test status` saves screenshots for the PR.
// Runs at 400 px (phone) and 1280 px (desktop); the PR screenshots are taken at 1440 and 400.

import AxeBuilder from "@axe-core/playwright";
import { expect as baseExpect, type Page, test } from "@playwright/test";
import { MockApi } from "./mock-api";

// Waits are generous: CI is quick, a shared dev machine is not.
const expect = baseExpect.configure({ timeout: 30_000 });
const shots = process.env.UI_SHOTS;

// axe and the screenshots are slow on a loaded machine.
test.describe.configure({ timeout: 120_000 });

const IDS: [string, string][] = [
  ["database", "Database"],
  ["cache", "Cache"],
  ["rpc", "Solana connection"],
  ["indexer", "Vault indexer"],
  ["oracle", "Price feeds"],
  ["crank", "Round crank"],
  ["realtime", "Live updates"],
  ["queue", "Event queue"],
  ["jobs", "Background jobs"],
  ["settlement", "Round settlement"],
];

type Health = "ok" | "degraded" | "down" | "unknown";

function body(over: Record<string, Health> = {}, extra: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const bucket = Math.floor(now / 600) * 600;
  const components = IDS.map(([id, label]) => ({
    id,
    label,
    status: over[id] ?? "ok",
    ...(over[id] ? { detail: id === "oracle" ? "Prices are stale, so new rounds may be voided and refunded" : "Something is off" } : {}),
  }));
  const worst = components.some((c) => c.status === "down") ? "down" : components.some((c) => c.status !== "ok") ? "degraded" : "ok";
  return {
    status: worst,
    updatedAt: now - 30,
    stale: false,
    components,
    strip: Array.from({ length: 144 }, (_, i) => ({
      ts: bucket - (143 - i) * 600,
      state: i > 100 && i < 108 && worst !== "ok" ? 1 : 0,
    })),
    slo: {
      availabilityTarget: 0.995,
      availability30d: 0.9991,
      budgetUsedPct: 18,
      roundsOnTime30d: { pct: 99.4, total: 2880 },
      indexerLagP95: 41,
    },
    load: "normal",
    shed: [],
    ...extra,
  };
}

async function seed(page: Page, status: () => { status?: number; json: unknown }, opts: { down?: boolean } = {}) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  const api = new MockApi({ funded: true });
  await api.attach(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(/\/api\/v1\/status$/, (route) => {
    if (opts.down) return route.abort();
    const { status: code = 200, json } = status();
    return route.fulfill({ status: code, json });
  });
  return api;
}

// The desktop project is 1280 px wide; the PR screenshots are 1440, so widen the page first.
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  const project = test.info().project.name;
  if (project === "desktop") await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: `${shots}/status-${name}-${project === "desktop" ? "1440" : "400"}.png`, fullPage: true });
};

for (const scheme of ["light", "dark"] as const) {
  test(`status page, everything working (${scheme}): accessible, no sideways scroll`, async ({ page }) => {
    await seed(page, () => ({ json: body() }));
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
    await page.goto("/play/status?flags=status_page");
    await expect(page.getByRole("heading", { level: 1, name: "Status" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Everything is working" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Parts of Safecrack" }).getByRole("listitem")).toHaveCount(10);
    await expect(page.getByText("99.91%")).toBeVisible();
    await expect(page.getByRole("link", { name: "Report a problem" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
    await shot(page, `ok-${scheme}`);
  });
}

test("a stale oracle shows on the status page and as a banner on the vault, and the game still plays", async ({ page }) => {
  const api = await seed(page, () => ({ json: body({ oracle: "degraded" }) }));
  await page.goto("/play/status?flags=status_page");
  await expect(page.getByRole("heading", { name: "Some parts are slow" })).toBeVisible();
  await expect(page.getByText("Prices are stale").first()).toBeVisible();
  await shot(page, "degraded");

  await page.goto("/play/");
  const banner = page.getByRole("status").filter({ hasText: "Safecrack is running slow." });
  await expect(banner).toBeVisible();
  await banner.getByRole("link", { name: "Details" }).click();
  await expect(page).toHaveURL(/\/play\/status$/);

  await page.goto("/play/");
  const calls = page.locator(".calls > li");
  for (let i = 0; i < 5; i++) await calls.nth(i).getByRole("button", { name: "Yes", exact: true }).click();
  await page.getByRole("button", { name: /Lock ticket/ }).click();
  await expect(page.getByText("Locked in")).toBeVisible({ timeout: 10_000 });
  expect(api.calls).toContain("relay");
});

test("something broken is a danger banner; unknown and the status API being down show nothing", async ({ page }) => {
  await seed(page, () => ({ json: body({ rpc: "down" }) }));
  await page.goto("/play/?flags=status_page");
  await expect(page.getByRole("alert").filter({ hasText: "Something is broken." })).toBeVisible();
  await shot(page, "down-banner");

  const quiet = await page.context().newPage();
  await seed(quiet, () => ({ json: body({}, { status: "unknown", stale: true }) }));
  await quiet.goto("/play/?flags=status_page");
  await expect(quiet.locator(".main")).toBeVisible();
  await expect(quiet.getByText(/Safecrack is running slow|Something is broken/)).toHaveCount(0);

  const offline = await page.context().newPage();
  await seed(offline, () => ({ json: {} }), { down: true });
  await offline.goto("/play/?flags=status_page");
  await expect(offline.locator(".main")).toBeVisible();
  await expect(offline.getByText(/Safecrack is running slow|Something is broken/)).toHaveCount(0);
});

test("the status page has loading, error and not-switched-on states", async ({ page }) => {
  let n = 0;
  await seed(page, () =>
    ++n === 1 ? { status: 500, json: { error: { code: "internal", message: "Internal error" } } } : { json: body() },
  );
  await page.goto("/play/status?flags=status_page");
  await expect(page.getByText("Couldn't load the status")).toBeVisible();
  await shot(page, "error");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Everything is working" })).toBeVisible();

  const off = await page.context().newPage();
  await seed(off, () => ({ status: 404, json: { error: { code: "not_found", message: "Route not found" } } }));
  await off.goto("/play/status?flags=status_page");
  await expect(off.getByText("Status isn't switched on here yet")).toBeVisible();
  await shot(off, "not-on");
});

test("with the flag off /status is the placeholder and nothing is fetched", async ({ page }) => {
  let hits = 0;
  await seed(page, () => {
    hits++;
    return { json: body() };
  });
  await page.goto("/play/status?flags=-status_page");
  await expect(page.getByText("The status page is coming soon.")).toBeVisible();
  expect(hits).toBe(0);
});

test("PostHog down does not stop the vault from loading or a ticket from locking", async ({ page }) => {
  const api = await seed(page, () => ({ json: body() }));
  await page.route(/posthog\.com/, (r) => r.abort());
  await page.goto("/play/");
  const calls = page.locator(".calls > li");
  for (let i = 0; i < 5; i++) await calls.nth(i).getByRole("button", { name: "Yes", exact: true }).click();
  await page.getByRole("button", { name: /Lock ticket/ }).click();
  await expect(page.getByText("Locked in")).toBeVisible({ timeout: 10_000 });
  expect(api.calls).toContain("relay");
});

test("a double click on Lock ticket sends one ticket", async ({ page }) => {
  const api = await seed(page, () => ({ json: body() }));
  await page.goto("/play/");
  const calls = page.locator(".calls > li");
  for (let i = 0; i < 5; i++) await calls.nth(i).getByRole("button", { name: "Yes", exact: true }).click();
  await page.getByRole("button", { name: /Lock ticket/ }).dblclick();
  await expect(page.getByText("Locked in")).toBeVisible({ timeout: 10_000 });
  expect(api.calls.filter((c) => c === "relay")).toHaveLength(1);
});
