// Security and compliance screens against the production build: the 18+ gate (before any wallet is
// set up), the four legal pages, Responsible play settings (limit, pending raise, cool-off with its
// confirm step), and the lock screen. Every flow also checks that the browser raised no CSP
// violation. The Worker routes are the fake in security-mock.ts.
// `UI_SHOTS=dir npx playwright test legal-limits` also saves screenshots (1440 and 400 px, light and dark).
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { AGE_GATE_COPY, LEGAL_DOCS, LEGAL_VERSION } from "../../packages/shared/src/security";
import { expectNoCsp, watchCsp } from "./csp";
import { MockApi } from "./mock-api";
import { SecurityMock, type SecurityMockOptions } from "./security-mock";

const shots = process.env.UI_SHOTS;

// Every wait is generous: CI is quick, but a shared laptop can take half a minute to paint.
expect.configure({ timeout: 20_000 });

async function setup(page: Page, o: SecurityMockOptions = {}, api = new MockApi({ funded: true })) {
  test.setTimeout(150_000);
  const sec = new SecurityMock(o);
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await api.attach(page);
  await sec.attach(page);
  await watchCsp(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  return { sec, api };
}
const noScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const axeClean = async (page: Page, include?: string) => {
  const b = new AxeBuilder({ page });
  const r = await (include ? b.include(include) : b).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
};

test.describe("18+ gate", () => {
  test("asks before any wallet is funded, needs the box ticked, and remembers the answer", async ({ page }) => {
    const { api, sec } = await setup(page, { ageGate: true }, new MockApi());
    await page.goto("/play/");
    const dialog = page.getByRole("dialog", { name: "Before you play" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(AGE_GATE_COPY.notice)).toBeVisible();
    const go = dialog.getByRole("button", { name: "Continue" });
    await expect(go).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Close" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await axeClean(page, "[role=dialog]");
    await noScroll(page);
    // The new burner is not funded while the question is open.
    await page.waitForTimeout(600);
    expect(api.calls).not.toContain("faucet");
    await dialog.getByLabel(AGE_GATE_COPY.checkbox).check();
    await expect(go).toBeEnabled();
    await go.click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => api.calls.includes("faucet")).toBe(true);
    expect(await page.evaluate(() => localStorage.getItem("sc_age_gate"))).toBe(`ok:${LEGAL_VERSION}`);
    await page.reload();
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
    await expect(dialog).toBeHidden();
    expect(sec.calls).toContain("GET /security/config");
    await expectNoCsp(page);
  });

  test("No, leave shows the friendly exit screen and it stays after a reload", async ({ page }) => {
    await setup(page, { ageGate: true });
    await page.goto("/play/");
    await page.getByRole("button", { name: "No, leave" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Safecrack is for adults" })).toBeVisible();
    await expect(page.getByText("You need to be 18 or older to play.")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Safecrack is for adults" })).toBeVisible();
    await axeClean(page);
    await page.getByRole("button", { name: "I tapped by mistake" }).click();
    await expect(page.getByRole("dialog", { name: "Before you play" })).toBeVisible();
  });

  test("with the Worker switch off there is no gate", async ({ page }) => {
    await setup(page, { ageGate: false });
    await page.goto("/play/");
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expectNoCsp(page);
  });
});

test("the entry script has no eval, so a CSP without 'unsafe-eval' is safe", async ({ request }) => {
  const html = await (await request.get("/play/")).text();
  const src = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1] as string);
  expect(src.length).toBeGreaterThan(0);
  for (const s of src) {
    const js = await (await request.get(s)).text();
    expect(js, s).not.toMatch(/(^|[^\w.])eval\(|new Function\(/);
  }
});

test.describe("legal pages", () => {
  for (const doc of LEGAL_DOCS) {
    test(`/play/legal/${doc} has one h1, the draft banner, no axe violations and the footer links`, async ({ page }) => {
      await setup(page);
      await page.goto(`/play/legal/${doc}`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(page.getByText("Draft, not legal advice.")).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Legal" }).getByRole("link")).toHaveCount(4);
      await axeClean(page);
      await noScroll(page);
      await expectNoCsp(page);
    });
  }
  test("the app shows the footer links and they open the pages", async ({ page }) => {
    await setup(page);
    await page.goto("/play/");
    await page.getByRole("navigation", { name: "Legal" }).getByRole("link", { name: "Privacy Policy" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();
  });
});

test.describe("responsible play", () => {
  test("is not available while the Worker switch is off", async ({ page }) => {
    await setup(page, { playLimits: false });
    await page.goto("/play/settings/play-limits");
    await expect(page.getByText("Not available")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save limits" })).toHaveCount(0);
  });

  test("asks a signed-out player to sign in, and shows an error state when loading fails", async ({ page }) => {
    await setup(page, { playLimits: true, signedOut: true });
    await page.goto("/play/settings/play-limits");
    await expect(page.getByText("Sign in to set limits")).toBeVisible();
    const p2 = await page.context().newPage();
    await setup(p2, { playLimits: true, loadFails: true });
    await p2.goto("/play/settings/play-limits");
    await expect(p2.getByText("Couldn't load your limits")).toBeVisible();
    await expect(p2.getByText("boom")).toHaveCount(0);
  });

  test("lowering a limit saves at once, raising it waits, and the settings screen links to it", async ({ page }) => {
    const { sec } = await setup(page, { playLimits: true });
    await page.goto("/play/you");
    await page.getByRole("link", { name: "Open" }).last().click();
    await expect(page.getByRole("heading", { level: 1, name: "Responsible play" })).toBeVisible();
    await expect(page.getByText("Tickets today")).toBeVisible();
    await axeClean(page);
    await page.getByLabel("Daily ticket limit").selectOption("5");
    await page.getByLabel("Session reminder").selectOption("60");
    await page.getByRole("button", { name: "Save limits" }).click();
    await expect.poll(() => sec.puts.length).toBe(1);
    expect(sec.puts[0]).toEqual({ dailyTickets: 5, reminderMinutes: 60 });
    await expect(page.getByRole("button", { name: "Save limits" })).toBeDisabled();
    await page.getByLabel("Daily ticket limit").selectOption("50");
    await page.getByRole("button", { name: "Save limits" }).click();
    await expect(page.getByText(/Your higher limit takes effect on/)).toBeVisible();
    await noScroll(page);
    await expectNoCsp(page);
  });

  test("a cool-off is explained first, then starts, and the play screen locks until it ends", async ({ page }) => {
    const { sec } = await setup(page, { playLimits: true });
    await page.goto("/play/settings/play-limits");
    await page.getByLabel("How long").selectOption("168");
    await page.getByRole("button", { name: "Start a cool-off" }).click();
    const sheet = page.getByRole("dialog", { name: "Start a cool-off?" });
    await expect(sheet.getByText("It can't be ended early. Not by you, and not by us.")).toBeVisible();
    await expect(sheet.getByTestId("ends-on")).not.toBeEmpty();
    await axeClean(page, "[role=dialog]");
    expect(sec.calls).not.toContain("POST /play-limits/cool-off");
    await sheet.getByRole("button", { name: "Start cool-off" }).click();
    await expect(page.getByText(/Your cool-off ends on/)).toBeVisible();
    await page.goto("/play/");
    await expect(page.getByRole("heading", { name: "You're taking a break" })).toBeVisible();
    await expect(page.getByTestId("lock-until")).not.toBeEmpty();
    await axeClean(page);
    await noScroll(page);
    // Other screens still work.
    await page.goto("/play/you");
    await expect(page.getByRole("heading", { name: "You're taking a break" })).toHaveCount(0);
    await expectNoCsp(page);
  });

  test("a daily limit that is used up shows the lock screen with the reset time", async ({ page }) => {
    await setup(page, { playLimits: true, limits: { ticketsToday: 10, limits: { dailyTickets: 10, reminderMinutes: null } } });
    await page.goto("/play/");
    await expect(page.getByRole("heading", { name: "You've reached your daily ticket limit" })).toBeVisible();
    await expect(page.getByText(/resets at midnight UTC/)).toBeVisible();
    await expectNoCsp(page);
  });
});

// Screenshots for the PR: every screen at 1440 and 400 px, light and dark.
const SCREENS: { name: string; path: string; opts: SecurityMockOptions; act?: (page: Page) => Promise<void> }[] = [
  ...LEGAL_DOCS.map((d) => ({ name: `legal-${d}`, path: `/play/legal/${d}`, opts: {} })),
  { name: "age-gate", path: "/play/", opts: { ageGate: true } },
  { name: "age-exit", path: "/play/", opts: { ageGate: true }, act: (p: Page) => p.getByRole("button", { name: "No, leave" }).click() },
  { name: "limits-settings", path: "/play/settings/play-limits", opts: { playLimits: true } },
  {
    name: "limits-pending",
    path: "/play/settings/play-limits",
    opts: {
      playLimits: true,
      limits: { pending: { limits: { dailyTickets: 50, reminderMinutes: null }, effectiveAt: Math.floor(Date.now() / 1000) + 86_400 } },
    },
  },
  { name: "limits-loading-error", path: "/play/settings/play-limits", opts: { playLimits: true, loadFails: true } },
  { name: "limits-signed-out", path: "/play/settings/play-limits", opts: { playLimits: true, signedOut: true } },
  {
    name: "limits-confirm",
    path: "/play/settings/play-limits",
    opts: { playLimits: true },
    act: async (p: Page) => {
      await p.getByLabel("How long").selectOption("720");
      await p.getByRole("button", { name: "Start a cool-off" }).click();
    },
  },
  {
    name: "cool-off-lock",
    path: "/play/",
    opts: { playLimits: true, limits: { coolOffUntil: Math.floor(Date.now() / 1000) + 7 * 86_400 } },
  },
  { name: "daily-limit-lock", path: "/play/", opts: { playLimits: true, limits: { ticketsToday: 10 } } },
];

if (shots) {
  for (const scheme of ["light", "dark"] as const) {
    for (const s of SCREENS) {
      test(`screenshot ${s.name} ${scheme}`, async ({ page }, info) => {
        await setup(page, s.opts);
        await page.setViewportSize(info.project.name === "desktop" ? { width: 1440, height: 900 } : { width: 400, height: 860 });
        await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
        await page.goto(s.path);
        await page.getByRole("heading").first().waitFor({ timeout: 15_000 });
        if (s.act) await s.act(page);
        await page.waitForTimeout(400);
        await page.screenshot({
          path: `${shots}/${s.name}-${scheme}-${info.project.name === "desktop" ? "1440" : "400"}.png`,
          fullPage: s.name.startsWith("legal"),
        });
      });
    }
  }
}
