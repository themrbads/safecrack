# Round crank stalled

The crank opens, locks and settles rounds. Today it runs on Railway (trial credit ends about 3 Jan); `crank-cloudflare` replaces it and serves `GET /status`, which `CRANK_STATUS_URL` points at.

**How you know:** "Round crank" `degraded` (no tick for 3 minutes) or `down` (10 minutes, or its status page is unreachable); "Round settlement" `degraded` (a round with tickets is over 2 minutes past its end). Alert text: "Safecrack is running with problems: Round crank".

**What players see:** the vault stays on "waiting for result". If it is not settled in time the program lets anyone void the round and everyone gets their stake back; no one loses money.

**First, in order**
1. Look at the crank's own status (`CRANK_STATUS_URL`, or Railway logs for the legacy crank). The shape the health check reads: `lastTickAt` (unix seconds, milliseconds, or an ISO date).
2. Wallet balance: the crank wallet needs SOL for fees (the ops wallet; devnet airdrop is closed). Below 2 SOL the modes floor stops mode pools; near 0 the classic game stops. Heris adds devnet SOL from the faucet web page (H2).
3. RPC: see [rpc-down.md](rpc-down.md).
4. Railway: restart the service, or check the trial credit.
5. Oracle: if the price feeds are stale the crank refuses to settle on purpose, see [oracle-stale.md](oracle-stale.md).

**Confirm fixed:** crank `ok`, no overdue round, the status page's "settlement" row is green; the oldest unsettled round closes in the explorer.

**Who:** the orchestrator (ops key). Agents do not touch the crank wallet.
