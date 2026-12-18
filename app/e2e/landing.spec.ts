// The landing page: the product tour and roadmap come from src/landing-features.ts, nothing
// scrolls sideways, and axe finds nothing in either theme at desktop and phone width.
// `LANDING_SHOTS=dir wt run npx playwright test e2e/landing.spec.ts --project=desktop` also saves
// full-page screenshots to dir (attach them to the PR). Sizes are set here, so one project is enough.

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { FEATURES } from "../src/landing-features";
import { MockApi } from "./mock-api";

const shots = process.env.LANDING_SHOTS;
const live = FEATURES.filter((f) => f.status === "live");
const soon = FEATURES.filter((f) => f.status === "soon");

test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "sizes are set in the test");
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
});

for (const scheme of ["light", "dark"] as const) {
  for (const [name, width, height] of [
    ["1440", 1440, 900],
    ["400", 400, 860],
  ] as const) {
    test(`${scheme} at ${name}px: no axe violations, no sideways scroll`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
      await page.goto("/");
      await expect(page.locator("#tour-list > li")).toHaveCount(live.length);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/landing-${name}-${scheme}.png`, fullPage: true });
    });
  }
}

test("the tour lists what is live and the roadmap lists what is coming", async ({ page }) => {
  await page.goto("/");
  const tour = page.locator("#tour");
  for (const f of live) await expect(tour.getByRole("heading", { name: f.title })).toBeVisible();
  await expect(tour.getByText("Live now")).toHaveCount(live.length);
  const road = page.locator("#roadmap");
  for (const f of soon) await expect(road.getByText(f.title, { exact: true })).toBeVisible();
  await expect(road.getByText("Live now")).toHaveCount(0);
  await expect(tour.getByText("Player profiles")).toHaveCount(0);
});

test("one primary call to action leads to the app, and the page is honest about devnet", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Play the next vault" }).first()).toHaveAttribute("href", "./play/");
  await expect(page.getByText(/play-USDC that has no value/).first()).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
});
