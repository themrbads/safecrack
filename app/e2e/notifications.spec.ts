// Notifications end to end against the production build: the bell and its badge, the inbox, turning
// on alerts (permission granted by the test context, the push service stubbed), a test
// notification arriving at the stubbed push endpoint and in the inbox, and the settings screen.
// Runs at phone (400 px) and desktop (1280 px). The service worker is allowed so the real
// registration, `push` handler and `notificationclick` code runs.

import { expect, type Page, test } from "@playwright/test";
import { MockApi } from "./mock-api";
import { MockNotifications } from "./mock-notifications";

test.use({ serviceWorkers: "allow" });

/** The app on the mocked servers; ?api= points the account routes at this origin's /api/v1. */
async function open(page: Page, baseURL: string | undefined, api: MockApi, n: MockNotifications, path = "") {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await api.attach(page);
  await n.attach(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const server = encodeURIComponent(`${new URL(baseURL ?? "http://localhost:4173").origin}/api/v1/game`);
  await page.goto(`/play/${path}?api=${server}&flags=notifications,web_push`);
}

async function noSideScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("notifications", () => {
  let n: MockNotifications;
  test.beforeEach(async ({ context }) => {
    n = new MockNotifications(2);
    await context.grantPermissions(["notifications"]);
  });

  test("bell shows the unread count, the inbox lists and marks read", async ({ page, baseURL }, info) => {
    await open(page, baseURL, new MockApi({ funded: true }), n);
    const bell = page.getByRole("button", { name: "Notifications, 2 unread" });
    await expect(bell).toBeVisible();
    await bell.click();
    await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
    await expect(page.getByRole("button", { name: /New follower 1/ })).toBeVisible();
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath(`inbox-${info.project.name}.png`) });
    await page.getByRole("button", { name: "Mark all read" }).click();
    await expect(page.getByRole("button", { name: "Notifications" })).toBeVisible();
    expect(n.unread).toBe(0);
  });

  test("turn on alerts, a test notification reaches the push endpoint and the inbox", async ({ page, baseURL }, info) => {
    await n.stubBrowserPush(page);
    await open(page, baseURL, new MockApi({ funded: true }), n, "settings/notifications");
    await expect(page.getByRole("heading", { name: "Notification settings" })).toBeVisible();
    // Nothing asks the browser until the tap.
    await page.getByRole("button", { name: "Turn on alerts" }).click();
    await expect(page.getByText("Alerts are on")).toBeVisible();
    expect(n.subscription?.endpoint).toBe(n.endpoint);
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath(`prefs-${info.project.name}.png`), fullPage: true });

    // The dev route (404 in production) creates a notification and sends the push.
    await page.evaluate(() => fetch("/api/v1/notifications/test", { method: "POST", credentials: "include" }));
    await expect.poll(() => n.pushes.length).toBe(1);
    expect(n.pushes[0]).toMatchObject({ title: "Perfect ticket! You cracked the vault", url: "/play/vault/42" });

    await page.getByRole("link", { name: "Back to your notifications" }).click();
    await expect(page.getByRole("button", { name: /Perfect ticket/ })).toBeVisible();
    await page.getByRole("button", { name: /Perfect ticket/ }).click();
    await expect(page).toHaveURL(/\/play\/vault\/42$/);

    // Turning alerts off removes this device.
    await page.getByRole("button", { name: "Notifications" }).click();
    await page.getByRole("link", { name: "Choose what you get" }).click();
    await page.getByRole("button", { name: "Turn off" }).click();
    await expect(page.getByRole("button", { name: "Turn on alerts" })).toBeVisible();
    expect(n.subscription).toBeNull();
  });

  test("a blocked permission explains how to fix it instead of failing", async ({ page, context, baseURL }) => {
    await context.clearPermissions();
    await context.grantPermissions([]);
    await n.stubBrowserPush(page);
    await page.addInitScript(() => {
      Object.defineProperty(Notification, "permission", { get: () => "denied" });
    });
    await open(page, baseURL, new MockApi({ funded: true }), n, "settings/notifications");
    await expect(page.getByText(/You blocked alerts for this site/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Turn on alerts" })).toHaveCount(0);
  });

  test("a per-kind switch saves", async ({ page, baseURL }) => {
    await open(page, baseURL, new MockApi({ funded: true }), n, "settings/notifications");
    await page.getByLabel("Alert for New followers").click();
    await expect(page.getByLabel("Alert for New followers")).toBeChecked();
    await expect.poll(() => n.puts.length).toBe(1);
    expect(n.puts[0]).toEqual({ prefs: [{ kind: "new_follower", channel: "push", enabled: true }] });
  });
});
