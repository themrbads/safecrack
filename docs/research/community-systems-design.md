# Community systems: roles, membership, abuse

Written 2026-12-04 by workstream communities. Code: `packages/shared/src/communities.ts`, `workers/platform/src/communities/policy.ts`. Decisions go in the ADRs "communities roles and limits" and "private community privacy". Curriculum rows L13.9.14 and L13.9.23 to 27.

## The problem

Safecrack players want places to belong to: a SOL group, a Beginners group, a friend circle. Places need an owner, helpers, rules and a way to keep trolls out. They also invite abuse: someone grabs the name "safecrack", a private group gets flooded with join requests, an invite link gets passed around until a banned person is back in. We need a small design that holds up on the free Cloudflare tier and that agents can test as a table.

## How the big products do it

### Discord: roles with a rank, permissions as bits

- A server has one owner and a list of roles. Each role has a position (rank). `@everyone` is position 0.
- A permission is one bit in a big number (`1 << n`). A role's permissions are all its bits OR-ed together. Checking is a bitwise AND. Examples: `KICK_MEMBERS` is bit 1, `BAN_MEMBERS` bit 2, `ADMINISTRATOR` bit 3, `MANAGE_ROLES` bit 28.
- Hierarchy: you can only change roles and members that sit below your highest role, and you can only hand out permissions you hold yourself. Kick and ban work only on members whose top role is below yours.
- The owner has every permission, and `ADMINISTRATOR` skips all channel overrides.
- Lesson for us: rank decides who can act on whom. A permission alone is not enough. We use four fixed ranks, not custom roles, so we don't need bitflags in the database. A list per role is easier to read and test.

### Reddit: community types and a moderator list

- Community types are public, restricted (anyone reads, only approved people post) and private (invite only). Since September 2024 moderators must ask Reddit to switch between public and private. It is approved at once if the community is under 30 days old or under 5,000 members. Otherwise an admin answers within 24 hours. This stops a big community going dark in a protest or a mod takeover.
- Moderators are an ordered list. A mod with "Everything" can add mods and change permissions of mods below them in the list. Other permissions are split by job: Config (settings), Posts (content queues), Flair, Mail, Wiki, Chat config.
- Any moderator can see the mod log, even with no permissions. The log is a public accountability tool for mods.
- Lesson: order matters (you can only manage people below you), and a visible mod log keeps mods honest. We copy the mod log tab (`mod_log` is owned by `moderation`).

### Farcaster channels: owner, 10 mods, members

- Each channel has an owner, up to 10 moderators and members. The owner can't be banned. The owner and mods add or remove members, ban, pin and hide casts.
- Membership mode is open (self-join is valid) or approval (self-join is rejected, someone must invite). Channels stay readable by anyone. Members are the people allowed to post.
- Invites are records with a target role (member or moderator). Active mods plus pending mod invites can't exceed 10.
- Lesson: an invite is a row with a target role, and the mod cap counts pending invites too. Otherwise a cap can be dodged by sending many invites.

### Telegram, briefly

- Basic groups cap at 200 members. Supergroups go up to 200,000. Channels are broadcast only.
- Private invite links can require each person to be approved (a join request). Admin rights are granular.
- Ownership transfer needs the owner's two-factor password. If an owner leaves, a successor is picked, after 7 days for supergroups and channels.
- Lesson: a join request on a link is a normal feature. Ownership is a sensitive action that needs extra proof.

## Membership models

| Model | Who can join | Use |
|---|---|---|
| Open | Anyone, at once | SOL, BTC, Beginners |
| Request to join | Anyone asks, an admin accepts or declines | Competitive groups |
| Invite only | Someone with a link, code or direct invite | Friend circles, private groups |

Invite links add four dials: a maximum number of uses, an expiry time, who made it, and revoke. A link is a bearer secret (anyone holding it can use it), so it must be checked on every use against the member's status, not just trusted.

Ownership transfer is a two-step handshake. The owner names a target, the target accepts, and only then do both rows change in one batch. If the target never answers, nothing changes. This avoids "gifting" a community to someone who doesn't want it or to a throwaway account.

## Abuse patterns and the answer to each

| Abuse | What it looks like | Our answer |
|---|---|---|
| Squatting | Someone makes 50 communities to hold good names | Creator needs 24 h signed-in age and 1 indexed ticket, Turnstile once, 1 created per day, 3 owned at most |
| Look-alike names | "Safecrаck" with a Cyrillic "а", "safecr4ck", "rnoderator" | Fold names to a skeleton before the unique check. Block protected words for non-admins |
| Invite farming | Many accounts join through one link to inflate counts | 20 invites a day per admin, max uses, expiry, joins counted only for accounts past the age rule in discovery |
| Brigading a private group | Waves of join requests to flood or spy | Request queue cap 200, per-wallet rate limit, ban list that also blocks codes |
| Ban evasion by code | Banned person reuses a link | Code use checks status. A `banned` row refuses the code. Ban revokes that person's invites |
| Owner goes rogue or is banned globally | Community held hostage | Admin list can take it over by script |

### Look-alike names, how the check works

Unicode UTS #39 defines a "skeleton": decompose accents, drop invisible characters, replace each character by its prototype (Cyrillic "а" becomes Latin "a"), then normalise again. Two names whose skeletons match are "confusable". The standard warns that this flags real names too, so it is a signal. We use it as a hard block only for the unique check, because blocking a duplicate is cheap and safe.

Our own folding, on top of skeletons, handles Latin tricks the table doesn't treat as confusable: `0 to o`, `1 and i to l`, `rn to m`, `vv to w`, `5 and $ to s`, accents stripped, then lowercase. Both name and slug are folded, and the folded form is stored in a unique column. So "Safecrack" and "5afecrack" collide.

Protected words (`safecrack`, `official`, `admin`, `moderator`, `staff`, `support`, `team`) are checked on the folded form. Only wallets in `ADMIN_WALLETS` may use them. The starter communities are made by the system wallet.

## Limits and costs

- D1 free: 5M rows read and 100k rows written a day. A join is 3 writes (member row, count, optional activity), so 1,000 joins a day is about 3,000 writes.
- D1 free: 50 queries per Worker request. `db.batch()` counts as one query, which is why the member row and the count change go in one batch.
- Every extra index adds one written row per insert. Keep indexes to the ones a query needs (`community_id,status`, `wallet,status`).
- Free Durable Object requests are capped at 100k a day, so rate limits for join and invite reuse the existing `RateLimiter` and not a new object per community.

## Alternatives we did not take

- **Custom roles with bitflags (Discord style).** Powerful, but a Safecrack community has four jobs. Fixed roles are simpler to test and explain.
- **Everyone is equal, votes decide.** Fails against brigading and doesn't give a clear owner for moderation reports.
- **Delete private communities from the database for outsiders.** Hiding in queries is enough and keeps the rebuild-from-chain rule simple.
- **Wallet-only ownership with no transfer.** A lost wallet would orphan a community. Transfer with accept solves it.

## How it fits Safecrack

- **Roles:** `owner | admin | mod | member`. One owner. Transfer needs the target's accept. Admins set and remove mods. Admins can't demote or ban the owner. Mods act on content only.
- **Status:** `active | pending | invited | banned | left`. `pending` is a join request waiting. `invited` is a direct invite waiting for the player. `left` keeps history so rejoin is one update.
- **Join modes:** `open | request | invite`.
- **Caps:** 5,000 members per community. 20 joined per wallet. 3 owned. 1 created per day. Creator needs 24 h signed-in age, 1 indexed ticket, and Turnstile. Request queue cap 200. Invites 20 a day per admin. Banned users can't rejoin by code.
- **Privacy:** private communities are hidden from search, trending, share cards and notification text for outsiders. Members and role checks go through the `community` scope policy (public read for all, private read for members only).
- **Moderation powers:** remove post, warn, mute, ban come from `permissionsFor(role)` in the shared safety contract. Communities call `moderation` with scope `community:<id>`. Community owners can't read DMs or global reports.
- **Counts:** member counts live on the community row and change in the same `db.batch` as the membership row. A test compares the count to a recount of `community_members`.
- **Idempotent joins:** joining twice or leaving twice changes nothing the second time, so retries are safe.
- **Source of truth:** communities are off-chain app data in D1 and hold no money. Nothing here decides who gets paid.

## Sources (accessed 2026-12-04)

- Discord, Permissions and role hierarchy: https://docs.discord.com/developers/topics/permissions
- Reddit Help, User management, moderators and permissions: https://support.reddithelp.com/hc/en-us/articles/15484498369428-User-Management-moderators-and-permissions
- Reddit Mods, Moderators and Permissions: https://mods.reddithelp.com/hc/en-us/articles/360002988131-Moderators-and-Permissions
- TechCrunch, Reddit communities will require permission to go private (2024-09-30): https://techcrunch.com/2024/09/30/reddit-communities-will-require-permission-while-going-private-or-swithcing-to-nsfw
- Farcaster docs, channel members and invites API (search summary only; the FIP text was not opened): https://docs.farcaster.xyz/reference/farcaster/api
- Farcaster Channels announcement: https://farcasterhq.notion.site/Channels-10a6a6c0c101809f99c7d9add462f699
- Telegram API, Channels, supergroups and groups: https://core.telegram.org/api/channel
- Unicode UTS #39, Security Mechanisms (skeletons, confusables): https://www.unicode.org/reports/tr39/
- Cloudflare D1 pricing and limits: https://developers.cloudflare.com/d1/platform/pricing/ and https://developers.cloudflare.com/d1/platform/limits/
