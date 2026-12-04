// The main journeys against the production build, with the round server mocked (mock-api.ts):
// landing → practice → app → first-visit faucet → five calls → lock → receipt; a shared ?tail=
// link; and the failure paths (server down, a relay error). Runs at phone and desktop sizes.

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { MockApi, POSTER } from "./mock-api";

/** Fonts come from Google; the tests don't need them (and Heris's data is limited). */
async function setup(page: Page, api: MockApi) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await api.attach(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
}

async function axe(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

/** Set the five calls on the Vault tab: yes, no, yes, no, yes. */
async function setCalls(page: Page) {
  const calls = page.locator(".calls > li");
  for (let i = 0; i < 5; i++)
    await calls
      .nth(i)
      .getByRole("button", { name: i % 2 ? "No" : "Yes", exact: true })
      .click();
}

test("land, practise, open the app, get play-USDC, lock a ticket", async ({ page }) => {
  const api = new MockApi();
  await setup(page, api);

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const legs = page.locator("#t-legs > li");
  for (let i = 0; i < 5; i++) await legs.nth(i).getByRole("button", { name: "Yes", exact: true }).click();
  await page.locator("#t-go").click();
  await expect(page.locator("#t-result")).toContainText(/of 5 right|All five right/);
  await axe(page);

  await page.getByRole("link", { name: "Play the next vault" }).first().click();
  await expect(page).toHaveURL(/\/play\/$/);
  await expect(page.getByText("Your wallet is ready with 50.00 play-USDC.")).toBeVisible();
  expect(api.calls).toContain("faucet");
  await expect(page.locator(".balance")).toContainText("50.00");
  await axe(page);

  await setCalls(page);
  await page.getByRole("button", { name: /Lock ticket/ }).click();
  await expect(page.getByRole("button", { name: /Undo/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /vault #42/ })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Locked in")).toBeVisible({ timeout: 10_000 });
  expect(api.tickets.filter((t) => t.picks === 0b10101 && t.poster === null)).toHaveLength(2);
  await expect(page.locator(".balance")).toContainText("45.00");
});

test("a shared ?tail= link opens Tail and copies the ticket", async ({ page }) => {
  const api = new MockApi({ funded: true });
  await setup(page, api);
  await page.goto(`/play/?tail=${POSTER}-21`);
  await expect(page).toHaveURL(/\/play\/tail\?tail=/);
  const shared = page.locator(".shared");
  await expect(shared).toContainText("Shared with you");
  await axe(page);
  await shared.getByRole("button", { name: /Tail ·/ }).click();
  await expect(page.getByRole("heading", { name: /vault #42/ })).toBeVisible({ timeout: 10_000 });
  expect(api.tickets.some((t) => t.picks === 21 && t.poster === POSTER && t.owner !== POSTER && api.calls.includes("relay"))).toBe(true);
});

test("routes: placeholders load and unknown paths go home", async ({ page }) => {
  await setup(page, new MockApi({ funded: true }));
  await page.goto("/play/u/someone");
  await expect(page.getByRole("heading", { name: "Player" })).toBeVisible();
  await page.goto("/play/nowhere");
  await expect(page.getByRole("heading", { name: "Set five calls" })).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByText("You", { exact: true }).click();
  await expect(page).toHaveURL(/\/play\/you$/);
  await axe(page);
});

test("server down shows the offline screen", async ({ page }) => {
  await setup(page, new MockApi({ down: true }));
  await page.goto("/play/");
  await expect(page.getByText("Can't reach the Safecrack vault server right now.")).toBeVisible();
});

test("a vault that closed first says no play-USDC was taken and keeps the calls", async ({ page }) => {
  await setup(page, new MockApi({ funded: true, relayError: "RoundLocked" }));
  await page.goto("/play/");
  await setCalls(page);
  await page.getByRole("button", { name: /Lock ticket/ }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That vault closed before your ticket arrived" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator(".calls .key[aria-pressed=true]")).toHaveCount(5);
});

test("realtime_vaults on with no VaultRoom socket still plays over /state polling", async ({ page }) => {
  const api = new MockApi({ funded: true });
  await setup(page, api);
  const socket = page.waitForEvent("websocket", { predicate: (ws) => ws.url().includes("/api/v1/vaults/") });
  await page.goto("/play/?flags=realtime_vaults");
  await socket;
  await setCalls(page);
  await page.getByRole("button", { name: /Lock ticket/ }).click();
  await expect(page.getByRole("heading", { name: /vault #42/ })).toBeVisible({ timeout: 10_000 });
  expect(api.calls).toContain("relay");
});
