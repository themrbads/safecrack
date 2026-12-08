# Terraform for the Cloudflare resources

Describes the D1 databases, KV namespaces, Queues and Turnstile widget of `production` and `staging`, so drift shows up in a plan. Decision and reasons: [ADR 0035](../../docs/adr/0035-observability-and-reliability.md), [research note](../../docs/research/terraform-free-state.md).

- **Nothing here is applied by an agent, and nothing runs on a laptop.** Neither `terraform` nor `tofu` is installed on Heris's machine and we do not download one. The plan runs in GitHub Actions: `.github/workflows/terraform-plan.yml` (manual, skips itself without a token).
- **No state is stored.** The workflow imports what exists (`import.sh`) into an empty state and runs `plan`. Exit code 2 means "drift": read it, then fix the `.tf` file or the dashboard. No secret lands in a repo or an artifact.
- **`apply` is by hand**, with Heris's own token, and only after reading a plan. Every resource has `prevent_destroy`. If an `apply` is ever needed, keep the state file private (the Turnstile secret is in it) or encrypt it with `age` before storing it anywhere.
- **Not managed here:** Worker scripts, bindings, cron triggers, secrets and Durable Object migrations (wrangler owns them), and queue consumers.
- The provider is pinned to an exact version. Moving it means reading the release notes first and a clean plan.

Files: `versions.tf` (provider), `variables.tf`, `main.tf` (one module per environment), `modules/environment/`, `outputs.tf`, `import.sh`, `terraform.tfvars.example` (placeholders; the real values go in the `TF_VARS` repo variable).

Token for the plan: Cloudflare API token with **read** on D1, Workers KV Storage, Queues and Turnstile, scoped to the one account. Secret name `CLOUDFLARE_API_TOKEN`; variable `CLOUDFLARE_ACCOUNT_ID` (a secret in the workflow).
