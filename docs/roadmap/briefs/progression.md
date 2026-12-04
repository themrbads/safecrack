# Brief: progression (Wave 2)

Read `AGENTS.md` first. Tracker rows: workstream `progression` (Parts 3.3, 3.4, 10.1).

## Goal
Give players a reason to come back: XP and levels, achievements, streaks, and daily and weekly challenges. Everything is derived from chain data, so it can be rebuilt and nobody can fake it.

## You own
- `workers/platform/src/routes/progression.ts` (plus one mount line), `workers/platform/src/progression/` (XP rules, achievement and quest evaluators, reset jobs)
- `app/src/features/progression/` (routes `/quests`, level and streak chips, achievement shelf, unlock toasts)
- `packages/shared/src/progression.ts` (XP table, level curve, achievement and quest definitions as typed data, so the API, app and docs share one list). Additive.
- Your D1 migrations (`wt claim d1`), research notes and ADRs on gamification.

## Consumes
- `indexer`: `tickets`, `rounds`, `chain_events` and the shared events (`ticket.entered`, `round.settled`, see `packages/shared/src/events.ts`). You read by cursor from the read model through the `jobs.ts` registry (created by whichever Wave 2 workstream merges first). See its PR for exact columns.
- `profiles-stats`: `packages/shared/src/stats.ts` for streak and accuracy math. Don't write your own copy. Profiles show your level and badges.
- `platform-core`: sessions, rate limiter. `app-foundation`: router, Query, `useFlag`.
- `vault-modes`: mode of a pool ("participate in a special vault"). Until it lands everything is `classic`, so that quest simply stays locked.
- Waves 3 and 4 (communities, tournaments, social-graph, notifications) will emit events for community challenges, tournament completion, friend and followed-player activity and notifications. Build the evaluators and the feed shape now, accept those events through one function `ingestExternalEvent()`, and show them as "coming soon" until those events exist. No fake data.

## Build
1. **XP ledger:** `xp_ledger` (id = deterministic `wallet:source:sourceId`, unique, wallet, amount, reason, created_at, evidence signature). Inserting the same id twice is a no-op. XP comes from: a ticket entered (small), a correct call, a perfect ticket, a streak step, a completed challenge. Rules live in `shared/progression.ts` with a version number. Level = a smooth curve (research a good one, document it), `player_progress` holds the cached total and level.
2. **Achievements (3.4):** typed definitions with a rule and a tier: winning streaks (3, 5, 10), participation streaks (days in a row), accuracy milestones (needs a minimum of 50 calls), SOL mastery and BTC mastery (accuracy per asset above a bar over 100 calls), total vault milestones (10, 100, 1000), seasonal achievements (a `seasons` table with start and end dates), historical records (personal bests). `achievements_earned` rows keep the evidence (round ids and signatures). Mastery progression is the tier ladder per asset.
3. **Streaks (10.1.03, 3.4.01-02):** winning streak (consecutive rounds with at least one correct call? decide, write the exact rule in the ADR and test it) and a participation streak by UTC day with one "freeze" token earned per week. Rounds that voided don't break or extend anything.
4. **Challenges (3.3):** definitions for the eight kinds in the roadmap: five calls correct in a row, play three vaults, beat last week's accuracy, complete N rounds, play a special vault, beat your previous best, community challenge (event-driven, later), complete a tournament (event-driven, later). Daily set of 3 picked deterministically from the date (no randomness to store), weekly set of 3. Tracking, progress, completion states (locked, active, done, claimed, expired), history. Daily reset at 00:00 UTC and weekly at Monday 00:00 UTC by the cron registry, which only expires and creates rows. Progress is computed from tickets, not from client reports.
5. **Rewards:** XP and badges only. Never tokens, money or pot shares. A quest "claim" endpoint grants the XP once (unique ledger id) and works twice safely.
6. **Routes:** `GET /api/v1/progress/me`, `/progress/:wallet` (public part), `/quests`, `POST /quests/:id/claim` (session needed), `/achievements`, `/streaks/me`, `/feed/me` (the personal activity feed, 10.1.09 to 10.1.11, filled by later waves).
7. **App:** level and XP bar chip in the header (flagged), `/quests` page, achievement shelf on profile via a small component profiles can import, unlock toast with the brass pointer motion from the existing dial (respect reduced motion). No red guilt-trip streak warnings; wording is calm. Add a "responsible play" line in the research note and no loss-chasing prompts.
8. **Flag:** `progression` (off by default), Worker var `FEATURE_PROGRESSION=off`.

## Budget and abuse
- Evaluating after each settled round touches only wallets that played in it: one batched read of their stats rows, one `db.batch` of ledger inserts. Keep under 100k D1 writes a day (a 30-player round is about 100 writes).
- Reset jobs write rows lazily: create a player's daily set on first read, not for everybody at midnight.
- Farming: XP per ticket is capped per day, challenge XP is claimable once, and XP from tailing your own second wallet's pick does not count (use the same "linked wallet" check as `leaderboards`; write it once in `leaderboards`' module and import it, or stub it until it merges). Referral XP comes only through `sharing-growth` events after its abuse checks.
- XP and levels never change who gets paid. Non-transferable credentials (soulbound) are `solana-extras` later; leave a column `credential_ref` null.

## Done when
- Replaying all indexer history from empty gives identical `xp_ledger` totals and achievements (rebuild test), and replaying the last day twice changes nothing.
- Tests: each achievement at its edge (one short, exactly there), streak rules with voided rounds, daily and weekly boundary at 23:59:59 and 00:00:00 UTC, double claim, claim of an unfinished quest (409), claim for another wallet (403), evaluator crash halfway resumes, level curve monotonic.
- Playwright: complete a quest on staging data, toast shows, level rises, with the flag off nothing shows.
- Research notes: progression systems and XP curves, streak mechanics and ethics, idempotent ledgers. ADR: streak definition and XP rules versioning. CURRICULUM rows 13.10.01 to 13.10.08, 13.10.19, 13.10.21 filled.
