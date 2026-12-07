// Profiles: sign in, claim a handle, see the public page at phone and desktop width, the flag-off
// placeholder, a missing player, and a handle the server refuses. The Worker's auth and profile
// routes are answered in the browser, like the round server (mock-api.ts).

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const API = "http://localhost:8787/api/v1/game";

interface Stored {
  handle: string | null;
  displayName: string | null;
  bio: string | null;
  avatar: string;
}

const sections = { level: null, achievements: [], tournaments: [], competitions: [], communities: [], challenges: [] };
const headline = {
  vaults: 6,
  tickets: 6,
  correct: 21,
  calls: 30,
  accuracy: 70,
  sol: 67,
  btc: 73,
  currentStreak: 2,
  bestStreak: 3,
  bestRound: { round: "r", score: 5, payout: "20000000", lockTs: 1 },
  favouriteMode: null,
};

/** Auth and profile routes for one browser. `taken` handles answer 409 like the Worker. */
async function mockAccount(page: Page, opts: { taken?: string[] } = {}) {
  let wallet: string | null = null;
  let signedIn = false;
  const me: Stored = { handle: null, displayName: null, bio: null, avatar: "ring-0" };
  const view = (isOwner: boolean) => ({
    profile: {
      ...me,
      wallet,
      walletHidden: false,
      createdAt: 1_796_000_000,
      isOwner,
      headline,
      ...(isOwner
        ? { settings: { walletVisibility: "public", profileVisibility: "public", hideFromBoards: false, handleChangeableAt: null } }
        : {}),
    },
    sections,
  });
  const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

  await page.route(/\/api\/v1\/(auth|me|profiles)/, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/v1", "");
    if (path === "/auth/nonce") {
      wallet = (req.postDataJSON() as { address: string }).address;
      return route.fulfill(json({ nonce: "n", message: "Sign in to Safecrack", input: {} }));
    }
    if (path === "/auth/verify") {
      signedIn = true;
      return route.fulfill(json({ ok: true }));
    }
    if (path === "/auth/logout") {
      signedIn = false;
      return route.fulfill(json({ ok: true }));
    }
    if (path === "/me")
      return route.fulfill(signedIn ? json({ wallet }) : json({ error: { code: "unauthorized", message: "Sign in" } }, 401));
    if (path === "/profiles/me" && req.method() === "PUT") {
      if (!signedIn) return route.fulfill(json({ error: { code: "unauthorized", message: "Sign in" } }, 401));
      const body = req.postDataJSON() as Partial<Stored>;
      if (body.handle && opts.taken?.includes(body.handle))
        return route.fulfill(json({ error: { code: "conflict", message: "That handle is taken", details: { problem: "taken" } } }, 409));
      Object.assign(me, body);
      return route.fulfill(json(view(true)));
    }
    if (path === "/profiles/me")
      return route.fulfill(signedIn ? json(view(true)) : json({ error: { code: "unauthorized", message: "Sign in" } }, 401));
    if (path === `/profiles/${me.handle}`) return route.fulfill(json(view(signedIn)));
    if (path.endsWith("/stats/series"))
      return route.fulfill(
        json({
          points: [
            { t: "2026-11-23", value: 60, correct: 12, calls: 20 },
            { t: "2026-11-30", value: 70, correct: 7, calls: 10 },
          ],
        }),
      );
    if (path.endsWith("/history"))
      return route.fulfill(
        json({
          items: [
            {
              round: "r1",
              roundId: "1234",
              lockTs: 1,
              entryAt: 1,
              picks: 21,
              state: "settled",
              resultMask: 21,
              score: 5,
              results: [true, true, true, true, true],
              outcome: "won",
              payout: "20000000",
              ticket: "t",
              entrySig: "sig",
              claimSig: null,
            },
          ],
          nextCursor: null,
        }),
      );
    return route.fulfill(json({ error: { code: "not_found", message: "Profile not found" } }, 404));
  });
}

async function setup(page: Page) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
}

async function axe(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

const flagsOn = `?api=${encodeURIComponent(API)}&flags=profiles,sign-in`;

test("sign in, claim a handle, see the public profile", async ({ page }) => {
  await setup(page);
  await mockAccount(page);
  await page.goto(`/play/you${flagsOn}`);

  await page.getByRole("button", { name: /Sign in with/ }).click();
  await expect(page.getByText("Signed in as")).toBeVisible();
  await page.getByRole("button", { name: "Claim a handle" }).click();

  const sheet = page.getByRole("dialog", { name: "Your profile" });
  await sheet.getByLabel("Handle").fill("admin");
  await expect(sheet.getByText("That name is reserved")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Save profile" })).toBeDisabled();
  await sheet.getByLabel("Handle").fill("vault_cracker");
  await sheet.getByLabel("Display name").fill("Vault Cracker");
  await sheet.getByLabel("Bio").fill("Five for five, one day.");
  await sheet.getByRole("radio", { name: "Ring 4" }).check({ force: true });
  await sheet.getByRole("button", { name: "Save profile" }).click();
  await expect(sheet).toBeHidden();

  await page.getByRole("link", { name: "View profile" }).click();
  await expect(page).toHaveURL(/\/play\/u\/vault_cracker/);
  await expect(page.getByRole("heading", { name: "Vault Cracker" })).toBeVisible();
  await expect(page.getByText("Five for five, one day.")).toBeVisible();
  await expect(page.getByRole("definition").filter({ hasText: "70%" })).toBeVisible();
  await expect(page.getByRole("link", { name: "#1234" })).toBeVisible();
  await expect(page.getByText("Every ticket is public on Solana")).toBeVisible();
  // No horizontal scroll at phone or desktop width.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await axe(page);
});

test("a taken handle shows the server's answer in the sheet", async ({ page }) => {
  await setup(page);
  await mockAccount(page, { taken: ["popular"] });
  await page.goto(`/play/you${flagsOn}`);
  await page.getByRole("button", { name: /Sign in with/ }).click();
  await page.getByRole("button", { name: "Claim a handle" }).click();
  const sheet = page.getByRole("dialog", { name: "Your profile" });
  await sheet.getByLabel("Handle").fill("popular");
  await sheet.getByRole("button", { name: "Save profile" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("That handle is taken");
  await expect(sheet).toBeVisible();
});

test("with the flag off the player route is the placeholder", async ({ page }) => {
  await setup(page);
  await mockAccount(page);
  await page.goto(`/play/u/someone?api=${encodeURIComponent(API)}&flags=-profiles`);
  await expect(page.getByRole("heading", { name: "Player · someone" })).toBeVisible();
  await expect(page.getByText("Player profiles is coming soon.")).toBeVisible();
  await page.goto("/play/me/stats");
  await expect(page.getByRole("heading", { name: "Your stats" })).toBeVisible();
  await expect(page.getByText("coming soon")).toBeVisible();
});

test("a player who doesn't exist (or is private) reads the same", async ({ page }) => {
  await setup(page);
  await mockAccount(page);
  await page.goto(`/play/u/nobody_here${flagsOn}`);
  await expect(page.getByRole("heading", { name: "No player here" })).toBeVisible();
  await axe(page);
});

test("your stats ask you to sign in first", async ({ page }) => {
  await setup(page);
  await mockAccount(page);
  await page.goto(`/play/me/stats${flagsOn}`);
  await expect(page.getByText("Sign in on the")).toBeVisible();
});
