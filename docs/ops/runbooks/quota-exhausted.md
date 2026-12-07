# Free-tier quota running out

Limits reset at 00:00 UTC. What happens at 100%: Worker requests give error 1027 (routes that run the Worker first, such as `/api/*`, fail); D1 queries fail until the reset; Durable Object calls of the exceeded type fail; Queue sends fail. See `docs/research/cloudflare-extras.md`.

**How you know:** an alert "Free-tier usage passed 70%"; the status page says "limited" load; `GET /api/v1/admin/ops` (admin session) lists the five meters with a percent.

**Automatic response** (flag `FEATURE_STATUS`, token `CF_ANALYTICS_TOKEN`): 85% pauses the trending and leaderboard jobs. Presence and app polling are not wired to the meter yet, so 90% and 95% only change the reported level. Playing and settling are never paused.

**First, in order**
1. Which meter is high? `GET /api/v1/admin/ops`. Compare with Cloudflare's dashboard (Workers & Pages, D1) to confirm.
2. Find the cause: a crawler or a stuck client loop (look at `request` log lines by `route`), a job writing too much (`job_runs`), a chat room spinning.
3. No token yet? Force shedding by hand: set the var `SHED_LEVEL` to 2, 3 or 4 and redeploy.
4. Block abusers (Turnstile on the endpoint, rate limit rules). Do not raise limits with a paid plan: Safecrack is $0 only.
5. If 100% is reached, the remedy is waiting for 00:00 UTC. The static status page on GitHub Pages and UptimeRobot keep reporting.

**Confirm fixed:** the meter falls below 70% after the reset, shedding returns to level 0 on its own (the sampler sets it every minute).

**Who:** the orchestrator.
