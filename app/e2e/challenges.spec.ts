// The head-to-head screens with the duels API mocked in the browser: every state at 400 and 1440 px
// (loading is the skeleton the first paint shows; flag off, empty, error, expired and settled have
// their own scenario). `DUEL_SHOTS=dir npx playwright test challenges --workers=1` also saves a
// screenshot of each screen to dir (attach them to the PR; they are not committed).
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const ORIGIN = `http://localhost:${4173 + Number(process.env.WT_PORT_OFFSET ?? 0)}`;
const LINK = (flag = "head_to_head") => `?api=${encodeURIComponent(`${ORIGIN}/api/v1/game`)}&flags=${flag}`;
const shots = process.env.DUEL_SHOTS;
const WIDTHS = [400, 1440] as const;
const slow = { timeout: 20_000 }; // the first paint of a preview build under CI load
const SCHEMES = ["light", "dark"] as const;

const card = (handle: string, avatar = "ring-1") => ({
  wallet: null,
  handle,
  displayName: null,
  avatar,
  walletHidden: true,
  private: false,
  hideFromBoards: false,
  href: `/u/${handle}`,
});
const round = {
  pool: "4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns",
  round: "R1",
  roundId: 1203,
  lockTs: Math.floor(Date.now() / 1000) + 600,
  mask: null,
  voided: false,
  offMask: 0,
};
const you = (o: Record<string, boolean | string | null> = {}) => ({
  side: null,
  canAccept: false,
  canDecline: false,
  canCancel: false,
  canLink: false,
  canSettle: false,
  canRematch: false,
  ...o,
});
const base = {
  id: "abcdefghjkmn",
  status: "invited",
  stake: 10,
  message: "Loser buys the next round",
  open: false,
  createdAt: 1_800_000_000,
  parentId: null,
  round,
  challenger: { card: card("maya"), picks: null, score: null },
  opponent: { card: card("kofi", "ring-4"), picks: null, score: null },
  outcome: null,
  you: you(),
};
const settled = {
  ...base,
  status: "settled",
  round: { ...round, mask: 0b10110 },
  challenger: { card: card("maya"), picks: 0b10110, score: 5 },
  opponent: { card: card("kofi", "ring-4"), picks: 0b10011, score: 3 },
  outcome: { winner: "challenger", refund: null, toChallenger: 20, toOpponent: 0 },
  you: you({ side: "opponent", canRematch: true }),
};
const SCREENS: Record<string, { path: string; challenge?: unknown; mine?: unknown[]; board?: unknown[]; status?: number; flag?: string }> =
  {
    "list-mine": { path: "/challenges", mine: [{ ...base, you: you({ side: "opponent", canAccept: true, canDecline: true }) }, settled] },
    "list-empty": { path: "/challenges", mine: [] },
    "list-error": { path: "/challenges", status: 500 },
    board: {
      path: "/challenges?tab=board",
      board: [
        { rank: 1, card: card("maya"), wins: 9, settled: 12, winRate: 0.75, won: 140 },
        { rank: 2, card: card("kofi", "ring-4"), wins: 6, settled: 10, winRate: 0.6, won: 55 },
      ],
    },
    "detail-invited": {
      path: "/challenges/abcdefghjkmn",
      challenge: { ...base, you: you({ side: "opponent", canAccept: true, canDecline: true }) },
    },
    "detail-link": {
      path: "/challenges/abcdefghjkmn",
      challenge: { ...base, status: "accepted", you: you({ side: "opponent", canLink: true }) },
    },
    "detail-settled": { path: "/challenges/abcdefghjkmn", challenge: settled },
    "detail-expired": { path: "/challenges/abcdefghjkmn", challenge: { ...base, status: "expired" } },
    "detail-public": { path: "/ch/abcdefghjkmn", challenge: base },
    "detail-missing": { path: "/challenges/abcdefghjkmn", status: 404 },
    compose: { path: "/challenges/new" },
    versus: { path: "/vs/maya/kofi" },
    "flag-off": { path: "/challenges", flag: "chat" },
  };

async function open(page: Page, name: string, width: number, scheme: "light" | "dark" = "light") {
  const s = SCREENS[name] as (typeof SCREENS)[string];
  await page.setViewportSize({ width, height: width === 400 ? 860 : 900 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  await page.route(/\/api\/v1\/me$/, (r) => r.fulfill({ json: { wallet: "me" } }));
  await page.route(/\/api\/v1\/challenges(\/.*)?(\?.*)?$/, (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1/challenges", "");
    if (s.status)
      return route.fulfill({
        status: s.status,
        json: {
          error: { code: s.status === 404 ? "not_found" : "internal", message: s.status === 404 ? "Not available" : "Something broke" },
        },
      });
    if (path === "/options")
      return route.fulfill({
        json: {
          presets: [5, 10, 25, 50],
          cap: 100,
          pools: [
            {
              pool: round.pool,
              main: true,
              rounds: [
                { roundId: 1203, lockTs: round.lockTs },
                { roundId: 1204, lockTs: round.lockTs + 900 },
              ],
            },
          ],
          walletHidden: true,
        },
      });
    if (path === "/suggestions")
      return route.fulfill({
        json: {
          items: [
            { handle: "kofi", displayName: null, avatar: "ring-4" },
            { handle: "ada", displayName: null, avatar: "ring-7" },
          ],
        },
      });
    if (path === "/leaderboard") return route.fulfill({ json: s.board ?? [] });
    if (path.startsWith("/vs/"))
      return route.fulfill({
        json: {
          a: card("maya"),
          b: card("kofi", "ring-4"),
          winsA: 3,
          winsB: 2,
          ties: 1,
          settled: 6,
          rivalry: true,
          lastAt: 1_800_000_000,
          recent: [settled],
        },
      });
    if (path === "" || path === "/") return route.fulfill({ json: { items: s.mine ?? [], next: null, statuses: [] } });
    return route.fulfill({ json: { challenge: s.challenge } });
  });
  await page.goto(`/play${s.path}${s.path.includes("?") ? "&" : "?"}${LINK(s.flag).slice(1)}`);
}

for (const name of Object.keys(SCREENS)) {
  for (const width of WIDTHS) {
    for (const scheme of SCHEMES) {
      test(`${name} at ${width}px ${scheme}: renders, no sideways scroll, no axe violations`, async ({ page }) => {
        await open(page, name, width, scheme);
        await expect(page.locator("main, #root").first()).toBeVisible(slow);
        if (name === "flag-off") await expect(page.getByText("Head to head is coming soon")).toBeVisible(slow);
        else if (name === "list-error") await expect(page.locator("main").getByRole("alert")).toBeVisible(slow);
        else if (name === "detail-missing") await expect(page.getByText("This duel isn't available")).toBeVisible(slow);
        else if (name === "list-empty") await expect(page.getByText("No duels yet")).toBeVisible(slow);
        else if (name === "compose") await expect(page.getByRole("button", { name: /Stake 10 play-USDC/ })).toBeDisabled(slow);
        else await expect(page.getByRole("heading", { level: 1 })).toBeVisible(slow);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
        const axe = await new AxeBuilder({ page }).analyze();
        expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
        if (shots) await page.screenshot({ path: `${shots}/duels-${name}-${width}-${scheme}.png`, fullPage: true });
      });
    }
  }
}

test("compose: the wallet notice is required for a hidden wallet, and picking someone enables sending", async ({ page }) => {
  await open(page, "compose", 400);
  const send = page.getByRole("button", { name: /Stake 10 play-USDC/ });
  await page.getByRole("button", { name: /@kofi/ }).click();
  await expect(send).toBeDisabled();
  await page.getByLabel("I understand, create the duel anyway").check();
  await expect(send).toBeEnabled();
});
