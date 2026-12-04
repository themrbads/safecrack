# Referrals and Sybil abuse

Researched 2026-12-04 for the sharing-growth workstream. Code: `workers/platform/src/share/referrals.ts`, `routes/share.ts`, migration `0004_sharing_referrals.sql`, app `app/src/features/share/referral.ts`. Tests: `workers/platform/test/referrals.test.ts`. Decision: [ADR 0007](../adr/0007-sharing-and-referrals.md).

## The problem

A referral programme pays (here: XP and badges) for bringing new players. A **Sybil attack** is one person pretending to be many: they make wallets, "refer" them to themselves, and farm the reward. On Solana, wallets are free and instant, so wallet count proves nothing. Any reward worth having will be farmed. The design question is how to make farming cost more than it pays.

## How others handle it

- **Make the reward not worth much.** Referral programmes that paid tokens (airdrops and points seasons) attracted farms of thousands of wallets. Programmes that pay status (badges, ranks) get far less abuse.
- **Pay only for real activity.** Count a referral only after the new player does something costly or meaningful. For us that's buying a ticket, which is visible on chain.
- **Rate-limit referrers**: caps per hour and per day, and per-campaign caps.
- **Cluster signals**: same IP or subnet, same device, wallets funded from one source wallet, same timing. Each signal is weak alone (shared Wi-Fi and mobile carrier NAT put many real people on one IP), so they're used to **flag for review**, not to ban.
- **Bot checks** at the moment of claiming (Turnstile, see [turnstile-rate-limits.md](turnstile-rate-limits.md)).
- **First touch, locked.** Attribution can't be rewritten later, so nobody can "steal" an existing player.

## What Safecrack does

1. **Links.** `/play/r/<code>`. The code is 8 characters from `23456789ABCDEFGHJKMNPQRSTVWXYZ`, with no 0/O/1/I/L/U so it reads cleanly. The Worker sets an `sc_ref` cookie only if the code exists and no cookie is set yet, and the app saves the code in localStorage. Both last 30 days, and the first one wins.
2. **Attribution once, at first sign-in.** After SIWS sign-in the app posts the code. The first claim for a wallet writes a row and nothing overwrites it. A claim is rejected and recorded with a reason when:
   - `self_referral`: the referrer is the same wallet;
   - `linked_wallet`: the two wallets are linked on the same account;
   - `existing_player`: first sign-in more than an hour ago, or a ticket before first sign-in;
   - `same_ip_bucket`: the referrer was seen from the same /24 (IPv4) or /48 (IPv6).

   IP prefixes are stored only as an HMAC with `NONCE_SECRET` (16 hex), never the IP itself.
3. **Caps.**
   - Per referrer: 1 new referral a minute and 20 a day, counted in a Durable Object.
   - Per campaign: a daily and total cap, plus start and end dates. Over a cap → 429; ended → 409. No row is written, so the player can still be referred later.
4. **Qualify on a real ticket.** A pending referral qualifies only when the indexer has a ticket owned by the referred wallet, which is chain-derived data. The update uses `UPDATE … RETURNING`, so it happens once. Three places trigger it: the queue consumer on `TicketConfirmed`, a lazy check in `/referrals/me`, and a cron every 10 minutes.
5. **Reward = event, not money.** Qualifying writes `referral_rewards` with id `referral:<referred wallet>` (one per player ever) and sends `ReferralQualified` to the events queue for progression (XP, badges). A failed send is retried by the cron (`sent_at` is null until sent). Consumers must be idempotent on the event id.
6. **Flags, not bans.** Once a referrer has 3 or more qualified players and they all share one IP bucket, or the same funding wallet paid for their first tickets (excluding the relayer), a flag is raised. Admins (`ADMIN_WALLETS`) see flags and mark them `ok` or `abuse`. Nothing is automatic.

## Known weaknesses (accepted)

- A farmer with many IPs (mobile data, VPN) and separately funded wallets gets past the IP and funding checks. They still pay real effort per wallet and get only XP, capped at 20 a day.
- Linked-wallet detection only sees wallets the player linked to the same account.
- The claim uses the shared `verifyTurnstile` (action `referral`). Without `TURNSTILE_SECRET`, staging and dev skip the check and production refuses. With the secret, every new claim needs a token. The app has no Turnstile widget yet and sends none, so referrals work only on staging until the widget ships. Tracked in HUMAN-NEEDED and on the TRACKER row.
- Carrier NAT may falsely reject a real friend on the same network as `same_ip_bucket`. We chose fewer false rewards over more rewards. The player can still play and is simply not counted.

## Free-tier cost

One claim is a few D1 reads and 1–2 writes plus two DO counter calls. The cron reads at most 50 pending rows every 10 minutes. Far under D1 100k writes and DO 100k requests a day.

## Sources (read 2026-12-04)

- Douceur, "The Sybil Attack" (IPTPS 2002), https://www.microsoft.com/en-us/research/publication/the-sybil-attack/
- Cloudflare Turnstile server-side validation, https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
- Cloudflare Durable Objects limits, https://developers.cloudflare.com/durable-objects/platform/limits/
- OWASP Automated Threats, OAT-019 Account Creation, https://owasp.org/www-project-automated-threats-to-web-applications/
- Safecrack's own notes: [siws-sessions.md](siws-sessions.md), [idempotent-event-processing.md](idempotent-event-processing.md)
