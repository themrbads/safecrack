# Brief: platform-core (Wave 1)

Read `AGENTS.md` first. Tracker rows: workstream `platform-core` (Parts 8.2, 11.1, 11.3–11.6, 17.1, Project 01).

## Goal
Make `workers/platform` the real backend on Cloudflare's free plan, so the game no longer needs the Railway server for reads, faucet or fee relaying, and players can sign in with their wallet.

## You own
`workers/platform/src/{routes,auth,lib}/`, `workers/platform/wrangler.jsonc`, `workers/platform/migrations/` (numbers via `wt claim d1`), `workers/platform/src/index.ts` (route mounting), deploy scripts, `docs/research/` notes and ADRs for these topics.
Other workstreams add `src/routes/<their-ws>.ts` and one mount line. Keep `src/routes/index.ts` easy to merge (one line per router, sorted).

## Build

> Tooling note (2026-12-04): `@cloudflare/vitest-pool-workers` is deprecated and renamed `@cloudflare/vitest-plugin`. Switch the Workers test setup to it early, because everyone inherits your setup. The npm resolver crash workaround is `.npmrc` `legacy-peer-deps=true`.

1. **API base:** Hono under `/api/v1`, zod request validation, the shared error shape (`packages/shared/src/errors.ts`) with request ids, a structured JSON logger, CORS only where needed (same-origin by default), an OpenAPI document generated from the zod schemas and served at `/api/v1/openapi.json`, and `/api/v1/health`.
2. **Data:** D1 with Drizzle. Define conventions everyone follows (snake_case, `created_at` as unix seconds, wallet addresses as base58 TEXT, soft-delete policy) in an ADR. Tables you need: `players` (wallet PK, created_at, last_seen), `auth_nonces`, `sessions`.
3. **Sign-In With Solana:** nonce endpoint → client signs an SIWS message (domain, nonce, issued-at, expiry) with the burner or a Wallet Standard wallet → verify ed25519 with WebCrypto (fits 10 ms CPU), single-use nonces with expiry (replay protection), HttpOnly Secure SameSite=Lax session cookie, logout, `GET /api/v1/me`. Middleware `requireSession`. Research note on SIWS/CAIP-122 and session vs JWT; ADR for the choice.
4. **Port `ops/server.mjs`** (read it and `ops/state.mjs`, `ops/lib.mjs` closely):
   - `GET /state[?owner]`, `POST /faucet`, `POST /prepare`, `POST /relay`, `POST /feedback`, all under `/api/v1/game/*`.
   - Keep every relay safety check exactly (`checkRelayTx`).
   - Use `@solana/kit` in the Worker.
   - `/state` reads chain via RPC with a short cache (KV or the Cache API) until the `indexer` read model lands. Leave a clean seam so it can switch.
   - **Keys:** don't put the crank's ops key in this Worker. Create a separate devnet "platform hot key" for fee paying, plus a faucet token account funded with play-USDC from the ops key (`~/.config/solana/potshot-ops.json`) so the faucet transfers rather than mints. Write an ADR. Store keys with `wrangler secret put`.
   - Faucet abuse: add Turnstile (free) and per-IP plus per-wallet limits.
5. **Rate limiting:** a small DO-backed or Cache-API limiter (the Rate Limiting binding's free availability is unconfirmed; check and record in the ADR).
6. **Static app:** Worker serves `app/dist` (assets binding already declared). Coordinate the app's base path with `app-foundation`, which builds with base `/`.
7. **Deploy:** `safecrack-staging` and `safecrack` on workers.dev. Create the D1 and KV resources with wrangler and put the real ids in `wrangler.jsonc`. If wrangler isn't logged in, add/confirm the HUMAN-NEEDED H1 entry and keep building with `wrangler dev` locally.

## Done when
- Port parity: the app (pointed at the Worker with `?api=`) can get play-USDC, buy and tail a ticket on devnet, without Railway's server. Prove it with a Workers-pool test plus a recorded staging run of a ported `ops/smoke.mjs` (`scripts/smoke.mjs`, taking a base URL).
- Tests cover SIWS replay rejection, an expired nonce, a tampered relay tx and faucet limits.
- Staging is deployed and the URL is recorded in `docs/roadmap/WAVES.md` (Environments section; add it).
- Research notes: Hono + Workers request lifecycle, SIWS, D1 + Drizzle, Turnstile. ADRs: data conventions, sessions, platform hot key. CURRICULUM rows for 13.2, 13.3 (D1 parts) and 13.8 filled.
