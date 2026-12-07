# Uptime probes and a status page outside Cloudflare

Written 2026-12-06 by workstream observability-reliability. Code to come: `.github/workflows/uptime.yml`, a static status page in the Pages build, `app/src/features/status/`.

## The problem

If the Worker, or Cloudflare, is down, anything running on Cloudflare cannot tell us, and the status page on the same Worker goes down with it. We need a probe and a "cannot reach Safecrack" page that live somewhere else, cost $0 and need no card.

## How it works

**External monitor.** A hosted service requests `/api/v1/health` every few minutes from its own servers and emails us when it fails. It also hosts a small public status page.

**Scheduled GitHub workflow.** `on: schedule` with a cron runs a job that does `curl --fail --max-time 10` against `/api/v1/health` (and later `/health/deep`). On failure it opens one GitHub issue (skip if one is already open), which notifies the repo owner.

**Static fallback page.** `pages.yml` already builds the app and deploys it to GitHub Pages at `/safecrack/`, and `app/scripts/pages-dist.mjs` copies the app to extra paths and a `404.html`. A static `status.html` added to that build runs a browser `fetch` of the health URL with a timeout. If it fails, it shows "cannot reach Safecrack" and links the external monitor's page. This runs in the visitor's browser, so it needs no workflow minutes and no deploy to change state. It needs CORS on the health route for the Pages origin; `hono/cors` is used in `routes/game.ts` and `routes/insights.ts`, but I did not check the health route.

## Limits

| Option | Figures (official page read) | Card | Verdict |
|---|---|---|---|
| UptimeRobot Free | 50 monitors, 5-minute checks, 1 status page (basic), email alerts; 5 integrations; no SMS or voice credits. Page says suitable for "personal and commercial projects" | "No credit card required!" | **Use as the independent probe.** Terms of service not read. |
| Better Stack Free | 10 monitors, 10 heartbeats, 1 status page, checks every 3 minutes, unlimited voice call alerts listed | **Not confirmed** (pricing page does not say) | Good second option; check the sign-up screens |
| Cloudflare Health Checks | Included with Pro, Business, Enterprise; **Free plan has 0 checks**. Now part of Smart Shield | n/a | **Ruled out** (paid). Also on Cloudflare, so not independent |
| GitHub scheduled workflow | Shortest interval 5 min; can be delayed under load, "especially at the start of every hour"; "some queued jobs may be dropped"; runs only from the default branch; UTC; public repos: disabled after 60 days without repo activity | No | Second probe, not the only one |
| GitHub Pages | Site up to 1 GB, soft 100 GB a month bandwidth, soft ~10 builds an hour (does not apply to custom Actions deploys), deploy times out at 10 min; not for hosting an online business | No | Fallback page. Private-repo availability on the Free plan **not confirmed** (repo is public now) |

**Minutes.** GitHub Free and Free orgs get $12 a month of private-repo compute (about 2,000 minutes on a 2-core Linux runner at $0.006 a minute; our arithmetic). Public repos run standard runners free. The page does not say if partial minutes round up, so count each probe as 1 minute:

| Schedule | Runs a month | Minutes | About, if private |
|---|---|---|---|
| Every 15 min (the brief) | 2,880 | 2,880 | $17.28, over the whole $12 |
| Every 30 min | 1,440 | 1,440 | $8.64 |
| Hourly | 720 | 720 | $4.32 |
| Every 6 hours | 120 | 120 | $0.72 |

`themrbads/safecrack` is public now (`gh repo view`), so today every row costs $0. If it moves to a private repo, the 15-minute plan alone would use the whole allowance, before CI, Pages and the nightly backup.

## Alternatives

| Idea | Verdict |
|---|---|
| Cron Trigger inside the Worker pinging itself | Not independent. Dies with the Worker. |
| Second Cloudflare Worker as prober | Same provider, same account outage. Fine as an extra, not as the answer. |
| Statuspage-style hosted page only | UptimeRobot's page covers it for free; the Pages page covers "cannot reach" even if that vendor is down. |
| Self-hosted Uptime Kuma | Needs a server, so not $0. |

## How it fits Safecrack

- Probes and pages sit on two providers outside Cloudflare: UptimeRobot (probe, email, public page) and GitHub (Actions probe, Pages static page). A Cloudflare outage cannot silence either. A GitHub outage still leaves UptimeRobot.
- `/api/v1/health` stays cheap and always on (brief rule). The probe checks status 200 and the JSON `ok` field, with a 10 s timeout, and retries once before alarming, to ignore one blip.
- `uptime.yml` opens one issue on failure, labelled `uptime`, and comments (not a new issue) on later failures, closing the issue when the probe recovers. Needs `issues: write` permission and nothing else.
- The static page needs no secrets: it only calls the public health URL and links the UptimeRobot public page.
- Deep health (`FEATURE_STATUS`) is for our own status route; the outside probes stay on plain health so they cost one cheap Worker request each: 5-minute UptimeRobot checks are 288 requests a day, 0.3% of the 100,000 daily requests.
- UptimeRobot sign-up goes in HUMAN-NEEDED (minutes, fallback: the Actions probe alone).

## Recommended decision

1. Primary probe: **UptimeRobot Free** on `/api/v1/health`, 5-minute checks, email alert to Heris, public status page linked from the app footer. Heris signs up and confirms no card is asked (the page says none). Fallback if he declines: Better Stack Free, after checking its sign-up for a card.
2. Second probe: `uptime.yml` on `schedule`, **every 30 minutes** at an odd minute (for example `:17` and `:47`), not on the hour, plus `workflow_dispatch`. Do not use 15 minutes unless the repo stays public. Treat a missing run as normal, never as an outage.
3. Fallback page: `status.html` in the Pages build, with a client-side health check and the "cannot reach Safecrack" message. Deploy it through the existing `pages.yml` (add its path to the `paths:` filter). No scheduled deploys.
4. Rule out Cloudflare Health Checks (Free plan: 0 checks).
5. Not confirmed, to settle later: UptimeRobot terms for a game with a commercial angle, Better Stack card at sign-up, GitHub Pages on a private repo, how GitHub bills partial minutes.

## Sources (read 2026-12-06)

- UptimeRobot pricing: https://uptimerobot.com/pricing/ and https://help.uptimerobot.com/en/articles/11358364-uptimerobot-free-plan-limitations
- Better Stack Uptime: https://betterstack.com/uptime and https://betterstack.com/pricing
- Cloudflare Health Checks: https://developers.cloudflare.com/health-checks/ and https://developers.cloudflare.com/health-checks/get-started/
- GitHub `schedule` event: https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#schedule
- GitHub Actions billing: https://docs.github.com/en/billing/concepts/product-billing/github-actions
- GitHub Pages limits: https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits
- Repo files read: `.github/workflows/pages.yml`, `workers/platform/wrangler.jsonc`; `gh repo view` for visibility
