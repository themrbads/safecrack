// The Turnstile step before the faucet, with Cloudflare's script replaced by a fake one.
// Needs a build with the check on:
//   TURNSTILE_E2E=1 VITE_TURNSTILE_SITE_KEY=test-key VITE_DEFAULT_FLAGS=turnstile npx vite build
// (then run this spec with `wt run npx playwright test e2e/human-check.spec.ts`). Skipped otherwise.
// HUMAN_SHOTS=dir also saves screenshots of the faucet step at 1440 and 400 px, light and dark.

import { expect, type Page, test } from "@playwright/test";
import { MockApi } from "./mock-api";

test.skip(!process.env.TURNSTILE_E2E, "needs a build with VITE_TURNSTILE_SITE_KEY and VITE_DEFAULT_FLAGS=turnstile");
const shots = process.env.HUMAN_SHOTS;

/** Stands in for challenges.cloudflare.com/turnstile/v0/api.js. "silent" answers at once;
 *  "tap" shows a box (like the real widget does when it needs a person) and waits for a click. */
function fakeScript(mode: "silent" | "tap") {
  return `
  window.__tokens = 0;
  window.turnstile = {
    render(el, o) {
      const token = "fake-token-" + (++window.__tokens);
      if (${JSON.stringify(mode)} === "silent") { setTimeout(() => o.callback(token), 50); return "w"; }
      el.innerHTML = '<div id="fake-cf" style="box-sizing:border-box;width:100%;max-width:300px;height:65px;border:1px solid #888;display:flex;align-items:center;gap:12px;padding:0 12px;font:14px sans-serif;background:' + (o.theme === "dark" ? "#232323;color:#fff" : "#fafafa;color:#222") + '"><button id="fake-cf-box" style="width:28px;height:28px"></button>Verify you are human</div>';
      setTimeout(() => { o["before-interactive-callback"](); }, 50);
      el.querySelector("#fake-cf-box").onclick = () => { o["after-interactive-callback"](); o.callback(token); };
      return "w";
    },
    remove(id) { document.getElementById("fake-cf")?.remove(); },
  };
  `;
}

async function setup(page: Page, api: MockApi, mode: "silent" | "tap") {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.route(/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/, (r) =>
    r.fulfill({ contentType: "text/javascript", body: fakeScript(mode) }),
  );
  await api.attach(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
}

test("a new player is funded without seeing the check when it runs silently", async ({ page }) => {
  const api = new MockApi({ requireToken: true });
  await setup(page, api, "silent");
  await page.goto("/play/");
  await expect(page.getByText("Your wallet is ready with 50.00 play-USDC.")).toBeVisible({ timeout: 15_000 });
  expect(api.faucetTokens).toEqual(["fake-token-1"]);
  await expect(page.locator("#fake-cf")).toHaveCount(0);
});

for (const [name, w, h] of [
  ["1440", 1440, 900],
  ["400", 400, 860],
] as const)
  for (const scheme of ["light", "dark"] as const)
    test(`the faucet step asks for a tap, then funds the wallet (${name}px, ${scheme})`, async ({ page }) => {
      const api = new MockApi({ requireToken: true });
      await setup(page, api, "tap");
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/play/");
      const box = page.locator("#fake-cf");
      await expect(box).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText("One quick check to confirm you're human")).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      if (shots) await page.screenshot({ path: `${shots}/faucet-check-${scheme}-${name}.png` });
      await page.locator("#fake-cf-box").click();
      await expect(page.getByText("Your wallet is ready with 50.00 play-USDC.")).toBeVisible();
      expect(api.faucetTokens).toEqual(["fake-token-1"]);
      await expect(box).toHaveCount(0);
    });

test("a check that never finishes is a plain message with Try again, and a retry works", async ({ page }) => {
  const api = new MockApi({ requireToken: true });
  await setup(page, api, "silent");
  // First attempt: the script is blocked (an ad blocker); the second loads it.
  let blocked = true;
  await page.route(/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/, (r) =>
    blocked ? r.abort() : r.fulfill({ contentType: "text/javascript", body: fakeScript("silent") }),
  );
  await page.goto("/play/");
  const note = page.getByRole("alert").filter({ hasText: "Couldn't fund your wallet" });
  await expect(note).toContainText("The human check didn't finish", { timeout: 15_000 });
  if (shots) await page.screenshot({ path: `${shots}/faucet-check-failed.png` });
  blocked = false;
  await note.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("50.00 play-USDC on the way.")).toBeVisible();
  expect(api.faucetTokens).toEqual(["fake-token-1"]);
});
