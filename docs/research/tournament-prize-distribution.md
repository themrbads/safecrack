# Tournament prize distribution and Merkle verification UX

Written by the tournaments workstream, 2026-12-06. Covers F3.2.11. Builds on [merkle-distributors](merkle-distributors.md) and ADR 0004 C. Decision: [ADR 0020](../adr/0020-tournaments-scoring-entry-series-indexing.md) section A.

## The problem

After the window the organizer posts one Merkle root on chain. Players then claim `amount` with a proof. We need (1) a fair prize curve, (2) a page where a winner claims in two taps, (3) a way for anyone to check the organizer did not cheat, (4) none of it exposing a wallet whose owner hid it.

## Prize curves

| Curve | Example for 3 places | Notes |
|---|---|---|
| Winner takes all | 100 / 0 / 0 | High variance, discourages small players |
| Top three (chosen default) | 50 / 30 / 20 | Simple to read, `prizeShares` basis points |
| Top 10 percent, geometric | many small prizes | Needs hundreds of leaves; capped at 100 leaves by `TOURNAMENT_LIMITS.maxPrizes` |

Shares are basis points of the **funded** amount, stored on the registry row. Tied ranks split the places they cover and unspent shares stay in the vault (the organizer reclaims them after the deadline). The script refuses a list that is not exactly the sum posted (`checkPrizeTree` in `ops/merkle.mjs`).

## How a player verifies

1. **Public script.** `node ops/tournament-score.mjs <id>` reads indexed tickets from the Worker or chain, runs the same `scoreTournament` file as the Worker, prints the tree and root. The root equals the on-chain root, or the organizer cheated.
2. **Published tree.** `/prizes` lists leaf hashes. Anyone can rebuild the root from them with no wallet (sorted-pair hashing). The page shows "Root matches the chain" only when both agree. A leaf is `sha256(tournament | wallet | amount)`, so with the amount shown a guessed wallet could be tested against it: the public view therefore leaves out the amount and the leaf of every player who isn't shown by name, and says so (`leavesComplete: false`, the root can then only be checked by the Worker and by the script). The Worker rebuilds every leaf from the wallet and amount before it stores a list, and refuses a list once the root is on chain or a prize is claimed.
3. **One-click self check.** "Verify my row" recomputes the viewer's own score in the browser from their tickets and the published rules, and rebuilds the viewer's leaf from their wallet and amount. It needs only the viewer's own wallet, so it leaks nothing.

Trust: the organizer posts the root (trust table in ADR 0004). The program only checks proofs against the root and caps claims at `prize_total`. A wrong root can be seen and shouted about, not prevented. This is the same trade as Uniswap and Jito Merkle distributors.

## Hidden wallets

The leaf contains the wallet, and chain data is public, so winning always shows on chain once claimed. What the app controls is the page. Rule: a standings or prize row shows the profile card only. For a hidden player the public prize list carries the **leaf hash and amount, no wallet**, so the tree still verifies and no rank is tied to an address. The player's own claim data (amount, proof) comes from a session-gated call. Registration warns hidden players that a claim appears on chain.

## Claiming

`claim_prize(amount, proof)` can be submitted by anyone, but pays only the leaf's wallet to its associated token account. The app builds the transaction, the winner's wallet signs. The page shows the **reclaim deadline countdown** (`claim_deadline`): after it the organizer takes the rest.

## Limits

- At most 100 leaves per tournament (a proof is at most 7 hashes). Proof storage is `100 x 7 x 64 hex chars`, about 45 KB, inside the 60 KB D1 row budget.
- The Worker never builds trees. The ops script does, and uploads the result with an admin secret.

## Sources (read 2026-12-06)

The repo's [merkle-distributors](merkle-distributors.md) (which cites the Uniswap and Jito distributor designs), `ops/merkle.mjs`, `ops/merkle.test.mjs`, and the program's tournament instructions. No external page was re-fetched in this session.
