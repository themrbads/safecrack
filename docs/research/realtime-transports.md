# Realtime transports: WebSockets vs Server-Sent Events vs polling

Workstream `realtime`, 2026-12-04. Decision: [ADR 0005](../adr/0005-realtime-vault-protocol.md).

## The problem

The app asks the server for the whole game state (`GET /state`) every 4 seconds, in every open tab. That has three costs:

- **Lag.** A ticket someone buys shows up for everyone else 0 to 4 seconds later, plus the server's 3-second cache. The pot "jumps" instead of ticking up.
- **Waste.** Most polls return the same data. Once `/state` reads from D1 (the read model), every poll is D1 reads. 50 open tabs × 15 polls a minute × 1,440 minutes = 1.08M requests a day, over the Workers free limit of 100k requests a day, before anyone plays.
- **No push.** Polling can't tell a player "someone just tailed your ticket" the moment it happens.

## The three options

| | Polling | Server-Sent Events (SSE) | WebSockets |
|---|---|---|---|
| How it works | Client asks again every N seconds | One long HTTP response; the server writes `data:` lines as things happen | One upgraded TCP connection; both sides send messages any time |
| Direction | client → server, then reply | server → client only | both ways |
| Latency | up to N seconds | instant | instant |
| Cost when nothing happens | one request every N seconds per client | an open request (on Workers, the request stays "in flight" and the Worker isn't free to sleep) | with Durable Object **hibernation**, an idle socket costs nothing |
| Reconnect | nothing to do | built into `EventSource` (with `Last-Event-ID`) | you write it (backoff, resume) |
| Proxies, old networks | always works | works over plain HTTP | blocked on a few corporate networks; needs a fallback |
| On Cloudflare | Worker request each time | a Worker or DO holding a streaming response; no hibernation for it | Durable Objects accept sockets with the **Hibernation API**: the DO is evicted from memory while sockets stay open |

## Why WebSockets on Durable Objects win here

1. **Hibernation makes idle sockets free.** A Durable Object that accepted its sockets with `ctx.acceptWebSocket()` can be evicted from memory after 10 s with no events, and the sockets stay connected. You pay nothing for that time ("An idle Durable Object that qualifies for hibernation does not incur duration charges", DO pricing page). SSE has no equivalent: an open streaming response keeps the object busy.
2. **Heartbeats are free too.** `ctx.setWebSocketAutoResponse()` makes the runtime answer an exact ping text with a pong text *without waking the object*. Auto-responses don't add duration.
3. **One object per vault = one ordering.** Every ticket for a vault passes through the same single-threaded object, so every watcher gets the events in the same order (see [realtime-ordering.md](realtime-ordering.md)).
4. **Two-way.** The client needs to send `hello` (with the last event it saw) and pings. Later waves (chat, head-to-head) need the client to send real messages over the same kind of room.

SSE would be simpler for a read-only feed, and its built-in `Last-Event-ID` resume is nice, but on Workers it can't hibernate, so it costs duration for every open tab.

**Polling stays as the fallback.** After 4 failed socket attempts in a row the client polls `GET /api/v1/vaults/:pool/snapshot` every 15 s. The Worker keeps each snapshot for 5 s in its own memory, so many polling clients cost about one room request per 5 s per Worker isolate, not one per client.

**The Cache API does nothing on `*.workers.dev`.** `caches.default.put()` silently stores nothing there; it only works on a custom domain (Cache docs, "How the Cache works"). Safecrack is served from `workers.dev` for now, which is why the in-memory copy exists. The route still also writes `caches.default`, which starts helping the day a custom domain is added. KV would also work as a shared cache, but the free plan allows only 1,000 KV writes a day, and a 5 s cache needs up to 17,280 per vault.

## Free-limit check

Incoming WebSocket messages count as 1/20 of a request; outgoing messages and protocol pings are free (DO pricing page, read 2026-12-04). A client sends one `hello` per connect and one JSON ping every 25 s. 50 watchers for 8 hours is 50 × 8 × 144 = 57,600 pings = 2,880 billed requests, even if auto-responses count (the docs only promise they add no duration). The full budget is in [durable-objects-realtime.md](durable-objects-realtime.md).

## Sources (read 2026-12-04)

- Cloudflare, *Use WebSockets* (Durable Objects best practices): https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- Cloudflare, *Durable Objects pricing*: https://developers.cloudflare.com/durable-objects/platform/pricing/
- Cloudflare, *How the Cache works* (Cache API not on workers.dev): https://developers.cloudflare.com/workers/reference/how-the-cache-works/
- Cloudflare, *KV limits* (1,000 writes/day on Free): https://developers.cloudflare.com/kv/platform/limits/
- MDN, *Server-sent events*: https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events
- MDN, *WebSocket API*: https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API
- RFC 6455, *The WebSocket Protocol* (ping/pong control frames, close codes): https://www.rfc-editor.org/rfc/rfc6455
