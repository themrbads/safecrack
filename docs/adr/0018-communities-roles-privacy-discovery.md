# 0018. Communities: roles and limits, private-community privacy, discovery and leaderboard budget

- Status: accepted (2026-12-04)
- Decides: roadmap Parts 5.3, 5.6, 5.7 and 10 (tracker rows F5.3.*, F5.6.*, F5.7.*, P10.*), and the community scope policy of wave3-contracts.md contract 5
- Deciders: communities workstream, under ADR 0001 (free tiers only) and ADR 0002 (D1 read model, chain owns money)
- Research: [community-systems-design.md](../research/community-systems-design.md), [community-discovery-ranking.md](../research/community-discovery-ranking.md)

## Context

Communities are off-chain social spaces. Nothing here moves money, so D1 is the source of truth. The free limits (10 ms CPU, 5M D1 reads and 100k writes a day, 10k Queue ops) rule out per-request counting, per-member fan-out in one request, and rebuilding boards on every event.

## Decision

### 1. Roles and limits
- Roles: `owner > admin > mod > member`. The matrix is `canDo(role, action)` and `canSetRole(actor, from, to)` in `packages/shared/src/communities.ts`, used by the Worker and the app.
- Nobody sets or removes `owner` directly. Ownership moves only by **transfer**: the owner offers, the target must be an active member and must accept within 7 days; the old owner becomes admin. An admin manages only mods and members and can never touch the owner.
- Starting a community needs: signed in for 24 h, one ticket played, at most 3 owned, 1 a day, at most 20 joined. Turnstile on the first one. Site admins (`ADMIN_WALLETS`) skip the limits.
- Names and slugs: reserved words, a protected-word list, and a look-alike key (`skeleton()` stored as a unique `slug_key`) so `s0l` can't sit beside `sol`.
- Caps: 5,000 members, 200 pending requests, 20 invites per admin per day, 10 events a day, 5 announcements a day.
- Asking to join a request-mode community needs a ticket or a 24 h old wallet, no site-wide sanction, and at most 5 pending requests per wallet across communities. An invite only works while the admin who made it is still on the team. A transfer is refused for archived or removed communities, and the recipient's 3-owned limit (removed ones included) is checked when it is offered and again when accepted.
- Taking a community down is moderation's: its adapter sets `archived_at` plus `removed_at` and `removed_by`. The owner's own archive can be undone by the owner only while they have room under the 3-owned limit, and never when `removed_at` is set. Undoing a takedown puts back the owner's own archive if there was one (`takedown_archived`). Removed communities still count as owned.
- The 3-owned and 1-a-day limits are part of the INSERT, so two requests at once can't both pass.
- Moderation powers (remove, mute, ban) come from `permissionsFor(role)` in moderation, fed by `communityRole()`.

### 2. Privacy of private communities
- Outsiders of a private community get its card only: name, description, tags, image and the join button. No rules, member count or chat room id. Joining with a valid invite answers 409 with the rules and their version, so the player still reads and accepts them before getting in. Stats, members, events, announcements and chat are for members only; everyone else gets "Not available".
- Private and archived communities never appear in discovery, search, trending or the follow-based suggestions.
- Members who turned off "appear in suggestions" are left out of the member list for everyone but the team, and are not counted in "players you follow are here".
- Every refusal on `POST /roles` is the same 403, after the caller is checked to be allowed to set roles at all, so nobody can probe membership or roles. Bulk request decisions answer with a count, never wallets, and mod-log target ids that are wallets are replaced by refs.
- A hidden wallet never leaves the Worker. Lists return profile cards (`wallet: null` when hidden). The team acts on a member through an opaque `ref`: the wallet sealed with AES-GCM under a key derived from `NONCE_SECRET`, bound to the community id (`communities/refs.ts`). It can't be read or replayed in another community.

### 3. Discovery and leaderboard budget
- Counters (`member_count`, `pending_count`, `rsvp_count`) are exact without `COUNT(*)`: a guarded write, then `+ delta * changes()` in the same `db.batch`, so a double submit changes nothing.
- Community access is read in one LEFT JOIN and cached 10 s per isolate.
- Stats are computed by a cron pass every 15 minutes, 50 communities a page with a cursor, only for communities with recent activity. Trending is `(2*joins_7d + posts_7d) / (min(age_days,30)+2)^0.8`, needs at least 3 joins and 3 posts in 7 days, and the top 50 is stored as one JSON row, so a discovery read touches no stats rows. Other modes read an index-ordered top 100 or a capped `IN` query. Member handle search is an indexed prefix range on `profiles.handle_key` (2 letters minimum, 20 results, 20 searches a minute per wallet). Community search is a prefix range on `slug_key` (the look-alike key) and a tag filter only looks at the 200 largest live communities. The stats pass pages by a keyset cursor on `(last_active_at, rowid)`.
- A community's board (`community:<id>`) is read through the community's own rule: public and live ones are open, private and archived ones are for members and the team, everyone else gets the same 404 as for an unknown community (private boards are `no-store`). Going private, archived or removed deletes the board rows.
- Community leaderboards reuse the leaderboards engine. Feeder: at most 50 rebuilds a day, communities with 5 or more members, the 30 largest hourly and the rest daily, 2 per 5-minute tick, and only if a member had a newly settled ticket since the last rebuild. Public communities only, and nothing is read until the engine is wired in (`boardEngine.available`).
- Notification fan-out (announcements, event reminders) goes through `notify()`. Each call costs 3 to 4 subrequests and a cron tick has 50, so a tick sends at most 2 between reminders and announcements (the communities job runs last in `jobs.ts`, after the indexer and the other jobs have used their share of the 50), reads the budget once, writes its cursor after every page, stops on a failed send without moving the cursor past it, and skips the stats and feeder passes when it sent any. Archived and removed communities are skipped. A daily budget of 2,000 notifications covers it. One announcement notification per community per UTC day per member (dedupe key); reminders go only to RSVPs who are still active members (leaving or a ban drops the RSVP). The announcement is still pinned in chat when the budget runs out. A very big event is reminded over many minutes, not at once.
- The app feature is behind the PostHog flag `communities` (off by default); the Worker var `FEATURE_COMMUNITIES` must be `"on"` (it is `off` in the base config and `on` in staging) or the API answers 404 and the cron job returns at once.

## Consequences
- A busy day can delay notifications but never the posts themselves.
- Trending lags by up to 15 minutes; fine for discovery.
- Starter communities are owned by the system wallet and run by `ADMIN_WALLETS` (treated as admins there); a real owner can't be set for them without a migration.

## Dec 5 release review

Team actions accept a wallet address only when the member's public profile card exposes it. A hidden member can still be selected with an opaque reference scoped to that community. This rule also applies when an event returns a host card or when the owner later views a transfer offer. Selecting an event host uses the same member input as other team actions.

RSVP writes check active membership inside the database batch so a kick, leave or archive can revoke access before the write. Community leaderboard responses use current access and skip public and in-process response caches. Reminder and announcement jobs share two attempts per tick. A failed delivery spends an attempt and leaves its cursor on the last processed member.

The staging switch stays off until this change is reviewed and verified on staging.
