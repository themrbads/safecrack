// Progression in the app (flag `progression`): finish a challenge, claim it (signing in as the
// burner on the way), see the unlock toast and the level rise. With the flag off nothing shows.
// The Worker's progression routes are mocked with the same bodies as workers/platform's
// /api/v1/progress, /quests and /achievements (shapes taken from staging).

import AxeBuilder from "@axe-core/playwright";
import { levelProgress } from "@safecrack/shared/progression";
import { expect, type Page, type Route, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const DAY = 86_400;

class ProgressionMock {
  xp = 380; // level 2, 20 XP short of level 3
  signedIn = false;
  claimed = false;
  calls: string[] = [];
  now = Math.floor(Date.now() / 1000);

  async attach(page: Page) {
    await page.route(/\/api\/v1\/(progress|quests|achievements|auth)(\/|\?|$)/, (r) => this.handle(r));
  }

  progress(wallet: string) {
    return {
      wallet,
      level: levelProgress(this.xp),
      xp: { total: this.xp, fromPlay: 380, fromQuests: this.xp - 380 },
      streaks: {
        win: { current: 2, best: 4 },
        day: { current: 3, best: 3, freezes: 1, playedToday: true, lastDay: "2026-12-04" },
      },
      totals: { rounds: 12, tickets: 14, calls: 70, correct: 41, perfect: 0 },
      records: { bestWinStreak: 4, bestDayStreak: 3, bestDayCorrect: 18 },
      achievements: [{ id: "vaults-10", tier: "bronze", earnedAt: this.now - DAY, round: "r1", evidence: ["enterSig", "settleSig"] }],
      rulesVersion: 1,
      updatedAt: this.now,
    };
  }

  quest(wallet: string, questId: string, name: string, progress: number, target: number, xp: number, state: string) {
    const period = "d-2026-12-04";
    return {
      id: `${wallet}_${period}_${questId}`,
      questId,
      periodKey: period,
      kind: "play",
      name,
      description: `Play ${target} vaults today.`,
      target,
      progress,
      xp,
      state,
      endsAt: this.now + 5 * 3600,
    };
  }

  quests(wallet: string) {
    return {
      signedIn: this.signedIn,
      wallet,
      canClaim: this.signedIn,
      daily: {
        periodKey: "d-2026-12-04",
        endsAt: this.now + 5 * 3600,
        quests: [
          this.quest(wallet, "play-3", "Three vaults", 3, 3, 50, this.claimed ? "claimed" : "done"),
          this.quest(wallet, "rounds-6", "Six rounds", 4, 6, 60, "active"),
          { ...this.quest(wallet, "beat-best", "Beat your last day", 0, 1, 40, "locked"), note: "Play on two days first." },
        ],
      },
      weekly: {
        periodKey: "w-2026-11-30",
        endsAt: this.now + 3 * DAY,
        quests: [this.quest(wallet, "rounds-25", "Twenty-five rounds", 12, 25, 150, "active")],
      },
      comingSoon: [
        { id: "special-1", kind: "special", period: "weekly", name: "Something different", description: "Play a special vault." },
      ],
      history: [],
    };
  }

  async handle(route: Route) {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*\/api\/v1/, "");
    this.calls.push(`${req.method()} ${path}`);
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", json: body });
    const wallet = url.searchParams.get("wallet") ?? path.split("/")[2] ?? "";
    if (path === "/auth/nonce") return json({ nonce: "n", message: "Sign in to Safecrack", input: {} });
    if (path === "/auth/verify") {
      this.signedIn = true;
      return json({ ok: true });
    }
    if (path.startsWith("/progress/")) return json(this.progress(wallet));
    if (path === "/quests") return json(this.quests(wallet));
    if (path === "/achievements")
      return json({
        catalog: [
          { id: "vaults-10", name: "10 vaults", description: "Play 10 vaults.", tier: "bronze", group: "vaults" },
          { id: "vaults-100", name: "100 vaults", description: "Play 100 vaults.", tier: "silver", group: "vaults" },
          {
            id: "win-streak-3",
            name: "3 good rounds in a row",
            description: "3 of 5 right, 3 rounds running.",
            tier: "bronze",
            group: "winning-streak",
          },
        ],
        earned: this.progress(wallet).achievements,
        wallet,
      });
    if (path.endsWith("/claim") && req.method() === "POST") {
      if (!this.signedIn) return json({ error: { code: "unauthorized", message: "Sign in first" } }, 401);
      const again = this.claimed;
      if (!again) this.xp += 50;
      this.claimed = true;
      return json({ claimed: true, alreadyClaimed: again, xp: 50, level: levelProgress(this.xp).level });
    }
    return json({ error: { code: "not_found", message: "Not found" } }, 404);
  }
}

async function setup(page: Page) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  const p = new ProgressionMock();
  await p.attach(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  return p;
}

test("finish a challenge, claim it, see the toast and the level rise", async ({ page }) => {
  const mock = await setup(page);
  await page.goto("/play/?flags=progression");
  const chip = page.locator(".level-chip");
  await expect(chip).toContainText("2");
  // The chip fits in the header at phone width: no sideways scroll.
  // (Phone emulation widens the layout viewport to fit, so compare with the set viewport width.)
  const width = page.viewportSize()?.width ?? 0;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

  await chip.click();
  await expect(page).toHaveURL(/\/play\/quests$/);
  await expect(page.getByRole("heading", { name: "Challenges" })).toBeVisible();
  await expect(page.getByText("Good rounds in a row", { exact: true })).toBeVisible();
  await expect(page.getByText("1 rest day saved")).toBeVisible();
  await expect(page.getByText("Coming soon", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/no cash value/)).toBeVisible();
  await expect(page.locator(".p-badge").first()).toContainText("10 vaults");

  const done = page.locator('[data-quest="play-3"]');
  await done.getByRole("button", { name: "Claim 50 XP" }).click();
  // Signed out → signs in as the burner → claims.
  await expect(done).toContainText("Claimed");
  expect(mock.calls).toEqual(expect.arrayContaining(["POST /auth/nonce", "POST /auth/verify"]));
  expect(mock.calls.filter((c) => c.endsWith("/claim"))).toHaveLength(2); // the 401, then the claim

  const toast = page.locator(".unlock-toast");
  await expect(toast).toContainText("Level 3");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/quests-${test.info().project.name}.png`, fullPage: true });
  await expect(chip).toContainText("3");
  await expect(page.locator(".q-level-n")).toContainText("3");

  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
});

test("a claim that fails shows a calm error and leaves the challenge claimable", async ({ page }) => {
  const mock = await setup(page);
  mock.signedIn = true;
  await page.route(/\/claim$/, (r) =>
    r.fulfill({ status: 503, contentType: "application/json", json: { error: { message: "Server busy, try again" } } }),
  );
  await page.goto("/play/quests?flags=progression");
  const done = page.locator('[data-quest="play-3"]');
  await done.getByRole("button", { name: "Claim 50 XP" }).click();
  await expect(page.locator(".ui-toast[data-kind=bad]")).toContainText("Server busy");
  await expect(done.getByRole("button", { name: "Claim 50 XP" })).toBeEnabled();
});

test("with the flag off, nothing shows and nothing is fetched", async ({ page }) => {
  const mock = await setup(page);
  await page.goto("/play/");
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await page.goto("/play/quests");
  await expect(page).toHaveURL(/\/play\/?$/);
  await expect(page.locator(".level-chip, .unlock-toast")).toHaveCount(0);
  expect(mock.calls).toEqual([]);
});
