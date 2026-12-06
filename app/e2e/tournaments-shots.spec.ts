// The tournament screens at 1440 and 400 px with the API mocked (e2e/tournaments-mock.ts): every
// screen and state is opened, checked (no sideways scroll, 44 px tap targets, key words) and
// photographed. Pictures go to $SHOTS_DIR (default test-results/tournament-shots), never into git.
//   cd app && npm run build && npx playwright test e2e/tournaments-shots.spec.ts --project=desktop

import { expect as baseExpect, type Locator, type Page, test } from "@playwright/test";
import { FAILING, LIVE, OPEN, PAID, POINTS_ONLY, PASSING, SCORING, TournamentMock } from "./tournaments-mock";

// The machine is shared and often busy: wait longer than the default before calling a screen broken.
const expect = baseExpect.configure({ timeout: 20_000 });
const OUT = process.env.SHOTS_DIR ?? "test-results/tournament-shots";
const SIZES = [
  { w: 1440, h: 900 },
  { w: 400, h: 800 },
];

async function open(page: Page, mock: TournamentMock, path: string, flags = "tournaments") {
  await mock.attach(page);
  await page.goto(`/play${path}?flags=${flags}`);
}

/** Nothing scrolls sideways, and the named buttons are at least 44 px tall. */
async function check(page: Page, ...buttons: Locator[]) {
  const sideways = await page.evaluate(() => {
    const el = document.scrollingElement;
    return el ? el.scrollWidth - el.clientWidth : 0;
  });
  expect(sideways, "horizontal scroll").toBeLessThanOrEqual(0);
  for (const b of buttons) {
    const box = await b.first().boundingBox();
    expect(box?.height ?? 0, "tap target height").toBeGreaterThanOrEqual(43.5);
  }
}

async function shot(page: Page, name: string, w: number, fullPage = true) {
  await page.evaluate(() => document.fonts?.ready);
  await page.screenshot({ path: `${OUT}/${name}-${w}.png`, fullPage });
}

for (const { w, h } of SIZES) {
  test.describe(`${w} px`, () => {
    test.use({ viewport: { width: w, height: h } });
    test.beforeEach(({ browserName: _b }, info) => {
      test.skip(info.project.name !== "desktop", "this spec sets its own viewports");
      test.setTimeout(120_000);
    });

    test("list: loaded, tabs and my tournaments", async ({ page }) => {
      await open(page, new TournamentMock(), "/t");
      await expect(page.getByRole("heading", { name: "Tournaments", level: 2 })).toBeVisible();
      await expect(page.getByRole("link", { name: "Daily 2026-12-06" }).first()).toBeVisible();
      await expect(page.getByText(/Ends in \d+h/)).toBeVisible();
      await expect(page.getByRole("heading", { name: "My tournaments" })).toBeVisible();
      await check(page, page.getByRole("radio", { name: /Live/ }));
      await shot(page, "list-live", w);
      await page.getByRole("radio", { name: /Upcoming/ }).click({ force: true });
      await expect(page.getByText("Points only").first()).toBeVisible();
      await expect(page.getByText(/Starts in/).first()).toBeVisible();
      await check(page);
      await shot(page, "list-upcoming", w);
      await page.getByRole("radio", { name: /Past/ }).click({ force: true });
      await expect(page.getByRole("link", { name: "Monthly championship 2026-11" }).first()).toBeVisible();
      await check(page);
      await shot(page, "list-past", w);
    });

    test("list: signed out has no my tournaments", async ({ page }) => {
      await open(page, new TournamentMock({ signedIn: false }), "/t");
      await expect(page.getByRole("link", { name: "Daily 2026-12-06" }).first()).toBeVisible();
      await expect(page.getByRole("heading", { name: "My tournaments" })).toHaveCount(0);
      await check(page);
    });

    test("list: empty, error, flag off, Worker off", async ({ page }) => {
      const mock = new TournamentMock({ list: "empty" });
      await open(page, mock, "/t");
      await expect(page.getByText("No tournament is running right now.")).toBeVisible();
      await check(page);
      await shot(page, "list-empty", w);

      mock.s.list = "error";
      await page.reload();
      await expect(page.locator(".note.bad")).toContainText("The tournament service is down");
      await check(page);
      await shot(page, "list-error", w);

      await page.goto("/play/t?flags=-tournaments");
      await expect(page.getByText("Tournaments is coming soon.")).toBeVisible();
      await shot(page, "list-flag-off", w);

      mock.s.list = "off";
      await page.goto("/play/t?flags=tournaments");
      await expect(page.getByText("Tournaments is coming soon.")).toBeVisible();
      await shot(page, "list-worker-off", w);
    });

    test("detail: open, entry checks failing, then the register sheet", async ({ page }) => {
      const mock = new TournamentMock({ checks: FAILING });
      await open(page, mock, `/t/${OPEN.id}`);
      await expect(page.getByRole("heading", { name: OPEN.title })).toBeVisible();
      await expect(page.getByText("You need level 3").first()).toBeVisible();
      await expect(page.getByText(/Starts in \d+h/)).toBeVisible();
      await expect(page.getByText("A ticket you tailed scores nothing. Only your own calls count.")).toBeVisible();
      const register = page.getByRole("button", { name: "Register" });
      await check(page, register);
      await shot(page, "detail-open-failing", w);
      await register.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("You need 6 more tickets")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Join tournament" })).toBeDisabled();
      await check(page, dialog.getByRole("button", { name: "Close" }));
      await shot(page, "register-sheet-failing", w, false);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    });

    test("detail: register, then you're in", async ({ page }) => {
      const mock = new TournamentMock({ checks: PASSING });
      await open(page, mock, `/t/${OPEN.id}`);
      await page.getByRole("button", { name: "Register" }).click();
      const join = page.getByRole("dialog").getByRole("button", { name: "Join tournament" });
      await expect(join).toBeEnabled();
      await expect(page.getByRole("dialog").getByText(/payout is public on chain/)).toBeVisible();
      await check(page, join);
      await shot(page, "register-sheet", w, false);
      await join.click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.locator(".chip", { hasText: "You're in" })).toBeVisible();
      await expect(page.getByText(/You're in Weekly/)).toBeVisible();
      expect(mock.calls).toContain(`POST /tournaments/${OPEN.id}/register`);
      await check(page);
      await shot(page, "detail-open-registered", w);
    });

    test("detail: signed out, points only, full tournament", async ({ page }) => {
      const mock = new TournamentMock({ signedIn: false, checks: [{ rule: "signin", ok: false, text: "Sign in with your wallet" }] });
      await open(page, mock, `/t/${OPEN.id}`);
      await expect(page.getByText("Sign in with your wallet").first()).toBeVisible();
      await check(page);
      await shot(page, "detail-open-signed-out", w);
      await page.goto(`/play/t/${POINTS_ONLY.id}?flags=tournaments`);
      await expect(page.getByText("Points only, no cash prize")).toBeVisible();
      await expect(page.getByRole("link", { name: "Prizes", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Report" })).toBeVisible();
      await check(page);
      await shot(page, "detail-points-only", w);
    });

    test("detail: live with standings preview, friends and how you scored", async ({ page }) => {
      const mock = new TournamentMock({ registered: true });
      await open(page, mock, `/t/${LIVE.id}`);
      await expect(page.getByText(/Ends in/)).toBeVisible();
      await expect(page.getByText("Vault 4 of the day is a big mover. Good luck.")).toBeVisible();
      await expect(page.getByText("2 players you follow are in this tournament.")).toBeVisible();
      await expect(page.getByRole("heading", { name: "How you scored" })).toBeVisible();
      await expect(page.getByText("Hidden player")).toBeVisible();
      await expect(page.getByRole("link", { name: "Tournament chat" })).toHaveAttribute("href", /\/chat\/tournament%3Adaily-2026-12-06$/);
      await check(page);
      await shot(page, "detail-live", w);
    });

    test("detail: over (scoring and paid), and a missing tournament", async ({ page }) => {
      const mock = new TournamentMock({ registered: true });
      await open(page, mock, `/t/${SCORING.id}`);
      await expect(page.getByText(/Ended .* ago/)).toBeVisible();
      await expect(page.getByText("Final points and prizes are being worked out")).toBeVisible();
      await expect(page.getByRole("button", { name: "Register" })).toHaveCount(0);
      await check(page);
      await shot(page, "detail-scoring", w);
      await page.goto(`/play/t/${PAID.id}?flags=tournaments`);
      await expect(page.locator(".chip", { hasText: "Paid" })).toBeVisible();
      await check(page);
      await shot(page, "detail-paid", w);
      await page.goto("/play/t/nope?flags=tournaments");
      await expect(page.getByText("We can't find that tournament.")).toBeVisible();
      await check(page);
      await shot(page, "detail-not-found", w);
    });

    test("standings: loaded, your row, unranked dimmed, empty, error", async ({ page }) => {
      const mock = new TournamentMock({ registered: true });
      await open(page, mock, `/t/${LIVE.id}/standings`);
      await expect(page.getByRole("heading", { name: "Standings" })).toBeVisible();
      await expect(page.locator("tr.is-me")).toHaveCount(1);
      await expect(page.locator("tr.is-me")).toContainText("You");
      await expect(page.getByText("Friend").first()).toBeVisible();
      await expect(page.getByRole("heading", { name: "Not ranked yet" })).toBeVisible();
      await expect(page.locator(".tn-dim tbody tr")).toHaveCount(2);
      await check(page);
      await shot(page, "standings-loaded", w);

      mock.s.standings = "empty";
      await page.reload();
      await expect(page.getByText("Nobody is on the table yet.")).toBeVisible();
      await check(page);
      await shot(page, "standings-empty", w);

      mock.s.standings = "error";
      await page.reload();
      await expect(page.locator(".note.bad")).toContainText("Standings are rebuilding");
      await check(page);
      await shot(page, "standings-error", w);
    });

    test("standings: your row pinned, load more", async ({ page }) => {
      const mock = new TournamentMock({ registered: true, standings: "pinned" });
      await open(page, mock, `/t/${LIVE.id}/standings`);
      const pinned = page.getByRole("region", { name: "Your row" });
      await expect(pinned).toContainText("#87");
      await expect(pinned).toContainText("14 points");
      const more = page.getByRole("button", { name: "Load more" });
      await check(page, more);
      await shot(page, "standings-pinned", w);
      await more.click();
      await expect(more).toHaveCount(0);
      expect(mock.calls.some((c) => c.includes("cursor=page-2"))).toBe(true);
      await check(page);
    });

    test("prizes: not posted yet", async ({ page }) => {
      await open(page, new TournamentMock({ prizes: "none" }), `/t/${SCORING.id}/prizes`);
      await expect(page.getByText("Prizes are not posted yet.")).toBeVisible();
      await expect(page.getByRole("heading", { name: "What the pot pays" })).toBeVisible();
      await check(page);
      await shot(page, "prizes-not-posted", w);
    });

    test("prizes: posted, claim, then claimed", async ({ page }) => {
      const mock = new TournamentMock({ registered: true });
      await open(page, mock, `/t/${PAID.id}/prizes`);
      await expect(page.getByText("Root matches the chain")).toBeVisible();
      await expect(page.getByText(/days? left|\d+d \d+h left/)).toBeVisible();
      const claim = page.getByRole("button", { name: "Claim prize" });
      await expect(claim).toBeEnabled();
      await check(page, claim);
      await shot(page, "prizes-posted", w);
      await claim.click();
      await expect(page.getByText(/Prize claimed\. Transaction/)).toBeVisible();
      await expect(page.getByRole("button", { name: "Claimed" })).toBeDisabled();
      expect(mock.calls).toContain(`POST /tournaments/${PAID.id}/claim`);
      await check(page);
      await shot(page, "prizes-claimed", w);
    });

    test("prizes: verify my row (match, then mismatch), signed out, error", async ({ page }) => {
      const mock = new TournamentMock({ registered: true });
      await open(page, mock, `/t/${PAID.id}/prizes`);
      const verify = page.getByRole("button", { name: "Verify my row" });
      await check(page, verify);
      await verify.click();
      await expect(page.getByText("It matches.")).toBeVisible();
      await check(page);
      await shot(page, "prizes-verify-match", w);

      mock.s.rowPoints = 17;
      await page.reload();
      await page.getByRole("button", { name: "Verify my row" }).click();
      await expect(page.getByText("It does not match.")).toBeVisible();
      await shot(page, "prizes-verify-mismatch", w);

      mock.s.signedIn = false;
      await page.reload();
      await expect(page.getByText("Sign in to see whether you won a prize.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Claim prize" })).toHaveCount(0);
      await check(page);
      await shot(page, "prizes-signed-out", w);

      mock.s.prizes = "error";
      await page.reload();
      await expect(page.locator(".note.bad")).toContainText("Prizes can't load");
      await check(page);
      await shot(page, "prizes-error", w);
    });
  });
}
