# Terraform for Cloudflare, with no paid place to keep state

Written 2026-12-06 by workstream observability-reliability. Files will live in `infra/terraform/`. Choice recorded in the observability ADR. Parent decision: `docs/adr/0001-free-platform-choices.md` ("Terraform with the Cloudflare provider, free CLI").

## The problem

Our D1 databases, KV namespaces, queues and Turnstile widget were made by hand or by wrangler. If they drift or get deleted we cannot tell, and we cannot rebuild the setup from the repo. Terraform can describe them as code. But Terraform needs "state" (a file recording what it made), and the usual homes for state cost money or need a card (R2 needs a card here, so it is off).

## How it works

### The tool is not installed here

`which terraform tofu` finds nothing on this machine, and we do not download it. We write `.tf` files and run `plan` in **GitHub Actions only**. Nobody runs `terraform` locally.

### Provider (v5 generation)

The Cloudflare provider's latest release read on 2026-12-06 is **v5.30.0** (changelog date 2026-12-04). Its release notes list many breaking changes, so pin an exact version and read the notes before moving. It now paces API calls itself: 4 requests a second, up to 4 retries (settings `rps`, `retries`, `min_backoff`, `max_backoff`).

| What | Resource | Needs | Import id |
|---|---|---|---|
| D1 database | `cloudflare_d1_database` | `account_id`, `name`; optional `jurisdiction`, `primary_location_hint`, `read_replication` | `<account_id>/<database_id>` |
| KV namespace | `cloudflare_workers_kv_namespace` | `account_id`, `title`; optional `jurisdiction` (create time only), `mode` | `<account_id>/<namespace_id>` |
| Queue | `cloudflare_queue` | `account_id`, `queue_name`; optional `jurisdiction`, `settings` (`delivery_delay`, `message_retention_period`) | `<account_id>/<queue_id>` |
| Turnstile widget | `cloudflare_turnstile_widget` | `account_id`, `domains`, `mode` (`non-interactive`, `invisible`, `managed`), `name`; optional `region`, `clearance_level` | `<account_id>/<sitekey>` |

Notes:

- The Turnstile `secret` is a **sensitive** read-only attribute. It ends up in state, so state must stay private.
- Several Turnstile options are Enterprise only (`bot_fight_mode`, `ephemeral_id`, `offlabel`). Leave them out.
- **Workers scripts stay with wrangler**, including bindings, cron triggers and Durable Object migrations. Terraform would fight wrangler over them. Queue **consumers** also stay in `wrangler.jsonc` (the `queue_consumer` resource is changing in v5).
- Our ids are already in `wrangler.jsonc` (production and staging D1, KV).

### Importing what exists

Import takes the ids above. The command form is `terraform import <address> '<account_id>/<id>'`. Config-driven `import` blocks (`import { to = ...; id = "..." }`) should also work, but I did **not** read their docs in this pass, so confirm at the first `plan`.

### Where state can live, with no paid backend and no card

| Option | Card? | Cost | Verdict |
|---|---|---|---|
| **Stateless plan** (import blocks every run, no stored state) | no | none | Best for a **drift check**: `plan` imports in memory and shows any difference. Nothing sensitive stored. Unverified: import-block docs not read. |
| **age-encrypted state file as a GitHub Actions artifact** | no | repo storage | Works for `apply` too. See the catch below. |
| HCP Terraform Free | **unconfirmed** | 0 | Free orgs: up to 500 managed resources, remote runs, 1 concurrent run. A HashiCorp page lists an Essentials tier at $0.10 a resource and gives new orgs a $500 trial credit. Whether a card is asked at sign-up: not stated on any page I read. Skip. |
| R2 or S3 backend | R2 needs a card | | Out (AGENTS.md hard rule). |
| State committed to the repo, encrypted | no | | Possible, but every apply makes a commit. Skip. |

**The catch with artifacts:** the default retention is 90 days; a private repo can set 1 to 400 days, a public one 1 to 90. An expired artifact is lost state. Because we only manage a handful of resources, losing it is cheap: re-import. For `age`: CI encrypts with a public key, but CI must decrypt with the private key to run `plan`, so the private key would be a GitHub secret. That is a different key from the backup key (which Heris keeps offline). Do not reuse it. OpenTofu has built-in **state encryption** (`pbkdf2` key provider with a passphrase of at least 16 characters, AES-GCM), which removes the need for the `age` step; Terraform does not.

Artifact storage on GitHub Free is **500 MB**, shared with Packages. Private-repo Actions compute is **$12 a month of included usage**, Linux 2-core at $0.006 a minute (about 2,000 minutes, our arithmetic). A one-minute plan once a day is under 1% of it. Public-repo standard runners are free. Whether this repo is private: not checked here.

### Terraform or OpenTofu

| | Terraform | OpenTofu |
|---|---|---|
| Licence | HashiCorp moved Terraform from open source to the **BUSL**. Free to run for our own use is the common reading; the licence FAQ I fetched had questions but no answers, so **not confirmed** | Fork made "in response to HashiCorp's switch"; under the Linux Foundation. MPL-2.0 is the usual statement; **not confirmed** on the pages read |
| Providers | Cloudflare provider | "Works with the current Terraform providers" but "uses a separate registry" |
| State encryption | no | yes (docs for 1.13.x) |
| Latest read | not confirmed | 1.13.0 per the FAQ banner |
| GitHub Action | `hashicorp/setup-terraform@v4`, input `terraform_version` (exact like `1.14.6`, or a constraint; default `latest`), `terraform_wrapper` default true | `opentofu/setup-opentofu@v2`, input `tofu_version` (default newest), `tofu_wrapper` default true |

Pin both the action (by commit SHA when the workflow is written) and the CLI version. Never use `latest`. Set the wrapper to false when a step needs the real exit code of `plan -detailed-exitcode`.

### API token for `plan`

Create an **Account API token** (dashboard: Manage account > Account API tokens), scoped to our account. `Read` means read and list; `Edit` is full create, read, update, delete.

| Use | Permissions (account level) |
|---|---|
| `plan` (drift check) | D1 Read, Workers KV Storage Read, Queues Read, Turnstile Read |
| `apply` (rare, by Heris) | D1 Edit, Workers KV Storage Edit, Queues Edit, Turnstile Edit |

Whether `plan` also needs a read permission for account settings: **not confirmed**; find out on the first CI run. Store it as `CLOUDFLARE_API_TOKEN` in GitHub Actions secrets; the account id is already public in `wrangler.jsonc`. Keep the read token and the edit token separate. The plan workflow gets only the read token and runs on pull requests and a weekly schedule.

## Limits

HCP Terraform Free: 500 managed resources, 1 remote and 1 agent run at a time. Provider pace: 4 requests a second, 4 retries. GitHub artifacts: default 90 days, 500 MB on Free. Private Actions: $12 a month included. Turnstile Free: 20 widgets. D1 Free: 10 databases.

## Alternatives

- **No Terraform:** a `scripts/check-infra.mjs` that lists resources by wrangler and diffs them. Cheaper but no standard tool and no import.
- **wrangler only:** already creates D1, KV and queues. It cannot manage a Turnstile widget.
- **HCP Terraform Free:** only if its sign-up is proven card-free.

## How it fits Safecrack

We manage four small kinds of resource, in two environments, so about 8 resources. The goal is not automation of everything, it is: "can we rebuild this, and did anyone change it by hand". A weekly read-only `plan` answers the second question for free.

## Recommended decision

1. Terraform (per ADR 0001), exact version pinned through `hashicorp/setup-terraform` pinned by SHA. Keep OpenTofu as a drop-in if the BUSL ever matters.
2. Manage only D1, KV, Queue and Turnstile. Workers, DO migrations, cron and consumers stay in wrangler.
3. **Plan only in CI**, stateless via import blocks, read-only token, weekly and on `infra/**` changes. If import blocks do not work, store state as an encrypted artifact with `retention-days: 30` and re-import on loss.
4. No local Terraform install, no browser or binary download, no HCP, no R2.
5. `apply` is a manual, rare action by Heris (HUMAN-NEEDED), with the Edit token.

## Sources (all read 2026-12-06)

- https://github.com/cloudflare/terraform-provider-cloudflare/releases/latest and the resource docs `docs/resources/{d1_database,workers_kv_namespace,queue,turnstile_widget}.md` in that repo (raw.githubusercontent.com, branch main)
- https://developers.cloudflare.com/fundamentals/api/get-started/create-token/ and https://developers.cloudflare.com/fundamentals/api/reference/permissions/
- https://developer.hashicorp.com/terraform/cloud-docs/overview, https://www.hashicorp.com/en/pricing, https://www.hashicorp.com/en/license-faq (questions only)
- https://github.com/hashicorp/setup-terraform, https://github.com/opentofu/setup-opentofu
- https://opentofu.org/faq/, https://opentofu.org/docs/language/state/encryption/
- GitHub docs: managing Actions settings for a repository (retention range), removing workflow artifacts (90-day default), about billing for GitHub Actions ($12, 500 MB)
- https://github.com/FiloSottile/age, https://developers.cloudflare.com/turnstile/plans/, https://developers.cloudflare.com/d1/platform/limits/
