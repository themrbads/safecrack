# Program security checklist (and the wash-tailing threat model)

Written by the chain-v2 workstream, 2026-12-04; updated the same day after the independent review (rows 4, 9, 16–19 and the tournament trust model). Covers roadmap 13.4 "Blockchain Security" (L13.4.59–72). Every row says how Safecrack's program handles the risk and which test proves it. Use it as the review list for any new instruction.

## The checklist

| # | Risk | What goes wrong | How Safecrack handles it | Proof |
|---|---|---|---|---|
| 1 | **Missing signer check** | Anyone acts as someone else | `Signer<'info>` on every wallet that gives up money or rights: ticket owner, challenger, opponent, linking player, organizer, resolver/authority | `duel.rs` (only the invited wallet can accept), `tournament.rs` (only the organizer posts/reclaims) |
| 2 | **Account ownership** | A fake account with the right bytes, owned by another program | Anchor `Account<T>` checks owner = this program and the 8-byte discriminator; `Account<TokenAccount>` checks owner = Token program | Built in; `compat.rs` loads real devnet accounts through the same types |
| 3 | **PDA substitution** | Pass a different pool's vault or another duel's escrow | Every vault/escrow is `seeds = [...]` + stored bump, or `address = pool.vault` / `tournament.vault`; duels check `has_one = round` | `duel.rs` `guards` (wrong ticket → `WrongTicket`, wrong token owner) |
| 4 | **Token account substitution** | Payout goes to an attacker's token account, or to an odd account the player owns (delegate or close authority set) | Payout accounts constrained by owner and mint (`WrongTokenOwner`, `WrongMint`); duel and prize payouts must also be the owner's **associated** token account (`NotAssociatedTokenAccount`), because anyone can call `settle_duel`, `cancel_duel` after lock and `claim_prize` | `duel.rs` `payouts_only_to_associated_token_accounts`, `tournament.rs` `prizes_go_only_to_associated_token_accounts` |
| 5 | **Access control** | A random caller ends a duel or voids a round early | Rules on *when*, not just *who*: settle only after the round settles, cancel only by challenger or after lock, void only after the price window passes, reclaim only after the deadline | `duel.rs`, `tournament.rs`, `features.rs` |
| 6 | **Arithmetic overflow** | Wrapped integers mint money | `overflow-checks = true` in release, plus `checked_*` math returning `MathOverflow` | `math.rs` fuzz tests |
| 7 | **Integer precision / dust** | Rounding pays out more than the pot | `split` floors the share and keeps the dust in the carry; tie duels refund `min(stake, held)` | `split_never_loses_or_creates_money` (random pots and winner counts) |
| 8 | **CPI safety** | Calling a fake token program | `Program<'info, Token>` pins the Token program id; transfers use `transfer_checked` (mint and decimals checked) | Built in |
| 9 | **Treasury / vault drain** | One bug empties the pot | Each kind of money has its own vault (pool, per-duel escrow, per-tournament vault); tournament claims capped at `prize_total` ≤ vault. The program can't check that the prize list adds up to `prize_total` (see the trust model below) | `money_is_conserved_over_random_rounds` (vault == carry + stakes + unclaimed after every step), `tournament.rs` cap tests |
| 10 | **Double spend / replay** | Claim twice | Tickets close after claim; prize receipts are `init` PDAs; duels close at settle | `tournament.rs` double claim, canary on devnet |
| 11 | **Account revival** | A closed account is reused in the same tx | Anchor `close =` zeroes data and assigns to the system program; closed tickets/duels can't be loaded as program accounts again | Built in (Anchor 0.30+) |
| 12 | **Upgrade authority** | Whoever holds it can replace the program and take every vault | Held by the devnet deployer key in `~/.config/solana/`, never in the repo; a multisig is a mainnet task (HUMAN-NEEDED when we get there) | `docs/research/anchor-accounts-and-upgrades.md` |
| 13 | **Layout breaks on upgrade** | New code misreads live accounts | Pool/Round/Ticket never change; new accounts and append-only errors | `compat.rs` round-trips real devnet bytes |
| 14 | **Oracle trust** | Stale or wide Pyth price decides a round | Price must be inside the window after the boundary and within `max_conf_bps`; otherwise the round voids and refunds | `rounds.rs` `oracle_checks`, `void_refunds_and_keeps_carry` |
| 15 | **Picks on switched-off calls** | Beginner ticket picks "yes" on an off call and breaks the full-house meaning | `enter` rejects any pick bit on an off leg (`BadPicks`); manual resolve can't say "yes" to one | `features.rs` beginner tests, `fuzz_off_legs_keep_full_house_meaning`, canary |
| 16 | **Copying a duel opponent's picks** | Whoever links second sees the first side's picks (they're public once linked) and can link a ticket chosen to differ | Each side links once (`AlreadyLinked`), so it can't be done again and again. Seeing the picks is accepted for play money (ADR 0004 B); commit-reveal is the fix if duels ever carry real value | `duel.rs` `each_side_links_once` |
| 17 | **Griefing by not linking** | One side accepts and never links, hoping the other side's stake falls to it | A duel where either side never linked refunds both | `duel.rs` `an_unlinked_side_refunds_both` |
| 18 | **Pot near overflow** | A sponsor pushes `carry` close to `u64::MAX`, so a later pot sum or split overflows and the round can't settle | `fund_pot` refuses if `carry + amount > u64::MAX / 4` (`PotTooLarge`); duel stakes are at least one whole token (`StakeTooSmall`) | `features.rs` `fund_pot_is_capped`, `duel.rs` `stake_is_at_least_one_token` |
| 19 | **Prize window squeezed** | The organizer posts the root a minute before the deadline, or a sponsor funds a tournament that can no longer pay | Deadline at least two hours after the end (an hour to post, an hour to claim); root needs at least one hour left (`ClaimWindowTooShort`); funding stops at the deadline and after a reclaim (`ClaimsClosed`) | `tournament.rs` `root_leaves_the_full_claim_window`, `shortest_deadline_can_be_posted_through_the_grace`, `funding_stops_at_the_deadline` |
| 20 | **Stalling a payout by closing an ATA** | The loser of a duel closes their token account, so settle (which pays both ATAs) fails | Every caller prepends `createAssociatedTokenAccountIdempotent` for each payee (ADR 0004 C; `ops/canary.mjs` `payeeAtas()`) | canary |

## Instruction compatibility

`compat.rs` `old_enter_bytes_still_work` builds the old `enter` by hand: the 8-byte discriminator `[139,49,209,114,88,91,77,134]`, the picks byte, the 32-byte poster (41 bytes), and the ten accounts in the order and with the writable and signer flags from the IDL the live app shipped with (git `af7d705`). It checks today's generated client makes the same bytes and the same account list, and that the program accepts it. The test doesn't use the current IDL to build its expectation, so a change to `enter` can't pass by changing both sides.

## Fuzz and invariant testing

We don't have a fuzzer binary (Trident, honggfuzz) in CI, to keep the free CI minutes and the download small. Instead the tests use a tiny seeded xorshift generator (deterministic, so a failure is repeatable):

- `fuzz_picks_against_results`: random picks and results; score, best score and payout always agree with a slow reference.
- `split_never_loses_or_creates_money`: `winners × share + dust == pot` for random pots.
- `money_is_conserved_over_random_rounds`: random tickets, results, voids and duels through LiteSVM; after every instruction the vault equals carry + open stakes + unclaimed shares.

Invariant tests catch whole classes of bugs that example tests miss. A real fuzzer is worth adding before mainnet.

## Threat model: tournament prizes (who trusts whom)

The program only sees the merkle root, never the prize list, so it can't check that the leaves add up to `prize_total` or follow the published rules. **The organizer is trusted to post a correct root and total.**

- **Winners** are protected by the claim window (at least one hour after the root posts), per-tournament leaves (no replay), and one receipt per wallet.
- **Funders** are protected only by the deadline rules: funding stops at the claim deadline and after a reclaim, and claims never pass `prize_total` ≤ vault. If the leaves sum to less than `prize_total`, the rest goes back to the organizer at reclaim; if more, the last claimers get nothing.
- **The off-chain tool refuses to post a wrong total**: `ops/merkle.mjs` `checkPrizeTree()` rebuilds the tree, verifies every proof and throws unless the leaves sum to exactly `prize_total` (tests in `ops/merkle.test.mjs`).
- **Anyone can check**: `rules_hash`, `start_ts`, `end_ts` and the root are on-chain before claims, so anyone can rerun the scoring script and compare.

Ways to remove the trust later: a challenge window before claims open, a multisig organizer, or publishing the list's sum as a second root. Full decision: ADR 0004 C.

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
