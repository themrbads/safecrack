# 0033. Teams: scoring formula, the `team` scope kind, roles and limits

- Status: accepted (2026-12-07)
- Decides: roadmap Part 3.5 (tracker rows F3.5.01 to F3.5.13)
- Deciders: teams workstream, under ADR 0001 (free tiers only) and ADR 0002 (D1 read model, chain owns money)
- Research: [team-competition-design.md](../research/team-competition-design.md), [roles-and-invites-patterns.md](../research/roles-and-invites-patterns.md)

## Context

Teams are off-chain and move no money. Nothing here decides who is paid, so D1 is the source of truth for rosters, and scores are a read model rebuilt from the indexer's `tickets` and `rounds`. The free limits (10 ms CPU, 5M D1 reads and 100k writes a day) rule out per-ticket writes and per-request aggregation.

## Decision

1. **Scoring.** A member's score for a round is the calls right on their best ticket in it (0 if they did not play). The team's round score is the **mean of its best 5 member scores** (`k = min(5, roster size)`), so 25 members count no more than 5. A roster under 3 is unranked. A ticket that tails a teammate counts for nothing; when several members tail the same outside poster only the earliest entry counts; tails flagged by the wash rules (ADR 0011, `board_flags`) are excluded. `scoreTeam()` in `packages/shared/src/teams.ts` is pure and has golden-vector tests.
2. **Accuracy and rank.** Only rounds in which 3 or more members played count. Accuracy = counted calls right / counted calls. Boards sort by the Wilson lower bound (the small-sample rule of ADR 0011); no team ranks before 5 counted rounds. Windows: 7 days and all time, written by an hourly-paced rollup.
3. **Matches.** A captain proposes 5 or 10 rounds from a start time; the other captain accepts. The match covers the next N settled rounds from the start. Score is the sum of round scores in thousandths, so a draw is exact. Nobody is paid; cash prizes need `tournaments`.
4. **Scope kind `team`, not `group`.** Roles map captain = `owner`, officer = `admin`, member = `member` through `roleOf`. A `team` scope has its own visibility rule (a private team is invisible to outsiders, a removed member loses chat and the member board at once) and its own report adapter, which `group` could not give. The contract PR (#53) added `team` to the scope kinds, the chat room kinds and `team_invite` to the notification kinds.
5. **Limits (free tier).** 25 members, 3 officers, 1 team led and 3 joined per wallet, 1 team created a day, 10 new invites a day per team, links up to 25 uses for 7 days, 10 removals a day, 3 open matches per team, a 24 hour pause after a decline or a leave before a re-invite. Each limit that two simultaneous requests could break is part of the SQL write.
6. **Privacy.** Team pages show profile cards without wallets and never a wallet. A member picked for management is addressed by an opaque sealed `ref` given only to captain and officers. A member with a hidden wallet still counts in team totals and shows as their handle or "Hidden player".
7. **Cron.** One job `teams` (minutes 3, 13, 23, ...): score up to 2 rounds, advance up to 2 matches, one rollup page of 50 teams, and a member-board rebuild only when the tick's D1 budget has room. Every step is idempotent, so a tick that is cut off resumes on the next.

## Consequences

- No program change, no new paid service, no image uploads (colour and emblem are presets).
- A team that disbands frees its name and slug and the members' team slots.
- Badges for teams (first win, 10 rounds, perfect round) are shown from `team_history` now; adding them to progression's badge list is a follow-up PR.
