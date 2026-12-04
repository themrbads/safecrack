# Merkle distributors (tournament prizes)

Written by the chain-v2 workstream, 2026-12-04. Covers roadmap 3.2 (tournament rewards) and 13.4 (instruction design, treasury security). Decision: ADR 0004 C.

## The problem

A tournament can have hundreds of winners with different prizes. Writing every (wallet, amount) on-chain costs rent per winner and grows an account without limit. Scoring on-chain is worse: reading thousands of tickets in one transaction is far past the 1.4M compute-unit limit. We need the program to pay the right amounts **without storing or computing the list**, and anyone must be able to check the list was fair.

## How it works

A Merkle tree turns a list into one 32-byte hash (the **root**). Each winner gets a short **proof** (about log2(n) hashes) that their line is in the list.

```
           root
         /      \
      n01        n2        (odd node carried up)
     /   \        |
  leaf0 leaf1   leaf2
```

- `leaf = sha256(0x00 ‖ tournament ‖ wallet ‖ amount as u64 little-endian)`
- `node = sha256(0x01 ‖ smaller ‖ larger)` (sorted pair, so a proof doesn't need left/right flags)

To claim, the program rebuilds the path from the leaf up using the proof and checks it lands on the stored root. 1,000 winners need ~10 proof hashes, well under the transaction size limit (we cap proofs at 32 hashes, enough for 4 billion winners).

### Why the 0x00 / 0x01 prefixes

Without them, an inner node (64 bytes of two hashes) could be presented as a leaf of some other shape ("second preimage" attack). Different prefixes keep leaves and nodes in separate worlds. The leaf also includes the tournament address, so a proof from one tournament can't be replayed in another.

### Stopping double claims

Each claim creates a `PrizeReceipt` PDA at `["prize", tournament, wallet]` with Anchor `init`. A second claim tries to create the same account and fails ("already in use"). This costs ~0.0015 SOL rent per winner (paid by whoever submits the claim) but has no index to get wrong. A bitmap (one bit per leaf index) is cheaper but needs the index in the leaf and careful off-chain bookkeeping.

A second cap: the program counts `claimed` and refuses anything that would push it past `prize_total`, and `prize_total` can't exceed what is in the vault. A bad tree can pay the wrong people, but never more than the vault holds.

## Lifecycle in Safecrack

1. `create_tournament`: window, claim deadline (≥ 2 h after the end: an hour to post, an hour to claim), `rules_hash` = hash of the published scoring script.
2. `fund_tournament`: sponsors add prize money, until the claim deadline (not after a reclaim).
3. After the window, the scorer (owned by the `tournaments` workstream) reads on-chain tickets, scores them with the public script, builds the tree with `ops/merkle.mjs` `prizeTree()`, checks it with `checkPrizeTree()` (every proof verifies and the leaves add up to exactly `prize_total`, or it refuses), and the organizer posts the root once, with at least an hour left before the deadline.
4. Winners (or a crank on their behalf) call `claim_prize(amount, proof)`; money goes only to the associated token account of the wallet in the leaf (the caller creates it idempotently first, in the same transaction).
5. After the deadline the organizer reclaims what's left.

Off-chain code and on-chain code must hash identically. `ops/merkle.mjs` and `programs/safecrack/src/merkle.rs` share a known-answer test (same inputs, same root `7fbf763c…cb419`).

## Alternatives

| Option | Why not (for now) |
|---|---|
| Store all winners on-chain | Rent and account size grow with winners |
| Score on-chain | Compute limit; tournaments span many rounds |
| Jito / Saber merkle-distributor program | Another program to deploy and trust; we need the tournament window and deadline rules anyway, and ours is ~100 lines |
| Compressed NFTs / state compression | Built for many small assets, heavier tooling than a prize list needs |

## Trust that remains

The organizer chooses the root, and the program can't check that the leaves add up to `prize_total`: it never sees the list. So the organizer is trusted for the list and the total; `checkPrizeTree()` is the guard on our side. Mitigations: the root and `rules_hash` are public before anyone claims, anyone can rerun the script and compare, winners always get at least an hour after the root posts, and funding stops at the deadline. A later version could add a challenge period or a multisig organizer. Full trust table: ADR 0004 C.

## Sources (read 2026-12-04)

- Jito merkle-distributor (Saber fork), program design: https://github.com/jito-foundation/distributor
- OpenZeppelin MerkleProof (sorted pairs, leaf prefixing, second-preimage note): https://docs.openzeppelin.com/contracts/5.x/api/utils#MerkleProof
- RFC 6962 §2.1 (0x00 leaf / 0x01 node prefixes): https://www.rfc-editor.org/rfc/rfc6962#section-2.1
- Solana compute limits: https://solana.com/docs/core/fees#compute-unit-limit
- Code: `programs/safecrack/src/merkle.rs`, `ops/merkle.mjs`, tests `programs/safecrack/tests/tournament.rs` and `ops/merkle.test.mjs`
