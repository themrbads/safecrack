# Brief: profiles-stats (Wave 2)

Read `AGENTS.md` first. Tracker rows: workstream `profiles-stats` (Parts 4.1, 4.2, 4.3, 6.2, Projects P02 and P07).

## Goal
Every wallet gets a public profile and a personal stats dashboard, all computed from the indexer's read model so it can be rebuilt from chain. Players can edit how they look and hide what they want hidden.

## You own
- `workers/platform/src/routes/profiles.ts` (plus one mount line), `workers/platform/src/profiles/` (stats math, rollup job)
- `app/src/features/profiles/` (routes `/u/:handle` and `/me/stats`; fill the placeholder app-foundation left)
- `packages/shared/src/stats.ts` (pure functions: accuracy, per-asset accuracy, streaks, consistency, Wilson lower bound). **You land this file first, in a small early PR**, because `progression`, `leaderboards` and `insights` import it. Additive exports only.
- `workers/platform/src/jobs.ts`: a tiny registry (`[{ name, run(env, ctx) }]`) called from the existing cron. First of the six workstreams to merge creates it; the others add one line each.
- Your D1 migrations (`wt claim d1`), research notes and ADRs on profiles and statistics.

## Consumes
- `platform-core`: `requireSession` (SIWS cookie), Hono + zod conventions, the D1/Drizzle conventions ADR, the rate limiter, Turnstile. `players` table.
- `indexer`: the tables `pools`, `rounds`, `tickets` (outcome, payout, picks, block time), `price_snapshots`, and `GET /api/v1/players/:wallet/tickets` (see its PR for exact columns). Stats are counts-plus-math over these, never new chain reads.
- `app-foundation`: router, TanStack Query, Zustand, `useFlag`, `features/you` (add a link, don't rewrite it).
- `vault-modes` (same wave): a pool-to-mode mapping. Until it merges, every pool is mode `classic`. Keep the join behind one function `modeForPool()`.
- Later waves fill `tournament history`, `competition history`, `community contributions`, `challenge performance`: build the profile sections with empty states and a typed hook each (`tournaments`, `communities`, `progression` fill them).

## Build
1. **Profiles:** `profiles` table (wallet PK, handle unique lowercase 3 to 20 chars with a reserved list, display name, bio up to 160 chars, avatar, `wallet_visibility` public/hidden, `profile_visibility` public/private, `hide_from_boards` (read by `leaderboards`), created_at). Created lazily on first sign-in. Handle change limited to once a week. `PUT /api/v1/profiles/me` needs a session; `GET /api/v1/profiles/:handle` and `/by-wallet/:wallet` are public and respect privacy. Hidden wallet only hides it on the profile page. Say plainly in the UI that tickets are public on chain anyway.
2. **Avatars:** free first. Presets drawn from the five-arc ring in the brand colours, chosen by id. A picture upload only if R2 works without a card (check, ADR); otherwise write it in HUMAN-NEEDED and ship presets.
3. **Stats rollup:** `player_stats` (wallet, totals: vaults, tickets, calls, correct, per-asset correct/total, YES vs NO picks, current and best streak, best round, last played) and `player_stats_daily` (wallet, day, tickets, calls, correct) for charts. A cron job from the registry reads new `rounds` that settled since its cursor and updates both tables idempotently (a unique key per ticket makes re-running a no-op). Full rebuild from the read model is one function plus a script.
4. **Derived stats:** accuracy overall, by asset, over time (weekly), by vault type, by market condition (bucket each round by the SOL/BTC price move between open and end from `price_snapshots`: calm, normal, wild; thresholds in code with a test), participation frequency, streak history, consistency (stddev of weekly accuracy, shown only after 20 tickets), strengths and areas to improve (plain sentences from rules, no AI; e.g. "BTC calls: 61%, your best asset").
5. **Routes:** `GET /api/v1/profiles/:handle/stats`, `/stats/series?metric&period`, `/history?cursor` (cursor shape same as the indexer's). Cache computed JSON in D1 columns, plus an in-isolate cache of 30 s. Never aggregate over `tickets` on a request.
6. **Verified achievements (F4.3.07):** show each badge with the evidence signatures that prove it (from `progression`, which stores them). No signature, no "verified" label.
7. **App:** public profile page (header, level and badges, headline numbers, charts, history list, privacy-aware), `/me/stats` personal dashboard (accuracy over time, SOL vs BTC, YES vs NO tendencies, by market condition, by time of day, consistency, strengths, improvements), edit-profile sheet. Charts are small inline SVG, no chart library. Share button calls `sharing-growth`'s helper when it exists, hidden until then.
8. **Flag:** `profiles` (PostHog, off by default) plus a Worker var `FEATURE_PROFILES=off` that makes the routes return 404.

## Budget and abuse
- Public profile reads are 1 to 2 D1 reads from precomputed rows. Rollup writes are batched per cron tick (one `db.batch` per 50 players), well under 100k writes a day.
- Cache API does nothing on `*.workers.dev`: use D1 columns and the isolate cache only. No KV writes on the hot path.
- Handle squatting and impersonation: reserved words, a check against "looks like a wallet or brand" patterns, one handle per wallet, change rate limit, report hook left for `moderation`. Profile writes need a session and the rate limiter. Text is stored as plain text and escaped on render.
- Stats never feed payouts. A profile number is a display of chain data.

## Done when
- Backfilled stats for the live devnet wallets equal a hand count from `GET /players/:wallet/tickets` for at least three wallets (test fixture).
- Tests: accuracy and streak math (empty, one ticket, voided rounds excluded, ties), rollup run twice gives the same rows, rebuild equals incremental, privacy (hidden wallet, private profile returns 404 to others), handle rules and reserved names, unsigned edit rejected (401), someone else's profile edit rejected, rollup failing halfway resumes from its cursor.
- Playwright: sign in, claim a handle, see the profile at 400 and 1280 px; with the flag off the route shows the placeholder.
- Research notes: player statistics and small-sample ranking (Wilson), profile privacy on public chains. ADR: avatar storage and handle rules. CURRICULUM rows for 13.10.16 (player statistics), 13.9.02 (user profiles), 13.11.29 to 13.11.37 (statistics) filled.
