# Tournament formats, scoring, tie-breaks and fairness

Written by the tournaments workstream, 2026-12-06. Covers roadmap 3.2 (F3.2.01 to F3.2.15). Decision: [ADR 0020](../adr/0020-tournaments-scoring-entry-series-indexing.md).

## The problem

Safecrack rounds are short (15 minutes) and a ticket is five YES/NO calls. A tournament has to turn hundreds of rounds into one fair ranking that players can understand, that late joiners can still enter, and that nobody can quietly rig. It must run on the free tier: no per-request aggregation of thousands of tickets.

## Formats that exist elsewhere

| Format | How it ranks | Fit for Safecrack |
|---|---|---|
| Leaderboard / points race (fantasy contests, trading competitions, Kaggle-style) | Everyone plays the same window; points add up; highest wins | Fits: tickets are independent, no pairing needed |
| Elimination bracket | Head-to-head matches, loser out | Duels already do 1v1 (head-to-head workstream); a bracket needs match scheduling and kills engagement for the first loser |
| Swiss system | Fixed number of rounds, players with equal records meet | Needs pairings and a referee; our "opponent" is the market, not a person |
| Ladder / Elo | Rating moves after each match | Wilson-style boards already exist (leaderboards); a rating would not be a prize contest |
| Season with qualifiers and a final | Points over weeks pick the top N for a final | Fits: this is the daily to season ladder in the roadmap, finals = top N of a series |

**Choice:** a points race per tournament (daily, weekly, monthly, season) plus a `final` that is itself a points race among series qualifiers.

## Scoring options considered

1. **Sum of all tickets.** Rewards volume: whoever buys the most tickets wins. Rejected. A ticket costs 5 play-USDC, so this turns the contest into who has more play money.
2. **Best ticket per round (chosen).** Each vault counts once per wallet: its best ticket. Buying more tickets in one round can only help by choosing better calls, never by adding points. This also removes any reason to buy twenty tickets in one round.
3. **Rank points (like F1).** Points for the position among all tickets in the round. Needs every ticket of every round, and the same call set makes most players tie. Rejected for cost and noise.
4. **Wilson-style accuracy** (what leaderboards use, see [ranking-small-samples](ranking-small-samples.md)). Good for "who is best over a long time"; wrong for a short window where the winner should be whoever played well *this week*. A minimum rounds rule covers the small-sample issue instead.

Chosen per round: `correct calls x pointsPerCall + (perfect ? perfectBonus : 0)`, default 1 and 3. A perfect ticket on a full five-call vault is worth 8. Calls switched off in a vault (beginner vaults) are left out, so a perfect three-call ticket still earns the bonus.

## Tie-breaks

In order: more points; the earlier time of the last ticket that scored (the player who got there first); more rounds played; then the same rank. Equal wallets **share a rank and split the prize places they cover** (`splitPrizes`), instead of an arbitrary winner by wallet address. Standing order is still stable (by wallet) so the list does not jump around.

Why "earlier last scoring ticket": it is verifiable from the chain (ticket entry time), it rewards finishing the work, and it cannot be gamed by waiting since waiting only delays your own last ticket.

## Fairness for late joiners and small samples

- A ticket counts only if it was entered **after the wallet registered** and before the round locked. So you can't register after seeing results and claim earlier tickets.
- Registration closes after the first quarter of the window (at least an hour), so no one joins on the last day to chase a lead.
- `minRounds` (3 for daily, 5 weekly, 10 monthly, 20 season) keeps one lucky perfect ticket from winning. Players under it still show their points, unranked.
- `bestRounds` (optional) keeps only each wallet's best N rounds, so a missed day does not end a season.
- Wash tails (tailing your own second wallet to feed it points) follow [ADR 0011](../adr/0011-leaderboard-ranking-and-wash-tails.md). Flags depend on off-chain faucet data, so they are published with the result as an explicit "zeroed tickets" list and passed to the script. The rule `tails: "none"` removes the issue for tournaments that want it.

## Small samples and cost

Daily tournaments have few rounds (96 a day on a 15-minute pool), so `minRounds` and the bonus matter more than any statistical shrink. Per-round best tickets are stored incrementally (`tournament_round_best`), so a tick scores the next settled round only and ranking recomputes for the wallets that changed.

## Limits

- **What "anyone can recompute" means, honestly.** The scoring file is pure and public, and the script gives the same answer from the same inputs. The inputs are the Worker's read model of the chain (rounds, tickets, entrants, the zeroed list, and which entrants are banned), served by `GET /internal/tournaments/:id/inputs`, not the chain itself. The read model can be rebuilt from chain, but until it is, two readers with different D1 copies could differ. Three things keep that small: (1) the Worker rescans the whole window once, 30 minutes after it ends, so a ticket the indexer wrote late is counted (`rescored` 0 → 1 → 2) before ranks are written; (2) the Worker refuses a prize list whose wallets and ranks are not the ranks it computed itself, so a script run on different data cannot publish silently; (3) an entry rule that depends on off-chain state (level, tickets played, invite, community, a ban) is decided by the Worker, and the banned and zeroed lists are published as inputs. A player who wants to check their own row needs only their wallet's tickets. Tickets indexed more than 30 minutes after the window ends are not counted.
- **Rounds with more than 200 tickets** are read in pages. Inside a long round a ticket can only improve a wallet's best; a ticket that later stops counting (zeroed, banned) is removed only when its round was read in one go. The close-time ban check covers the rest.
- **Cost of `bestRounds`.** With every round counted, a wallet's totals change by an exact delta. With `bestRounds` (ops-created tournaments only; community ones always count every round), every wallet touched in a tick is recomputed from its whole history through `standingsFrom`, which reads up to one row per round per touched wallet.
- **Open entry and prizes.** With open entry, 32 wallets can cover all 2^5 pick combinations in every round and always hold a perfect ticket. So scheduled tournaments (open entry) are points-only, and a tournament with a cash prize must be invite-only, hosted by a community, or ask for level 3 and 20 tickets played (`entryGateForPrizes`, enforced when ops creates it and when a prize list is uploaded). This raises the cost of the attack; it does not make it impossible, because play-money tickets are free to get.
- Play-USDC prizes on devnet only. No real money.

## Sources (read 2026-12-06)

Format comparison is from general knowledge of Swiss-system and bracket formats, fantasy and trading competition rules, and the repo's own [game-mode-design](game-mode-design.md), [anti-cheat-sybil](anti-cheat-sybil.md) and [ranking-small-samples](ranking-small-samples.md). The program rules (deadlines, root, claims) were read from `programs/safecrack/src/lib.rs` and ADR 0004 C. No external page was re-fetched in this session.
