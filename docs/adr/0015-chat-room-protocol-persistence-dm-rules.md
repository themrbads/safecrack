# 0015. Chat: one ChatRoom Durable Object per room, one row write per message, message requests for DMs

- Status: accepted (2026-12-04)
- Decides: roadmap Part 5.2 (tracker rows F5.2.01–30) and P09.05; covers three decisions: the ChatRoom protocol, the persistence and cost model, and the DM request rules
- Deciders: chat workstream, under ADR 0001 (free tiers only) and ADR 0005 (VaultRoom patterns)
- Research: [chat-on-durable-objects.md](../research/chat-on-durable-objects.md), [message-delivery-ordering-unread.md](../research/message-delivery-ordering-unread.md), [dm-requests-and-harassment.md](../research/dm-requests-and-harassment.md)

## Context

Safecrack needs live chat: public rooms (global, per vault round, per asset, tournaments, communities), DMs with a request step, and small private groups. It has to stay on the free plan. The binding limit is not requests or CPU, it is **100,000 SQLite rows written per day across all Durable Objects** (Workers Free, checked 2026-12-04). A naive design (one write per message, plus an index, plus a delivery receipt, plus a read marker per reader) burns that in a few thousand messages.

## Decision 1: protocol

1. **One class, one object per room.** `ChatRoom`, named by room id (`roomIdFor`): `global`, `vault:<roundAddress>`, `asset:SOL`, `tournament:<id>`, `community:<id>`, `group:<id>`, `dm:<24 hex>`. A DM id is random and names nobody; the pair lives in D1 (`chat_dm_pairs`, migration 0023) and only the server reads it. Hibernating WebSockets, wallet and counters in `serializeAttachment`, ping/pong by `setWebSocketAutoResponse`.
2. **The Worker route decides, the object trusts.** `GET /api/v1/chat/rooms/:roomId/ws` checks Origin (own origin, localhost, `REALTIME_ORIGINS`), 30 connects per IP per minute, the optional session cookie, the room row and `canRead` (membership, community policy, block). It then forwards with `x-chat-*` headers (wallet, write rights, status, read-only, staff, receipts); every client-supplied `x-chat-*` header is dropped first. The object is not publicly addressable.
3. **Frames** (zod, `packages/shared/src/chat.ts`). Client: `send {cid, text, reply_to?}`, `typing`, `read {upto}`, `resume {since_seq}`, `ping`. Server: `hello`, `snapshot`, `msg`, `del`, `held`, `typing`, `read`, `presence`, `state`, `error {code, cid?, retry_ms?}` (codes include `daily_limit`), `pong`. `msg` frames carry `from` (the wallet if the author shows it, else a `~alias` that differs in every room) and an `author` card (handle, name, avatar, link), never a hidden wallet. Frames over 4,096 bytes close the socket with 1009.
4. **Ordering and replay.** `seq` starts at 1 per room, goes up by exactly 1, and is never reused. A client sends `resume {since_seq}` on every (re)connect: the room replies `hello`, then the missed messages in order, or a `snapshot` of the last 50 when the gap is over 200 or the room no longer holds the gap. Removals made while the client was away are replayed as `del` (the room logs the last 50), so a removed message doesn't linger on a returning client. A client that sees a hole sends `resume` again.
5. **Idempotent sends.** `cid` (client-made id) is deduped against the room's last 50 messages, against held messages and against a send still being checked; a retry gets the original `msg` (or `held`) back, not a second copy. A client keeps one pending send, retries it on `storage`, `slow` or `rate` errors (using `retry_ms`), and drops it on any other error.
6. **Held messages stay outside the sequence.** When `checkContent` says `hold`, the text is stored in a separate `held` table (ids `room#h<n>`), shown only to its author as a `held` frame, and reported to moderation. The newest 200 are kept per room. Nothing is broadcast, and no `seq` is spent, so other clients never see a gap.
7. **Limits per wallet.** 5 sends per 10 s, 3 s slow mode in `global`, 30 typing frames a minute, 2 sockets per wallet per room, 300 sockets per room (a broadcast must fit the 10 ms CPU budget), and a **daily cap per wallet and room** (300 posts in DMs and groups, 600 in public rooms) kept in the object's storage so a reconnect can't reset it. Every limit hit is a strike; 3 strikes in 5 minutes close the sockets (4008) and start a 60 s cooldown stored in the object. Silent sockets are closed after 90 s by the alarm.
8. **Typing** is memory only, sent at most every 3 s by the client, expires after 5 s. **Read receipts** exist in DMs and in groups of up to 20 members, each player can turn theirs off (`chat_settings`), and the room sends at most one `read` frame per 5 s.
9. **Vault rooms are per round, not per pool.** Rounds of one pool overlap (a new one opens every 15 minutes while the last waits for settlement), so the room id is `vault:<roundAddress>`. A job (`chat-vault-rooms` in `jobs.ts`) reads the indexer's `rounds` table once a minute for live pools (`isLivePool`) and moves each room: open before lock; read-only (`locked`) from `lock_ts`; open again for 10 minutes after settlement or void, so players can react (F5.2.08); then cleared and closed (F5.2.09). It calls a room object only when something changes, and at most 8 rooms per tick (the rest wait for the next minute).
10. **Blocking.** In public rooms the server can't filter a broadcast per viewer, so clients hide authors they blocked (`GET /blocks`, plus a local list of aliases for authors who hide their wallet). In DMs and groups each socket carries its reader's block list and the room filters live messages and history per reader. A block can be made *by message* (`POST /rooms/:id/messages/:seq/block`), so a hidden author is blocked without anyone learning their wallet; moderation's block hook also reaches groups both people are in.
11. **Wallets never leave the server.** Profiles' `wallet_visibility: hidden` is honoured everywhere chat speaks: frames, history, room summaries, the request inbox, group members (a per-group HMAC key names a member in manage calls), system lines, invite answers. Cards come from `getProfileCards` as the viewer may see them; responses are arrays, never maps keyed by wallet. A hidden author's id is a per-room alias, so two rooms can't be joined up. A refusal never says whether a handle exists or is private.
12. **Sessions are rechecked.** The alarm checks every socket's session id against D1 every 5 minutes (one batched query per room) and closes expired or revoked ones with 4001.

## Decision 2: persistence and cost model

**Rule: exactly one row write per message, no secondary indexes.**

- **Every room is a ring.** Each message is `INSERT … ON CONFLICT(slot) DO UPDATE` with `slot = seq % keep`: 300 for public rooms (500 for `global`), 2,000 for a DM, 3,000 for a group. Old messages are overwritten in place, so storage is bounded and nothing needs deleting. Moderation's retention still applies, through the `message` adapter's `prune` (rooms flag themselves in `chat_rooms.prune_at` when they remove or hold something, so the job wakes only those). A group that closes, a DM that is blocked away and a vault room after its window are wiped with `clear()`.
- **The head is checkpointed in `meta` every 32 messages**, not every message. On wake-up the object reads the checkpoint, then the next 32 slots, and takes the highest `seq`. No index needed.
- **Removing a message** (moderator, or its author) rewrites its row as a tombstone (one write) and sends `del`; restoring rewrites it again. The tombstone keeps the original for the applicable retention window. An author deletion cannot be restored.
- **D1 is written in batches, never per message.** `chat_rooms.head_seq` and `last_message_at` at most once per 30 s for a DM or group and once per 5 minutes for a public room, plus once when the room empties. **Read markers (`chat_members.last_read_seq`) exist only for DMs and groups**: every 10 minutes and when the reader leaves. Public rooms have no server-side marker at all (a reader per room per flush would be most of the day's budget); the app keeps its own in `localStorage`, and the room list shows no public unread counts. The REST marker (`POST /rooms/:id/read`, for clients without a socket) is limited to 6 a minute per reader and room by the rate-limit object and is clamped to the room's live head. If D1 fails, live chat keeps working and the next alarm retries. Unread = `head_seq − last_read_seq`, one query (`GET /chat/unread`).
- **Caps that need a count are one statement.** Daily request, invite and per-pair limits are a conditional `INSERT … SELECT … WHERE (SELECT COUNT(*) …) < cap`, so two parallel calls can't both pass; accepting an invite or a request twice changes the member count once.
- **The alarm runs only while a socket is connected, every 30 s while something waits for it** (a private room's head to flush to D1, a typing indicator, a read receipt) **and every 2 minutes otherwise.** A room with no sockets schedules nothing. An always-open, silent room therefore costs 720 alarm runs a day, so about 135 of them fit in the free 100,000 requests (at a flat 30 s it was 2,880 a day and 35 rooms). The price is that a zombie socket is reaped up to 2 minutes later, and a privacy change reaches an already-delivered message at the next alarm; a new message always looks the author up again (`PRIVACY_LAG_MS`, 5 s).
- **Requests.** A client message counts 1 request per 20 incoming messages; messages the room sends are free; a connect counts 1.

Worked day (500 chatters, 40 messages each, 6 connects each, about 20 busy rooms for 8 hours): about 1,000 billed message requests, 3,000 connects, 12,000 alarm runs (half of the rooms are public and wake every 2 minutes, the private ones every 30 s while they have a head to flush), which is about 16,000 of the 100,000 daily requests. **DO row writes: 20,000 messages (one each) + about 625 head checkpoints (one per 32) + about 2,000 quota saves (one per 10 posts) + a few hundred tombstones and held rows, about 23,000 of the 100,000.** **D1 writes: at most 1,920 public head flushes (20 rooms × one per 5 minutes × 8 hours) + a few thousand membership, request, invite and private read-marker writes, about 4,000 to 5,000 of the 100,000.** An earlier draft flushed public heads every 30 s and wrote a marker per public reader; that could have reached 19,000 and 20,000 D1 writes, which is why it changed. The budget table is in the research note.

Limits fixed in code (`CHAT_LIMITS`): text 1 to 1,000 characters (no HTML, control and bidi characters stripped, at most 6 lines), history pages of 50, groups 5 owned per wallet and 50 members, 20 group invites a day per sender, invites lapse after 14 days and an invitee sees only the group's name and size.

## Decision 3: DM request rules

The recipient's `getPrivacy().dm` decides what happens when someone opens a DM:

| Recipient setting | Recipient follows the sender | Otherwise |
|---|---|---|
| `everyone` | open | open |
| `followers` | open if the sender follows the recipient | not available |
| `requests` (default) | open | message request |
| `nobody` | not available | not available |
| either side blocked the other | not available | not available |

The `requests` rule asks whether the **recipient follows the sender** (someone they chose to follow doesn't need to ask). An earlier draft checked the reverse, which anyone can satisfy by following a stranger first.

- A **message request** lets the sender send **one** message of up to **300 characters** until the recipient accepts. Further sends get `request_pending` ("waiting for them to accept").
- A sender can start **10 new requests a day** and ask the **same person at most 3 times ever**. The request text is checked like any message (sanctions, guidelines, `canPostIn`, `checkContent`); a held request is not delivered. A group's name and about get the same check.
- The recipient sees it under **Messages → Requests** and can accept, decline or block. **Decline is silent**: the sender still sees "sent". Accept opens normal chat live, with no reconnect.
- **Every refusal looks the same** (404, "Not available"): a block, a privacy setting, a bad wallet and a wallet that doesn't exist can't be told apart.
- A **block** removes the room for both sides, closes their sockets (4003), declines a pending request and wipes the room's stored messages (`clear()`). Wiping removes the evidence too, so moderation's report must snapshot the text when it is made; a reporter files before blocking. It also runs on moderation's block hook, which must be idempotent. Blocks are checked when the room is made, at every connect, and on every 20th message. A DM is addressed by handle or wallet in the body of a `POST` (never in a URL).
- A request sends one `dm_request` notification (deduped per request attempt). A normal DM sends `dm` only if the recipient has no socket in that room, at most once per 5 minutes per room, with no message text, and the dedupe key has no timestamp in it.
- DM history is readable by members only, never indexed, never in notifications or PostHog. DMs are **not end-to-end encrypted**: the server must be able to read a reported message. This follows moderation's secure-messaging decision (F17.7.02); chat keeps the door open (the room treats text as opaque). Moderation's `canReport` for the `dm` and `group` scopes is "the reporter is a participant of the room that holds that message id" (the id is `<room>#<seq>`), and `roleOf` is null for a DM.

## Consequences

- Chat costs about a quarter of the daily row-write budget at 500 chatters (23,000 DO rows, about 5,000 D1 writes), with room to grow by caching and batching further, and it falls back to a polling `history?after_seq=` endpoint after 4 failed socket attempts.
- A room's live state is temporary; **D1 and the chain stay the source of truth for who is a member and who is paid**. Chat decides nobody's payout.
- The ring means older messages are gone by design (300 or 500 in public rooms, 2,000 in a DM, 3,000 in a group). Moderation's retention applies to what is still held, through the `message` adapter's `prune`.
- A room can only be as strict as the route's headers: a bug in `accessFor` is a privacy bug. It is covered by a table test over every room kind and by route tests for each refusal.
- Needs, listed in the PR: one new Durable Object class (`ChatRoom`, migration tag `v4` (after notifications' `v3`)), the flags `FEATURE_CHAT`, `FEATURE_CHAT_DMS`, `FEATURE_CHAT_GROUPS`, and D1 migrations `0013_chat.sql` and `0023_chat_dm_pairs.sql`. No new secret, no paid service, no R2.

## Alternatives considered

- **One room per pool for vaults**: rounds overlap on staging, so replays and the closing time would mix rounds. Rejected.
- **Messages in D1**: 100,000 writes a day, shared with the whole app, would go in a day. Rejected.
- **Server-side blocking in public rooms** (a fan-out per viewer): costs one send per viewer and breaks `seq` ordering per socket. Rejected; the client filters. (DMs and groups filter per reader inside one broadcast.)
- **DM ids made of the two wallets**: they leak a hidden wallet to the other side and into URLs and logs. Rejected for random ids and a D1 pair table.
- **A server-side read marker for public rooms**: one D1 write per reader per flush. Rejected; the browser keeps it.
- **Delivery receipts and per-message read rows**: a write each. Rejected; one marker per reader.
- **E2E-encrypted DMs**: makes reports impossible to review. Deferred to moderation's decision.


## Round-2 review: what is kept after a block or a delete, and the extra limits

- **A block does not erase evidence.** `onBlock` closes the DM for both sides (members `removed`, sockets closed, the room refuses new sockets) but keeps the messages for **7 days**, so a report made after the block still has them: `participantOf` lets the blocked-by side report for 7 days, and moderation's adapter reads the text. The room wakes at its `prune_at` (D1, "wake me at", set to the time the next item expires) and then drops everything (`retire` → `prune` → `clear`). If the pair talks again before that, `dmRoomFor` gives them a **new** room id, so the old history never comes back.
- **An author's own delete keeps the original for 7 days** (moderators only, for reports; nobody else sees text), then it is dropped. A moderator or admin removal keeps it for moderation's retention (30 days). Each tombstone stores its removal time and whether the author deleted it. A partial SQLite index takes retention directly to messages with original text. The bounded reconnect log does not control retention. If an older tombstone has lost its removal record, the original is withheld from moderation and dropped on the next prune.
- **Held messages are capped at 20 per wallet and room per day**; past that the wallet is muted in that room until tomorrow (`muted`), so spam can't fill the review queue or cost a content check per message.
- **Retention wakes at most 3 rooms a tick** and the vault job makes at most 4 new rooms (one batch) and wakes at most 8: under 20 subrequests a tick.
- **Raw wallets are not a lookup.** A DM or invite by raw wallet is refused like an unknown handle when that wallet's profile is hidden or private, so a public wallet can't be traded for a handle.

### First-message delivery

D1 reserves an attempt in `preparing` before a room stores its first message. The room persists a receipt alongside the text. Once the room confirms storage, one D1 batch moves the request to `pending` and grants access to both members. A failed send can retry the same attempt, including after a storage response is lost. The recipient cannot see the request before publication. Message text stays in the room. A block closes the room and cancels any unfinished request.
