# Brief: sharing-growth (Wave 2)

Read `AGENTS.md` first. Tracker rows: workstream `sharing-growth` (Parts 5.10 and 10.2).

## Goal
Let a player show off a ticket, a win, a profile or a result in one tap, with a good-looking preview and a link that opens the right screen. Add referrals that bring real new players and can't be farmed.

## You own
- `workers/platform/src/routes/share.ts` (plus one mount line), `workers/platform/src/share/` (card renderer, OG rewriter, actions, referrals), the routes `/api/v1/share/*`, `/api/v1/referrals/*`, `/actions.json`, `/api/v1/actions/*` and `/og/*`
- `app/src/features/share/` (share sheet, `useShare()` hook others import, route `/r/:code` referral landing, referral page under `/me/invites`). Other workstreams call `useShare()`; they don't write their own share buttons.
- Your D1 migrations (`wt claim d1`), research notes and ADRs.

## Consumes
- `app-foundation`: the router (all deep link targets: `/u/:handle`, `/vault/:roundId`, `/c/:community`, `/t/:tournament`, `?tail=`), PostHog `share_clicked`, `useFlag`. `platform-core`: sessions, rate limiter, Turnstile, static assets from the Worker (same origin, so cookies and OG tags work), and the prepare/relay game endpoints.
- `indexer`: ticket, round and result data for cards (see its PR). `profiles-stats`: handle, level, headline stats. `progression`: achievement for achievement cards; referral achievements (10.2.08) are granted by sending it an event, XP and badges only. `leaderboards` and `insights`: rank and crowd data for standings cards. `tournaments` and `communities` (later) supply cards for 5.10.05 and 5.10.07: build the card template and link for them with sample data, mark those rows `review` with "wired when owners ship".
- `vault-modes`: mode name and theme on cards.

## Build
1. **Share targets (5.10.01 to 07):** a typed `ShareTarget` (`ticket`, `win`, `vault_result`, `profile`, `tournament`, `achievement`, `community`) each with a public URL, title, text and card id. Only public data goes in: a ticket card shows picks and round, never more than the chain shows; a hidden-profile or hidden-wallet player's cards leave those out.
2. **Cards (5.10.08):** research first (ADR): satori plus a wasm PNG renderer probably blows the 10 ms CPU and bundle limits on the Worker free plan. Options to test: pre-render PNG from the client canvas when the player taps share, upload to R2 only if it works free without a card; a hand-written minimal PNG encoder for flat branded cards; SVG cards (fine for in-app, but X and Telegram need PNG or JPG for `og:image`, so verify); pre-rendering in a cron or Queue job and storing the bytes in D1 as a small blob (cap at 60 KB). Pick one, record the numbers (CPU ms, bytes), and fall back to a single static branded image with dynamic text in the OG title if cards can't be made free. Brand: five-arc ring, IBM Plex, tokens. No base64 images in git.
3. **Open Graph (5.10.09) and deep links (5.10.10):** the Worker serves the app's static HTML. For share URLs (`/u/*`, `/vault/*`, `/t/*`, `/c/*`, `/r/*`) rewrite `<head>` with HTMLRewriter (title, description, `og:image`, `twitter:card`) for everyone, since it's cheap. Escape every inserted value. Unknown ids return the default tags, never an error page.
4. **Share intents (5.10.11 to 13):** X (`https://twitter.com/intent/tweet?text&url`), Telegram (`https://t.me/share/url?url&text`), Discord (no share intent exists: copy link plus a prefilled text, and check whether the link unfurls with the card), plus the native Web Share API and copy link. Verify each URL format against current docs and note the date. Track `share_clicked` with the target and channel.
5. **Solana Actions and Blinks (roadmap 5.10 and Part 18):** read the Actions spec first. `GET /actions.json` mapping, `GET /api/v1/actions/vault/:roundId` (title, icon, description, buttons) and `POST` returning a transaction for the user to sign. Check whether a Blink buy works on devnet and who pays the fee (the relayer pays today; the Actions flow has the user's wallet as signer, so it may need the same prepare/relay safety checks, `checkRelayTx`, applied; reuse them, don't copy). If a buy Blink isn't safe or free, ship a "view and tail this vault" Blink that links into the app, and write the reason in the ADR. Test it with the public Blinks inspector only if it needs no signup.
6. **Referrals (10.2.01 to 08):**
   - `referral_codes` (wallet, code unique 8 chars, campaign nullable), `referrals` (referrer, referred wallet unique, code, first_seen, status pending/qualified/rejected, reason, qualified_at), `referral_campaigns` (id, name, starts, ends, caps).
   - Link `/r/:code` stores the code in a cookie (and local storage fallback) for 30 days; attribution happens once, at the referred wallet's first SIWS sign-in, never overwritten (first touch wins).
   - A referral **qualifies** only when the referred wallet has a confirmed, indexed ticket of its own. That ties rewards to real on-chain activity.
   - **Abuse checks (10.2.07):** no self-referral (same wallet, linked burner and wallet, same faucet-claim IP bucket as the referrer), Turnstile on the first sign-in, a cap per referrer per day and per campaign, a cooldown, and a flag on referrers whose qualified players all share one IP bucket or one funding wallet. Rejected rows keep their reason. No automatic bans; flags go to an admin review list behind `ADMIN_WALLETS`.
   - **Rewards:** XP and a badge sent to `progression` as an event with a deterministic id `referral:<referred wallet>`, so it can't be paid twice. No money, no pot shares, no off-chain payouts.
   - Analytics (10.2.05): counts of invited, signed in, qualified, rejected by reason, per campaign, on `/me/invites` for the referrer (own numbers only) plus PostHog events. Campaigns (10.2.06) are D1 rows an admin script creates.
7. **App:** one share sheet used by every screen, copy-link toast, the `/r/:code` landing that explains the invite in one screen and then goes to the game, `/me/invites` with your link, code, counts and a clear rule list.
8. **Flags:** `sharing` and `referrals` (both off by default), Worker vars `FEATURE_SHARE=off`, `FEATURE_REFERRALS=off`.

## Budget and abuse
- Card and OG responses must stay under 10 ms CPU: render once, store, serve bytes with a long `Cache-Control` and an ETag from the content hash. The Cache API is a no-op on workers.dev, so the stored copy lives in D1 or R2 (if free without a card), not KV (1k writes/day). Rate-limit `/og/*` per IP to stop render floods, and cap stored cards (delete the oldest beyond a size you set in the ADR).
- Referral writes are one row per sign-in and one per qualification, tiny. Link clicks are PostHog events, not D1 writes.
- Open redirect: `/r/:code` redirects only to your own origin. Escape everything that goes into HTML and SVG. A card never shows a wallet the player hid.

## Done when
- A shared profile, win and vault URL unfurl with the right title and image in a link-preview check (X card validator is gone; use the Telegram message preview or an `og` inspector that needs no login, and record how you checked).
- Tests: OG rewriter escapes `"<script>` handles and ids, unknown id gives default tags, hidden-wallet card omits the wallet, card render within the CPU target (record the measure), self-referral rejected, same-IP-bucket referral rejected, second attribution ignored, qualification only after an indexed ticket, referral reward event twice is a no-op, cap exceeded (429), expired campaign, referral link with a bad code lands normally, Action POST with a bad account returns the spec error shape, tampered transaction refused by the relay checks.
- Playwright: share sheet opens and copies a link, `/r/:code` stores the code and sign-in attributes it, at 400 and 1280 px; flags off hide every control.
- Research notes: Open Graph and social unfurling, Solana Actions and Blinks, referral and sybil abuse patterns, image generation on Workers' free limits. ADRs: card rendering approach, referral rules and rewards, Blink scope. CURRICULUM rows 13.9.32, 13.9.33, 13.14.28, 13.14.30 filled.
