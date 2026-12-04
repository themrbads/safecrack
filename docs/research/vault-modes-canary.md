# Vault modes on devnet: canary record

Every mode pool runs four canary rounds before it goes live (ADR 0012 E): a settle with a winner and claims, a rollover, a void with refund claims, and a settle after the void. This file records what has run and what is still to run.

## Already proven on devnet (chain-v2 canary, 2026-12-04)

The chain-v2 workstream's canary pool 4 `6RUhY41uwTDhvkEFhfxzgSGNEpK9i3japHnQhkkW6LP7` **is a beginner pool** (3 live calls, 2 `LEG_OFF`, 5-minute rounds) **whose pot was seeded by a sponsor with `fund_pot`**. So the two program features the beginner and sponsored modes rely on have already run end to end. Full list: `deployments/canary-devnet.json`, write-up: [chain-v2-canary](chain-v2-canary.md).

| Step | Signature |
|---|---|
| Create the beginner pool (legs 3 and 4 off) | `2HEgLJ5iSr5zVaYkNeuVENUJjoDxxe2vChHAbfZKk92gjquTrCCxYSJCLbdg8oh6aVsboN8uCTPDRi9HqY5gJeRF` |
| Sponsor `fund_pot` 10 (carry 0 → 10, emits `PotFunded`) | `2k441qT5ionn4krYa9EQX1P4DXGjaztUXaBKxUSM9HHTS8DWVjYSNnJX8u7VAgL7NbmfxnQdE2GBBZBvgfwXGJHH` |
| Void + refunds (round 2) | `4aMiDpCDHV7tkrRz4YKe3R44DSBZ21XWu9tvFMagdZdFVoSF45RtrmxdoiBGS8MwP1uHCKMKLbHscJnm2FvphMt` |
| Settle, no winner → rollover (round 13, carry 10 → 15) | `QLfQ9QM2MzRduMBsjDXDNyPorHJMGYjUsWprb7TQkwm6wytA1A7SBrtnW9M7E2LiozVUpK3ifYxo8ES6XxfUM2E` |
| Settle with 1 winner taking 60 (round 14) | `MfScwPn31f6LnpGpRvWyRzusMyVEBN9FKhB1m5WS2zywfSzWeB3x3aMMxWjvLvd4vrxQR69fb1C7NSufrHsc3Dn` |
| Claim (round 13 ticket, closed, rent back) | `23gqZFMifse19ESYetZXtZJDdbGcZx3uS3iZh8mwKKJGHDv3KVfx4rmBYcea8dEcDw8LEfDuiHrWStGy3D5NFBRo` |

A pick of "yes" on an off call was refused with `BadPicks` before any money moved.

## Still to run: the mode pools themselves

These need the ops key, which agent sessions don't use. The orchestrator runs them from the repo root (after `cd ops && npm ci --prefer-offline` once). Each `create-mode-pool` run appends a `draft` entry to `deployments/devnet.json` `modePools` and takes the next pool id, so run them one after another, not in parallel. Every config was checked with `--dry-run` (create_pool encodes to 466 bytes).

```sh
API=https://safecrack-staging.playsafecrack.workers.dev   # needs migration 0009 and the ops wallet in ADMIN_WALLETS

# 1. Create the six pools as drafts (the Railway crank leaves drafts alone) and register each row
node scripts/create-mode-pool.mjs beginner        --config scripts/mode-configs/beginner.json        --register $API
node scripts/create-mode-pool.mjs sponsored       --config scripts/mode-configs/sponsored.json       --register $API --fund 25
node scripts/create-mode-pool.mjs sol_only        --config scripts/mode-configs/sol_only.json        --register $API
node scripts/create-mode-pool.mjs btc_only        --config scripts/mode-configs/btc_only.json        --register $API
node scripts/create-mode-pool.mjs high_difficulty --config scripts/mode-configs/high_difficulty.json --register $API
node scripts/create-mode-pool.mjs multi_asset     --config scripts/mode-configs/multi_asset.json     --register $API

# 2. Canary: four rounds each, all six in one process (about 1h15 for the 15-minute pools,
#    25 min for the 5-minute beginner pool). Addresses: deployments/devnet.json modePools.
node scripts/mode-canary.mjs <beginner> <sponsored> <sol_only> <btc_only> <high_difficulty> <multi_asset>

# 3. Results: deployments/mode-canary-devnet.json ("passed": true per pool). Copy them into the table below.

# 4. Go live, at most 3 at once: set "status": "live" for those pools in deployments/devnet.json,
#    restart the crank and deploy the Worker (both read that file), then flip each registry row
#    (the flip answers 409 until devnet.json lists the pool live):
node scripts/mode-status.mjs <pool> live --api $API
```

**Before step 4, and before any Railway env change** (ADR 0012 F, G, H):

```sh
# Crank RPC soak: read-only, no key. Ten minutes at the crank's tick. Needs the failover code deployed.
RPC_URLS="https://api.devnet.solana.com,<helius devnet url>" node scripts/rpc-soak.mjs --passes 60
# then one real pass of the crank with the same env, a few times:  cd ops && RPC_URLS=... node crank.mjs --once
```

Crank env on Railway once the soak passes: `RPC_URLS` (public first, Helius second), `MODES_STATUS_URL=$API/api/v1/modes/status` (lets an admin end a pool without a deploy), optional `MIN_OPS_SOL` (default 2). Leave the relayer's `RPC_URL` as it is. Watch the ops SOL balance for the first day: an empty pool opens one round every 2 hours (about 0.04 SOL a day) and a played 15-minute pool about 0.3 SOL a day.

`--fund 25` mints 25 play-USDC to the ops wallet and calls `fund_pot`, so the indexed `PotFunded` event proves the sponsor (the ops wallet, named "Safecrack") and the sponsor line appears on the card. The weekend mega config (`scripts/mode-configs/weekend_mega.json`) is ready too; its rounds are an hour long, so its canary takes about 5 hours.

| Mode | Pool | Win + claims | Rollover | Void + refunds | Settle after void | Passed |
|---|---|---|---|---|---|---|
| beginner | | | | | | not run |
| sponsored | | | | | | not run |
| sol_only | | | | | | not run |
| btc_only | | | | | | not run |
| high_difficulty | | | | | | not run |
| multi_asset | | | | | | not run |

## What the canary checks, and why each round

- **A, every allowed ticket:** one ticket per pick combination the pool allows (32, or 8 for a beginner pool), so exactly one ticket must win whatever the prices do. Proves settle with a winner, the share math and claims for winners and losers.
- **B, one ticket:** usually loses, so the pot rolls over into the next round's carry.
- **C, start price skipped:** the script never records the start price, so the round must void after the price window and the ticket is refunded by `claim`.
- **D, one ticket after the void:** proves the pool keeps working after a void (round ids, carry).

Failure paths the script handles: `NoValidPrice` (Pyth not updated yet) is retried quietly each 5 s; any other failed step is logged and the round is retried or voided. Each step's signature is saved as soon as it lands, so a crash loses nothing.
