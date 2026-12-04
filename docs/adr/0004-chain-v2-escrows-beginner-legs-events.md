# 0004. Program v2: duels, tournament prizes, beginner legs and event names

- Status: accepted (2026-12-04); amended the same day after the independent review (follow-up PR, see "Changes after review" at the end)
- Decides: the on-chain parts of roadmap 3.1 (beginner and sponsored vaults), 3.2 (tournament rewards), 3.6 (head-to-head), 8.6 (sponsors), and the program side of 17.2 (events)
- Deciders: chain-v2 workstream, inside the rules of AGENTS.md
- Code: `programs/safecrack/src/lib.rs`, `state.rs`, `math.rs`, `merkle.rs`; tests in `programs/safecrack/tests/`

One ADR with four decisions, because they ship in one program upgrade and share one rule: **the live `Pool`, `Round` and `Ticket` accounts keep their exact bytes** (proved by `tests/compat.rs` against accounts copied from devnet).

## A. Beginner vaults: a "leg off" kind, no layout change

**Decision.** Add leg kind `LEG_OFF = 4`. An off leg always resolves "no", a ticket must pick "no" on it (`enter` rejects other picks with `BadPicks`), and a manual resolver cannot answer "yes" to it. A pool needs at least one live leg. A 3-call beginner vault is a normal pool whose legs 3 and 4 are off.

**Why.** `Leg.kind` is already a `u8`, so a new value changes no byte layout, no account size and no instruction. Every ticket gets the off legs right, so a full house still means "every live call right", the 32-slot pick counter and the valve keep working, and the claim math is unchanged. Live pools have no off legs, so nothing they do changes.

**Rejected.** A new `legs_active` field on `Pool` (changes the layout of a live account). A separate `BeginnerPool` account type (duplicates every instruction).

**Cost.** Display code must hide off legs (the app's leg text has no case for kind 4 yet; it is not shown until a beginner pool exists). Scores shown as "x of 5" must subtract the off legs.

## B. Duels: a per-duel escrow PDA, picks copied at link time

**Decision.** New account `Duel` at `["duel", round, challenger, duel_id]` with its own token escrow at `["duel_escrow", duel]` (authority: the duel PDA).

1. `create_duel(duel_id, stake, opponent)`: before the round locks; `opponent` may be the default key (open to anyone). The stake is at least one whole token (`StakeTooSmall`), so dust duels can't spam events and rent.
2. `accept_duel`: equal stake, before lock, only the invited wallet if one was named.
3. `link_duel_ticket`: each player points at one of their own tickets for that round, before lock. The picks are **copied into the duel**, because the crank closes tickets after paying them. Each side links **once** (`AlreadyLinked`).
4. `settle_duel` (anyone, after the round settles): score = calls right. Higher score takes the whole escrow, a tie refunds both stakes. A voided round refunds both, and so does a duel where **either side never linked**. The `DuelSettled` event still reports -1 for an unlinked side. On any refund (tie, void, unlinked) the event has `winner` = the default key (all zeros), so consumers decide what happened from `winner` and `to_challenger` / `to_opponent`, never from the scores alone. Closes the duel and escrow; rent goes back to whoever paid it. Payouts go only to each player's associated token account (`NotAssociatedTokenAccount`).
5. `cancel_duel`: an unaccepted duel, by the challenger any time or by anyone after lock. The refund goes to the challenger's associated token account.

**Why.** A separate escrow per duel keeps duel money out of the pool vault, so the pot accounting (`vault == carry + open stakes + unclaimed shares`) is untouched; `tests/features.rs` checks this over random rounds that include duels. Linking stops at lock because a player can hold several tickets with different picks; letting them link after the result would let them pick their best ticket.

**Rejected.** Holding duel stakes in the pool vault (mixes two kinds of money in one balance). Linking the ticket inside create/accept only (forces buying a ticket before challenging). Settling a tie by the best single leg (no clear rule players would expect).

**Edge.** Tokens sent straight to an escrow go to the winner (or the challenger on a tie) so the escrow can always close.

**What linking still shows.** Picks are public the moment they are linked (the duel account and the `DuelTicketLinked` event carry them), so whoever links second can see the first side's picks and buy a ticket that differs on purpose. Linking once only stops them doing it over and over. We accept this for play money: the second linker gets information, not money, and still has to beat a real result. A commit-reveal link (hash first, picks after lock) fixes it and is the path if duels ever carry real value.

**Why an unlinked side refunds both.** The first version gave the stake to the side that linked. That rewards a griefing pattern: accept a duel, link, and hope the other side forgets or runs out of time; and it punishes a player whose link transaction failed close to the lock. The program should be fair without trusting the app to link in the same transaction as accept, so a duel nobody fully joined is treated like a duel that never happened.

**Why payouts only go to the ATA.** Before, a payout account only had to be owned by the player. Any caller of `settle_duel` (it is permissionless) could then pick an odd token account the player owns, for example one with a delegate or close authority set, or one the wallet doesn't show. The associated token account is the one every wallet shows, and it is derived, so nobody gets to choose.

## C. Tournament prizes: merkle root after the window, receipt PDA per claim

**Decision.** New accounts `Tournament` at `["tournament", organizer, id]` with a vault at `["tournament_vault", tournament]`, and `PrizeReceipt` at `["prize", tournament, wallet]`.

1. `create_tournament(id, start, end, claim_deadline, rules_hash)`. The deadline must be at least `POST_GRACE_SECS + MIN_CLAIM_WINDOW_SECS` (one hour + one hour) after `end`: an hour for the organizer to score and post, then a full hour to claim. `rules_hash` commits to the published scoring script.
2. `fund_tournament(amount)`: anyone, until the claim deadline and never after a reclaim (`ClaimsClosed`). Money added after the root is posted only adds to what the organizer reclaims, because claims are capped at `prize_total`.
3. `post_tournament_root(root, prize_total)`: organizer only, once, after `end`, `prize_total` cannot exceed the vault, and at least `MIN_CLAIM_WINDOW_SECS` (one hour) must be left before the deadline (`ClaimWindowTooShort`). So winners always get the full hour after the prizes appear, not just after the window ends. Together with the create rule, any root posted within the first hour after `end` is accepted. (Before the review fix, `create` allowed a deadline exactly one hour after `end`, which with this rule would have left no second to post; the shortest tournament would pay nobody and the reclaim would send the sponsors' money to the organizer.)
4. `claim_prize(amount, proof)`: anyone can submit it; money goes only to the associated token account of the wallet in the leaf. The receipt's `init` makes a second claim fail. Total claims can never pass `prize_total`.
5. `reclaim_tournament`: after the deadline the organizer takes what is left (everything, if prizes were never posted) and the vault closes.

Leaf = `sha256(0x00 ‖ tournament ‖ wallet ‖ amount_le)`, node = `sha256(0x01 ‖ min(a,b) ‖ max(a,b))`. See `docs/research/merkle-distributors.md`.

**Why.** Scoring a tournament reads thousands of tickets; doing it on-chain would blow the compute limit. Scores are computed off-chain by a public deterministic script (owned by the `tournaments` workstream) from on-chain tickets, so anyone can rebuild the tree and check the root. This keeps roadmap 17.1: off-chain code proposes the payouts, but anyone can verify them and the program enforces the caps. One small receipt account per winner is simpler and safer than a bitmap (no index to get wrong) and costs about 0.001 SOL of rent each, paid by whoever submits the claim.

**Trust model.** The program cannot see the prize list, only its root, so it cannot check that the leaves add up to `prize_total`, or that they match the published scoring script. **The organizer is trusted to post a correct root and total.** What each party can rely on:

| Who | Protected by the program | Relies on the organizer for |
|---|---|---|
| Winners | the root can't be posted with less than an hour left to claim (M1); a proof can't be replayed in another tournament; one claim per wallet | being in the list with the right amount |
| Funders | funding stops at the deadline and after a reclaim (M3), so nobody tops up a vault that can no longer pay winners; claims never pass `prize_total`, and `prize_total` never passes the vault | the root paying the people the rules say |
| Everyone | `rules_hash` and the root are public, so anyone can rerun the script and compare before claiming | posting at all (if no root is posted, the organizer reclaims everything after the deadline) |

If the leaves add up to **less** than `prize_total`, the difference stays in the vault and goes back to the organizer at reclaim. If they add up to **more**, the last claimers hit the cap and get nothing. So the off-chain tool refuses to post a wrong total: `ops/merkle.mjs` `prizeTree()` sums the leaves and rejects duplicate wallets, and `checkPrizeTree()` rebuilds the tree, verifies every proof and throws unless the sum equals `prize_total` exactly. The canary and any scorer must call it before `post_tournament_root`. Ways to remove the trust later: a challenge window before claims open, a multisig organizer, or posting the list itself (or its sum as a second root) to an account anyone can check.

**Accounts kept open.** `PrizeReceipt` accounts are never closed: they are what blocks a second claim, so closing one would let the same proof pay again. They have no payer field, and the layout can't change now that receipts exist on devnet. `Tournament` accounts also stay open after a reclaim: closing one would let the organizer create a new tournament at the same `(organizer, id)` address, where the old receipts would block real winners and the old `claimed` history would vanish. The rent is about 0.0015 SOL per receipt (81 bytes) and 0.0025 SOL per tournament (233 bytes). The tournament vault does close at reclaim and returns its rent to the organizer.

**Every caller creates the payee ATA first.** Payouts only go to associated token accounts, so if a payee has none (never created, or closed after use), `settle_duel`, `cancel_duel` or `claim_prize` fails. A loser could close their ATA to stall a winner's settle. So every caller (the canary, any crank or settler, the app, the tournaments scorer) puts `createAssociatedTokenAccountIdempotent(payer, ata, owner, mint)` for each payee in the same transaction, before the payout instruction. It does nothing if the account exists and costs the caller about 0.002 SOL of rent if it doesn't. `ops/canary.mjs` `payeeAtas()` is the pattern. The program doesn't create ATAs itself, because that would add the associated token program to every payout's accounts and change the instruction for clients already built.

**`start_ts` is informational.** The program only checks `start_ts < end_ts`; nothing on-chain happens at the start. The scorer uses it to pick which rounds count, and it is committed on-chain next to `rules_hash` so the scorer can't move it later. Enforcing it on-chain would need tickets to know about tournaments, which they don't.

**Rejected.** Storing every (wallet, amount) on-chain (account size grows with winners). A bitmap claim index (needs the index in the leaf, easy to get wrong off-chain).

## D. Event names: keep the deployed names, map them in `packages/shared`

**Decision.** The seven events the live program already emits (`PoolCreated`, `TicketEntered`, `PriceRecorded`, `ManualResolved`, `RoundSettled`, `RoundVoided`, `Claimed`) keep their names, field order and types. New events: `RoundOpened`, `PotFunded`, `DuelCreated`, `DuelAccepted`, `DuelTicketLinked`, `DuelSettled`, `DuelCancelled`, `TournamentCreated`, `TournamentFunded`, `TournamentRootPosted`, `TournamentPrizeClaimed`, `TournamentReclaimed`. `packages/shared/src/chain-events.ts` maps each program event name to the shared event type the indexer emits.

**Why.** An Anchor event is identified by `sha256("event:<Name>")[..8]`. Renaming `TicketEntered` to `TicketSubmitted` would give it a new discriminator, and the indexer would need two decoders for one event across the whole history (221 transactions at the time). The orchestrator confirmed the deployed names win.

**Rule for later.** New error codes go at the end of `SafecrackError` (codes are 6000 + position). Never rename or reorder events, errors or accounts.

## Changes after review (same day, follow-up PR)

The independent review of the first upgrade found no theft and no layout break. These fixes came from it, and every one has a LiteSVM test:

| Fix | Rule now | Test |
|---|---|---|
| M1 | Root needs at least one hour left before the deadline; `create_tournament` deadline at least two hours after the end (an hour to post, an hour to claim) | `tournament.rs` `root_leaves_the_full_claim_window`, `shortest_deadline_can_be_posted_through_the_grace`, `create_rejects_bad_times` |
| M2 | Off-chain: leaves must add up to `prize_total` or the tool refuses to post | `ops/merkle.test.mjs` |
| M3 | No funding after the deadline or a reclaim | `funding_stops_at_the_deadline` |
| N1 | The old 41-byte `enter` and its account order are pinned by hand | `compat.rs` `old_enter_bytes_still_work` |
| N2 | Each duel side links once | `duel.rs` `each_side_links_once` |
| N3 | An unlinked side refunds both | `an_unlinked_side_refunds_both` |
| N4 | Duel and prize payouts only to the owner's ATA, and callers create payee ATAs idempotently first; receipts and tournaments stay open (above) | `payouts_only_to_associated_token_accounts`, `prizes_go_only_to_associated_token_accounts` |
| N5 | `fund_pot` refuses to push `carry` past `u64::MAX / 4` (`PotTooLarge`), so pot math can never get near overflow | `features.rs` `fund_pot_is_capped` |
| N6 | Duel stake at least one whole token; `start_ts` documented as informational | `stake_is_at_least_one_token` |

New errors (`ClaimWindowTooShort`, `AlreadyLinked`, `NotAssociatedTokenAccount`, `PotTooLarge`, `StakeTooSmall`) are appended, so earlier codes keep their numbers. No account layout, instruction discriminator or argument changed.
