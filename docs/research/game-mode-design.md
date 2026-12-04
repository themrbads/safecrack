# Game mode design and difficulty balance

Written by the vault-modes workstream, 2026-12-04. Covers roadmap 3.1 (special vault modes) and the curriculum rows on game loops, competitive balance and probability.

## The problem

Safecrack has one loop: every 15 minutes, five yes/no calls, a 5 play-USDC ticket, and perfect tickets split the pot. Twelve "modes" are meant to give players a reason to come back, without a second game engine and without changing the live pool. A mode is useful only if it **feels different** (fewer calls, one coin, longer rounds, a bigger pot, a theme) and its **odds are what the card says**.

## How a mode is built (one rule)

A mode is just **another pool** created with the same `create_pool` instruction, with its own legs, stake, round length and feeds. The program already pays per pool, so a mode never touches the main pool's money or results. Everything that isn't on chain (title, colours, schedule, sponsor name) is display data in the `vault_modes` D1 table. The exact mode-to-program table is in [ADR 0012](../adr/0012-vault-modes-mapping-and-pool-cap.md).

## What the live data says about difficulty

I pulled the 24 settled classic rounds from staging (`GET /api/v1/vaults`, 2026-12-04). That is a small sample, so treat these as rough:

| Classic call | "Yes" share |
|---|---:|
| SOL ends higher | 0.38 |
| BTC ends higher | 0.54 |
| SOL beats BTC | 0.46 |
| SOL moves more than 0.17% | **0.88** |
| BTC moves more than 0.13% | **0.83** |

- 9 different results in 24 rounds; result entropy about 2.8 bits (5 fair coins would be 5 bits).
- The two "moves" calls are almost always yes, so the classic vault is easier than "1 in 32". A ticket that picks the likelier side of every call wins about **13%** of the time (0.62 × 0.54 × 0.54 × 0.88 × 0.83).
- Size of a 15-minute move on the devnet Pyth feeds, in basis points:

| | 25% | 50% | 75% | 90% |
|---|---:|---:|---:|---:|
| SOL | 29.5 | 48.9 | 77.5 | 103.3 |
| BTC | 22.6 | 55.0 | 82.1 | 145.5 |

So a "moves more than X" call is a coin flip when X is near the median (about 50 bps), and a near-certain yes at 13–17 bps.

## How each mode is tuned

| Mode | Calls | Best-ticket win chance (rough) | Why it feels different |
|---|---|---:|---|
| Classic | 5 | ~13% | the main game |
| Starter (beginner) | 3 live, 2 off | ~18% (1 in 8 if fair) | fewer decisions, 1 play-USDC ticket, hints shown |
| High difficulty | 5, moves at the median | ~4.5% | every call is close to a coin flip, so pots roll over and grow |
| SOL only / BTC only | up + 4 nested "moves more than" bands | ~15% | one coin; the move thresholds sit at the 25/50/75/90% marks, so the 4 move calls really ask "how big is the move" |
| Multi-asset | beats, two ups, moves at the 25% mark | ~10% | both coins, more even calls than classic |
| Weekend mega | classic calls, 1-hour rounds, no valve | as classic | bigger moves, a pot seeded with `fund_pot`, open Fri 18:00 to Sun 23:59 UTC |
| Event, themed, limited-time, community, tournament, sponsored | classic calls by default | as classic | a window, a colour and copy, a tag, or a proven sponsor |

Notes:

- **Nested bands in single-asset vaults.** "Moves > 30", "> 50", "> 80", "> 100" can't be "no, yes" in that order, so only 5 of the 16 move combinations can happen, and 10 of the 32 tickets (up or down, times 5) can ever win. The ticket builder does the implication for the player (yes on a bigger band sets the smaller bands to yes, no on a smaller band sets the bigger bands to no) and says so, so nobody pays for a ticket that cannot win (ADR 0012 I). The program still accepts the other 22 from another client; they simply never win, and the 32-slot pick counter still works.
- **Off calls stay "no".** The program fixes an off call's result bit at 0 and rejects any ticket that says yes to it (ADR 0004 A). The app pins those picks to no and dims the rows.
- **Pot growth.** Harder vaults roll over more often. The valve (pays the best score after N rollovers) is set per pool: 12 for high difficulty so the pot can grow but still pays out, 0 (off) for the weekend vault because it closes on Sunday anyway.

## Responsible design checks

- Every mode is play-USDC on devnet. No mode changes who gets paid: payouts are the program's, per pool.
- A mode never changes a round that is already open. Schedules only decide whether the crank opens the next round.
- Sponsor labels show only when an indexed `PotFunded` event proves that wallet put money in the pot.
- Copy says the real odds plainly (calls, ticket price, round length) on each card.

## Alternatives considered

- **More legs per round** (7 or 10 calls) for high difficulty: needs a new `Pool` layout (`legs` is a fixed array of 5). Rejected for now; thresholds give the same effect.
- **Changing odds with a fee or multiplier**: the pot is pari-mutuel (winners split it), so there is no house edge to tune. Rejected.

## Sources

- Staging API `GET https://safecrack-staging.playsafecrack.workers.dev/api/v1/vaults` and `/api/v1/vaults/:id`, read 2026-12-04.
- `programs/safecrack/src/state.rs` (`Leg`, `LEG_OFF`, `MAX_FEEDS`), ADR 0004.
- Schell, *The Art of Game Design* (2019), chapters on balance and probability; Adams and Dormans, *Game Mechanics: Advanced Game Design* (2012), on internal economies and feedback loops.
