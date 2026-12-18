# Free devnet RPC for the Worker (December 2026)

## What happened

On 13 Dec 2026 at about 12:15 UTC the live app showed "Can't reach the Safecrack vault server".
`/api/v1/game/state` returned 503 "Could not read the chain" and the crank stopped opening rounds.
Both read devnet through one Helius key, and Helius answered `429 max usage reached`: the free
1M credits for the month were used up (the crank with mode pools uses most of them, as
HUMAN-NEEDED H-VM warned).

## What the Worker needs from an RPC

- It must accept requests from Cloudflare Workers. Public devnet (`api.devnet.solana.com`)
  answers 403 to any request with a `CF-Worker` header, which workerd adds to every fetch.
- `getAccountInfo` and `getMultipleAccounts` for the pool, rounds and Pyth feeds.
- `getSignaturesForAddress` and `getTransaction` for the indexer's minute poll.
- `getProgramAccounts` (memcmp on the Ticket discriminator plus round or owner) for ticket lists.
  This is the one free plans hold back.

## Providers tried (13 Dec 2026, curl with a `CF-Worker: test` header)

| Provider | Worker allowed | getProgramAccounts on free plan |
|---|---|---|
| Helius free | yes | yes, until the monthly credits run out |
| Alchemy free | yes | no: "not available on the Free tier" |
| Tatum free | yes | no: "available for paid plans only" |
| dRPC public | no: Solana devnet not on the free plan | — |
| Ankr public | needs a free API key | not tested |
| OnFinality public | yes from a laptop | yes, but the deployed Worker got 429 on every call (shared Cloudflare egress) |
| Public devnet | no (403 for `CF-Worker`) | — |

The crank on Railway is not a Worker, so public devnet works for it (`RPC_URLS` failover,
`ops/rpc-failover.mjs`).

## Choice

The Worker runs on Alchemy's free plan (`RPC_URL` secret). Ticket lists no longer depend on
`getProgramAccounts`: when the RPC refuses it, `/game/state` and the VaultRoom poll read open
tickets from the indexer's D1 `tickets` table (`src/lib/game/open-tickets.ts`), and skip the scan
for 5 minutes per isolate. The chain still decides payouts; D1 only feeds what the app shows. A
new ticket can take up to a minute (the indexer's cron) to appear in the list while the fallback
is in use. When Helius is back (or on any RPC that serves the scan), the chain scan is used again
on its own.

## Sources

- Live responses from each provider above, 13 Dec 2026.
- `docs/roadmap/HUMAN-NEEDED.md` (H-VM), `docs/research/vault-modes-canary.md`, ADR 0012 G.
