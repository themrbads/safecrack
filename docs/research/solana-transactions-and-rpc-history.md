# Solana transactions, logs and RPC history methods

Workstream: indexer · Written 2026-12-04 · Used by `workers/platform/src/indexer/`

## The problem

The Safecrack program is the source of truth for tickets, money and results. Ticket accounts don't stay around, though: the crank calls `claim` right after settlement, and `claim` closes the ticket account (`close = rent_payer`). After that, the only record that a ticket existed is the transaction history. To show "my tickets", stats or leaderboards, we need to read that history once, store it in D1, and keep it up to date.

## How a Solana transaction looks from the outside

`getTransaction(signature, { encoding: "json", maxSupportedTransactionVersion: 0 })` returns:

- `slot`, `blockTime`: when the transaction landed (blockTime is unix seconds and can be null on very old blocks).
- `transaction.signatures[0]`: the transaction id.
- `transaction.message.accountKeys`: every account the transaction touches. Version-0 transactions can also load accounts from lookup tables; those are listed in `meta.loadedAddresses` and come after the static keys.
- `transaction.message.instructions`: each one has `programIdIndex` (which key is the program), `accounts` (indexes into the key list) and `data` (base58 bytes).
- `meta.err`: null when the transaction succeeded. Failed transactions also land on chain and pay fees, but they change nothing else.
- `meta.innerInstructions`: instructions run through CPI, grouped by the index of the top-level instruction that caused them.
- `meta.logMessages`: the program log. Lines look like `Program <id> invoke [1]`, `Program log: …`, `Program data: <base64>`, `Program <id> success`. The `[n]` is the call depth. The log can be cut off: a `Log truncated` line marks that.
- `meta.preTokenBalances` / `postTokenBalances`: SPL token balances before and after, per account index. The difference is exactly how many tokens moved.

### Anchor instruction data and events

Anchor prefixes instruction data with an 8-byte discriminator (the first 8 bytes of `sha256("global:<name>")`), followed by the arguments in Borsh. `emit!(Event { … })` writes a log line `Program data: base64(discriminator ‖ borsh(event))`. Both discriminators are in `idl/safecrack.json`, so a decoder only needs the IDL plus a small Borsh reader. Ours is `idl-coder.ts`, about 200 lines and no SDK, which keeps the Worker bundle small and well inside the 10 ms CPU limit.

To know which instruction emitted an event, walk the log keeping a stack of `invoke` / `success|failed` lines. A `Program data:` line belongs to the program on top of the stack, inside the top-level instruction counted by the `invoke [1]` lines.

The deployed devnet program already emits all seven events (`TicketEntered`, `Claimed`, `RoundSettled`, `RoundVoided`, `PriceRecorded`, `PoolCreated`, `ManualResolved`). The indexer still decodes the instruction data and accounts first and treats events as extra, so it works with truncated logs, and a new IDL from chain-v2 adds new events without code changes. Without the `Claimed` event, the payout comes from the token balance change of the owner's token account.

## RPC history methods

| Method | What it gives | Notes |
|---|---|---|
| `getSignaturesForAddress(address, { before, until, limit })` | Signatures that involve `address`, **newest first**, up to `limit` (max 1000) | `before`: start after this signature (walk back). `until`: stop when reaching this signature (only newer ones). Includes failed transactions (`err` set). Calling it on the program id lists every transaction that invoked the program. |
| `getTransaction(signature, …)` | One full transaction (shape above) | Needs `maxSupportedTransactionVersion: 0`, or v0 transactions are refused. |
| `getMultipleAccounts(addresses)` | Up to 100 accounts' current data | Used by reconcile to compare D1 with live Round and Pool accounts. |
| `getProgramAccounts` | Every account the program owns | 10 Helius credits a call, and it can't see closed tickets, so the indexer doesn't use it. |

**Commitment.** `confirmed` means a supermajority voted on the block (about 1 s). `finalized` adds about 31 more blocks (about 13 s) and can't be rolled back. The indexer reads at `confirmed` for speed. A rolled-back confirmed block is extremely rare, and reconcile would flag the drift.

**Walking history.** Backfill pages backward with `before` until a page comes back shorter than the limit (that's the deploy). Live updates use `until: <newest signature we have>`. Both positions are stored in `indexer_cursor`, so any step can fail and be retried.

## Limits that shaped the design

- Helius free: 1M credits a month, 10 requests a second. `getSignaturesForAddress` and `getTransaction` cost 1 credit each. A poll every minute is about 43k credits a month, plus one credit per new transaction.
- Public devnet (`api.devnet.solana.com`) answers **403 to requests from Workers** (it rejects the `CF-Worker` header). So the Worker needs the Helius URL as the `RPC_URL` secret. `scripts/reindex.mjs` runs in Node, where public devnet works.
- A Worker invocation on the free plan may make 50 outbound subrequests, so a step fetches at most 20 to 40 transactions.
- The whole devnet history was 247 transactions on 2026-12-04, so a full rebuild takes a few minutes.

## Alternatives considered

- **`getProgramAccounts` snapshots only:** misses every closed ticket, so it can't build history.
- **WebSocket `logsSubscribe`:** a Worker can't hold an outbound socket open between requests, and logs alone miss the account list. Durable Objects could hold one, but webhook + poll is simpler and free.
- **Helius `getTransactionsForAddress`:** fewer calls, but 10+ credits each and Helius-only.
- **Solana SDK (`@solana/kit`) for decoding:** fine, but bigger, and our decoding needs are tiny.

## Sources (read 2026-12-04)

- Solana RPC docs: `getSignaturesForAddress`, `getTransaction`, commitment levels — https://solana.com/docs/rpc
- Anchor events (`emit!`, `Program data:` logs) — https://www.anchor-lang.com/docs/features/events
- Helius credits per method — https://www.helius.dev/docs/billing/credits
- Observed on devnet: 247 transactions, all legacy format, all top-level program instructions, events in every one (recorded in `workers/platform/test/fixtures/`).
