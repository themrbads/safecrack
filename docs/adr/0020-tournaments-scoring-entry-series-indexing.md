# 0020. Tournaments: scoring and `rules_hash`, entry rules, series and finals, escrow events

- Status: accepted (2026-12-06)
- Decides: how a tournament is scored and proven, who may enter, how finals are seeded, and how the Tournament escrow events reach D1
- Deciders: tournaments workstream, inside the rules of AGENTS.md. Builds on ADR 0004 C (escrow and Merkle root), ADR 0011 (wash tails), ADR 0012 (mode pools).
- Code: `packages/shared/src/tournament-scoring.ts`, `packages/shared/src/tournaments.ts`, `workers/platform/src/tournaments/`, `workers/platform/src/routes/tournaments.ts`, `workers/platform/migrations/0026_tournaments.sql`, `ops/tournament-score.mjs`, `scripts/create-tournament.mjs`, `app/src/features/tournaments/`
- Research: [formats and scoring](../research/tournament-formats-and-scoring.md), [prize distribution](../research/tournament-prize-distribution.md), [deterministic scoring](../research/deterministic-scoring-scripts.md)

## A. Scoring is one pure file; its hash is the on-chain `rules_hash`

**Decision.** `scoreTournament(rules, input)` lives in `packages/shared/src/tournament-scoring.ts`. It imports nothing and uses only syntax Node can strip, so the Worker (live standings, cached) and `ops/tournament-score.mjs` (final tree) run the same bytes. Per round, per wallet, only the **best ticket** counts: `correct calls x pointsPerCall + perfectBonus if every active call is right`. Ties in a round go to the earlier ticket. Totals tie-break by earlier last scoring ticket, then more rounds. Wallets equal on all three share a rank and split the prize places they cover.

`rules_hash = sha256("safecrack-tournament-v1" | sha256(file bytes) | sha256(canonicalRules(rules)))`. `scripts/create-tournament.mjs` computes it and passes it to `create_tournament`; the registry stores the same hex.

**Why.** One implementation cannot drift from itself; a hash of the file means a live tournament can't be re-scored by different code. Best-ticket-per-round removes any benefit from buying volume.

**Alternatives rejected.** Sum of all tickets (rewards money, not skill). A scripting DSL (more surface for bugs). Computing the score on chain (reading thousands of tickets far exceeds the 1.4M CU limit, see merkle-distributors).

**Inputs that are not on chain** are passed in and published with the result: the entrant list with registration times, and the zeroed-ticket list (ADR 0011 wash flags). A hidden-wallet entrant appears in the public bundle as `hidden:<n>` without a wallet; the organizer script, which has the real list, is what builds the tree. Any hidden player can verify their own row with their wallet.

**Trust.** Same as ADR 0004: the organizer posts the root. Mitigation is the public script, the published leaf hashes (a root rebuilt from them must equal the chain), and the in-app "verify my row". The program caps claims at `prize_total`, so a wrong list can't take more than was funded.

## B. Entry rules are data, checked on register and shown before

**Decision.** `tournaments.entry` is JSON: `minLevel`, `minTickets`, `communityId`, `inviteOnly`, `maxEntrants`, `registerUntil`. All that are set must pass. The pure `checkEntry()` in `packages/shared/src/tournaments.ts` returns one line per rule ("You need level 3"); the Worker runs it on `POST /tournaments/:id/register` and returns the same list on every `GET /tournaments/:id` for the viewer, so the player sees what they need before trying. Sanctions use `canInteract`-style checks and always answer the generic "You can't join this tournament". Invites use `canInteract(..., "invite")` and `tournament_invite`. Registration is idempotent (primary key) and rate limited 10 a minute per wallet.

**Why.** Data, not code, so a community or the schedule can pick rules without a deploy, and the app can show them.

## C. Series and finals

**Decision.** A `tournament_series` row groups qualifiers (the weeks of a season, or any list) and optionally a `final`. When the last qualifier of a series closes, the job copies its top `top_n` into `tournament_qualifiers` with `PRIMARY KEY (series_id, wallet)` (a wallet that wins two qualifiers still holds one seat; the better rank is kept) and creates the final's entries from them. Qualification rows are copied once and never recomputed.

**Why.** Dedupe in the key makes the copy safe to run twice (job retries), and a stored snapshot means a later change to a qualifier's standings can't change who is in the final.

## D. Indexer extension for the five `Tournament*` events

**Decision.** The indexer's handler registry (landed by head-to-head) gets handlers for `TournamentCreated`, `TournamentFunded`, `TournamentRootPosted`, `TournamentPrizeClaimed`, `TournamentReclaimed`. Each upserts one `tournament_chain` row keyed by the deterministic event id (`signature:ixIndex:type`) and updates the registry row's `funded`, `root`, `claims`, `reclaimed`, `claim_deadline`, so replay is a no-op. Until the registry is on main, `tournament_chain` stays empty and the registry fields are updated by the `POST /internal/tournaments` and `/result` calls the ops scripts make after it sees the transaction confirm. The shared event names `TournamentStarted` and `TournamentCompleted` are not published: nothing consumes them. Completion reaches progression as `tournament.completed` external events (`tc:<id>:<wallet>`) and the feed as `tournament_result` activity, both from the close step of the job.

**Why.** Chain stays the source of truth for money. D1 shows funded, root and claims for display and for "Root matches the chain".

## Other choices (small)

- **Ids** are slugs (`daily-2026-12-08`), also the leaderboard scope `tournament:<id>` and the room ref. The on-chain `tournament_id` is the window start timestamp, stored as `chain_id`.
- **No cash prize without a funded escrow.** An unfunded tournament runs points-only (standings, badges, history). Agents don't hold the ops key; `scripts/create-tournament.mjs` is run by the orchestrator (HUMAN-NEEDED entry added).
- **Flag.** `FEATURE_TOURNAMENTS="off"` on the Worker, PostHog flag `tournaments` in the app; both gated `=== "on"`.

## Addendum (review of PR #51)

- **Paging.** Tickets are read ordered by (round position, ticket address). A round is marked done only after its last page; a page that fills up finishes the rounds before the overflowing one, and the overflowing round is then read alone with a ticket cursor.
- **Standings.** `tournament_scores` are written from the shared `standingsFrom` (absolute values) whenever a wallet's round rows are replaced or removed, or `bestRounds` is set; plain additions use an exact delta. Ranks are computed in SQL with the same order as the shared function.
- **Rescan.** One rescan of the whole window 30 minutes after it ends (`rescored`), so tickets indexed late are counted; a wallet banned (globally or in this tournament) is removed at scoring and at the close.
- **Round robin.** `score_tick_at` records each tournament's turn, so one with nothing to score can't hold every tick. The job asks the shared cron budget (PR #42) before each step.
- **Prize list.** Accepted only after ranking (`final_step >= 1`), only while the root is not on chain and nothing is claimed; each leaf is rebuilt from (escrow, wallet, amount) and every wallet and rank must match the Worker's own standings; amounts are text. The one batch is atomic. `POST /internal/tournaments/:id/chain` records escrow state (root, claims, claimed wallets) until the indexer handlers land, and moves a closed prize tournament to `paid`.
- **Privacy.** A player who is not shown by name gets no amount and no leaf in the public prize view (leaf = sha256 of tournament, wallet, amount, so a guessed wallet could be tested against it); `leavesComplete` says whether the root can be rebuilt from the public leaves.
- **Content checks.** A `hold` verdict stores an announcement or community tournament hidden (author only, never notified, never opened) and reports it; `block` is refused.
- **Sybil.** Open-entry tournaments are points-only; cash prizes need `entryGateForPrizes`.
