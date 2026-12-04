# Program security checklist (and the wash-tailing threat model)

Written by the chain-v2 workstream, 2026-12-04. Covers roadmap 13.4 "Blockchain Security" (L13.4.59–72). Every row says how Safecrack's program handles the risk and which test proves it. Use it as the review list for any new instruction.

## The checklist

| # | Risk | What goes wrong | How Safecrack handles it | Proof |
|---|---|---|---|---|
| 1 | **Missing signer check** | Anyone acts as someone else | `Signer<'info>` on every wallet that gives up money or rights: ticket owner, challenger, opponent, linking player, organizer, resolver/authority | `duel.rs` (only the invited wallet can accept), `tournament.rs` (only the organizer posts/reclaims) |
| 2 | **Account ownership** | A fake account with the right bytes, owned by another program | Anchor `Account<T>` checks owner = this program and the 8-byte discriminator; `Account<TokenAccount>` checks owner = Token program | Built in; `compat.rs` loads real devnet accounts through the same types |
| 3 | **PDA substitution** | Pass a different pool's vault or another duel's escrow | Every vault/escrow is `seeds = [...]` + stored bump, or `address = pool.vault` / `tournament.vault`; duels check `has_one = round` | `duel.rs` `guards` (wrong ticket → `WrongTicket`, wrong token owner) |
| 4 | **Token account substitution** | Payout goes to an attacker's token account | Payout accounts constrained by `owner == duel.challenger` / `ticket.owner` / organizer and `mint == pool.mint` (`WrongTokenOwner`, `WrongMint`) | `duel.rs`, `tournament.rs` |
| 5 | **Access control** | A random caller ends a duel or voids a round early | Rules on *when*, not just *who*: settle only after the round settles, cancel only by challenger or after lock, void only after the price window passes, reclaim only after the deadline | `duel.rs`, `tournament.rs`, `features.rs` |
| 6 | **Arithmetic overflow** | Wrapped integers mint money | `overflow-checks = true` in release, plus `checked_*` math returning `MathOverflow` | `math.rs` fuzz tests |
| 7 | **Integer precision / dust** | Rounding pays out more than the pot | `split` floors the share and keeps the dust in the carry; tie duels refund `min(stake, held)` | `split_never_loses_or_creates_money` (random pots and winner counts) |
| 8 | **CPI safety** | Calling a fake token program | `Program<'info, Token>` pins the Token program id; transfers use `transfer_checked` (mint and decimals checked) | Built in |
| 9 | **Treasury / vault drain** | One bug empties the pot | Each kind of money has its own vault (pool, per-duel escrow, per-tournament vault); tournament claims capped at `prize_total` ≤ vault | `money_is_conserved_over_random_rounds` (vault == carry + stakes + unclaimed after every step), `tournament.rs` cap tests |
| 10 | **Double spend / replay** | Claim twice | Tickets close after claim; prize receipts are `init` PDAs; duels close at settle | `tournament.rs` double claim, canary on devnet |
| 11 | **Account revival** | A closed account is reused in the same tx | Anchor `close =` zeroes data and assigns to the system program; closed tickets/duels can't be loaded as program accounts again | Built in (Anchor 0.30+) |
| 12 | **Upgrade authority** | Whoever holds it can replace the program and take every vault | Held by the devnet deployer key in `~/.config/solana/`, never in the repo; a multisig is a mainnet task (HUMAN-NEEDED when we get there) | `docs/research/anchor-accounts-and-upgrades.md` |
| 13 | **Layout breaks on upgrade** | New code misreads live accounts | Pool/Round/Ticket never change; new accounts and append-only errors | `compat.rs` round-trips real devnet bytes |
| 14 | **Oracle trust** | Stale or wide Pyth price decides a round | Price must be inside the window after the boundary and within `max_conf_bps`; otherwise the round voids and refunds | `rounds.rs` `oracle_checks`, `void_refunds_and_keeps_carry` |
| 15 | **Picks on switched-off calls** | Beginner ticket picks "yes" on an off call and breaks the full-house meaning | `enter` rejects any pick bit on an off leg (`BadPicks`); manual resolve can't say "yes" to one | `features.rs` beginner tests, `fuzz_off_legs_keep_full_house_meaning`, canary |

## Fuzz and invariant testing

We don't have a fuzzer binary (Trident, honggfuzz) in CI, to keep the free CI minutes and the download small. Instead the tests use a tiny seeded xorshift generator (deterministic, so a failure is repeatable):

- `fuzz_picks_against_results`: random picks and results; score, best score and payout always agree with a slow reference.
- `split_never_loses_or_creates_money`: `winners × share + dust == pot` for random pots.
- `money_is_conserved_over_random_rounds`: random tickets, results, voids and duels through LiteSVM; after every instruction the vault equals carry + open stakes + unclaimed shares.

Invariant tests catch whole classes of bugs that example tests miss. A real fuzzer is worth adding before mainnet.

## Threat model: wash-tailing

**What it is.** `enter(picks, poster)` lets a ticket "tail" another player's ticket; if it wins, the poster gets `poster_cut_bps` (5%) of the winner's share. A player can tail **their own second wallet**: buy with wallet A, name wallet B as poster.

**What it gets them.** Nothing from anyone else. The cut comes out of the tailing ticket's own winnings, so A + B together receive exactly what A alone would have. The program already ignores `poster == owner`. The real harm is **fake social proof**: B looks like a poster whose calls get tailed and win, which a leaderboard or "top posters" page could show.

**Why the program doesn't stop it.** Two wallets look like two strangers on-chain; no check can tell them apart. Fixes that would help (requiring the poster to hold a ticket with the same picks in the same round) need a new account in `Enter`, which changes the instruction every live client builds. That breaks the rule "don't break the live game" for a problem that moves no one else's money.

**What off-chain code should do** (social, profiles and leaderboards workstreams):

- Count a tail only if the poster had their own ticket with the same picks in that round, entered *before* the tail (both are in `TicketEntered` events).
- Discount tails from wallets funded by the poster (first SOL/USDC transfer) or created in the same minute.
- Rank posters by distinct tailers with history, not by tail count.

If a later program version needs on-chain enforcement, add it as a new instruction (`enter_tail`) on a canary pool first, as ADR 0004 does for duels.

## Sources (read 2026-12-04)

- Solana docs, program security: https://solana.com/developers/courses/program-security
- Anchor security considerations and account types: https://www.anchor-lang.com/docs/references/account-types
- Sec3 / Neodyme "Solana common pitfalls": https://neodyme.io/en/blog/solana_common_pitfalls/
- Coral "sealevel-attacks" examples (signer, owner, type cosplay, PDA sharing, closing accounts): https://github.com/coral-xyz/sealevel-attacks
- Pyth price confidence: https://docs.pyth.network/price-feeds/core/best-practices
