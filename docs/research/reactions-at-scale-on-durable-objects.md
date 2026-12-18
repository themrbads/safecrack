# Reactions at scale on Durable Objects

Written 2026-12-06 by workstream spectator-events. Code: `workers/platform/src/realtime/chat-room.ts` (`react` frame), `packages/shared/src/spectate.ts` (the six emoji). Decision: [ADR 0025](../adr/0025-spectator-and-community-challenges.md) section 2.

## The problem

Spectators want to tap a reaction during the lock and the reveal and see a wave of them. With 500 watchers each tapping, naive fan-out is 500 x 500 = 250,000 outgoing messages in seconds, and storing each reaction would burn the 100k D1 writes a day.

## How it works inside

- A WebSocket Durable Object holds every socket of a room in memory. Outgoing messages are free; incoming ones are billed 20:1 as requests (Cloudflare pricing page, 2026-12-06). So the cost lever is **incoming frames**, not fan-out.
- Reactions are ephemeral: nobody needs yesterday's reactions. They live in a `Map<emoji, count>` in the DO's memory and are never written to SQLite or D1.
- **Windowed aggregation:** each accepted reaction adds 1 to its emoji. At most once per 5 s the room sends one frame `{t:"reactions", counts:{...}}` to every listener and clears the window. The fan-out becomes N frames per 5 s however many reactions arrive, so 250,000 messages become 500 per window.
- The window is closed by moving the room's alarm to `now + 5 s` when the first reaction of a window arrives. An alarm moved sooner is one storage write per window; with reactions flowing that is at most 12 a minute and none while the room is quiet.

## Limits chosen

- 6 fixed emoji (a closed set, so nothing user-written can be smuggled in and counts are 6 numbers).
- 1 reaction per second per socket. Faster ones are dropped silently (not a strike: a double tap must not disconnect a person). Socket frame rate cap (120 a minute) still applies.
- Signed-in sockets only. Signed-out viewers watch; a reaction needs an identity to rate-limit and to hide blocked people from.
- Counts per window are capped at 10,000 per emoji so a bug cannot overflow the number.
- Only `vault` and `tournament` rooms accept the frame. Other rooms ignore it.

## Alternatives

- **A separate reactions DO per room:** doubles the objects, doubles the sockets (every spectator would open two), and the free plan counts each connect. Rejected.
- **Reactions as chat messages:** stored in the ring and in D1 flushes, and they spam the transcript. Rejected.
- **Server-sent events from Worker + KV counters:** KV allows 1,000 writes a day on the free plan. Rejected.

## Failure paths

Socket drops lose that window's counts only. A room that hibernates between windows loses nothing that matters. A flag off (`FEATURE_SPECTATOR`) means the frame is ignored.

## Sources

- Cloudflare Durable Objects pricing (incoming WebSocket messages 20:1), fetched 2026-12-06.
- Cloudflare WebSocket Hibernation API docs.
