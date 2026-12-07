// Sharing and invites (flags "sharing" and "referrals"), at phone and desktop sizes: the share
// sheet opens and copies a link, /r/:code keeps the code and sign-in sends it, /me/invites shows
// the link, and with the flags off none of it shows.

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const CODE = "ABCD2345";

async function setup(page: Page, api: MockApi) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.route(/\/og\//, (r) => r.abort());
  await api.attach(page);
  // Signed out has no profile, so no wallet setting to honour (a test can route its own).
  await page.route(/\/api\/v1\/profiles\/me/, (r) =>
    r.fulfill({ status: 404, contentType: "application/json", json: { error: { code: "not_found", message: "Not found" } } }),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Record copies instead of touching the real clipboard.
  await page.addInitScript(() => {
    const w = window as Window & { copied?: string[] };
    w.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (t: string) => void w.copied?.push(t) },
    });
  });
}

const copied = (page: Page) => page.evaluate(() => (window as Window & { copied?: string[] }).copied ?? []);

async function axe(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function lockTicket(page: Page) {
  const calls = page.locator(".calls > li");
  for (let i = 0; i < 5; i++)
    await calls
      .nth(i)
      .getByRole("button", { name: i % 2 ? "No" : "Yes", exact: true })
      .click();
  await page.getByRole("button", { name: /Lock ticket/ }).click();
  await expect(page.getByText("Locked in")).toBeVisible({ timeout: 10_000 });
}

/** The Worker's referral and sign-in routes, answered in the browser. */
async function mockAccount(page: Page, opts: { signedIn?: boolean } = {}) {
  const claims: unknown[] = [];
  let signedIn = !!opts.signedIn;
  await page.route(/\/api\/v1\/(auth|me|referrals)/, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api\/v1/, "");
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", json: body });
    if (path === "/auth/nonce") return json(200, { nonce: "n", message: "Sign in to Safecrack test", input: {} });
    if (path === "/auth/verify") {
      signedIn = true;
      return json(200, { wallet: "x", expiresAt: 0 });
    }
    if (path === "/me")
      return signedIn ? json(200, { wallet: "x" }) : json(401, { error: { code: "unauthorized", message: "Sign in first" } });
    if (path === `/referrals/code/${CODE}`) return json(200, { valid: true, campaign: { name: "Launch week", live: true } });
    if (path === "/referrals/claim") {
      claims.push(route.request().postDataJSON());
      return json(200, { status: "pending", reason: null, code: CODE });
    }
    if (path === "/referrals/me") {
      if (!signedIn) return json(401, { error: { code: "unauthorized", message: "Sign in first" } });
      return json(200, {
        code: CODE,
        counts: { pending: 2, qualified: 1, rejected: 1 },
        campaigns: [],
      });
    }
    return json(404, { error: { code: "not_found", message: "Route not found" } });
  });
  return claims;
}

test("the share sheet opens from the receipt and copies the ticket's link", async ({ page }) => {
  const api = new MockApi({ funded: true });
  await setup(page, api);
  await page.goto("/play/?flags=sharing");
  await lockTicket(page);
  await page.getByRole("button", { name: "Share so friends can tail it" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: /My ticket in vault #42/ })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Post on X" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Telegram" })).toBeVisible();
  await axe(page);
  await sheet.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByText("Link copied.")).toBeVisible();
  const [link] = await copied(page);
  expect(link).toMatch(/\/play\/vault\/42\?t=[1-9A-HJ-NP-Za-km-z]{32,44}&tail=[1-9A-HJ-NP-Za-km-z]+-21$/);
  await sheet.getByRole("button", { name: "Copy for Discord" }).click();
  expect((await copied(page))[1]).toMatch(/^My five calls for Safecrack vault #42\. Tail me or beat me\.\nhttp/);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});

test("a hidden wallet's ticket link leaves the address out", async ({ page }) => {
  const api = new MockApi({ funded: true });
  await setup(page, api);
  await page.route(/\/api\/v1\/profiles\/me/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", json: { profile: { walletHidden: true }, sections: {} } }),
  );
  await page.goto("/play/?flags=sharing");
  await lockTicket(page);
  await page.getByRole("button", { name: "Share so friends can tail it" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Copy link" }).click();
  const [link] = await copied(page);
  expect(link).toMatch(/\/play\/vault\/42\?t=[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  expect(link).not.toContain("tail=");
});

test("a vault page offers sharing and tailing a shared ticket", async ({ page }) => {
  await setup(page, new MockApi({ funded: true }));
  await page.goto("/play/vault/42?flags=sharing&tail=9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin-21");
  await expect(page.getByRole("link", { name: "Tail this ticket" })).toBeVisible();
  await page.getByRole("button", { name: "Share this vault" }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Safecrack vault #42" })).toBeVisible();
});

test("/r/:code keeps the code, and signing in sends it once", async ({ page }) => {
  await setup(page, new MockApi({ funded: true }));
  const claims = await mockAccount(page);
  await page.goto(`/play/r/${CODE.toLowerCase()}?flags=referrals,sign-in`);
  await expect(page.getByRole("heading", { name: "You're invited to Safecrack" })).toBeVisible();
  await expect(page.getByText("Part of Launch week.")).toBeVisible();
  await axe(page);
  expect(await page.evaluate(() => localStorage.getItem("safecrack.ref.v1"))).toContain(CODE);

  await page.getByRole("link", { name: "Sign in" }).click();
  await page.getByRole("button", { name: /Sign in with/ }).click();
  await expect(page.getByText("Signed in.")).toBeVisible();
  await expect.poll(() => claims.length).toBe(1);
  expect(claims[0]).toMatchObject({ code: CODE });
  expect(await page.evaluate(() => localStorage.getItem("safecrack.ref.v1"))).toBe("null");
});

test("a bad invite code lands on the normal app", async ({ page }) => {
  await setup(page, new MockApi({ funded: true }));
  await page.goto("/play/r/%22%3Cscript%3E?flags=referrals");
  await expect(page).toHaveURL(/\/play\/?$/);
  expect(await page.evaluate(() => localStorage.getItem("safecrack.ref.v1"))).toBeNull();
});

test("/me/invites shows the link, counts and rules", async ({ page }) => {
  await setup(page, new MockApi({ funded: true }));
  await mockAccount(page, { signedIn: true });
  await page.goto("/play/me/invites?flags=referrals,sharing");
  await expect(page.getByRole("textbox", { name: "Your invite link" })).toHaveValue(new RegExp(`/play/r/${CODE}$`));
  await expect(page.getByText("Didn't count")).toBeVisible();
  await axe(page);
  await page.getByRole("button", { name: "Share your link" }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Join me on Safecrack" })).toBeVisible();
});

test("/me/invites asks a signed-out player to sign in", async ({ page }) => {
  await setup(page, new MockApi({ funded: true }));
  await mockAccount(page);
  await page.goto("/play/me/invites?flags=referrals");
  await expect(page.getByText("Sign in on the You tab to get your invite link.")).toBeVisible();
});

test("with the flags off, no share or invite control shows", async ({ page }) => {
  await setup(page, new MockApi({ funded: true }));
  const claims = await mockAccount(page);
  await page.goto("/play/r/ABCD2345");
  await expect(page).toHaveURL(/\/play\/?$/);
  await lockTicket(page);
  await page.getByRole("button", { name: "Share so friends can tail it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto("/play/me/invites");
  await expect(page).toHaveURL(/\/play\/?$/);
  await page.goto("/play/you");
  await expect(page.getByRole("link", { name: "Invite friends" })).toHaveCount(0);
  await page.goto("/play/vault/42");
  await expect(page.getByRole("button", { name: "Share this vault" })).toHaveCount(0);
  expect(claims).toHaveLength(0);
});

// `UI_SHOTS=dir npx playwright test share` also saves the UI-checklist screenshots to dir.
const shots = process.env.UI_SHOTS;
for (const scheme of ["light", "dark"] as const) {
  test(`screenshots in ${scheme}`, async ({ page }, info) => {
    test.skip(!shots, "set UI_SHOTS to save screenshots");
    const wide = info.project.name === "desktop";
    await page.setViewportSize({ width: wide ? 1440 : 400, height: wide ? 900 : 860 });
    await setup(page, new MockApi({ funded: true }));
    await mockAccount(page, { signedIn: true });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
    const out = (n: string) => `${shots}/${n}-${scheme}-${wide ? 1440 : 400}.png`;
    await page.goto(`/play/r/${CODE.toLowerCase()}?flags=referrals,sign-in`);
    await expect(page.getByRole("heading", { name: "You're invited to Safecrack" })).toBeVisible();
    await page.screenshot({ path: out("invite-landing"), fullPage: true });
    await page.goto("/play/me/invites?flags=referrals,sharing");
    await expect(page.getByRole("textbox", { name: "Your invite link" })).toBeVisible();
    await page.screenshot({ path: out("invites"), fullPage: true });
    await page.getByRole("button", { name: "Share your link" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: out("share-sheet") });
  });
}
