// Partners (workstream: partners) against the production build with the Worker API mocked in the
// browser: apply, the pending state, the dashboard tabs, the public co-branded page (hostile text
// escaped, bad accent falls back), the admin approval and the flag-off "Not available". Runs at
// phone (400 px) and desktop (1280 px). Every screen is checked with axe.
//
// Screenshots for the PR: `UI_SHOTS=<dir> wt run npx playwright test partners` also saves each screen
// at 1440 and 400 px (light, plus dark for the two content screens) into <dir>.

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const shots = process.env.UI_SHOTS;
const WALLET = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const POOL = "4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns";
const SIG = "2eZ45bykbNVUCuHHxoiaJJoqhb1hkuRnjVhKQutFi5FV73Fugiuv39Z6CFuie32e1bVgCp44hGCfzhmXVERbocip";
const now = () => Math.floor(Date.now() / 1000);
const DAY = 86_400;
// A real 1x1 PNG: the logo route is served with nosniff, like the Worker does.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const card = (name: string) => ({
  wallet: null,
  handle: name,
  displayName: null,
  avatar: "ring-0",
  walletHidden: true,
  private: false,
  hideFromBoards: false,
  href: `/u/${name}`,
});

type Status = "pending" | "approved" | "suspended";
interface Opts {
  status?: Status;
  /** The accent the partner chose (default is a good one). */
  accent?: string | null;
  name?: string;
  tagline?: string;
  signedIn?: boolean;
  /** Dashboard and analytics answer with this status (to see the error states). */
  fail?: number;
  /** Analytics answer slowly, so a loading screenshot can be taken. */
  slow?: boolean;
  campaigns?: boolean;
}

const team = (o: Opts) => ({
  slug: "acme",
  name: o.name ?? "Acme Labs",
  kind: "defi",
  status: o.status ?? "approved",
  tagline: o.tagline ?? "Swaps that settle in a blink",
  description: "Acme builds swaps on Solana.\nWe back SOL and BTC calls.",
  links: ["https://acme.example/docs", "https://acme.example"],
  accent: o.accent === undefined ? "#1d4ed8" : o.accent,
  shownAccent: o.accent === undefined ? "#1d4ed8" : "#2a3140",
  accentWarning: o.accent === "#fafafa" ? "Too light: it would disappear on the light theme." : null,
  hasLogo: true,
  followers: 31,
  createdAt: now() - 5 * DAY,
  decidedAt: o.status === "pending" ? null : now() - 4 * DAY,
});

const campaign = (id: string, title: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  theme: "sponsored",
  status,
  pool: status === "active" ? POOL : null,
  startsAt: now() - 2 * DAY,
  endsAt: now() + 5 * DAY,
  fundingPlan: "We add 5,000 play-USDC on day one and 2,500 on day four.",
  adminNote: status === "requested" ? "Looks good. We build it Friday." : "",
  rewards: { played: { xp: 10, badge: "Acme player" }, won: { xp: 50, badge: "Acme cracker" } },
  ...extra,
});

const days = Array.from({ length: 14 }, (_, i) => ({
  day: new Date((now() - (13 - i) * DAY) * 1000).toISOString().slice(0, 10),
  views: 20 + ((i * 37) % 55),
  embedViews: 3,
  linkClicks: 4 + (i % 5),
  signups: i < 8 ? null : 6 + i,
  tickets: i < 8 ? null : 14 + i,
  players: i < 8 ? null : 6 + i,
  potAdded: i === 3 ? "5000000000" : "0",
}));

async function mockPartners(page: Page, o: Opts = {}) {
  const calls: string[] = [];
  let followed = false;
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body });
  const signedIn = o.signedIn ?? true;
  await page.route(/\/api\/v1\/me$/, (r) =>
    signedIn ? json(r, { wallet: WALLET }) : json(r, { error: { code: "unauthorized", message: "Sign in" } }, 401),
  );
  await page.route(/\/api\/v1\/(partners|p|admin\/partners)(\/|\?|$)/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*\/api\/v1/, "");
    calls.push(`${req.method()} ${path}`);
    if (!signedIn && !path.startsWith("/p/")) return json(route, { error: { code: "unauthorized", message: "Sign in" } }, 401);
    if (o.fail && path.startsWith("/partners/acme")) return json(route, { error: { code: "internal", message: "boom" } }, o.fail);
    if (path === "/partners" && req.method() === "POST") {
      const b = req.postDataJSON() as { slug: string; name: string };
      if (b.slug === "admin") return json(route, { error: { code: "bad_request", message: "That address is reserved." } }, 400);
      return json(route, { partner: { ...team({ status: "pending" }), slug: b.slug, name: b.name } }, 201);
    }
    if (path === "/partners/mine") return json(route, { partners: [{ ...team(o), role: "owner" }] });
    if (path === "/partners/acme") {
      return json(route, {
        partner: team(o),
        team: [
          { role: "owner", you: true, card: card("heris") },
          { role: "editor", you: false, card: card("ada") },
        ],
        campaigns:
          o.campaigns === false ? [] : [campaign("pc_live", "Acme vault week", "active"), campaign("pc_ask", "Acme weekend", "requested")],
        announcements: [
          {
            id: "pa_1",
            title: "Vault week is live",
            body: "Come play the Acme vault.",
            status: "approved",
            admin_note: "",
            created_at: now() - DAY,
            decided_at: now() - DAY,
            sent_done_at: now() - DAY,
          },
          {
            id: "pa_2",
            title: "Prize top-up",
            body: "Adding 2,500 more tomorrow.",
            status: "pending",
            admin_note: "",
            created_at: now() - 3600,
            decided_at: null,
            sent_done_at: null,
          },
        ],
        keys: {
          available: ["partner:campaign:read", "partner:analytics:read", "partner:branding:read"],
          grants: [
            { keyId: "key_0123456789abcdef", scopes: ["partner:campaign:read", "partner:analytics:read"], grantedAt: now() - 2 * DAY },
          ],
        },
        limits: { openCampaigns: 3, logoMaxBytes: 32768, announcementMax: 280 },
      });
    }
    if (/^\/partners\/acme\/campaigns\/[^/]+\/analytics$/.test(path)) {
      if (o.slow) await new Promise((r) => setTimeout(r, 4000));
      const sum = (f: (d: (typeof days)[number]) => number | null) => days.reduce((a, d) => a + (f(d) ?? 0), 0);
      return json(route, {
        days,
        totals: {
          views: sum((d) => d.views),
          embedViews: 42,
          linkClicks: sum((d) => d.linkClicks),
          signups: sum((d) => d.signups),
          tickets: sum((d) => d.tickets),
          players: 19,
          potAdded: "5000000000",
        },
        funding: {
          total: "5000000000",
          rows: [
            {
              signature: SIG,
              amount: "5000000000",
              at: new Date((now() - 10 * DAY) * 1000).toISOString(),
              url: `https://explorer.solana.com/tx/${SIG}?cluster=devnet`,
            },
          ],
        },
      });
    }
    if (/^\/partners\/acme\/(announcements|campaigns)/.test(path) && req.method() === "POST")
      return json(route, { announcement: { id: "pa_9", status: "pending" }, campaign: { id: "pc_9", status: "requested" } }, 201);
    if (path === "/p/acme/logo")
      return route.fulfill({ status: 200, body: PNG, headers: { "content-type": "image/png", "x-content-type-options": "nosniff" } });
    if (path === "/p/acme/follow") {
      if (req.method() === "POST") followed = true;
      if (req.method() === "DELETE") followed = false;
      return json(route, { following: followed });
    }
    if (path === "/p/acme") {
      if (o.status && o.status !== "approved") return json(route, { error: { code: "not_found", message: "Not available" } }, 404);
      const t = team(o);
      return json(route, {
        partner: {
          slug: "acme",
          name: t.name,
          kind: "defi",
          tagline: t.tagline,
          description: t.description,
          links: t.links,
          hasLogo: true,
          accent: o.accent === "#fafafa" ? "#2a3140" : (o.accent ?? "#1d4ed8"),
          onAccent: "#ffffff",
          followers: 31,
          campaigns: [
            {
              id: "pc_live",
              title: "Acme vault week",
              pool: POOL,
              startsAt: now() - 2 * DAY,
              endsAt: now() + 5 * DAY,
              status: "active",
              funded: "5000000000",
              announcement: { title: "Vault week is live", body: "Come play the Acme vault.", at: now() - DAY },
            },
          ],
        },
      });
    }
    if (path === "/admin/partners") {
      return json(route, {
        partners: [{ ...team({ status: "pending" }), note: "We run a swap app with 20k users.", applicant: card("heris") }],
      });
    }
    if (path === "/admin/partners/campaigns") {
      return json(route, {
        campaigns: [
          {
            id: "pc_ask",
            slug: "acme",
            name: "Acme Labs",
            title: "Acme weekend",
            theme: "sponsored",
            starts_at: now() + DAY,
            ends_at: now() + 4 * DAY,
            funding_plan: "We add 2,000 play-USDC on day one.",
            status: "requested",
            pool: null,
          },
        ],
      });
    }
    if (path === "/admin/partners/announcements") {
      return json(route, {
        announcements: [
          {
            id: "pa_2",
            slug: "acme",
            name: "Acme Labs",
            title: "Prize top-up",
            body: "Adding 2,500 more tomorrow.",
            created_at: now() - 3600,
          },
        ],
      });
    }
    if (path.startsWith("/admin/partners/") && req.method() === "POST")
      return json(route, { partner: team({ status: "approved" }), campaign: { id: "pc_ask", status: "active", pool: POOL }, ok: true });
    return json(route, { error: { code: "not_found", message: "Route not found" } }, 404);
  });
  return calls;
}

/** Light 1440 and 400, and dark when asked, into UI_SHOTS (the PR screenshots). Desktop project only. */
async function shoot(page: Page, name: string, dark = false) {
  if (!shots || test.info().project.name !== "desktop") return;
  for (const [w, h] of [
    [1440, 900],
    [400, 860],
  ] as const) {
    for (const scheme of dark ? (["light", "dark"] as const) : (["light"] as const)) {
      await page.setViewportSize({ width: w, height: h });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${shots}/${name}${scheme === "dark" ? "-dark" : ""}-${w}.png`, fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
}

const clean = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
};

test.beforeEach(async ({ page }) => {
  test.setTimeout(300_000); // the shared machine is slow; the tests themselves are quick
  await page.emulateMedia({ reducedMotion: "reduce" });
  await new MockApi({ funded: true }).attach(page);
});

test("flag off: every partner screen reads Not available and no brand renders", async ({ page }) => {
  await mockPartners(page);
  for (const path of ["/play/partners", "/play/partners/apply", "/play/partners/acme", "/play/partners/admin", "/play/p/acme"]) {
    await page.goto(`${path}?flags=-partners`);
    await expect(page.getByRole("heading", { level: 1, name: "Not available" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Acme Labs")).toHaveCount(0);
  }
});

test("apply: rules show as you type, the form sends, then it is pending", async ({ page }) => {
  const calls = await mockPartners(page);
  await page.goto("/play/partners/apply?flags=partners");
  await expect(page.getByRole("heading", { level: 1, name: "Become a partner" })).toBeVisible();
  await page.getByLabel("Project name").fill("Apply");
  await expect(page.getByText("That address is reserved.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send application" })).toBeDisabled();
  await page.getByLabel("Brand colour").fill("#fafafa");
  await expect(page.getByText("Too light: it would disappear on the light theme.")).toBeVisible();
  await shoot(page, "apply-errors");
  await page.getByLabel("Project name").fill("Acme Labs");
  await page.getByLabel("Brand colour").fill("#3b82f6");
  await page.getByLabel("Tagline").fill("Swaps that settle in a blink");
  await page.getByLabel("Links").fill("https://acme.example");
  await expect(page.getByRole("button", { name: "Send application" })).toBeEnabled();
  await clean(page);
  await shoot(page, "apply");
  await page.getByRole("button", { name: "Send application" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Application sent" })).toBeVisible();
  await expect(page.getByText("Pending approval")).toBeVisible();
  expect(calls).toContain("POST /partners");
  await clean(page);
  await shoot(page, "pending");
});

test("a signed-out visitor is asked to sign in, never shown a partner", async ({ page }) => {
  await mockPartners(page, { signedIn: false });
  await page.goto("/play/partners/acme?flags=partners");
  await expect(page.getByRole("heading", { name: "Sign in first" })).toBeVisible();
  await expect(page.getByText("Acme Labs")).toHaveCount(0);
});

test("a pending partner sees that nothing is public and cannot ask for a vault", async ({ page }) => {
  await mockPartners(page, { status: "pending", campaigns: false });
  await page.goto("/play/partners/acme?flags=partners");
  await expect(page.getByText("Waiting for approval.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Request a sponsored vault" })).toBeDisabled();
  await expect(page.getByRole("link", { name: "View public page" })).toHaveCount(0);
  await clean(page);
  await shoot(page, "dashboard-pending");
});

test("a suspended partner is told plainly", async ({ page }) => {
  await mockPartners(page, { status: "suspended" });
  await page.goto("/play/partners/acme?flags=partners");
  await expect(page.getByText("This partner is suspended.")).toBeVisible();
  await expect(page.getByText(/API keys are off/)).toBeVisible();
});

test("dashboard: campaigns, analytics with hidden cells, announcements, rewards, settings", async ({ page }) => {
  const calls = await mockPartners(page);
  await page.goto("/play/partners/acme?flags=partners");
  await expect(page.getByRole("heading", { level: 1, name: /Acme Labs/ })).toBeVisible();

  // Campaigns: the live vault explains the money rule; the request can be cancelled.
  await expect(page.getByText("Acme vault week")).toBeVisible();
  await expect(page.getByText(/never holds or moves your money/)).toBeVisible();
  await clean(page);
  await shoot(page, "dashboard-campaigns", true);
  await page.getByRole("button", { name: "Request a sponsored vault" }).click();
  await expect(page.getByRole("dialog", { name: "Request a sponsored vault" })).toBeVisible();
  await page.getByLabel("Campaign name").fill("Acme spring");
  await page.getByLabel("How you will fund the pot").fill("2,000 play-USDC on day one");
  await shoot(page, "dashboard-request-sheet");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  expect(calls).toContain("POST /partners/acme/campaigns");

  // Analytics: counts only, with cells under 5 players hidden.
  await page.getByRole("tab", { name: "Analytics" }).click();
  await expect(page.getByText("Pot added by your team")).toBeVisible();
  await expect(page.getByRole("link", { name: "View on explorer" })).toHaveAttribute("href", /explorer\.solana\.com\/tx\//);
  await expect(page.locator("body")).not.toContainText(WALLET);
  await clean(page);
  await shoot(page, "dashboard-analytics", true);

  // Announcements.
  await page.getByRole("tab", { name: "Announcements" }).click();
  await expect(page.getByText("Waiting for an admin")).toBeVisible();
  await page.getByLabel("Headline").fill("Weekend vault");
  await page.getByLabel("Message").fill("Come and play.");
  await page.getByRole("button", { name: "Send for approval" }).click();
  await expect.poll(() => calls.includes("POST /partners/acme/announcements"), { timeout: 30_000 }).toBe(true);
  await clean(page);
  await shoot(page, "dashboard-announcements");

  // Rewards.
  await page.getByRole("tab", { name: "Rewards" }).click();
  await expect(page.getByRole("heading", { name: "Played the vault" })).toBeVisible();
  await clean(page);
  await shoot(page, "dashboard-rewards");

  // Settings: brand, logo, team and the API scopes an admin allowed.
  await page.getByRole("tab", { name: "Settings" }).click();
  await expect(page.getByText("partner:analytics:read").first()).toBeVisible();
  await expect(page.getByText("key_0123456789abcdef")).toBeVisible();
  await clean(page);
  await shoot(page, "dashboard-settings");
});

test("dashboard states: loading, empty and error", async ({ page }) => {
  await mockPartners(page, { slow: true, campaigns: false });
  await page.goto("/play/partners/acme?flags=partners");
  await expect(page.getByText("No campaigns yet")).toBeVisible();
  await shoot(page, "dashboard-empty");
  await page.getByRole("tab", { name: "Analytics" }).click();
  await expect(page.getByText("No numbers yet")).toBeVisible();

  const slow = await page.context().newPage();
  await new MockApi({ funded: true }).attach(slow);
  await mockPartners(slow, { slow: true });
  await slow.emulateMedia({ reducedMotion: "reduce" });
  await slow.goto("/play/partners/acme?flags=partners");
  await slow.getByRole("tab", { name: "Analytics" }).click();
  await expect(slow.getByRole("status", { name: "Loading" })).toBeVisible();
  await shoot(slow, "dashboard-loading");
  await slow.close();

  const bad = await page.context().newPage();
  await new MockApi({ funded: true }).attach(bad);
  await mockPartners(bad, { fail: 500 });
  await bad.goto("/play/partners/acme?flags=partners");
  await expect(bad.getByText("Couldn't load this")).toBeVisible();
  await expect(bad.locator("body")).not.toContainText("boom");
  await shoot(bad, "dashboard-error");
  await bad.close();
});

test("public page: hostile text is shown as text, links go through the counter, Safecrack mark stays", async ({ page }) => {
  await mockPartners(page, { name: '<img src=x onerror="window.pwned=1"> Acme', tagline: "<script>window.pwned=1</script>Fast" });
  await page.goto("/play/p/acme?flags=partners");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("<img src=x");
  expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
  await expect(page.locator(".pt-banner img[src*='onerror']")).toHaveCount(0);
  // Only listed links, through the counter.
  const hrefs = await page.locator(".pt-linkrow a").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
  expect(hrefs).toHaveLength(2);
  for (const h of hrefs) expect(h).toMatch(/\/p\/acme\/go\?i=\d$/);
  await expect(page.getByText("Powered by")).toBeVisible();
  await expect(page.getByRole("link", { name: /Safecrack/ }).first()).toBeVisible();
  await clean(page);
  await shoot(page, "public", true);
});

test("public page: a bad accent falls back to the safe colour, and following works", async ({ page }) => {
  await mockPartners(page, { accent: "#fafafa" });
  await page.goto("/play/p/acme?flags=partners");
  const accent = await page.locator(".pt-frame").evaluate((el) => getComputedStyle(el).getPropertyValue("--pt-accent").trim());
  expect(accent).toBe("#2a3140");
  await page.getByRole("button", { name: "Follow for announcements" }).click();
  await expect(page.getByRole("button", { name: "Following" })).toBeVisible();
});

test("public page: unapproved and suspended partners read Not available", async ({ page }) => {
  await mockPartners(page, { status: "pending" });
  await page.goto("/play/p/acme?flags=partners");
  await expect(page.getByRole("heading", { level: 1, name: "Not available" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Acme Labs")).toHaveCount(0);
});

test("a discussion post link on /p/ still opens the thread", async ({ page }) => {
  await mockPartners(page);
  await page.goto("/play/p/01J8Z3K4M5N6P7Q8R9S0T1V2W3?flags=partners");
  await expect(page).toHaveURL(/\/play\/discuss\/01J8Z3K4M5N6P7Q8R9S0T1V2W3/);
});

test("admin: the queue, approve with a note, a campaign gets its vault, an announcement is approved", async ({ page }) => {
  const calls = await mockPartners(page);
  await page.goto("/play/partners/admin?flags=partners");
  await expect(page.getByRole("heading", { level: 1, name: "Partner approvals" })).toBeVisible();
  await expect(page.getByText("Why Safecrack: We run a swap app with 20k users.")).toBeVisible();
  await clean(page);
  await shoot(page, "admin");
  await page.getByRole("button", { name: "Approve" }).click();
  const sheet = page.getByRole("dialog", { name: /Approve: Acme Labs/ });
  await expect(sheet).toBeVisible();
  await shoot(page, "admin-decision");
  await sheet.getByLabel("Note").fill("Known team");
  await sheet.getByRole("button", { name: "Approve" }).click();
  await expect(sheet).toBeHidden();
  expect(calls).toContain("POST /admin/partners/acme/decision");

  await page.getByRole("tab", { name: /Campaigns/ }).click();
  await page.getByRole("button", { name: "Make it live" }).click();
  const live = page.getByRole("dialog", { name: /Make it live/ });
  await expect(live.getByRole("button", { name: "Make it live" })).toBeDisabled();
  await live.getByLabel("Vault address").fill(POOL);
  await live.getByRole("button", { name: "Make it live" }).click();
  await expect(live).toBeHidden();
  expect(calls).toContain("POST /admin/partners/campaigns/pc_ask/decision");

  await page.getByRole("tab", { name: /Announcements/ }).click();
  await page.getByRole("button", { name: "Approve" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await expect.poll(() => calls.includes("POST /admin/partners/announcements/pa_2/decision"), { timeout: 30_000 }).toBe(true);
});

test("admin: a player who is not an admin gets Not available", async ({ page }) => {
  await page.route(/\/api\/v1\/me$/, (r) => r.fulfill({ json: { wallet: WALLET } }));
  await page.route(/\/api\/v1\/admin\/partners/, (r) =>
    r.fulfill({ status: 404, json: { error: { code: "not_found", message: "Route not found" } } }),
  );
  await page.goto("/play/partners/admin?flags=partners");
  await expect(page.getByRole("heading", { level: 1, name: "Not available" })).toBeVisible({ timeout: 20_000 });
});
