// Developer portal: sign-in gate, register, make a key (shown once), rotate, revoke, the failure
// states (429, 500, offline, not live), the API list, the widget builder, and the flag-off page.
// The Worker's developer routes are answered in the browser (PR #50's shapes), like mock-api.ts.
// Set DEV_SCREENS=<folder> to save screenshots at 1440 and 400 px.
/// <reference types="node" />
import { mkdirSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect as baseExpect, type Page, test } from "@playwright/test";
import { handleEmbedRequest } from "../../workers/platform/src/embed/http";
import { fixture } from "./embed-harness";
import { MockApi } from "./mock-api";

// A loaded machine (several agents running browsers) needs longer than the defaults.
const expect = baseExpect.configure({ timeout: 15_000 });
test.describe.configure({ timeout: 90_000 });

const API = "http://localhost:8787/api/v1/game";
const FLAGS = "developer_portal,embed_widget";
const url = (section: string, flags = FLAGS) => `/play/developers/${section}?api=${encodeURIComponent(API)}&flags=${flags}`;
const shots = process.env.DEV_SCREENS;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => ({
  status,
  contentType: "application/json",
  headers,
  body: JSON.stringify(body),
});

interface Opts {
  signedIn?: boolean;
  registered?: boolean;
  keys?: object[];
  /** Answer every /developer/keys call with this status. */
  keysStatus?: number;
  openapi?: "ok" | "missing" | "down";
  /** Hold the /developer/me answer this long, to see the loading state. */
  delayMs?: number;
  /** Answer /developer/register with this error status and the Worker's words. */
  registerFails?: 403 | 503;
  /** Answer /developer/me with 404, the way the Worker does while the developer API is off. */
  meOff?: boolean;
}
interface Server {
  keys: Record<string, unknown>[];
  calls: string[];
  registerBody?: Record<string, unknown>;
}

const WALLET = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const aKey = (over: Record<string, unknown> = {}) => ({
  id: "k1",
  name: "Discord bot",
  kind: "test",
  prefix: "sk_test_AbCd1234",
  scopes: ["vaults:read"],
  tier: "sandbox",
  createdAt: 1_796_000_000,
  lastUsedAt: null,
  revokedAt: null,
  ...over,
});

async function mockDeveloper(page: Page, opts: Opts = {}): Promise<Server> {
  const s: Server = { keys: (opts.keys as Record<string, unknown>[]) ?? [], calls: [] };
  let registered = opts.registered ?? true;
  let n = 1;
  await page.route(/\/api\/v1\/(me|developer|public)(\/|$)/, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/v1", "");
    s.calls.push(`${req.method()} ${path}`);
    if (path === "/me")
      return route.fulfill(
        opts.signedIn === false ? json({ error: { code: "unauthorized", message: "Sign in" } }, 401) : json({ wallet: WALLET }),
      );
    if (path === "/public/openapi.json") {
      if (opts.openapi === "missing") return route.fulfill(json({ error: { code: "not_found", message: "Not found" } }, 404));
      if (opts.openapi === "down") return route.fulfill(json({}, 500));
      return route.fulfill(
        json({
          paths: {
            "/api/v1/public/health": { get: { summary: "Is the API up, and which tier is this key", tags: ["meta"] } },
            "/api/v1/public/vaults": { get: { summary: "Vaults, newest first", tags: ["vaults"], security: [{ bearer: [] }] } },
            "/api/v1/public/vaults/{roundId}": { get: { summary: "One vault", tags: ["vaults"], security: [{ bearer: [] }] } },
          },
        }),
      );
    }
    if (path === "/developer/me") {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (opts.meOff) return route.fulfill(json({ error: { code: "not_found", message: "Not found" } }, 404));
      if (!registered) return route.fulfill(json({ error: { code: "forbidden", message: "Register first" } }, 403));
      return route.fulfill(json({ developer: { name: "Acme Bots", contact: null, status: "active", acceptedTermsAt: 1 } }));
    }
    if (path === "/developer/register") {
      s.registerBody = req.postDataJSON() as Record<string, unknown>;
      if (opts.registerFails)
        return route.fulfill(
          json(
            {
              error: {
                code: "forbidden",
                message: opts.registerFails === 403 ? "Complete the human check first" : "Registration is closed",
              },
            },
            opts.registerFails,
          ),
        );
      registered = true;
      return route.fulfill(json({ developer: { name: "Acme Bots", contact: null, status: "active", acceptedTermsAt: 1 } }, 201));
    }
    if (opts.keysStatus && path.startsWith("/developer/keys"))
      return route.fulfill(
        json(
          { error: { code: "x", message: "internal detail you must not see" } },
          opts.keysStatus,
          opts.keysStatus === 429 ? { "retry-after": "30", "access-control-expose-headers": "retry-after" } : {},
        ),
      );
    if (path === "/developer/keys" && req.method() === "GET") return route.fulfill(json({ keys: s.keys }));
    if (path === "/developer/keys" && req.method() === "POST") {
      const b = req.postDataJSON() as { name: string; kind: string };
      const made = aKey({ id: `k${++n}`, name: b.name, kind: b.kind, prefix: `sk_${b.kind}_Zz9Yy8Xx` });
      s.keys.push(made);
      return route.fulfill(json({ key: `sk_${b.kind}_Zz9Yy8XxWwVvUuTtSsRrQqPpOoNnMmLlKkJjIiHhGgFf12345`, apiKey: made }, 201));
    }
    const rot = /^\/developer\/keys\/([^/]+)\/rotate$/.exec(path);
    if (rot) {
      const old = s.keys.find((k) => k.id === rot[1]);
      if (old) old.revokedAt = Math.floor(Date.now() / 1000) + 86_400;
      const made = aKey({ id: `k${++n}`, name: old?.name, prefix: "sk_test_NewNew99" });
      s.keys.push(made);
      return route.fulfill(json({ key: "sk_test_NewNew99AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", apiKey: made }, 201));
    }
    const del = /^\/developer\/keys\/([^/]+)$/.exec(path);
    if (del && req.method() === "DELETE") {
      const k = s.keys.find((x) => x.id === del[1]);
      if (k) k.revokedAt = Math.floor(Date.now() / 1000) - 1;
      return route.fulfill({ status: 204 });
    }
    return route.fulfill(json({ error: { code: "not_found", message: "Not found" } }, 404));
  });
  return s;
}

async function setup(page: Page, scheme: "light" | "dark" = "light") {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await new MockApi({ funded: true }).attach(page);
  // The Worker serves the widget's frame page and data; vite preview does not, so answer them here
  // with the real frame-page code and the harness's sample vault.
  await page.route(/\/embed\/vault(\?|$)/, async (route) => {
    const res = await handleEmbedRequest(new Request(route.request().url()) as Parameters<typeof handleEmbedRequest>[0], {
      FEATURE_EMBED: "on",
    });
    if (!res) return route.fallback();
    return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
  });
  await page.route(/\/api\/v1\/embed\/vault/, (route) => route.fulfill(json(fixture("ok"))));
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
}

async function axe(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

test("with the flag off the portal is the placeholder", async ({ page }) => {
  await setup(page);
  await mockDeveloper(page);
  await page.goto(url("keys", "-developer_portal"));
  await expect(page.getByText("The developer portal is coming soon.")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Keys" })).toHaveCount(0);
});

test("register, make a key that is shown once, rotate it, revoke it", async ({ page }) => {
  await setup(page);
  const s = await mockDeveloper(page, { registered: false });
  await page.goto(url("keys"));

  await page.getByLabel("Name or project").fill("Acme Bots");
  await expect(page.getByRole("button", { name: "Register" })).toBeDisabled();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page.getByRole("heading", { name: "API keys" })).toBeVisible();
  await expect(page.getByText("No keys yet")).toBeVisible();

  await page.getByRole("button", { name: "Make a key" }).click();
  const make = page.getByRole("dialog", { name: "Make a key" });
  await expect(make.getByRole("button", { name: "Make key" })).toBeDisabled();
  await make.getByLabel("What is it for?").fill("Discord bot");
  await make.getByRole("button", { name: "Make key" }).click();

  const reveal = page.getByRole("dialog", { name: "Copy your key now" });
  await expect(reveal.getByText(/^sk_test_Zz9Yy8Xx/)).toBeVisible();
  await reveal.getByRole("button", { name: "I have saved it" }).click();
  // The whole key is gone for good; only the prefix is in the list.
  await expect(page.getByText(/sk_test_Zz9Yy8XxWwVv/)).toHaveCount(0);
  await expect(page.getByText("sk_test_Zz9Yy8Xx…")).toBeVisible();

  await page.getByRole("button", { name: "Rotate" }).click();
  await page.getByRole("dialog", { name: "Rotate this key?" }).getByRole("button", { name: "Rotate" }).click();
  await expect(page.getByRole("dialog", { name: "Copy your key now" }).getByText(/^sk_test_NewNew99/)).toBeVisible();
  await page.getByRole("button", { name: "I have saved it" }).click();
  await expect(page.getByText(/^ends /)).toBeVisible();

  await page.getByRole("button", { name: "Revoke" }).last().click();
  await page.getByRole("dialog", { name: "Revoke this key?" }).getByRole("button", { name: "Revoke key" }).click();
  await expect(page.getByText("revoked")).toBeVisible();
  expect(s.calls).toContain("POST /developer/register");
  // This build has no Turnstile site key, so no token is sent; the unit tests cover the token itself.
  expect(s.registerBody).toEqual({ name: "Acme Bots", acceptTerms: true });
  await noSideScroll(page);
  await axe(page);
});

test("a refused human check is explained and can be tried again", async ({ page }) => {
  await setup(page);
  const s = await mockDeveloper(page, { registered: false, registerFails: 403 });
  await page.goto(url("keys"));
  await page.getByLabel("Name or project").fill("Acme Bots");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page.getByText("Complete the human check first")).toBeVisible();
  await expect(page.getByRole("button", { name: "Register" })).toBeEnabled();
  expect(s.calls.filter((c) => c === "POST /developer/register")).toHaveLength(1);
});

test("while the developer API is off, keys say so instead of offering a form", async ({ page }) => {
  await setup(page);
  await mockDeveloper(page, { meOff: true });
  await page.goto(url("keys"));
  await expect(page.getByRole("heading", { name: "Keys are not open yet" })).toBeVisible();
  await expect(page.getByLabel("Name or project")).toHaveCount(0);
});

test("keyboard: tab reaches every control with a visible focus, and a dialog traps and returns focus", async ({ page }) => {
  await setup(page);
  await mockDeveloper(page, { keys: [aKey()] });
  await page.goto(url("keys"));
  await expect(page.getByRole("button", { name: "Make a key" })).toBeVisible();

  // Walk the page: every stop must show a focus ring (outline or ring shadow), and the walk must reach the key actions.
  const stops: string[] = [];
  for (let i = 0; i < 24; i++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const ring = (cs.outlineStyle !== "none" && Number.parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== "none";
      return { name: el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 30) || el.tagName, ring };
    });
    if (!stop) break;
    expect(stop.ring, `no focus ring on "${stop.name}"`).toBe(true);
    stops.push(stop.name);
  }
  expect(stops).toEqual(expect.arrayContaining(["Make a key", "Rotate", "Revoke"]));

  // A dialog: focus moves in, stays in, and goes back to the button that opened it.
  const opener = page.getByRole("button", { name: "Make a key" });
  await opener.focus();
  await page.keyboard.press("Enter");
  const dlg = page.getByRole("dialog", { name: "Make a key" });
  await expect(dlg).toBeVisible();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();
  await expect(opener).toBeFocused();
});

test("keys ask you to sign in first", async ({ page }) => {
  await setup(page);
  await mockDeveloper(page, { signedIn: false });
  await page.goto(url("keys"));
  await expect(page.getByRole("heading", { name: "Sign in to make keys" })).toBeVisible();
});

test("a busy server and a broken one get plain words, never the server's own text", async ({ page }) => {
  await setup(page);
  await mockDeveloper(page, { keysStatus: 429, keys: [aKey()] });
  await page.goto(url("keys"));
  await expect(page.getByText("Too many requests. Try again in 30 seconds.")).toBeVisible();

  const second = await page.context().newPage();
  await setup(second);
  await mockDeveloper(second, { keysStatus: 500 });
  await second.goto(url("keys"));
  await expect(second.getByText("Safecrack had a problem on its side. Try again in a minute.")).toBeVisible();
  await expect(second.getByText("internal detail")).toHaveCount(0);
  await expect(second.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("the API list reads the server's document, and says so when the API is not on", async ({ page }) => {
  await setup(page);
  await mockDeveloper(page);
  await page.goto(url("docs"));
  await expect(page.getByText("/api/v1/public/vaults/{roundId}")).toBeVisible();
  await page.getByLabel("Search calls").fill("zzz");
  await expect(page.getByText("No call matches")).toBeVisible();
  await page.getByLabel("Search calls").fill("health");
  await expect(page.getByText("/api/v1/public/health")).toBeVisible();
  await expect(page.getByText("/api/v1/public/vaults", { exact: true })).toHaveCount(0);

  const off = await page.context().newPage();
  await setup(off);
  await mockDeveloper(off, { openapi: "missing" });
  await off.goto(url("docs"));
  await expect(off.getByText("The public API is not switched on yet")).toBeVisible();

  const down = await page.context().newPage();
  await setup(down);
  await mockDeveloper(down, { openapi: "down" });
  await down.goto(url("docs"));
  await expect(down.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("the widget builder checks each field and writes the snippet", async ({ page }) => {
  await setup(page);
  await mockDeveloper(page);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"])
    .catch(() => {});
  await page.goto(url("embed"));
  const snippet = page.locator(".ui-code pre").first();
  await expect(snippet).toContainText('data-safecrack="vault"');
  await expect(snippet).toContainText("/embed.js");

  await page.getByLabel("Accent colour").fill("nope");
  await expect(page.getByText("Use six hex digits")).toBeVisible();
  await expect(snippet).not.toContainText("data-accent");
  await page.getByLabel("Accent colour").fill("#E0B04A");
  await expect(snippet).toContainText('data-accent="#e0b04a"');
  await page.getByLabel("Your name").fill("Sol Weekly");
  await expect(snippet).toContainText('data-brand="Sol Weekly"');
  await page.getByLabel("Layout").selectOption("compact");
  // Compact is the default, so it is left out of the snippet.
  await expect(snippet).not.toContainText("data-layout");
  await expect(page.getByTitle("Widget preview")).not.toHaveAttribute("src", /layout=/);
  await noSideScroll(page);
  await axe(page);
});

test("the widget tab only shows with its own flag", async ({ page }) => {
  await setup(page);
  await mockDeveloper(page);
  await page.goto(url("start", "developer_portal,-embed_widget"));
  await expect(page.getByRole("tab", { name: "Start" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Widget" })).toHaveCount(0);
  await page.goto(url("embed", "developer_portal,-embed_widget"));
  await expect(page).toHaveURL(/developers\/start/);
});

for (const section of ["start", "limits", "examples", "help"])
  test(`${section} is readable and passes the accessibility check`, async ({ page }) => {
    await setup(page);
    await mockDeveloper(page);
    await page.goto(url(section));
    await expect(page.getByRole("heading", { level: 1, name: "Developers" })).toBeVisible();
    await noSideScroll(page);
    await axe(page);
  });

test.describe("screenshots", () => {
  test.skip(!shots, "set DEV_SCREENS=<folder> to save screenshots");
  const sizes = [
    { name: "1440", width: 1440, height: 900 },
    { name: "400", width: 400, height: 860 },
  ];
  // dark: also saved in dark (content screens, both sizes). The rest are light only, as the checklist asks.
  const screens: { name: string; section: string; opts: Opts; wait: string; dark?: boolean }[] = [
    { name: "start", section: "start", opts: {}, wait: "Get going in three steps", dark: true },
    { name: "keys-loading", section: "keys", opts: { delayMs: 4000 }, wait: "Loading your developer account" },
    { name: "keys-empty", section: "keys", opts: {}, wait: "No keys yet" },
    {
      name: "keys-list",
      section: "keys",
      opts: {
        keys: [
          aKey(),
          aKey({ id: "k9", name: "Dashboard", kind: "live", prefix: "sk_live_Qw3Er4Ty", tier: "free", lastUsedAt: 1_796_100_000 }),
        ],
      },
      wait: "Dashboard",
      dark: true,
    },
    { name: "keys-register", section: "keys", opts: { registered: false }, wait: "Become a developer", dark: true },
    {
      name: "keys-register-refused",
      section: "keys",
      opts: { registered: false, registerFails: 403 },
      wait: "Complete the human check first",
    },
    { name: "keys-signed-out", section: "keys", opts: { signedIn: false }, wait: "Sign in to make keys" },
    { name: "keys-busy", section: "keys", opts: { keysStatus: 429 }, wait: "Slow down a moment" },
    { name: "keys-error", section: "keys", opts: { keysStatus: 500 }, wait: "Couldn't load your account" },
    { name: "keys-off", section: "keys", opts: { meOff: true }, wait: "Keys are not open yet" },
    { name: "api", section: "docs", opts: {}, wait: "API reference", dark: true },
    { name: "api-off", section: "docs", opts: { openapi: "missing" }, wait: "The public API is not switched on yet" },
    { name: "widget", section: "embed", opts: {}, wait: "Widget builder", dark: true },
    { name: "limits", section: "limits", opts: {}, wait: "When you go over", dark: true },
    { name: "examples", section: "examples", opts: {}, wait: "Vault watcher (Node)", dark: true },
    { name: "help", section: "help", opts: {}, wait: "You see", dark: true },
  ];
  for (const sc of screens)
    for (const scheme of sc.dark ? (["light", "dark"] as const) : (["light"] as const))
      for (const size of sizes)
        test(`${sc.name} at ${size.name} ${scheme}`, async ({ page }) => {
          mkdirSync(shots as string, { recursive: true });
          await page.setViewportSize({ width: size.width, height: size.height });
          await setup(page, scheme);
          await mockDeveloper(page, sc.opts);
          await page.goto(url(sc.section));
          if (sc.opts.registerFails) {
            await page.getByLabel("Name or project").fill("Acme Bots");
            await page.getByRole("checkbox").check();
            await page.getByRole("button", { name: "Register" }).click();
          }
          if (sc.name.endsWith("-loading")) await expect(page.getByRole("status", { name: sc.wait }).first()).toBeVisible();
          else await expect(page.getByText(sc.wait).first()).toBeVisible();
          await page.waitForTimeout(400);
          await page.screenshot({ path: `${shots}/developers-${sc.name}-${size.name}-${scheme}.png`, fullPage: true });
        });
});
