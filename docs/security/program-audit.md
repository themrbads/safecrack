# Program audit report: Safecrack (`programs/safecrack`)

Pass 1, 2026-12-06, workstream security-compliance. Method: `docs/research/program-audit-method.md`. Review list: `docs/research/program-security-checklist.md` (chain-v2). Program id `67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n`, source at main `15e0cf1`.

This is a self-audit by the authoring agents, not an independent one. It lowers risk; it does not replace a paid audit before any real-money launch.

## How to read the results

- **verified**: the rule is enforced in the code (instruction and constraint named) and a test that runs in CI proves it.
- **fixed**: the audit found a gap and changed the program (none in this pass).
- **accepted**: a known gap, written down with the reason it is acceptable for devnet play money and what mainnet would need.
- Tests marked **new** were written in this pass (`invariants.rs`, `fuzz.rs`). They run in the `program` CI job. They were written without a local Anchor toolchain, so the first CI run is their first run: read it before trusting this column.

## Checklist rows

| # | Risk | Result | Where it is enforced | Proof |
|---|---|---|---|---|
| 1 | Missing signer check | verified | `Signer` on `owner` (Enter), `challenger`, `opponent`, `player` (link), `organizer`, `resolver`, `authority`, `funder` | `duel.rs` `guards`, `tournament.rs` `root_rules`; **new** `invariants.rs` attacker `enter` with someone else's token account |
| 2 | Account ownership | verified | Anchor `Account<T>` owner and discriminator checks; `oracle::read` checks owner = Pyth receiver | `compat.rs`; **new** `fuzz.rs` oracle parser on random bytes |
| 3 | PDA substitution | verified | seeds and bumps on pool, vault, round, ticket, duel, escrow, tournament, receipt; `address = pool.vault` | `duel.rs` `guards`; **new** `invariants.rs` attacker claims and settle with foreign accounts |
| 4 | Token account substitution | verified | `owner_token.owner == ticket.owner`, mint checks, ATA-only for duel and prize payouts | `duel.rs`, `tournament.rs`; **new** `invariants.rs` `attack_claims`, `finish_duels` (payout to the attacker's account refused, escrow unchanged) |
| 5 | Access control (when and who) | verified | `void_round` after the price window or by the manual resolver, `cancel_duel` by the challenger or after lock, `reclaim_tournament` after the deadline by the organizer | `rounds.rs`, `duel.rs` `cancel_paths`; **new** attacker void, cancel and reclaim attempts |
| 6 | Arithmetic overflow | verified | `overflow-checks = true` (workspace release profile), `checked_*` in `settle`, `enter`, `claim_prize`; `scaled` and `leg_result` use checked multiplies and only see prices > 0 (`oracle::parse`) | **new** `fuzz.rs` `leg_results_never_panic_on_extreme_prices` |
| 7 | Rounding and dust | verified | `math::split` keeps dust in the carry; `duel_payout` pays exactly `held` | **new** `fuzz.rs` `split_never_pays_out_more_than_the_pot`, `a_duel_pays_out_exactly_what_the_escrow_holds` |
| 8 | CPI safety | verified | `Program<'info, Token>`, `transfer_checked`, classic mints only | `rounds.rs` `only_classic_spl_mints` |
| 9 | Vault drain | verified | one vault per pool, per duel, per tournament; claim paths capped | `features.rs` `money_is_conserved_over_random_rounds`; **new** `invariants.rs` `money_rules_hold_over_random_play` (adds attacker, duels, fund_pot, void) and `tournament_escrow_never_overpays` |
| 10 | Double claim and replay | verified | `close = rent_payer` on tickets, `init` receipts, duels close at settle | **new** second claim after every claim, second prize claim after every prize |
| 11 | Account revival | verified | Anchor `close =` zeroes and reassigns | **new** `invariants.rs` asserts closed tickets, duels and escrows no longer exist |
| 12 | Upgrade authority | accepted | the devnet deployer key holds it, in `~/.config/solana/`, never in the repo | mainnet: move it to a multisig (`HUMAN-NEEDED.md` when that day comes) |
| 13 | Layout breaks on upgrade | verified | `Pool`/`Round`/`Ticket` unchanged | `compat.rs` |
| 14 | Oracle trust | verified (see finding A) | window, confidence and full-verification checks; missing prices void the round | `rounds.rs` `oracle_checks`; **new** `fuzz.rs` parser test |
| 15 | Picks on switched-off calls | verified | `enter` and `resolve_manual` reject off-leg bits | `features.rs` |
| 16 | Seeing a duel opponent's picks | accepted | public once linked | ADR 0004 B; commit-reveal if duels ever carry real value |
| 17 | Griefing by not linking | verified | unlinked side refunds both | `duel.rs` `an_unlinked_side_refunds_both` |
| 18 | Pot near overflow | verified | `MAX_CARRY`, minimum duel stake | `features.rs` `fund_pot_is_capped`, `duel.rs` |
| 19 | Prize window squeezed | verified | deadline rules | `tournament.rs` |
| 20 | Closing an ATA to stall a payout | accepted | every caller prepends the idempotent ATA instruction; a payee who closes the ATA after that in the same transaction can only stall their own payout | `ops/canary.mjs` |

## Invariants now tested after every step

`programs/safecrack/tests/invariants.rs`, `money_rules_hold_over_random_play` (12 seeds, 5 rounds, 5 players and one attacker per seed):

1. Vault balance equals carry + open-round stakes + (unclaimed winners × share) + (unclaimed refunds on voided rounds).
2. Total play-USDC across every account the test knows never changes (no minting, no burn).
3. `winners × share ≤ pot`, and `winners` equals the real count of tickets at the paid score.
4. A settled or voided round never changes state again; `last_closed` and `next_round` only move forward; an old round id cannot be opened again.
5. A claimed ticket is closed and cannot be claimed twice.
6. The attacker's token account never gains: a winner's payout cannot be redirected, a ticket of an unfinished round pays nothing, the attacker cannot spend another wallet's play-USDC, void rounds early, cancel or accept someone else's duel, or point a duel payout at their own account.
7. Duel escrow: 2 × stake after accept; after settle or cancel the escrow is closed and the two players together hold exactly what the escrow held.

`tournament_escrow_never_overpays`: claims only with a valid proof for the claiming wallet and amount, once per wallet, never above the posted total, vault always equals funded minus claimed, the organizer reclaims exactly the remainder, a stranger cannot reclaim, and a second reclaim fails.

`fuzz.rs` (300 to 6,000 draws per rule): a merkle proof validates only its own leaf (other leaves, other amounts, other tournaments, flipped, dropped or extra steps all fail); inner nodes never equal leaves; `score` range and symmetry; `split`, `poster_cut` and `duel_payout` conservation; `best_score` correctness; the leg math never panics on extreme positive prices; the Pyth parser never panics on random bytes and never accepts a wrong feed or a wide confidence.

## Findings from reading the instructions

| id | Finding | Severity (devnet play money) | Result |
|---|---|---|---|
| A | `record_price` stores the first valid Pyth update whose `publish_ts` falls inside the window after the boundary. Anyone can post a real signed Pyth update, so a caller with fast tooling could choose which update inside the 60 s window becomes the round's price. | low (needs several seconds of price drift to matter, and the crank normally records first) | accepted. Mainnet: tighten the window or take the update closest to the boundary |
| B | On manual pools the resolver can void a round before it ends (`authority == pool.resolver` skips the grace). Refunds all tickets, never takes money. | low | accepted: manual pools are trusted-resolver by design (ADR 0004). The live crypto pool is oracle-based |
| C | Anyone can `fund_pot` into any pool, so a sponsor can enlarge a pot. Capped by `MAX_CARRY`. | none | accepted by design |
| D | The program cannot check that tournament prize leaves add up to `prize_total` | medium for a tournament funder | accepted, documented trust model in the checklist; `ops/merkle.mjs` refuses a wrong total; claims never pass `prize_total` |
| E | `SafecrackError` codes are append-only and `Pool`/`Round`/`Ticket` are frozen; no bug found that needs a program change | n/a | no program change made in this pass |

No program source was changed. If CI shows a failing invariant, treat it as a finding first: the fix is the smallest change, tested on a canary pool before the live pools, with the live account layouts untouched.

## What is not covered

- Rust code outside `programs/safecrack` (the Worker and the crank).
- Economic attacks that need many wallets (wash tails, farming): `docs/research/abuse-economics.md` and the Worker's abuse rules.
- Anything on mainnet. This pass is for devnet play money.
