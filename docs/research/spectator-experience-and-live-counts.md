# Spectator experience and live counts

Written 2026-12-06 by workstream spectator-events. Code: `workers/platform/src/spectate/`, `packages/shared/src/spectate.ts`, `app/src/features/spectate/`. Decision: [ADR 0025](../adr/0025-spectator-and-community-challenges.md).

## The problem

Roadmap Part 3.7 asks that anyone, signed in or not, can watch a vault: see how many are playing, which way the crowd leans, the result reveal, and chat. A link to a vault must work for a person with no wallet. It has to cost almost nothing on the free plan, and it must not leak who is playing.

## What watchers want (from live-event products)

- Twitch, Polymarket and betting exchanges all show the same four things first: a **clock** (time to lock), a **size** (pot, players), a **lean** (what the crowd thinks), and a **moment** (the reveal). Chat and reactions come second.
- A spectator view that is empty before anything happens feels dead. Showing the last few settled vaults with their reveal keeps the page alive between rounds.
- Watchers share the link at the exciting moments: the lock and the reveal. The page must make sense with no session and no wallet.

## Presence count vs aggregate count

- **Presence** (sockets connected) is already in `VaultRoom` as `watchers`, throttled to one broadcast every 5 s. It is cheap and says "people are watching".
- **Players** (distinct wallets with a ticket in the round) is what Part 3.7.03 means by participation. It comes from the indexer's `tickets` table: `COUNT(DISTINCT owner)`. A hidden-wallet player counts like everyone else: the number is shown, no list is.
- Both are public numbers, never wallet lists.

## Privacy of counts at low volume

A crowd percentage with 1 or 2 tickets tells everyone what one person picked, and a wallet can be recognised by its own post ("I'm all in on SOL up"). Rules used here:

- No per-call lean until the round has **at least 10 tickets and at least 3 distinct players**. Below that the API returns `lean: null` and the app says "Waiting for more calls".
- Lean is shown as a share of YES per call, rounded to 1%, from the round's `pick_counts` (never from per-ticket reads).
- Totals include hidden-wallet players. No named list of players exists on the spectator page at all.
- Differential-privacy noise is not needed: the count thresholds are the standard "small cell suppression" used by statistics offices, and every number is already public on chain.

## Cost on the free plan

- Spectators read one cached snapshot (30 s per isolate) and then ride the existing `VaultRoom` socket read-only. Same for everyone, so cost does not grow per viewer.
- Cloudflare Durable Objects free plan: 100,000 requests a day, 13,000 GB-s, incoming WebSocket messages billed 20:1, idle hibernating objects not billed for duration (checked 2026-12-06 on developers.cloudflare.com/durable-objects/platform/pricing). A read-only viewer sends a ping every 25 s, which the runtime auto-answers and is not billed. One viewer costs about 1 request (connect) plus a handful of billed messages.

## Alternatives rejected

- Counting per viewer in D1: a write per view blows the 100k writes a day.
- Showing live per-wallet picks: exposes players and invites copy-trading before lock.

## Sources

- Cloudflare Durable Objects pricing and limits, fetched 2026-12-06.
- docs/research/crowd-wisdom-statistics.md (consensus thresholds), docs/research/ranking-small-samples.md.
- Small cell suppression: US Census Bureau disclosure avoidance practice (min cell sizes of 3 to 10).
