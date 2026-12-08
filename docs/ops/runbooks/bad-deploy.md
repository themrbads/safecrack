# A deploy made things worse

**How you know:** alert right after a deploy, the smoke test in `deploy.yml` failed, errors in Sentry or PostHog with a new `release`, or the status page went red.

**First, in order**
1. **Roll the Worker back.** In `workers/platform` with Safecrack's login: `wrangler deployments list` (add `--env staging` for staging) to see versions, then `wrangler rollback [version-id] --message "why"`. A rollback is instant and keeps the secrets. It does not undo database changes or Durable Object migrations.
2. **Did the deploy include a migration?** Look at `workers/platform/migrations/` changes in the release. New tables and columns are harmless to the old code (additive rule). If a migration damaged data, restore with D1 Time Travel (below) and read [restore.md](restore.md).
3. **Time Travel:** `wrangler d1 time-travel info DB` shows the current bookmark; `wrangler d1 time-travel restore DB --timestamp=<unix or ISO>` restores the whole database to that moment (7 days of history on Free; it prints an undo bookmark). It overwrites everything after the time you pick, including new players' data, so use it only for real damage.
4. **Turn the flag off.** Every new feature has a `FEATURE_*` var. Setting it to `off` and deploying is faster and safer than reverting code.
5. After the rollback, run `scripts/smoke.mjs` against the environment.

**Confirm fixed:** status page green, smoke test passes, error rate back to normal.

**Prevent:** deploy to staging first, run the smoke test there, promote with `docs/ops/release.md`.

**Who:** the orchestrator or Heris. Agents do not deploy.
