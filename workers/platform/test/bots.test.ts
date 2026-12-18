// Discord and Telegram bots (workstream: solana-extras): signatures, replay, commands, privacy,
// subscriptions, result posts, flags.
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetBotData } from "../src/bots/data";
import { DISCORD_WEBHOOK_RE, MAX_SKEW_SECS, verifyDiscordRequest } from "../src/bots/discord";
import { announceSettled, botsJob, isBotsTick, type SendFn } from "../src/bots/job";
import { MAX_SUBSCRIBED, setSubscribed } from "../src/bots/store";
import { parseUpdate, secretMatches } from "../src/bots/telegram";
import type { Env } from "../src/lib/env";
import { CRYPTO_POOL } from "../src/lib/game/deployment";
import { resetLocalLimits } from "../src/lib/rate-limit";
import { periodAt } from "../src/leaderboards/periods";
import { clearCardCache } from "../src/profiles/cards";
import { apiWith } from "./extras-helpers";
import { randomAddress, randomSignature } from "./helpers";

const NOW = () => Math.floor(Date.now() / 1000);
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

const pair = (await crypto.subtle.generateKey("Ed25519", true, [
  "sign",
  "verify",
])) as CryptoKeyPair;
const PUBLIC_KEY = hex(
  new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
);
async function sign(timestamp: string, body: string, key = pair.privateKey) {
  return hex(
    new Uint8Array(
      await crypto.subtle.sign("Ed25519", key, new TextEncoder().encode(timestamp + body)),
    ),
  );
}

/** An env whose database throws on any use: proves a request was refused before touching D1. */
const noDb = new Proxy({} as D1Database, {
  get() {
    throw new Error("D1 was touched");
  },
});

const ON = {
  FEATURE_BOTS: "on",
  DISCORD_PUBLIC_KEY: PUBLIC_KEY,
  TELEGRAM_WEBHOOK_SECRET: "tg-secret_1",
};

async function discordPost(
  body: unknown,
  opts: { ts?: string; sig?: string; overrides?: Partial<Env> } = {},
) {
  const raw = JSON.stringify(body);
  const ts = opts.ts ?? String(NOW());
  const sig = opts.sig ?? (await sign(ts, raw));
  return apiWith("/api/v1/bots/discord", { ...ON, ...opts.overrides } as Partial<Env>, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signature-ed25519": sig,
      "x-signature-timestamp": ts,
    },
    body: raw,
  });
}
const telegramPost = (
  body: unknown,
  secret: string | null = "tg-secret_1",
  overrides: Partial<Env> = {},
) =>
  apiWith("/api/v1/bots/telegram", { ...ON, ...overrides } as Partial<Env>, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}),
    },
    body: JSON.stringify(body),
  });
const cmd = (text: string, chat = 1234) => ({
  update_id: 1,
  message: {
    message_id: 1,
    chat: { id: chat, type: "private" },
    text,
    entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0]?.length ?? 0 }],
  },
});

const HIDDEN = randomAddress();
const SHOWN = randomAddress();

beforeEach(async () => {
  vi.restoreAllMocks();
  resetLocalLimits();
  resetBotData();
  clearCardCache();
  const week = periodAt("week", NOW()).key;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM bot_chats"),
    env.DB.prepare("DELETE FROM rounds"),
    env.DB.prepare("DELETE FROM pools"),
    env.DB.prepare("DELETE FROM board_entries"),
    env.DB.prepare("DELETE FROM profiles"),
    env.DB.prepare(
      `INSERT INTO pools (address, pool_id, creator, kind, mint, vault, stake, poster_cut_bps, round_secs,
         price_window_secs, valve_rounds, n_feeds, resolver, first_lock_ts, legs, carry, created_sig, created_slot)
       VALUES (?, 2, ?, 0, ?, ?, 5000000, 500, 900, 180, 8, 2, ?, 1, '[]', 10000000, ?, 1)`,
    ).bind(
      CRYPTO_POOL,
      randomAddress(),
      randomAddress(),
      randomAddress(),
      randomAddress(),
      randomSignature(),
    ),
    env.DB.prepare(
      `INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts, state, tickets, pick_counts)
       VALUES (?, ?, 7, ?, ?, 0, 3, '[]')`,
    ).bind(randomAddress(), CRYPTO_POOL, NOW() + 600, NOW() + 1500),
    env.DB.prepare(
      `INSERT INTO profiles (wallet, handle, handle_key, wallet_visibility, profile_visibility, created_at, updated_at)
       VALUES (?, 'quietfox', 'quietfox', 'hidden', 'public', 1, 1), (?, 'loudbear', 'loudbear', 'public', 'public', 1, 1)`,
    ).bind(HIDDEN, SHOWN),
    ...[
      [HIDDEN, 0.9],
      [SHOWN, 0.8],
    ].map(([w, s]) =>
      env.DB.prepare(
        `INSERT INTO board_entries (scope, period_key, metric, wallet, score, calls, correct, tickets, perfect, streak, updated_at)
         VALUES ('global', ?, 'accuracy', ?, ?, 50, 40, 20, 1, 1, 1)`,
      ).bind(week, w, s),
    ),
  ]);
});

describe("Discord signature check", () => {
  const body = '{"type":1}';
  it("accepts a good signature", async () => {
    const ts = String(NOW());
    expect(await verifyDiscordRequest(PUBLIC_KEY, await sign(ts, body), ts, body, NOW())).toBe(
      "ok",
    );
  });
  it("refuses a signature from another key, a changed body, and junk", async () => {
    const other = (await crypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const ts = String(NOW());
    expect(
      await verifyDiscordRequest(
        PUBLIC_KEY,
        await sign(ts, body, other.privateKey),
        ts,
        body,
        NOW(),
      ),
    ).toBe("bad_signature");
    expect(
      await verifyDiscordRequest(PUBLIC_KEY, await sign(ts, body), ts, '{"type":2}', NOW()),
    ).toBe("bad_signature");
    for (const junk of [undefined, "", "zz", "ab".repeat(10)]) {
      expect(await verifyDiscordRequest(PUBLIC_KEY, junk, ts, body, NOW())).toBe("bad_signature");
    }
    expect(await verifyDiscordRequest("not-a-key", await sign(ts, body), ts, body, NOW())).toBe(
      "bad_signature",
    );
  });
  it("refuses a replayed (old or future) timestamp even with a valid signature", async () => {
    for (const skew of [-(MAX_SKEW_SECS + 5), MAX_SKEW_SECS + 5]) {
      const ts = String(NOW() + skew);
      expect(await verifyDiscordRequest(PUBLIC_KEY, await sign(ts, body), ts, body, NOW())).toBe(
        "stale",
      );
    }
  });
});

describe("POST /api/v1/bots/discord", () => {
  it("answers PING with PONG", async () => {
    const res = await discordPost({ type: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 1 });
  });
  it("refuses unsigned, badly signed and replayed requests with 401, before any D1 read", async () => {
    const attempts = [
      discordPost({ type: 1 }, { sig: "00".repeat(64), overrides: { DB: noDb } }),
      apiWith("/api/v1/bots/discord", { ...ON, DB: noDb } as Partial<Env>, {
        method: "POST",
        body: '{"type":1}',
      }),
      (async () => {
        const raw = JSON.stringify({ type: 1 });
        const ts = String(NOW() - 3_600);
        return discordPost({ type: 1 }, { ts, sig: await sign(ts, raw), overrides: { DB: noDb } });
      })(),
    ];
    for (const res of await Promise.all(attempts)) expect(res.status).toBe(401);
  });
  it("runs /vault as an embed with the pot, and /leaders without any wallet", async () => {
    const v = (await (
      await discordPost({ type: 2, guild_id: "g1", data: { name: "vault" } })
    ).json()) as {
      type: number;
      data: { embeds: { description: string }[] };
    };
    expect(v.type).toBe(4);
    expect(v.data.embeds[0]?.description).toContain("Vault #7 is open");
    expect(v.data.embeds[0]?.description).toContain("25 play-USDC"); // 3 tickets x 5 + 10 carry
    const l = await (
      await discordPost({ type: 2, guild_id: "g1", data: { name: "leaders" } })
    ).text();
    expect(l).toContain("loudbear");
    expect(l).toContain("quietfox"); // handle only
    expect(l).not.toContain(HIDDEN);
    expect(l).not.toContain(SHOWN);
  });
  it("rate limits one guild and says so privately", async () => {
    let last: { data: { content?: string; flags?: number } } | undefined;
    for (let i = 0; i < 22; i++)
      last = (await (
        await discordPost({ type: 2, guild_id: "busy", data: { name: "pot" } })
      ).json()) as typeof last;
    expect(last?.data.flags).toBe(64);
    expect(last?.data.content).toContain("Slow down");
  });
  it("answers 404 with the flag off or no public key", async () => {
    expect((await discordPost({ type: 1 }, { overrides: { FEATURE_BOTS: "off" } })).status).toBe(
      404,
    );
    expect(
      (await discordPost({ type: 1 }, { overrides: { DISCORD_PUBLIC_KEY: undefined } })).status,
    ).toBe(404);
  });
});

describe("Telegram", () => {
  it("compares the secret header in constant time terms (only equal strings match)", () => {
    expect(secretMatches("abc", "abc")).toBe(true);
    for (const bad of ["abd", "ab", "abcd", "", null, undefined])
      expect(secretMatches("abc", bad)).toBe(false);
    expect(secretMatches(undefined, "abc")).toBe(false);
  });
  it("parses commands, strips @bot, ignores other bots and plain text", () => {
    expect(parseUpdate(JSON.stringify(cmd("/Vault")))).toEqual({
      kind: "command",
      chatId: "1234",
      name: "vault",
    });
    expect(parseUpdate(JSON.stringify(cmd("/pot@SafecrackBot")), "safecrackbot")).toMatchObject({
      name: "pot",
    });
    expect(parseUpdate(JSON.stringify(cmd("/pot@OtherBot")), "safecrackbot")).toEqual({
      kind: "ignore",
    });
    expect(parseUpdate(JSON.stringify({ message: { text: "hello", chat: { id: 1 } } }))).toEqual({
      kind: "ignore",
    });
    expect(parseUpdate("not json")).toEqual({ kind: "ignore" });
  });
  it("refuses a missing or wrong secret with 403, before any D1 read", async () => {
    for (const secret of [null, "wrong", "tg-secret_"]) {
      expect((await telegramPost(cmd("/vault"), secret, { DB: noDb })).status).toBe(403);
    }
  });
  it("replies to /vault in the webhook response, with no wallet in /leaders", async () => {
    const res = await telegramPost(cmd("/vault"));
    const body = (await res.json()) as { method: string; chat_id: number; text: string };
    expect(body).toMatchObject({ method: "sendMessage", chat_id: 1234 });
    expect(body.text).toContain("Vault #7 is open");
    const lead = (await (await telegramPost(cmd("/leaders"))).json()) as { text: string };
    expect(lead.text).toContain("1. quietfox");
    expect(lead.text).not.toContain(HIDDEN);
    expect(lead.text).not.toContain(SHOWN);
  });
  it("/subscribe and /stop toggle the chat, and an unknown command gets an empty 200", async () => {
    await telegramPost(cmd("/subscribe", 55));
    expect(
      (
        await env.DB.prepare("SELECT subscribed FROM bot_chats WHERE chat_id = '55'").first<{
          subscribed: number;
        }>()
      )?.subscribed,
    ).toBe(1);
    await telegramPost(cmd("/stop", 55));
    expect(
      (
        await env.DB.prepare("SELECT subscribed FROM bot_chats WHERE chat_id = '55'").first<{
          subscribed: number;
        }>()
      )?.subscribed,
    ).toBe(0);
    const res = await telegramPost(cmd("/whatever"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });
  it("stays quiet past 20 replies a minute in one chat", async () => {
    let last = "x";
    for (let i = 0; i < 22; i++) last = await (await telegramPost(cmd("/pot", 9))).text();
    expect(last).toBe("");
  });
  it("answers 404 with the flag off or no secret", async () => {
    expect((await telegramPost(cmd("/vault"), "tg-secret_1", { FEATURE_BOTS: "off" })).status).toBe(
      404,
    );
    expect(
      (await telegramPost(cmd("/vault"), "x", { TELEGRAM_WEBHOOK_SECRET: undefined })).status,
    ).toBe(404);
  });
  it("caps subscribed chats", async () => {
    await env.DB.batch(
      Array.from({ length: MAX_SUBSCRIBED }, (_, i) =>
        env.DB.prepare(
          "INSERT INTO bot_chats (platform, chat_id, subscribed, created_at) VALUES ('telegram', ?, 1, 1)",
        ).bind(`c${i}`),
      ),
    );
    expect(await setSubscribed(env.DB, "telegram", "new", true)).toBe(false);
    expect(await setSubscribed(env.DB, "telegram", "c1", true)).toBe(true);
    expect(await setSubscribed(env.DB, "telegram", "c1", false)).toBe(true);
  });
});

describe("result posts", () => {
  async function settled(minsAgo = 1) {
    const addr = randomAddress();
    await env.DB.prepare(
      `INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts, state, pot, winners, tickets, pick_counts, closed_at)
       VALUES (?, ?, 8, 1, 2, 1, 15000000, 0, 3, '[]', ?)`,
    )
      .bind(addr, CRYPTO_POOL, NOW() - minsAgo * 60)
      .run();
    return addr;
  }
  const sub = (id: string) => setSubscribed(env.DB, "telegram", id, true);

  it("posts once per vault per chat, never twice", async () => {
    const round = await settled();
    await sub("a");
    await sub("b");
    const send = vi.fn<SendFn>(async () => "ok");
    const env2 = { DB: env.DB, TELEGRAM_BOT_TOKEN: "t" };
    expect(await announceSettled(env2, NOW(), "https://x/play/", send)).toEqual({
      posted: 2,
      gone: 0,
      skipped: 0,
    });
    expect(await announceSettled(env2, NOW(), "https://x/play/", send)).toEqual({
      posted: 0,
      gone: 0,
      skipped: 0,
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[2]).toContain(
      "No perfect ticket, so the pot rolls over. Pot 15 play-USDC.",
    );
    expect(
      (
        await env.DB.prepare("SELECT last_round FROM bot_chats WHERE chat_id = 'a'").first<{
          last_round: string;
        }>()
      )?.last_round,
    ).toBe(round);
  });
  it("unsubscribes a chat that blocked the bot and retries one that failed", async () => {
    await settled();
    await sub("blocked");
    await sub("flaky");
    const send = vi.fn<SendFn>(async (_t, chat) => (chat === "blocked" ? "gone" : "retry"));
    const r = await announceSettled({ DB: env.DB, TELEGRAM_BOT_TOKEN: "t" }, NOW(), "", send);
    expect(r).toEqual({ posted: 0, gone: 1, skipped: 1 });
    const rows = await env.DB.prepare(
      "SELECT chat_id, subscribed, last_round FROM bot_chats ORDER BY chat_id",
    ).all<{ chat_id: string; subscribed: number; last_round: string | null }>();
    expect(rows.results).toEqual([
      { chat_id: "blocked", subscribed: 0, last_round: null },
      { chat_id: "flaky", subscribed: 1, last_round: null },
    ]);
  });
  it("marks the chats already sent when a later send throws, so the next tick does not repost", async () => {
    const round = await settled();
    for (const id of ["a", "b", "c"]) await sub(id);
    const sent: string[] = [];
    const boom = vi.fn<SendFn>(async (_t, chat) => {
      if (chat === "c") throw new Error("network down");
      sent.push(chat);
      return "ok";
    });
    const env2 = { DB: env.DB, TELEGRAM_BOT_TOKEN: "t" };
    // Same tick seed, so the throwing chat is last in a stable order for both runs below.
    const first = await announceSettled(env2, NOW(), "", boom);
    expect(first.posted).toBe(sent.length);
    const marked = await env.DB.prepare(
      "SELECT chat_id FROM bot_chats WHERE last_round = ? ORDER BY chat_id",
    )
      .bind(round)
      .all<{ chat_id: string }>();
    expect(marked.results.map((r) => r.chat_id).sort()).toEqual([...sent].sort());
    const ok = vi.fn<SendFn>(async () => "ok");
    await announceSettled(env2, NOW(), "", ok);
    for (const [, chat] of ok.mock.calls) expect(sent).not.toContain(chat);
  });
  it("sends at most 3 chats a tick, and nothing without a token or for an old vault", async () => {
    await settled();
    for (const id of ["1", "2", "3", "4", "5"]) await sub(id);
    const send = vi.fn<SendFn>(async () => "ok");
    expect(
      (await announceSettled({ DB: env.DB, TELEGRAM_BOT_TOKEN: "t" }, NOW(), "", send)).posted,
    ).toBe(3);
    expect(await announceSettled({ DB: env.DB }, NOW(), "", send)).toEqual({
      posted: 0,
      gone: 0,
      skipped: 0,
    });
    await env.DB.prepare("DELETE FROM rounds WHERE state = 1").run();
    await settled(60);
    expect(
      (await announceSettled({ DB: env.DB, TELEGRAM_BOT_TOKEN: "t" }, NOW(), "", send)).posted,
    ).toBe(0);
  });
  it("the cron job needs the flag, a token and minute % 5 === 3", async () => {
    expect([2, 3, 8].map((m) => isBotsTick(Date.UTC(2026, 11, 6, 12, m)))).toEqual([
      false,
      true,
      true,
    ]);
    const spy = vi.spyOn(globalThis, "fetch");
    await botsJob.run(
      { ...env, FEATURE_BOTS: "off", TELEGRAM_BOT_TOKEN: "t" },
      {} as ExecutionContext,
      Date.UTC(2026, 11, 6, 12, 3),
    );
    await botsJob.run(
      { ...env, FEATURE_BOTS: "on", TELEGRAM_BOT_TOKEN: undefined },
      {} as ExecutionContext,
      Date.UTC(2026, 11, 6, 12, 3),
    );
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("Discord channel webhooks", () => {
  it("accepts only discord.com webhook URLs of the real shape", () => {
    const id = "123456789012345678";
    const token = "a".repeat(40);
    expect(DISCORD_WEBHOOK_RE.test(`https://discord.com/api/webhooks/${id}/${token}`)).toBe(true);
    for (const bad of [
      `http://discord.com/api/webhooks/${id}/${token}`,
      `https://discord.com.evil.test/api/webhooks/${id}/${token}`,
      `https://evil.test/https://discord.com/api/webhooks/${id}/${token}`,
      `https://discord.com/api/webhooks/${id}/${token}?x=1`,
      `https://discord.com/api/webhooks/abc/${token}`,
    ]) {
      expect(DISCORD_WEBHOOK_RE.test(bad)).toBe(false);
    }
  });
});
