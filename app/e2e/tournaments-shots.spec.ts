// The tournament screens at 1440 and 400 px, light and dark, with the API mocked
// (e2e/tournaments-mock.ts): every screen and state is opened, checked (no sideways scroll, 44 px
// tap targets, axe, key words) and photographed. Pictures go to $SHOTS_DIR (default
// test-results/tournament-shots), never into git.
//   cd app && npm run build && npx playwright test e2e/tournaments-shots.spec.ts --project=desktop

import AxeBuilder from "@axe-core/playwright";
import { expect as baseExpect, type Locator, type Page, test } from "@playwright/test";
import { FAILING, LIVE, OPEN, PAID, POINTS_ONLY, PASSING, SCORING, TournamentMock } from "./tournaments-mock";

// The machine is shared and often busy: wait longer than the default before calling a screen broken.
const expect = baseExpect.configure({ timeout: 20_000 });
const OUT = process.env.SHOTS_DIR ?? "test-results/tournament-shots";
const SIZES = [
  { w: 1440, h: 900 },
  { w: 400, h: 800 },
];
const SCHEMES = ["light", "dark"] as const;

async function open(page: Page, mock: TournamentMock, path: string, scheme: (typeof SCHEMES)[number], flags = "tournaments") {
  await mock.attach(page);
  await page.emulateMedia({ colorScheme: scheme });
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

/** No accessibility violations on the screen as it stands (the sheet fades in: reduced motion is on). */
async function axe(page: Page, include?: string) {
  const run = new AxeBuilder({ page });
  const r = await (include ? run.include(include) : run).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
}

for (const scheme of SCHEMES) {
  for (const { w, h } of SIZES) {
    test.describe(`${w} px ${scheme}`, () => {
      test.use({ viewport: { width: w, height: h } });
      test.beforeEach(({ browserName: _b }, info) => {
        test.skip(info.project.name !== "desktop", "this spec sets its own viewports");
        test.setTimeout(120_000);
      });
      const shot = async (page: Page, name: string, fullPage = true) => {
        await page.evaluate(() => document.fonts?.ready);
        await page.screenshot({ path: `${OUT}/${name}-${w}-${scheme}.png`, fullPage });
      };

      test("list: loaded, tabs and my tournaments", async ({ page }) => {
        await open(page, new TournamentMock(), "/t", scheme);
        await expect(page.getByRole("heading", { name: "Tournaments", level: 1 })).toBeVisible();
        await expect(page.getByRole("link", { name: /Daily 2026-12-06/ }).first()).toBeVisible();
        await expect(page.getByText(/Ends in \d+h/)).toBeVisible();
        await expect(page.getByRole("heading", { name: "My tournaments", level: 2 })).toBeVisible();
        // (Tabs are 38 px with a mouse and 44 px with a touch screen, by the shared part.)
        await check(page);
        await axe(page);
        await shot(page, "list-live");
        await page.getByRole("tab", { name: /Upcoming/ }).click();
        await expect(page.getByText("Points only").first()).toBeVisible();
        await expect(page.getByText(/Starts in/).first()).toBeVisible();
        await check(page);
        await shot(page, "list-upcoming");
        await page.getByRole("tab", { name: /Past/ }).click();
        await expect(page.getByRole("link", { name: /Monthly championship 2026-11/ }).first()).toBeVisible();
        // Paid is reachable: the finished tournament that paid out wears the Paid badge.
        await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();
        await check(page);
        await shot(page, "list-past");
      });

      test("list: signed out has no my tournaments", async ({ page }) => {
        await open(page, new TournamentMock({ signedIn: false }), "/t", scheme);
        await expect(page.getByRole("link", { name: /Daily 2026-12-06/ }).first()).toBeVisible();
        await expect(page.getByRole("heading", { name: "My tournaments" })).toHaveCount(0);
        await check(page);
      });

      test("list: loading, empty, error, flag off, Worker off", async ({ page }) => {
        const mock = new TournamentMock({ delay: 4000 });
        await open(page, mock, "/t", scheme);
        await expect(page.getByRole("status", { name: "Loading tournaments" })).toBeVisible();
        await check(page);
        await shot(page, "list-loading");

        mock.s.delay = 0;
        mock.s.list = "empty";
        await page.reload();
        await expect(page.getByText("No tournament is running right now.")).toBeVisible();
        await check(page);
        await axe(page);
        await shot(page, "list-empty");

        mock.s.list = "error";
        await page.reload();
        await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toContainText("Couldn't load tournaments");
        await check(page);
        await shot(page, "list-error");

        await page.goto("/play/t?flags=-tournaments");
        await expect(page.getByText("Tournaments is coming soon.")).toBeVisible();
        await shot(page, "list-flag-off");

        mock.s.list = "off";
        await page.goto("/play/t?flags=tournaments");
        await expect(page.getByText("Tournaments is coming soon.")).toBeVisible();
        await shot(page, "list-worker-off");
      });

      test("detail: open, entry checks failing, then the register sheet", async ({ page }) => {
        const mock = new TournamentMock({ checks: FAILING });
        await open(page, mock, `/t/${OPEN.id}`, scheme);
        await expect(page.getByRole("heading", { name: OPEN.title, level: 1 })).toBeVisible();
        await expect(page.getByText("You need level 3").first()).toBeVisible();
        await expect(page.getByText(/Starts in \d+h/)).toBeVisible();
        await expect(page.getByText("A ticket you tailed scores nothing. Only your own calls count.")).toBeVisible();
        const register = page.getByRole("button", { name: "Register" });
        await check(page, register);
        await axe(page);
        await shot(page, "detail-open-failing");
        await register.click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText("You need 6 more tickets")).toBeVisible();
        await expect(dialog.getByRole("button", { name: "Join tournament" })).toBeDisabled();
        await check(page, dialog.getByRole("button", { name: "Close", exact: true }).last());
        await axe(page, "[role=dialog]");
        await shot(page, "register-sheet-failing", false);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
      });

      test("detail: register (with a full-vault error), then you're in", async ({ page }) => {
        const mock = new TournamentMock({ checks: PASSING });
        await open(page, mock, `/t/${OPEN.id}`, scheme);
        await page.getByRole("button", { name: "Register" }).click();
        const join = page.getByRole("dialog").getByRole("button", { name: "Join tournament" });
        await expect(join).toBeEnabled();
        await expect(page.getByRole("dialog").getByText(/payout is public on chain/)).toBeVisible();
        await check(page, join);
        await shot(page, "register-sheet", false);
        await join.click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(page.getByText("You're in", { exact: true })).toBeVisible();
        await expect(page.getByText(/You're in Weekly/)).toBeVisible();
        expect(mock.calls).toContain(`POST /tournaments/${OPEN.id}/register`);
        await check(page);
        await shot(page, "detail-open-registered");
      });

      test("detail: a rejected sign-up shows the error inside the sheet", async ({ page }) => {
        const mock = new TournamentMock({ checks: PASSING });
        await open(page, mock, `/t/${OPEN.id}`, scheme);
        await page.getByRole("button", { name: "Register" }).click();
        // The rules changed between the page and the tap: the Worker answers 403 with the failing checks.
        mock.s.checks = FAILING;
        await page.getByRole("dialog").getByRole("button", { name: "Join tournament" }).click();
        await expect(page.getByRole("dialog").getByRole("alert")).toContainText("You can't join yet");
        await expect(page.getByRole("dialog").getByText("You need 6 more tickets")).toBeVisible();
        await shot(page, "register-sheet-error", false);
      });

      test("detail: signed out, points only", async ({ page }) => {
        const mock = new TournamentMock({ signedIn: false, checks: [{ rule: "signin", ok: false, text: "Sign in with your wallet" }] });
        await open(page, mock, `/t/${OPEN.id}`, scheme);
        await expect(page.getByText("Sign in with your wallet").first()).toBeVisible();
        await check(page);
        await shot(page, "detail-open-signed-out");
        await page.goto(`/play/t/${POINTS_ONLY.id}?flags=tournaments`);
        await expect(page.getByText("No cash prize")).toBeVisible();
        await expect(page.getByRole("link", { name: "Prizes", exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Report" })).toBeVisible();
        await check(page);
        await shot(page, "detail-points-only");
      });

      test("detail: live with standings preview, friends and how you scored", async ({ page }) => {
        const mock = new TournamentMock({ registered: true });
        await open(page, mock, `/t/${LIVE.id}`, scheme);
        await expect(page.getByText(/Ends in/)).toBeVisible();
        await expect(page.getByText("Vault 4 of the day is a big mover. Good luck.")).toBeVisible();
        await expect(page.getByText("2 players you follow are in this tournament.")).toBeVisible();
        await expect(page.getByRole("heading", { name: "How you scored" })).toBeVisible();
        // The Worker's /me answers `history`; the screen reads it as the vaults you scored in.
        await expect(page.getByText("4 of 5 right")).toBeVisible();
        await expect(page.getByText("Hidden player")).toBeVisible();
        await expect(page.getByRole("link", { name: "Tournament chat" })).toHaveAttribute("href", /\/chat\/tournament%3Adaily-2026-12-06$/);
        await check(page);
        await axe(page);
        await shot(page, "detail-live");
      });

      test("detail: loading, over (scoring and paid), error and a missing tournament", async ({ page }) => {
        const mock = new TournamentMock({ registered: true, delay: 4000 });
        await open(page, mock, `/t/${SCORING.id}`, scheme);
        await expect(page.getByRole("status", { name: "Loading" }).first()).toBeVisible();
        await shot(page, "detail-loading");
        mock.s.delay = 0;
        await page.reload();
        await expect(page.getByText(/Ended .* ago/)).toBeVisible();
        await expect(page.getByText("Final points and prizes are being worked out")).toBeVisible();
        await expect(page.getByRole("button", { name: "Register" })).toHaveCount(0);
        await check(page);
        await shot(page, "detail-scoring");
        await page.goto(`/play/t/${PAID.id}?flags=tournaments`);
        await expect(page.getByText("Paid", { exact: true })).toBeVisible();
        await check(page);
        await axe(page);
        await shot(page, "detail-paid");
        await page.goto("/play/t/nope?flags=tournaments");
        await expect(page.getByText("We can't find that tournament")).toBeVisible();
        await check(page);
        await shot(page, "detail-not-found");
      });

      test("standings: loaded, your row, unranked below, loading, empty, error", async ({ page }) => {
        const mock = new TournamentMock({ registered: true });
        await open(page, mock, `/t/${LIVE.id}/standings`, scheme);
        await expect(page.getByRole("heading", { name: "Standings", level: 1 })).toBeVisible();
        await expect(page.locator(".ui-badge", { hasText: /^You$/ })).toHaveCount(1);
        await expect(page.getByText("Friend").first()).toBeVisible();
        await expect(page.getByRole("heading", { name: "Not ranked yet" })).toBeVisible();
        await expect(page.getByRole("list", { name: "Players who are not ranked yet" }).getByRole("listitem")).toHaveCount(2);
        await check(page);
        await axe(page);
        await shot(page, "standings-loaded");

        mock.s.delay = 4000;
        await page.reload();
        await expect(page.getByRole("status", { name: "Loading" })).toBeVisible();
        await shot(page, "standings-loading");

        mock.s.delay = 0;
        mock.s.standings = "empty";
        await page.reload();
        await expect(page.getByText("Nobody is on the table yet")).toBeVisible();
        await check(page);
        await shot(page, "standings-empty");

        mock.s.standings = "error";
        await page.reload();
        await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toContainText("Couldn't load the standings");
        await check(page);
        await shot(page, "standings-error");
      });

      test("standings: your row pinned, load more", async ({ page }) => {
        const mock = new TournamentMock({ registered: true, standings: "pinned" });
        await open(page, mock, `/t/${LIVE.id}/standings`, scheme);
        const pinned = page.locator(".ui-card", { has: page.getByRole("heading", { name: "Your row" }) });
        await expect(pinned).toContainText("#87");
        await expect(pinned).toContainText("14 points");
        const more = page.getByRole("button", { name: "Load more" });
        await check(page, more);
        await shot(page, "standings-pinned");
        await more.click();
        await expect(more).toHaveCount(0);
        expect(mock.calls.some((c) => c.includes("cursor=page-2"))).toBe(true);
        await check(page);
      });

      test("prizes: not posted yet", async ({ page }) => {
        await open(page, new TournamentMock({ prizes: "none" }), `/t/${SCORING.id}/prizes`, scheme);
        await expect(page.getByText("Prizes are not posted yet")).toBeVisible();
        await expect(page.getByRole("heading", { name: "What the pot pays" })).toBeVisible();
        await check(page);
        await shot(page, "prizes-not-posted");
      });

      test("prizes: posted (paid), claim while automatic claiming is off", async ({ page }) => {
        // The real Worker answers 503 upstream_unavailable with the proof until the relayer exists.
        const mock = new TournamentMock({ registered: true, claim: "off" });
        await open(page, mock, `/t/${PAID.id}/prizes`, scheme);
        await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();
        await expect(page.getByText("Root matches the chain")).toBeVisible();
        // A hidden player's row never shows a name or an amount (the Worker sends null, not "0").
        await expect(page.getByText("Amount hidden")).toHaveCount(1);
        await expect(page.getByText(/days? left|\d+d \d+h left/)).toBeVisible();
        const claim = page.getByRole("button", { name: "Claim prize" });
        await expect(claim).toBeEnabled();
        await check(page, claim);
        await axe(page);
        await shot(page, "prizes-posted");
        await claim.click();
        await expect(page.getByText("Automatic claiming isn't on yet")).toBeVisible();
        await expect(page.getByText("Ops will send your claim for you")).toBeVisible();
        await expect(page.getByText("Proof step 1")).toBeVisible();
        await expect(claim).toBeDisabled();
        expect(mock.calls).toContain(`POST /tournaments/${PAID.id}/claim`);
        await check(page);
        await shot(page, "prizes-claim-off");
      });

      test("prizes: posted, claim works, then claimed", async ({ page }) => {
        const mock = new TournamentMock({ registered: true, claim: "ok" });
        await open(page, mock, `/t/${PAID.id}/prizes`, scheme);
        await page.getByRole("button", { name: "Claim prize" }).click();
        await expect(page.getByText(/Prize claimed\. Transaction/)).toBeVisible();
        await expect(page.getByRole("button", { name: "Claim prize" })).toHaveCount(0);
        await check(page);
        await shot(page, "prizes-claimed");
      });

      test("prizes: verify my row (match, then mismatch), signed out, error", async ({ page }) => {
        const mock = new TournamentMock({ registered: true });
        await open(page, mock, `/t/${PAID.id}/prizes`, scheme);
        const verify = page.getByRole("button", { name: "Verify my row" });
        await check(page, verify);
        await verify.click();
        await expect(page.getByText("It matches.")).toBeVisible();
        await check(page);
        await shot(page, "prizes-verify-match");

        mock.s.rowPoints = 17;
        await page.reload();
        await page.getByRole("button", { name: "Verify my row" }).click();
        await expect(page.getByText("It does not match.")).toBeVisible();
        await shot(page, "prizes-verify-mismatch");

        mock.s.signedIn = false;
        await page.reload();
        await expect(page.getByText("Sign in to see whether you won a prize.")).toBeVisible();
        await expect(page.getByRole("button", { name: "Claim prize" })).toHaveCount(0);
        await check(page);
        await shot(page, "prizes-signed-out");

        mock.s.prizes = "error";
        await page.reload();
        await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toContainText("Couldn't load the prizes");
        await check(page);
        await shot(page, "prizes-error");
      });
    });
  }
}
