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
- Moderation powers (remove, mute, ban) come from `permissionsFor(role)` in moderation, fed by `communityRole()`.

### 2. Privacy of private communities
- A private community's name, description, rules and join button are public (people must see what they agree to before asking to join). Stats, members, events, announcements and chat are for members only; everyone else gets "Not available".
- Private and archived communities never appear in discovery, search, trending or the follow-based suggestions.
- Members who turned off "appear in suggestions" are left out of the member list for everyone but the team.
- A hidden wallet never leaves the Worker. Lists return profile cards (`wallet: null` when hidden). The team acts on a member through an opaque `ref`: the wallet sealed with AES-GCM under a key derived from `NONCE_SECRET`, bound to the community id (`communities/refs.ts`). It can't be read or replayed in another community.

### 3. Discovery and leaderboard budget
- Counters (`member_count`, `pending_count`, `rsvp_count`) are exact without `COUNT(*)`: a guarded write, then `+ delta * changes()` in the same `db.batch`, so a double submit changes nothing.
- Community access is read in one LEFT JOIN and cached 10 s per isolate.
- Stats are computed by a cron pass every 15 minutes, 50 communities a page with a cursor, only for communities with recent activity. Trending is `(2*joins_7d + posts_7d) / (min(age_days,30)+2)^0.8`, needs at least 3 joins and 3 posts in 7 days, and the top 50 is stored as one JSON row, so a discovery read touches no stats rows. Other modes read an index-ordered top 100 or a capped `IN` query.
- Community leaderboards reuse the leaderboards engine. Feeder: at most 50 rebuilds a day, communities with 5 or more members, the 30 largest hourly and the rest daily, 2 per 5-minute tick, and only if a member had a newly settled ticket since the last rebuild.
- Notification fan-out (announcements, event reminders) goes through `notify()` in pages of 50 per minute inside a 10,000-a-day budget, one announcement notification per community per UTC day per member (dedupe key). The announcement is still pinned in chat when the budget runs out.
- The app feature is behind the PostHog flag `communities` (off by default); the Worker var `FEATURE_COMMUNITIES=off` turns the API into a 404.

## Consequences
- A busy day can delay notifications but never the posts themselves.
- Trending lags by up to 15 minutes; fine for discovery.
- Starter communities are owned by the system wallet and run by `ADMIN_WALLETS` (treated as admins there); a real owner can't be set for them without a migration.
