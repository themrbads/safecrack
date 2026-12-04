# 0012. Vault modes: each mode is a pool, schedules are the crank's, at most 3 live

- Status: accepted (2026-12-04)
- Decides: how the twelve modes of roadmap 3.1 map onto the deployed program, where schedules live, and how many mode pools may run at once
- Deciders: vault-modes workstream, inside the rules of AGENTS.md
- Code: `packages/shared/src/modes.ts`, `workers/platform/src/modes/`, `workers/platform/src/routes/modes.ts`, `scripts/create-mode-pool.mjs`, `scripts/mode-canary.mjs`, `ops/crank.mjs`, `ops/mode-schedule.mjs`, `app/src/features/modes/`

## A. A mode is a pool made with the existing `create_pool`

**Decision.** Every mode is a separate pool created by `scripts/create-mode-pool.mjs <mode> --config file.json`. No program change. The table below is checked against `create_pool`: 1–2 feeds (`MAX_FEEDS = 2`), exactly 5 legs, leg kinds UP 0, BEATS 1, MOVES 2 (bps), MANUAL 3, LEG_OFF 4, `round_secs >= 60`, `valve_rounds` 0 or ≥ 2.

| Mode | Feeds | Legs | Other settings | Needs a program change? |
|---|---|---|---|---|
| `sol_only` | SOL | UP, MOVES 30/50/80/100 bps | | no |
| `btc_only` | BTC | UP, MOVES 25/55/80/145 bps | | no |
| `multi_asset` | SOL, BTC | BEATS, UP SOL, UP BTC, MOVES SOL 30, MOVES BTC 25 | | **for more than 2 assets: yes** (`MAX_FEEDS = 2` is part of the `Pool` layout) |
| `high_difficulty` | SOL, BTC | BEATS, MOVES SOL 50, MOVES BTC 55, UP SOL, UP BTC | valve 12 | no (more than 5 legs would need one) |
| `beginner` | SOL, BTC | UP SOL, UP BTC, BEATS, OFF, OFF | stake 1 play-USDC | no (LEG_OFF from chain-v2) |
| `weekend_mega` | SOL, BTC | classic | rounds 3600 s, valve off, pot seeded with `fund_pot` | no |
| `event`, `themed`, `limited_time` | SOL, BTC | classic (overridable in the config) | `startsAt` / `endsAt` | no |
| `community`, `tournament` | SOL, BTC | classic | `tag` (community id / tournament id), `owner` | no |
| `sponsored` | SOL, BTC | classic | sponsor funds with `fund_pot` | no |

**Follow-up for `chain-v2b`** (the orchestrator decides): multi-asset vaults with 3 or more coins need `MAX_FEEDS > 2`, which changes the `Pool` account size; it should be a new `PoolV2` account, not a resize. Until then multi-asset means SOL and BTC.

**Why.** The program already keeps money and results per pool, so a mode can't touch the main pool. One instruction, one crank loop, one indexer path.

## B. Schedules are soft on chain and enforced by the crank

`open_round` is permissionless (anyone may open a round up to 2 ahead, and ids may skip), so the chain can't enforce "weekends only". **Decision:** the crank opens a mode pool's round only if `roundAllowed(schedule, startsAt, endsAt, lockTs)` says so (`ops/mode-schedule.mjs`, the same rules as `packages/shared/src/modes.ts`, kept equal by a parity test). Schedules are UTC (no DST) weekly windows; a window's `to` minute is inclusive, so Sun 23:59 closes at Monday 00:00. After `endsAt` the crank opens nothing new and the last round settles normally. If someone opens a round outside the window by hand, it still settles and pays normally: the schedule is about when we offer tickets, never about who gets paid.

**Source of the schedule:** `deployments/devnet.json` `modePools` (what the crank reads). The D1 `vault_modes` row has the same schedule for display. Status there: `draft` (canary script only), `live` (crank + game API serve it), `ended` (crank only finishes open rounds).

## C. The registry is display only

`vault_modes` (D1, migration 0009) holds title, theme, schedule, tag, owner and sponsor. It never decides a payout or opens a round. The sponsor name is shown **only** when an indexed `PotFunded` event proves that wallet funded the pool. Theme is one of four token accents plus a short plain-text tagline (no `<>`, no control characters). Admin writes need a session wallet in `ADMIN_WALLETS`.

## D. At most 3 live mode pools

**Decision.** `MAX_LIVE_POOLS = 3`. The admin flip to `live` returns 409 for a 4th. Mode pools tick every 3rd crank tick (30 s). The crank uses public devnet RPC, not Helius.

**Why** (numbers in [multi-pool-crank-cost](../research/multi-pool-crank-cost.md)): the main pool's crank alone is ~1.56M reads a month, over Helius free (1M); each mode pool at 30 s adds ~520k. Public devnet's per-IP limit fits the main pool plus 3. The Worker's `/state` reads only cost while a vault is open in someone's browser.

## E. Canary before live

Every new mode pool starts `draft`, runs `scripts/mode-canary.mjs` (a win with claims, a rollover, a void with refunds, a settle after the void), and only then goes `live` in `deployments/devnet.json` and in the registry. Results: `docs/research/vault-modes-canary.md`.

## Rejected

- One pool with a per-round mode switch: would let a mode change an open round, and mixes pots.
- Schedules on chain: needs a program change, and the permissionless `open_round` would still need a new check.
- A KV-cached registry: KV allows 1k writes a day; an isolate cache over one D1 batch per minute is enough.
