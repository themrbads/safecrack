# Team competition: scoring that stays fair across sizes, leadership, churn and griefing

Written 2026-12-06 by workstream teams. Code: `packages/shared/src/teams.ts` (`scoreTeam`), `workers/platform/src/teams/`. Decisions: ADR "team scoring formula", ADR "team scope kind", ADR "team limits". Curriculum rows L3.5.01 to L3.5.13.

## The problem

Safecrack is a game of five YES/NO calls every 15 minutes. A team feature must answer three questions without moving any money:

1. How do we score a team so a 25-player team does not beat a 5-player team just by having more people?
2. Who may run a team, and how do we stop one angry member from wrecking it?
3. How do we stop gaming: a stacked "team" of one skilled player and 24 copycats, throwaway teams made to farm badges, names that impersonate other people?

Nothing here pays anyone, so a mistake costs reputation, not funds. That lets us choose simple, explainable rules and keep everything in D1 (a read model rebuilt from indexed tickets).

## How other team games score

### Sum of everyone (CTFtime-style, fantasy leagues)
Add up every member's points. Simple, but bigger teams win. CTF platforms live with it because team size is capped by the event (usually 4 to 8). Fantasy leagues fix the roster size, so the sum is fair by construction.
- Lesson: a sum is fine only when team size is fixed. Ours is 3 to 25, so a raw sum is out.

### Mean of everyone (accuracy per head)
Fair across sizes in expectation, but one inactive member drags the whole team down, and a team can raise its mean by kicking weak players, which punishes beginners. It also lets a team of two great players beat a team of fifteen who all play.
- Lesson: a plain mean rewards small elite teams and punishes inclusion. We want both small and large teams to have a chance.

### Mean of the top N (rejected: best-of-N selection)
Used in several leagues in different forms: Kaggle-style team merging has no such rule, but "best N of M" is the standard in school quiz leagues, golf's team events (best 4 of 6 scores count), and cross-country running (first 5 finishers score). The roster can be bigger than N, nobody's missing round hurts, and adding a 6th strong member does nothing. That is the property we want: size past N does not help.
- Lesson (revised after review): choosing the best 5 of N **after** the result is known is best-of-N selection. With random picks the mean team score is about 2.49 for 3 members and 3.97 for 25, so a big roster of throwaway wallets outranks honest teams. We average the whole roster fixed at the lock instead (see below).

### Duolingo leagues and Clash of Clans clan wars
Both use fixed-size groups and per-member contribution caps (a clan war lets each member attack twice; a league has 30 players). The cap is what keeps the contest fair, not the scoring formula.
- Lesson: cap contribution per member per period. We cap it by taking each member's **best ticket in the round** (one ticket's score, not all of their tickets) so buying more tickets does not raise the team's score.

## Our scoring (the decision in the ADR)

- A member's score for a round is **calls right on their best ticket in that round** (0 to 5). Using the best ticket means ticket count does not matter, and a member who plays nothing scores 0 for that round (they don't leave the team, they just don't help).
- The team's score for a round is the **mean of every member's score** on the roster at the lock (k = roster size, a member who did not play scores 0). Nobody is chosen after the result, so random players average 2.5 at any size and size gives no edge; an absent member costs the team points, which rewards people who show up. A roster under 3 active members is unranked.
- Accuracy = calls right ÷ calls made over the roster (k members of 5 calls each per round, so an idle member is 5 calls made and 0 right). It is ranked by the Wilson lower bound already used by leaderboards (`wilsonLowerBound` in `packages/shared/src/stats.ts`), so a team that played 2 rounds does not top a team that played 200.
- A team needs **5 rounds played together** (rounds where at least 3 members scored) before it appears on a board.
- Wash tails (ADR 0011): a ticket that tails a teammate's ticket counts for nothing (so one strong player and 24 copycats is one score, not 25). When several members tail the same outside poster in the same round, only the earliest tailer counts for that round. Both rules are in the pure `scoreTeam()` and covered by golden vectors.

### Why the whole roster
With 5 calls per ticket and a 50/50 guess, one member's expected score is 2.5 with a standard deviation of about 1.1; a bigger roster only makes the team mean steadier, never higher. Only rounds in the main pool with a real vault (same minimums as the global boards, and at least one wallet from outside the team) count, so alt wallets filling an empty vault bank nothing.

## Roles: who runs a team

Three ranks: captain (one), officer (up to 3), member. See `roles-and-invites-patterns.md`. The key points:
- Exactly one captain. Leaving requires transferring captaincy first (or disbanding). There is never a team with no captain; if the captain's wallet gets a site-wide ban the moderation takedown sets the team to `held`.
- Officers can invite and remove members (not officers, not the captain). Only the captain promotes, demotes, transfers or disbands.

## Churn and griefing

| Abuse | What it looks like | Our defence |
|---|---|---|
| Team hopping to farm badges | Join, play a round, leave, join another | Rounds count toward a team's board only for members who were active for the whole round window (`joined_at` before the round's open slot). Badges need 10 rounds played together. |
| Stacked team | One strong player + copycats via tails | Wash-tail rule above; tails of a teammate score nothing, and averaging the roster means extra wallets add nothing by being many; teams under 3 active are unranked. |
| Roster spam | Create 100 teams to squat names | 1 team owned per wallet, 1 team created a day, name unique case-insensitively with a look-alike key, `checkContent({kind:"profile"})` on name, tag, bio. |
| Invite spam / harassment | Invite someone 50 times, invite someone who blocked you | 10 invites a day per team, `canInteract(...,"invite")` (blocks, mutes), and the same invite is deduped 24 h by `dedupeKey`. |
| Captain goes rogue and kicks everyone | Remove every member | Removal is limited per day (10); a removed member keeps their personal history and the team's history keeps the round scores of the time. |
| Member leaves and the team loses rank | Leaving changes the roster average | Past rounds do not change when someone leaves (rollups use the roster at the round's time). Only future rounds use the new roster. |
| Match sniping | Propose a match then decline to hurt a rival | Max 3 open matches per team, 10 unanswered proposals waiting at one team, one open match per pair, a decline costs nothing but a repeated proposal to the same captain needs a 24 h gap. |
| Impersonation | A team called "Safecrack Official" | Protected-word list from moderation, `held` status keeps it private until reviewed. |

## Privacy

Teams must never undo a hidden wallet. Rosters show `ProfileCard`s only and never send a wallet beside a card. A member with a hidden wallet shows as their handle or "Hidden player", counts in team totals (they joined voluntarily) and is left out of "top members" lists when `hideFromBoards` is set. All management actions (remove, promote) take an opaque member `ref`, the same pattern as communities (`communities/refs.ts`), not a wallet.

## Open questions we chose not to answer now

- Team prizes: only through `tournaments` with the public-script rule. Out of scope.
- Cross-team trades or transfers windows: not needed at 25 members.
- Team chat history for ex-members: they lose access at once (policy checks the active roster on every read and write).

## Sources (accessed 2026-12-06, from general knowledge of the products; no new downloads)
- Safecrack: `docs/research/community-systems-design.md` (roles and invites), `docs/adr/0011-leaderboard-ranking-and-wash-tails.md` (Wilson bound, wash tails), `docs/research/ranking-small-samples.md`.
- Duolingo leagues, Clash of Clans clan wars, CTFtime team ranking, golf and cross-country team scoring: public descriptions of how those formats limit what one member contributes. Used as design analogies only.
