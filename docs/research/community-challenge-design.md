# Community challenge design: fair scoring across community sizes

Written 2026-12-06 by workstream spectator-events. Code: `packages/shared/src/community-challenges.ts` (`scoreChallenge`), `workers/platform/src/community-challenges/`. Decision: [ADR 0025](../adr/0025-spectator-and-community-challenges.md) section 3.

## The problem

Communities of different sizes compete (SOL camp vs BTC camp, A vs B, weekly, five-vault accuracy, new members). If the score is a sum, the bigger community always wins. If it is an average of everyone, a community can win by adding 2 lucky friends, or by adding 200 throwaway wallets that each play once and some get lucky.

## Fairness tools from competitive systems

- **Per-capita scores** (average) remove the size advantage, but small samples are noisy: see `ranking-small-samples.md`.
- **Minimum activity per member**: a participant counts only after N rounds. Chess leagues and fantasy leagues use the same "minimum games" rule to stop one-game flukes.
- **Top-K averaging**: each side is scored by the mean of its best K participants (team scoring in cross-country running and "best N of M" in golf team events). A community with 5,000 members and one with 50 both field their 10 best, so size matters only until K slots are filled. It also stops dilution: a lazy member cannot hurt the side.
- **Minimum side size**: a side with fewer than 5 qualifying participants is unranked, not a winner by default.

## What Safecrack uses

Per participant: average calls right over their qualifying rounds, with at least 3 rounds. Per side: mean of the top 10 participants' averages. Sides with fewer than 5 qualifying participants are unranked. A tie within 0.005 of a call is broken by (1) more qualifying participants, (2) more rounds played in total, otherwise the result is a declared tie. Wallets flagged by the ADR 0011 wash-tail check count zero.

Why top-10 and not mean-of-all: stuffing a side with alt wallets only helps if the alts land in the top 10, and the 3-round minimum makes each one pay real tickets (5 play-USDC each, no cash value but a real cost in time and faucet limits).

## Presets

- `camp`: SOL vs BTC. A player picks a camp once at join. Score counts only calls on that asset's legs. A leg belongs to the asset of its first feed (`a`).
- `versus`: community A vs community B over all legs; each side is a community and participants must be members of it.
- `weekly`: open to all members of one community over 7 days; the same score, ranked as a single ladder (one side).
- `five_vault`: best accuracy over the first five rounds a participant plays in the window (5 rounds is the qualifying count).
- `tournament`: hands off to the tournaments workstream; `partial` until it merges.
- `new_members`: counts first tickets of members who joined during the window (a participation challenge: score is the number of new members that played at least once, per side).

## New-member challenges and abuse

The risk is a community inviting its own alts. Mitigations: join gate of communities (a ticket or a 24 h wallet) already applies; a new member counts only when they played a first ticket in the window, which costs real play; flagged wallets count zero.

## Sources

- docs/research/ranking-small-samples.md, docs/research/anti-cheat-sybil.md, docs/adr/0011-leaderboard-ranking-and-wash-tails.md.
- Team scoring in cross-country (top 5 of 7 count) and golf team events (best N scores), the standard pattern for size-neutral team scores.
