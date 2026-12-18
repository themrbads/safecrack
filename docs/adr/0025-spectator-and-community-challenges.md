# 0025. Spectator snapshot and cache, reactions transport, community challenge scoring

- Status: accepted (2026-12-06)
- Decides: roadmap Parts 3.7 and 5.5 (tracker rows F3.7.01 to 09, F5.5.01 to 14)
- Deciders: spectator-events workstream, under ADR 0001 (free tiers only), ADR 0002 (D1 read model, chain owns money), ADR 0005 (realtime vault protocol), ADR 0013 (safety)
- Research: [spectator-experience-and-live-counts.md](../research/spectator-experience-and-live-counts.md), [reactions-at-scale-on-durable-objects.md](../research/reactions-at-scale-on-durable-objects.md), [community-challenge-design.md](../research/community-challenge-design.md)
- Note: the brief asked for three ADRs; `wt claim adr` gives one number per task, so the three decisions are sections of this one.

## Context

Spectators are the cost risk: the Durable Objects free plan allows 100,000 requests a day (incoming WebSocket messages count 20 to 1). Community challenges move no money, so D1 is the source of truth, but they must read the indexer's `tickets` and `rounds` without scanning them.

## 1. Spectator snapshot and cache

- `GET /api/v1/spectate/:target` answers for a **round address** or a **pool address** (a pool means "its newest open round, else its newest settled one"). No session is needed. Flag `FEATURE_SPECTATOR === "on"`, else 404.
- One object, the same for every viewer, built from `rounds`, `pools` and one `COUNT(DISTINCT owner)` over `tickets` of that round, and cached 30 s per isolate (a `Map`, since the Cache API does nothing on `*.workers.dev`). A viewer never causes a write.
- **Crowd lean** is the YES share per call from the round's `pick_counts` (`insights/crowd.ts splitOf`). It is returned only when the round has at least **10 tickets and 3 distinct players**; below that `lean` is `null`. Totals include hidden-wallet players; the response holds numbers only, never a wallet or a list of players.
- Reveal: when a round is settled the response carries the result mask, each call's verdict, the pot, the winners count and the share. Recent reveals are the last 3 settled rounds of the pool.
- Live updates ride the existing `VaultRoom` socket (`/api/v1/vaults/:pool/live`); the app polls the snapshot every 20 s as the fallback and always when the socket is refused. The chat for comments is the existing `vault:<roundAddress>` room, read by signed-out viewers.
- Measured budget: a read-only viewer costs 1 request for the connect. Heartbeats are answered by the runtime and not billed. Even 2,000 viewers on one vault, each connecting once, is 2% of the day's 100,000. The snapshot is at most 2 D1 reads per 30 s per isolate, whatever the audience.

## 2. Reactions transport

- Chosen: an additive `react {emoji}` client frame and an aggregated `reactions {counts}` server frame on the **existing `ChatRoom` Durable Object**, for `vault` and `tournament` rooms only.
- Six fixed emoji (`SPECTATE_EMOJI` in `packages/shared/src/spectate.ts`), 1 per second per socket (extra ones dropped without a strike), signed-in sockets only, counts per window capped. Reactions live in the room's memory and are **never stored**. Counts are broadcast at most once per 5 s window: the first reaction of a window moves the room's alarm to now plus 5 s, and the alarm sends one frame and clears the window.
- Rejected: a separate reactions DO (a second socket per viewer and a second object per round), reactions as chat messages (stored, spam in the transcript), KV counters (1,000 writes a day).
- Flag off (`FEATURE_SPECTATOR`): the frame is ignored and nothing is scheduled.

## 3. Community challenge scoring

- Pure `scoreChallenge()` in `packages/shared/src/community-challenges.ts`. A participant qualifies after **at least 3 rounds** (5 for `five_vault`). Their score is calls right divided by calls counted. A side's score is the mean of its **top 10** qualifying participants. A side with **fewer than 5** qualifying participants is **unranked**. A gap under 0.005 is a tie, broken by the side with more qualifying participants, then more rounds, else a declared tie.
- Only the first ticket a player buys in a round counts (a player stacking tickets does not weigh more). Camp challenges count only the legs on the camp's asset; legs switched off never count. Tickets that are linked (wash) tails under ADR 0011 (`board_flags`) count zero.
- Tracking is a cron job `communityChallengesJob`, every 5 minutes. Per live challenge it reads the next page of settled tickets of participants after a keyset cursor `(closed_at, round, ticket)` and, **in one D1 batch**, adds the page to each participant's tallies, moves the cursor and rewrites the standings. A tick cut off before the batch changes nothing, so the next tick repeats the page exactly (no double count).
- Closing: the job marks the challenge `final` and stores the result once, using `INSERT ... ON CONFLICT DO NOTHING` on the status change. The announcement, notifications, progression events and the winner's activity row go out afterwards in pages with idempotent keys (`cc:<id>:<what>`), so a retried tick never sends twice.
- Authority: only the owner or an admin of a community (`communityRole` is `owner` or `admin`; mods do not) creates a challenge for it or accepts an invitation for it. Challenges are for **public, live communities** only; private ones are refused so a challenge can never reveal who belongs to a private community. Participants must be active members of their side's community. One camp per wallet per challenge.
- Creation limits: 2 a day and 3 live per community, 1 to 30 days, invitations expire in 3 days. No money moves.
- Public numbers are counts and rates. Named lists carry profile cards only; hidden wallets show as "Hidden player" and are never serialised.
- Flag `FEATURE_COMMUNITY_CHALLENGES === "on"`; off means 404 and the job does nothing.

## Build notes (added while building)

- **Tracker cursor is `closed_at:address`, not `lock_ts`.** A round can settle after a round that locked later. Scanning by settle time (with a 60 s lag) means a late settle is still seen. It uses the existing `idx_rounds_state_closed` index, and a window never reads rounds from before it started.
- **A page is applied in one D1 batch.** The tally update only matches while `cc_challenges.cursor` still holds the value the page was read at, and the cursor moves in the same batch. A cut-off or overlapping tick therefore can't count a round twice (tested).
- **Cost.** One tick touches one challenge: about 6 to 8 D1 calls and 10 rounds. Standings are only recomputed when a page had rounds. Every 5th minute with 3 live challenges is far below the free 5M reads a day.
- **Result post reuses `announce()`** from communities, so it uses their per-day notification cap instead of a new fan-out. The `announced_at` flag is claimed first, so a result is posted at most once per challenge (a post that fails is logged, not retried).
- **1-hour grace.** A challenge turns `final` one hour after its window ends, so every vault in the window has settled.
- **Entering before joining doesn't count.** Only tickets entered after a player joined are scored, which keeps a late join from claiming vaults already played.
