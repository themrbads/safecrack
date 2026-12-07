# An outside service is down (F17.5.07)

Helius (RPC), Pyth (prices), PostHog (analytics and flags) and Turnstile (bot check) are not ours. The rule is that **the game still plays** when any of them fails.

| Down | What still works | What degrades | Runbook |
|---|---|---|---|
| Helius or any RPC | cached views, reading boards, profiles, chat | new tickets, settlement, the indexer's catch-up | [rpc-down.md](rpc-down.md) |
| Pyth | tickets, boards | rounds with no fresh price void and refund; banner | [oracle-stale.md](oracle-stale.md) |
| PostHog | everything | no analytics; flags use the last known values, which default to off | none: check posthog status |
| Turnstile | signed-in play | new players cannot claim play-USDC (the production faucet refuses a request without a passing check); players who already have a balance keep playing | [quota-exhausted.md](quota-exhausted.md) if it is a limit, else wait |
| Cloudflare itself | nothing | everything; the GitHub Pages copy of the app shows a "cannot reach Safecrack" page | [api-failing.md](api-failing.md) |

**How you know:** the deep health names the component (Solana connection, Price feeds) or the error reports show one upstream host repeating.

**Fix:** none on our side; wait, tell players on the status page, and keep the fallback in use. Do not raise retry counts: retries against a service that is down spend our subrequests.

**Proof:** `workers/platform/test/observability-health.test.ts` (each simulated dependency failure gives the right state), the "dependency down, app still plays" Playwright spec in `app/e2e/status.spec.ts`.

**Who:** the orchestrator.
