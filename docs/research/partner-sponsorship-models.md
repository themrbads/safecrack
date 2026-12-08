# Partner sponsorship models

Written 2026-12-06 by workstream partners. Code: `workers/platform/src/partners/`. Decisions: ADR 0030 (sponsorship money flow), 0031 (branding and logo rules), 0032 (partner analytics privacy). Curriculum rows L13.16.24 (partner economics) and the partner dashboard row.

## The problem

Ecosystem projects (a DeFi app, an NFT community, a wallet, an infra provider) want attention from players, and Safecrack wants bigger pots and new players. A sponsor adds money to a vault's pot, gets its name and look on that vault, and wants proof the money arrived and numbers on what it bought. Safecrack must not become a place where a partner's money, keys or brand can hurt a player.

## How others do it

- **Galxe** (Web3 growth platform): a project builds a "campaign" of tasks (follow, trade, hold a token) and rewards completers with tokens, NFTs or points. A Business+ dashboard shows completions, unique users and bot activity; paid tiers start around a thousand dollars a month and add exposure and sybil tools. Campaign Collections group several partners' quests under one theme, each with its own prize pool, often raffled. ([Messari report](https://messari.io/report/galxe-the-web3-growth-engine), [Galxe Business+](https://dashboard.galxe.com/business+), accessed 2026-12-06.)
- **Layer3, Jupiter and Superteam style programmes** (from general knowledge, not re-verified today): quests and bounties are posted by a project, funded from the project's own wallet or treasury, reviewed by the platform before they go live, and ranked by the platform. Co-branded events show both logos.
- The common shape: **partner proposes, platform approves, partner funds its own prize, platform reports counts**. No platform holds the partner's treasury key.

## What partners ask for

1. A page with their name, logo, colour and one line about them.
2. A vault or competition with their prize on it, and a clear "sponsored by" label.
3. Proof of the funding they made (a link to the transaction).
4. Counts: views, clicks, sign-ups, tickets, players, pot added.
5. A way to tell their community (an announcement) and to reward players (XP, a badge).
6. API access for their own site or widgets.

## What can't go wrong with money

- The Worker never holds a partner key and never moves partner money. A sponsored prize is the partner's own wallet calling `fund_pot`. The indexer's `PotFunded` event (pool, funder, amount, signature) is the only proof. A transfer from any other wallet is not credited to the partner.
- Devnet play-USDC only, so a mistake costs nothing real. Nothing here promises a real-money prize.
- Rewards from the Worker are XP and badges only, sent with deterministic ids so a retry pays nothing twice.
- Creating the sponsored vault is an admin step (`scripts/partner-vault.mjs`, run by the ops key outside agent sessions), so a partner can't make pools.

## Free-tier design

One D1 row per apply, per campaign change and per announcement. Analytics are daily counters, one upsert per campaign per minute at most. Link clicks use an in-isolate counter flushed once a minute. No images in R2: logos are at most 32 KB, stored as a D1 blob.

## Sources

- [Galxe: The Web3 Growth Engine, Messari](https://messari.io/report/galxe-the-web3-growth-engine)
- [Galxe Business+](https://dashboard.galxe.com/business+)
- Safecrack brief `docs/roadmap/briefs/partners.md`, roadmap Parts 8.6, 9.6 and 16.
