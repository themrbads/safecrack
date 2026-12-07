// The assistant (workstream: ai-assistant) against the production build: the flag-off placeholder,
// starter chips, a thinking state, an answer with citation chips, the quota line, over the cap,
// resting, an error, and a signed-out visitor. The Worker's /assistant routes are answered here.
// Runs at 400 and 1280 px. Set ASSISTANT_SHOTS=<dir> to also save 1440 px and 400 px screenshots.

import AxeBuilder from "@axe-core/playwright";
import { expect as baseExpect, type Page, type Route, test, type TestInfo } from "@playwright/test";
import { MockApi } from "./mock-api";

// The shared dev machine can be heavily loaded, so allow slow starts.
test.setTimeout(90_000);
const expect = baseExpect.configure({ timeout: 20_000 });

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) });

const AT = 1_796_000_000;
const reply = (over: Record<string, unknown> = {}) => ({
  mode: "model",
  answer: "62.5% of your SOL calls were right (5 of 8). That is above your BTC calls.",
  citations: [
    { tool: "get_my_stats", path: "calls.pct" },
    { tool: "get_round", path: "roundId", ref: "4812" },
  ],
  quota: { used: 1, limit: 10 },
  asOf: AT,
  resetsAt: AT + 3600,
  ...over,
});

interface Opts {
  signedIn?: boolean;
  resting?: boolean;
  used?: number;
  /** What POST /ask answers; a function can delay or fail. */
  ask?: (n: number, route: Route) => Promise<unknown> | unknown;
}

async function mockAssistant(page: Page, o: Opts = {}) {
  const asked: string[] = [];
  const limit = o.signedIn === false ? 3 : 10;
  await page.route(/\/api\/v1\/assistant\//, async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api\/v1\/assistant/, "");
    if (path === "/status") {
      return json(route, {
        enabled: true,
        signedIn: o.signedIn !== false,
        quota: { used: o.used ?? 0, limit },
        resting: !!o.resting,
        resetsAt: AT + 3600,
        questionChars: 300,
      });
    }
    if (path === "/ask") {
      asked.push((route.request().postDataJSON() as { question: string }).question);
      const out = o.ask ? await o.ask(asked.length, route) : reply();
      if (out === undefined) return;
      return json(route, out);
    }
    return json(route, { error: { code: "not_found", message: "nope" } }, 404);
  });
  return asked;
}

async function setup(page: Page) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
}

/** Screenshots at 1440 and 400 px, light and dark, only when ASSISTANT_SHOTS is set. */
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.ASSISTANT_SHOTS;
  if (!dir) return;
  const phone = info.project.name === "phone";
  await page.setViewportSize(phone ? { width: 400, height: 860 } : { width: 1440, height: 900 });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
    await page.screenshot({ path: `${dir}/${name}-${scheme}-${phone ? "400" : "1440"}.png`, fullPage: true });
  }
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
}

async function noSideScroll(page: Page) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wide).toBeLessThanOrEqual(0);
}

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).include(".assistant").analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test("flag off: the placeholder, no assistant", async ({ page }, info) => {
  await setup(page);
  await mockAssistant(page);
  await page.goto("/play/assistant");
  await expect(page.getByText("The assistant is coming soon.")).toBeVisible();
  await expect(page.locator(".assistant")).toHaveCount(0);
  await shot(page, info, "flag-off");
});

test("starters, thinking, an answer with citations, and the quota line", async ({ page }, info) => {
  await setup(page);
  const asked = await mockAssistant(page, {
    ask: async () => {
      await new Promise((r) => setTimeout(r, 4000));
      return reply();
    },
  });
  await page.goto("/play/assistant?flags=ai_assistant");
  await expect(page.getByRole("heading", { name: /^Ask/, level: 1 })).toBeVisible();
  await expect(page.getByText("Experimental")).toBeVisible();
  await expect(page.getByText("Explains data, can't predict.")).toBeVisible();
  // empty state: the five 7.3 questions and the rules one
  const starters = page.getByRole("list", { name: "Starter questions" }).getByRole("button");
  await expect(starters).toHaveCount(6);
  await expect(page.getByText("10 of 10 questions left today.")).toBeVisible();
  await noSideScroll(page);
  await shot(page, info, "empty");
  await axe(page);

  await starters.first().click();
  expect(asked).toEqual(["How accurate have my SOL predictions been?"]);
  await expect(page.getByRole("status", { name: /looking at your data/i })).toBeVisible();
  await shot(page, info, "thinking");

  await expect(page.getByText("62.5% of your SOL calls were right")).toBeVisible();
  await expect(page.getByRole("link", { name: "Your stats" })).toHaveAttribute("href", /\/me\/stats$/);
  await expect(page.getByRole("link", { name: "Vault #4812" })).toHaveAttribute("href", /\/vault\/4812$/);
  await expect(page.getByText(/As of/)).toBeVisible();
  await expect(page.getByText("9 of 10 questions left today.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Starter questions" }).getByRole("button")).toHaveCount(0);
  for (const c of await page.getByRole("list", { name: "Where this came from" }).getByRole("link").all()) {
    const box = await c.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(info.project.name === "phone" ? 43.5 : 35.5); // sm chips are 44px on touch, 36px with a mouse
  }
  await noSideScroll(page);
  await shot(page, info, "answer");
  await axe(page);

  // typing: Enter sends, the counter counts down, Clear empties the conversation
  const field = page.getByLabel("Your question");
  await field.fill("What happened in round 4812?");
  await expect(page.getByText("272 characters left")).toBeVisible();
  await field.press("Enter");
  await expect.poll(() => asked.length).toBe(2);
  await page.getByRole("button", { name: "Clear this conversation" }).click();
  await expect(page.getByRole("list", { name: "Starter questions" }).getByRole("button")).toHaveCount(6);
});

test("over the cap: a plain message and the quota line", async ({ page }, info) => {
  await setup(page);
  await mockAssistant(page, {
    used: 10,
    ask: () =>
      reply({
        mode: "over_cap",
        answer: "You've used your 10 questions for today. They reset at 00:00 UTC, and the rules answers still work.",
        citations: [],
        quota: { used: 10, limit: 10 },
      }),
  });
  await page.goto("/play/assistant?flags=ai_assistant");
  await expect(page.getByText("You've used all 10 questions today.")).toBeVisible();
  await page.getByRole("list", { name: "Starter questions" }).getByRole("button").first().click();
  await expect(page.getByText("You've used your 10 questions for today.")).toBeVisible();
  await noSideScroll(page);
  await shot(page, info, "over-cap");
  await axe(page);
});

test("resting: the budget is spent, the rules still answer", async ({ page }, info) => {
  await setup(page);
  await mockAssistant(page, {
    resting: true,
    ask: () =>
      reply({
        mode: "faq",
        answer: "A new vault opens every 15 minutes with five yes or no calls.",
        citations: [{ tool: "get_rules", path: "vault" }],
      }),
  });
  await page.goto("/play/assistant?flags=ai_assistant");
  await expect(page.getByText("The assistant is resting until 00:00 UTC.")).toBeVisible();
  await shot(page, info, "resting");
  await page.getByRole("button", { name: "How does a vault work?" }).click();
  await expect(page.getByText("A new vault opens every 15 minutes")).toBeVisible();
  await expect(page.getByText("From the rules")).toBeVisible();
  await expect(page.getByRole("list", { name: "Where this came from" }).getByText("The rules")).toBeVisible();
  await noSideScroll(page);
  await axe(page);
});

test("a failed call says so and lets you try again", async ({ page }, info) => {
  await setup(page);
  await mockAssistant(page, {
    ask: async (n, route) => {
      if (n > 1) return reply();
      await json(route, { error: { code: "internal", message: "boom" } }, 500);
      return undefined;
    },
  });
  await page.goto("/play/assistant?flags=ai_assistant");
  await page.getByRole("list", { name: "Starter questions" }).getByRole("button").first().click();
  await expect(page.getByRole("alert").filter({ hasText: "can't answer right now" })).toBeVisible();
  await noSideScroll(page);
  await shot(page, info, "error");
  await axe(page);
  await page.getByLabel("Your question").fill("How accurate have my SOL predictions been?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByText("62.5% of your SOL calls were right")).toBeVisible();
});

test("a signed-out visitor sees the sign-in note and rules starters only", async ({ page }, info) => {
  await setup(page);
  await mockAssistant(page, { signedIn: false });
  await page.goto("/play/assistant?flags=ai_assistant");
  await expect(page.getByText(/Sign in to ask about your own calls/)).toBeVisible();
  await expect(page.getByText("3 of 3 questions left today.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Starter questions" }).getByRole("button")).toHaveCount(4);
  await shot(page, info, "visitor");
  await noSideScroll(page);
  await axe(page);
});

test("a link from a vault page fills the question in", async ({ page }) => {
  await setup(page);
  await mockAssistant(page);
  await page.goto("/play/assistant?flags=ai_assistant&q=What%20happened%20in%20round%2012%3F");
  await expect(page.getByLabel("Your question")).toHaveValue("What happened in round 12?");
});
