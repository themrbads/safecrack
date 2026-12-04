# 0012. Vault modes: each mode is a pool, schedules are the crank's, at most 3 live

- Status: accepted (2026-12-04)
- Decides: how the twelve modes of roadmap 3.1 map onto the deployed program, where schedules live, and how many mode pools may run at once
- Deciders: vault-modes workstream, inside the rules of AGENTS.md
- Code: `packages/shared/src/modes.ts`, `workers/platform/src/modes/`, `workers/platform/src/routes/modes.ts`, `scripts/create-mode-pool.mjs`, `scripts/mode-canary.mjs`, `ops/crank.mjs`, `ops/mode-schedule.mjs`, `ops/rpc-failover.mjs`, `scripts/rpc-soak.mjs`, `app/src/features/modes/`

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

**Source of the schedule:** `deployments/devnet.json` `modePools` (what the crank reads). The D1 `vault_modes` row has the same schedule for display. Status: `draft` (canary script only), `live` (crank + game API serve it), `ended` (crank only finishes open rounds). How the two lists agree is section H.

## C. The registry is display only

`vault_modes` (D1, migration 0009) holds title, theme, schedule, tag, owner and sponsor. It never decides a payout or opens a round. The sponsor name is shown **only** when an indexed `PotFunded` event proves that wallet funded the pool. Theme is one of four token accents plus a short plain-text tagline (no `<>`, no control characters). Admin writes need a session wallet in `ADMIN_WALLETS`.

## D. At most 3 live mode pools

**Decision.** `MAX_LIVE_POOLS = 3` (`packages/shared/src/modes.ts`; the crank's copy in `ops/mode-schedule.mjs` is checked equal by a test). Three places enforce it: the admin flip to `live` returns 409 for a 4th, the Worker serves at most 3 live entries of `modePools`, and the crank opens rounds for at most 3 non-ended mode pools. Mode pools tick every 3rd crank tick (30 s).

**Why** (numbers in [multi-pool-crank-cost](../research/multi-pool-crank-cost.md)): the main pool's crank alone is ~1.56M reads a month, over Helius free (1M); each mode pool at 30 s adds ~520k. Public devnet's per-IP limit fits the main pool plus 3. The Worker's `/state` reads only cost while a vault is open in someone's browser. The SOL cost is in section F.

## E. Canary before live

Every new mode pool starts `draft`, runs `scripts/mode-canary.mjs` (a win with claims, a rollover, a void with refunds, a settle after the void), and only then goes `live` in `deployments/devnet.json` and in the registry. Results: `docs/research/vault-modes-canary.md`.

## F. The ops SOL budget: rent, not fees, is what runs out

**Problem.** `open_round` creates a `Round` account (317 bytes including the 8-byte discriminator, **about 0.0031 SOL of rent**), and the program never closes rounds, so every round the crank opens costs its rent for good. Devnet airdrop is closed, so the ops wallet cannot be refilled, and if it runs dry the classic game stops too. Opening on the clock for every live pool, played or not, burns:

| Pool | Rounds a day | SOL a day (rent) | SOL a month |
|---|---:|---:|---:|
| 15 min, always open | 96 | 0.30 | 9 |
| 5 min, always open | 288 | 0.89 | 27 |
| 1 hour, always open | 24 | 0.074 | 2.2 |
| three 5-minute pools (worst case) | 864 | 2.7 | 80 |
| an empty pool, one round per 2 h | 12 | 0.037 | 1.1 |

Transaction fees (about 4 transactions a round at 5,000 lamports) add under 5% on top.

**Decision.** Three guards in the crank, all in `ops/crank.mjs` with the rules in `ops/mode-schedule.mjs` (unit-tested):

1. **Schedule gate** (section B): nothing opens outside the mode's window.
2. **Demand gate.** A mode pool opens every round only while it is *played*: some round among the last four opened has a ticket. A pool that is not played but is funded (`carry > 0`, which is where a sponsor's `fund_pot` lands) opens one round an hour. A pool with no tickets and no pot opens one round every 2 hours. The first ticket in an open round makes it played again, and the next tick opens the rounds ahead normally. So an unplayed pool costs at most 0.037 to 0.074 SOL a day, and a played one costs what a full pool costs, which is paid for by real play.
3. **Balance floor.** Each mode pass reads the ops balance once (`getBalance`). Under `MIN_OPS_SOL` (default 2) the crank opens **no** mode rounds and logs `LOW OPS BALANCE` (at most every 10 minutes). Settling, voiding and refunds still run, so nobody's ticket is stuck. The main pool is never gated.

**An idle pool is hard to play, on purpose.** With no tickets it offers one round every 2 hours (an hour if funded), so a visitor can open a mode vault and find no vault open. The pool card says when the next vault locks, or "No vault open yet. The first ticket opens the next one." **A demo or judging pool must be warmed first:** buy one canary ticket in its open round (`scripts/mode-canary.mjs` does this) so the pool counts as played and keeps opening rounds, and check the card shows a lock time before showing anyone.

The worst case that remains is three played 5-minute pools (2.7 SOL a day), which needs real players on all three; the floor stops it from ever draining the wallet below 2 SOL.

**Follow-up for `chain-v2b`** (the orchestrator decides): a `close_round` instruction (settled round, no unclaimed tickets, rent back to the payer) would turn this cost into a loan. It changes the program, so it is not done here.

**Rejected:** longer rounds as the only fix (they change the product and still cost rent while idle); closing the demand gate for funded pools (a sponsor's pot would sit with no open round).

## G. RPC: the crank fails over, the relayer stays alone

**Problem.** Moving the crank's reads to public devnet RPC (so they don't spend the Helius free month) puts it against public limits (documented as 100 requests per 10 s per IP and 40 per method; **not re-verified**, the docs page answered 429). The relayer (`ops/server.mjs`) runs in the same process and IP on Railway, so a 429 meant for the crank could hit a player's ticket relay.

**Decision.**
- `ops/rpc-failover.mjs` gives the crank a `fetch` that tries `RPC_URLS` in order (public first, Helius second) and moves on at a 429, 403, 5xx or network error; a failed endpoint is tried last for a minute. Only the crank asks for it (`connect(ops, { failover: true })`).
- `ops/server.mjs` and every other script keep a single `RPC_URL`, so the relayer never shares a rate-limit bucket decision with the crank, and can be given its own endpoint.
- The soak is `scripts/rpc-soak.mjs` (read-only, no key): it repeats the crank's reads on the crank's tick through the same failover and reports per endpoint. A `--once` loop of the real crank is the second check.
- **The orchestrator must not change the Railway env (`RPC_URL` or `RPC_URLS`) until this failover is deployed and the soak has passed.** The crank also reads `MODES_STATUS_URL` (section H); unset, it uses devnet.json alone and logs that at startup. The crank keeps the last good registry answer if a read fails, so a D1 blip never reopens an ended pool, and a `MIN_OPS_SOL` that is not a positive number falls back to 2.

## H. One list decides what runs; the registry can only stop it

**Problem.** The crank and Worker follow `deployments/devnet.json`; the registry and the pool cap live in D1. Flipping a pool to `ended` in D1 would not stop the crank, and a D1 `live` row with a `draft` json entry would list a vault the game API answers 404 for.

**Decision.**
- *devnet.json is the list of what may run.* The admin flip to `live` returns 409 unless `modePools` lists that pool `live` (so the registry never shows a vault the API can't serve), and the flip is **one SQL statement** that checks the live count and that the indexer has seen the pool, so two flips can't both pass the cap.
- *The registry can stop a pool without a deploy.* `GET /api/v1/modes/status` (no flag, public, 30 s cache) returns each row's status. The crank reads it (`MODES_STATUS_URL`) every 5 minutes and takes the stricter of the two: a pool `ended` or `draft` in either place opens no new rounds, and still finishes the rounds it has. If the registry can't be read the crank uses devnet.json alone.
- *`FEATURE_MODES` off means classic only everywhere:* `/game/state?pool=` and `/game/prepare` answer 404 for a mode pool, the relay refuses mode-pool tickets, and `/modes` answers 404.
- *A bad entry never crashes anything.* The crank and the Worker skip (and log) an entry that isn't a valid address, is listed twice, has an unknown status, or is past the cap. CI fails on any of those in the real file (`workers/platform/test/deployments.test.ts`, `ops/mode-schedule.test.mjs`).

## I. Nested move bands: the builder won't build a ticket that can't win

In `sol_only` and `btc_only`, four calls are "moves more than X bps" on the same coin, so a yes on a bigger band means yes on every smaller one: only 10 of the 32 tickets can ever win (up or down, times how many bands were beaten). The ticket builder now applies that when a call is set (yes sets the smaller bands to yes, no sets the bigger ones to no) and says so on the page, instead of letting a player pay for a ticket that cannot win. The program is unchanged; it would still accept the other tickets from another client.

## Rejected

- One pool with a per-round mode switch: would let a mode change an open round, and mixes pots.
- Schedules on chain: needs a program change, and the permissionless `open_round` would still need a new check.
- A KV-cached registry: KV allows 1k writes a day; an isolate cache over one D1 batch per minute is enough.
- Letting the registry (D1) start a pool: it would need the crank to trust off-chain state with money-adjacent work. The registry may only stop things.
