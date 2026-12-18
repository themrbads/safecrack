# Release: staging to production

Who runs it: Heris or the orchestrator. Agents never deploy (AGENTS.md). Deploys use Safecrack's own Cloudflare login (`~/.config/safecrack-cf`), never Isaac's default wrangler login.

The route is the `deploy` workflow (`.github/workflows/deploy.yml`): tests, `db:migrate`, deploy, smoke test. Pick `staging` or `production` in "Run workflow"; a `v*` tag means production. Production waits for the approver set on the GitHub Environment `production`.

## Checklist

**Before staging**
- [ ] The PR is merged to `main` and CI is green (program, js, e2e, gitleaks).
- [ ] New D1 migrations are numbered (`wt claim d1`), never edit a merged one, and are safe to run twice or on a half-filled table.
- [ ] Anything unfinished is behind its flag, off in `wrangler.jsonc` for production.
- [ ] A program upgrade (if any) keeps `Pool`, `Round` and `Ticket` readable and went to the canary pool first.

**Staging**
- [ ] Run `deploy` with target `staging`. The run summary lists the previous version and the D1 bookmark: keep them.
- [ ] Open `/api/v1/health` and, if `FEATURE_STATUS` is on there, `/play/status`: everything `ok`.
- [ ] Look at what changed on a phone-width screen and a desktop screen.
- [ ] Watch `/api/v1/admin/ops` for failing jobs for 15 minutes (a few cron ticks).
- [ ] Check the quota meter: today's usage is not already above 70%.

**Production**
- [ ] Nothing red in staging, no open `uptime` issue, no active incident.
- [ ] Run `deploy` with target `production` (or push a `v*` tag). Approve it.
- [ ] Smoke test passes (the workflow does it). Open `/api/v1/health` yourself once.
- [ ] Turn a new feature on last, with its flag (a Worker var in `wrangler.jsonc` plus a deploy, or the PostHog flag), for Heris first.
- [ ] Update the TRACKER rows to `shipped`.

## Rolling back

Pick the smallest step that fixes it. The failed `deploy` run prints these steps in its summary.

1. **Worker code.** `cd workers/platform && npx wrangler rollback` (`--env staging` for staging). It goes back to the previous version in seconds. It does not touch D1 or Durable Object data.
2. **A feature.** Set its flag to `off` and deploy again, or switch the PostHog flag off. Fastest when the code is fine and the feature is not.
3. **Database.** Migrations do not roll back. If a migration or bug wrote bad data, restore with D1 Time Travel (7 days on the free plan):
   ```
   npx wrangler d1 time-travel info safecrack            # shows the bookmark from just before the deploy
   npx wrangler d1 time-travel restore safecrack --bookmark=<id>
   ```
   It overwrites the database in place and prints a bookmark that undoes the restore. Anything players wrote since that moment is lost. Details and the second layer: [runbooks/restore.md](runbooks/restore.md).
4. **Program.** An upgrade goes back only by deploying the previous build with the upgrade authority. Orchestrator job; see [runbooks/bad-deploy.md](runbooks/bad-deploy.md).

After any rollback: confirm `health` and `status`, then write an incident note ([runbooks/incident-template.md](runbooks/incident-template.md)).

## Good to know

`npx wrangler deployments list` shows the versions you can roll back to. The deploy job runs the full test suite first, so a deploy takes about as long as CI.
