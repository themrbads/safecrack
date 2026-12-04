// The GitHub Pages build: BASE=/safecrack/ and VITE_API_URL baked in, laid out by
// scripts/pages-dist.mjs and served like Pages (pages-server.mjs). Runs only with PAGES=1.
// Paths here are relative, so they resolve under the /safecrack/ baseURL.

import { expect, type Page, test } from "@playwright/test";
import { MockApi, POSTER } from "./mock-api";

const API_HOST = new URL(process.env.VITE_API_URL ?? "https://api.example.test/api/v1/game").host;

async function setup(page: Page) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  const hosts = new Set<string>();
  page.on("request", (r) => {
    if (/\/(state|faucet|prepare|relay)(\?|$)/.test(new URL(r.url()).pathname)) hosts.add(new URL(r.url()).host);
  });
  return hosts;
}

for (const tab of ["tail", "you", "live"]) {
  test(`a deep link to /safecrack/play/${tab} answers 200 and opens that tab`, async ({ page }) => {
    const hosts = await setup(page);
    const res = await page.goto(`play/${tab}`);
    expect(res?.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/safecrack/play/${tab}$`));
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link", { name: new RegExp(tab, "i") })).toHaveAttribute("aria-current", "page");
    // The router's basename is /safecrack/play: the Vault tab links back there.
    await expect(nav.getByRole("link", { name: "Vault" })).toHaveAttribute("href", "/safecrack/play");
    // The API default comes from VITE_API_URL, not the page's own origin.
    await expect.poll(() => [...hosts]).toEqual([API_HOST]);
  });
}

test("other app paths fall back to 404.html and still open the app", async ({ page }) => {
  await setup(page);
  const res = await page.goto("play/u/someone");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Player" })).toBeVisible();
});

test("an old ?tail= link redirects inside /safecrack/play", async ({ page }) => {
  await setup(page);
  await page.goto(`play/?tail=${POSTER}-21`);
  await expect(page).toHaveURL(/\/safecrack\/play\/tail\?tail=/);
  await expect(page.locator(".shared")).toContainText("Shared with you");
});

test("the landing page links into the app under /safecrack/", async ({ page }) => {
  await setup(page);
  await page.goto("");
  await page.getByRole("link", { name: "Play", exact: true }).click();
  await expect(page).toHaveURL(/\/safecrack\/play\/$/);
  await expect(page.getByRole("heading", { name: "Set five calls" })).toBeVisible();
});
