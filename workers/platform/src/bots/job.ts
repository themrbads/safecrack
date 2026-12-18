// Owned by workstream: solana-extras. Posts "vault settled" to subscribed Telegram chats.
// Budget: runs on minute % 5 === 3 only and touches at most TELEGRAM_CHATS_PER_TICK chats:
// 1 D1 batch (latest settled round) + 1 D1 read (due chats) + 3 sends + 1 D1 batch = 6 subrequests.
// At most one post per chat per vault (`bot_chats.last_round`), so a retry never posts twice.
import type { Job } from "../jobs";
import { CRYPTO_POOL } from "../lib/game/deployment";
import { log } from "../lib/log";
import { botsOn } from "../solana-extras/flags";
import { type SettledPost, settledText } from "./format";
import { dropChat, dueSubscribers, markPosted } from "./store";

export const TELEGRAM_CHATS_PER_TICK = 3;
export const isBotsTick = (at: number) => new Date(at).getUTCMinutes() % 5 === 3;
/** Settled vaults older than this are not announced (a chat that subscribes later gets nothing old). */
export const ANNOUNCE_MAX_AGE_SECS = 30 * 60;

export type SendFn = (
  token: string,
  chatId: string,
  text: string,
) => Promise<"ok" | "gone" | "retry">;

/** `send` is the cron budget's fetch inside a tick, so the sends count against the 50 external requests. */
export const sendTelegramWith =
  (send: typeof fetch = fetch): SendFn =>
  async (token, chatId, text) => {
    const res = await send(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: Number(chatId), text, disable_web_page_preview: true }),
    });
    if (res.ok) return "ok";
    // 403: the bot was blocked or removed. 400 "chat not found": the chat is gone. Never retry those.
    if (res.status === 403 || res.status === 400) return "gone";
    return "retry";
  };
export const sendTelegram: SendFn = sendTelegramWith();

export async function announceSettled(
  env: { DB: D1Database; TELEGRAM_BOT_TOKEN?: string },
  now: number,
  link: string,
  send: SendFn = sendTelegram,
): Promise<{ posted: number; gone: number; skipped: number }> {
  const out = { posted: 0, gone: 0, skipped: 0 };
  if (!env.TELEGRAM_BOT_TOKEN) return out;
  const round = await env.DB.prepare(
    `SELECT address, round_id, pot, tickets, winners, closed_at FROM rounds
     WHERE pool = ? AND state = 1 ORDER BY closed_at DESC LIMIT 1`,
  )
    .bind(CRYPTO_POOL)
    .first<{
      address: string;
      round_id: number | null;
      pot: number | null;
      tickets: number;
      winners: number | null;
      closed_at: number | null;
    }>();
  if (!round || !round.closed_at || now - round.closed_at > ANNOUNCE_MAX_AGE_SECS) return out;
  const due = await dueSubscribers(
    env.DB,
    "telegram",
    round.address,
    TELEGRAM_CHATS_PER_TICK,
    Math.floor(now / 300),
  );
  if (!due.length) return out;
  const post: SettledPost = {
    roundId: round.round_id,
    pot: (round.pot ?? 0) / 1_000_000,
    winners: round.winners ?? 0,
    tickets: round.tickets,
    link,
  };
  const text = settledText(post);
  const writes: D1PreparedStatement[] = [];
  try {
    for (const chat of due) {
      // 20 posts a minute per chat is far above one per vault; the per-vault mark is the real limit.
      let r: Awaited<ReturnType<SendFn>>;
      try {
        r = await send(env.TELEGRAM_BOT_TOKEN, chat.chat_id, text);
      } catch (err) {
        // A network error or an exhausted cron budget: stop here but still mark the chats already
        // sent, so the next tick does not post to them again.
        log("warn", "bots.send_failed", { err: String(err) });
        out.skipped += due.length - out.posted - out.gone - out.skipped;
        break;
      }
      if (r === "ok") {
        out.posted++;
        writes.push(markPosted(env.DB, "telegram", chat.chat_id, round.address, now));
      } else if (r === "gone") {
        out.gone++;
        writes.push(dropChat(env.DB, "telegram", chat.chat_id));
      } else out.skipped++;
    }
  } finally {
    if (writes.length) await env.DB.batch(writes);
  }
  return out;
}

export const botsJob: Job = {
  name: "bots",
  async run(env, _ctx, at, budget) {
    if (!botsOn(env) || !env.TELEGRAM_BOT_TOKEN || !isBotsTick(at)) return;
    const link = env.PUBLIC_APP_URL ?? "";
    const r = await announceSettled(
      env,
      Math.floor(at / 1000),
      link,
      sendTelegramWith(budget?.fetch),
    );
    if (r.posted || r.gone) log("info", "bots.announce", { ...r });
  },
};
