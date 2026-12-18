# pm-AMM: live prices for each call of a vault

Research note for the "call markets" feature ([ADR 0038](../adr/0038-call-markets-pm-amm.md)). Written 2026-12-08.

## The problem it solves

A Safecrack ticket is a parlay: five YES/NO calls on SOL and BTC over 15 minutes, all five must be right. Players build tickets blind: the only crowd signal is the "yes share" of tickets already bought (`yesShare` in `app/src/lib/game.ts`), which is empty for most vaults because a vault has a handful of tickets. We want a live, honest price for each single call ("SOL ends higher: 62% YES") that anyone can move with money, and a way to back a single call without the whole parlay.

That is a binary prediction market per call. The hard part is liquidity: a 15-minute market with a thin crowd has nobody to trade against. An automated market maker solves that, and the PREDICT pm-AMM is one built for exactly this shape of market.

## How the pm-AMM works inside

Source: Moallemi and Robinson, "pm-AMM: A Uniform AMM for Prediction Markets", Paradigm, November 2024, and the PREDICT implementation (program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, SDK `@pm-amm/sdk` 0.2.0).

- **Outcome tokens.** A market holds collateral (an SPL token) and mints YES and NO tokens. One YES plus one NO is always worth 1 collateral (`redeem_pair`); after resolution each winning token pays exactly 1 (`claim_winnings`).
- **Gaussian score dynamics.** The paper models a binary "will X end above K at time T" market as a Brownian score Z_t: the fair YES price is P = Φ(Z_t / (σ·√(T−t))), with Φ the normal CDF. That is precisely our calls: "SOL ends higher than at the lock" is a Brownian price ending above its start.
- **The curve.** With reserves x (YES) and y (NO) and liquidity L, the pool sits on (y−x)·Φ((y−x)/L) + L·φ((y−x)/L) − y = 0, so the price is P = Φ((y−x)/L) and the pool value is V = L·φ(Φ⁻¹(P)). We use it in `marketState` and `quoteBuy` (`app/src/features/call-markets/pmamm.ts`): buying YES with d collateral adds d to y, solves the curve for the new x, and pays the difference (after the 2% fee).
- **Uniform LVR.** Loss-versus-rebalancing (what an LP loses to informed traders) is, for this curve, a constant fraction of pool value at every price: the LP is not wiped out when the price runs to 0 or 1, unlike a constant-product pool.
- **Dynamic liquidity.** The dynamic pm-AMM shrinks liquidity as expiry nears, L_eff = L₀·√(T−t). That keeps the expected LVR constant over time too, and releases reserves back to LPs continuously (the per-share `cum_yes_per_share` / `cum_no_per_share` accrual; `claim_lp_residuals`). Expected LP wealth at expiry is W₀/2 (paper). Every swap first accrues to "now", which is why quotes must rescale the stored reserves to the current L_eff (`marketState`).
- **Solvency.** The first deposit sets L₀ so that max(x, y) equals the deposit, and every swap reverts if the vault could not pay the winning side 1 each.
- **Fees.** 2% on the collateral leg of a buy or sell, half to the PREDICT DAO, half to the market creator (our keeper). YES↔NO swaps are free.
- **Resolution is manual.** Only the creator (`market.authority`) can resolve, after `end_ts`. There is no oracle in the program: our keeper resolves from the Safecrack round account on chain (below), which anyone can check.

## Why pm-AMM beats the alternatives for a 15-minute call

| Mechanism | What goes wrong for Safecrack's calls |
|---|---|
| Order book (CLOB) | Needs makers on both sides of each of 5 calls, re-quoted every 15 minutes, for a crowd of a few players. Empty books and no price most of the time. Makers face the worst adverse selection right before the lock, so they pull out exactly when players are looking. |
| LMSR (Hanson) | Always liquid, bounded subsidy (b·ln 2), but its liquidity b is fixed for the life of the market. At the end of a 15-minute window the outcome is almost known, so a fixed-depth LMSR is a free option for whoever trades last: the maker's loss piles up in the last minute. |
| Constant product (x·y = k) | Not designed for prices that must end at 0 or 1: LVR explodes near the edges and near expiry, so LPs lose most of the pool to informed traders as the call becomes obvious. |
| Parimutuel (what a ticket already is) | No price until the pool closes, no exit, and the "odds" are only the crowd's stakes. Fine for the ticket; useless as a live signal while you build one. |
| **pm-AMM (dynamic)** | Liquidity from one deposit, a price at every moment, LVR spread evenly over the 15 minutes instead of concentrated at the end (L_eff = L₀·√(T−t)), LPs get their reserves back continuously and at resolution. Built for "price above K at T" with Gaussian moves, which is literally our call. |

The time-decay is the key fit: our calls go from 50/50 at the lock to near-certain at the settle in 15 minutes. A pool that does not shrink its depth as the answer becomes obvious is a gift to the last trader; the dynamic pm-AMM shrinks it at exactly the rate that keeps the LP's loss rate constant.

## How it fits Safecrack

- **One market per call per featured vault.** The keeper (`ops/pmamm-keeper.mjs`) opens five markets for one vault an hour (vault id divisible by 4), at deterministic ids `0x5AFE_C000_0000_0000 + poolId·2³² + vaultId·8 + call`. Market PDA = `["market", id as u64 LE]` under the pm-AMM program, so the app finds a vault's markets with one `getMultipleAccounts` and no index. It only trusts markets whose `authority` is the keeper key `3RdTgX79BrGQ9K2sz2uhpGv5w7ExUMnLNc1DMyUj1fq6`.
- **Expiry and resolution.** A market ends at the vault's `end` (the settle time). After the Safecrack crank settles the round, the keeper reads the `Round` account on chain and resolves each call from its bit of `result_mask` (a cancelled vault resolves NO). Same Pyth prices, same program, so the call market and the ticket can never disagree.
- **Collateral.** Safecrack's play-USDC (`4m6Ras…`), the same balance players use for tickets. The pm-AMM program takes any SPL mint as collateral (`initialize_market`'s `collateral_mint`); we measured it working on devnet (below). PREDICT's mUSDC also works (`PMAMM_COLLATERAL`), and the app reads the mint from each market, but on 2026-12-08 the mUSDC faucet answered `429 "The faucet hit its daily cap — try again in 10 h"`, and play-USDC needs no second faucet.
- **Gas.** A Safecrack burner has no SOL. The Worker route `POST /api/v1/game/calls/relay` (flag `FEATURE_CALL_MARKETS`) co-signs a buy or claim as fee payer, after checking it is only compute budget, the player's own YES/NO/collateral token accounts, and one pm-AMM swap or claim (`checkCallRelayTx`). Until it is deployed the app falls back to the wallet paying its own fee.
- **Liquidity recycling.** After resolving, the keeper claims its LP residuals and winnings, so the next featured vault reuses most of the collateral.

## Limits and measured costs (devnet, 2026-12-08)

- **Rent: 0.0278 SOL per market** (market account 443 bytes, YES and NO mints with Metaplex metadata, the market vault, the LP position), measured with `ops/pmamm-probe.mjs`. None of it can be closed after resolution. Five markets per vault cost about 0.14 SOL.
- **Budget.** The keeper may take at most 0.5 SOL from the deployer in total (enforced in code, `solTopUp`). That is about 15 markets: three featured vaults. Sustaining one vault an hour for the 7 days of judging needs about 0.14 × 24 × 7 ≈ 23 SOL, which free devnet sources can't give an agent. See HUMAN-NEEDED `H-PMAMM`; until then the keeper keeps 0.02 SOL for resolve and claim fees and stops opening new markets when it runs low.
- **Duration.** Markets must last at least 300 s; the keeper opens a vault's markets only while it is taking tickets and at least 360 s from its end.
- **RPC.** Public devnet RPC rate-limits; the app reads every market of seven vaults in one call every 15 s (paused while the tab is hidden, React Query default), the keeper ticks every 20 s.
- **Thin liquidity.** 8 play-USDC per market at start (keeper budget). A 2 play-USDC buy moves a fresh market about 7 points: fine for price discovery among a few players, and the price impact is the honest cost of a thin crowd.
- **Trust.** Resolution is by the keeper key. It is checkable (the round account and its `result_mask` are public), but a compromised keeper key could resolve wrongly. A follow-up is a resolver program that reads the Safecrack round by CPI.

## On-chain record (devnet)

| What | Signature / address |
|---|---|
| Keeper funded from the deployer (0.3 + 0.2 SOL, cap reached) | `XiKxABRe57Bh8tgRwY74SxCKmc9xQKWqwyWKbpNhHUnhaa39k7uUSoEN3nfo4xJUGnUjE9GAyCsGskF2mAZ2gKq`, `3pWgqcTPmsKsi86RNMdXVSEm4AMKmunvrKJmieWghfPxHnWah7NUw5hWuta4WgwXNgq77nrDKCeEvsfkhVnzPsNa` |
| Probe: a market with play-USDC collateral (rent measured) | market `4ZiWAi6pgCa5qCjWp1oNMgHVreJ5Xwv7XSpM52JojKan`, tx `4ztVnSMndPs6WMY9zWAFCyRubdNVatKw5kp3T9GwfLkv3KKpt2jomD1Yw9FWW2J5SzMWr9jpB1TzELKUpw4yZdaQ` |
| Vault 440, call 1 "SOL ends higher" opened | market `6WzcQrvtvPFuNbrfwudauBLXQg5rRmV822iTozuVFv6L`, tx `3jPeoMD8Fev9iWGSPFL84Z1QtmAdoKzn2zQwt1pLRYD1nCrGaJqiTdUS9xmMeYtpbH4nJqyW9paXya24apgXCdb7` |
| Vault 440, call 2 "BTC ends higher" | `D3X5PusfFSpG83rKD6CxZ95H17YkSoiubaLSmrpkAHkE`, tx `29NUXmN7DLPxXmuiR3qYjMxmSq7SnYuezVxJJqp7DuC3nsctymQm6AGT69tB6xBMzTgXJEjEkhkWRuf61g3BpADQ` |
| Vault 440, call 3 "SOL beats BTC" | `4CXaM9q8rpb2mxzm46bJXtEp8BNueFwVFtiNPGHZ53is`, tx `4zNkj8r5SdrR3yv7aJTfWTBX58cRUj3oqck2uTaqdxGsZ83q6QcaszCKv1qoVftzLShmKY5Rkq3QE8TNwitzjami` |
| Vault 440, call 4 "SOL moves more than 0.17%" | `9JSTGmyfQ1J63MwodggtUJj2o9bPkjBYVy2WAaGge7Ep`, tx `4w8NH6S4k811vVxXssWJnxfZx9A7xTVhaCFLQEYJWhBQ7VHYGg6MpuPhaSXiqz6wKYVyQzz9j2uncdWKEnms4XgX` |
| Vault 440, call 5 "BTC moves more than 0.13%" | `7Dji6ReqAt2wx6veKBxkrgXr9zVQkUKU9RwX1dzko9vP`, tx `5gVFsw3LgSPThGzMRUASGn7bqhhCj8M864in7mB8pcCG5YbJDek1DAYixTSuLG4CwJVAo6koUVa33vkbUk9uEkoC` |
| Wallet A `45MMsD…` buys 3 YES-side on call 1 (50% → 60.6%) | `mpFDGSBWYbNYnfFeJ8G738G69pZPSbBzUjXy4Uovdy7grM67NMDhrPE79E5f6CVbSHffVxDSde6Q8fuzLqdfAV1` |
| Wallet B `8uGMcN…` buys 2 NO on call 1 (60.6% → 51.7%) | `x32YfNtN9tJ7XZoWiexR3jAJUKA6m9Y5CZKihzi8JeQMbxmAYAUajsXXwiCa2EMb6wxcgvLsXns2JK2TVNPxr5b` |
| Wallet B buys 2 YES on call 2 (50% → 57.4%) | `51zF1u49LhfGj1a6dkJVZwgqt6NRXN6qcAQozDSg96HafGnYRNU8VyEZDoutAp7P1SmHRjUVhDqjZDQW4UwHfrmz` |
| Wallet C `FXggMY…`, a burner in the app UI, buys 2 YES on call 1 (51.7% → 60.4%) | `5PgBYxQ41Q2DvwKatn9upMafSLn6knZZdgjCzUnYh86w627zZgt8mAFPYZyrMvCQAH4R3rahf3oVffCrpVESxhGs` |

Vault 440 settled at 09:30 UTC with `result_mask` 27 (0b11011: calls 1, 2, 4, 5 YES, call 3 NO), read by the keeper from the Safecrack `Round` account:

| What | Signature |
|---|---|
| Keeper resolves call 1 YES | `4sBC2tvxw5mcTkwYeXvttT1fxP7swJtsBzfwp6g4bBCpVL21iiH5AKAcFwzfXp3fJzFqqb2YeaYYwQXmNezDGDSv` |
| Keeper resolves call 2 YES | `fEgP5oLLSyft3uPL1bmrHypNZECSJPP56HQ5SEqvt8j54JrVTjJ4QTeAcuRQLimRY8oe5t9dWtL3sT6sH3Rrn6c` |
| Keeper resolves call 3 NO | `5wZSM2dN9iiv2ANy8sVASgcStK4NAQLas2P3cEyruiucxyCsFGuMJhNvJBtF8Xmpkp6pm7iGPxDgdtEJwh8Crfuv` |
| Keeper resolves call 4 YES | `hAp2gMdMmEPBqPE7tCdwyoNWeqgh14KYi6FTBUnSL2avASXATnwxecwWUGjPAnM4PNFr5WAcrAZ2vbqmumXjvoq` |
| Keeper resolves call 5 YES | `271j2vyg3AN9mLPZLjK4wH7Nz7CTDPrGta3sEy7UoF6nSfxKpti5u8oXSjCxjnqLZa5AfhzCpYAEQSCUqUqxyKjH` |
| Keeper takes back call 1 liquidity (LP residuals, then winnings) | `WDLW1vV7Kwu6GfFS7pt74tL96cg3GsPMNDxjhDzmCXkfCtmLYx8tUVUrFkJy2EWx3KDvc9RAycdSPzFCFbHFQwS`, `3cV9CbscKv9pWmZop6WAVKJWU2sGL5CtzvKPtdJ3KaNQFkMhDn4EDMf793CR1HNnxgMb3s9Aic5jkKFHCDc8avGo` |
| (calls 2 to 5 the same; see `~/.config/safecrack/pmamm-keeper-state.json`) | |
| Wallet A claims its call 1 YES winnings | `3eYf9A79fvJHw3oxcwCHzvSRfErSYdPuuMDrK5gP1fxVYvDyqmwBGj7JvVq9hiC51KmjK23PWoMraYHpJohdWoyY` |
| Wallet B claims its call 2 YES winnings (its call 1 NO lost) | `5uQsL1LH8Sx8wykABy6jSsZzLUeRW6ET86MiHF7Uaa4eDMBzWiU2R8G6cKpx8xPuttv8a2bhQ2TKfKeEHCqCHwGM` |
| Wallet C claims 3.50 play-USDC with the app's Claim button | `3A8qC1fShYhL3aJVF2nMyXuQEsAkCrdTPRm2LK26cENiYZaS9cEs6RxCKVS4tQL3gQ7J97XcbZfE7BAvzqFNY6ku` |

The app's buy and claim above paid their own fee (the test burner had 0.02 SOL) because the sponsored relay is not deployed yet; the relay's rules are covered by `workers/platform/test/call-markets.test.ts`.

## Alternatives considered for the integration

- **Mapping in D1/KV with a write endpoint.** Works, but needs a migration, a secret and a deploy before anything shows. Deterministic ids need nothing.
- **Filter all pm-AMM markets by creator** (`getProgramAccounts` with a memcmp on `authority`). One heavy RPC call per refresh on a public endpoint that rate-limits; deterministic ids are one cheap `getMultipleAccounts`.
- **A group market (`flows.createGroup`) per vault.** Groups are for mutually exclusive outcomes; our five calls are independent, so five binary markets are the right shape.
- **Commitment vaults (crowd-funded liquidity).** A nice follow-up for liquidity, but a commit window of at least 60 s plus a launch step doesn't fit a 15-minute vault for a first version.

## Sources (read 2026-12-08)

- PREDICT hackathon kit: https://predict-pm-amm.dev/hackathon.md
- SDK reference for agents: https://predict-pm-amm.dev/llms.txt
- SDK README: https://github.com/sparkfun-labs/pm-amm/blob/main/packages/sdk/README.md
- On-chain API reference (instructions, PDAs, errors, account layout): https://github.com/sparkfun-labs/pm-amm/blob/main/doc/api-reference.md
- Exact quotes and market state: https://predict-pm-amm.dev/helpers/pm-amm-helpers.ts
- Moallemi and Robinson, "pm-AMM: A Uniform AMM for Prediction Markets", Paradigm, November 2024: https://www.paradigm.xyz/2024/11/pm-amm
- `@pm-amm/sdk` 0.2.0 on npm (IDL `src/idl/pm_amm.json`, used to write the app's instructions by hand and checked against the SDK in `pmamm.test.ts`).
