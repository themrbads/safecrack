// Oracle panel, credentials and the connect page (flags oracle_panel, credentials, bots, solana_pay).
// The Worker's /oracle, /credentials and /bots routes are mocked with the bodies the Worker sends.
// `UI_SHOTS=dir npx playwright test extras` saves screenshots of every state at 1440 and 400 px,
// light and dark (attach them to the PR; do not commit them).

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const shots = process.env.UI_SHOTS;
const now = Math.floor(Date.now() / 1000);

const feed = (over: Record<string, unknown>) => ({
  feed: 0,
  symbol: "SOL/USD",
  verdict: "fresh",
  price: "14832000000",
  confidence: "5900000",
  expo: -8,
  confidenceBps: 4,
  confidenceTooWide: false,
  publishTime: now - 40,
  ageSecs: 40,
  checkedAt: now - 60,
  gapSince: null,
  lastRead: "ok",
  ...over,
});
const oracle = (feeds: Record<string, unknown>[], overall = "fresh") => ({
  windowSecs: 180,
  maxConfidenceBps: 50,
  checkMaxAgeSecs: 900,
  feeds,
  overall,
  now,
});
const btc = feed({ feed: 1, symbol: "BTC/USD", price: "9876543210000", confidence: "30000000000", confidenceBps: 3 });

const items = (hidden = false) => ({
  walletHidden: hidden,
  dailyCap: 20,
  items: [
    {
      id: "vaults-10",
      name: "10 vaults",
      description: "Play 10 vaults.",
      tier: "bronze",
      kind: "achievement",
      earnedAt: now - 86_400,
      state: "minted",
      mint: "4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns",
    },
    {
      id: "win-streak-3",
      name: "3 good rounds in a row",
      description: "3 of 5 right, 3 rounds running.",
      tier: "silver",
      kind: "achievement",
      earnedAt: now - 3600,
      state: "unclaimed",
      mint: null,
    },
    {
      id: "perfect-1",
      name: "First perfect ticket",
      description: "All five calls right on one ticket.",
      tier: "gold",
      kind: "achievement",
      earnedAt: now - 600,
      state: "unclaimed",
      mint: null,
    },
  ],
});

const json = (r: Route, body: unknown, status = 200) => r.fulfill({ status, contentType: "application/json", json: body });

async function setup(page: Page, size: "desktop" | "phone" = "desktop") {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  if (size === "desktop") await page.setViewportSize({ width: 1440, height: 900 });
}

async function shoot(page: Page, name: string, both = true) {
  if (!shots) return;
  const w = page.viewportSize()?.width ?? 0;
  for (const scheme of both ? (["light", "dark"] as const) : (["light"] as const)) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.screenshot({ path: `${shots}/${name}-${w}-${scheme}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
}

async function clean(page: Page) {
  const width = page.viewportSize()?.width ?? 0;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

const on = (page: Page, route: RegExp, handler: (r: Route) => unknown) => page.route(route, handler);

test.describe("oracle panel", () => {
  test("shows both feeds, says what is wrong with a stale one, and is accessible", async ({ page }, info) => {
    await setup(page, info.project.name as "desktop" | "phone");
    await on(page, /\/api\/v1\/oracle\/status/, (r) =>
      json(r, oracle([feed({}), { ...btc, verdict: "stale", ageSecs: 1200, gapSince: now - 1200, lastRead: "error" }], "stale")),
    );
    await page.goto("/play/oracle?flags=oracle_panel");
    await expect(page.getByRole("heading", { level: 1, name: "Oracle prices" })).toBeVisible();
    await expect(page.getByText("148.32")).toBeVisible();
    await expect(page.getByText("98,765.43")).toBeVisible();
    await expect(page.getByText(/BTC\/USD price may be old/)).toBeVisible();
    await shoot(page, "oracle-content");
    await clean(page);
  });
  test("loading, then an error that says tickets are safe, then retry works", async ({ page }, info) => {
    await setup(page, info.project.name as "desktop" | "phone");
    let n = 0;
    await on(page, /\/api\/v1\/oracle\/status/, async (r) => {
      n++;
      if (n === 1) await new Promise((res) => setTimeout(res, 1500));
      return n <= 2 ? json(r, { error: { message: "boom" } }, 500) : json(r, oracle([feed({}), btc]));
    });
    await page.goto("/play/oracle?flags=oracle_panel");
    await expect(page.getByRole("group", { name: "Loading prices" }).or(page.getByLabel("Loading prices")).first()).toBeVisible();
    await shoot(page, "oracle-loading", false);
    await expect(page.getByText("Couldn't load the prices")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/tickets or play-USDC/)).toBeVisible();
    await shoot(page, "oracle-error", false);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("148.32")).toBeVisible({ timeout: 20_000 });
  });
  test("a server with the panel off shows an empty state, and the flag off goes home", async ({ page }, info) => {
    await setup(page, info.project.name as "desktop" | "phone");
    await on(page, /\/api\/v1\/oracle\/status/, (r) => json(r, { error: { message: "Route not found" } }, 404));
    await page.goto("/play/oracle?flags=oracle_panel");
    await expect(page.getByText("The oracle panel isn't on this server yet")).toBeVisible();
    await shoot(page, "oracle-empty", false);
    await page.goto("/play/oracle?flags=-oracle_panel");
    await expect(page).toHaveURL(/\/play\/?$/);
  });
});

test.describe("credentials", () => {
  test("lists badges, claims one after signing, and shows it on Solana", async ({ page }, info) => {
    await setup(page, info.project.name as "desktop" | "phone");
    let claimed = false;
    let claimBody: Record<string, unknown> | null = null;
    await on(page, /\/api\/v1\/credentials\//, (r) => {
      const u = new URL(r.request().url());
      if (u.pathname.endsWith("/mine")) {
        const b = items();
        if (claimed) b.items[1] = { ...b.items[1], state: "minted", mint: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU" } as never;
        return json(r, b);
      }
      if (u.pathname.endsWith("/message"))
        return json(r, { message: "Safecrack credential claim\nAchievement: win-streak-3", issuedAt: now, walletHidden: false });
      if (u.pathname.endsWith("/claim")) {
        claimBody = r.request().postDataJSON();
        claimed = true;
        return json(r, { state: "minted", mint: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", signature: "s", already: false });
      }
      return json(r, {}, 404);
    });
    await page.goto("/play/me/credentials?flags=credentials");
    await expect(page.getByRole("heading", { level: 1, name: "Credentials" })).toBeVisible();
    await expect(page.getByText("On Solana", { exact: true })).toHaveCount(1);
    await shoot(page, "credentials-content");
    await page.getByRole("button", { name: "Claim credential" }).first().click();
    await expect(page.getByRole("dialog")).toContainText("Anyone can see which wallet holds this badge");
    await shoot(page, "credentials-claim-sheet", false);
    await page.getByRole("button", { name: "Sign and claim" }).click();
    await expect(page.getByText("On Solana", { exact: true })).toHaveCount(2);
    expect(claimBody).toMatchObject({ achievement: "win-streak-3", confirmHidden: false });
    expect(String((claimBody as { signature?: string } | null)?.signature).length).toBeGreaterThanOrEqual(80);
    await clean(page);
  });
  test("a hidden wallet must tick the box before the claim button works", async ({ page }, info) => {
    await setup(page, info.project.name as "desktop" | "phone");
    await on(page, /\/api\/v1\/credentials\/mine/, (r) => json(r, items(true)));
    await page.goto("/play/me/credentials?flags=credentials");
    await expect(page.getByText(/Your wallet is hidden on Safecrack/).first()).toBeVisible();
    await shoot(page, "credentials-hidden-content", false);
    await page.getByRole("button", { name: "Claim credential" }).first().click();
    const go = page.getByRole("button", { name: "Sign and claim" });
    await expect(go).toBeDisabled();
    await page.getByLabel(/My wallet is hidden on Safecrack/).check();
    await expect(go).toBeEnabled();
    await shoot(page, "credentials-hidden-sheet", false);
  });
  test("keyboard only: open the sheet, tick the box, close with Escape, focus comes back", async ({ page }, info) => {
    await setup(page, info.project.name as "desktop" | "phone");
    await on(page, /\/api\/v1\/credentials\/mine/, (r) => json(r, items(true)));
    await page.goto("/play/me/credentials?flags=credentials");
    const open = page.getByRole("button", { name: "Claim credential" }).first();
    await open.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    const box = page.getByLabel(/My wallet is hidden on Safecrack/);
    await box.focus();
    await page.keyboard.press("Space");
    await expect(box).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(open).toBeFocused();
  });
  test("a failed claim says nothing was charged and keeps the sheet open", async ({ page }, info) => {
    await setup(page, info.project.name as "desktop" | "phone");
    await on(page, /\/api\/v1\/credentials\/mine/, (r) => json(r, items()));
    await on(page, /\/api\/v1\/credentials\/message/, (r) => json(r, { message: "m", issuedAt: now, walletHidden: false }));
    await on(page, /\/api\/v1\/credentials\/claim/, (r) => json(r, { error: { message: "paused" } }, 503));
    await page.goto("/play/me/credentials?flags=credentials");
    await page.getByRole("button", { name: "Claim credential" }).first().click();
    await page.getByRole("button", { name: "Sign and claim" }).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Nothing was charged");
    await shoot(page, "credentials-sheet-error", false);
    await expect(page.getByRole("dialog")).toBeVisible();
  });
  test("empty, signed out and error states", async ({ page }, info) => {
    await setup(page, info.project.name as "desktop" | "phone");
    await on(page, /\/api\/v1\/credentials\/mine/, (r) => json(r, { walletHidden: false, dailyCap: 20, items: [] }));
    await page.goto("/play/me/credentials?flags=credentials");
    await expect(page.getByText("No badges to keep yet")).toBeVisible();
    await shoot(page, "credentials-empty", false);
    await clean(page);
    await page.unroute(/\/api\/v1\/credentials\/mine/);
    await on(page, /\/api\/v1\/credentials\/mine/, (r) => json(r, { error: { message: "Sign in first" } }, 401));
    await page.reload();
    await expect(page.getByText("Sign in to see your credentials")).toBeVisible();
    await shoot(page, "credentials-signed-out", false);
    await page.unroute(/\/api\/v1\/credentials\/mine/);
    await on(page, /\/api\/v1\/credentials\/mine/, (r) => json(r, { error: { message: "x" } }, 500));
    await page.reload();
    await expect(page.getByText("Couldn't load your credentials")).toBeVisible();
    await shoot(page, "credentials-error", false);
  });
});

test.describe("connect", () => {
  test("shows the phone QR and the bots, and the QR has a text name", async ({ page }, info) => {
    await setup(page, info.project.name as "desktop" | "phone");
    await on(page, /\/api\/v1\/bots\/status/, (r) =>
      json(r, {
        discord: { interactions: true, channelWebhooks: true },
        telegram: { webhook: true, posts: true, username: "safecrack_bot" },
      }),
    );
    await page.goto("/play/connect?flags=bots,solana_pay");
    await expect(page.getByRole("heading", { level: 1, name: "Connect" })).toBeVisible();
    await expect(page.getByRole("img", { name: "QR code that opens Safecrack" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open bot" })).toHaveAttribute("href", "https://t.me/safecrack_bot");
    await expect(page.getByText("Connected")).toHaveCount(1);
    await shoot(page, "connect-content");
    await clean(page);
  });
  test("no bot connected: share links only; server without bots: empty state", async ({ page }, info) => {
    await setup(page, info.project.name as "desktop" | "phone");
    await on(page, /\/api\/v1\/bots\/status/, (r) =>
      json(r, { discord: { interactions: false, channelWebhooks: true }, telegram: { webhook: false, posts: false, username: null } }),
    );
    await page.goto("/play/connect?flags=bots");
    await expect(page.getByText(/share links only for now/)).toBeVisible();
    await shoot(page, "connect-bots-none", false);
    await page.unroute(/\/api\/v1\/bots\/status/);
    await on(page, /\/api\/v1\/bots\/status/, (r) => json(r, { error: { message: "Route not found" } }, 404));
    await page.reload();
    await expect(page.getByText("Bots aren't on this server yet")).toBeVisible();
    await shoot(page, "connect-bots-empty", false);
    await page.unroute(/\/api\/v1\/bots\/status/);
    await on(page, /\/api\/v1\/bots\/status/, (r) => json(r, { error: { message: "x" } }, 500));
    await page.reload();
    await expect(page.getByText("Couldn't check the bots")).toBeVisible();
    await shoot(page, "connect-bots-error", false);
  });
  test("with both flags off it goes home", async ({ page }, info) => {
    await setup(page, info.project.name as "desktop" | "phone");
    await page.goto("/play/connect");
    await expect(page).toHaveURL(/\/play\/?$/);
  });
});
