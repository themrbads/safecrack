# Brief: vault-modes (Wave 2)

Read `AGENTS.md` first. Tracker rows: workstream `vault-modes` (Part 3.1, F3.1.01 to F3.1.12, all twelve modes).

## Goal
Turn "a vault every 15 minutes" into twelve kinds of vault players can pick from, each with its own pool, look, schedule and rules, without touching the live main pool.

## You own
- `workers/platform/src/routes/modes.ts` (plus one mount line), `workers/platform/src/modes/` (registry, schedule evaluator)
- `app/src/features/modes/` (route `/modes`, mode picker, mode badge component, themed vault header). The vault screen in `app/src/features/vault/` is app-foundation's: change it only to add the picker and badge, and say so in the PR.
- `packages/shared/src/modes.ts` (mode ids, config schema in zod, `modeForPool()`). `profiles-stats`, `progression` and `leaderboards` import `modeForPool()`; you land the file early and small. Additive.
- `scripts/create-mode-pool.mjs` (new), small additions in `ops/` for opening and settling rounds of extra pools (new files or a flagged branch only), your D1 migrations (`wt claim d1`), research notes and ADRs on modes.

## Consumes
- `chain-v2` (PR #9): `create_pool`, `fund_pot` and the `PotFunded` event, beginner legs (`LEG_OFF`: a leg whose result bit is fixed and whose pick must be 0), the canary pool and `deployments/devnet.json`. Read `docs/adr/0004-chain-v2-escrows-beginner-legs-events.md` first. Checked by the orchestrator: `create_pool` takes `args.legs` (per-leg settings are chosen per pool; see `state.rs` `Leg`). If it still can't express a mode's difficulty thresholds, write an ADR that says which modes need a program change and put those in a follow-up `chain-v2b` request (the orchestrator decides); build the others.
- `indexer`: `pools` and `rounds` carry any new pool automatically (check that the indexer handles more than one pool; if not, the smallest fix goes in with a note). `platform-core`: sessions, rate limiter, KV config cache. `realtime`: one `VaultRoom` per round already; check it works for a second pool.
- `app-foundation`: router, `useFlag`, design tokens. Crank: the Railway crank opens and settles the main pool; it already loops over a `pools` list built from `deployments/devnet.json` (`cryptoPool`, `sportsPool`, `retiredPools` in `ops/crank.mjs`), so new pools are added there, not hard-coded. `crank-cloudflare` replaces it in Wave 7, so keep your ops change small and put anything the ops key must do in HUMAN-NEEDED.

## Build
1. **Registry:** `vault_modes` (mode id, pool pubkey, title, theme JSON, schedule JSON, starts_at, ends_at, owner wallet, sponsor wallet, status draft/live/ended). Mode ids: `sol_only`, `btc_only`, `multi_asset`, `high_difficulty`, `beginner`, `weekend_mega`, `event`, `themed`, `limited_time`, `community`, `sponsored`, `tournament`. Default (no row) is `classic`.
2. **How each mode is built** (write the final table in the ADR; verify against the program, don't assume):
   - SOL-only, BTC-only, multi-asset: legs on one or both assets via pool config.
   - High difficulty: stricter leg thresholds, or more legs, if the pool config allows it.
   - Beginner: 3 live legs plus `LEG_OFF`, lower-stakes copy, hints on.
   - Weekend mega: a schedule (Fri 18:00 to Sun 23:59 UTC), longer rounds, a bigger pot seeded by `fund_pot` from the platform wallet.
   - Special event, themed, limited-time: pool created for a window; the crank stops opening rounds after `ends_at` and the last round settles normally; theme is only colours and copy from tokens.
   - Community, tournament: a pool tagged with an owner or a tournament id. `communities` and `tournaments` (Waves 3 and 4) create them through the same script and registry. Here: the tag, the filter and the badge.
   - Sponsored: the sponsor name and link show **only if** an indexed `PotFunded` event proves that wallet funded the pot; otherwise no label.
3. **Canary first:** every new mode pool is created on the canary path, runs at least four rounds (settle, rollover, void, claim), and only then does the registry row go live. Record signatures in `docs/research/vault-modes-canary.md`. Keep the main pool's layout and behaviour untouched; add a test that the main pool still reads and enters.
4. **Creating pools:** `scripts/create-mode-pool.mjs <mode> --config file.json` run by an agent or Heris with the ops key. A web admin form is out of scope. A small `POST /api/v1/admin/modes` for status flips is allowed behind `ADMIN_WALLETS` plus a session.
5. **API:** `GET /api/v1/modes` (live and upcoming, with next start time), `GET /api/v1/modes/:id`. Read from the registry with a 60 s isolate cache.
6. **App:** `/modes` shelf with a card per live and upcoming mode (countdown to start or end, what makes it different in one line, pot size), a mode badge on every vault header and ticket receipt, the ticket builder adapting to leg count (`LEG_OFF` legs shown dimmed and skipped), phone layout first. Copy uses vault, pot, call, ticket.
7. **Flag:** `vault_modes` (off by default; with it off only classic shows), Worker var `FEATURE_MODES=off`.

## Budget and abuse
- Each extra pool adds rounds and RPC reads for the crank: count them and write the numbers in the ADR (Helius free is 10 RPS and a monthly credit cap; public devnet RPC rejects Workers, so `RPC_URL` or Helius only). Cap live pools at what the budget allows (start with at most 3 at once).
- The registry is read often and written rarely: no KV writes in request paths (1k writes/day).
- Sponsor labels and theme text are text only, escaped, length-limited. Nothing off-chain decides payouts: payouts are the program's, per pool.
- Never let a mode change an already-open round.

## Done when
- At least six modes (including beginner and sponsored) have run four canary rounds each on devnet with signatures recorded, and the remaining modes are either live or have an ADR line saying exactly what program change they wait for, with the tracker note.
- Tests: schedule evaluator at window edges and weekends across a DST-free UTC boundary, `modeForPool()` default, `LEG_OFF` builder (can't pick a dimmed leg), sponsor label hidden without a matching `PotFunded` event, registry row for a missing pool, main-pool compatibility, crank failing to open a round leaves the registry unchanged, double create of the same pool rejected.
- Playwright: picker, a beginner vault buy with mocked API at 400 and 1280 px; flag off shows classic only.
- Research notes: game mode design and difficulty balance, multi-pool operation and crank cost. ADRs: mode-to-program mapping, pool cap. CURRICULUM rows 13.10.01, 13.10.17 and the Product and Game Economics rows on game design filled.
