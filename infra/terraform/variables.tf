variable "account_id" {
  description = "Heris's own Cloudflare account id (not a secret, but keep it in tfvars, not here)."
  type        = string
}

variable "environments" {
  description = "One entry per environment. Names must match workers/platform/wrangler.jsonc."
  type = map(object({
    d1_name         = string
    kv_title        = string
    queue_name      = string
    turnstile_name  = optional(string)
    turnstile_hosts = optional(list(string), [])
  }))
}
