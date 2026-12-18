# Waves and workstreams

Approved by Heris on 2026-12-04. Every roadmap row in `TRACKER.md` belongs to exactly one workstream below.
A workstream is one `wt` task folder plus one background Claude session (`claude --bg -n sc-<workstream>`), briefed by `briefs/<workstream>.md`.
At most **5 sessions run at once** (Heris's data is limited). The orchestrator session launches them, reviews PRs, merges and deploys.

## Target architecture (free tier)

```
Browser (React + TS PWA) ──HTTPS / WebSocket──> Worker "safecrack" on <account>.workers.dev
                                                 ├─ static assets: app + landing (same origin → cookies, OG tags)
                                                 ├─ /api/v1 (Hono, zod, OpenAPI): auth (SIWS), game, profiles, social, comps, dev API
                                                 ├─ Durable Objects: VaultRoom, ChatRoom, TournamentRoom (WebSocket hibernation)
                                                 ├─ D1 (read model + app data) · KV (config cache) · R2 (images, cards, exports; if free without a card)
                                                 ├─ cron · DO alarms · Queues · Workflows (indexing, stats, notifications, webhooks)
                                                 └─ Workers AI + Vectorize (assistant, summaries, search, moderation)
Worker "safecrack-crank" (only place the ops key lives) ── open / record_price / settle / claim (Wave 7; Railway until then)
Solana devnet: Safecrack program (rules, money, settlement) ← Pyth push feeds (SOL, BTC)
Helius free RPC (+ webhooks) → indexer → D1
```

## Environments

| | Local | Staging | Production |
|---|---|---|---|
| Worker | `wt run npx wrangler dev` in `workers/platform` (port from `wt`) | https://safecrack-staging.playsafecrack.workers.dev | `safecrack` on workers.dev |
| D1 | local SQLite (`npm run db:migrate:local -w @safecrack/platform`) | `safecrack-staging` | `safecrack` |
| Chain | devnet | devnet | devnet (mainnet is not planned) |
| RPC | `node scripts/devnet-rpc-proxy.mjs` → `RPC_URL=http://127.0.0.1:<port>` in `.dev.vars` (public devnet blocks Workers) | Helius `RPC_URL` secret | Helius `RPC_URL` secret |
| Hot key | throwaway unfunded key in `.dev.vars` (prepare and reads work; faucet and relay fail at simulation) | `HOT_KEY` secret, funded by `scripts/platform-hot-key.mjs` | separate `HOT_KEY` |
| Turnstile | off (no secret) | test or real `TURNSTILE_SECRET` once the app renders the widget | real secret, **required** (the faucet is closed without it) |
| Sign-in | `NONCE_SECRET` in `.dev.vars` | `NONCE_SECRET` secret (any random 32 bytes) | separate `NONCE_SECRET` |
| Deploy | none | `npm run db:migrate:staging` then `npm run deploy:staging` (in `workers/platform`), then `node scripts/smoke.mjs <url>` | same with `:production`, after staging passes |

**Migrate before deploy, always.** Indexer feature handlers (duels, tournaments) write to the tables of their own migrations in a second batch after the core rows. If a migration is missing the indexer keeps working but logs `indexer.handler_batch_failed` and those rows are skipped until a force reindex (`scripts/reindex.mjs`).

Status 2026-12-04: nothing is deployed yet. `account_id` is set in `wrangler.jsonc`. D1/KV ids, secrets and the first deploy wait on HUMAN-NEEDED H0/H4.

## Wave 0: memory and scaffolding (orchestrator)
Roadmap saved verbatim, tracker, curriculum map, agent rules, briefs, ADR 0001 (free platform choices), npm workspaces (`workers/*`, `packages/*`), `packages/shared`, `workers/platform` skeleton, JS CI.

## Wave 1: foundations (5 sessions)
| Workstream | Scope | Depends on |
|---|---|---|
| `platform-core` | Hono API, D1 schema conventions + Drizzle, zod validation, errors, logs, OpenAPI; Sign-In With Solana (nonce, replay protection, cookie sessions); Turnstile; rate limits; port `/state` `/faucet` `/prepare` `/relay` `/feedback` from `ops/server.mjs`; serve the app from the Worker; staging + prod deploy on workers.dev | Wave 0 |
| `indexer` | chain → D1 read model (pools, rounds, tickets, prices, claims), backfill + live, idempotent; ticket history API; emits shared events | Wave 0 |
| `realtime` | VaultRoom DO: live pot, ticket stream, crowd, presence, heartbeats, reconnect; app stops polling every 4 s | Wave 0 |
| `chain-v2` | program: `emit!` events, `fund_pot`, beginner-leg support if layout-safe, `Duel` escrow, `Tournament` prize escrow (merkle claims); LiteSVM tests; canary pool deploy | Wave 0 |
| `app-foundation` | JS → TS, split `App.jsx` into feature modules, router, TanStack Query, Zustand, Wallet Standard (Phantom, Solflare) + burner linking, PostHog events for every Part 10.5 metric + feature flags, error tracking, Playwright e2e, Part 2 partial fixes | Wave 0 |

**Gate:** all five merged; staging deploy; ported smoke test buys and tails tickets with fresh wallets; WebSocket reconnect test; indexer rebuild equals live counts → **hackathon candidate**.

## Wave 2: player and game layer (6)
`profiles-stats` · `progression` · `leaderboards` · `vault-modes` · `insights` · `sharing-growth`

**Start condition:** launch once `platform-core` and `indexer` have merged (profiles, leaderboards, progression and insights read the indexer's tables). `vault-modes` also needs `chain-v2`; `sharing-growth` needs only `platform-core` but fills its cards from the indexer. Land `packages/shared/src/stats.ts` (profiles-stats), `modes.ts` (vault-modes) and the `jobs.ts` cron registry first, in small PRs. Briefs: `briefs/<workstream>.md`.

## Wave 3: social and community (6)
`social-graph` · `discussions` · `chat` · `communities` · `moderation` · `notifications` (can start right after `platform-core` merges)

**Start condition:** launch once `platform-core` and `indexer` have merged (done) and `profiles-stats` has merged handles, profile cards and the privacy fields (chat, discussions, communities and social-graph all show people through them). `realtime` must be merged (chat copies `VaultRoom`). Only the community leaderboard (`communities`) waits for `leaderboards`' scope engine; that row can finish last. Six sessions exceed the cap of five at once: start `moderation`, `notifications`, `social-graph`, `chat` and `discussions` first, and `communities` when a slot frees. Each of the first three lands one small contract PR in its first hour; the rest are listed in `briefs/wave3-contracts.md` (read it with your brief). Orchestrator to do before launch: create the R2 bucket `safecrack-files` if allowed (HUMAN-NEEDED H-W3), set `VAPID_*` secrets, and set `FEATURE_*` vars to `off`.

## Wave 4: competition (4)
`tournaments` · `head-to-head` · `teams` · `spectator-events`

## Wave 5: intelligence (3)
`ai-assistant` · `ai-market-community` · `analytics-data`

## Wave 6: ecosystem and developers (5)
`public-api` · `sdk-webhooks` · `embed-portal` · `partners` · `solana-extras`

## Wave 7: production (3)
`crank-cloudflare` (retire Railway before its credit ends ~3 Jan 2027) · `observability-reliability` · `security-compliance`

Waves overlap when dependencies allow. The orchestrator writes each brief just before launch, using what earlier waves actually built.

## Hackathon freeze
- Submissions close **Tue 8 Dec 2026, 10:00 pm Lagos**. Heris is away Mon 7 Dec.
- The demo is whatever has passed e2e on staging. Unfinished features stay behind flags.
- Tag `hackathon-submission` by **Tue 8 Dec, 6:00 pm Lagos**. Production stays on that tag through judging (until 15 Dec); later waves deploy to staging until then.
- Agents draft the write-up, the 3-minute video script and screen captures. Heris records the voice-over and submits.

## Review and merge
1. The session opens a PR with `wt pr`.
2. The orchestrator runs an independent review agent on the diff, without the author's notes.
3. The author fixes the findings.
4. The PR merges when CI (cargo test, Vitest, Workers tests, Playwright, typecheck, lint, gitleaks) is green.
5. Before every merge, `wt ls` is checked for overlapping files.
