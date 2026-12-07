# Price feeds stale

The game reads Pyth push feeds for SOL and BTC (accounts in `workers/platform/src/lib/game/deployment.ts`). A round settles on the price inside its window. If no price is fresh enough, the program voids the round and refunds every ticket.

**How you know:** "Price feeds" `degraded` (older than 2 minutes) or `down` (10 minutes, or an account is missing). The status page and the app's banner say "Prices are stale, so new rounds may be voided and refunded".

**What players see:** a banner; vaults still open for tickets; rounds that cannot get a price void and refund automatically.

**First, in order**
1. Devnet push feeds update less often than mainnet and sometimes pause. Check the feed account on an explorer (`publishTime`). If the feeds are quiet, nothing on our side is broken.
2. Make sure `PYTH` addresses in `deployment.ts` still match `ops/lib.mjs` (an upgrade could change them).
3. If it lasts hours, consider pausing new rounds from the crank (orchestrator) so players are not refunded repeatedly; tell players on the status page.

**Confirm fixed:** `GET /api/v1/health/deep` shows `oracle: ok` (age under 2 minutes), then the next round settles normally.

**Who:** the orchestrator.
