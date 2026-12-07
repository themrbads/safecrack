// frame, sandbox and message rules. Set EMBED_SCREENS=<folder> to save screenshots.
/// <reference types="node" />
import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { embedSnippet } from "@safecrack/shared/embed";
import { blogPage, type DataMode, type Harness, startHarness } from "./embed-harness";

const shots = process.env.EMBED_SCREENS;
const previewUrl = `http://localhost:${4173 + Number(process.env.WT_PORT_OFFSET ?? 0)}`;
let h: Harness;

test.beforeAll(async () => {
  h = await startHarness(previewUrl);
  if (shots) mkdirSync(shots, { recursive: true });
});
test.afterAll(async () => {
  await h.close();
});

const show = async (
  page: import("@playwright/test").Page,
  cfg: Parameters<typeof embedSnippet>[1],
  mode: DataMode = "ok",
  opts: { dark?: boolean; width?: number } = {},
) => {
  h.mode = mode;
  h.page = blogPage(h.safecrack, (o) => embedSnippet(o, cfg), opts);
  await page.goto(h.blog);
};
const frame = (page: import("@playwright/test").Page) => page.frameLocator('iframe[title="Safecrack vault"]');

test("a widget on a foreign page shows the live vault and grows to fit", async ({ page, context }) => {
  await show(page, { layout: "full" });
  const f = frame(page);
  await expect(f.locator(".w-fig")).toHaveText("135.00");
  await expect(f.getByText("23 tickets")).toBeVisible();
  await expect(f.getByRole("heading", { name: "Five calls" })).toBeVisible();
  await expect(f.locator(".w-call")).toHaveCount(5);
  // The countdown moves.
  const first = await f.locator(".w-count").textContent();
  await expect.poll(() => f.locator(".w-count").textContent()).not.toBe(first);
  // The iframe was resized from the frame's message (starts at 420 for "full").
  const box = await page.locator("iframe").boundingBox();
  expect(box?.height).toBeGreaterThan(300);
  expect(box?.height).not.toBe(420);
  // The link leaves Safecrack's page, in a new tab, tagged as embedded from this host.
  const cta = f.getByRole("link", { name: /Play on Safecrack/ });
  expect(await cta.getAttribute("href")).toBe(`${h.safecrack}/play/?ref=embed&host=localhost`);
  expect(await cta.getAttribute("target")).toBe("_blank");
  // No cookies were set by either side.
  expect(await context.cookies()).toEqual([]);
});

test("the widget is framed by a stranger, the app is not", async ({ page }) => {
  await show(page, {});
  await expect(frame(page).locator(".w-fig")).toHaveText("135.00");
  h.page = `<!doctype html><iframe id="app" src="${h.safecrack}/play/" width="600" height="400"></iframe>`;
  await page.goto(h.blog);
  await expect
    .poll(
      () =>
        page
          .frames()
          .find((f) => f.url().startsWith("chrome-error"))
          ?.url() ?? "",
      { timeout: 10_000 },
    )
    .toContain("chrome-error");
});

test("a message from the wrong origin does not move the frame", async ({ page }) => {
  await show(page, { layout: "full" });
  await expect(frame(page).locator(".w-fig")).toHaveText("135.00");
  const before = (await page.locator("iframe").boundingBox())?.height;
  // The blog page itself (a different origin from the loader's) tries to resize the frame.
  await page.evaluate(() => window.postMessage({ type: "safecrack:embed", height: 1100 }, "*"));
  await page.waitForTimeout(300);
  expect((await page.locator("iframe").boundingBox())?.height).toBe(before);
});

test("hostile settings in the snippet are harmless", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  h.mode = "ok";
  h.page = blogPage(
    h.safecrack,
    (o) =>
      `<div data-safecrack="vault" data-brand="&lt;img src=x onerror=alert(1)&gt;" data-accent="red;}body{display:none" data-logo="javascript:alert(1)" data-vault="1;DROP"></div><script async src="${o}/embed.js"></script>`,
  );
  await page.goto(h.blog);
  await expect(frame(page).locator(".w-fig")).toHaveText("135.00");
  // Bad brand was dropped (control character rule), so the default name shows; nothing ran.
  await expect(frame(page).locator(".w-brand")).toHaveText("Safecrack");
  expect(errors).toEqual([]);
});

test("if the frame never answers, visitors get a plain link", async ({ page }) => {
  await page.clock.install();
  await page.route("**/embed/vault*", (r) => r.abort());
  h.page = blogPage(h.safecrack, (o) => embedSnippet(o, {}));
  await page.goto(h.blog);
  await page.clock.fastForward(11_000);
  const link = page.getByRole("link", { name: "Play on Safecrack" });
  await expect(link).toBeVisible();
  expect(await link.getAttribute("href")).toContain("/play/?ref=embed&host=localhost");
});

test("the script alone failing leaves the link in the snippet", async ({ page }) => {
  await page.route("**/embed.js", (r) => r.abort());
  h.page = blogPage(h.safecrack, (o) => embedSnippet(o, {}));
  await page.goto(h.blog);
  await expect(page.getByRole("link", { name: "Play on Safecrack" })).toBeVisible();
});

test.describe("states", () => {
  test("settled, refunded, empty", async ({ page }) => {
    await show(page, {}, "settled");
    await expect(frame(page).getByText("Settled").first()).toBeVisible();
    await expect(frame(page).getByText("Nobody got all five")).toBeVisible();
    await show(page, {}, "empty");
    await expect(frame(page).getByText("No vault is open yet")).toBeVisible();
    await show(page, {}, "missing");
    await expect(frame(page).getByText("That vault does not exist")).toBeVisible();
  });

  test("server down and rate limited show a message and a retry", async ({ page }) => {
    await show(page, {}, "down");
    await expect(frame(page).getByText("Cannot reach Safecrack").first()).toBeVisible();
    await expect(frame(page).getByRole("button", { name: "Try now" })).toBeVisible();
    h.hits.data = 0;
    await show(page, {}, "limited");
    await expect(frame(page).getByText("Too many requests").first()).toBeVisible();
    expect(h.hits.data).toBe(1);
  });

  test("the tournament card shows when one is running", async ({ page }) => {
    await show(page, { layout: "full" }, "tournament");
    await expect(frame(page).getByText("Weekend Cup")).toBeVisible();
  });
});

// Screenshots: a 320 px and a 480 px embed, light and dark, on a plain foreign page.
test.describe("screenshots", () => {
  test.skip(!shots, "set EMBED_SCREENS=<folder> to take screenshots");
  const cases: { name: string; cfg: Parameters<typeof embedSnippet>[1]; mode: DataMode; dark: boolean; width: number }[] = [
    { name: "open-compact-320-light", cfg: { layout: "compact" }, mode: "ok", dark: false, width: 320 },
    { name: "open-compact-320-dark", cfg: { layout: "compact", theme: "dark" }, mode: "ok", dark: true, width: 320 },
    { name: "open-full-480-light", cfg: { layout: "full", theme: "light" }, mode: "ok", dark: false, width: 480 },
    {
      name: "open-full-480-dark",
      cfg: { layout: "full", theme: "dark", accent: "#e0b04a", brand: "Sol Weekly" },
      mode: "ok",
      dark: true,
      width: 480,
    },
    { name: "settled-full-480-light", cfg: { layout: "full", theme: "light" }, mode: "settled", dark: false, width: 480 },
    { name: "tournament-full-480-dark", cfg: { layout: "full", theme: "dark" }, mode: "tournament", dark: true, width: 480 },
    { name: "empty-compact-320-light", cfg: { layout: "compact", theme: "light" }, mode: "empty", dark: false, width: 320 },
    { name: "error-compact-320-dark", cfg: { layout: "compact", theme: "dark" }, mode: "down", dark: true, width: 320 },
    { name: "limited-full-480-light", cfg: { layout: "full", theme: "light" }, mode: "limited", dark: false, width: 480 },
  ];
  for (const c of cases) {
    test(c.name, async ({ page }) => {
      await page.setViewportSize({ width: c.width + 48, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await show(page, c.cfg, c.mode, { dark: c.dark, width: c.width });
      await page.locator("iframe").waitFor();
      await page.waitForTimeout(1200);
      await page.locator(".slot").screenshot({ path: `${shots}/widget-${c.name}.png` });
    });
  }
  test("loading", async ({ page }) => {
    await page.setViewportSize({ width: 368, height: 600 });
    await show(page, { layout: "compact", theme: "light" }, "slow", { width: 320 });
    await page.locator("iframe").waitFor();
    await page.waitForTimeout(500);
    await page.locator(".slot").screenshot({ path: `${shots}/widget-loading-compact-320-light.png` });
  });
});
