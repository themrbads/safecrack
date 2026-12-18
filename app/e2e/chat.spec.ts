// Chat journeys against the production build, with the chat server mocked (chat-mock.ts): the
// vault dock with two players, a DM request that gets accepted, reconnecting after the network
// drops, and the empty / refused / flag-off states. Runs at phone (400) and desktop (1280).

import { expect, type Page, test } from "@playwright/test";
import { ALICE, BOB, CHAT_LINK, ChatMock, player, VAULT_ROOM } from "./chat-mock";

const send = async (page: Page, text: string) => {
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

async function openDock(page: Page, tab: "vault" | "global" = "vault") {
  await page.goto(`/play/${CHAT_LINK()}`);
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  if (tab === "global") await page.getByRole("tab", { name: "Everyone" }).click();
  await expect(page.getByRole("log")).toBeVisible();
}

test("flags off: chat screens say coming soon and the vault page has no dock", async ({ browser }) => {
  const chat = new ChatMock();
  const page = await player(await browser.newContext(), chat, ALICE);
  await page.goto("/play/");
  await expect(page.locator(".calls")).toBeVisible();
  await expect(page.getByRole("button", { name: "Chat", exact: true })).toHaveCount(0);
  for (const [path, what] of [
    ["/play/chat", "Chat"],
    ["/play/messages", "Messages"],
    ["/play/messages/requests", "Message requests"],
    ["/play/groups/abc", "Groups"],
  ] as const) {
    await page.goto(path);
    await expect(page.getByText(`${what} is coming soon.`)).toBeVisible();
  }
});

test("two players talk in the vault room, with a reply", async ({ browser }) => {
  const chat = new ChatMock();
  const alice = await player(await browser.newContext(), chat, ALICE);
  const bob = await player(await browser.newContext(), chat, BOB);
  await openDock(alice);
  await openDock(bob);

  await send(alice, "anyone going yes on BTC?");
  await expect(bob.getByRole("log")).toContainText("anyone going yes on BTC?");
  // The sender's own message is echoed back from the room, not made up locally.
  await expect(alice.getByRole("log")).toContainText("anyone going yes on BTC?");
  await expect(alice.getByRole("button", { name: "Send", exact: true })).toBeDisabled();

  await bob.locator(".chat-msg", { hasText: "anyone going" }).getByRole("button", { name: "Reply" }).click();
  await expect(bob.getByText("Replying to")).toBeVisible();
  await send(bob, "yes, all five");
  await expect(alice.getByRole("log")).toContainText("yes, all five");
  await expect(alice.locator(".chat-quote")).toContainText("anyone going yes on BTC?");
  expect(chat.texts(VAULT_ROOM)).toEqual(["anyone going yes on BTC?", "yes, all five"]);
  await noSideScroll(alice);
  if (process.env.SHOTS) await alice.screenshot({ path: `${process.env.SHOTS}/dock-${test.info().project.name}.png`, fullPage: true });
});

test("the composer counts down and stops at 1,000 characters", async ({ browser }) => {
  const chat = new ChatMock();
  const alice = await player(await browser.newContext(), chat, ALICE);
  await openDock(alice, "global");
  await alice.getByLabel("Message", { exact: true }).fill("x".repeat(1_001));
  await expect(alice.locator(".chat-count")).toHaveText("-1");
  await expect(alice.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await alice.getByLabel("Message", { exact: true }).fill("x".repeat(990));
  await expect(alice.locator(".chat-count")).toHaveText("10");
});

test("a message written while the network is down goes out once when it's back", async ({ browser }) => {
  const chat = new ChatMock();
  const alice = await player(await browser.newContext(), chat, ALICE);
  const bob = await player(await browser.newContext(), chat, BOB);
  await openDock(alice);
  await openDock(bob);
  await send(alice, "first");
  await expect(bob.getByRole("log")).toContainText("first");

  chat.cut();
  await expect(alice.getByRole("status").filter({ hasText: "Reconnecting" })).toBeVisible({ timeout: 10_000 });
  await send(alice, "written offline");
  await expect(alice.getByRole("button", { name: "Sending…" })).toBeVisible();

  chat.restore();
  await expect(bob.getByRole("log")).toContainText("written offline", { timeout: 20_000 });
  await expect(alice.getByRole("button", { name: "Send", exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(alice.getByText("Reconnecting")).toHaveCount(0);
  expect(chat.texts(VAULT_ROOM)).toEqual(["first", "written offline"]);
});

test("a DM request: ask, accept, then talk live", async ({ browser }) => {
  const chat = new ChatMock();
  const alice = await player(await browser.newContext(), chat, ALICE);
  const bob = await player(await browser.newContext(), chat, BOB);

  await alice.goto(`/play/messages${CHAT_LINK()}&to=${BOB}`);
  await alice.getByLabel("Message request").fill("hi, saw you call BTC right last round");
  await alice.getByRole("button", { name: "Send request" }).click();
  await expect(alice.getByText("Request sent.")).toBeVisible();

  await bob.goto(`/play/messages/requests${CHAT_LINK()}`);
  await expect(bob.getByText("hi, saw you call BTC right last round")).toBeVisible();
  await bob.getByRole("button", { name: "Accept" }).click();
  await expect(bob.getByRole("log")).toContainText("saw you call BTC");
  await send(bob, "thanks! lucky guess");

  await alice.goto(`/play/messages${CHAT_LINK()}`);
  await alice.locator(".chat-row-link").first().click();
  await expect(alice.getByRole("log")).toContainText("thanks! lucky guess");
  await send(alice, "ha, same again?");
  await expect(bob.getByRole("log")).toContainText("same again?");
  await noSideScroll(bob);
});

test("refusals and signed-out visitors", async ({ browser }) => {
  const chat = new ChatMock();
  const visitor = await player(await browser.newContext(), chat, null);
  await visitor.goto(`/play/chat/global${CHAT_LINK()}`);
  await expect(visitor.getByText("Sign in to join the chat.")).toBeVisible();
  await expect(visitor.getByLabel("Message", { exact: true })).toHaveCount(0);

  await visitor.goto(`/play/messages${CHAT_LINK()}`);
  await expect(visitor.getByText(/Sign in to see your messages/)).toBeVisible();

  const alice = await player(await browser.newContext(), chat, ALICE);
  await alice.goto(`/play/chat/${encodeURIComponent(`dm:${"0".repeat(24)}`)}${CHAT_LINK()}`);
  await expect(alice.getByRole("heading", { name: "Not available" })).toBeVisible();

  await alice.goto(`/play/messages${CHAT_LINK()}&to=${ALICE}`);
  await expect(alice.getByLabel("Who to message")).toBeVisible();
  await expect(alice.getByRole("button", { name: "New message" })).toBeDisabled();
});

test("a hidden author stays filtered until their block is removed", async ({ browser }) => {
  const mock = new ChatMock();
  const room = mock.rooms.get("global");
  if (!room) throw new Error("The global room fixture is missing");
  const message = "an earlier message from a hidden author";
  room.msgs.push({ seq: 1, id: "global#1", from: "~abcdef012345", at: Date.now(), text: message });
  const page = await player(await browser.newContext(), mock, ALICE);
  const ref = "b_0123456789abcdef0123456789abcdef";
  let blocked = false;
  await page.route(/\/api\/v1\/blocks$/, (route) =>
    route.fulfill({ json: { blocks: blocked ? [{ ref, wallet: null, createdAt: 1 }] : [] } }),
  );
  await page.route(/\/api\/v1\/chat\/rooms\/global\/messages\/1\/block$/, (route) => {
    blocked = true;
    return route.fulfill({ json: { ok: true, ref } });
  });
  await page.route(/\/api\/v1\/blocks\/b_[a-f0-9]{32}$/, (route) => {
    expect(route.request().method()).toBe("DELETE");
    expect(route.request().url().endsWith(ref)).toBe(true);
    blocked = false;
    return route.fulfill({ json: { wallet: null, blocked: false } });
  });
  await page.route(/\/api\/v1\/me\/safety$/, (route) => route.fulfill({ json: { actions: [], appeals: [] } }));
  await page.route(/\/api\/v1\/me\/sessions$/, (route) => route.fulfill({ json: { sessions: [] } }));

  const roomUrl = `/play/chat/global${CHAT_LINK()}`;
  await page.goto(roomUrl);
  await expect(page.getByRole("log")).toContainText(message);
  await page.getByRole("button", { name: "Block", exact: true }).click();
  await expect(page.getByRole("log")).not.toContainText(message);
  await page.goto(roomUrl);
  await expect(page.getByRole("log")).not.toContainText(message);

  await page.goto(`/play/settings/safety${CHAT_LINK()}`);
  const settings = page.getByRole("region", { name: "Blocked players" });
  await expect(settings.getByText("Hidden wallet")).toBeVisible();
  await settings.getByRole("button", { name: "Unblock" }).click();
  await expect(settings.getByText("You haven't blocked anyone.")).toBeVisible();

  await page.goto(roomUrl);
  await expect(page.getByRole("log")).toContainText(message);
});
