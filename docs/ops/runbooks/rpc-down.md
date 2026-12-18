# Solana connection down or slow

**How you know:** component "Solana connection" is `down` (no answer) or `degraded` (3 s or more); the indexer and price feeds show `unknown` (they depend on it). Logs: `indexer.no_rpc`, `RpcError`.

**What players see:** vault pages keep showing the last known state; tickets may fail to prepare or relay with "upstream unavailable" and a retry button. Nothing is lost: money lives on chain.

**First, in order**
1. Is it us or the provider? Open the Helius dashboard (credits, errors). `curl` the endpoint from your laptop with a `getHealth` call (do not paste the URL anywhere).
2. Credits out (Helius free is 1M a month)? Check the month's use. Fallback: set the Worker secret `RPC_URL` to a second free endpoint (`cd workers/platform && wrangler secret put RPC_URL --env staging`). Public devnet rejects Workers with 403, so it cannot be the Worker's fallback.
3. The crank (Railway, later Cloudflare) has its own `RPC_URLS` list; if the crank is the only thing affected, see [crank-stalled.md](crank-stalled.md).
4. If it is a Solana devnet outage (status.solana.com, Discord), there is nothing to fix. Post on the status page (an incident issue) and wait. Rounds that cannot settle are voided and refunded by the program once the grace time passes.

**Confirm fixed:** `GET /api/v1/health/deep` shows `rpc: ok`, then `indexer` falls to `ok` within a few minutes (the indexer catches up from its cursor; nothing needs replaying).

**Who:** Heris (provider account, secret) or the orchestrator.
