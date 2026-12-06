# Research: moving the crank from Railway to Cloudflare Workers

Written 2026-12-06 for workstream `crank-cloudflare` (tracker F11.7.01 to 06, P06.01 to 09). Decision: [ADR 0022](../adr/0022-crank-on-workers.md). Read with `ops/crank.mjs` (the Railway crank this replaces) and [multi-pool-crank-cost.md](multi-pool-crank-cost.md).

## The problem

`ops/crank.mjs` is a Node loop on Railway. It opens rounds on schedule, records two Pyth prices per round, settles or voids, and pays every ticket so nobody has to come back and claim. Railway's trial credit ends about 3 Jan 2027 and the rule is $0, no card. The classic game stops the moment the crank stops, so the replacement has to be proven in shadow mode first and switched over with a rollback.

## What the crank really does (so the Worker copies it exactly)

| Step | Old code | What it needs from chain |
|---|---|---|
| Open | `openDueRounds`: ids `nextRound ..` while `lock - now <= 2 * roundSecs`; mode pools only inside `roundAllowed`, `canOpen`, `mayOpenRound` | Pool (`firstLockTs`, `roundSecs`, `nextRound`, `carry`), last 4 rounds for activity |
| Price | `recordPrice(phase)` once `now >= lock` (start) and `now >= end` (end), only until `window + 30 s` | Open rounds, each price point's `publishTs` |
| Close | oldest open round only, once `now >= end`: `settle` if all price points exist, `void_round` if a price window was missed | Round fresh state |
| Pay | `claim` per ticket of a closed round (plus an idempotent ATA for the poster) | Tickets of the round |
| Sweep | every 30 ticks (5 min): all tickets whose round is not open | Ticket list |

The old crank polls every 10 s and reads whole pools with `getProgramAccounts`. That is fine on a VM with a 1M-credit Helius key and a public endpoint to fail over to. It is not fine on Workers.

## Cloudflare limits that shape the design (read 2026-12-06)

Sources: [Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/), [Workflows Workers API](https://developers.cloudflare.com/workflows/build/workers-api/), [sleeping and retrying](https://developers.cloudflare.com/workflows/build/sleeping-and-retrying/), [DO alarms](https://developers.cloudflare.com/durable-objects/api/alarms/), [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).

### Workflows (Workers Free)

| Limit | Free value | What it means for us |
|---|---|---|
| CPU per step | 10 ms | One step = one small job: a read, a decode, one signed send. No batch loops inside a step. |
| Wall time per step | unlimited | Waiting for a confirmation is fine. |
| Steps per instance | 1,024 | A round needs about 6 fixed steps plus one per claim batch. Cap claim batches per run at 10. |
| `step.sleep` | up to 365 days | Sleeping until lock and end is free. A sleeping instance does not count toward concurrency. |
| Executions per day | 100,000 | We start under 1,000 a day. |
| Concurrent instances | 100 | One per live round: a handful. |
| Instance creation | 100 per second | No issue. |
| Subrequests per instance | 50 per request | Each wake of an instance after a sleep starts a fresh request. Claim steps are grouped, with a short `step.sleep` after every 8 batches so one run never needs more than 50 fetches. **Unverified:** whether the 50 resets per step or per wake. The shadow run measures it (the status page counts subrequests per run). |
| Completed state kept | 3 days | An id stays used for 3 days. |
| Instance id | 100 chars, `^[a-zA-Z0-9_][a-zA-Z0-9-_]*$` | **No colon.** The brief's `pool:round` becomes `pool_round`. |

- `create({ id })` **throws** when the id is already used (`instance.already_exists`). `createBatch` returns per-entry errors `10405` (exists). `get(id)` throws for an unknown id. So "one workflow per round" is enforced by the platform: catch the already-exists error and treat it as success. A finished id cannot be created again for 3 days. `restart()` reruns it. The sweep uses a fresh id `pool_round_s<window>` instead.
- `step.do` defaults: 5 retries, 10 s delay, exponential, 10 minute timeout per attempt. `NonRetryableError` ends the instance at once (use it for "low balance" and "bad config", no retry storm). A step that exhausts retries leaves the instance `errored`; wrap in try/catch to continue.
- `step.sleepUntil(date)` throws if the date is already past when the sleep starts, so every use is guarded with `if (ts > now)`.
- Step results are persisted (max 1 MiB), so a re-run returns the saved value instead of re-running the side effect. Our steps also re-read chain first, so even a replay after a lost result is harmless.

### Durable Object alarms

- One alarm per object. `setAlarm` overrides the existing one. `alarm()` never runs twice at once for one object.
- At-least-once: a throwing `alarm()` is retried with exponential backoff from 2 s, up to 6 times, then dropped. The docs say to catch, log and set a new alarm so a long outage cannot exhaust the retries. The loop does that, and a cron trigger calls `ensureAlarm()` every minute as a dead-man revival.
- Free budget: 100,000 requests a day (alarm calls count), 13,000 GB-s, 100,000 SQLite rows written a day (each `setAlarm` is one row). A 60 s heartbeat is 1,440 wakes a day, so about 1.5% of the request budget; lease renewal plus alarm write is about 3,000 rows (3%).
- Timing precision is not documented. We never depend on it: the loop wakes early and the planner decides from the real clock.

### Where signing fits in 10 ms

`workers/platform/src/lib/solana/hot-key.ts` already signs relayed tickets with `@solana/kit` and WebCrypto Ed25519 inside a request. One Ed25519 signature is a native call (tens of microseconds). The cost that matters is JSON parsing the RPC answer and decoding accounts, so the loop reads with `getMultipleAccounts` and `dataSlice` where it only needs a header, and never decodes more than it uses. A claim batch step is: one `getMultipleAccounts` (tickets still open), build, sign, `sendTransaction`, a short confirmation poll. That is 3 to 5 subrequests and well under 10 ms of CPU. **CPU on the real isolate is measured, not guessed:** the runbook has a gate (p99 under 8 ms per step in Workers Logs during the 48 hour shadow run).

## RPC from Workers

- `api.devnet.solana.com` answers 403 to any request carrying the `CF-Worker` header, which workerd adds to every outbound fetch. Checked again today with `curl -H 'CF-Worker: example.com'`: 403. So the primary stays Helius.
- Helius free plan (docs, 2026-12-06): 1M credits a month, 10 RPC requests per second, `getProgramAccounts` 5 per second, **`sendTransaction` 1 per second**. The send limit is why a claim batch carries several tickets and why steps pace themselves.
- Other free, no-card devnet endpoints, tested today with the `CF-Worker` header:

| Endpoint | Account needed | Accepts Worker traffic | Limit | Verdict |
|---|---|---|---|---|
| `https://solana-devnet.api.onfinality.io/public` | none | yes (200 with the header) | 1 request per second, 1,000 a day (`x-ratelimit-limit-*` headers) | Emergency read fallback only |
| `rpc.ankr.com/solana_devnet` | free API key | yes | key required (returned "Unauthorized") | Free key, no card: optional, in HUMAN-NEEDED |
| Alchemy (Solana devnet) | free account, no card | not tested without a key | 30M compute units a month, 15 requests per second | Best second endpoint; needs Heris to create a key |
| `solana-devnet.drpc.org` | none | answered 400 to a bare `getHealth` | not tested further | Skip |
| QuickNode | account | n/a | 30-day trial only, then off | No (trial, not free forever) |
| Triton | prepaid deposit | n/a | no free tier | No |

`RPC_URLS` is therefore a secret list: Helius first, then an Alchemy or Ankr key if Heris adds one, then the OnFinality public endpoint as a last-resort read-only fallback (its 1,000 a day is enough to keep seeing state and send a rescue transaction). It is only used on 429, 403, 5xx or timeout. `sendTransaction` goes to the endpoint that supplied the blockhash and is resent once on another.

## Monthly Helius credit budget (target under 300k of the shared 1M)

The platform's indexer and `/state` already share the same key, so the crank gets at most 300k credits a month. Every call below is one credit (Helius charges 1 credit for standard calls; `getProgramAccounts` costs more, so the design avoids it on the hot path).

| Source | Calls per day | Per month |
|---|---|---|
| Idle heartbeat (every 60 s) | 0: it only reads the DO's saved "next due time" and D1 | 0 |
| Due wake: one `getMultipleAccounts` (pools, open rounds, ops key, recent rounds) | about 400 (one per lock, end, price window, open slot across the live pools) | 12,000 |
| Audit read every 5 min (catches D1 or state drift) | 288 | 8,640 |
| Sends: blockhash + send + about 2 status polls per transaction; about 6 transactions per round with 3 live pools of 15 to 60 minute rounds | about 1,500 | 45,000 |
| Claim ticket lists: one `getProgramAccounts` (dataSlice 0) per closed round, about 150 rounds a day, charged at an assumed 10 credits | 1,500 | 45,000 |
| Sweep (D1 unpaid candidates, `getMultipleAccounts`) every 5 min | 288 | 8,640 |
| **Total** | about 4,000 | **about 120,000** |

That is 12% of the free key, with room for 2x more rounds. The old crank, polling every 10 s, used about 260k credits a month on the same pools before any mode pool existed. The numbers get checked against the Helius dashboard during the shadow run (the status page reports the crank's own call count per endpoint).

## Reading state cheaply

1. **Stage 1, no RPC.** The DO keeps the planner's `nextDueAt` from its last chain read. A heartbeat wake before that time only renews the lease and re-arms the alarm.
2. **Stage 2, one read.** When something is due, or every 5 minutes as an audit, the loop reads D1 for which rounds are open and which are the latest four per mode pool, then makes **one** `getMultipleAccounts` (up to 100 keys): every pool, every open round, the ops account (balance for the `MIN_OPS_SOL` gate) and the recent rounds. D1 only supplies *which addresses to read*. Chain answers decide every action. If D1 is empty or broken, the loop falls back to walking `prev` from `pool.lastOpened` like the old crank.
3. **Stage 3, before sending.** Each step re-reads the one account it is about to change (round) and returns early if the effect has already happened. Every instruction here is permissionless and checked by the program, so a duplicate send fails harmlessly.
4. Stale answers: an RPC reply carries `context.slot`. The loop keeps the highest slot seen per account and ignores an answer older than what it already saw (an endpoint that fell behind after a failover).

## Encoding instructions without Anchor

`open_round`, `record_price`, `settle`, `void_round`, `claim` are fixed shapes in `idl/safecrack.json`: an 8-byte discriminator, then Borsh arguments (`u64, i64, i64` / `u8` / none), and an ordered account list with writable and signer flags. The Worker builds them with `@solana/kit` codecs and the discriminators from the IDL, and decodes accounts with the decoders already in `packages/shared/src/accounts.ts` (so `idl-coder.ts`, which is for events, is not needed). Equality with Anchor is proven by committed golden vectors: `scripts/crank-golden.mjs` builds each instruction with `@anchor-lang/core` (the same call the Railway crank makes) and writes `workers/crank/test/fixtures/anchor-instructions.json`; the Worker test encodes the same inputs and compares bytes and account metas. An optional account that is omitted (`feed1`, `poster_token`) is encoded the way Anchor does it: the program id in that slot.

## Single-writer safety

Two cranks signing at once is harmless for money (the program checks everything) but wastes fees and could confuse the parity report. Three layers, all tested (details in the ADR): one DO name plus a lease row in D1 (`holder`, `epoch`, `expires_at`); Workflow ids unique per round; and signing is refused while a transaction from the ops key that did not come from this Worker landed in the last 3 minutes.

## Alternatives rejected

| Option | Why not |
|---|---|
| Cron Trigger only, no DO | Cron has 1-minute grain and no state. Price windows are about 30 to 60 s, so a late or skipped minute risks a void. Kept only as the revival ping. |
| Workflows only, no DO loop | Nothing would open the next round or find stragglers: someone has to create instances. |
| Queues as the work queue | 10k operations a day shared with the indexer. A queue also cannot sleep until lock time. |
| Another free VM host (Fly, Render, Oracle) | Needs a card or has the same trial-credit problem. Breaks "everything on Cloudflare, one deploy". |
| Run `ops/crank.mjs` on Heris's laptop | Documented fallback only. Not a service. |

## How it fits Safecrack

The program stays the source of truth. The crank is stateless in the sense that matters: everything it knows is read from chain (D1 only as an address hint). Shadow mode writes the plan to D1 and sends nothing, needs no secret, and is compared with what Railway actually did on chain by `scripts/crank-parity.mjs`.

## Open questions the shadow run answers

1. Does the 50-subrequest cap reset per step or per wake? (status page: subrequests per instance run)
2. Real CPU per step on the isolate (Workers Logs).
3. Is Helius `getProgramAccounts` with `dataSlice` cheaper than the assumed 10 credits? (Helius dashboard)
4. Alarm drift: seconds between the planned wake and the real one.
