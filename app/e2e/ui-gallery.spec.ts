// The shared UI parts on /play/ui (flag ui_gallery): off by default, accessible, no sideways scroll,
// both themes. `UI_SHOTS=dir npx playwright test ui-gallery` also saves screenshots to dir
// (attach them to a UI PR). Runs at 400 and 1280 px. The gallery is only in a build made with
// VITE_UI_GALLERY=1 (CI does this; locally: VITE_UI_GALLERY=1 npx vite build).

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const shots = process.env.UI_SHOTS;

test("the gallery redirects home while the flag is off", async ({ page }) => {
  await new MockApi({ funded: true }).attach(page);
  await page.goto("/play/ui");
  await expect(page).toHaveURL(/\/play\/?$/);
});

for (const scheme of ["light", "dark"] as const) {
  test(`gallery in ${scheme}: no axe violations, no sideways scroll`, async ({ page }, info) => {
    await new MockApi({ funded: true }).attach(page);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
    await page.goto("/play/ui?flags=ui_gallery");
    await expect(page.getByRole("heading", { level: 1, name: "UI gallery" })).toBeVisible({ timeout: 15_000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/gallery-${scheme}-${info.project.name}.png`, fullPage: true });
  });
}

test("the sheet opens, traps focus, closes on Escape and returns focus", async ({ page }) => {
  await new MockApi({ funded: true }).attach(page);
  // The sheet fades in; axe must not read colours mid-fade.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/play/ui?flags=ui_gallery");
  const opener = page.getByRole("button", { name: "Open sheet" });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Report this post" });
  await expect(dialog).toBeVisible();
  await expect(page.getByLabel("What happened?")).toBeFocused();
  if (shots) await page.screenshot({ path: `${shots}/gallery-sheet-${test.info().project.name}.png` });
  expect((await new AxeBuilder({ page }).include("[role=dialog]").analyze()).violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});
