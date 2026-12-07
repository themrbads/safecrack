# 0007. Sharing and referrals: cards rendered once in the Worker, referrals that pay XP after a real ticket, view-first Blinks

- Status: proposed (2026-12-04)
- Decides: brief `sharing-growth` (TRACKER F5.10.01–13, F10.2.01–08); three decisions in one record, because `wt claim adr` gives one number per task
- Deciders: sharing-growth agent; reviewed by the orchestrator
- Research: [open-graph-unfurling](../research/open-graph-unfurling.md), [workers-image-generation](../research/workers-image-generation.md), [solana-actions-blinks](../research/solana-actions-blinks.md), [referral-sybil-abuse](../research/referral-sybil-abuse.md)

## Context

Growth comes from players sharing tickets, wins and vaults, and from invites. Everything must be $0 and fit the free limits: 10 ms CPU per request, D1 100k writes a day, DO 100k requests a day. There's no R2, because it needs a payment method. Money and results stay on chain (roadmap 17.1): a share or a referral must never decide who gets paid.

## Decision 1: share cards and link previews

- **Preview tags.** The Worker serves `/play/{vault,u,t,c,r}/*` itself and rewrites the app shell's `<head>` with HTMLRewriter: title, description, `og:*`, `twitter:card=summary_large_image`. All values are escaped. Unknown, malformed or private targets get the default tags. Profile lookups by handle or wallet also use the default when the player has hidden their wallet. The ticket preview shows the public chain result with no owner name when the player hides their wallet or profile. If privacy data is unavailable, serve generic metadata. Links are built from the request's origin.
- **Cards.** These are 1200×630 PNGs drawn by our own code: pre-extracted IBM Plex outlines → palette canvas → hand-written fixed-Huffman deflate. Measured in Node: warm 5–8 ms, 33–49 KB. For comparison, RGB + `CompressionStream` took ~40 ms and 68 KB, and zlib alone 13 ms. Satori/resvg is far over budget.
- **Render once.** A card is stored in D1 `share_cards` under `<card id>:<hash of version, host and model>`:
  - at most 60 KB each and 2,000 rows, oldest pruned;
  - vault and other non-player previews use immutable `?v=<hash>` URLs and five-minute caching otherwise. Ticket and profile previews use `private, no-store` in HTML, JSON and PNG responses so the Worker rechecks visibility on each request;
  - new renders are capped at 20 per IP a minute and 200 per IP a day, 4 per card an hour, and 1,000 a day per kind of card;
  - a wallet with no profile only gets a player or achievement card once it holds a ticket, so nobody can have the server draw cards for invented addresses.
- **Fallback.** The static `/og.png` is used whenever a card can't be made (over a cap, an unknown card, an error). A share never fails because of its picture.
- **Sharing UI.** Share intents only: X intent, Telegram share URL, "copy text + link" for Discord, Web Share on phones, copy link. Each tap tracks `share_clicked {kind, channel}`. Posting through the X API isn't free.

## Decision 2: referral rules

- **Links and attribution.**
  - Links are `/play/r/<8-char code>`; each wallet gets one everyday code plus one per campaign.
  - The code is kept for 30 days in an `sc_ref` cookie and in localStorage. The first touch wins.
  - Attribution happens **once, at the first SIWS sign-in**, and is never overwritten.
- **Rejected at claim, and recorded with a reason:** self-referral, linked wallet, existing player (first sign-in over an hour ago, or a ticket before it), or the same IP bucket (HMAC of the /24 or /48; raw IPs are never stored).
- **Caps** (429 or 409, nothing stored):
  - per referrer: a burst of 5 a minute (a second friend right behind the first still counts; the app retries a 429 after a minute) and 20 a day;
  - per campaign: daily and total caps, plus start and end dates.
- **Bot check.** `POST /referrals/claim` runs the shared Turnstile check (action `referral`, same hostname) before it writes anything. The app (`features/share/turnstile.ts`) shows the widget only when Cloudflare asks for interaction and sends the token. Without `TURNSTILE_SECRET` staging stays open and production refuses (fails closed). A wallet that already has a referral skips the check, so a retry after a lost reply can't fail. A failed or blocked check keeps the stored code for the next sign-in.
- **Qualification.** A referral counts only when the indexer holds a ticket owned by the referred wallet (chain-derived). It's checked by the `TicketConfirmed` queue consumer, by a lazy check on `/referrals/me`, and by a cron every 10 minutes.
- **Reward.** It's 50 XP for the referrer only (at most 20 referrals pay it), never money and no badge. There's one reward row per referred wallet (`referral:<wallet>`), written in the same D1 batch (one transaction) as the `pending` → `qualified` change, so neither can exist without the other (the cron repairs any older qualified row that has none). It's sent as the `ReferralQualified` event, and the queue consumer writes the XP in progression's ledger (three D1 calls for a whole batch of events). Unsent rewards are retried by the cron, and consumers must be idempotent.
  The `ReferralQualified` consumer (same `referralConsumer`) pays the referrer 50 XP, for at most 20 referrals, as a `quest` row in progression's XP ledger keyed `referral.<referred wallet>`, so a second delivery changes nothing and a progression refold keeps it. Badges are not granted here (progression derives them from play and would drop an outside one).
- **What the inviter sees.** Totals of pending, qualified and not-counted invites only. The reason an invite was rejected is never returned, so nobody can tune around the checks.
- **Abuse review.** A referrer with 3 or more qualified players who share one IP bucket or one funding wallet gets a flag. Admins (`ADMIN_WALLETS`) review it and mark it `ok` or `abuse`. There are no automatic bans.
- **Campaigns** are created and ended with `workers/platform/scripts/referral-campaign.mjs`. It prints SQL and runs it only with `--local`. The orchestrator runs it against staging.

## Decision 3: Blink scope

- `/actions.json` maps `/play/vault/*` to `/api/v1/actions/vault/*`, using Actions spec 2.4 headers and the devnet chain id.
- **Default (`FEATURE_SHARE=on`): view only.** The GET shows the vault card and an "Open in Safecrack" button (an external link to the deep link).
- **`FEATURE_BLINK_BUY=on`:**
  - It adds "Tail this ticket" and a five-call form.
  - POST builds the same ticket buy as the app and runs it through the relay's `checkRelayTx`, also requiring that the ticket owner is the requesting account. Only then is it co-signed by the relayer.
  - Before that, the request must pass the Blink's own spend guard (`blink` budget, not the game's `relay` one), rate limits (10 a minute per IP, 6 per account under `blink:<account>`, 60 a minute for all Blinks together, all before any RPC call) and a play-USDC balance check.
  - The daily `blink` count is charged once per account per vault when the ticket is built (a row in `blink_reservations`). A cron every 10 minutes settles rows older than 10 minutes: if the account holds a ticket in that vault the charge stays, if not (never signed) the count is given back.
  - Errors thrown inside `/actions/*` (429 and 503 included) are turned into the Actions `{message}` shape with CORS headers by the router's `onError`. A vault that is closed or locks within 30 s is refused.
- X unfurling of Blinks needs Dialect's registry, which is a human step. Until then Blinks work on dial.to and the deep link works everywhere.

## Flags

| Where | Flag | Default |
|---|---|---|
| Worker var | `FEATURE_SHARE` (tags, cards, actions) | off |
| Worker var | `FEATURE_REFERRALS` (cookie, API, consumer, cron) | off |
| Worker var | `FEATURE_BLINK_BUY` (Blink buys) | off |
| Worker var | `ADMIN_WALLETS` (comma-separated) | empty |
| PostHog | `sharing` (share sheet) | off |
| PostHog | `referrals` (invite pages, claim after sign-in) | off |

## Consequences

- Cold isolates can spend 20–50 ms on a first render. Storing the card and capping renders limits frequency. A cold request can still exceed the Worker CPU limit. Use a static image on cache misses if staging cannot show the render fits.
- D1 holds up to ~100 MB of cards. That's fine within 5 GB, but if more space is needed, R2 is the place.
- Production referrals need `TURNSTILE_SECRET` on the Worker and `VITE_TURNSTILE_SITE_KEY` in the app build (HUMAN-NEEDED H-W2S). Until both are set, production refuses claims.
- Sybil farming with many IPs and separately funded wallets still works, but it pays only capped XP. We accept that rather than wrongly rejecting real friends.
- Tournament and community share links get the default tags and image until those workstreams ship their tables (any slug would otherwise put arbitrary text on a branded card). `modelFor` returns null for `t` and `c`; wire it there, reading names from the table.

## Release checks

Keep sharing, referrals and Blink buying off until staging checks pass (HUMAN-NEEDED H-W2S). Blink buying has its own wallet limit (`blink:<account>`) and its own daily budget (`BLINK_BUYS_PER_DAY`), so a busy link can't use up the game's relays; it still shares the hot key's SOL floor. A Blink request carries no session, so the caps are what bound the cost. The `ReferralQualified` event has no progression consumer on main yet, so the reward is stored and sent but does nothing until progression adds one (it must grant once per event id). Measure cold card generation under the free-tier limit before enabling custom cards.

Root Actions discovery responds to GET and OPTIONS with the CORS headers in the [Solana Actions specification](https://solana.com/developers/docs/tools/actions#actionsjson), verified December 5, 2026.

## Alternatives rejected

- Satori/resvg-wasm or Browser Rendering for cards: too slow for the free CPU limit.
- Storing cards in R2: needs a payment method.
- Last-touch attribution, or attribution at ticket time: easier to steal, and harder to explain.
- Token or play-USDC referral rewards: an open invitation to farms, and it would put money decisions off chain.
- Blink buys on by default: they spend relayer SOL on links anyone can post, so they stay behind a flag until there's traffic data.
