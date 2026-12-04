# Message delivery, ordering and unread counts

Workstream `chat`, 2026-12-04. Code: [`packages/shared/src/chat.ts`](../../packages/shared/src/chat.ts), [`packages/shared/src/chat-client.ts`](../../packages/shared/src/chat-client.ts), [`workers/platform/src/realtime/chat-room.ts`](../../workers/platform/src/realtime/chat-room.ts). Decision: [ADR 0015](../adr/0015-chat-room-protocol-persistence-dm-rules.md). Related: [realtime-ordering.md](realtime-ordering.md).

## The problem

A chat must never show messages out of order, never show the same message twice, and never silently lose one, even when a phone drops signal mid-send or the tab sleeps for an hour. It should also say "3 unread" without counting rows on every page view.

## Ordering: one sequencer per room

The room (a single Durable Object) gives each stored message `seq = last + 1`. Because the object handles one event at a time, that number is a total order everyone agrees on. Clients render by `seq`, not by clock time (phone clocks drift).

- `seq` starts at 1 and never repeats in a room, even after the room hibernates: on wake-up it reads `MAX(seq)` from its own SQLite.
- Typing, presence and read receipts are not messages: they carry no `seq` of their own and are never stored.
- A deleted message keeps its `seq` (a `del` frame and a tombstone), so numbers never shift.

## Delivery: at-least-once on the wire, exactly-once on screen

Networks give you at most two of: no loss, no duplicates, no waiting. Chat systems (Slack, Discord, Matrix) all pick the same answer: **retry until acknowledged, and make retries harmless.**

1. **Client message id (`cid`).** The client makes a random id per message and keeps the message in a one-slot outbox until the server answers. If the socket drops before the answer, it sends the same `cid` again after reconnecting. The room remembers recent `cid`s per sender; a repeat returns the original `seq` instead of storing a second copy. So "send" is idempotent.
2. **Acknowledgement.** The sender gets its own message back as a normal `msg` frame (with the `cid`), which is the ack. No separate ack frame.
3. **Resume.** A client that reconnects sends `resume {since_seq}`: the last `seq` it has. The room replies with every message after it, in order. If the gap is over 200 messages (or older than what the room keeps), it sends a `snapshot` of the latest page instead and the client shows "earlier messages" as a history load.
4. **Gap check.** If a live `msg` arrives with `seq > last + 1`, the client knows it missed something and sends `resume` again. Duplicates (`seq <= last`) are dropped.

That is the same pattern as the vault room (ADR 0005), reused on purpose.

## Unread counts without counting

Counting unread messages per row is expensive (a read per message per user). Instead:

- Each room has a **head**: the newest `seq` (`chat_rooms.head_seq` in D1, written by the room at most every 30 s).
- Each member has a **read marker**: the last `seq` they have seen (`chat_members.last_read_seq`). The client sends `read {upto}`; the room keeps it in memory and writes it to D1 at most once per 30 s per member, plus once when they leave.
- **Unread = head − read marker**, for all rooms of a player in one indexed D1 query (`GET /api/v1/chat/unread`). Nothing is stored per message.

The cost of the 30 s batching: a badge can be up to 30 s behind on another device. That's acceptable for a badge; inside the open room the client counts live.

Read receipts ("seen") use the same marker: in DMs and small groups the room broadcasts `read {who, upto}` to the others, unless the reader turned `read_receipts` off. In groups over 20 members receipts are off (noise and fan-out).

## Typing

Typing is memory-only: a client sends `typing` at most every 3 s while typing, the room broadcasts the list of who is typing, and each entry expires after 5 s. Nothing is stored, and the alarm clears stale entries.

## Offline queue

The client keeps **one** pending message while offline (the composer shows it as "sending…"). On reconnect it is sent with its original `cid`. One slot is enough for a chat and avoids a pile of stale messages landing at once.

## Alternatives considered

- **Server timestamps as order**: two messages in the same millisecond tie; clocks on different machines disagree. `seq` from one sequencer has neither problem.
- **CRDTs / vector clocks**: needed when many replicas accept writes. We have exactly one writer per room, so a counter is enough.
- **Exactly-once delivery protocols**: impossible over a lossy network without idempotency anyway; `cid` + `seq` is the practical version.

## Sources (read 2026-12-04)

- Durable Objects: in-memory state and single-threading: https://developers.cloudflare.com/durable-objects/reference/in-memory-state/
- Cloudflare chat demo (workers-chat-demo): https://github.com/cloudflare/workers-chat-demo
- Matrix client-server sync (`since` tokens, transaction ids for idempotent sends): https://spec.matrix.org/latest/client-server-api/#transaction-identifiers
- Slack RTM message acks (client `id` echoed back): https://api.slack.com/rtm
- Our vault room protocol: [ADR 0005](../adr/0005-realtime-vault-protocol.md)
