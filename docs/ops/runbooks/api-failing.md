# The API is failing (F17.5.01)

**How you know:** the `uptime` issue is open, UptimeRobot emailed, or the status page shows "Database" or "Solana connection" down. Players report "Can't reach the server".

**What players see:** the app retries a failed read a few times, then shows the last good view it kept with a banner ("Showing the last saved view"). A ticket is only counted once the chain accepts it, so a failed request never leaves a half-bought ticket.

**First, in order**
1. `GET /api/v1/health`. No answer: Cloudflare or the Worker is down. Check cloudflarestatus.com, then [bad-deploy.md](bad-deploy.md) if a deploy just ran.
2. Answers but players still fail: `GET /api/v1/health/deep`. Open the runbook of the component that is not `ok` ([README](README.md)).
3. Many `error` log lines with one `requestId` pattern: open Workers Logs and search the id the player quoted (it is on the error screen).

**Confirm fixed:** health `ok`, the banner clears on its own at the next successful poll, the `uptime` issue closes itself.

**Proof:** `workers/platform/test/observability-report.test.ts` (errors carry a request id and are reported), the failure-mode Playwright spec (`app/e2e/status.spec.ts`, API down shows the banner and the last view).

**Who:** the orchestrator.
