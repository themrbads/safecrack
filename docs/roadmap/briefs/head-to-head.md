# Brief: head-to-head (Wave 4)

Read `AGENTS.md`, `wave3-contracts.md` and `docs/adr/0004-chain-v2-escrows-beginner-legs-events.md` (section B, duels) first. Tracker rows: workstream `head-to-head`, **F3.6.01, F3.6.02, F3.6.03, F3.6.04, F3.6.05, F3.6.06, F3.6.07, F3.6.08, F3.6.09, F3.6.10** (Part 3.6, all ten).

## Goal
Challenge a player to beat you on the same vault, with equal stakes held in the on-chain `Duel` escrow. Higher score takes both stakes, a tie refunds both. The app adds the invitation flow, records, rivalries, rematches, public challenge links and a challenge leaderboard. The program decides who is paid; nothing off-chain does.

## Already on main (verified)
- Program: `create_duel(duel_id, stake, opponent)`, `accept_duel`, `link_duel_ticket`, `settle_duel`, `cancel_duel` in `programs/safecrack/src/lib.rs`; `Duel` at `["duel", round, challenger, duel_id]`, escrow at `["duel_escrow", duel]`; tests `programs/safecrack/tests/duel.rs`. Rules from ADR 0004: stake at least one whole token, `opponent` may be the default key (open to anyone), link once per side before lock (picks are copied into the duel and are public), settle by anyone after the round settles, unlinked side or voided round refunds both, payout only to the associated token account. Canary duel flow recorded in `docs/research/chain-v2-canary.md`.
- `packages/shared/src/chain-events.ts` lists `DuelCreated`, `DuelAccepted`, `DuelTicketLinked`, `DuelSettled`, `DuelCancelled` but maps them to `null`: **the indexer does not store them yet** (nothing in `workers/platform/src/indexer/`).
- `notifications.ts` has `challenge_invite` (link comes from `data.url`). `profiles/sections.ts` has an empty `challenges: HistoryEntry[]`. `leaderboards/ranking.ts` has small-sample ranking helpers; `progression` has the `friend.activity` external event. `canInteract(…,"invite")` and `registerBlockHook` exist in `safety/`.
- `ops/lib.mjs` decodes the IDL (check it still decodes duel accounts) and `ops/crank.mjs` loops over pools.

## You own
- `workers/platform/src/routes/challenges.ts` (plus one mount line), `workers/platform/src/challenges/` (registry, records, rivalries, leaderboard rollup, expiry job), `packages/shared/src/challenges.ts` (types, zod, `duelScore()` mirror of the on-chain compare, challenge link format).
- **The indexer extension for chain competition events**: a small additive handler registry `workers/platform/src/indexer/handlers.ts` called once from `applyTransactions`, with your `duel` handlers; `tournaments` registers its own into it. You land this registry first (first PR, under 100 lines).
- `app/src/features/challenges/` (routes `/challenges`, `/challenges/:id`, `/vs/:handleA/:handleB`), the share path `/ch/:id`, flag entry in `app/src/lib/flags.ts`, a small additive duel-settle loop in `ops/crank.mjs` (new function, behind `DUEL_SETTLE=on`), D1 migrations, research notes, ADRs.

## Contracts you must use
- **Safety:** `canInteract(env, challenger, opponent, "invite")` before a challenge is stored and again on accept; a blocked pair sees "not available". `registerBlockHook` marks pending off-chain challenges between the pair `blocked` (on-chain money stays the challenger's to cancel; show the cancel button). `checkContent` on the optional 140-char trash-talk line (`kind:"message"`, scope `public`); `ReportButton` on public challenge pages.
- **Notify:** `notify({kind:"challenge_invite", to, actor, dedupeKey:"ch:<id>:invite", data:{url:"/challenges/<id>", text}})`; settled and rematch events reuse `challenge_invite` with a different dedupeKey (add a `challenge_result` kind additively only if the copy needs it).
- **Social graph:** `getPrivacy` / `isFollowing` decide suggestions ("friends to challenge"); `recordActivity` only for a notable win (perfect score on both sides never, 3-win streak vs one rival yes).
- **Chat rooms:** none required. Optional: a DM link (`/messages`) from the challenge page.
- **Profile cards:** both sides appear as `ProfileCard` (`cardName`, `Avatar`, `href`). **Hidden wallet rule:** challenge API responses carry cards, never a wallet beside a card; you address an opponent by handle (`/api/v1/challenges` body `{ opponent: "<handle>" }`), the Worker resolves it to a wallet server-side. The on-chain `Duel` account and the creating transaction expose the wallet, and the app says so before a hidden-wallet player creates one ("Duels are on chain; your wallet address is visible in the transaction"). Records and rivalry pages for a hidden wallet are keyed by the card, and the `/vs/:a/:b` URL accepts handles only.
- **Profile stats / leaderboards:** feed the `challenges` profile section; the challenge leaderboard uses the same small-sample rule as `leaderboards` (no rank under 5 settled duels) and skips `hideFromBoards`.

## Build
1. **Registry + indexer (first PR):** `challenges` (id, challenger, opponent or null, round id, pool, duel PDA, duel_id, stake, status invited/accepted/linked/settled/cancelled/expired/declined/blocked, message, share token, created, parent challenge for rematches), `duels` (chain read model: sides, linked picks, score each side, winner, tx sigs), and `duel_pairs` (a<b, wins_a, wins_b, ties, settled count, last at) maintained by the `DuelSettled` handler idempotently (event id `signature:ixIndex:type`). Rebuildable from chain.
2. **Create (F3.6.01, 03):** the app builds the `create_duel` transaction (wallet signs, stake from presets 5, 10, 25, 50 play-USDC, at least one token, cap 100 in the app), chooses a round that is open or upcoming on a live pool. After confirmation `POST /api/v1/challenges {txSig, opponent?, message?}`: the Worker verifies on chain (one RPC read of the Duel account; the indexer row is a fallback) and stores the row. Open challenge (no opponent) is a public link (F3.6.09).
3. **Accept or reject (F3.6.02):** invited player opens `/challenges/:id`, sees stake and round, taps Accept (`accept_duel`), then must buy and link a ticket before lock (guided steps with a countdown: accept, buy ticket, link). Reject is a plain `POST /decline` (silent to the challenger except status). Unaccepted at lock: expiry job marks `expired` and shows "Cancel and get stake back" (challenger signs `cancel_duel`).
4. **Compare accuracy (F3.6.04):** after settle show both ticket picks against the result mask, calls right per side, with the shared tumbler styling. `duelScore()` equals the program's rule and is tested against `duel.rs` cases.
5. **History, records, rivalries (F3.6.05, 06, 07):** `GET /challenges?mine=1`, `GET /challenges/record/:handle` (W-L-T, streak, total staked), `GET /challenges/vs/:a/:b`. A rivalry is a pair with at least 3 settled duels and a record within 2 wins; cached and listed on both profiles.
6. **Rematch (F3.6.08):** one tap creates a prefilled challenge (same stake, next open round, same opponent) linked to the parent.
7. **Public sharing (F3.6.09):** `/ch/:id` public page (no session), share text through `sharing-growth`'s share helpers and `/og` rewrite for `/ch/*` (ask `sharing-growth` for the pattern; if unmerged, a title-only fallback). Link has a random token, no wallet in the URL.
8. **Challenge leaderboard (F3.6.10):** wins, win rate (min 5 settled), play-USDC won; daily rollup job, top 50, 60 s cache.
9. **Settlement (ops):** settle is permissionless; the page shows "Settle now" to both players (they pay the fee) and `ops/crank.mjs` settles every duel whose round settled (`crank-cloudflare` takes it over in Wave 7).
10. **Flag:** `head_to_head` (off by default), Worker var `FEATURE_HEAD_TO_HEAD="off"`; gate with `=== "on"`; with it off routes answer 404, the handlers still index (indexing is harmless) but the job and notifications do nothing.

## D1 migrations
`wt claim d1` and use the number it returns (other Wave 4 sessions claim at the same time). Prefix tables `challenge_` / `duel_`. Never edit an applied file.

## Budget and abuse
- **Cron:** one job `challengesJob`, `due(minute)` every 5 minutes (expiry, leaderboard rollup once an hour). Shares 10 ms CPU and 50 subrequests per tick with every other job. Use `CronBudget` and `Job.due` from `lib/cron-budget.ts` (PR #42) if on main; else cap yourself at 6 D1 calls and zero RPC calls per tick, and `wt sync` before the PR. Chain reads happen only on `POST /challenges` (one RPC call, rate limited), never in the job.
- Indexer handlers run inside the indexer's existing batches (no extra subrequests); upserts of `duel_pairs` are batched.
- Abuse: 10 pending outgoing challenges per wallet, 20 created a day, 3 pending to one opponent; a declined challenger cannot re-challenge the same opponent for 1 hour; open challenges expire at lock; stake cap 100 in the app only (the program has no max, so keep a note in the ADR). Wash duels (two wallets of one person swapping stake) cannot profit but can farm the leaderboard: pairs with over 10 duels between them count once per day toward the leaderboard.
- Picks are public after linking and the second linker sees the first side's picks (ADR 0004). Warn in the UI and keep the duel play-money only; commit-reveal stays the answer if value ever grows.

## Research first (write before code, in `docs/research/`)
`head-to-head-matchmaking-and-rivalries.md` (challenge UX, rivalry heuristics, fairness of information), `duel-transaction-flows.md` (build and confirm flow with Wallet Standard, v1 vs legacy transactions, expiry near lock). ADRs (`wt claim adr`): challenge lifecycle and statuses, indexer handler registry, leaderboard sample rule. Fill CURRICULUM rows touched.

## UI (mandatory)
Every screen uses the shared components in `app/src/components/ui` and follows `docs/design/UI-STANDARDS.md` (written by the `ui-system` session; `wt sync` first. If the file or folder is missing, follow `app/src/tokens.css` and the leaderboards and chat screens, and say so in the PR). No one-off buttons, cards, tabs, sheets, steppers or toasts; add a missing component to `components/ui` in a small separate PR. Screens: challenge composer (opponent picker, round, stake, privacy warning), challenge detail with the accept, buy, link stepper and lock countdown, result comparison, my challenges and history, record and rivalry page, public `/ch/:id`, challenge leaderboard. Each has loading, empty, error, expired and flag-off states. **Playwright screenshots at 1440 and 400 px** of every screen and state (`app/e2e/challenges-shots.spec.ts`, mocked API, `channel: "chrome"` as in `playwright.config.ts`, never `npx playwright install`), saved to `docs/roadmap/screenshots/head-to-head/<screen>-<state>-<1440|400>.png` (about a dozen files, listed in the PR text). No horizontal scroll at 400, 44 px tap targets, copy uses vault, pot, call, ticket.

## Done when
- Tests: `duelScore()` vs program cases (win, lose, tie, unlinked, void), indexer handlers idempotent on replay and rebuildable, `duel_pairs` counts, create verifies on-chain and rejects a mismatched opponent or round, block hook, decline, expiry, rate limits, rematch parent link, hidden-wallet response has no wallet next to a card, leaderboard under-5 rule, flag off 404, cut-off job resumes.
- A full duel (create, accept, link both, settle) on devnet through the app with signatures in `docs/research/head-to-head-canary.md`.
- Screenshots in the PR; tracker rows `review` with the PR number.

## Depends on / merge order
Before you: `chain-v2` (merged), `indexer`, `notifications`, `moderation`, `social-graph`, `profiles-stats`, `leaderboards`, `vault-modes` (pool list). **You land the indexer handler registry first**; `tournaments` rebases on it. `spectator-events` reads `duels` only through your `GET` API (optional). Check `wt ls` for overlap on `indexer/apply.ts`, `jobs.ts`, `lib/env.ts`, `flags.ts`, `routes.tsx`, `ops/crank.mjs`.
