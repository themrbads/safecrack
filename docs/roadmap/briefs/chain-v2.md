# Brief: chain-v2 (Wave 1)

Read `AGENTS.md` first. Tracker rows: workstream `chain-v2` (Project 05). Also lays the on-chain parts that later workstreams need: sponsored vaults (3.1, 8.6), beginner vaults (3.1), head-to-head (3.6), tournament rewards (3.2).

## Goal
Upgrade the live Safecrack program **without breaking the running game**, adding events and the escrows that later features settle through.

## You own
`programs/safecrack/`, `idl/`, `deployments/`, program-related CI in `.github/workflows/ci.yml`, canary scripts in `ops/` (new files), and research notes and ADRs on program design.

## Rules
- **Don't change the byte layout of `Pool`, `Round` or `Ticket`.** Add new account types instead. Prove compatibility with a LiteSVM test that loads an account serialized by the current program and reads it with the new one.
- Adding an enum variant is only allowed after the compatibility test proves it safe.
- Builds and tests run in CI (`anchor build --ignore-keys`, `cargo test`). Anchor 1.2.2, Solana CLI 4.4.x, SBPF v3, Rust 1.89.
- Deploy with the upgrade authority `~/.config/solana/potshot-devnet-deployer.json`. Find the local Solana CLI the previous deploy used (look under `~/.local/share/solana`, `~/.config/solana/install`). If none exists, add a CI deploy job using the CI-built artifact, and put the deployer key in HUMAN-NEEDED as a GitHub secret request. Don't download a toolchain without checking its size first.

## Build
1. **Events:** `emit!` on every instruction: round opened, ticket entered (round, owner, picks, poster), price recorded, settled (mask, winners, share, carry), voided, claimed (amounts). Names match `packages/shared/src/events.ts`.
2. **`fund_pot(amount)`:** anyone (a sponsor) moves play-USDC into a pool's vault and adds it to `carry`. Emits `PotFunded`.
3. **Beginner vaults:** fewer active calls (e.g. 3) if possible without a layout change, for example a "leg off" kind whose result bit is fixed at 0 and whose pick must be 0. If it can't be done safely, write the ADR and propose the alternative.
4. **`Duel` escrow (head-to-head):**
   - Challenger creates a duel for a future round with a stake. The opponent accepts with an equal stake before lock.
   - Each side links its own Ticket for that round. **Snapshot the picks into the Duel at link time,** because the crank closes tickets after claim.
   - After the round settles, anyone can settle the duel from the Round's result mask: more correct calls wins; a tie refunds both. Cancel/refund paths: unaccepted before lock, voided round.
5. **`Tournament` prize escrow:**
   - An organizer funds a prize vault and sets the window plus a scoring-rules hash. After the window, the organizer posts a merkle root of (wallet, amount).
   - Winners claim with a proof. Unclaimed prizes are reclaimable after a deadline.
   - Scores are computed off-chain from on-chain tickets by a public, deterministic script (owned later by `tournaments`), so anyone can recompute the root.
6. **Hygiene:**
   - Look at the wash-tailing note (a poster tagging their own second wallet). Document it in a threat-model note. Fix only if cheap.
   - Add property/invariant tests for the split math (sum of payouts + dust == pot) and fuzz the picks/result matching.
7. **Canary:** create a canary pool on devnet (e.g. 5-minute rounds) and run at least 4 rounds covering settle, rollover, void and claim. Then run duel and tournament flows end to end. Record addresses in `deployments/devnet.json` (additive) and update the IDL.
   - The Railway crank must keep working. It ignores new instructions, but check that the IDL change doesn't break `ops/lib.mjs` decoding, and update it if it does.

## Done when
- CI green with new LiteSVM tests: compatibility, fund_pot, beginner legs, duel (win / lose / tie / cancel / void), tournament (fund / post root / claim / double-claim rejected / reclaim), invariants.
- Canary pool results and signatures recorded in `docs/research/chain-v2-canary.md`.
- Research notes: Anchor account layout + upgrades, PDAs and escrow patterns, merkle distributors, program security checklist. ADRs: duel design, tournament escrow, beginner legs. CURRICULUM rows for 13.4 (Anchor, security) filled.
