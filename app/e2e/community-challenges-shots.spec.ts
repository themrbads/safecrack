// Community challenges against the production build with the API mocked: an admin of one
// community starts a versus challenge, an admin of the other accepts, a member joins; plus the
// empty, error, final and flag-off states. `UI_SHOTS=dir` saves screenshots at 1440 and 400 px.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { CHAT_LINK } from "./chat-mock";
import { MockApi } from "./mock-api";

// The first load of a build can be slow on a busy machine.
test.describe.configure({ timeout: 300_000 });
expect.configure({ timeout: 20_000 });

const shots = process.env.UI_SHOTS;
const ADMIN_A = "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti";
const ADMIN_B = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const SIZES = [
  { name: "1440", width: 1440, height: 900 },
  { name: "400", width: 400, height: 860 },
] as const;
const FLAGS = "communities,community_challenges";

const comm = (slug: string, name: string, role: string) => ({
  id: slug,
  slug,
  name,
  description: "",
  image: "crest-1",
  visibility: "public",
  joinMode: "open",
  tags: [],
  kind: "starter",
  verifiedCreator: false,
  memberCount: 12,
  myRole: role,
  myStatus: "active",
});
const person = (name: string, pct: number, hidden = false) => ({
  name,
  handle: hidden ? null : name,
  avatar: "ring-0",
  href: hidden ? null : `/u/${name}`,
  hidden,
  pct,
  rounds: 6,
});

interface State {
  viewer: string;
  status: "none" | "invited" | "live" | "final";
  joined: boolean;
}
const PRESETS = [
  { kind: "weekly", minRounds: 3, maxRounds: null, sides: 1, scope: "all", available: true, lines: ["Open to every member for 7 days."] },
  { kind: "versus", minRounds: 3, maxRounds: null, sides: 2, scope: "all", available: true, lines: ["Two communities, one window."] },
  { kind: "tournament", minRounds: 3, maxRounds: null, sides: 1, scope: "all", available: false, lines: ["Coming with tournaments."] },
];
const now = () => Math.floor(Date.now() / 1000);
const summary = (s: State) => ({
  id: "ch1",
  kind: "versus",
  title: "SOL crew vs BTC crew",
  status: s.status,
  startsAt: now() - 86_400,
  endsAt: now() + 5 * 86_400,
  host: { id: "sol", slug: "sol", name: "SOL crew" },
  sides: [
    { side: "a", label: "SOL crew", scorePct: s.status === "final" ? 68.5 : 61.2, rank: 1, joined: 14 },
    { side: "b", label: "BTC crew", scorePct: s.status === "final" ? 55 : 58.4, rank: 2, joined: 11 },
  ],
  winner: s.status === "final" ? "a" : null,
  tie: false,
  ...(s.status === "invited" ? { expiresAt: now() + 3 * 86_400, forCommunity: { id: "btc", slug: "btc", name: "BTC crew" } } : {}),
});
const view = (s: State) => ({
  ...summary(s),
  rules: ["Two communities, one window.", "A side is scored by the average of its best 10 players' calls right."],
  minRounds: 3,
  sides: [
    {
      side: "a",
      label: "SOL crew",
      community: { id: "sol", slug: "sol", name: "SOL crew" },
      invite: "accepted",
      score: 0.612,
      scorePct: 61.2,
      joined: 14,
      qualifying: 9,
      ranked: true,
      rank: 1,
      top: [person("mira", 83), person("Hidden", 71, true), person("kofi", 66)],
    },
    {
      side: "b",
      label: "BTC crew",
      community: { id: "btc", slug: "btc", name: "BTC crew" },
      invite: s.status === "invited" ? "invited" : "accepted",
      score: 0.584,
      scorePct: 58.4,
      joined: 11,
      qualifying: 3,
      ranked: false,
      rank: null,
      top: s.status === "invited" ? [] : [person("zed", 70)],
    },
  ],
  you: {
    joined: s.joined,
    side: s.joined ? "a" : null,
    canJoin: s.status === "live" && !s.joined,
    canManage: s.status === "invited" ? s.viewer === ADMIN_B : s.viewer === ADMIN_A,
  },
  host: { id: "sol", slug: "sol", name: "SOL crew" },
  updatedAt: now(),
});

async function setup(page: Page, s: State, opts: { fail?: boolean; empty?: boolean } = {}) {
  await new MockApi({ funded: true }).attach(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(/\/api\/v1\/me$/, (r) => r.fulfill({ json: { wallet: s.viewer } }));
  await page.route(/\/api\/v1\/communities\/mine$/, (r) =>
    r.fulfill({ json: { communities: s.viewer === ADMIN_A ? [comm("sol", "SOL crew", "owner")] : [comm("btc", "BTC crew", "admin")] } }),
  );
  await page.route(/\/api\/v1\/community-challenges/, async (r) => {
    const req = r.request();
    const path = new URL(req.url()).pathname.replace("/api/v1/community-challenges", "");
    if (opts.fail) return r.fulfill({ status: 500, json: { error: { code: "internal", message: "x" } } });
    if (path === "/presets") return r.fulfill({ json: { presets: PRESETS } });
    if (req.method() === "POST" && path === "") {
      s.status = "invited";
      return r.fulfill({ status: 201, json: { id: "ch1" } });
    }
    if (path === "/invitations")
      return r.fulfill({ json: { invitations: s.status === "invited" && s.viewer === ADMIN_B ? [summary(s)] : [] } });
    if (path.endsWith("/accept")) {
      s.status = "live";
      return r.fulfill({ json: { status: "live" } });
    }
    if (path.endsWith("/join")) {
      s.joined = true;
      return r.fulfill({ json: {} });
    }
    if (path === "/ch1") return r.fulfill({ json: view(s) });
    if (path === "/me" || path === "") return r.fulfill({ json: { challenges: s.status === "none" || opts.empty ? [] : [summary(s)] } });
    return r.fulfill({ status: 404, json: { error: { code: "not_found", message: "Not available" } } });
  });
}
const go = (page: Page, path: string, flags = FLAGS) => page.goto(`/play${path}${CHAT_LINK(flags)}`);
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
async function shotDark(page: Page, name: string) {
  if (!shots) return;
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    await page.screenshot({ path: `${shots}/${name}-dark-${s.name}.png`, fullPage: true });
  }
}
async function shot(page: Page, name: string, only?: "400") {
  if (!shots) return;
  for (const s of SIZES) {
    if (only && s.name !== only) continue;
    await page.setViewportSize({ width: s.width, height: s.height });
    await page.screenshot({ path: `${shots}/${name}-${s.name}.png`, fullPage: true });
  }
}

test("an admin starts a challenge, the other community accepts, a member joins", async ({ browser }) => {
  const s: State = { viewer: ADMIN_A, status: "none", joined: false };
  const a = await (await browser.newContext()).newPage();
  await setup(a, s);
  await go(a, "/challenges/c");
  await expect(a.getByRole("heading", { level: 1, name: "Challenges" })).toBeVisible();
  await expect(a.getByText("No challenges yet")).toBeVisible();
  await shot(a, "challenges-empty", "400");
  await a.getByRole("button", { name: "Start a challenge" }).first().click();
  const sheet = a.getByRole("dialog", { name: "Start a challenge" });
  await sheet.getByLabel("Kind").selectOption("versus");
  await sheet.getByLabel("Title").fill("SOL crew vs BTC crew");
  await sheet.getByLabel("Other community").fill("btc");
  await shot(a, "challenges-create", "400");
  await sheet.getByRole("button", { name: "Start challenge" }).click();
  await expect(sheet).toBeHidden();
  await expect(a.getByRole("link", { name: /SOL crew vs BTC crew/ })).toBeVisible();
  expect(await new AxeBuilder({ page: a }).analyze().then((r) => r.violations.map((v) => v.id))).toEqual([]);
  await shot(a, "challenges-list");

  // The second community's admin sees the invitation and accepts it.
  s.viewer = ADMIN_B;
  const b = await (await browser.newContext()).newPage();
  await setup(b, s);
  await go(b, "/challenges/c");
  await expect(b.getByRole("heading", { name: "Invitations" })).toBeVisible();
  await shot(b, "challenges-invitation");
  await b.getByRole("button", { name: "Accept" }).click();
  await expect(b.getByText("Live", { exact: true }).first()).toBeVisible();

  // A member of the first side opens it and joins.
  s.viewer = "7vf9Zr3RnGiHJm8jQ5b8o9nQqkpZ7tfbU2yS6FJp1Lcm";
  const m = await (await browser.newContext()).newPage();
  await setup(m, s);
  await go(m, "/challenges/c/ch1");
  await expect(m.getByRole("heading", { level: 1, name: "SOL crew vs BTC crew" })).toBeVisible();
  await expect(m.getByText("Hidden player")).toBeVisible();
  await expect(m.getByText("Needs 5 players with 3 vaults")).toBeVisible();
  await noSideScroll(m);
  expect(await new AxeBuilder({ page: m }).analyze().then((r) => r.violations.map((v) => v.id))).toEqual([]);
  await shot(m, "challenge-live");
  await shotDark(m, "challenge-live");
  await m.getByRole("button", { name: "Join challenge" }).click();
  await expect(m.getByText(/You're in/)).toBeVisible();
});

test("final result, error and flag off", async ({ browser }) => {
  const s: State = { viewer: ADMIN_B, status: "final", joined: true };
  const p = await (await browser.newContext()).newPage();
  await setup(p, s);
  await go(p, "/challenges/c/ch1");
  await expect(p.getByText("Final result")).toBeVisible();
  await expect(p.getByText("SOL crew won.")).toBeVisible();
  await shot(p, "challenge-final");

  const e = await (await browser.newContext()).newPage();
  await setup(e, s, { fail: true });
  await go(e, "/challenges/c");
  await expect(e.getByText("Couldn't load challenges")).toBeVisible({ timeout: 20_000 });
  await shot(e, "challenges-error", "400");

  const off = await (await browser.newContext()).newPage();
  await setup(off, s);
  await go(off, "/challenges/c", "communities");
  await expect(off.getByText("Community challenges is coming soon.")).toBeVisible();
  await shot(off, "challenges-flag-off", "400");
});
