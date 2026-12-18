# 0019. Share the scheduled Worker budget

- Status — proposed
- Date — 2026-12-04

The platform's minute trigger will check the chain first. It will pass a single external request allowance to Solana RPC and the cron Web Push fallback. Charge each attempt before sending and prevent automatic redirects. A batch that cannot fit will wait for its next eligible tick. Already processed chain events will still publish if the remaining chain work must wait.

Meter D1 independently from outbound fetches. Count one for each executed statement or batch and stop at 50. Keep two D1 calls available for due vault locking. Before applying a page, the indexer checks space for the write, its derivations, and the cursor or retry cleanup. Application jobs share what remains and use their normal cursors on the next eligible tick.

Run progression at UTC minutes ending in 1 or 6, insight rollups at minutes ending in 2 or 7 (except minute 17, reserved for safety retention), and leaderboards at minutes ending in 3 or 8 plus minute 0 for its hourly cleanup. Existing short jobs retain their own schedules.

Progression and crowd batches normally run every five minutes. The interval around the hourly retention pass is ten minutes. The reconciliation job retries up to two skipped transactions per pass to reduce D1 contention with locking rounds. The indexer still checks every minute. Jobs continue to use existing storage and bounded pages. If staging shows regular CPU exhaustion, adjust page sizes using measurements before enabling those jobs in production.

Work that is tied to a minute (trending, media cleanup, the hourly safety retention and the crowd sweep) is not lost when a tick runs out of budget. The tick records the missed time under one KV key, and the next tick that has room runs the job with that time. A missed run older than 50 minutes is dropped, since the next scheduled one is due soon. The indexer writes a skip record or an attempt count only after the page's apply fits the budget, so a deferral never counts as a failed fetch, and a failure while clearing recovered signatures never discards events that were already applied.

See the [cron budget research](../research/worker-cron-budget.md).
