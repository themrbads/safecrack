# 0022. The crank runs on Cloudflare Workers (lease, flags, cutover)

- Status: accepted (2026-12-06)
- Decides: tracker F11.7.01 to 06 and P06.01 to 09; supersedes the "crank hosting: Railway" row of ADR 0001
- Research: [crank-on-workers.md](../research/crank-on-workers.md)

## Context

The game only works while something opens rounds, records prices, settles and pays. That something is `ops/crank.mjs` on Railway, whose free trial ends about 3 Jan 2027. We need the same job on Cloudflare at $0, with no gap, and a way back.

## Decisions

1. **A separate Worker `safecrack-crank`** (`workers/crank/`), not part of `safecrack` (the platform Worker). The platform's cron already runs against the 50-subrequest and 10 ms limits of one invocation, and the crank holds a signing key. Separate code, secrets and deploys keep the key away from the request-serving Worker. It binds the same D1 database (read model) and the `EVENTS` queue is not used (see 6).
2. **One `CrankLoop` Durable Object** (`idFromName("crank")`, SQLite-backed). Its alarm wakes at most every 60 s, earlier when a round event is due. Most wakes cost no RPC: a stage-1 check against the saved `nextDueAt`. When something is due, or every 5 minutes, it reads chain once (`getMultipleAccounts`), runs the pure planner and acts. An alarm that throws is caught, logged and re-armed. A cron trigger (`* * * * *`) calls `ensureAlarm()` as a dead-man revival.
3. **One `RoundLifecycle` Workflow instance per round**, id `${pool}_${roundId}` (Workflow ids cannot contain a colon). Steps: sleep until lock, record start price, sleep until end, record end price, settle or void, pay tickets in batches. The loop creates instances; if the id exists (`instance.already_exists`) that is success. The sweep uses a fresh id `${pool}_${round}_s${window}`. The loop does the opening itself (no round exists yet) and also covers any step a workflow missed, so a failed workflow never strands a round.
4. **The planner is pure** (`packages/shared/src/crank-plan.ts`): `planActions(snapshot, now, config)`. It is the only place that decides what to do, and shadow and live mode use the same function. It imports `modes.ts` for schedules and gates. A second function, `nextDueAt`, tells the loop when to wake.
5. **Flags** (`=== "on"` only, off in every env of `wrangler.jsonc`): `FEATURE_CRANK_SHADOW` plans and records to `crank_shadow_log`, sends nothing, needs no secret. `FEATURE_CRANK_LIVE` allows signing. Neither on: the Worker answers `/status` and does nothing else. Live without `OPS_KEY` sends nothing and says so in `/status`.
6. **No new events.** `packages/shared/src/events.ts` already has `VaultOpened`, `PriceSnapshotRecorded`, `VaultSettled`, `VaultVoided` and `PrizeClaimed`, and the indexer emits them from the crank's own transactions (Helius webhook and cron poll) with the deterministic id `signature:ixIndex:type`. If the crank emitted the same events, its instruction index (compute-budget instruction first) could differ from the indexer's and create a second event with a different id. So P06.09 is met by the indexer, and the crank records its own run in `crank_runs`. If the indexer is ever dropped, the crank emits from `crank_runs`.
7. **Single-instance guard, three layers.**
   - Lease: table `crank_lease` (`holder`, `epoch`, `expires_at`), one row, written by compare-and-swap on `epoch`. TTL 90 s, renewed on every alarm. A second loop sees a live lease and exits. The epoch is added to every `crank_runs` row, so a stale holder's writes are visible.
   - Workflow ids are unique per round.
   - Railway guard: before the first signing of a wake, the loop reads `getSignaturesForAddress(ops, limit 10)` and refuses to sign when a transaction from the ops key that is **not in `crank_runs`** landed in the last 120 s (`windowSecs` in `workers/crank/src/exec.ts`). This stops a forgotten Railway crank and the Worker running together. It costs one extra call per signing wake. It is skipped in shadow mode (nothing is sent).
8. **The ops key is a Worker secret `OPS_KEY`**, set only by the orchestrator. Tests use a throwaway key. `log()` redacts any base58 string of 43 to 88 characters and any JSON array of 64 numbers. The key is parsed once per isolate, never stored in D1 or DO storage, never returned by any route.
9. **RPC**: `RPC_URLS` (secret, comma list) with the TS failover from `ops/rpc-failover.mjs`. Sends go to the endpoint that gave the blockhash, resend once on another. The relayer in the platform Worker keeps its own `RPC_URL`.
10. **Shadow before live, and parity decides.** `scripts/crank-parity.mjs` compares `crank_shadow_log` with the ops wallet's real transactions. Cutover needs at least 99% matches, no missed price window, DO and Workflow use under 50% of the free daily caps, and RPC under the budget. Steps are in `docs/ops/crank-runbook.md`.

## As built (workers/crank, PR 2)

Where the code settled differently from the numbers above. The decisions stand; these are the details.

- **Loop timing.** The loop sleeps until the planner's `nextDueAt`, never longer than a 300 s heartbeat (not 60 s). There is no separate "stage 1" check: the alarm schedule is the stage 1, so a quiet vault costs no RPC between due times. A backlog (a send that failed, a step the Workflow has not done yet) shortens the next sleep to 15 s, a stopped pass (low balance, other writer) to 60 s.
- **Who does what in live mode.** The loop opens rounds itself and starts one Workflow per open oracle round. Price recording, settling, voiding and claims belong to the Workflow. The loop does one of them itself only when the planner has wanted it for 40 s (`BACKSTOP_SECS`) and no run of it is recorded in the last 60 s. Manual (non-oracle) rounds have no Workflow, so the loop does those at once. Both paths call the same `performAction`, which reads chain first and sends nothing when the effect is already there.
- **No `_s` sweep ids.** A sweep is not a Workflow. Every 30 minutes the loop lists up to three recently closed rounds from D1, asks chain for their ticket accounts (`getProgramAccounts`, ids only) and plans claims for any left. D1's own unclaimed-ticket list feeds the pay queue every pass, and chain decides which of those tickets still exist.
- **Lease.** One row in `crank_lease` (migration 0028), taken or renewed by a single `INSERT ... ON CONFLICT DO UPDATE ... WHERE holder = me OR expired` plus a read, in one D1 batch. TTL is heartbeat plus 100 s, so a healthy loop never loses it between alarms. A different holder gets `epoch + 1`. The lease is a seatbelt around the one-DO design, not the main guard: the Railway guard (layer 3) is what protects against the old crank.
- **The Railway guard** looks at the ops wallet's last ten signatures. A signature younger than 120 s that is not in `crank_runs` means another writer is active: nothing is sent, Workflow steps fail and retry with backoff, the loop stops for 60 s. `crank_runs` is written before each send, so our own transactions never trip it.
- **A key that is not the ops wallet's never signs**: the loop and the Workflow compare the key's address with `deployments/devnet.json` `ops` and refuse otherwise.
- **Stale reads.** The loop remembers the highest slot it has seen. A `getMultipleAccounts` answer from an older slot (a lagging node after a failover) is ignored for that pass.
- **Logs.** `log()` redacts base58 strings of 80 or more characters (a secret key or a full signature are 87 to 88) and JSON arrays of 64 numbers. Signatures are logged as their first 12 characters only.
- **Free-plan budgets.** Each loop pass runs through the platform's `lib/cron-budget.ts`: every RPC call goes through `CronBudget.fetch` (50 subrequests) and every D1 query through `CronBudget.d1.bind` (50 queries). A pass that spends its allowance stops cleanly, does not count as a failure, and the next alarm (15 s later) continues. A test covers it.
- **Not covered by the Workers test pool**: the real `Workflows` binding. The lifecycle is a plain function over `step` (`runLifecycle`) tested with a fake step that implements the retry policy; the first shadow run on staging is the check that the binding starts instances.

## Consequences

- The Worker needs one new D1 migration (`0028_crank.sql`: `crank_lease`, `crank_runs`, `crank_shadow_log`) in the shared database. The crank writes only those tables and reads `pools`, `rounds`, `tickets`.
- Four things need Heris or the orchestrator: create the Worker, set `OPS_KEY` and `RPC_URLS`, stop Railway at cutover, and optionally add a free Alchemy or Ankr key. All are in `HUMAN-NEEDED.md` as `H-CRANK`.
- A crank outage is now a Cloudflare outage; before this it was Railway's. Rollback is `FEATURE_CRANK_LIVE=off` plus starting the Railway service, and the last fallback is `node ops/crank.mjs` on Heris's machine.
- `ops/crank.mjs` stays as the reference until 7 quiet days after cutover. Its `--once` mode stays as the manual repair tool.
- The planner is also a spec: any new pool kind (Wave 4 tournaments rounds) is added there, with a test, before the crank touches it.
