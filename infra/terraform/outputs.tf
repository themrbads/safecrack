output "ids" {
  description = "Ids per environment, for checking against wrangler.jsonc. Not secrets."
  value = {
    for k, m in module.env : k => {
      d1_id         = m.d1_id
      kv_id         = m.kv_id
      queue_id      = m.queue_id
      turnstile_key = m.turnstile_sitekey
    }
  }
}
