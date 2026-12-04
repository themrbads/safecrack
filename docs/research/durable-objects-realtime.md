# Durable Objects for live vaults: consistency, hibernation, alarms and the free budget

Workstream `realtime`, 2026-12-04. Code: [`workers/platform/src/realtime/`](../../workers/platform/src/realtime/). Decision: [ADR 0005](../adr/0005-realtime-vault-protocol.md).

## What a Durable Object is

A Durable Object (DO) is a tiny server with its own storage that Cloudflare runs **in exactly one place at a time**. You address it by name: `env.VAULT_ROOM.idFromName(poolAddress)` always reaches the same object, from any Worker anywhere. So "the room for vault X" is a real single thing, not a cache copy.

- **Single-threaded.** One object handles one event at a time. Its own storage calls don't let other events in, so there are no read-modify-write races inside it. (Outside calls such as `fetch()` to an RPC do let other events run while waiting. `VaultRoom` re-reads its state after every `await` on the network for that reason, and shares one in-flight chain read with `this.polling`.)
- **Strongly consistent storage.** Each object has a private SQLite database (`ctx.storage.sql`). A write is durable before the object's next output (a sent message, a response) leaves it. Cloudflare calls these "output gates". So a client can never see seq 41 that the room then forgets after a restart.
- **Lifecycle.** The object starts when an event arrives (request, socket message, alarm). The constructor runs each time it wakes, so it must be cheap. `VaultRoom`'s constructor only runs `CREATE TABLE IF NOT EXISTS` and sets the ping auto-response.

## Hibernation

With the Hibernation API (`ctx.acceptWebSocket(ws)` instead of `ws.accept()`):

- after **10 s with no events**, the object is taken out of memory, but **its sockets stay open**;
- the next socket message, close, alarm or request wakes it: the constructor runs again and `webSocketMessage(ws, msg)` is called;
- **in-memory state is lost**, so everything that matters is in SQLite. Per-socket data lives in the socket's *attachment* (`serializeAttachment`, max 16 KB), which survives hibernation. `VaultRoom` keeps the rate-limit counter and the "said hello" flag there;
- `ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'))` answers heartbeats without waking it.

What stops hibernation: pending `setTimeout`, unfinished `fetch`, `waitUntil` work, or an event still running. That's why the room uses **alarms**, not timers.

## Alarms

One alarm per object (`setAlarm(epochMs)`). If `alarm()` throws, it's retried up to 6 times with backoff from 2 s; delivery is at least once. Inside `alarm()`, `getAlarm()` returns `null` until you set the next one.

`VaultRoom` uses the single alarm for three jobs, and sets it to the soonest of them:

1. **Chain fallback poll**: every **5 s** while the indexer is quiet (no chain event for 2 min), every **60 s** while indexer events keep arriving.
2. **Throttled presence**: at most one watcher-count broadcast per 5 s.
3. **Pending ticket expiry**: a relayed ticket that doesn't confirm within 90 s is marked `dropped`.

When `alarm()` finds **no sockets**, it doesn't set a new alarm. The room goes quiet and costs nothing until someone connects (the upgrade sets the alarm again). Test: *"stops the alarm when the room empties"*.

Three things keep that promise honest:

- **Zombie sockets.** A phone that sleeps or loses signal never sends a close frame, so its socket stays "open" and would keep the room polling forever. Every alarm closes sockets silent for **90 s**: no message, and no auto-answered ping (`ctx.getWebSocketAutoResponseTimestamp(ws)` gives the last one). Live clients ping every 25 s. Test: *"closes sockets that went silent…"*.
- **Connect churn.** Connects and closes write nothing. They mark presence as changed in memory and move the alarm only if it must come sooner, so a script opening and closing sockets can't turn each one into a storage write. Upgrades are limited to 30 per IP per minute in the Worker isolate and again in the room (429). WebSocket upgrades from other sites' pages are refused (403): the Origin must be the API's own, localhost, or listed in `REALTIME_ORIGINS`. Tests: *"limits connects per IP"*, *"writes no storage when sockets come and go…"*, *"refuses sockets from other sites' pages"*.
- **Failing RPC.** A failed chain read backs off: 5 s, then 10 s, 20 s … up to 5 min, also on the snapshot path. A devnet 429 doesn't turn into a retry every 5 s. Test: *"backs off after failed chain reads"*.

## Budget on the Workers Free plan

Limits (DO pricing page, 2026-12-04): **100,000 requests/day**, **13,000 GB-s duration/day**, **5M SQLite rows read/day**, **100,000 rows written/day**, 5 GB stored. Requests include HTTP requests, RPC calls, incoming WebSocket messages (counted 20:1) and alarm runs. `setAlarm` is one row written. Going over a limit makes further operations of that type fail until 00:00 UTC.

Assumed day for the hackathon: 2 vaults, up to 50 people watching, rooms watched 8 h a day, 2,000 tickets a day.

| Item | Math | Requests/day |
|---|---|---|
| Socket upgrades | 50 people × ~20 connects | 1,000 |
| `hello` + JSON pings | (1,000 + 50 × 8 h × 144 pings) / 20 | ~2,930 |
| Alarms, indexer quiet (5 s) | 2 vaults × 8 h × 720 | 11,520 |
| Alarms, indexer healthy (60 s) | 2 × 8 × 60 | 960 |
| Events in (relay pending + indexer confirm + rounds) | 2,000 × 2 + 2 × 96 × 4 | ~4,770 |
| Snapshot fallback | edge-cached 5 s | small |
| **Total, worst case (indexer quiet)** | | **~20,000 of 100,000** |

**Duration is the tight one.** A room is billed at 128 MB for every second it is awake. With an alarm every 5 s it never reaches the 10 s idle mark, so it never hibernates: 8 h = 28,800 s × 0.125 GB = **3,600 GB-s per watched vault**, so 7,200 for two vaults. Watched 24 h in fast mode, one vault is 10,800 GB-s and two vaults are 21,600, **over the 13,000 limit**. That is why:

- the fast 5 s poll runs only while the indexer is quiet. With the indexer healthy, the room wakes once a minute and then for each event, and sleeps in between (roughly 1/6 of the time awake, about 1,800 GB-s a day per vault even if watched all day);
- an empty room sets no alarm at all.

**Rows written.** One confirmed ticket is about 13 rows: event id, 3 ring rows plus their later deletion, the ticket row, and state saves. 2,000 tickets ≈ 26k rows. A fast-mode alarm writes 1 row (`setAlarm`); a chain read that changes nothing writes nothing else. Together that's about 40k of 100k.

**What is saved when.** Money-facing state (seq, the view, the replay ring, tickets) is saved with every message. The poll and presence times live in memory while the room is awake. The alarm saves them only when the next wake is 10 s or more away, because that's when the room may hibernate and forget them. So a waking room doesn't poll twice, and a 5 s poll loop doesn't write a row every 5 s.

**CPU: round addresses.** Finding a round's address (a PDA) hashes candidates until one is *off* the ed25519 curve. The on-curve check is a big-number power mod 2^255-19, about 0.17 ms in workerd. It needs one power (Euler's criterion on u·v), not two. About 2 candidates are tried per address. Each address is derived once and kept in the room's SQLite (`pdas` table) and in isolate memory, so a poll normally derives none. The test *"derives a PDA well inside the 10 ms CPU budget"* measures it.

**RPC.** Each fallback poll is 2 JSON-RPC calls (pool, then its open rounds in one `getMultipleAccounts`), plus a `getProgramAccounts` ticket scan only for rounds whose count went up. At 5 s that's ~17k calls per watched vault per 24 h, well inside Helius free (1M credits a month) at hackathon scale. It's another reason to stay in slow mode when the indexer works.

## Finding: public devnet RPC blocks Workers

`api.devnet.solana.com` answers **HTTP 403** to any request carrying a `CF-Worker` header, and workerd adds that header to every outbound `fetch` (local `wrangler dev` too). The same request without the header gets 200. So a deployed Worker **can't read chain without `RPC_URL`** (Helius). This is now marked required in `docs/roadmap/HUMAN-NEEDED.md` H1. For local dev, `scripts/devnet-rpc-proxy.mjs` forwards JSON-RPC without the header.

## Alternatives considered

- **Supabase Realtime / Redis pub-sub**: a second platform and a second deploy, and free Supabase projects pause when idle (ADR 0001).
- **One global room for all vaults**: simpler routing, but every ticket would wake one hot object and every watcher would get every vault's traffic. One room per pool scales by vault.
- **Polling D1 from the room**: would turn the fallback into D1 reads. Reading chain (the source of truth, roadmap 17.1) avoids trusting a lagging read model.

## Sources (read 2026-12-04)

- Durable Objects pricing and free limits: https://developers.cloudflare.com/durable-objects/platform/pricing/
- Lifecycle of a Durable Object (10 s hibernation, eviction): https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/
- WebSocket hibernation, attachments, auto-response: https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- Alarms API (one alarm, retries, at-least-once): https://developers.cloudflare.com/durable-objects/api/alarms/
- SQLite storage API: https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
- WebSocket auto-response timestamp (`getWebSocketAutoResponseTimestamp`): https://developers.cloudflare.com/durable-objects/api/state/
- Output gates and consistency: https://blog.cloudflare.com/durable-objects-easy-fast-correct-choose-three/
