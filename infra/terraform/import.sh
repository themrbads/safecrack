#!/usr/bin/env bash
# Import the resources that already exist, so `terraform plan` shows drift, not "create 8".
# State is not kept anywhere (docs/research/terraform-free-state.md), so this runs before every plan.
# Needs: CLOUDFLARE_ACCOUNT_ID and the ids below. Ids are not secrets (wrangler.jsonc has the D1
# and KV ones), but they are not committed here either: give them as environment variables.
#   D1_ID_PRODUCTION  KV_ID_PRODUCTION  QUEUE_ID_PRODUCTION  TURNSTILE_KEY_PRODUCTION
#   D1_ID_STAGING     KV_ID_STAGING     QUEUE_ID_STAGING
# Queue ids: `npx wrangler queues list`. Turnstile site key: the dashboard, Turnstile page.
# A missing id skips that resource (the plan will then say "create", which is the drift report).
set -euo pipefail
acct="${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"

imp() { # address id-var
  local id="${!2:-}"
  if [ -z "$id" ]; then echo "skip $1 (no $2)"; return; fi
  terraform import -input=false "$1" "$acct/$id"
}

for env in production staging; do
  up="$(echo "$env" | tr a-z A-Z)"
  imp "module.env[\"$env\"].cloudflare_d1_database.db" "D1_ID_$up"
  imp "module.env[\"$env\"].cloudflare_workers_kv_namespace.cache" "KV_ID_$up"
  imp "module.env[\"$env\"].cloudflare_queue.events" "QUEUE_ID_$up"
done
imp 'module.env["production"].cloudflare_turnstile_widget.faucet[0]' TURNSTILE_KEY_PRODUCTION
