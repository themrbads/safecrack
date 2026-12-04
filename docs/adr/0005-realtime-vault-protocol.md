# 0005. Live vault protocol: one VaultRoom Durable Object per pool, seq-numbered WebSocket messages

- Status: accepted (2026-12-04)
- Decides: roadmap Part 11.2 and Project 03 (tracker rows F11.2.01–06, P03.01–07); fills the "real-time pot" gap from Part 2.4
- Deciders: realtime workstream, under ADR 0001 (Durable Objects over Supabase Realtime or Redis)
- Research: [realtime-transports.md](../research/realtime-transports.md), [durable-objects-realtime.md](../research/durable-objects-realtime.md), [realtime-ordering.md](../research/realtime-ordering.md)

## Context

The app polls `/state` every 4 s. That's slow (pot and tickets lag up to 4 s plus cache), and at scale it would burn the Workers and D1 free limits. We need live pot, tickets, crowd split, round changes and watcher count, at $0, within the 10 ms CPU and Durable Object free limits, and without letting off-chain state decide money (roadmap 17.1).

## Decision

1. **Transport.** WebSockets accepted by a Durable Object with the Hibernation API. Fallback: HTTP polling of an edge-cached snapshot.
2. **Rooms.** One `VaultRoom` per pool, named by the pool address (`idFromName(pool)`). Only deployed pools (plus a `REALTIME_POOLS` var) get rooms.
3. **Endpoints** (in `workers/platform/src/routes/realtime.ts`):
   - `GET /api/v1/vaults/:pool/live`: WebSocket upgrade.
   - `GET /api/v1/vaults/:pool/snapshot`: the same `snapshot` message as JSON, cached 5 s at the edge.
   - `POST /api/v1/vaults/:pool/event`: shared event envelope in, for publishers outside the Worker. Off unless the `REALTIME_PUBLISH_TOKEN` secret is set; bearer token.
   - In-Worker publishers (indexer, `/relay`) call `publishVaultEvent(env, event)` (DO RPC).
4. **Messages** (schemas in `packages/shared/src/realtime.ts`):
   - client → server: `hello {v, lastSeq?, epoch?}`, `ping`.
   - server → client: `snapshot {seq, epoch, serverTime, vault}`, then `ticket`, `pot {roundId, carry, stakes, total, delta}`, `crowd {roundId, tickets, pickCounts[32]}`, `round {round}`, plus `presence {watchers}` and `pong`.
   - Amounts are u64 decimal strings. Per-call YES % is derived on the client (`yesPercents(pickCounts)`).
5. **Ordering.** Event messages carry `seq`, which goes up by exactly 1. `snapshot` and `presence` carry the current seq without advancing it; `pong` has none. The last 256 event messages are kept in SQLite for replay. `hello` with a `lastSeq` inside the ring gets the missed messages, and otherwise a fresh snapshot. An `epoch` id makes a reset room send a snapshot.
6. **Inputs and trust.** Indexer events (source `chain`) and relay events (source `app`, shown as `pending`) are deduped by event id. A ticket is counted once, when confirmed. While anyone watches, an alarm reads the chain: every 5 s when the indexer has been quiet for 2 min, every 60 s otherwise. Chain values are absolute and overwrite drift. The room is display only: nothing reads it to decide payouts.
7. **Limits.** 20 inbound messages per socket per minute (extra ignored; past 60, the socket is closed with 1008), 1 KB max, zod-validated, unknown types ignored. 2,000 sockets per room. Presence at most every 5 s. Pending tickets drop after 90 s.
8. **Client.** `VaultRoomClient` (framework-free, no zod at runtime): equal-jitter exponential backoff (0.5 s → 30 s), polling after 4 failures, offline/online handling, 25 s heartbeats with a 50 s silence timeout, and an `onStale` callback. React: `useVaultRoom(pool, { apiOrigin })` returns `{ status, snapshot, lastEvent, serverOffsetMs }`.

## Consequences

- An idle watched vault costs nothing until something happens (hibernation plus free auto-responded pings). The 5 s fallback keeps a room awake, so it costs about 3,600 GB-s per 8 watched hours. Production needs the indexer healthy so rooms stay in 60 s mode (budget in the research note).
- **Deployed Workers can't read chain without `RPC_URL`.** Public devnet RPC answers 403 to Workers (`CF-Worker` header). HUMAN-NEEDED H1 marks Helius as required.
- Account decoding is duplicated in `realtime/chain.ts` until platform-core's shared decoders land (marked TODO).
- The same room pattern (hibernating sockets, seq ring, alarm) is the template for `ChatRoom` (Wave 3) and `TournamentRoom` (Wave 4).
- Changing a message shape later needs a new `v` in `hello`. Additive optional fields don't.
