# Brief: realtime (Wave 1)

Read `AGENTS.md` first. Tracker rows: workstream `realtime` (Part 11.2, Project 03; also fixes the "real-time pot" gap from Part 2.4).

## Goal
Live vaults: the pot, new tickets, crowd split and presence push to every open browser within seconds. The app stops polling `/state` every 4 s, which would also burn the D1 free quota once the read model is used.

## You own
`workers/platform/src/realtime/` (the `VaultRoom` DO and protocol), `packages/shared/src/realtime.ts` (message types + zod), a framework-free client in `packages/shared/src/realtime-client.ts`, and a React hook `app/src/lib/useVaultRoom.ts` (a new file only; `app-foundation` wires it into screens). Add `/api/v1/vaults/:poolId/live` (the WebSocket upgrade) as `src/routes/realtime.ts` plus one mount line.

## Build
1. **One `VaultRoom` per pool:**
   - Use WebSocket hibernation (`acceptWebSocket`, `webSocketMessage`, `webSocketClose`, attachments for per-socket state).
   - Messages:
     - `hello` → `snapshot` (pot, carry, open rounds, pick_counts, recent tickets, server time for countdown sync)
     - server pushes: `ticket` (new ticket; feeds the per-ticket "new" marker gap), `pot` (delta + total), `crowd` (updated pick counts / per-call YES %), `round` (opened / locked / settled / voided, with the result mask), `presence` (watcher count, throttled)
     - `ping`/`pong` heartbeats
   - Every server message carries a monotonically increasing `seq`. The client resumes with `lastSeq`, and the DO keeps a short ring buffer in SQLite storage to replay. If the gap is too large, it sends a fresh snapshot.
2. **Inputs (no polling while nobody watches):**
   - `POST /event` from the indexer (shared event envelope)
   - `POST /event` from the `/relay` route right after a ticket is sent: an optimistic "pending" ticket, confirmed later by the indexer
   - **Fallback:** while at least one socket is connected, a DO alarm checks chain state every ~5 s. It stops when the room is empty. Budget this against the DO free limit (100k requests/day; incoming WebSocket messages count 20:1) and write the math in your research note.
3. **Client:** reconnects with jittered exponential backoff, goes back to HTTP polling after N failures, detects offline/online, and calls an `onStale` callback. React hook returns `{ status, snapshot, lastEvent }`.
4. **Rate limits:** cap inbound messages per socket. Ignore unknown types. Validate with zod.

## Done when
- Tests (Workers pool): two clients get the same ordered events; reconnect with `lastSeq` replays missed events; a large gap gets a fresh snapshot; a malformed message is ignored; the alarm stops when the room empties.
- A local demo (`wt run`) shows two browser tabs updating within 2 s of a ticket buy.
- Research notes: WebSockets vs SSE vs polling; Durable Objects consistency + hibernation; ordering, heartbeats, backpressure. ADR: realtime protocol. CURRICULUM rows for 13.6 and 13.7 (Durable Objects) filled.
