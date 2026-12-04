// Communities screens against a mocked Worker API: discover, join, a private card, and the
// flag-off placeholder. Runs at 400 px (phone) and 1280 px (desktop) through the two projects.
import { expect, type Page, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const WALLET = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const card = (name: string) => ({
  wallet: WALLET,
  handle: name,
  displayName: null,
  avatar: "ring-0",
  walletHidden: false,
  private: false,
  hideFromBoards: false,
  href: `/u/${name}`,
});
const summary = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  slug: id,
  name,
  description: `${name} description`,
  image: "crest-1",
  visibility: "public",
  joinMode: "open",
  tags: ["sol"],
  kind: "starter",
  verifiedCreator: false,
  memberCount: 12,
  ...extra,
});
const pageOf = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  ...summary(id, name),
  rules: ["Be kind."],
  rulesVersion: 1,
  owner: null,
  archived: false,
  me: null,
  can: [],
  stats: null,
  chatRoomId: `community:${id}`,
  assetRoomId: null,
  pendingTransfer: null,
  restricted: false,
  ...extra,
});

async function mockCommunities(page: Page) {
  let joined = false;
  await page.route("**/api/v1/me", (r) => r.fulfill({ json: { wallet: WALLET } }));
  await page.route("**/api/v1/discover/communities*", (r) =>
    r.fulfill({
      json: { mode: "trending", communities: [summary("sol", "SOL Community"), summary("btc", "BTC Community")] },
    }),
  );
  await page.route("**/api/v1/communities/mine", (r) => r.fulfill({ json: { communities: [] } }));
  await page.route("**/api/v1/communities/secret", (r) =>
    r.fulfill({
      json: {
        community: pageOf("secret", "Secret crew", {
          visibility: "private",
          joinMode: "request",
          rules: [],
          restricted: true,
        }),
      },
    }),
  );
  await page.route("**/api/v1/communities/sol/join", (r) => {
    const body = r.request().postDataJSON() as { rulesVersion?: number };
    if (body.rulesVersion !== 1) {
      return r.fulfill({
        status: 409,
        json: {
          error: {
            code: "conflict",
            message: "Read and accept the rules first.",
            details: { problem: "rules", rules: ["Be kind."], version: 1 },
          },
        },
      });
    }
    joined = true;
    return r.fulfill({ json: { status: "active", role: "member" } });
  });
  await page.route("**/api/v1/communities/sol", (r) =>
    r.fulfill({
      json: {
        community: pageOf("sol", "SOL Community", {
          memberCount: joined ? 13 : 12,
          me: joined ? { status: "active", role: "member", notifyPref: "announcements", rulesAccepted: 1 } : null,
        }),
      },
    }),
  );
  await page.route("**/api/v1/communities/sol/announcements", (r) =>
    r.fulfill({
      json: { announcements: [{ id: 1, text: "Vault night is on", createdAt: 1_800_000_000, author: card("heris") }] },
    }),
  );
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("discover, open a community, accept the rules and join", async ({ page }) => {
  await new MockApi({ funded: true }).attach(page);
  await mockCommunities(page);
  await page.goto("/play/communities?flags=communities");
  await expect(page.getByRole("heading", { name: "Communities", level: 2 })).toBeVisible();
  await expect(page.getByText("BTC Community", { exact: true })).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);

  await page.getByRole("link", { name: /SOL Community/ }).click();
  await expect(page.getByRole("heading", { name: "SOL Community", level: 2 })).toBeVisible();
  await expect(page.getByText("Vault night is on")).toBeVisible();
  await expect(page.getByText("Be kind.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Join", exact: true })).toBeDisabled();
  await page.getByLabel("I agree to these rules").check();
  await page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(page.getByRole("button", { name: "Leave" })).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
});

test("a private community shows outsiders only its card", async ({ page }) => {
  await new MockApi({ funded: true }).attach(page);
  await mockCommunities(page);
  await page.goto("/play/c/secret?flags=communities");
  await expect(page.getByRole("heading", { name: "Secret crew", level: 2 })).toBeVisible();
  await expect(page.getByText("This community is private.")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Members" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ask to join" })).toBeVisible();
});

test("with the flag off the community link shows the placeholder", async ({ page }) => {
  await new MockApi({ funded: true }).attach(page);
  await page.goto("/play/c/sol");
  await expect(page.getByText("Communities is coming soon.")).toBeVisible();
});

test("a private community's rules come back with the join and are accepted at their version", async ({ page }) => {
  await new MockApi({ funded: true }).attach(page);
  await mockCommunities(page);
  const sent: unknown[] = [];
  await page.route("**/api/v1/communities/vip", (r) =>
    r.fulfill({
      json: {
        community: pageOf("vip", "VIP crew", {
          visibility: "private",
          joinMode: "invite",
          rules: [],
          rulesVersion: 0,
          memberCount: 0,
          chatRoomId: "",
          restricted: true,
        }),
      },
    }),
  );
  await page.route("**/api/v1/communities/vip/join", (r) => {
    const body = r.request().postDataJSON() as { rulesVersion?: number };
    sent.push(body.rulesVersion);
    if (body.rulesVersion !== 3) {
      return r.fulfill({
        status: 409,
        json: {
          error: {
            code: "conflict",
            message: "Read and accept the rules first.",
            details: { problem: "rules", rules: ["No spoilers."], version: 3 },
          },
        },
      });
    }
    return r.fulfill({ json: { status: "active", role: "member" } });
  });
  await page.goto("/play/c/vip?invite=abc&flags=communities");
  await expect(page.getByRole("heading", { name: "VIP crew", level: 2 })).toBeVisible();
  await expect(page.getByText(/members?$/)).toHaveCount(0);
  await page.getByRole("button", { name: "Accept invite", exact: true }).click();
  await expect(page.getByText("No spoilers.")).toBeVisible();
  await page.getByLabel("I agree to these rules").check();
  await page.getByRole("button", { name: "Accept invite", exact: true }).click();
  await expect.poll(() => sent.at(-1)).toBe(3);
});
