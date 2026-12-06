# Crank on Cloudflare: runbook

For the orchestrator (and Heris). The Worker is `safecrack-crank` (`workers/crank/`), ADR 0022, research `docs/research/crank-on-workers.md`. It replaces `ops/crank.mjs` on Railway. The Railway trial credit ends about 3 Jan 2027, so the target cutover is 20 Dec 2026.

Agents build and test this. **Deploying, setting secrets and flipping flags are orchestrator steps.** Use Heris's Cloudflare login (`~/.config/safecrack-cf`), never Isaac's.

## What is where

| Thing | Where |
|---|---|
| Worker code | `workers/crank/` (`src/loop.ts` loop, `src/lifecycle.ts` Workflow, `src/tick.ts` one pass, `src/exec.ts` one transaction) |
| Planner (pure) | `packages/shared/src/crank-plan.ts`, same function for shadow and live |
| Tables | migration `workers/platform/migrations/0028_crank.sql` (`crank_lease`, `crank_runs`, `crank_shadow_log`, `crank_state`), same D1 as the platform |
| Flags (Worker vars, `"on"` or anything else = off) | `FEATURE_CRANK_SHADOW`, `FEATURE_CRANK_LIVE` |
| Secrets | `OPS_KEY` (JSON array of 64 bytes, live only), `RPC_URLS` (comma list, preferred first) |
| Read-only status | `GET /status`, `GET /shadow?hours=24` |
| Parity check | `node scripts/crank-parity.mjs <hours> --url <worker url>` |

What the flags do: both off, the Worker answers `/status` and nothing else. **Shadow** plans every pass and records the plan in `crank_shadow_log`; it has no key and cannot sign. **Live** also needs `OPS_KEY`; with the flag on and no key it stays off and says why in `/status` (`reason`).

## 1. Staging shadow (48 hours)

1. Apply migration 0028 to the staging D1 (`wrangler d1 migrations apply safecrack-staging --env staging` from `workers/platform`). Production later, same way.
2. `wrangler secret put RPC_URLS --env staging` (Helius first, then the public devnet URL as fallback). No `OPS_KEY` on staging.
3. `wrangler deploy --env staging` from `workers/crank`. Check `GET /status`: `mode: "off"`, `reason: "both flags off"`.
4. Set `FEATURE_CRANK_SHADOW` to `"on"` for staging (`wrangler.jsonc` `env.staging.vars`, then deploy). Within a minute the cron arms the loop. `/status` shows `lastTick` with `mode: "shadow"`, `planned`, `opsSol` and the RPC endpoint hosts with call counts.
5. Leave Railway running. Staging shares the devnet program with production, so the plan is compared with what Railway really sends.
6. After 48 hours: `node scripts/crank-parity.mjs 48 --url https://safecrack-crank-staging.<sub>.workers.dev`. Gate: exit code 0 (misses plus extras at most 1% of the plan, no missed price recording). Paste the table into the PR.

Also look at, and write down in the PR:
- Cloudflare dashboard, last 48 h: Durable Object requests and SQLite rows written (cap 100k a day each), Workflow runs, D1 rows read and written, Worker requests. All under 50% of the free daily cap.
- Helius dashboard: credits used. Budget 300k a month, expected about 120k.
- `/status` `lastTick.rpc`: `failures` per endpoint. A steady stream of failures on the first endpoint means it is being rate limited: check the order of `RPC_URLS`.
- Whether the shadow log's delay (`median`, `p95` in the parity table) stays well inside the price window (60 s). If the loop wakes late, check the cron and the alarm.

## 2. Production shadow (24 hours)

Same as above on the production Worker and D1: `wrangler deploy`, `RPC_URLS`, shadow flag on, parity with 24 hours. Railway still runs.

## 3. Cutover

Only when both parity runs pass. Do it right after a vault has settled so the next one is 10 minutes or more away.

1. `wrangler secret put OPS_KEY` (production) from the ops wallet file in `~/.config/solana/`. Do not paste it anywhere else. The address of the key must be `deployments/devnet.json` `ops`: the Worker refuses any other key.
2. Stop the Railway crank service (stop, do not delete).
3. Wait until `getSignaturesForAddress` on the ops wallet shows nothing newer than 2 minutes. The Worker's guard checks the same thing before every send: if it sees a transaction it did not send, it sends nothing and `/status` shows `lastTick.stopped: "other_writer_active"`.
4. Set `FEATURE_CRANK_LIVE` to `"on"` and deploy. Keep shadow on too: the log keeps giving first-planned times.
5. Watch `/status` through one full round: the round opens (the loop), the Workflow starts (`runsLast24h`), start and end prices are recorded, the round settles, tickets are paid. `lastSettled` moves for each pool.
6. `node scripts/crank-parity.mjs 1 --url <worker url>` after an hour: planned equals real, no extras.
7. Keep the Railway service stopped but not deleted for 7 days.

## Rollback

1. Set `FEATURE_CRANK_LIVE` to `"off"` and deploy. The loop stops sending on its next pass; running Workflows end their next step with `no_signer`.
2. Start the Railway crank again.

Order matters: flag off first, then Railway. Two crank writers on one key send duplicate transactions and burn fees (the program refuses them, the old crank does not look for the Worker). The Worker's guard protects the Worker, not Railway.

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

If `lastTick.at` is old: check that the cron trigger exists (dashboard, Triggers) and that `lastError` is not set. The cron calls `ensureAlarm()` every minute, so a loop that died comes back within a minute.

## Free-limit math (design, to be checked against the shadow runs)

About 4 vault rounds an hour across two pools, so roughly 200 to 300 loop wakes a day (about 25% of the 100k DO requests), one Workflow instance per round (about 200 a day), 6 to 12 steps each, D1 writes under 2,000 rows a day. RPC credits are mostly one `getMultipleAccounts` per wake plus 5 to 6 calls per transaction sent. The measured numbers replace these in the PR.
