# What is managed here: D1, KV, Queues and Turnstile widgets. NOT managed here: Worker scripts,
# bindings, cron triggers, secrets and Durable Object migrations (wrangler owns those; Terraform
# would fight it). Queue consumers also stay in wrangler.jsonc. docs/research/terraform-free-state.md
module "env" {
  source   = "./modules/environment"
  for_each = var.environments

  account_id      = var.account_id
  d1_name         = each.value.d1_name
  kv_title        = each.value.kv_title
  queue_name      = each.value.queue_name
  turnstile_name  = each.value.turnstile_name
  turnstile_hosts = each.value.turnstile_hosts
}
