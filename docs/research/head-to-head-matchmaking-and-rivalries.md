# Head-to-head: challenge UX, rivalries, fairness of information

Written 2026-12-06 by the `head-to-head` workstream. Read with `docs/adr/0004-chain-v2-escrows-beginner-legs-events.md` (section B) and `docs/adr/0024-head-to-head-challenges.md`.

## The problem

A vault is a lottery-like pot: five calls, perfect tickets split the pot. A duel is the opposite shape: two people, one vault, equal stakes, and whoever gets more calls right takes both stakes. It gives friends a reason to play the same vault, and it gives every player a number nobody else's pot can give them: "I am 4-1 against Sam".

## How it works inside

1. Challenger picks an opponent (a handle, or nobody for an open link), a round that has not locked, and a stake. The wallet signs `create_duel`; the stake moves into a per-duel escrow.
2. The invited player accepts (`accept_duel`, equal stake into the same escrow) before lock.
3. Each side buys a normal ticket and links it once (`link_duel_ticket`) before lock. The picks are copied into the `Duel` account.
4. After the round settles anyone calls `settle_duel`. Higher score takes the escrow; a tie, a voided round or an unlinked side refunds both.

Everything that moves money is on chain. The Worker stores a read model (who challenged whom, status, records) and sends notifications. If the Worker disappeared, `cancel_duel` and `settle_duel` still work from any client.

## Challenge UX: what comparable products do

- **Chess.com / Lichess challenges:** a challenge is a link or a username; the other side sees time control and stakes-equivalent (rated or not) before accepting; declining is silent apart from a status. We copy this: the card says stake, vault and lock time before any button.
- **Sports-betting "head-to-head" and peer markets:** equal stakes, public outcome, receipts. The lesson is to show the outcome with the evidence: both ticket picks next to the result mask, calls right per side.
- **Duolingo friend quests / Strava challenges:** a rivalry is mostly a *record* ("you lead 4-2") shown on both profiles, not a leaderboard. Lightweight, and it makes a rematch the obvious next tap.

Design decisions that follow:

- Challenge by **handle**, never by wallet in the UI. The Worker resolves it, so a hidden wallet is never shown next to a card (see "Hidden wallets" in the ADR).
- The accept page is a **three-step stepper**: accept, buy a ticket, link it, with the lock countdown at the top. Linking is the step people forget; a duel with an unlinked side refunds both, so a forgotten link wastes the time but costs no money.
- **Reject is quiet**: the challenger sees status `declined`, nothing else, and cannot re-challenge the same person for one hour.
- **Rematch is one tap**: same opponent, same stake, next open round, with the parent challenge recorded.
- Copy uses vault, pot, call, ticket. A duel is "head-to-head on this vault".

## Rivalry heuristics

A rivalry should feel earned and be cheap to compute. Chosen rule: a pair with **at least 3 settled duels and a record within 2 wins** (`|wins_a - wins_b| <= 2`). Ties count as settled duels but not as wins. `duel_pairs` stores `a < b` (sorted wallet strings), `wins_a`, `wins_b`, `ties`, `settled`, `last_at`, so a rivalry is one indexed row, maintained by the `DuelSettled` handler. Rivalry is a view over that row, not a stored flag, so changing the thresholds never needs a migration.

Why not a time window or Elo: with play money and small samples both are noisy, and a count within 2 is explainable in one sentence. Streak against one rival ("3 wins in a row") is the only thing worth `recordActivity`; a perfect score on both sides is never notable because it is a tie.

## Fairness of information

ADR 0004 documents it: picks are public the moment they are linked, so whoever links second can see the first side's picks and buy a ticket that differs on purpose. Mitigations here, none of which change the program:

- Link once per side (program rule).
- Duels stay play-money. The UI warns on the accept page: "Picks are public once linked. The second player to link sees the first player's calls."
- The app never links for a player and never reveals picks earlier than the chain does. It does not read the Duel account to preview the opponent's picks before the player links; the player can still read the chain themselves.
- If duels ever carry real value, commit-reveal (hash at link, picks after lock) is the answer. It needs a program change, so it is out of scope.

## Abuse and farming

- Wash duels: two wallets of one person swap stake. Nobody profits (equal stakes, zero-sum), but the leaderboard can be farmed. Rule: a pair with more than 10 settled duels counts once per day toward the leaderboard.
- Spam: 10 pending outgoing, 20 created a day, 3 pending to one opponent, relayed rent is refunded on close, so the relayer's exposure is a few thousand lamports per open duel for a bounded time.
- Harassment: `canInteract(...,"invite")` before store and again on accept; blocks mark pending off-chain challenges `blocked`; the 140-char message goes through `checkContent`.

## How it fits Safecrack

It reuses tickets (the ticket is the pick), the indexer (chain events feed the read model), profiles (cards), safety, notifications and leaderboards (small-sample rule: no rank under 5 settled duels). It adds one program-side capability that is already shipped (`Duel` escrow) and no program change.

## Sources

- `docs/adr/0004-chain-v2-escrows-beginner-legs-events.md` section B (duel rules), `docs/research/chain-v2-canary.md` (devnet duel runs), `docs/research/ranking-small-samples.md`, `docs/research/anti-cheat-sybil.md`, `docs/research/dm-requests-and-harassment.md` (read 2026-12-06).
- `programs/safecrack/src/lib.rs` `settle_duel` and `src/math.rs` `duel_score`, `duel_payout` (read 2026-12-06).
- Product patterns (chess.com and Lichess challenge links, Strava challenges) are from general product knowledge, not freshly fetched pages; treat them as inspiration, not citations.
