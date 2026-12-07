# The same request twice (F17.5.06)

Double taps, retries after a timeout and a user on two tabs all send the same thing twice. Money paths must not repeat.

**How you know:** a player says "I was charged twice" or "two posts". Check the signature or post id first: usually it is one.

**What happens by design**
- **Ticket relay:** one signed transaction has one signature, and the chain accepts it once. The relay answers a repeat of the same transaction with the same signature instead of sending it again.
- **Faucet:** limited per wallet and per IP; a repeat inside the window is refused with `rate_limited`.
- **Posts, reactions, follows:** written with keys (idempotency keys or primary keys), so a repeat updates the same row or does nothing.
- **Events and jobs:** chain-derived event ids are `signature:ixIndex:type`, so a consumer that sees one twice does the work once.

**First, in order:** find the second request in the logs by `requestId`; confirm only one row or one chain transaction exists. If two exist, that is a bug: write it up with [incident-template.md](incident-template.md) and treat money first (the program is the source of truth; refunds are the orchestrator's).

**Proof:** `app/e2e/status.spec.ts` (double-tap buy sends one request), the relay, indexer and faucet tests in `workers/platform/test/`.

**Who:** the orchestrator.
