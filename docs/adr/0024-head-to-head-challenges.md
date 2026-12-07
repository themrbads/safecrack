# ADR 0024: Head-to-head challenges: lifecycle, indexer handler registry, leaderboard sample rule

Status: accepted, 2026-12-06. Workstream: `head-to-head`. Research: `docs/research/head-to-head-matchmaking-and-rivalries.md`, `docs/research/duel-transaction-flows.md`. (The brief asked for three ADRs; `wt claim adr` gave one number, so the three decisions are sections A, B and C of this file.)

## A. Challenge lifecycle: the chain decides money, D1 decides what to show

A `challenges` row is created only **after** the `Duel` exists on chain. Money never depends on the row.

```
invited ──accept_duel──▶ accepted ──both linked──▶ linked ──settle_duel──▶ settled
   │                        │                          
   ├─ decline (off-chain) ─▶ declined
   ├─ lock passes ─────────▶ expired ──cancel_duel──▶ cancelled
   ├─ block between pair ──▶ blocked  (stake stays the challenger's to cancel)
   └─ cancel_duel ─────────▶ cancelled
```

- `invited` covers both named and open challenges (`opponent` null for open).
- Statuses that come from the chain (`accepted`, `linked`, `settled`, `cancelled`) are written by the indexer handlers and are idempotent. Statuses that exist only off chain (`declined`, `expired`, `blocked`) are written by the API or the expiry job and never overwrite a chain status that is further along (`settled`/`cancelled` win).
- A decline is a plain `POST /decline`, silent to the challenger except for the status; the same challenger cannot re-challenge the same opponent for 1 hour.
- Expired means the lock passed with the duel still open; the challenger sees "Cancel and get stake back". An accepted duel is not expired by the job: the program refunds both if a side never linked.
- The app caps stakes at 100 play-USDC (presets 5, 10, 25, 50). The program has **no maximum**, so a hand-built transaction can use a bigger stake. The API accepts such a duel and shows its real stake; the cap only limits what the app offers.
- **Hidden wallets.** API responses carry `ProfileCard`s and never a wallet beside a card. An opponent is named by handle and resolved server-side. The on-chain `Duel` and the create transaction expose the wallet, and the app says so before a hidden-wallet player creates one. Records and rivalries for a hidden wallet are keyed by the card (`/vs/:a/:b` accepts handles only).

**Rejected.** Storing the challenge first and creating the duel after (money and read model could disagree, and a never-created duel would sit as "invited" forever). Letting the app link tickets for players (breaks "the player signs only what they chose").

## B. Indexer handler registry

`workers/platform/src/indexer/handlers.ts` is a map from program instruction name to handler, one module per workstream (`MODULES`). `applyTransactions` calls it once per decoded instruction, right after the core handler. A handler gets the transaction, the instruction (args, accounts, events) and a writer that only queues SQL on the existing D1 batch. A handler that throws is logged and its statements are dropped; the core read model is never blocked. Handlers must be idempotent and may not write core tables.

Why a registry and not edits to `apply.ts`: duels and tournaments land in the same week, both need indexing, and `apply.ts` is a 700-line file the indexer owns. The registry is one line per workstream.

Duel handlers key off **instruction args and accounts** and use the event only for settle (the scores and winner exist only there). If the log is truncated, `DuelSettled` is missing (a settled Duel account is closed, so it cannot be read back): `settled_at` is still set from the instruction, the scores stay NULL and the duel is not counted in a record until a force reindex. The duel page computes the result itself from the linked picks and the round's result mask (`duelOutcome` in `packages/shared/src/challenges.ts`).

`duel_pairs` is recomputed for a pair from the `duels` rows on every `DuelSettled` (a count over that pair's settled rows, not an increment), so a replay cannot double count and a force reindex rebuilds it.

## C. Leaderboard sample rule

The challenge leaderboard ranks by wins, shows win rate, and gives a rank only to players with **at least 5 settled duels** (same idea as `docs/research/ranking-small-samples.md`: a 2-0 player is not "the best"). Players under 5 are listed unranked on their own record page, never on the board. `hideFromBoards` profiles are skipped. A pair with more than 10 settled duels between them counts **once per day** toward the board (wash-duel farming), but the record on both profiles still shows every duel. A "settled duel" for records and the board is one where both sides linked and the round was not voided; a tie counts toward the 5 but not as a win, and a refund because of a void or an unlinked side is stored but is not a record (nobody played it).

## D. Deploy order

**Apply migration `0030_head_to_head.sql` before deploying the Worker.** The duel handlers write `duels`, `duel_links` and `duel_pairs` in the indexer's second batch; without 0030 every duel write is skipped and logged as `indexer.handler_batch_failed`, and the rows only come back with a force reindex (`scripts/reindex.mjs`). See also the "Migrate before deploy" note in `docs/roadmap/WAVES.md`.

## Consequences

- Tournaments add their module line to `MODULES` and rebase on the registry PR.
- D1 tables: `challenges`, `challenge_attempts` (rate limits), `challenge_board_daily`, `duels`, `duel_pairs`. Prefix `challenge_` / `duel_`.
- The Worker flag is `FEATURE_HEAD_TO_HEAD` (`"on"` to serve); the app flag is `head_to_head`.
