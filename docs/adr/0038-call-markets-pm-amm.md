# 0038. Call markets: a PREDICT pm-AMM market for each call of a vault

- Status: accepted (2026-12-08)
- Decides: live call prices on the vault page (flag `call_markets`), the keeper that runs them, and the sponsored relay for their trades
- Deciders: call-markets session, under ADR 0001 (free tiers only), ADR 0002 (chain owns money) and ADR 0004 (round result mask)
- Research: [pm-amm](../research/pm-amm.md)

## Context

A ticket is a five-call parlay, and players build it with almost no crowd signal. The PREDICT pm-AMM (Paradigm's pm-AMM on Solana) gives a binary market liquidity from one deposit and is designed for "price above K at time T" markets, which is what each call is. The "Best use of the pm-AMM" bounty asks for the pm-AMM as a core part of the product.

## Decision

1. **One binary pm-AMM market per call of a featured vault.** The keeper `ops/pmamm-keeper.mjs` opens the five markets of every vault whose id is divisible by 4 (one an hour) while it is taking tickets and at least 360 s from its end, seeded at 50% with 8 collateral each, ending at the vault's `end`.
2. **Deterministic ids, no index.** `marketId = 0x5AFE_C000_0000_0000 + poolId·2³² + vaultId·8 + call` (`ops/pmamm-lib.mjs`, `app/src/features/call-markets/pmamm.ts`; a test checks both). The app derives the market PDAs and reads them with one `getMultipleAccounts`. It ignores a market at our id unless its `authority` is the keeper key `3RdTgX79BrGQ9K2sz2uhpGv5w7ExUMnLNc1DMyUj1fq6`, so a squatter can't show a fake price.
3. **Resolution from the chain.** After the Safecrack round settles, the keeper reads the `Round` account and resolves each call from its bit of `result_mask`; a cancelled vault resolves NO. Then it claims its LP residuals and winnings to recycle the collateral.
4. **Collateral: play-USDC.** The program accepts any SPL mint. Play-USDC is what players already hold for tickets, and PREDICT's mUSDC faucet was capped on the day. `PMAMM_COLLATERAL` switches the keeper to mUSDC; the app and the relay accept both.
5. **Gas: the platform hot key pays,** as for tickets. `GET /api/v1/game/calls/config` names the relayer, `POST /api/v1/game/calls/relay` co-signs only: compute budget (≤ 1.4M units, capped price), up to three create-if-missing token accounts owned by the signing player for the market's YES, NO or collateral mint, and exactly one pm-AMM `swap` or `claim_winnings` that never names the relayer. Per-wallet (10/min) and per-IP (30/min) limits plus the shared relay budget and SOL floor (`guardSpend`). A bad transaction fails atomically, so the relayer loses at most a fee. Behind `FEATURE_CALL_MARKETS`; while it is off the app lets the wallet pay its own fee.
6. **The app hand-writes the two instructions** (swap, claim) from the IDL instead of bundling Anchor and the SDK; tests compare them byte for byte with the SDK's output on a recorded devnet market.
7. **Words.** The UI says "Live call prices" and "Buy YES / Buy NO" (UI-STANDARDS: no "market", "odds", "bet").

## Consequences

- Each featured vault costs 0.14 SOL of rent that never comes back. The keeper's SOL is capped at 0.5 from the deployer, so it covers about three vaults until more devnet SOL is approved (HUMAN-NEEDED `H-PMAMM`). It stops opening markets before it runs out and keeps 0.02 SOL for resolve and claim fees.
- The keeper runs on Heris's Mac for the judging week; it is idempotent (on-chain lookup before every create, atomic state file) so a restart never double-creates. Moving it into the Cloudflare crank Worker is the follow-up.
- Resolution trusts the keeper key; it is checkable against the public round account. A resolver program that reads the round by CPI would remove that trust.
- Rate limits: the app makes two RPC calls every 15 s while the vault page is visible.
