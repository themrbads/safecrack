# 0034. Solana extras: oracle read side, Switchboard, Solana Pay, credentials, bots, Dialect

- Status: accepted (2026-12-06). D4 and D5 are decided but built only as far as the PR notes say.
- Decides: tracker rows F8.3.01 to 10, F8.5.01 to 10, F10.4.02, F10.4.03, F12.7.08, F12.7.09, F12.7.10
- Deciders: solana-extras workstream, under ADR 0001 (free tiers only)
- Research: [oracles-pyth-switchboard](../research/oracles-pyth-switchboard.md), [solana-pay-and-actions](../research/solana-pay-and-actions.md), [token-2022-extensions](../research/token-2022-extensions.md), [telegram-and-discord-bots](../research/telegram-and-discord-bots.md), [dialect-and-wallet-reach](../research/dialect-and-wallet-reach.md)

One file holds all the decisions because `wt claim adr` gives one number per task. Each is its own section so a later ADR can supersede one.

## D1. Oracle read side reads the chain, not Hermes

The roadmap and brief assumed the public Hermes REST price endpoint is free. On 2026-12-06 `/v2/updates/price/latest`, the stream and the legacy path all answer `401 unauthorized`; only `/v2/price_feeds` metadata is open. So `oracleJob` reads the **two Pyth receiver accounts the program already reads** with one `getMultipleAccounts` call (Helius, free), parses them with a TypeScript port of `oracle.rs`, and keeps one `oracle_health` row per feed. Cost: 2 subrequests per run, 2 row writes, every 5th minute (minute % 5 === 2): about 576 D1 writes a day. The verdict uses the program's own rules: `fresh` when the publish time is within `price_window_secs` (180 s, the classic pool) of the check, `stale` when older, when the last read failed (the last good price is kept and shown as stale), or when the job itself stopped for 15 minutes, `missing` when no usable price was ever read. Confidence is reported in basis points and flagged when wider than the pool's 50 bps. `GET /api/v1/oracle/status` and `/oracle/history` sit behind `FEATURE_ORACLE_PANEL`. History reads `price_snapshots` through a new `(feed, publish_ts)` index, capped at 7 days and 200 points.

## D2. Switchboard: researched, not built (F8.3.02 partial)

Switchboard feeds are read through Crossbar. Its docs call the public simulate endpoint heavily rate limited and for development only, and `crossbar.switchboard.xyz` did not answer from this machine. No Switchboard account on devnet is read by our program, so a comparison would be a second opinion, not a settlement check. Not built. The feed list and parser are the only places to extend if Heris adds a key later.

## D3. Solana Pay: transaction request, with a safe fallback

A transfer request cannot buy a ticket (it sends tokens, it does not create a Ticket account). A **transaction request** can: the wallet GETs a label and icon, then POSTs the player's account and receives a transaction the player signs. That endpoint belongs to `sharing-growth` (Actions) and reuses `checkRelayTx`; it is not on main yet. Until it is, the QR encodes the vault page link, which is safe and works in any phone camera. The QR is drawn in the browser by a small hand-written encoder, no network. `FEATURE_SOLANA_PAY` gates the QR.

## D4. Credentials: one non-transferable Token-2022 mint per achievement and wallet

The platform hot key mints it, and only after the player signs a message that names the achievement, the wallet, a time and, for a hidden-wallet player, an explicit sentence that this publicly links the wallet. The mint keypair is derived from `HMAC(NONCE_SECRET, achievement:wallet)`, so a retry builds the same mint address; the claim row is written first, the chain is checked before sending (mint exists means already done), and a lock on the row stops two requests minting at once. Extensions: NonTransferable, MetadataPointer to the mint, TokenMetadata (name, symbol, URI of `/api/v1/credentials/:mint.json`). The mint authority is dropped in the same transaction, so supply is 1. Rent about 0.0059 SOL per credential; cap 20 a day and refuse below the hot key's SOL floor. The metadata JSON never contains a wallet. Devnet only.

## D5. `.sol` names: partial

No resolver that is free without a key or card was confirmed (the old Bonfida proxy looks gone, and the SNS ecosystem is moving). F8.5.04 is `partial`: researched, not built. A name would only ever be shown after the player signs a proof.

## D6. Discord: channel webhooks plus HTTP interactions, no gateway bot

Channel webhooks need no bot and no token (URLs must match `https://discord.com/api/webhooks/{id}/{token}`; delivery is `sdk-webhooks`' queue with our formatter in `bots/format.ts`). Slash commands arrive at `POST /api/v1/bots/discord`: the Ed25519 signature over timestamp plus raw body is checked first (bad signature gives 401, as Discord's own probe requires), a timestamp more than 5 minutes from now is refused as a replay, and only then is anything parsed or read. Replies come from a 15 s isolate cache and use handles only; a guild gets 20 replies a minute. A gateway bot needs a long-lived process: rejected.

## D7. Telegram: webhook with a secret header, replies in the response

`POST /api/v1/bots/telegram` compares `X-Telegram-Bot-Api-Secret-Token` in constant time before any D1 read. Command replies are returned as the webhook response (`method: sendMessage`), so they cost no subrequest and need no bot token. Result posts to `/subscribe`d chats need `TELEGRAM_BOT_TOKEN`; a cron job (minute % 5 === 3) sends to at most 3 chats a tick, at most one post per vault per chat (`bot_chats.last_round`), drops chats that blocked the bot, and at most 500 chats may subscribe. Any member of a group can /subscribe it (admin checks need the token and another call); the cap and `/stop` bound the harm.

## D8. Dialect: no channel; a registry email for Heris

Free production notifications without a card could not be confirmed, so there is no `dialect` channel in `notifications`. The Blinks registry is requested by email: the draft is `docs/partnerships/dialect-registry-email.md` and sending it is Heris's (HUMAN-NEEDED).

## Consequences

- Panel and bots answer "share links only" / 404 until Heris adds the tokens listed in HUMAN-NEEDED.md.
- All four flags default `off`; routes answer 404 and jobs do nothing when off.
- D1 is the read model; nothing here decides a payout.
