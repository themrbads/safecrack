# Running more than one pool: crank and RPC cost

Written by the vault-modes workstream, 2026-12-04. The question: how many extra mode pools can run at once on free tiers?

## Who reads the chain, and how often

| Reader | Where it runs | RPC | Per extra pool |
|---|---|---|---|
| Crank (`ops/crank.mjs`) | Railway (Node) | `RPC_URL`, else public devnet | every tick: 1 pool read, ~1–4 round reads, plus the transactions it sends |
| Game API `/game/state?pool=` | Worker | Helius (`RPC_URL`; public devnet answers 403 to Workers) | only while someone has that vault open: ~5 reads per 3 s per isolate |
| Indexer | Worker cron / Helius webhook | Helius | close to zero: it follows the **program's** signatures, so a new pool adds transactions to decode, not addresses to poll |
| Modes API `/modes` | Worker | none (D1, one batch per isolate per minute) | none |

## Numbers

Helius free plan (helius.dev/pricing, read 2026-12-04): **1M credits a month, 10 requests a second, 1 credit per standard RPC call**, `sendTransaction` 1 a second, `getProgramAccounts` 5 a second.

Crank, one pool, ticking every 10 s with about 6 reads a tick:

- main pool: 8,640 ticks a day × 6 ≈ **52k reads a day ≈ 1.56M a month**. That alone is over the Helius free month.
- a mode pool ticked every 3rd tick (`MODE_EVERY_TICKS = 3`, every 30 s): ≈ **17k a day ≈ 520k a month**.
- three mode pools: ≈ 1.56M a month more.

Transactions per pool: a 15-minute pool sends about 4 a round (open, start price, end price, settle) plus claims, so ~400 a day; a 5-minute pool ~1,200. Fees are devnet SOL from the ops key.

### SOL: the rent of an open round is the real cost (added after review, 2026-12-04)

A `Round` account is 317 bytes including the 8-byte discriminator, so `open_round` costs **about 0.0031 SOL of rent** (`getMinimumBalanceForRentExemption(317)`), and the program never closes rounds, so it is never returned. Fees (about 4 transactions at 5,000 lamports) are under 5% of that.

| Pool | Rounds a day | SOL a day | SOL a month |
|---|---:|---:|---:|
| 15 min, always open | 96 | 0.30 | 9 |
| 5 min, always open | 288 | 0.89 | 27 |
| 1 hour, always open | 24 | 0.074 | 2.2 |
| three 5-minute pools | 864 | 2.7 | 80 |
| an empty pool, one round per 2 h | 12 | 0.037 | 1.1 |

Devnet airdrop is closed, so this can't be refilled, and the same wallet pays the classic game's crank. Hence the three guards of [ADR 0012 F](../adr/0012-vault-modes-mapping-and-pool-cap.md): the schedule, a demand gate (a played pool opens every round; an unplayed funded pool one an hour; an empty one one per 2 hours), and a balance floor (`MIN_OPS_SOL`, default 2: below it no mode rounds open, settling and refunds go on). The remaining worst case is three played 5-minute pools, about 2.7 SOL a day.

## What this means

1. **The crank should not spend Helius, and must survive public limits.** Node is allowed on public devnet RPC (only Workers are blocked). Public devnet has been documented at about 100 requests per 10 s per IP and 40 per method (see Sources: **not re-checked**); the main pool plus three mode pools on the same tick is ~24 requests per 10 s, inside that on paper. But the fee relayer shares the Railway process and IP, so a 429 on the public endpoint could hit a player's ticket. So (ADR 0012 G): the crank takes `RPC_URLS="public,helius"` and fails over on a 429 (`ops/rpc-failover.mjs`); the relayer keeps its own single `RPC_URL`; the soak (`scripts/rpc-soak.mjs`, read-only) runs before the Railway env is touched. Helius stays the second endpoint, so it only spends credits when the public one is limited.
2. **Mode pools tick every 30 s.** A round lasts at least 5 minutes and the price window is at least 10 s on chain (mode pools use 180 s), so a 30 s tick still records prices inside the window and settles within a minute of the end.
3. **At most 3 live mode pools** (`MAX_LIVE_POOLS = 3` in `workers/platform/src/modes/registry.ts`; the admin status flip refuses a 4th). That keeps the crank at ~4 pools and the Worker's per-pool state cache at 4 entries.
4. **The Worker's `/state` reads are the real limit, for every pool.** One open tab costs ~5 reads per 3 s per isolate, so a pool watched all day uses ~144k Helius credits. This is the same for the main pool today. The fix is the planned D1 read model (`GameReads` has the seam for it); until then a mode vault only costs while someone has it open.
5. **D1**: the registry is read once a minute per isolate (3 queries in one batch) and written only by admin status flips. Far inside 5M reads / 100k writes a day.

## Alternatives

- One crank process per pool: more processes, same RPC use. Rejected.
- Moving the crank to a Worker cron now: that is the `crank-cloudflare` workstream (Wave 7), and would put crank reads on Helius, which the numbers above can't afford without the D1 read model. Not now.
- A paid RPC: not allowed ($0 rule).

## Sources

- Helius pricing and FAQ, https://www.helius.dev/pricing (read 2026-12-04).
- Solana public RPC limits, https://solana.com/docs/references/clusters. The page answered 429 when I tried to re-read it on 2026-12-04; the figures above (100 per 10 s per IP, 40 per 10 s per method) are the long-standing documented ones. Re-check before relying on them.
- `ops/crank.mjs` (tick loop), `workers/platform/src/lib/game/reads.ts` (3 s cache), `workers/platform/src/indexer/`.
