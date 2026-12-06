# Roles and invites for small teams

Written 2026-12-06 by workstream teams. Code: `packages/shared/src/teams.ts` (`canDo`, `canSetRole`, limits), `workers/platform/src/teams/invites.ts`, `members.ts`. Decisions: ADR "team limits", ADR "team scope kind". Builds on `docs/research/community-systems-design.md` (read that first for Discord, Reddit, Farcaster, Telegram).

## The problem

A team is a small room (3 to 25 people) with one leader. The questions are the same as a community but the answers can be simpler, because there are no moderators, no join requests and no public chat. Three things must stay safe:

1. Leadership never lapses (a team with no captain is a team nobody can fix).
2. Invites cannot be used to harass or to stuff a roster.
3. Someone removed from a team loses access at once, including to team chat.

## Patterns worth copying

- **One owner, ranked ladder (Discord, Clash of Clans).** Clan leader, co-leader, elder, member: each rank may act only on ranks below it. We use captain, officer, member. Officers may invite and remove members; only the captain touches officers.
- **Ownership moves only by transfer (Telegram, our communities).** The captain cannot just leave. They transfer to an active member (who becomes captain, the old captain becomes an officer) or disband. This is one conditional UPDATE so two requests cannot make two captains.
- **An invite is a row with an expiry and a use count (Farcaster, Telegram links).** A handle invite is a row for one wallet; a link invite has a code, up to 25 uses and 7 days. The roster cap counts pending handle invites too, so a captain cannot invite 200 people and fill the team in one wave.
- **Invites check the target's wishes (Discord DMs, our safety contract).** `canInteract(env, actor, target, "invite")` runs first. A blocked pair gets the same "not available" as an unknown team, so nobody learns who blocked whom.

## The role matrix (decision in the ADR)

| Action | Captain | Officer | Member |
|---|---|---|---|
| Read roster and team chat | yes | yes | yes |
| Post in team chat | yes | yes | yes |
| Invite by handle or link | yes | yes | no |
| Remove a member | yes | yes | no |
| Remove an officer | yes | no | no |
| Promote to officer / demote | yes | no | no |
| Edit name, tag, colour, emblem, bio | yes | no | no |
| Propose or answer a match | yes | no | no |
| Transfer captaincy | yes | no | no |
| Disband | yes | no | no |
| Leave | no (transfer first) | yes | yes |

`canDo(role, action)` is the table and `canSetRole(actor, targetRole, newRole)` the ladder rule. A table-driven test in `packages/shared/src/teams.test.ts` checks every cell, so a future edit shows up as a failing test.

## Invite lifecycle

```
handle invite:  captain/officer -> canInteract(invite) -> row (team, wallet, expires 7 d) -> team_invite notify
                 target opens /team/<slug> -> Accept: guarded UPDATE (still pending, not expired, roster < 25,
                 target under the 3-joined cap, not blocked) -> membership row active -> system message in team chat
link invite:    code (random 16 chars) -> same checks on use -> uses+1 guarded in the same batch
```

Rules in one place so they are tested as a table: expired invite, revoked invite, full team, target already in 3 teams, target blocked by the inviter or an officer, double accept (second does nothing).

## Churn and abuse

- **Rapid join and leave:** a wallet that left cannot be invited again by the same team for 24 h; a member who left in under a day does not count toward "10 rounds together" badges.
- **Invite spam:** 10 invites a day per team; the same wallet cannot be invited again while an invite is pending; notification dedupe key per team and wallet.
- **Removal:** the roster row becomes `removed`. The team scope policy reads the roster on every chat read and write (10 s isolate cache, dropped on write in the same isolate), so removal blocks chat within 10 s on any isolate and at once on the editing one.
- **Impersonation of other people in names, tags and bios:** `checkContent({kind: "profile"})` on create and edit. `hold` leaves the team `held` (private and not on boards) until moderators clear it.

## Free-tier cost

A roster of 25 is one indexed read (`team_members` by team). The scope policy is one read per chat message, cached 10 s per isolate. Invites are one write plus one `notify` (3 to 4 subrequests), which is why invites run inside `ctx.waitUntil` and the daily cap protects the 50-subrequest budget.

## Sources (accessed 2026-12-06)
- `docs/research/community-systems-design.md` (this repo) for the role and invite comparisons.
- Clash of Clans clan ranks (Leader, Co-leader, Elder, Member) and Telegram ownership transfer as public examples of a ladder and a guarded transfer.
