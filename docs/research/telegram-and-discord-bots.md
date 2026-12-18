# Telegram and Discord bots (free, serverless)

Written 2026-12-06 for `solana-extras` (F10.4.02, 03, F12.7.09, F12.7.10).

## Problem it solves
People already talk in Telegram groups and Discord servers. We want `/vault`, `/pot`, `/leaders` there and result posts in channels, with no server to keep awake and no card.

## Discord
Three ways in, from cheapest to richest:
1. **Channel webhook** (no bot, no token). An admin makes a webhook in channel settings and pastes the URL `https://discord.com/api/webhooks/{id}/{token}`. We `POST` JSON. `content` up to 2000 characters, up to 10 `embeds`. Embed limits: title 256, description 4096, 25 fields, field name 256, field value 1024, footer 2048, author name 256, and **6000 characters in total across all embeds**. A 404 means the webhook is gone: stop using it (repeated use gets us restricted).
2. **HTTP interactions endpoint** (slash commands, no gateway socket). Discord POSTs each command to our URL.
   - Headers `X-Signature-Ed25519` (hex) and `X-Signature-Timestamp`. Verify Ed25519 over `timestamp + raw body` with the app's public key (WebCrypto `Ed25519`, or a small library). Bad signature: answer **401**. Discord also sends deliberately bad signatures to test us; failing that test makes Discord remove the URL.
   - Read the raw body text first, verify, then parse. Also reject timestamps older than about 5 minutes (our replay rule; Discord does not require it).
   - Interaction types: PING 1, APPLICATION_COMMAND 2, MESSAGE_COMPONENT 3, AUTOCOMPLETE 4, MODAL_SUBMIT 5. Reply to PING with `{"type":1}` and a JSON content type.
   - Callback types we use: `4` CHANNEL_MESSAGE_WITH_SOURCE (`{"type":4,"data":{"content":..,"embeds":[..],"flags":64}}`, 64 = only the caller sees it), `5` DEFERRED (then edit later).
   - **First response within 3 seconds**, else the token dies. Tokens stay valid 15 minutes for follow-ups. We answer from cached data, so no deferral.
   - Commands are registered once with a bot token (`PUT /applications/{id}/commands`); that part is Heris's (HUMAN-NEEDED). Command options arrive in `data.options[]` as `{name, type, value}`.
3. Gateway bot: needs a long-lived socket. Not free to host on Workers. Rejected.
- Rate limits: bots 50 requests a second; interaction endpoints are exempt. IPs get banned at 10,000 invalid (401/403/429) requests per 10 minutes, so keep our own outgoing errors low.

## Telegram
- `setWebhook` with `url` (https), `secret_token` (1 to 256 chars of `A-Za-z0-9_-`), `allowed_updates` (we want `["message"]`), `max_connections` 1 to 100 (default 40). Telegram then sends header **`X-Telegram-Bot-Api-Secret-Token`** on every call. Compare it in constant time and answer 401/403 before touching D1.
- A command update:
```json
{"update_id":1,"message":{"message_id":42,"date":1700000000,
 "chat":{"id":-1001234567890,"type":"supergroup"},
 "from":{"id":987,"is_bot":false,"first_name":"A"},
 "text":"/vault@SafecrackBot","entities":[{"type":"bot_command","offset":0,"length":19}]}}
```
  `offset` and `length` count UTF-16 units. In groups the command may carry `@botname`; strip it, and ignore commands for other bots. `from` can be missing in channels. Reply with `sendMessage {chat_id, text, parse_mode}` (we can answer by returning the JSON body of the webhook response, which saves one subrequest; the method is named in the body).
- Limits from the official FAQ: about **1 message a second per chat**, **20 messages a minute per group**, about **30 messages a second overall** for bulk. Past that, HTTP 429 with `retry_after`. Our plan: at most 1 post per round and 20 per minute per chat, as the brief says.
- Message text limit is 4096 characters (from memory; the full API page was too large to read to that section).
- Bot token comes from @BotFather (Heris). Free.

## Safecrack rules
- Unsigned or wrongly signed requests are refused before any D1 read. Replies come from the isolate cache and public data only; `getProfileCards` anonymously, so a hidden wallet never shows.
- Per chat/guild rate limit in the Worker; post fan-out rides the `sdk-webhooks` queue as a formatter, not a second queue.
- Tokens are Worker secrets (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `DISCORD_PUBLIC_KEY`).

## Alternatives
Polling Telegram `getUpdates` from cron (wastes subrequests); a Gateway bot (needs a host); email digests (not where people are).

## Sources (2026-12-06)
- https://docs.discord.com/developers/interactions/overview (signature headers, PING, 401)
- https://docs.discord.com/developers/interactions/receiving-and-responding (types, 3 s, 15 min, flag 64)
- https://docs.discord.com/developers/resources/webhook (execute webhook limits)
- https://docs.discord.com/developers/resources/message (embed limits)
- https://docs.discord.com/developers/topics/rate-limits
- https://core.telegram.org/bots/api#setwebhook (secret_token, allowed_updates; update shape assembled from field tables, no raw sample on the page)
- https://core.telegram.org/bots/faq (flood limits)
