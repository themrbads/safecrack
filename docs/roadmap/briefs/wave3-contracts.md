# Wave 3 shared contracts (read with your brief)

Six sessions build on each other's code. To keep them from blocking, each contract below is **landed first by one workstream in a small PR (one or two files, no UI)**, within the first hour of that session. The others code against the signatures here, using a local stub with the same signature until the real PR merges, then delete the stub. Change a signature only by editing this file in the same PR and saying so in the PR text. Additive changes only after merge.

| # | Contract | Lands first | Used by |
|---|---|---|---|
| 1 | `safety` (block check, sanctions, scope policies, content adapters, content check) | `moderation` | all other five |
| 2 | `notify()` and the kind list | `notifications` | all other five |
| 3 | `social/graph.ts` (follow, friend, privacy reads) and `recordActivity()` | `social-graph` | chat, discussions, communities, notifications |
| 4 | `chat/rooms.ts` (`roomIdFor`, `ensureRoom`, `postSystemMessage`) | `chat` | communities, later tournaments and teams |
| 5 | Community role and scope reads (`communityPolicy`) | `communities` | discussions, chat, moderation (through contract 1's registry) |
| 6 | Profile cards (`getProfileCard(s)`, `ProfileCard`) | `profiles-stats` (Wave 2, landed ahead of its stats work) | all six |

All code lives under `workers/platform/src/<dir>/` with shared types and zod schemas in `packages/shared/src/<file>.ts`.

## 1. Safety (moderation owns `src/safety/`, `packages/shared/src/safety.ts`)
Landed by moderation's contract PR. Import functions from `workers/platform/src/safety` and types from `@safecrack/shared/safety`. Every function takes `env` first (adapters and policies need D1). Changes from the first sketch: a `guidelines` refusal reason, `env` on adapter and policy methods, a `permission` argument on `canModerate`, and the new `roleOf`, `hold`, `prune`, `reportHeld`, `registerBlockHook`, `assertAllowed` and `acceptGuidelines`.
```ts
type ScopeRef = { kind: "public" | "community" | "group" | "tournament" | "dm"; id?: string };
type Verdict = { ok: true } | { ok: false; reason: "blocked" | "sanctioned" | "privacy" | "rate" | "held" | "guidelines" };

canInteract(env, actor, target, action: "follow"|"dm"|"reply"|"mention"|"react"|"invite"): Promise<Verdict>  // blocks + site-wide mute/ban; for "dm" also getPrivacy(target).dm (nobody / followers)
blockedSet(env, wallet): Promise<Set<string>>        // both directions, isolate-cached 30 s
canPostIn(env, actor, scope: ScopeRef, kind: "post"|"reply"|"message"): Promise<Verdict>   // call once per write; checkContent refunds the new-account count on "block"
  // order: mute/ban (global or this scope) → guidelines accepted → scope policy canPost → new accounts 3 posts+replies a day
checkContent(env, { wallet, scope, kind: "post"|"reply"|"message"|"community"|"profile", text, links? })
  : Promise<{ verdict: "allow"|"hold"|"block"; labels: string[]; score: number }>
reportHeld(env, { kind, id, scope, author, text, labels }): Promise<void>   // call after storing a "hold"; queues it once
assertAllowed(verdict): void   // throws the shared error: blocked/privacy → 404 "Not available", rate → 429, others → 403 {reason}
acceptGuidelines(env, wallet): Promise<void>   // the app calls POST /api/v1/safety/guidelines; tests may call this directly

registerScopePolicy(kind: ScopeKind, {
  canRead(env, wallet: string|null, scopeId?): Promise<boolean>,
  canPost(env, wallet, scopeId?, kind: PostKind): Promise<Verdict>,   // scope rules only; sanctions/guidelines are checked before
  canModerate(env, wallet, scopeId?, permission: Permission): Promise<boolean>,   // use permissionsFor(role)
  roleOf(env, wallet, scopeId?): Promise<"owner"|"admin"|"mod"|"member"|null>,   // REQUIRED: moderation refuses actions on owners/admins and fails closed (no scope staff action) without it
  canReport?(env, reporter, scopeId?, targetId): Promise<boolean>,   // optional: createReport uses it instead of canRead. A DM policy implements it as "reporter is a participant of this message's room" (canRead has one shared scope and no room id). false answers 404
})   // one per scope kind, at module load. Unregistered dm/group/community: closed (nobody reads or posts). public/tournament: open
registerContentAdapter(kind: "post"|"message"|"community"|"profile", {
  describe(env, id): Promise<{ author, scope, text, createdAt, url?, removed?, held? } | null>,
  remove(env, id, reason): Promise<void>,   // tombstone, idempotent
  restore(env, id): Promise<void>,          // undo remove or hold, idempotent
  hold?(env, id): Promise<void>,            // hide from all but the author (report brigading)
  prune?(env, cutoffs: { removed, held, deleted }, limit): Promise<number>,   // retention job, unix-second cutoffs
})
registerBlockHook((env, blocker, blocked) => Promise<void>)   // runs on every block call (must be idempotent): social-graph severs follows, chat closes DM requests
```
A blocked pair never learns who blocked whom: every refusal to the client reads "not available". Moderation also owns the `blocks` table and `POST/DELETE /api/v1/blocks/:wallet`, `GET /api/v1/blocks`.

## 2. Notifications (notifications owns `src/notifications/`, `packages/shared/src/notifications.ts`)
```ts
notify(env, { kind: NotifyKind, to: string, actor?: string, ref?: { type: string; id: string }, dedupeKey: string, groupKey?: string, data?: Record<string, unknown> }): Promise<void>
```
Never throws, safe to call twice with the same `dedupeKey`, skips self-notifications, checks `canInteract` (blocks), preferences and a per-recipient daily cap, then writes the inbox row and queues channels. Call it inside `ctx.waitUntil`. The full `NotifyKind` list for every tracker row (including kinds for Wave 4: tournament invite, challenge invite, tournament announcement) is in the first PR so nobody edits the same file twice.

## 3. Social graph (social-graph owns `src/social/graph.ts`)
```ts
isFollowing(env, a, b): Promise<boolean>;  areFriends(env, a, b): Promise<boolean>   // friend = follow each other
getPrivacy(env, wallet): Promise<{ dm: "everyone"|"requests"|"followers"|"nobody"; approveFollowers: boolean; showFollowers: boolean; showActivity: boolean }>
recordActivity(env, { actor, kind, ref, payload, dedupeKey }): Promise<void>   // one row in `activities`, feed-worthy kinds only
```
Landed in `src/social/graph.ts` with these additive helpers (no signature above changed): `getPrivacy` also returns `showFollowing` and `appearInSuggestions`; `recordActivity` takes an optional `occurredAt` (unix seconds) and never throws; `followingIds(env, wallet)` (accepted follows, newest first, max 1,000, cached 60 s; for "following" tabs in discussions and communities); `severFollows(env, a, b)` (removes follows and requests both ways and fixes counts; moderation calls it on block); `mutedSet(env, wallet, scope?)` (`"all"` mutes cover replies and notifications, `"feed"` returns every mute); `bellFollowerIds(env, wallet, limit?)` (for notifications' followed-activity pushes); `getPrivacyMany(env, wallets)`. Shared types and `ACTIVITY_KINDS` are in `packages/shared/src/social.ts`. Every helper works with `FEATURE_SOCIAL_GRAPH` off.

## 4. Chat (chat owns `src/chat/rooms.ts`)
```ts
roomIdFor(kind: "global"|"vault"|"asset"|"tournament"|"community"|"group"|"dm", ref?: string): string
ensureRoom(env, { kind, ref, title?, readOnly? }): Promise<string>
postSystemMessage(env, roomId, text, opts?: { pinned?: boolean }): Promise<void>   // announcements; sender is "system"
```

## 5. Community policy (communities owns `src/communities/policy.ts`)
Registers the `community` scope policy with contract 1 at load, and exports `communityRole(env, communityId, wallet): Promise<"owner"|"admin"|"mod"|"member"|null>` and `memberIds(env, communityId, limit)`.
Also exported (additive): `communityIdsOf(env, wallets /* ≤100 */): Promise<Map<wallet, communityId[]>>` (public, live communities only, for follow-based feeds) and `communityAccess(env, communityId, wallet | null)` (visibility, archived, membership status and role in one cached read). Community ids match `/^[a-z0-9_-]{1,64}$/`; the scope key is `community:<id>`. Types, roles, limits and the role matrix for running a community (`canDo`, `canSetRole`) are in `packages/shared/src/communities.ts`.

## 6. Profile cards (profiles-stats owns `src/profiles/cards.ts`, `packages/shared/src/handles.ts`)
```ts
interface ProfileCard {
  wallet: string | null;      // null when the owner hid it and the viewer isn't them
  handle: string | null;
  displayName: string | null;
  avatar: string;             // preset id "ring-0".."ring-11"
  walletHidden: boolean;
  private: boolean;           // profile page is private: don't link to it
  hideFromBoards: boolean;    // leaderboards and "top members" lists skip it
  href: string | null;        // "/u/<handle>", "/u/<wallet>" (no handle, wallet public), or null (private, or hidden with no handle)
}
getProfileCard(env, wallet, viewer?): Promise<ProfileCard>
getProfileCards(env, wallets, viewer?): Promise<Map<string, ProfileCard>>   // one D1 round trip per 90 wallets
cardName(card): string                                                      // display name, @handle, short wallet, or "Hidden player"
PRIVACY_LAG_MS = 5000                                                       // max time another isolate serves an old privacy setting
GET /api/v1/profiles/cards?wallets=a,b   (up to 50)   -> { cards: Record<wallet, ProfileCard> }
GET /api/v1/profiles/:handle, /api/v1/profiles/by-wallet/:wallet, GET/PUT /api/v1/profiles/me
```
- **Never serialise the Map keys** of `getProfileCards`. They are the wallets you passed in, for server-side joins. A response that carries the author's wallet next to their card undoes a hidden wallet. Send the card alone.
- A private profile still shows its handle, display name and avatar where the person posted. Only its page and stats are hidden (`private: true`, `href: null`).
- Privacy changes reach every isolate within `PRIVACY_LAG_MS` (5 s isolate cache; the editing isolate forgets at once).
- `GET /profiles/cards` fetched by address comes back blank (no handle) for a hidden wallet, so the address and the handle are never tied together.
- The app draws avatars from the id with `Avatar` in `app/src/features/profiles/` (lands with the profile pages; until then show `cardName`).

## Rules that apply to everyone
- Every write path calls `canPostIn` or `canInteract` first. Every list path that shows other people's content removes `blockedSet` members.
- Every user-reported or held thing goes through moderation's `reports` and adapters. Nobody builds a second report button: the app component `ReportButton` lives in `app/src/features/safety/` (moderation) and is imported.
- Wallets are shown through the profile card helper from `profiles-stats` (handle, display name, avatar, visibility). If it lacks a bulk lookup, add `getProfileCards(env, wallets)` there as a tiny PR and say so. Never show a wallet whose owner hid it.
- Money and results come from the chain. Nothing in Wave 3 decides who is paid.
- Wave 3 uses the shared admin list `ADMIN_WALLETS` (Worker var, already planned by leaderboards) only for global moderators. Community powers come from community roles.
