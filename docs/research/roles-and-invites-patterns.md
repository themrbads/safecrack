# Roles and invites for a small team feature

Written 2026-12-07 for the teams workstream (ADR 0033). General knowledge of how Discord, Slack, Clash of Clans and GitHub teams work; no new downloads.

## The problem

A team of up to 25 needs somebody who can say "no" and somebody who can help, without turning every join into a ticket for the captain. Invites must not leak who exists, who blocked whom, or who hides their wallet.

## Roles

| Product | Roles | Lesson |
|---|---|---|
| Clash of Clans clans | leader, co-leader, elder, member | Too many tiers; most clans use two. We keep three: captain, officer, member |
| Discord servers | owner plus custom roles | Custom roles are too heavy for a free Worker; a fixed matrix is testable as a table |
| GitHub teams | maintainer, member | The owner cannot leave without a successor: we copy this (the captain transfers or disbands first) |

Officers invite and remove plain members. Only the captain promotes, removes officers, edits, plays matches, transfers and disbands. Officers are capped at 3 so a compromised officer cannot take over a team.

## Invites

- **By handle.** The answer is identical whether the handle exists, is blocked, is a member, or was invited already, so the form cannot be used to probe players. Block lists and moderation sanctions are checked in the background.
- **By link.** A 16 character code, up to 25 uses, 7 days. A removed player cannot use a link to return; only a new invite to their own handle brings them back.
- **Caps.** 10 new invites a day per team, counted in the INSERT, stop invite spam without a per-wallet counter.
- **Races.** Claiming an invite use, the 25-member cap and the 3-teams-per-wallet cap are each one guarded SQL statement; a failed second step refunds the use.

## Churn and griefing

A 24 hour pause before a left player can be re-invited and after a declined match stops ping-pong. Disbanding frees the name and the members' slots so a team cannot be held hostage. Removed and blocked members lose chat and the member board at once (the scope policy is read on every message and cached 10 seconds).

## Sources

General product knowledge (Discord, Slack, GitHub, Clash of Clans), 2026-12-07.
