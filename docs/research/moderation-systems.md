# Moderation systems: reports, queues, tombstones, appeals, roles, logs

Written 2026-12-04 by workstream moderation. Decision: `docs/adr/0013-safety-model.md` (decisions 2 and 4). Code: `workers/platform/src/safety/`, `workers/platform/src/routes/safety.ts`, `packages/shared/src/safety.ts`, `workers/platform/migrations/0010_safety.sql`. Brief: `docs/roadmap/briefs/moderation.md`.

## The problem

Safecrack is growing posts, chat, DMs and communities. People will post spam, scams and abuse. Some will also abuse the tools meant to stop that: false reports to silence someone, or a moderator removing posts out of spite. We need a design where:

- anyone can report something in one tap;
- moderators see the worst items first, once per item, not once per report;
- every action leaves a record that cannot be quietly edited;
- the person hit by an action is told why and can appeal;
- no one person can do harm without a trace;
- all of it runs on free limits.

Large platforms have been through this for 15 years. This note records what they do and which parts we copied.

## How it works inside (what big communities do)

### Reports and the queue

A **report** is one person saying "this item breaks the rules". A **queue** is the list of things moderators must look at.

- **Group by target, not by report.** Stack Exchange routes flags into queues by kind. Discord's AutoMod and Reddit's modqueue show one row per item. If 40 people report one spam post, a moderator should see one row marked "40 reports", not 40 rows. We do the same: `reports` has one row per report, `report_targets` has one row per reported thing, so a queue page is one indexed read.
- **Sort by weight, then age.** Not every report is worth the same (see "Reporter weight" below). Items with more total weight go first. Ties go to the oldest, so nothing waits forever.
- **Filter** (Reddit's AutoModerator `filter` action) means: hide the item from public view but keep it in the queue for a human. That is our "hold".

### Tombstones vs hard deletes

- A **hard delete** removes the row. Nothing is left to show, review or appeal.
- A **tombstone** keeps a stub ("removed by moderator, reason: spam") and drops or hides the body. Reddit shows `[removed]` in a thread and keeps the text visible to moderators. Discord deletes the message for everyone but keeps the action in the audit trail.
- Tombstones keep replies readable (a reply to a removed post still makes sense) and let an appeal restore the content.
- Keeping text forever is bad for privacy. So we tombstone first, then null the text after 30 days (ADR decision 6).

### Appeals and the second-reviewer rule

- Santa Clara Principles 2.0 say people should get notice of why they were actioned, and a "timely, accessible appeal reviewed by people not involved in the original decision".
- The EU Digital Services Act (DSA) Article 20 says the same for platforms in scope: complaints must be open for at least six months, handled in a timely way, and not decided only by automated tools. Staff must be "appropriately qualified".
- We copied the second-reviewer rule: one appeal per sanction, up to 500 characters, decided by a different moderator than the one who acted. `reversed` lifts the sanction and restores the content.

### Statements of reasons

- DSA Article 17 lists what a "statement of reasons" must say: what was done (removal, demotion, restriction), the facts, whether automated tools were used, the rule that was broken, and how to complain.
- Article 16 covers the report side ("notice and action"). A notice should point to the exact item, explain why, and the platform should confirm receipt and tell the reporter the outcome.
- Safecrack is a devnet game, not a regulated platform. We copy the shape because it is a good checklist. Every action gets a **reason code**, and the person sees the reason, the action, and how to appeal. We do not claim legal compliance.

### Moderator roles and scopes

- Discord and Reddit both split power into small named permissions (remove messages, time out, ban, manage roles) and give them to roles. A moderator of one subreddit or server has no power in another.
- We use a fixed list of eight permissions (`remove_content, warn, mute, ban, pin, edit_rules, manage_roles, view_reports`) and a **scope** on every action: `global`, or `community:<id>`, or `group:<id>`. A community moderator cannot touch another community. The role-to-permission table is tested.
- Discord's AutoMod can also "send alert to a channel only admins and moderators can see" and time out a member. Our version: the queue is only visible to people with `view_reports` in that scope.

### Mod logs

- Reddit keeps a **moderator log** of removals, approvals and bans, visible to the moderator team, with an optional reason per action. AutoModerator actions are logged like a human's (Reddit's AutoModerator docs: `action_reason` shows in the log). Discord has an audit log for the same purpose.
- The point is accountability: when someone asks "who removed my post and why?", there is an answer.
- Ours is **append-only**. We never edit a row. An undo (allowed within 10 minutes) or an appeal result adds a new row. The log is kept 1 year and is readable only by staff of that scope.

### Reporter reputation and brigading

- **Brigading** means many people reporting one target at once to push it down, often as an attack.
- **Stack Exchange** tracks flag weight per user. Flags that moderators mark "helpful" raise it. "Declined" flags lower it. The default is 100 and it shows on the profile. The exact formula is in a Meta Stack Exchange FAQ that I could not load (see limits).
- We use a simple version of the same idea. **Reporter weight** = (actioned + 1) / (actioned + dismissed + 1), never below 0.1. A new reporter is 1.0. Someone whose reports keep being dismissed fades toward 0.1. A reporter with 5 or more dismissed reports and under 1 in 4 actioned is flagged for admins.
- **Brigade guard:** 5 reports on one target in 10 minutes hides it (hold) and queues it. It does not delete or ban. A human decides. If the reports were false, those reporters' weights fall.
- Reports never ban anyone automatically.

### Moderator abuse controls

- Moderators cannot act on themselves, on an owner or admin of the scope, or on global staff (unless they are a global admin).
- A moderator who removes more than 20 things in 10 minutes is paused for an hour and admins are told. This stops a hijacked or angry moderator from wiping a community. It is the same idea as Discord asking for extra permission checks on mass actions.
- Every action needs a reason code. The second-reviewer rule applies to appeals. The mod log makes all of it visible to admins.

## Limits (numbers)

From ADR 0013, all in code or the migration:

| Rule | Number |
|---|---|
| Reports per wallet per day | 10 |
| Reports per target per reporter, ever | 3 |
| Open reports per reporter and target | 1 (a repeat returns the open one) |
| Cost of one report | 2 D1 writes |
| Brigade hold | 5 reports on one target in 10 minutes |
| Reporter weight floor | 0.1 |
| Reporter flagged for admins | 5+ dismissed and under 1 in 4 actioned |
| Mute lengths | 15 min, 1 h, 24 h, 7 d |
| Undo window | 10 minutes |
| Appeal | 1 per sanction, 500 characters |
| Moderator pause | over 20 removals in 10 minutes, paused 1 hour |
| Mod log kept | 1 year |
| Reports and snapshots kept | 180 days after closing |
| Removed text kept | 30 days |

Free-plan context: D1 allows 100,000 writes a day. At 2 writes a report, even 10,000 reports a day would use a fifth of that.

What I could not check:
- Reddit's mod log help page and Discord's audit log page returned HTTP 403 when fetched. What is written above about them comes from the Reddit AutoModerator documentation and Discord's AutoMod FAQ (both read), plus general knowledge. I did not confirm how long Reddit keeps its log.
- The Stack Exchange flag weight formula. The Stack Overflow help pages would not load. I only confirmed the idea (helpful and declined flags move a weight that defaults to 100) from a Stack Overflow blog post summary.

## Alternatives considered

- **One row per report in the queue.** Simple, but a viral post would bury moderators. Rejected.
- **Auto-remove after N reports.** Fast, but brigading would silence anyone. We hold, never delete, on report counts.
- **Hard delete with no snapshot.** Cheapest, but no appeals and no proof. Rejected.
- **Keep removed text forever.** Easy to audit, bad for privacy. Rejected for the 30-day limit.
- **One shared global moderator list.** Simple, but a community moderator would hold power everywhere. Rejected for scoped roles.
- **Reporter reputation with a hard ban for bad reporters.** Too harsh. We only lower weight and flag for a human.
- **Full DSA compliance.** Out of scope for a play-money devnet game. We borrow the structure only.

## How it fits Safecrack

- The ADR sets everything above in decisions 2 (roles and sanctions), 4 (reports) and 6 (retention): `docs/adr/0013-safety-model.md`.
- Sanctions, the mod log, reports and report targets are tables in `workers/platform/migrations/0010_safety.sql`.
- Other workstreams (posts, chat, communities) register an **adapter**. That is how a moderator action reaches their data, how a removed item is tombstoned, and how an appeal restores it. Without an adapter, moderators cannot act on that content.
- Thresholds and caps live in `packages/shared/src/safety.ts`, so tests and the app agree.

## Sources (read 2026-12-04)

- DSA Article 16, notice and action (text mirror, eu-digital-services-act.com): https://www.eu-digital-services-act.com/Digital_Services_Act_Article_16.html
- DSA Article 17, statement of reasons: https://www.eu-digital-services-act.com/Digital_Services_Act_Article_17.html
- DSA Article 20, internal complaint handling: https://www.eu-digital-services-act.com/Digital_Services_Act_Article_20.html
- The official EUR-Lex text (Regulation 2022/2065) returned an empty page when fetched, so I used the mirror above. Check the mirror against EUR-Lex before quoting it: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32022R2065
- Santa Clara Principles 2.0 (the page says the second version was developed in 2020 and 2021 and gives no exact date): https://santaclaraprinciples.org/
- Reddit, full AutoModerator documentation (`filter`, `action_reason`, what is logged): https://support.reddithelp.com/hc/en-us/articles/52866343172500-Full-automoderator-documentation
- Discord, AutoMod FAQ (mention spam, block, alert, timeout): https://support.discord.com/hc/en-us/articles/4421269296535-AutoMod-FAQ
- Stack Overflow blog, "A Bevy of New Badges" (flag weight, helpful and declined flags): https://stackoverflow.blog/2011/08/28/a-bevy-of-new-badges/
