# 0015. Chat: one ChatRoom Durable Object per room, one row write per message, message requests for DMs

- Status: accepted (2026-12-04)
- Decides: roadmap Part 5.2 (tracker rows F5.2.01–30) and P09.05; covers three decisions: the ChatRoom protocol, the persistence and cost model, and the DM request rules
- Deciders: chat workstream, under ADR 0001 (free tiers only) and ADR 0005 (VaultRoom patterns)
- Research: [chat-on-durable-objects.md](../research/chat-on-durable-objects.md), [message-delivery-ordering-unread.md](../research/message-delivery-ordering-unread.md), [dm-requests-and-harassment.md](../research/dm-requests-and-harassment.md)

## Context

Safecrack needs live chat: public rooms (global, per vault round, per asset, tournaments, communities), DMs with a request step, and small private groups. It has to stay on the free plan. The binding limit is not requests or CPU, it is **100,000 SQLite rows written per day across all Durable Objects** (Workers Free, checked 2026-12-04). A naive design (one write per message, plus an index, plus a delivery receipt, plus a read marker per reader) burns that in a few thousand messages.

## Decision 1: protocol

1. **One class, one object per room.** `ChatRoom`, named by room id (`roomIdFor`): `global`, `vault:<roundAddress>`, `asset:SOL`, `tournament:<id>`, `community:<id>`, `group:<id>`, `dm:<walletA>:<walletB>` (wallets sorted). Hibernating WebSockets, wallet and counters in `serializeAttachment`, ping/pong by `setWebSocketAutoResponse`.
2. **The Worker route decides, the object trusts.** `GET /api/v1/chat/rooms/:roomId/ws` checks Origin (own origin, localhost, `REALTIME_ORIGINS`), 30 connects per IP per minute, the optional session cookie, the room row and `canRead` (membership, community policy, block). It then forwards with `x-chat-*` headers (wallet, write rights, status, read-only, staff, receipts); every client-supplied `x-chat-*` header is dropped first. The object is not publicly addressable.
3. **Frames** (zod, `packages/shared/src/chat.ts`). Client: `send {cid, text, reply_to?}`, `typing`, `read {upto}`, `resume {since_seq}`, `ping`. Server: `hello`, `snapshot`, `msg`, `del`, `held`, `typing`, `read`, `presence`, `state`, `error {code, cid?, retry_ms?}`, `pong`. Frames over 2 KB close the socket with 1009.
4. **Ordering and replay.** `seq` starts at 1 per room, goes up by exactly 1, and is never reused. A client sends `resume {since_seq}` on every (re)connect: the room replies `hello`, then the missed messages in order, or a `snapshot` of the last 50 when the gap is over 200 or the room no longer holds the gap. A client that sees a hole sends `resume` again.
5. **Idempotent sends.** `cid` (client-made id) is deduped against the room's last 50 messages; a retry gets the original `msg` back, not a second copy. A client keeps one pending send, retries it on `storage`, `slow` or `rate` errors (using `retry_ms`), and drops it on any other error.
6. **Held messages stay outside the sequence.** When `checkContent` says `hold`, the text is stored in a separate `held` table (ids `room#h<n>`), shown only to its author as a `held` frame, and reported to moderation. Nothing is broadcast, and no `seq` is spent, so other clients never see a gap.
7. **Limits per wallet.** 5 sends per 10 s, 3 s slow mode in `global`, 30 typing frames a minute, 2 sockets per wallet per room, 2,000 sockets per room. Every limit hit is a strike; 3 strikes in 5 minutes close the sockets (4008) and start a 60 s cooldown stored in the object. Silent sockets are closed after 90 s by the alarm.
8. **Typing** is memory only, sent at most every 3 s by the client, expires after 5 s. **Read receipts** exist in DMs and in groups of up to 20 members, and each player can turn theirs off (`chat_settings`).
9. **Vault rooms are per round, not per pool.** Rounds of one pool overlap (a new one opens every 15 minutes while the last waits for settlement), so the room id is `vault:<roundAddress>`. A job (`chat-vault-rooms` in `jobs.ts`) reads the indexer's `rounds` table once a minute for live pools (`isLivePool`) and moves each room: open before lock; read-only (`locked`) from `lock_ts`; open again for 10 minutes after settlement or void, so players can react (F5.2.08); then cleared and closed (F5.2.09). It calls a room object only when something changes.
10. **Public blocking is client-side.** The server can't filter a broadcast per viewer, so clients hide authors they blocked (`GET /blocks`). DMs and groups are enforced on the server (see decision 3).

## Decision 2: persistence and cost model

**Rule: exactly one row write per message, no secondary indexes.**

- **Public rooms are a ring.** Each message is `INSERT … ON CONFLICT(slot) DO UPDATE` with `slot = seq % keep` (300; 500 for `global`). Old messages are overwritten in place, so there are no deletes and nothing to prune.
- **DMs and groups keep full history**, `slot = seq`.
- **The head is checkpointed in `meta` every 32 messages**, not every message. On wake-up the object reads the checkpoint, then the next 32 slots, and takes the highest `seq`. No index needed.
- **Removing a message** (moderator, or its author) rewrites its row as a tombstone (one write) and sends `del`; restoring rewrites it again.
- **D1 is written in batches, never per message.** `chat_rooms.head_seq` and `last_message_at` at most once per 30 s per room (on the alarm), plus once when the room empties; `chat_members.last_read_seq` at most once per 30 s per reader, plus once when they leave. If D1 fails, live chat keeps working and the next alarm retries. Unread = `head_seq − last_read_seq`, one query (`GET /chat/unread`).
- **The alarm runs only while a socket is connected** (every 30 s). A room with no sockets schedules nothing and costs nothing.
- **Requests.** A client message counts 1 request per 20 incoming messages; messages the room sends are free; a connect counts 1.

Worked day (500 chatters, 40 messages each, 6 connects each, about 20 busy rooms for 8 hours): about 1,000 billed message requests, 3,000 connects, 19,000 alarm runs, which is under 25,000 of the 100,000 daily requests. Writes: 20,000 messages gives 20,000 row writes (a fifth of the 100,000 budget), plus a few thousand for checkpoints and tombstones; D1 writes stay in the low thousands. A design with one index and one receipt row per message would be 3 to 4 times that. The budget table is in the research note.

Limits fixed in code (`CHAT_LIMITS`): text 1 to 1,000 characters (no HTML, control and bidi characters stripped, at most 6 lines), history pages of 50, groups 5 owned per wallet and 50 members, 20 group invites a day per sender.

## Decision 3: DM request rules

The recipient's `getPrivacy().dm` decides what happens when someone opens a DM:

| Recipient setting | Sender follows them | Sender doesn't |
|---|---|---|
| `everyone` | open | open |
| `followers` | open | not available |
| `requests` (default) | open | message request |
| `nobody` | not available | not available |
| either side blocked the other | not available | not available |

- A **message request** lets the sender send **one** message of up to **300 characters** until the recipient accepts. Further sends get `request_pending` ("waiting for them to accept").
- A sender can start **10 new requests a day** and ask the **same person at most 3 times ever**.
- The recipient sees it under **Messages → Requests** and can accept, decline or block. **Decline is silent**: the sender still sees "sent". Accept opens normal chat live, with no reconnect.
- **Every refusal looks the same** (404, "Not available"): a block, a privacy setting, a bad wallet and a wallet that doesn't exist can't be told apart.
- A **block** removes the room for both sides, closes their sockets (4003) and declines a pending request. It also runs on moderation's block hook, which must be idempotent. Blocks are checked when the room is made, at every connect, and on every 20th message.
- A request sends one `dm_request` notification. A normal DM sends `dm` only if the recipient has no socket in that room, at most once per 5 minutes per room, with no message text.
- DM history is readable by members only, never indexed, never in notifications or PostHog. DMs are **not end-to-end encrypted**: the server must be able to read a reported message. This follows moderation's secure-messaging decision (F17.7.02); chat keeps the door open (the room treats text as opaque).

## Consequences

- Chat costs about a fifth of the daily row-write budget at 500 chatters, with room to grow by caching and batching further, and it falls back to a polling `history?after_seq=` endpoint after 4 failed socket attempts.
- A room's live state is temporary; **D1 and the chain stay the source of truth for who is a member and who is paid**. Chat decides nobody's payout.
- The ring means a public room's older messages are gone by design (300 or 500 kept). Moderation's retention doesn't apply to them; for DMs and groups it does, through the `message` adapter's `prune`.
- A room can only be as strict as the route's headers: a bug in `accessFor` is a privacy bug. It is covered by a table test over every room kind and by route tests for each refusal.
- Needs, listed in the PR: one new Durable Object class (`ChatRoom`, migration tag `v4` (after notifications' `v3`)), the flags `FEATURE_CHAT`, `FEATURE_CHAT_DMS`, `FEATURE_CHAT_GROUPS`, and D1 migration `0013_chat.sql`. No new secret, no paid service, no R2.

## Alternatives considered

- **One room per pool for vaults**: rounds overlap on staging, so replays and the closing time would mix rounds. Rejected.
- **Messages in D1**: 100,000 writes a day, shared with the whole app, would go in a day. Rejected.
- **Server-side blocking in public rooms** (a fan-out per viewer): costs one send per viewer and breaks `seq` ordering per socket. Rejected; the client filters.
- **Delivery receipts and per-message read rows**: a write each. Rejected; one marker per reader.
- **E2E-encrypted DMs**: makes reports impossible to review. Deferred to moderation's decision.
