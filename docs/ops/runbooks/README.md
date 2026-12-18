# Runbooks

One page per thing that breaks. Start at the status page (`/play/status`) or `GET /api/v1/health/deep`, find the component that is not ok, open its runbook. Every page has the same shape: how you know, what players see, what to do first, how to confirm it is fixed, and who has to act (Heris, or an agent).

| Component or event | Runbook |
|---|---|
| Solana connection `down` or `degraded` | [rpc-down.md](rpc-down.md) |
| Round crank `degraded` or `down`, or rounds settling late | [crank-stalled.md](crank-stalled.md) |
| Price feeds `degraded` or `down` | [oracle-stale.md](oracle-stale.md) |
| API not answering, or errors for many players | [api-failing.md](api-failing.md) |
| A ticket is pending or missing | [transaction-delayed.md](transaction-delayed.md) |
| Live sockets dropping | [websocket-disconnect.md](websocket-disconnect.md) |
| A background job or the event queue fails | [job-failing.md](job-failing.md) |
| Duplicate charge, post or request | [duplicate-requests.md](duplicate-requests.md) |
| Helius, Pyth, PostHog or Turnstile down | [dependency-down.md](dependency-down.md) |
| Quota alert, error 1027, D1 or Durable Object limits | [quota-exhausted.md](quota-exhausted.md) |
| A deploy made things worse | [bad-deploy.md](bad-deploy.md) |
| Database lost or damaged | [restore.md](restore.md) |
| A key or token leaked, or on a schedule | [key-rotation.md](key-rotation.md) |
| Any incident | [incident-template.md](incident-template.md), then [postmortem-template.md](postmortem-template.md) |

Rules for everyone: agents never touch production or use the ops key; Heris or the orchestrator runs deploys and key work. Never use Isaac's default wrangler login: Safecrack's own login is under `~/.config/safecrack-cf` (`cd workers/platform && set -a && . ./.env && set +a`). Run wrangler as `WRANGLER_SEND_METRICS=false timeout 200 npx wrangler ... </dev/null > log 2>&1` and read the log.
