# Operations

Everything for running Safecrack at $0: what "healthy" means, what to do when it is not, and the proof we can recover.

| Page | What it is for |
|---|---|
| [slos.md](slos.md) | The five promises, their error budgets and what we do when one burns |
| [runbooks/](runbooks/README.md) | One page per thing that breaks, plus incident and postmortem templates |
| [capacity.md](capacity.md) | How many players the free tier holds, and how to measure it |
| [release.md](release.md) | Staging to production checklist and how to roll back |
| [drills/](drills/) | Restore drills with the RTO and RPO they measured |

**Where to look first:** the status page `/play/status` (flag `FEATURE_STATUS`), or `GET /api/v1/health/deep`. One component not `ok` leads to one runbook.

## Watching from outside Cloudflare

The Worker cannot report its own outage, so two probes sit outside it (ADR [0035](../adr/0035-observability-and-reliability.md), [research](../research/uptime-and-status.md)):

1. **UptimeRobot** (free, no card): a monitor on `<worker url>/api/v1/health`, 5-minute checks, email to Heris. Needs Heris to sign up (HUMAN-NEEDED).
2. **GitHub `uptime` workflow**: every 30 minutes, opens one issue labelled `uptime` when the Worker stops answering and closes it on recovery. Set the `STATUS_URL` repo variable to turn it on.

## Automation in `.github/workflows/`

| Workflow | Runs | Needs |
|---|---|---|
| `deploy.yml` | by hand or on a `v*` tag, behind the `production` approval | Environment secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`; variable `BASE_URL` |
| `uptime.yml` | every 30 minutes | variable `STATUS_URL` |
| `backup.yml` | nightly | secret `CF_D1_READ_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`; variables `D1_DATABASE_ID`, `AGE_PUBLIC_KEY` |
| `terraform-plan.yml` | by hand | secret `CLOUDFLARE_API_TOKEN` (read-only); variables `TF_VARS`, `TF_IMPORT_IDS` |

Each one skips itself, with a message, when its setup is missing. Scripts: `scripts/backup-d1.mjs`, `scripts/restore-drill.mjs`, `scripts/load-run.mjs`. Terraform: `infra/terraform/`.
