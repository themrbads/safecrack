# A background job fails (F17.5.05)

Each job in `workers/platform/src/jobs.ts` runs on its own: one throwing does not stop the others, and the minute cron keeps going.

**How you know:** "Background jobs" `degraded` (a job failed 3 ticks in a row), or "Event queue" `degraded` (a dead letter), or an alert to the admin inbox.

**What players see:** usually nothing. The thing the job maintains (trending, boards, notifications, stats) gets stale.

**First, in order**
1. Open `GET /api/v1/admin/ops` (an `ADMIN_WALLETS` session): the `job_runs` rows show which job, when and the error class; dead letters list events the consumer gave up on after 3 tries.
2. Find the same error in Workers Logs (`job` field, same minute).
3. Fix forward. Jobs resume from their own cursors and every consumer is safe to run twice, so a late run catches up. A dead letter, once the cause is fixed, is replayed by resolving it (`POST /api/v1/admin/ops/dead-letters/:id/resolve` marks it looked at; re-send the event from the indexer admin route if the data matters).
4. Many jobs failing together: suspect the D1 or subrequest budget; see [quota-exhausted.md](quota-exhausted.md).

**Confirm fixed:** the job's last `job_runs` row is `ok` and "Background jobs" is `ok`.

**Proof:** `workers/platform/test/jobs.test.ts` (one job failing, the rest run) and `observability-status.test.ts` (3 failures in a row degrade the component, a dead letter degrades the queue).

**Who:** the orchestrator.
