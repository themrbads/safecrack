# A transaction is slow or stuck (F17.5.02)

Blockhashes last about 30 seconds, so a transaction either lands in that time or never will.

**How you know:** the indexer or crank is `degraded` (late tickets), or a player says "my ticket has not shown up".

**What players see:** the ticket shows as **pending** with its signature, not as missing. If the player taps buy again, the relay recognises the same transaction and answers the same signature instead of sending twice. When the transaction expires unconfirmed, the pending ticket is removed and the player can try again; no money moved.

**First, in order**
1. Look the signature up on an explorer. Landed: the indexer is late; see [crank-stalled.md](crank-stalled.md) and `indexer` in the deep health.
2. Not landed and older than a minute: it is dead. The player retries. If many players see this, the RPC is dropping sends; open [rpc-down.md](rpc-down.md).
3. Round ending soon: the ticket is only valid if it lands before the round locks. A late ticket fails on chain by design.

**Confirm fixed:** new tickets appear for other players within the SLO (indexer lag p95 under 90 s, [slos.md](../slos.md)).

**Proof:** the relay and indexer tests (`workers/platform/test/indexer-*.test.ts`), the "pending ticket" Playwright spec in `app/e2e/status.spec.ts`.

**Who:** the orchestrator.
