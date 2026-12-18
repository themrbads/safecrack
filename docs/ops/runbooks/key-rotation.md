# Key and token rotation

Security owns the policy (`security-compliance` workstream); this is the operations checklist. Secrets live only in `~/.config/solana/`, Worker secrets (`wrangler secret put`) and GitHub secrets. Never in the repo, logs, chat or reports. gitleaks runs in CI.

| Secret | Where it lives | Rotate | How |
|---|---|---|---|
| `HOT_KEY` (relayer) | Worker secret | on leak, else yearly | Generate with `scripts/platform-hot-key.mjs`, fund the new address (0.25 SOL and play-USDC), `wrangler secret put HOT_KEY`, drain the old one. |
| `NONCE_SECRET` | Worker secret | on leak | `wrangler secret put NONCE_SECRET`. Everyone signs in again; staff refs change. |
| `RPC_URL` | Worker secret | on leak | New key in the provider dashboard, `wrangler secret put RPC_URL`. |
| `TURNSTILE_SECRET` | Worker secret | on leak | Rotate in the Turnstile dashboard, `wrangler secret put`. |
| `SENTRY_DSN`, `ALERT_WEBHOOK_URL` | Worker secrets | on leak | Regenerate at the provider, `wrangler secret put`. |
| `CF_ANALYTICS_TOKEN`, D1 read token, Terraform token | Worker secret / GitHub secrets | every 6 months, or on leak | Create a new token with the same permissions in the Cloudflare dashboard, update the secret, delete the old token. |
| `age` private key | offline with Heris | never share; rotate yearly | Generate a new pair, put the new **public** key in the repo, keep old private keys for old dumps. |
| Deployer and ops keys | `~/.config/solana/` | orchestrator only | Never touched by agents. |

If a secret appears in a log or the repo: rotate first, then clean history. Treat it as an [incident](incident-template.md).
