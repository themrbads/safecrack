# 0004. Program v2: duels, tournament prizes, beginner legs and event names

- Status: accepted (2026-12-04)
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

1. `create_duel(duel_id, stake, opponent)`: before the round locks; `opponent` may be the default key (open to anyone).
2. `accept_duel`: equal stake, before lock, only the invited wallet if one was named.
3. `link_duel_ticket`: each player points at one of their own tickets for that round, before lock. The picks are **copied into the duel**, because the crank closes tickets after paying them. Relinking before lock is allowed.
4. `settle_duel` (anyone, after the round settles): score = calls right; an unlinked side scores -1. Higher score takes the whole escrow, a tie refunds both stakes. A voided round refunds both. Closes the duel and escrow; rent goes back to whoever paid it.
5. `cancel_duel`: an unaccepted duel, by the challenger any time or by anyone after lock.

**Why.** A separate escrow per duel keeps duel money out of the pool vault, so the pot accounting (`vault == carry + open stakes + unclaimed shares`) is untouched; `tests/features.rs` checks this over random rounds that include duels. Linking stops at lock because a player can hold several tickets with different picks; letting them link after the result would let them pick their best ticket.

**Rejected.** Holding duel stakes in the pool vault (mixes two kinds of money in one balance). Linking the ticket inside create/accept only (forces buying a ticket before challenging). Settling a tie by the best single leg (no clear rule players would expect).

**Edge.** Tokens sent straight to an escrow go to the winner (or the challenger on a tie) so the escrow can always close.

## C. Tournament prizes: merkle root after the window, receipt PDA per claim

**Decision.** New accounts `Tournament` at `["tournament", organizer, id]` with a vault at `["tournament_vault", tournament]`, and `PrizeReceipt` at `["prize", tournament, wallet]`.

1. `create_tournament(id, start, end, claim_deadline, rules_hash)`. The deadline must be at least one hour after `end`, so an organizer cannot end claims the moment prizes appear. `rules_hash` commits to the published scoring script.
2. `fund_tournament(amount)`: anyone, until prizes are posted.
3. `post_tournament_root(root, prize_total)`: organizer only, once, after `end`, and `prize_total` cannot exceed the vault.
4. `claim_prize(amount, proof)`: anyone can submit it; money goes only to a token account owned by the wallet in the leaf. The receipt's `init` makes a second claim fail. Total claims can never pass `prize_total`.
5. `reclaim_tournament`: after the deadline the organizer takes what is left (everything, if prizes were never posted) and the vault closes.

Leaf = `sha256(0x00 ‖ tournament ‖ wallet ‖ amount_le)`, node = `sha256(0x01 ‖ min(a,b) ‖ max(a,b))`. See `docs/research/merkle-distributors.md`.

**Why.** Scoring a tournament reads thousands of tickets; doing it on-chain would blow the compute limit. Scores are computed off-chain by a public deterministic script (owned by the `tournaments` workstream) from on-chain tickets, so anyone can rebuild the tree and check the root. This keeps roadmap 17.1: off-chain code proposes the payouts, but anyone can verify them and the program enforces the caps. One small receipt account per winner is simpler and safer than a bitmap (no index to get wrong) and costs about 0.001 SOL of rent each, paid by whoever submits the claim.

**Trust that remains.** The organizer chooses the root. A wrong root cannot pay more than the vault, but it can pay the wrong people. Mitigations: `rules_hash` is public, the root is public before anyone can act on it, and a later version can add a challenge window or a multisig organizer.

**Rejected.** Storing every (wallet, amount) on-chain (account size grows with winners). A bitmap claim index (needs the index in the leaf, easy to get wrong off-chain).

## D. Event names: keep the deployed names, map them in `packages/shared`

**Decision.** The seven events the live program already emits (`PoolCreated`, `TicketEntered`, `PriceRecorded`, `ManualResolved`, `RoundSettled`, `RoundVoided`, `Claimed`) keep their names, field order and types. New events: `RoundOpened`, `PotFunded`, `DuelCreated`, `DuelAccepted`, `DuelTicketLinked`, `DuelSettled`, `DuelCancelled`, `TournamentCreated`, `TournamentFunded`, `TournamentRootPosted`, `TournamentPrizeClaimed`, `TournamentReclaimed`. `packages/shared/src/chain-events.ts` maps each program event name to the shared event type the indexer emits.

**Why.** An Anchor event is identified by `sha256("event:<Name>")[..8]`. Renaming `TicketEntered` to `TicketSubmitted` would give it a new discriminator, and the indexer would need two decoders for one event across the whole history (221 transactions at the time). The orchestrator confirmed the deployed names win.

**Rule for later.** New error codes go at the end of `SafecrackError` (codes are 6000 + position). Never rename or reorder events, errors or accounts.
