// Report a post, see it in /mod, remove it, appeal it. The Worker's safety routes are mocked in
// the browser (a small stateful fake below), at phone and desktop sizes. `moderation_tools` off
// hides /mod. Fonts are blocked to save data.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { MockApi } from "./mock-api";

interface Fake {
  accepted: boolean;
  role: string | null;
  reports: { reason: string; note?: string }[];
  removed: boolean;
  appeal: { text: string } | null;
  adminCalls: number;
  blocks: { wallet: string | null; ref: string; createdAt: number }[];
  unblocked: string[];
}

async function setup(page: Page, role: string | null = "global_mod"): Promise<Fake> {
  const f: Fake = { accepted: false, role, reports: [], removed: false, appeal: null, adminCalls: 0, blocks: [], unblocked: [] };
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const json = (route: import("@playwright/test").Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route(/\/api\/v1\/(?!game)/, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/v1", "");
    const body = req.postData() ? JSON.parse(req.postData() as string) : {};
    if (path === "/security/config") return json(route, { ageGate: false, playLimits: false, legalVersion: "test" });
    if (path === "/me") return json(route, { wallet: "Me11111111111111111111111111111111111111111" });
    if (path === "/safety/guidelines" && req.method() === "GET") return json(route, { version: 1, accepted: f.accepted });
    if (path === "/safety/guidelines") {
      f.accepted = true;
      return json(route, { version: 1, accepted: true });
    }
    if (path === "/reports") {
      f.reports.push(body);
      return json(route, { id: 1, duplicate: false }, 201);
    }
    if (path === "/admin/moderation/me") return json(route, { role: f.role, permissions: [] });
    if (path.startsWith("/admin/")) f.adminCalls++;
    if (path === "/admin/moderation/queue") {
      const items =
        f.reports.length && !f.removed
          ? [
              {
                targetKind: "post",
                targetId: "demo-post-1",
                scope: "public",
                author: "Author1111111111111111111111111111111111111111",
                status: "open",
                openReports: f.reports.length,
                weight: 1,
                held: false,
                labels: [],
                snapshot: { text: "Free SOL for the first 100 wallets, send yours to sol-drop.xyz" },
                reasons: { [f.reports[0]?.reason ?? "spam"]: f.reports.length },
                notes: [],
                firstAt: 1,
                lastAt: 1,
              },
            ]
          : [];
      return json(route, { items, next: null });
    }
    if (path === "/admin/moderation/remove") {
      f.removed = true;
      return json(route, { sanctionId: 7, logId: 9 });
    }
    if (path === "/me/safety")
      return json(route, {
        actions: f.removed
          ? [
              {
                id: 7,
                scope: "public",
                kind: "remove",
                reason: "spam",
                createdAt: Math.floor(Date.now() / 1000) - 3600,
                expiresAt: null,
                liftedAt: null,
                appealed: f.appeal ? 1 : 0,
              },
            ]
          : [],
        appeals: f.appeal
          ? [{ id: 1, sanctionId: 7, text: f.appeal.text, status: "open", createdAt: 1, reviewedAt: null, sanction: {} }]
          : [],
      });
    if (path === "/appeals") {
      f.appeal = body;
      return json(route, { id: 1 }, 201);
    }
    if (path === "/blocks") return json(route, { blocks: f.blocks });
    if (path.startsWith("/blocks/") && req.method() === "DELETE") {
      const ref = path.slice("/blocks/".length);
      f.unblocked.push(ref);
      f.blocks = f.blocks.filter((b) => b.ref !== ref);
      return json(route, { wallet: null, blocked: false });
    }
    if (path === "/me/sessions")
      return json(route, { sessions: [{ id: "a", createdAt: 1, lastSeen: 1_700_000_000, expiresAt: 2, current: true }] });
    return json(route, { error: { message: "Not mocked" } }, 404);
  });
  return f;
}

async function axe(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("report a post, see it in /mod, remove it, appeal it", async ({ page }) => {
  const f = await setup(page);

  // Report from the sample post.
  await page.goto("/play/mod/try?flags=moderation_tools");
  await page.getByRole("button", { name: "Report", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Report this" });
  await expect(sheet).toBeVisible();
  await axe(page);
  await expect(sheet.getByRole("button", { name: "Send report" })).toBeDisabled();
  await sheet.getByLabel("Spam").check();
  await sheet.getByRole("button", { name: "Send report" }).click();
  await expect(sheet.getByRole("status")).toContainText("A moderator will look");
  await sheet.getByRole("button", { name: "Done" }).click();
  expect(f.reports).toEqual([{ targetKind: "post", targetId: "demo-post-1", reason: "spam" }]);

  // The moderator sees it and removes it.
  await page.goto("/play/mod?flags=moderation_tools");
  const item = page.getByRole("list", { name: "Reported items" }).getByRole("listitem");
  await expect(item).toContainText("sol-drop.xyz");
  await expect(item).toContainText("Spam ×1");
  await axe(page);
  await item.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Nothing to review.")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Undo" })).toBeVisible();

  // The author sees it and appeals.
  await page.goto("/play/settings/safety");
  await expect(page.getByText("A post was removed")).toBeVisible();
  await expect(page.getByText("You can appeal for 30 days.")).toBeVisible();
  await page.getByRole("button", { name: "Appeal" }).click();
  await page.getByLabel("Why should this be reversed?").fill("It was a joke about a scam.");
  await page.getByRole("button", { name: "Send appeal" }).click();
  await expect(page.getByRole("status").filter({ hasText: "A second moderator will look" })).toBeVisible();
  expect(f.appeal).toEqual({ sanctionId: 7, text: "It was a joke about a scam." });
  await axe(page);
});

test("the first post asks for the guidelines once", async ({ page }) => {
  const f = await setup(page);
  await page.goto("/play/mod/try?flags=moderation_tools");
  await page.getByRole("button", { name: "Post something" }).click();
  const dialog = page.getByRole("dialog", { name: "Before you join in" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Posted (not really).")).toBeHidden();
  await page.getByRole("button", { name: "Post something" }).click();
  await dialog.getByRole("button", { name: "I agree" }).click();
  await expect(page.getByText("Posted (not really).")).toBeVisible();
  expect(f.accepted).toBe(true);
  await page.getByRole("button", { name: "Post something" }).click();
  await expect(dialog).toBeHidden();
});

test("with moderation_tools off, /mod is not there and nothing asks the server", async ({ page }) => {
  const f = await setup(page);
  await page.goto("/play/mod");
  await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Moderation" })).toBeHidden();
  expect(f.adminCalls).toBe(0);
});

test("a player who isn't a moderator sees no queue even with the flag on", async ({ page }) => {
  await setup(page, null);
  await page.goto("/play/mod?flags=moderation_tools");
  await expect(page.getByText("This page is for moderators.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Reported items" })).toBeHidden();
});

test("unblocks a hidden wallet from safety settings without showing its reference", async ({ page }) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "warning" && message.type() !== "error") return;
    if (message.text() === "Service Worker registration blocked by Playwright") return;
    if (/fonts\.(googleapis|gstatic)\.com/.test(message.location().url)) return;
    browserErrors.push(message.text());
  });
  const f = await setup(page);
  const ref = "b_0123456789abcdef0123456789abcdef";
  f.blocks.push({ wallet: null, ref, createdAt: 1_700_000_000 });
  await page.goto("/play/settings/safety");
  const blocked = page.getByRole("region", { name: "Blocked players" });
  await expect(blocked.getByText("Hidden wallet")).toBeVisible();
  await expect(blocked).not.toContainText(ref);
  await blocked.getByRole("button", { name: "Unblock" }).click();
  await expect(blocked.getByText("You haven't blocked anyone.")).toBeVisible();
  expect(f.unblocked).toEqual([ref]);
  expect(browserErrors).toEqual([]);
  await axe(page);
});
