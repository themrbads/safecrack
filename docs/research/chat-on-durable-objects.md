# Chat on Durable Objects: room patterns, where messages live, and what it costs

Workstream `chat`, 2026-12-04. Code: [`workers/platform/src/realtime/chat-room.ts`](../../workers/platform/src/realtime/chat-room.ts), [`workers/platform/src/chat/`](../../workers/platform/src/chat/). Decision: [ADR 0015](../adr/0015-chat-room-protocol-persistence-dm-rules.md). Builds on [durable-objects-realtime.md](durable-objects-realtime.md) (read that first: hibernation, alarms and output gates are explained there).

## The problem

Players want to talk while a vault is open: one big global room, a room per vault, per asset (SOL, BTC), per tournament, per community, private groups and direct messages. It has to feel instant (no 4 s polling), keep order, survive phones dropping signal, and cost $0 on the Workers Free plan.

## How a chat room maps to a Durable Object

A Durable Object (DO) is one tiny server per name, running in exactly one place. That is exactly what a chat room needs: one place that decides the order of messages.

- **One class, many rooms.** `ChatRoom` is a single class. The room id is the object's name: `env.CHAT_ROOM.idFromName("vault:<pool>")`, `"dm:<a>:<b>"`, `"global"`. Rules that differ by kind (who can read, who can post, how much history, slow mode) are a table in `chat/rules.ts`, not separate classes. Fewer classes means fewer migrations and one set of protections to review.
- **The room numbers messages.** Each message gets `seq` = previous + 1, assigned inside the DO. Because a DO handles one event at a time, two people sending at the same moment still get distinct, gap-free numbers. Clients use `seq` to spot gaps and to resume.
- **The Worker is the door, the DO is the room.** The Worker route checks the browser's Origin, the session cookie, whether the wallet can read this room, and a per-IP connect limit. Only then does it forward the upgrade to the DO with the wallet in an internal header. The DO is never reachable from the internet directly, so it can trust that header. The Worker deletes any copy of that header a client sent before adding its own.
- **Hibernation.** Sockets are accepted with `ctx.acceptWebSocket(ws, [wallet])`. After ~10 s with no events the DO leaves memory, but the sockets stay open. The next message wakes it and the constructor runs again. Anything the room must remember per socket (wallet, rate counters, last activity) lives in `ws.serializeAttachment()` (max 16 KB), which survives hibernation. The tag (`[wallet]`) lets `ctx.getWebSockets(wallet)` count a wallet's sockets without waking anything else.
- **Heartbeats for free.** `ctx.setWebSocketAutoResponse(ping → pong)` makes the runtime answer the client's 25 s ping without waking the room: no duration, no request billed. `ctx.getWebSocketAutoResponseTimestamp(ws)` tells the alarm when the last ping came, so it can close sockets that went silent for 90 s (a phone that slept never sends a close frame).

## Where messages live: DO SQLite, not D1

Each SQLite-backed DO has its own private database (`ctx.storage.sql`), written in the same place the room runs, with no network hop. D1 is a separate service with its own daily limits.

| | DO SQLite (per room) | D1 (shared) |
|---|---|---|
| Latency of a write | microseconds, same machine | a network round trip |
| Free plan writes | 100,000 rows/day (all DOs together) | 100,000 rows/day |
| Free plan reads | 5,000,000 rows/day | 5,000,000 rows/day |
| Storage | 5 GB per account | 5 GB per account |
| Good for | the message log of one room | lists across rooms: "my rooms", unread totals, members |

So: **messages go to the room's own SQLite; D1 never gets a row per message.** D1 holds room metadata and members, plus a `head_seq` and `last_message_at` per room written by the DO at most every 30 s, and `last_read_seq` per member written at most every 30 s while they read. "Unread" is then one D1 query: `head_seq - last_read_seq` per room.

### Making one message cost one row write

The free plan's 100,000 SQLite rows written per day is shared by every DO in the account (VaultRoom, RateLimiter and ChatRoom). Every index on a table is an extra row write per insert, and deleting old rows is a write too. So the message table is shaped to cost **exactly one row write per message**:

- Public rooms (global, vault, asset, tournament, community) keep a ring: `slot = seq % cap` is the primary key and a new message *overwrites* the oldest slot with `INSERT ... ON CONFLICT(slot) DO UPDATE`. Keeping "the last 300 messages" then needs no deletes at all.
- DM and group rooms are rings too (2,000 and 3,000 messages, one write per message), so storage is bounded; pruning of removed and held messages follows moderation's retention rules. Updated after the PR #37 review: public rooms keep no server-side read marker, and a daily cap per wallet and room lives in the object's storage (see ADR 0015).
- Ordinary messages have no secondary index entries. The retention index includes only tombstones that still hold original text. The `cid` used to make retries idempotent is checked against the newest messages the room already holds in memory (and, after a wake-up, against the last 50 rows by `seq`, which are cheap reads).
- `head_seq` is not saved per message: it is `MAX(seq)` of the table, read once when the room wakes.

## Billing at 20:1, worked out

From the [pricing page](https://developers.cloudflare.com/durable-objects/platform/pricing/) (read 2026-12-04):

- 100,000 DO requests a day free. A WebSocket **connect counts 1**. **Incoming** WebSocket messages count **1 per 20**. **Outgoing** messages are free. Auto-answered pings are free.
- 13,000 GB-s of duration a day. A hibernating room accrues none.

A day with 500 people chatting, 40 messages each:

| What | Count | Billed requests |
|---|---|---|
| Incoming chat frames (messages + typing + read) | 20,000 msgs + ~20,000 other frames | 2,000 |
| Connects (6 per person a day: reloads, phones waking) | 3,000 | 3,000 |
| Alarms (30 s while a room has sockets; 20 busy rooms × 8 h) | 19,200 | 19,200 |
| History pages and Worker → DO calls (unread flush, system messages) | ~2,000 | 2,000 |
| **Total** | | **~26,000** (of 100,000) |

The alarm is the biggest line. That is why the alarm only runs while at least one socket is connected, and a room with no sockets schedules nothing. SQLite rows written: ~20,000 (one per message) plus room state on lock/clear. D1 writes: room heads every 30 s per active room (20 rooms × 2/min × 8 h ≈ 19,000 worst case, usually far fewer because a quiet room has nothing new to flush) plus read markers.

## Alternatives considered

- **D1 per message + polling**: 100k D1 writes would run out at a few thousand chatters, and polling costs a request per client per tick. No.
- **One DO per user (inbox model)**: good for DMs at huge scale (fan-out on write), but every group message becomes N writes. Our groups are capped at 50; one room per conversation is simpler and cheaper.
- **Supabase Realtime / Pusher / Ably free tiers**: another vendor, connection caps (100–200 concurrent), and ADR 0001 already chose DOs.
- **Plain WebSockets without hibernation**: the room would be billed for duration all the time a socket is open. Hibernation removes that.

## How it fits Safecrack

- Chat is display only. Nothing in a chat room decides money (roadmap 17.1).
- The vault room follows the round: open while the round is open, read-only after lock, cleared 10 minutes after settlement. The cron job reads the indexer's tables to drive that; it never calls the chain.
- Public rooms can be read signed-out (history endpoint and socket), posting needs a session.

## Sources (read 2026-12-04)

- Durable Objects pricing: https://developers.cloudflare.com/durable-objects/platform/pricing/
- Durable Objects limits: https://developers.cloudflare.com/durable-objects/platform/limits/
- WebSockets and hibernation: https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- SQLite storage API: https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
- Our own room template: [ADR 0005](../adr/0005-realtime-vault-protocol.md), `workers/platform/src/realtime/vault-room.ts`

Retention follow-up, checked 2026-12-05: Cloudflare's [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) supports JSON expressions and counts index updates toward writes. A [SQLite partial index](https://www.sqlite.org/partialindex.html) adds work only for entries that hold original text. The tombstone keeps the expiry inputs alongside that original, so replacing an old ring slot also drops its evidence and index entry. A separate table would need cleanup when its matching ring slot is replaced. The retention query returns a bounded page and reads one extra expiry to schedule the next run.
