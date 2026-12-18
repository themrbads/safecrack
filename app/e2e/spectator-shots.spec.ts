// Spectator mode against the production build with the API mocked: a signed-out viewer opens a
// shared /watch link and sees counts, the lean rule, the reveal and the room; a vault with too few
// tickets shows no lean; flag off shows "Not available". `UI_SHOTS=dir` also saves screenshots at
// 1440 and 400 px (docs/roadmap/screenshots/spectator-events/).
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { ALICE, CHAT_LINK, ChatMock, player, VAULT_ROOM } from "./chat-mock";

// The first load of a build can be slow on a busy machine.
// chat's own message list (ul role=log) is excluded from axe: that markup belongs to chat.
test.describe.configure({ timeout: 240_000 });
expect.configure({ timeout: 20_000 });

const shots = process.env.UI_SHOTS;
const ROUND = VAULT_ROOM.slice(6);
const SIZES = [
  { name: "1440", width: 1440, height: 900 },
  { name: "400", width: 400, height: 860 },
] as const;

const leg = (label: string, yesPct: number | null, result: boolean | null = null) => ({ label, yesPct, result, off: false });
const LABELS = ["SOL ends higher", "BTC ends higher", "SOL moves 0.3%+", "BTC moves 0.3%+", "SOL beats BTC"];
const round = (extra: Record<string, unknown> = {}, lean = true) => ({
  address: ROUND,
  roundId: 42,
  pool: "Pool1111111111111111111111111111111111111",
  status: "open",
  lockTs: Math.floor(Date.now() / 1000) + 300,
  endTs: Math.floor(Date.now() / 1000) + 900,
  tickets: lean ? 38 : 4,
  players: lean ? 17 : 2,
  pot: "190000000",
  winners: null,
  share: null,
  resultMask: null,
  legs: LABELS.map((l, i) => leg(l, lean ? 40 + i * 9 : null)),
  leanShown: lean,
  ...extra,
});
const snapshot = (r = round(), recent: unknown[] = []) => ({
  target: { kind: "round", id: ROUND },
  serverTime: Date.now(),
  round: r,
  recent,
  chatRoom: VAULT_ROOM,
  livePool: r.pool,
});
const settled = () =>
  round({
    status: "settled",
    winners: 2,
    share: "95000000",
    resultMask: 0b10101,
    legs: LABELS.map((l, i) => leg(l, 40 + i * 9, i % 2 === 0)),
  });

async function open(page: Page, snap: unknown | number, flags = "chat,spectator") {
  await page.route(/\/api\/v1\/spectate\//, (r) =>
    typeof snap === "number"
      ? r.fulfill({ status: snap, json: { error: { code: snap === 404 ? "not_found" : "internal", message: "no" } } })
      : r.fulfill({ json: snap }),
  );
  await page.goto(`/play/watch/${ROUND}${CHAT_LINK(flags)}`);
}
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

test("a signed-out viewer opens a shared link and sees counts, the lean and the room", async ({ browser }) => {
  const chat = new ChatMock();
  chat.rooms.get(VAULT_ROOM)?.msgs.push({ seq: 1, id: "m1", from: ALICE, text: "SOL looks strong", at: Date.now() });
  const page = await player(await browser.newContext(), chat, null);
  await open(page, snapshot());
  await expect(page.getByRole("heading", { level: 1, name: "Watch a vault" })).toBeVisible();
  await expect(page.getByText("Tickets in")).toBeVisible();
  await expect(page.getByText("38", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: /% of tickets say YES/ }).first()).toBeVisible();
  await expect(page.getByText("SOL looks strong")).toBeVisible();
  await expect(page.getByText(/Sign in to comment/)).toBeVisible();
  await expect(page.getByRole("button", { name: "React 🔥" })).toBeDisabled();
  await noSideScroll(page);
  expect((await new AxeBuilder({ page }).exclude(".chat-list").analyze()).violations.map((v) => v.id)).toEqual([]);
  await shot(page, "watch-open");
  await shotDark(page, "watch-open");
});

test("under 10 tickets shows no crowd lean", async ({ browser }) => {
  const page = await player(await browser.newContext(), new ChatMock(), null);
  await open(page, snapshot(round({}, false)));
  await expect(page.getByText(/Crowd lean shows once at least 10 tickets/)).toBeVisible();
  await expect(page.getByRole("img", { name: /% of tickets say YES/ })).toHaveCount(0);
  await shot(page, "watch-few-tickets", "400");
});

test("a settled vault reveals each call", async ({ browser }) => {
  const page = await player(await browser.newContext(), new ChatMock(), null);
  await open(page, snapshot(settled(), [settled()]));
  await expect(page.getByRole("heading", { name: /Vault #42 Settled/ })).toBeVisible();
  await expect(page.getByText("YES", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Winners")).toBeVisible();
  await shot(page, "watch-settled");
});

test("a bad link and a server error", async ({ browser }) => {
  const page = await player(await browser.newContext(), new ChatMock(), null);
  await open(page, 404);
  await expect(page.getByText("Vault not found")).toBeVisible();
  await shot(page, "watch-missing", "400");
  const page2 = await player(await browser.newContext(), new ChatMock(), null);
  await open(page2, 500);
  await expect(page2.getByText("Couldn't load this vault")).toBeVisible({ timeout: 20_000 });
  await shot(page2, "watch-error", "400");
});

test("flag off: not available", async ({ browser }) => {
  const page = await player(await browser.newContext(), new ChatMock(), null);
  await open(page, snapshot(), "chat");
  await expect(page.getByText("Not available")).toBeVisible();
  await shot(page, "watch-flag-off", "400");
});
