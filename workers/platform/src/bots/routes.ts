// Owned by workstream: solana-extras. POST /api/v1/bots/discord and /bots/telegram, GET
// /bots/status. Behind FEATURE_BOTS (404 when off). Unsigned or wrongly signed requests are
// refused BEFORE any D1 read or JSON parse.
import { Hono } from "hono";
import type { AppBindings } from "../lib/env";
import { errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit } from "../lib/rate-limit";
import { botsOn } from "../solana-extras/flags";
import { getBotData } from "./data";
import { handleInteraction, verifyDiscordRequest } from "./discord";
import { handleCommand, parseUpdate, secretMatches } from "./telegram";
import { setSubscribed } from "./store";

export const botRoutes = new Hono<AppBindings>();

/** Replies per chat or guild per minute (per isolate), on top of Telegram's own 20 a minute. */
export const REPLIES_PER_CHAT_PER_MINUTE = 20;
const nowSecs = () => Math.floor(Date.now() / 1000);

const allow = (key: string) => {
  try {
    localLimit(`bots:${key}`, REPLIES_PER_CHAT_PER_MINUTE, 60);
    return true;
  } catch {
    return false;
  }
};

botRoutes.use("/bots/*", async (c, next) => {
  if (!botsOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  await next();
});

describeRoute({
  method: "get",
  path: "/api/v1/bots/status",
  summary: "Which bots are connected (no secrets). The app shows 'share links only' when none is",
  tags: ["bots"],
});
botRoutes.get("/bots/status", (c) => {
  c.header("cache-control", "public, max-age=60");
  return c.json({
    discord: { interactions: Boolean(c.env.DISCORD_PUBLIC_KEY), channelWebhooks: true },
    telegram: {
      webhook: Boolean(c.env.TELEGRAM_WEBHOOK_SECRET),
      posts: Boolean(c.env.TELEGRAM_BOT_TOKEN),
      username: c.env.TELEGRAM_BOT_USERNAME ?? null,
    },
  });
});

const appLink = (c: { req: { url: string } }) => `${new URL(c.req.url).origin}/play/`;

describeRoute({
  method: "post",
  path: "/api/v1/bots/discord",
  summary: "Discord interactions endpoint (signed by Discord; slash commands /vault /pot /leaders)",
  tags: ["bots"],
});
botRoutes.post("/bots/discord", async (c) => {
  const key = c.env.DISCORD_PUBLIC_KEY;
  if (!key) return errorResponse(c, "not_found", "Route not found");
  const body = await c.req.text();
  const verdict = await verifyDiscordRequest(
    key,
    c.req.header("x-signature-ed25519"),
    c.req.header("x-signature-timestamp"),
    body,
    nowSecs(),
  );
  // Discord probes with bad signatures on purpose; it must see 401, not 200.
  if (verdict !== "ok") return c.text("invalid request signature", 401);
  const reply = await handleInteraction(body, {
    data: () => getBotData(c.env),
    allow,
    link: appLink(c),
    nowSecs: nowSecs(),
  });
  return c.json(reply as Record<string, unknown>);
});

describeRoute({
  method: "post",
  path: "/api/v1/bots/telegram",
  summary:
    "Telegram webhook (checks X-Telegram-Bot-Api-Secret-Token; /vault /pot /leaders /subscribe /stop)",
  tags: ["bots"],
});
botRoutes.post("/bots/telegram", async (c) => {
  const secret = c.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) return errorResponse(c, "not_found", "Route not found");
  if (!secretMatches(secret, c.req.header("x-telegram-bot-api-secret-token"))) {
    return c.text("forbidden", 403);
  }
  const cmd = parseUpdate(await c.req.text(), c.env.TELEGRAM_BOT_USERNAME);
  const reply = await handleCommand(cmd, {
    data: () => getBotData(c.env),
    allow,
    setSubscribed: async (chatId, on) => {
      try {
        return await setSubscribed(c.env.DB, "telegram", chatId, on);
      } catch {
        return false;
      }
    },
    link: appLink(c),
    nowSecs: nowSecs(),
  });
  // Always 200 for an authentic update, so Telegram never retries a command we chose to ignore.
  return reply ? c.json(reply) : c.body(null, 200);
});
