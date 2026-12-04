# 0002. Platform core: data conventions, sessions, hot key, rate limits, relay checks

- Status: proposed (2026-12-04), accepted when PR #11 merges
- Decides: brief `platform-core` items 2 to 6; tracker rows F8.2.*, F11.*, F17.1.*
- Deciders: workstream platform-core, reviewed by the orchestrator
- Research: `docs/research/hono-workers-lifecycle.md`, `siws-sessions.md`, `d1-drizzle.md`, `turnstile-rate-limits.md`

## 1. D1 data conventions (every workstream follows these)

| Rule | Example | Why |
|---|---|---|
| Table and column names are `snake_case`, tables plural | `players.last_seen` | SQLite is case-insensitive; one style avoids quoting |
| Times are **unix seconds** in `INTEGER` columns named `*_at` (or `last_*`) | `created_at INTEGER NOT NULL` | Same unit as Solana's `unix_timestamp` and the program's `lock_ts`; cheap to compare and index |
| Wallets, accounts, mints are **base58 `TEXT`** | `wallet TEXT PRIMARY KEY` | Same string the app, RPC and explorer use. No conversion bugs |
| Transaction signatures are base58 `TEXT`; token amounts are raw `INTEGER` base units (play-USDC × 10⁶) | `amount INTEGER` | Fits in SQLite's 64-bit integer; no floats for money |
| Booleans are `INTEGER` 0/1 | `is_public INTEGER NOT NULL DEFAULT 0` | SQLite has no boolean type |
| Every table has `created_at` | | Debugging, retention |
| Chain-derived rows are keyed by the event id `signature:ixIndex:type` or the account address, and written with `INSERT ... ON CONFLICT DO UPDATE/NOTHING` | | Rebuildable from chain and safe to run twice (AGENTS.md, 17.2/17.3) |
| **No soft delete by default.** Delete rows that a player deletes. Use a `deleted_at INTEGER` column only where other rows must keep pointing at it (posts in a thread, community memberships), and say so in that migration | | Less code filtering `deleted_at IS NULL` everywhere; deleting really deletes, which is what players expect |
| Every lookup column is indexed; name indexes `idx_<table>_<columns>` | `idx_sessions_wallet` | D1 bills rows **scanned** (5M a day) |
| Never write on every read request | `last_seen` updates at most hourly | 100k writes a day |
| One migration file per change, number from `wt claim d1`, never edit a merged one | `0002_platform_core.sql` | Migrations run in order everywhere |
| One Drizzle schema module per workstream under `src/lib/db/schema/`, re-exported from `index.ts`; the test in `health.test.ts` checks it matches the real table | `schema/core.ts` | One-line merges; no drift |
| Off-chain data never decides who gets paid | | Roadmap 17.1 |

## 2. Sessions: server-side, opaque token, not JWT

Sign-in uses SIWS (CAIP-122 format). The nonce is **stateless**: 16 random hex characters plus an HMAC-SHA256 (secret `NONCE_SECRET`) over the random part, address, domain, URI, issued-at and expiration. Asking for a nonce writes nothing, so a flood of nonce requests costs no D1 writes and no Durable Object requests. On verify the server rebuilds the exact message it would have asked for and requires the signed text to match byte for byte (`expirationTime` is required, 10 minutes), checks the HMAC, then the signature, then the per-IP and daily limits, and only then inserts the nonce into `auth_nonces` with `ON CONFLICT DO NOTHING RETURNING`. That row is what makes the nonce single-use; a replay finds it and fails. A successful sign-in creates a random 256-bit token. The cookie `__Host-sc_session` (HttpOnly, Secure, SameSite=Lax, Path=/, 30 days) holds the token. D1 `sessions.id` holds only its SHA-256.

**Rejected: JWT.** It can't be revoked without a deny-list (a session table again), and the signing key becomes a high-value secret. One D1 primary-key read per signed-in request is well inside 5M a day. Expired nonces and sessions are pruned on about 2% of sign-ins (no extra cron).

## 3. A separate platform hot key, and a faucet that transfers

The Worker gets its **own** devnet key (`HOT_KEY` secret, 64-byte JSON array), never the crank's ops key. It:

- pays fees and ticket rent for relayed tickets (as before), and
- holds a play-USDC token account. The faucet **transfers** 50 play-USDC from it (`transferChecked`) and never mints.

So a leaked Worker secret can lose at most the hot key's SOL and play-USDC balance. It can't mint, open or settle rounds, or touch the pot. `scripts/platform-hot-key.mjs` creates and tops up the key from the ops key (needs the ops key, so Heris runs it: HUMAN-NEEDED H4). Watch the balance; when it runs low, the faucet and relay fail with a clear error, never silently.

**Rejected:** reusing the ops key (one leak = mint authority), or keeping mint-on-demand (unbounded).

## 4. Rate limits: one Durable Object per key, plus daily budgets

Exact counts worldwide, any window length, about 1 DO request per check (100k a day free). The table of limits is in `docs/research/turnstile-rate-limits.md`. Rules that hold everywhere:

- **Cheap checks before quotas.** Signatures, the exact sign-in message and the faucet's per-wallet cooldown run before any per-IP or global counter, so a forged request can't use up someone else's quota.
- **Per owner and per IP.** Relay: 6 a minute per ticket owner and 20 per IP. Faucet: 1 per wallet per 10 min, then 20 per IP per hour. `/prepare`: 30 a minute per IP. Feedback: 10 an hour per IP.
- **Global daily budgets** (a DO keyed `budget:<name>`, 24 h window): 1,000 relays, 200 faucet claims, 5,000 sign-ins, 500 feedback answers. When one runs out the route answers 503 "Daily limit reached on devnet". A failed send gives its unit back.
- **Hot-key SOL floor.** Relay and faucet refuse with 503 when the hot key holds less than 0.05 SOL (balance cached 60 s per isolate), so a drain stops before the key is empty.
- **`/state?owner=`** uses a per-isolate counter (60 a minute per IP), not a DO. A DO hit on every poll would spend the 100k a day on polling alone.
- **Turnstile** guards the faucet with hostname and action checks. Without `TURNSTILE_SECRET` it is skipped in local and preview, but in `ENVIRONMENT=production` the faucet refuses (fails closed), as it does when Turnstile is unreachable.

**Rejected:** the Workers Rate Limiting binding (windows only 10 or 60 s, per location, eventually consistent), and Cache API counters (per data center, not atomic, unclear on `workers.dev`).

## 5. Relay checks: same rules, two holes closed

`checkRelayTx` keeps every rule and error message from `ops/server.mjs`. Added:

- compute-budget instructions only as `SetComputeUnitLimit` ≤ 400,000 and `SetComputeUnitPrice` ≤ 200,000 µlamports (before, any priority fee paid by the relayer was accepted),
- Lighthouse assertions allowed (wallets append them), at most 4, never touching the relayer,
- malformed ticket data rejected before sending,
- the `enter` data must be exactly 41 bytes,
- Lighthouse instructions must be assertions (enum values 2 to 17); `MemoryWrite` and `MemoryClose` are refused,
- every player signature verified before any rate limit is counted and before the relayer co-signs.

## 6. `/state` is read through a seam

`GameReads` is an interface. Today `chainReads` reads RPC with a 3 s per-isolate cache that coalesces concurrent requests. The indexer workstream adds a D1-backed implementation and switches `getGameReads`, with no route changes. Rejected for now: KV (1k writes a day can't hold a 3 s refresh), a DO cache (one DO request per `/state` call), and the Cache API (not available on `*.workers.dev`; nothing in the code relies on it).

Measured CPU (Node V8, `packages/shared/src/state-cpu.bench.ts`): a round PDA costs about 1 ms, decoding the pool plus 11 rounds about 1.5 ms, a ticket about 0.08 ms. A cold `/state` comes to about 13 ms, above the 10 ms free limit; Cloudflare tolerates occasional overruns per isolate, and PDAs are memoized so later calls skip that part. A warm refresh crosses 10 ms at about 110 to 150 open tickets. Before traffic gets there, the indexer's D1 read model has to replace `chainReads`.

## Consequences

- `NONCE_SECRET` is a required secret (sign-in answers 503 without it). Rotating it voids nonces in flight, nothing else.
- `TURNSTILE_SECRET` is required in production, or the faucet stays closed.
- `RPC_URL` is a required secret. Public devnet blocks requests from Workers (403 on the `CF-Worker` header).
- Someone has to keep the hot key funded (HUMAN-NEEDED H2/H4) until the crank on Cloudflare can top it up automatically.
- Every new table follows section 1. Breaking it needs a new ADR.
