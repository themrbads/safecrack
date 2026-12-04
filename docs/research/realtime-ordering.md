# Ordering, replay, heartbeats and backpressure for live vaults

Workstream `realtime`, 2026-12-04. Code: [`packages/shared/src/realtime-client.ts`](../../packages/shared/src/realtime-client.ts), [`workers/platform/src/realtime/vault-room.ts`](../../workers/platform/src/realtime/vault-room.ts). Decision: [ADR 0005](../adr/0005-realtime-vault-protocol.md).

## Ordering: one sequencer, one number

Every event message a room sends (`ticket`, `pot`, `crowd`, `round`) gets the next number `seq` = 1, 2, 3… The room is single-threaded, so the numbers are a total order. Every watcher sees the same messages in the same order (test *"gives two clients the same ordered events"*).

The client keeps `lastSeq`:

- `seq <= lastSeq`: a duplicate (for example, replayed twice). Ignore it.
- `seq == lastSeq + 1`: apply it.
- `seq > lastSeq + 1`: a gap. Something was lost. Ask for a replay (send `hello` with `lastSeq` again) and call `onStale("gap")`.

`snapshot` and `presence` carry the room's *current* seq without advancing it. Presence changes all the time and doesn't need to be replayed. If it took seq numbers, every watcher joining would force a write.

**Why not use timestamps?** Clocks drift, two events can share a millisecond, and a timestamp gives no way to notice a missing message. A counter does.

## Replay: a ring buffer in SQLite

The room stores the last **256** event messages in a `ring` table (`seq INTEGER PRIMARY KEY, msg TEXT`). On reconnect the client sends `{"t":"hello","v":1,"lastSeq":41,"epoch":"a2c67e05"}`:

- if the ring still holds 42…now, the room sends exactly those, in order, then a `presence` (test *"replays missed events…"*);
- if the gap is older than the ring, or the epoch differs, it sends a fresh `snapshot` (test *"…larger than the ring, or the epoch differs"*).

The **epoch** is a random id made when the room's storage is created. If storage were ever reset, seq would restart at 0, and a client holding `lastSeq = 900` would wrongly think it was ahead. The epoch makes that case a snapshot.

## Idempotency: safe to send twice

Inputs arrive more than once by design: the relay sends a *pending* ticket, the indexer sends the *confirmed* one, and the fallback poll may find the same ticket on chain.

- Every input event has a deterministic id (`signature:ixIndex:type`, roadmap 17.3). The room remembers ids for 24 h and ignores repeats.
- A `tickets` table records each ticket's status. A ticket is counted in the crowd and pot **once**, when it first becomes `confirmed`. Pending tickets show in the stream but don't move the pot (test *"…counts it once when it confirms"*).
- The chain poll sends **absolute** values (tickets, pick counts, stakes, carry from the chain accounts). If an event was missed or doubled, the next read repairs the view.

## Heartbeats

A socket can die silently: a phone loses signal, or a NAT drops the mapping, and neither side gets a close frame. So:

- the client sends `{"t":"ping"}` every 25 s; the runtime answers `{"t":"pong"}` without waking the room (`setWebSocketAutoResponse`);
- if the client hears **nothing at all** for 2 heartbeats (50 s), it calls `onStale("heartbeat")`, closes the socket and reconnects.

The ping text must match exactly for the auto-response. Any other ping reaches the room, which answers it (subject to the rate limit).

## Reconnection

Backoff with "equal jitter": attempt *n* waits `cap/2 + random × cap/2`, where `cap = min(30 s, 0.5 s × 2^(n-1))`. The random half spreads reconnects, so a room restart doesn't get every client back in the same millisecond (the "thundering herd"). The guaranteed half stops hot loops.

- After **4** failures in a row the client switches to **polling** `/snapshot` every 15 s (status `polling`). It keeps trying the socket at the capped backoff and stops polling the moment a socket gets a snapshot.
- On the browser's `offline` event it closes everything and waits (status `offline`). On `online` it reconnects at once with the failure count reset.
- Any time data on screen may be old (disconnect, gap, heartbeat timeout, offline, poll failure), it calls `onStale(reason)`, so the UI can show "reconnecting…".

## Backpressure and abuse

"Backpressure" is what you do when one side produces faster than the other can take.

- **Server → client.** Messages are small (a ticket is ~200 bytes), the room sends at most a handful per ticket, and the client applies them synchronously. A client that falls behind and gets cut off reconnects with `lastSeq`; if it fell more than 256 events behind, it gets a snapshot instead of a flood.
- **Client → server.** Each socket may send **20 messages per minute**. Extra ones are ignored, and past **60** the socket is closed with code 1008 (policy violation). Messages over 1 KB, binary messages, bad JSON and unknown types are ignored. Every client message is validated with zod (tests *"ignores malformed…"*, *"closes a socket that floods messages"*).
- **Room size.** At most 2,000 sockets per room. Past that, the upgrade returns 503. A browser can't read that status (the socket just fails), so the client treats it like any failed connect: backoff, then polling after 4 tries. That's about 8 tries in the first minute and then one every 22.5 s, never a loop (test *"when the room is full…"*).
- **Connects.** At most 30 new sockets per IP per minute (429), and only from the API's own pages, localhost, or `REALTIME_ORIGINS` (403 otherwise). Sockets silent for 90 s are closed by the room.
- **Which rooms exist.** Only the deployed pools (plus any in the `REALTIME_POOLS` var) get a room, so nobody can create thousands of rooms by guessing addresses.

## Sources (read 2026-12-04)

- RFC 6455 §5.5.2/5.5.3 (ping/pong), §7.4.1 (close codes, 1008): https://www.rfc-editor.org/rfc/rfc6455
- AWS Architecture Blog, *Exponential Backoff And Jitter*: https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/
- Cloudflare, WebSocket hibernation and auto-response: https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- MDN, `navigator.onLine` and the `online`/`offline` events: https://developer.mozilla.org/en-US/docs/Web/API/Navigator/onLine
