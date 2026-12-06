# Brief: teams (Wave 4)

Read `AGENTS.md` and `wave3-contracts.md` first. Tracker rows: workstream `teams`, **F3.5.01, F3.5.02, F3.5.03, F3.5.04, F3.5.05, F3.5.06, F3.5.07, F3.5.08, F3.5.09, F3.5.10, F3.5.11, F3.5.12, F3.5.13** (Part 3.5, all thirteen).

## Goal
Players form teams, compete as one against the rest and against another team, and see team accuracy, rankings, history and achievements. Teams are an **off-chain, no-money** feature: nothing here moves play-USDC, so no program change and no payouts. Prizes for teams, if ever wanted, come through a tournament (`tournaments`) with the same public script rule.

## Already on main (verified)
- `workers/platform/src/leaderboards/rebuild.ts`: scope regex already accepts `team:<id>` and `rebuildScope(db, "team:<id>", memberIds, now)`; the leaderboards page takes `?scope=`.
- Contracts: `safety` (`registerScopePolicy`, `canPostIn`, `canInteract`, `checkContent`, scope kinds `public | community | group | tournament | dm` in `packages/shared/src/safety.ts`), `notify()` with kinds including `group_invite` and `community_invite` (no `team_invite` yet), `social/graph.ts`, `chat/rooms.ts` (`ensureRoom`, `postSystemMessage`; room kinds in `packages/shared/src/chat.ts`), profile cards (`getProfileCards`), `communities/policy.ts` (`communityRole`, `memberIds`) as the pattern for a role-based scope.
- `progression` accepts external events and badge definitions; `profiles/sections.ts` has history sections you can feed (`achievements`, `competitions`).
- **Not on main:** any `team` table, route or screen; a `team` scope kind or chat room kind; a `team_invite` notify kind.

## You own
- `workers/platform/src/routes/teams.ts` (plus one mount line), `workers/platform/src/teams/` (registry, roles, invites, scoring, matches, rollup job, scope policy), `packages/shared/src/teams.ts` (types, limits, role matrix `canDo`, `scoreTeam()`).
- `app/src/features/teams/` (routes `/teams`, `/teams/new`, `/team/:slug`, `/team/:slug/manage`, `/team/:slug/matches`), the flag entry in `app/src/lib/flags.ts`, the `jobs.ts` line, D1 migrations, research notes, ADRs.
- **Tiny additive PR first** (say so in the PR text, tests included): add `"team"` to `SCOPE_KINDS` in `packages/shared/src/safety.ts` and to the chat room kinds in `packages/shared/src/chat.ts` (closed by default until your policy registers), and `team_invite` to `NOTIFY_KINDS`/`KIND_SPECS` in `notifications.ts`. If the owners object, fall back to a `group` room and `group_invite`; the ADR records which.

## Contracts you must use
- **Safety:** `registerScopePolicy("team", { canRead, canPost, canModerate, roleOf })` (`roleOf` is REQUIRED: captain = `owner`, officer = `admin`, member = `member`). `canInteract(…,"invite")` before an invite; `canPostIn(env, actor, {kind:"team", id}, "message")` for team chat. `checkContent({kind:"profile"})` on team name, tag and bio (`hold` keeps the team private until reviewed). `ReportButton` on team pages; reports work through a registered `profile`-style adapter or `community` adapter pattern from moderation (ask in the PR, smallest change).
- **Notify:** `notify({kind:"team_invite", to, actor, ref:{type:"team",id}, dedupeKey:"team:<id>:invite:<wallet>"})`, plus `challenge_invite` for team-versus-team requests to the other captain. Always inside `ctx.waitUntil`.
- **Social graph:** `getPrivacy` / `isFollowing` for "invite friends"; `recordActivity` for `achievement` kind when a team wins a match (team name, no wallet).
- **Chat rooms:** `ensureRoom({kind:"team", ref:id})`, `postSystemMessage` for joins, leaves, match start and result (pinned for results).
- **Profile cards:** rosters and rankings show `ProfileCard`s only; **never send a wallet next to a card**. A member with a hidden wallet shows as their handle or "Hidden player", counts in team totals (they joined voluntarily), and is left out of "top members" lists when `hideFromBoards` is set. Team pages never list wallets of any member.
- **Leaderboards:** team rankings are `scope=team:<id>` plus a team-level board (below); wash-tail rules (ADR 0011) apply, so a team that only tails one poster scores nothing for those tails.

## Build
1. **Registry (D1):** `teams` (id, slug `^[a-z0-9_-]{3,32}$`, name 3 to 32, tag 2 to 5 letters, colour preset, emblem preset id, bio up to 280, visibility public/private, captain, status active/held/disbanded, created), `team_members` (team, wallet, role captain/officer/member, status invited/active/left/removed, joined_at), `team_invites` (code optional, expiry), `team_matches` (a, b, rounds N, window, status proposed/accepted/live/final/declined, scores JSON), `team_stats` (rollups). Branding is **presets only** (name, tag, colour and emblem from fixed lists in `shared/teams.ts`): no image uploads, so no R2 or image moderation (F3.5.02).
2. **Create, profile, invitations, management (F3.5.01, 03, 04, 05):** limits (free-tier cap, in the ADR): 25 members, 1 team owned and 3 joined per wallet, 10 invites a day per team, team name unique case-insensitively (reserve with `checkContent` and a banned list from moderation). Invite by handle (`team_invite`) or by link with a code (max 25 uses, 7 days). Captain can promote officer, remove, transfer captaincy (must before leaving), disband. Officers invite and remove members. Role matrix in `canDo`, tested as a table.
3. **Team accuracy and scoring (F3.5.06, 07):** `scoreTeam(members, tickets, results)` is pure: a member's score for a round is calls right on their best ticket in the round; the team's round score is the **mean of its top 5 member scores that round** (so a 25-member team cannot win by size; teams under 3 active members are unranked). Accuracy = calls right ÷ calls made, small-sample rule from `leaderboards/ranking.ts`.
4. **Team rankings and leaderboards (F3.5.08, 09):** daily rollup job writes `team_stats` for the 7-day and all-time windows; `GET /api/v1/teams/leaderboard` (top 50, 60 s cache) and `rebuildScope("team:<id>")` for the in-team member board. No ranking before 5 rounds played together.
5. **Team versus team and challenges (F3.5.10, 13):** a captain proposes a match to another captain (fixed 5 or 10 rounds from a start time, on the main pool), `canInteract` between the captains is checked, the other captain accepts or declines. Score = sum of team round scores; draw allowed. Everything is read from indexed tickets by `scoreTeam()`; the job closes the match and calls `postSystemMessage`. Team challenges (F3.5.10) also include the weekly team challenge: top team accuracy of the week, from the rollup.
6. **Competitions (F3.5.06):** "Team prediction competitions" = the matches above plus the weekly board. If `tournaments` has merged, teams may enter a tournament of kind `team` later (follow-up, not here).
7. **Achievements and history (F3.5.11, 12):** badge definitions (first team win, 10 rounds together, perfect team round) added to progression's list as a small additive PR and `ingestExternalEvent` on match end; history list of matches and milestones on the team page and as a profile section.
8. **Flag:** `teams` (off by default), Worker var `FEATURE_TEAMS="off"` in `wrangler.jsonc` and `lib/env.ts`; gate with `=== "on"`; off means 404 and a no-op job.

## D1 migrations
`wt claim d1`, use the number it returns (main is at 0023, other Wave 4 sessions claim concurrently), prefix tables `team_`. One concern per file, never edit an applied one.

## Budget and abuse
- **Cron:** one job `teamsJob`, `due(minute)` every 10 minutes for match state and a once-an-hour rollup. It shares 10 ms CPU and 50 subrequests (a D1 batch is one) with every other job. Use `CronBudget` and `Job.due` from `lib/cron-budget.ts` (PR #42) if it is on main; otherwise cap yourself at 8 D1 calls and no external calls per tick and `wt sync` before the PR. Rollups work in pages of 100 members with a cursor.
- Team page reads: one query for the team, one for 25 members, one `getProfileCards` batch; cache the public page 30 s. No per-ticket writes.
- Abuse: team create 1 a day per wallet; invite spam caps above; blocked pairs cannot be invited; a member removed or blocked loses chat access at once; name squatting and impersonation go to `checkContent` and the reports queue; matches limited to 3 pending per team.
- Nothing here pays anyone; ADR notes that cash prizes need `tournaments`.

## Research first (write before code, in `docs/research/`)
`team-competition-design.md` (team scoring that stays fair across sizes, captain and officer models, team churn and griefing), `roles-and-invites-patterns.md`. ADRs: team scoring formula, `team` scope kind versus `group`, limits. Fill CURRICULUM rows touched.

## UI (mandatory)
Every screen uses the shared components in `app/src/components/ui` and follows `docs/design/UI-STANDARDS.md` (from the `ui-system` session; `wt sync` first. If the file or folder is still missing, follow `app/src/tokens.css` and the communities and leaderboards screens, and say so in the PR). No one-off buttons, cards, tabs, tables, sheets, avatars or toasts; add a missing component to `components/ui` in a small separate PR. Screens: team directory, create team (name, tag, colour, emblem preview), team profile (stats, roster, history, achievements), manage (roster, roles, invites, link), match proposal and match page (live score per round), team leaderboard. Each has loading, empty, error, private and flag-off states. **Playwright screenshots at 1440 and 400 px** of every screen and state (`app/e2e/teams-shots.spec.ts`, mocked API, `channel: "chrome"` as in `playwright.config.ts`, never `npx playwright install`), saved to `docs/roadmap/screenshots/teams/<screen>-<state>-<1440|400>.png` (about a dozen files, listed in the PR text). No horizontal scroll at 400, 44 px tap targets, copy uses vault, pot, call, ticket.

## Done when
- Tests: role matrix table, limits, invite accept/expire/blocked, captain transfer and disband, `scoreTeam` golden vectors (size fairness, under-3 unranked, tie), match lifecycle with a cut-off tick resuming, hidden-wallet roster has no wallets, `hideFromBoards` left out of top lists, team chat blocked after removal, flag off 404, held name stays private.
- Playwright flow: create team, invite, accept in a second context, propose and play a mocked match.
- Screenshots in the PR; tracker rows `review` with the PR number.

## Depends on / merge order
Before you: `moderation` (#38), `notifications` (#33), `social-graph`, `chat` (#37), `profiles-stats`, `leaderboards`, `progression`, `indexer` (all merged or in review). The small contract PR (team scope, room kind, notify kind) merges before the rest of your work. Independent of `head-to-head` and `tournaments`; `spectator-events` may link team matches later. Check `wt ls` for overlap on `packages/shared/src/safety.ts`, `chat.ts`, `notifications.ts`, `jobs.ts`, `lib/env.ts`, `flags.ts`, `routes.tsx`.
