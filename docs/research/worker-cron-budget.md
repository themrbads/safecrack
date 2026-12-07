# Cloudflare Workers scheduled job budgets

The platform Worker uses one trigger per minute. Its scheduled handler checks the chain first, then runs application jobs. Simultaneous peaks in those jobs can exhaust the CPU time of the invocation and delay downstream updates.

On Workers Free, Cloudflare gives each scheduled invocation 10 ms of CPU, 50 external subrequests and 1,000 subrequests to Cloudflare services. Waiting for a network response uses wall time. A followed redirect consumes another subrequest. D1 also limits a free invocation to 50 queries, counting each batch once. D1, Queues and Durable Objects have separate daily account limits.

One fetch wrapper counts external requests from the indexer and the cron Web Push fallback, including RPC retries. It prevents redirects from adding uncounted requests. The indexer spends first. A fallback push batch waits if its requests will not fit. Database-heavy jobs use distinct minutes while retaining their page limits. Progression and crowd normally run every five minutes. The crowd job skips minute 17 for safety retention. Reconciliation retries two previously skipped transactions per tick to reduce contention with due-round locking.

The scheduled handler also meters D1 calls. Preparing and binding a statement is free. Executing one statement or one batch spends one D1 call even when it fails, because the request may have reached D1. Chain indexing uses the same 50-call allowance as application jobs and leaves two calls for due vault locks. Before writing an index page, it checks whether its derivations, cursor and retry cleanup fit. Backfill stops before it can discard events from a completed forward page. Lower-priority jobs defer when the allowance is exhausted. Web Push uses the remaining D1 allowance to avoid sending a push without enough room to record its outcome.

A separate trigger or queue could isolate heavy work in its own invocation. That costs trigger slots or daily queue operations and introduces delivery and retry behavior. The current changes use the existing trigger, job cursors and retry paths. Staging Worker metrics are needed to validate CPU under representative traffic before enabling the heavy jobs in production.

Sources checked 2026-12-04. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).
