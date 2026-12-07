# Crank on Cloudflare: runbook

For the orchestrator (and Heris). The Worker is `safecrack-crank` (`workers/crank/`), ADR 0022, research `docs/research/crank-on-workers.md`. It replaces `ops/crank.mjs` on Railway. The Railway trial credit ends about 3 Jan 2027, so the target cutover is 20 Dec 2026.

Agents build and test this. **Deploying, setting secrets and flipping flags are orchestrator steps.** Use Heris's Cloudflare login (`~/.config/safecrack-cf`), never Isaac's.

## What is where

| Thing | Where |
|---|---|
| Worker code | `workers/crank/` (`src/loop.ts` loop, `src/lifecycle.ts` Workflow, `src/tick.ts` one pass, `src/exec.ts` one transaction) |
| Planner (pure) | `packages/shared/src/crank-plan.ts`, same function for shadow and live |
| Tables | migration `workers/platform/migrations/0028_crank.sql` (`crank_lease`, `crank_runs`, `crank_shadow_log`, `crank_state`), same D1 as the platform |
| Flags (Worker vars, `"on"` or anything else = off) | `FEATURE_CRANK_SHADOW`, `FEATURE_CRANK_LIVE`; optional `CRANK_LIVE_POOLS` (comma list of pool addresses: live drives only those, for the canary) |
| Secrets | `OPS_KEY` (JSON array of 64 bytes, live only), `RPC_URLS` (comma list, preferred first) |
| Read-only status | `GET /status`, `GET /shadow?hours=24` |
| Parity check | `node scripts/crank-parity.mjs <hours> --url <worker url>` |

What the flags do: both off, the Worker answers `/status` and nothing else. **Shadow** plans every pass and records the plan in `crank_shadow_log`; it has no key and cannot sign. **Live** also needs `OPS_KEY`; with the flag on and no key it stays off and says why in `/status` (`reason`).

## How fast a change is noticed

The loop is a Durable Object alarm. A flag or secret change takes effect on the first pass after the deploy, and a pass is at most about a minute away: an off loop re-checks every 60 s (`OFF_RECHECK_SECS`), and the per-minute cron pulls a sleeping alarm forward when the mode the env now resolves to differs from the mode of the last pass. A live loop otherwise sleeps up to 300 s (`HEARTBEAT_SECS`), so **do not assume 5 or 10 minutes: wait for `/status`**. In every step below, "wait" means: poll `GET /status` until `mode` shows the new mode (or `lastTick.at` has advanced past the time you deployed). Not a timer.

## 1. Staging shadow (48 hours)

1. Apply migration 0028 to the staging D1 (`wrangler d1 migrations apply safecrack-staging --env staging` from `workers/platform`). Production later, same way.
2. `wrangler secret put RPC_URLS --env staging` (Helius first, then the public devnet URL as fallback). No `OPS_KEY` on staging.
3. `wrangler deploy --env staging` from `workers/crank`. Check `GET /status`: `mode: "off"`, `reason: "both flags off"`.
4. Set `FEATURE_CRANK_SHADOW` to `"on"` for staging (`wrangler.jsonc` `env.staging.vars`, then deploy). Wait until `/status` shows `mode: "shadow"` and `lastTick.at` newer than the deploy (about a minute). `/status` then shows `lastTick` with `mode: "shadow"`, `planned`, `opsSol` and the RPC endpoint hosts with call counts.
5. Leave Railway running. Staging shares the devnet program with production, so the plan is compared with what Railway really sends.
6. After 48 hours: `node scripts/crank-parity.mjs 48 --url https://safecrack-crank-staging.<sub>.workers.dev`. Gate: exit code 0 (misses plus extras at most 1% of the plan, no missed price recording). Paste the table into the PR.

Gates, all must hold before production (write the numbers in the PR):
- **CPU:** Cloudflare dashboard, Workers Logs, `safecrack-crank`: p99 CPU time under **8 ms per step** (loop pass and each Workflow step), over the 48 h. The free plan kills a request at 10 ms. Above 8 ms: stop and ask for a fix, do not go live.
- **Subrequests:** no `pass used its subrequest budget` log line during normal passes, and no pass at the 50-call cap (`lastTick.rpc` call counts per pass stay well under 50). Also check the Workflow steps: one step is one invocation, so a claim batch must stay under 50 calls. If the cap shows up, lower the batch size before cutover.
- **Parity:** `crank-parity.mjs` exit 0. It also fails when the shadow log starts later than the window (the Worker was down at the start) or the `/shadow` list was cut short, so a green run means the whole window was covered.

Also look at, and write down in the PR:
- Cloudflare dashboard, last 48 h: Durable Object requests and SQLite rows written (cap 100k a day each), Workflow runs, D1 rows read and written, Worker requests. All under 50% of the free daily cap.
- Helius dashboard: credits used. Budget 300k a month, expected about 120k.
- `/status` `lastTick.rpc`: `failures` per endpoint. A steady stream of failures on the first endpoint means it is being rate limited: check the order of `RPC_URLS`.
- Whether the shadow log's delay (`median`, `p95` in the parity table) stays well inside the price window (60 s). If the loop wakes late, check the cron and the alarm.

## 2. Production shadow (24 hours)

Same as above on the production Worker and D1: `wrangler deploy`, `RPC_URLS`, shadow flag on, parity with 24 hours, and the same CPU and subrequest gates. Railway still runs.

## 3. One-pool live canary (Railway still running)

The signing and Workflow-step path (`exec.ts`, `lifecycle.ts`) is covered by tests against a fake chain, **not exercised live on devnet yet**. Before Railway is stopped, run it on one pool that Railway does not drive:

1. Create a throwaway mode pool (`scripts/create-mode-pool.mjs`, `docs/research/vault-modes-canary.md`). Railway's build does not know it as long as Railway is not redeployed after the pool is added to `deployments/devnet.json`: do not redeploy Railway.
2. `wrangler vars`: set `CRANK_LIVE_POOLS` to that pool's address only. Then `wrangler secret put OPS_KEY`, set `FEATURE_CRANK_LIVE` to `"on"`, deploy. Wait for `/status`: `mode: "live"`, `livePools` lists only the canary.
3. Expect `lastTick.stopped: "other_writer_active"` for up to 2 minutes after each Railway transaction: the guard sees Railway's sends on the same ops wallet and holds back. That is the guard working, not a fault. The loop retries every 60 s and acts in the gaps; a canary round is long enough. Watch one full round on the canary: open, both price recordings, settle, claims. `lastSettled` moves for it, `runsLast24h` has no `failed`, parity for that pool matches.
4. Only then continue to the cutover. If anything fails: kill switch (below), and write what failed in the PR. Do not cut over.

## 4. Cutover

Only when both parity runs and the canary pass. Do it right after a vault has settled so the next one is 10 minutes or more away.

1. Stop the Railway crank service (stop, do not delete). Railway has no guard, so the Worker must never be live for the classic pools while Railway runs.
2. Wait until `getSignaturesForAddress` on the ops wallet shows nothing newer than 2 minutes (the Worker's guard uses the same 120 s window: if it sees a transaction it did not send, it sends nothing and `/status` shows `lastTick.stopped: "other_writer_active"`).
3. `wrangler secret put OPS_KEY` if it is not set yet (from the ops wallet file in `~/.config/solana/`; the address must be `deployments/devnet.json` `ops`). Clear `CRANK_LIVE_POOLS`, keep `FEATURE_CRANK_LIVE` `"on"`, deploy. Keep shadow on too. Wait until `/status` shows `mode: "live"`, `livePools: "all"` and `lastTick.at` newer than the deploy.
4. Watch `/status` through one full round: the round opens (the loop), the Workflow starts (`runsLast24h`), start and end prices are recorded, the round settles, tickets are paid. `lastSettled` moves for each pool.
5. `node scripts/crank-parity.mjs 1 --url <worker url>` after an hour: planned equals real, no extras.
6. Keep the Railway service stopped but not deleted for 7 days.

## Rollback and kill switches

Two independent ways to stop the Worker signing, either is enough. Both are noticed within about a minute (the cron pulls the alarm forward):

- **Kill switch 1:** set `FEATURE_CRANK_LIVE` to `"off"` and deploy.
- **Kill switch 2:** `wrangler secret delete OPS_KEY`. The mode becomes `off` with `reason: "live flag on but OPS_KEY is not set"`, and running Workflow steps end with `no_signer`. Use this when a deploy is not possible or not quick.

Rollback, in this order:

1. Use a kill switch. **Wait until `/status` shows `mode: "off"` and `lastTick.at` has stopped advancing** (it stays the same for two minutes). Not before: until then the Worker may still send.
2. Only then start the Railway crank again.

Order matters: Worker off first, then Railway. Two crank writers on one key send duplicate transactions and burn fees (the program refuses them, the old crank does not look for the Worker). The Worker's guard protects the Worker, not Railway.

## Reading `/status`

| Field | Meaning |
|---|---|
| `mode`, `reason` | `off`, `shadow` or `live`, and why it is off |
| `lease` | which loop holds the lease, epoch, seconds left. `null` when never run |
| `lastTick` | when, planned, sent, failed, `stopped`, ops balance in SOL, RPC endpoint stats (hosts only) |
| `lastError` | the last pass that threw: name only, `failures` in a row. The loop keeps retrying with backoff |
| `lastSettled` | newest round settled or voided per pool |
| `runsLast24h` | `crank_runs` by status |

| `stopped` code | What to do |
|---|---|
| `low_balance` | the ops wallet is out of devnet SOL: top it up (devnet faucet limits apply, see HUMAN-NEEDED). The loop retries every minute |
| `other_writer_active` | something else signs with the ops key: stop it. If it is Railway, that is expected until step 2 of the cutover |
| `bad_config` | `OPS_KEY` is missing, malformed or not the ops wallet's. Fix the secret |

If `lastTick.at` is old: check that the cron trigger exists (dashboard, Triggers) and that `lastError` is not set. The cron calls `ensureAlarm()` every minute, so a loop that died comes back within a minute, and a loop sleeping through a mode change is pulled forward.

## Free-limit math (design, to be checked against the shadow runs)

About 4 vault rounds an hour across two pools, so roughly 200 to 300 loop wakes a day (about 25% of the 100k DO requests), one Workflow instance per round (about 200 a day), 6 to 12 steps each, D1 writes under 2,000 rows a day. RPC credits are mostly one `getMultipleAccounts` per wake plus 5 to 6 calls per transaction sent. The measured numbers replace these in the PR.
