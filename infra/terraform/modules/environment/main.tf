terraform {
  required_providers {
    cloudflare = {
      source = "cloudflare/cloudflare"
    }
  }
}

variable "account_id" { type = string }
variable "d1_name" { type = string }
variable "kv_title" { type = string }
variable "queue_name" { type = string }
variable "turnstile_name" {
  type    = string
  default = null
}
variable "turnstile_hosts" {
  type    = list(string)
  default = []
}

# prevent_destroy on everything: a `plan` that wants to replace a database is a drift to read,
# never an apply to run. Time Travel does not cover a deleted database.
resource "cloudflare_d1_database" "db" {
  account_id = var.account_id
  name       = var.d1_name
  lifecycle {
    prevent_destroy = true
    # Set at creation; the provider cannot change them in place.
    ignore_changes = [primary_location_hint, read_replication]
  }
}

resource "cloudflare_workers_kv_namespace" "cache" {
  account_id = var.account_id
  title      = var.kv_title
  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_queue" "events" {
  account_id = var.account_id
  queue_name = var.queue_name
  lifecycle {
    prevent_destroy = true
    # Consumers and their settings live in wrangler.jsonc.
    ignore_changes = [settings]
  }
}

# The widget's secret is a sensitive attribute and lands in state: keep state private (README).
resource "cloudflare_turnstile_widget" "faucet" {
  count      = var.turnstile_name == null ? 0 : 1
  account_id = var.account_id
  name       = var.turnstile_name
  domains    = var.turnstile_hosts
  mode       = "managed"
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [secret]
  }
}

output "d1_id" { value = cloudflare_d1_database.db.id }
output "kv_id" { value = cloudflare_workers_kv_namespace.cache.id }
output "queue_id" { value = cloudflare_queue.events.id }
output "turnstile_sitekey" { value = try(cloudflare_turnstile_widget.faucet[0].sitekey, null) }
