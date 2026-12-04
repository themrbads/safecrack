// Screenshots for the before/after visual comparison, saved to docs/research/app-foundation-screens/.
// Only runs when SCREENS is set, e.g. `SCREENS=after npx playwright test screens --project=desktop`.

import { test } from "@playwright/test";
import { MockApi } from "./mock-api";

const label = process.env.SCREENS;
const WIDTHS = [
  [400, 860],
  [820, 1180],
  [1280, 800],
] as const;
const TABS = ["Vault", "Tail", "Live", "You"];
const out = (name: string) => `../docs/research/app-foundation-screens/${label}-${name}.png`;

test.skip(!label, "set SCREENS=before|after to take screenshots");

for (const [w, h] of WIDTHS) {
  test(`screens at ${w}px`, async ({ page }) => {
    const api = new MockApi({ funded: true });
    await api.attach(page);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    await page.waitForTimeout(400);
    await page.screenshot({ path: out(`landing-${w}`) });
    await page.goto("/play/");
    await page.getByRole("navigation", { name: "Main" }).waitFor();
    await page.locator(".calls").waitFor();
    for (const tab of TABS) {
      await page.getByRole("navigation", { name: "Main" }).getByText(tab, { exact: true }).click();
      await page.waitForTimeout(300);
      await page.screenshot({ path: out(`${tab.toLowerCase()}-${w}`) });
    }
  });
}
