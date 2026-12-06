// Special vaults (vault-modes) against the production build: the /modes picker, a beginner vault
// buy (three calls, two off) and, with the vault_modes flag off, classic only. The round server
// and /api/v1/modes are mocked in the browser; runs at phone (400 px) and desktop (1280 px).

import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { expect, type Page, type Route, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const BEGINNER = Keypair.generate().publicKey.toBase58();
const now = () => Math.floor(Date.now() / 1000);

/** MockApi that also serves one beginner vault at ?pool=BEGINNER (two calls off, 1 play-USDC). */
class ModeApi extends MockApi {
  pool: string | null = null;
  prepared: string[] = [];

  override async handle(route: Route) {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname.endsWith("/state")) this.pool = url.searchParams.get("pool");
    if (url.pathname.endsWith("/prepare")) this.pool = req.postDataJSON()?.pool ?? null;
    return super.handle(route);
  }

  override state(owner: string | null) {
    const s = super.state(owner) as ReturnType<MockApi["state"]> & { pool: { legs: unknown[] } };
    if (this.pool !== BEGINNER) return s;
    const legs = s.pool.legs.map((l, i) => (i >= 3 ? { kind: 4, a: 0, b: 0, bps: 0, label: "" } : l));
    return { ...s, pool: { ...s.pool, address: BEGINNER, stake: 1_000_000, legs } };
  }

  override prepare(body: Parameters<MockApi["prepare"]>[0]) {
    const b64 = super.prepare(body);
    if (this.pool !== BEGINNER) return b64;
    // Same ticket, entering the beginner pool.
    const tx = Transaction.from(Buffer.from(b64, "base64"));
    const ix = tx.instructions[0]!;
    ix.keys[0] = { ...ix.keys[0]!, pubkey: new PublicKey(BEGINNER) };
    this.prepared.push(BEGINNER);
    return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  }
}

const modeList = () => ({
  enabled: true,
  now: now(),
  items: [
    {
      id: BEGINNER,
      mode: "beginner",
      title: "Beginner vault",
      blurb: "Three calls instead of five, and a smaller ticket.",
      theme: { accent: "hit", tagline: "Three calls. One play-USDC." },
      schedule: { type: "always" },
      phase: "live",
      opensAt: null,
      closesAt: null,
      tag: null,
      sponsor: null,
      pool: { address: BEGINNER, stake: "1000000", roundSecs: 300, liveCalls: 3, pot: "12000000", nextLockAt: null },
    },
    {
      id: "Mega111111111111111111111111111111111111111",
      mode: "weekend_mega",
      title: "Weekend mega vault",
      blurb: "Friday evening to Sunday night.",
      theme: { accent: "brass" },
      schedule: { type: "always" },
      phase: "upcoming",
      opensAt: now() + 2 * 86_400,
      closesAt: null,
      tag: null,
      sponsor: null,
      pool: {
        address: "Mega111111111111111111111111111111111111111",
        stake: "5000000",
        roundSecs: 3600,
        liveCalls: 5,
        pot: "0",
        nextLockAt: null,
      },
    },
  ],
});

async function setup(page: Page, api: ModeApi, modes = modeList()) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await api.attach(page);
  await page.route(/\/api\/v1\/modes(\/[^/?]+)?(\?|$)/, (route) => {
    const id = new URL(route.request().url()).pathname.split("/modes/")[1];
    const one = id ? modes.items.find((m) => m.id === id) : null;
    return route.fulfill({
      status: id && !one ? 404 : 200,
      contentType: "application/json",
      json: id ? (one ?? { error: { code: "not_found", message: "No such vault mode" } }) : modes,
    });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
}

test("pick the beginner vault and lock a three-call ticket", async ({ page }) => {
  const api = new ModeApi({ funded: true });
  await setup(page, api);
  await page.goto("/play/?flags=vault_modes");
  await page.getByRole("link", { name: "Special vaults" }).click();
  await expect(page).toHaveURL(/\/play\/modes$/);
  await expect(page.getByRole("heading", { name: "Pick a vault" })).toBeVisible();
  await expect(page.getByText(/Opens in [12]d/)).toBeVisible();
  await page.getByRole("link", { name: "Play this vault" }).click();

  await expect(page).toHaveURL(new RegExp(`/play/modes/${BEGINNER}$`));
  await expect(page.getByRole("heading", { name: "Beginner vault" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set three calls" })).toBeVisible();
  const calls = page.locator(".calls > li");
  await expect(page.locator(".calls > li.is-off")).toHaveCount(2);
  await expect(page.locator(".calls > li.is-off button")).toHaveCount(0);
  for (let i = 0; i < 3; i++) await calls.nth(i).getByRole("button", { name: "Yes", exact: true }).click();
  await page.getByRole("button", { name: /Lock ticket · 1.00 play-USDC/ }).click();
  await expect(page.getByText("Locked in")).toBeVisible({ timeout: 10_000 });
  expect(api.prepared).toEqual([BEGINNER]);
  expect(api.tickets.some((t) => t.picks === 0b00111)).toBe(true);
  await expect(page.locator(".receipt .mode-badge")).toHaveText("Starter vault");
});

test("with vault_modes off there is only classic", async ({ page }) => {
  const api = new ModeApi({ funded: true });
  await setup(page, api);
  await page.goto("/play/?flags=-vault_modes");
  await expect(page.getByRole("heading", { name: "Set five calls" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Special vaults" })).toHaveCount(0);
  await page.goto("/play/modes");
  await expect(page.getByRole("heading", { name: "Pick a vault" })).toBeVisible();
  await expect(page.locator(".mode-card")).toHaveCount(1);
  await page.goto(`/play/modes/${BEGINNER}`);
  await expect(page.getByRole("heading", { name: "Set five calls" })).toBeVisible();
});

test("leaving a special vault for classic never sends the vault's round to the main pool", async ({ page }) => {
  const api = new ModeApi({ funded: true });
  await setup(page, api);
  await page.goto(`/play/modes/${BEGINNER}?flags=vault_modes`);
  await expect(page.getByRole("heading", { name: "Set three calls" })).toBeVisible();
  await page.getByRole("link", { name: "All vaults" }).click();
  await page.getByRole("link", { name: "Play classic" }).click();
  await expect(page).toHaveURL(/\/play\/?$/);

  // The beginner vault's state must not linger: classic shows five calls, never the three of the vault.
  await expect(page.getByRole("heading", { name: "Set five calls" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set three calls" })).toHaveCount(0);
  await expect(page.locator(".calls > li.is-off")).toHaveCount(0);
  const calls = page.locator(".calls > li");
  for (let i = 0; i < 5; i++) await calls.nth(i).getByRole("button", { name: "Yes", exact: true }).click();
  await page.getByRole("button", { name: /Lock ticket · 5.00 play-USDC/ }).click();
  await expect(page.getByText("Locked in")).toBeVisible({ timeout: 10_000 });
  expect(api.prepared).toEqual([]); // nothing was prepared for the beginner pool
  expect(api.pool).toBeNull();
  expect(api.tickets.some((t) => t.picks === 0b11111)).toBe(true);
});
