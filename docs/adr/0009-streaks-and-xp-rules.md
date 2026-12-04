# 0009. Streaks and XP: one deterministic fold over chain history, versioned rules

- Status: accepted (2026-12-04)
- Decides: roadmap Part 3.3 (challenges), 3.4 (streaks and mastery), 10.1 (retention); tracker rows F3.3.01–15, F3.4.01–12, F10.1.01–12
- Deciders: progression workstream, under ADR 0001 (free platform), ADR 0003 (indexing strategy)
- Research: [progression-xp-curves.md](../research/progression-xp-curves.md), [streak-mechanics-ethics.md](../research/streak-mechanics-ethics.md), [idempotent-ledgers.md](../research/idempotent-ledgers.md)

## Context

Players need levels, badges, streaks and daily/weekly challenges. All of it is derived from tickets and results, which the Solana program owns (roadmap 17.1). The indexer already copies them into D1 (`rounds`, `tickets`). Backfills can arrive late and out of order, the cron can crash halfway, and a rules change must not silently rewrite history. The free tier gives 100k D1 writes a day and 10 ms CPU per invocation, shared with every other cron job.

## Decision

### 1. Everything is a pure fold

`fold(wallet, state, rounds, seasons, periods)` in `workers/platform/src/progression/fold.ts` walks a wallet's settled rounds in order of (round time, round address) and returns the new state, XP ledger rows, earned badges and per-period aggregates. Round time is `closed_at`, else `end_ts`, `lock_ts`, `opened_at` (settle time picks the UTC day). Same input, same output: there is no clock, randomness or I/O inside.

- New rounds after the wallet's watermark fold incrementally.
- A round at or before the watermark (a late backfill, a voided round flipping) makes the evaluator refold that wallet from empty and write only the difference.
- So "rebuild from empty" equals "incremental", and replaying a day twice changes nothing. Both are tests.

### 2. Streak definitions (v1)

- **Good rounds in a row (win streak).** A settled round counts when the player's best ticket in it got at least 3 of 5 calls right (`STREAK_HIT_SCORE` from `stats.ts`, shared with profiles). Rounds the player skipped don't break it. A round where the best ticket got under 3 breaks it.
- **Days played in a row (participation streak).** By UTC settle day. One rest day ("freeze") is earned in each Monday-start UTC week the player plays; at most one is held. A freeze covers exactly one missed day, used automatically. Two missed days reset it.
- **Voided rounds are neutral** for both: they neither extend nor break a streak and earn nothing.

### 3. XP rules (v1, `RULES_VERSION = 1`)

| Source | XP |
|---|---|
| Ticket in a settled round | 10, plus 5 per correct call |
| Perfect ticket (5 of 5) | +100 |
| Win streak step n (n ≥ 2) | 10 × min(n, 5) |
| Day streak step n (n ≥ 2) | 5 × min(n, 7) |
| Badge | bronze 50, silver 150, gold 400 |
| Challenge claim | the challenge's XP (50–300) |

Ticket XP counts only the first 20 tickets per UTC day, so XP rewards playing regularly, not buying more tickets. Rewards are XP and badges only: they never touch money or payouts.

**Level curve:** total XP for level L is `100 × (L − 1)²`, capped at level 100. Each level costs 200 more than the last, so early levels come fast and later ones slow down without a wall.

### 4. Challenges

Each UTC day and each Monday-start week gets 3 challenges picked by a seeded shuffle of the period key (`questSet`), so every server and the app agree without storing a schedule. Nothing runs at midnight: state is computed at read time (locked, active, done, claimed, expired). Completion is recorded in the round that finished it and is sticky. Claiming writes a ledger row `wallet:quest:<period>.<quest>`; a second claim finds it and answers `alreadyClaimed`. A done challenge stays claimable after its period ends.

### 5. Versioning

Every derived row stores `rules_version`. Changing any rule above means: bump `RULES_VERSION`, add the new rule set as a new branch (old one kept for reference), and let the evaluator's crawl refold every wallet (`progression_rounds.rules_version` < current marks rounds dirty). Quest claims are never recomputed: they were the player's action. A rules change that would lower someone's level needs its own ADR.

## Consequences

- Anyone can recompute a player's XP from the chain and this document. Badges carry the entry and settle signatures as evidence.
- Costs: about 300 D1 rows written for a 30-player round (measured in `progression.test.ts`), so well under 100k/day at today's volumes; at most 2 full refolds and 40 wallets per tick.
- Linked wallets (one person, two wallets) are not merged yet; `linked.ts` is a stub until leaderboards defines links.
- Special-vault, community and tournament challenges exist in the catalog as "coming soon" until those features send events (`ingestExternalEvent`).

## Alternatives considered

- **Counters updated per event** (`xp = xp + 10`). Simple, but a duplicate or reordered event corrupts it silently, and a rules change can't be replayed. Rejected.
- **Midnight reset jobs** for challenges. Extra writes and a failure point; read-time state is free. Rejected.
- **Streaks that break on any losing round.** Punishes bad luck in a prediction game and pushes loss-chasing. Rejected for "best ticket 3 of 5" with skipped rounds neutral.
