# Curriculum map (Part 13)

Each Part 13 item points to the research notes (`docs/research/`), ADRs (`docs/adr/`) and code that teach it, so Heris can study what agents researched and built.
Agents fill **Where to learn it** when their research note or code covers an item.

| ID | Area | Topic | Where to learn it |
|---|---|---|---|
| L13.1.01 | Advanced Frontend Engineering | Advanced React || [react-architecture-state](../research/react-architecture-state.md); `app/src/features/` |
| L13.1.02 | Advanced Frontend Engineering | TypeScript || [react-architecture-state](../research/react-architecture-state.md) (TypeScript); `app/src/tsconfig` strict + `noUncheckedIndexedAccess` |
| L13.1.03 | Advanced Frontend Engineering | Component architecture || [react-architecture-state](../research/react-architecture-state.md) (feature folders); `app/src/features/`, `app/src/components/` |
| L13.1.04 | Advanced Frontend Engineering | Component composition || `app/src/app/AppShell.tsx` (shell + `<Outlet/>`), `app/src/features/vault/VaultPage.tsx` |
| L13.1.05 | Advanced Frontend Engineering | State management || [react-architecture-state](../research/react-architecture-state.md) (three kinds of state); [ADR 0006](../adr/0006-app-foundation-router-state-workspace.md) |
| L13.1.06 | Advanced Frontend Engineering | Zustand || [react-architecture-state](../research/react-architecture-state.md); `app/src/state/ui.ts`, `app/src/state/wallet.ts` |
| L13.1.07 | Advanced Frontend Engineering | Redux Toolkit || [ADR 0006](../adr/0006-app-foundation-router-state-workspace.md) (why not Redux Toolkit) |
| L13.1.08 | Advanced Frontend Engineering | React Context || [ADR 0006](../adr/0006-app-foundation-router-state-workspace.md) (why not Context for shared state) |
| L13.1.09 | Advanced Frontend Engineering | Custom hooks || `app/src/state/game.ts` (`useGameState`), `app/src/lib/flags.ts` (`useFlag`), `app/src/features/tail/useFresh.ts` |
| L13.1.10 | Advanced Frontend Engineering | Server state management || [react-architecture-state](../research/react-architecture-state.md) (TanStack Query + expectations); `app/src/state/game.ts` |
| L13.1.11 | Advanced Frontend Engineering | React Query / TanStack Query || [react-architecture-state](../research/react-architecture-state.md); `app/src/state/game.ts` |
| L13.1.12 | Advanced Frontend Engineering | Rendering lifecycle |  |
| L13.1.13 | Advanced Frontend Engineering | Memoization |  |
| L13.1.14 | Advanced Frontend Engineering | Performance optimization |  |
| L13.1.15 | Advanced Frontend Engineering | Lazy loading |  |
| L13.1.16 | Advanced Frontend Engineering | Code splitting |  |
| L13.1.17 | Advanced Frontend Engineering | Error boundaries || [react-architecture-state](../research/react-architecture-state.md) (errors and loading); `ScreenBoundary` in `app/src/app/AppShell.tsx` |
| L13.1.18 | Advanced Frontend Engineering | Frontend architecture || [react-architecture-state](../research/react-architecture-state.md); [ADR 0006](../adr/0006-app-foundation-router-state-workspace.md) |
| L13.1.19 | Advanced Frontend Engineering | Design patterns |  |
| L13.1.20 | Advanced Frontend Engineering | API integration || `app/src/lib/api.ts`, `app/src/lib/chain.ts`, `app/src/lib/auth.ts` |
| L13.1.21 | Advanced Frontend Engineering | Responsive design |  |
| L13.1.22 | Advanced Frontend Engineering | Design systems |  |
| L13.1.23 | Advanced Frontend Engineering | Design tokens |  |
| L13.1.24 | Advanced Frontend Engineering | Interaction design |  |
| L13.1.25 | Advanced Frontend Engineering | Micro-interactions |  |
| L13.1.26 | Advanced Frontend Engineering | Motion design |  |
| L13.1.27 | Advanced Frontend Engineering | Accessibility |  |
| L13.1.28 | Advanced Frontend Engineering | WCAG |  |
| L13.1.29 | Advanced Frontend Engineering | Keyboard navigation |  |
| L13.1.30 | Advanced Frontend Engineering | Screen reader support |  |
| L13.1.31 | Advanced Frontend Engineering | PWA architecture | [web-push-vapid](../research/web-push-vapid.md) (service worker `push` and `notificationclick`, permission flow, iOS install rule); [sw.js](../../app/public/sw.js); [usePush.ts](../../app/src/features/notifications/usePush.ts) |
| L13.1.32 | Advanced Frontend Engineering | Offline-first design |  |
| L13.1.33 | Advanced Frontend Engineering | Data visualization |  |
| L13.1.34 | Advanced Frontend Engineering | Dashboard design || [ADR 0032](../adr/0032-partner-analytics-privacy.md) (counts, small-number rule); `app/src/features/partners/DashboardPage.tsx`, `AnalyticsTab.tsx` |
| L13.1.35 | Advanced Frontend Engineering | Optimistic UI || [react-architecture-state](../research/react-architecture-state.md) (expectations); `app/src/lib/game.ts` (`withExpected`) |
| L13.1.36 | Advanced Frontend Engineering | Loading states || `app/src/app/AppShell.tsx` (skeleton), `app/src/features/ticket-builder/BuyTrack.tsx` |
| L13.1.37 | Advanced Frontend Engineering | Error states || `app/src/app/AppShell.tsx` (offline, `ScreenBoundary`), `app/src/state/actions.ts` (`buyErrorText`) |
| L13.1.38 | Advanced Frontend Engineering | Empty states |  |
| L13.1.39 | Advanced Frontend Engineering / Frontend Testing | Vitest || [react-architecture-state](../research/react-architecture-state.md) (Testing); `app/src/**/*.test.ts(x)` |
| L13.1.40 | Advanced Frontend Engineering / Frontend Testing | React Testing Library || `app/src/features/ticket-builder/Builder.test.tsx`, `app/src/features/reveal/Reveal.test.tsx` |
| L13.1.41 | Advanced Frontend Engineering / Frontend Testing | Playwright || [react-architecture-state](../research/react-architecture-state.md) (Testing); `app/e2e/flow.spec.ts`, `app/playwright.config.ts` |
| L13.1.42 | Advanced Frontend Engineering / Frontend Testing | Component testing || `app/src/features/reveal/Reveal.test.tsx` |
| L13.1.43 | Advanced Frontend Engineering / Frontend Testing | Integration testing || `app/src/features/ticket-builder/Builder.test.tsx` (real shell, faked server) |
| L13.1.44 | Advanced Frontend Engineering / Frontend Testing | End-to-end testing || `app/e2e/flow.spec.ts` with `app/e2e/mock-api.ts` |
| L13.1.45 | Advanced Frontend Engineering / Frontend Testing | Visual regression testing || `app/e2e/screens.spec.ts`, `docs/research/app-foundation-screens/` |
| L13.1.46 | Advanced Frontend Engineering / Frontend Testing | Accessibility testing || `app/e2e/flow.spec.ts` (axe WCAG 2 AA on every journey) |
| L13.2.01 | Backend Engineering / Backend Fundamentals | Client-server architecture | `docs/research/hono-workers-lifecycle.md`; `workers/platform/src/index.ts` (one Worker serves app and API) |
| L13.2.02 | Backend Engineering / Backend Fundamentals | HTTP | `docs/research/hono-workers-lifecycle.md`; `workers/platform/src/routes/` |
| L13.2.03 | Backend Engineering / Backend Fundamentals | HTTPS | `docs/research/siws-sessions.md` (Secure and `__Host-` cookies need HTTPS) |
| L13.2.04 | Backend Engineering / Backend Fundamentals | Request-response lifecycle | `docs/research/hono-workers-lifecycle.md` (isolates, CPU vs wall time, middleware order) |
| L13.2.05 | Backend Engineering / Backend Fundamentals | REST APIs | `workers/platform/src/routes/game.ts`, `/api/v1/openapi.json` |
| L13.2.06 | Backend Engineering / Backend Fundamentals | Routing | `docs/research/hono-workers-lifecycle.md`; `workers/platform/src/routes/index.ts` |
| L13.2.07 | Backend Engineering / Backend Fundamentals | Controllers | `workers/platform/src/routes/auth.ts`, `workers/platform/src/routes/game.ts` |
| L13.2.08 | Backend Engineering / Backend Fundamentals | Services | `workers/platform/src/lib/game/` (reads, tickets, faucet), `workers/platform/src/auth/session.ts` |
| L13.2.09 | Backend Engineering / Backend Fundamentals | Middleware | `docs/research/hono-workers-lifecycle.md`; `workers/platform/src/lib/log.ts`, `workers/platform/src/auth/session.ts` (`requireSession`) |
| L13.2.10 | Backend Engineering / Backend Fundamentals | Business logic separation | `docs/adr/0002-platform-core.md` section 6 (the `GameReads` seam); `workers/platform/src/lib/game/` |
| L13.2.11 | Backend Engineering / Backend Fundamentals | Authentication | `docs/research/siws-sessions.md`; `workers/platform/src/routes/auth.ts` |
| L13.2.12 | Backend Engineering / Backend Fundamentals | Authorization | `workers/platform/src/auth/session.ts` (`requireSession`); relay owner checks in `workers/platform/src/lib/game/tickets.ts` |
| L13.2.13 | Backend Engineering / Backend Fundamentals | Sessions | `docs/research/siws-sessions.md`; `docs/adr/0002-platform-core.md` section 2 |
| L13.2.14 | Backend Engineering / Backend Fundamentals | JWT | `docs/research/siws-sessions.md` (why not JWT) |
| L13.2.15 | Backend Engineering / Backend Fundamentals | API validation | `docs/research/hono-workers-lifecycle.md`; `workers/platform/src/lib/validate.ts` (zod 4) |
| L13.2.16 | Backend Engineering / Backend Fundamentals | Error handling | `workers/platform/src/lib/errors.ts` (one error shape with request ids) |
| L13.2.17 | Backend Engineering / Backend Fundamentals | Logging | `workers/platform/src/lib/log.ts` (one JSON line per request) |
| L13.2.18 | Backend Engineering / Backend Fundamentals | Environment variables | `workers/platform/wrangler.jsonc` vars, `.dev.vars`; WAVES.md Environments |
| L13.2.19 | Backend Engineering / Backend Fundamentals | Secrets management | `docs/adr/0002-platform-core.md` section 3 (hot key as a Worker secret); `workers/platform/src/lib/solana/hot-key.ts` |
| L13.2.20 | Backend Engineering / Backend Fundamentals | API versioning | `workers/platform/src/routes/index.ts` (`/api/v1`, OpenAPI version) |
| L13.2.21 | Backend Engineering / Advanced Backend | Asynchronous programming |  |
| L13.2.22 | Backend Engineering / Advanced Backend | Event-driven architecture | [ADR 0003](../adr/0003-indexing-strategy.md) · [publish.ts](../../workers/platform/src/indexer/publish.ts) (events → queue → consumers, VaultRoom) |
| L13.2.23 | Backend Engineering / Advanced Backend | Message queues | [note](../research/idempotent-event-processing.md) (Cloudflare Queues, at-least-once, free limits) · [wrangler.jsonc](../../workers/platform/wrangler.jsonc) `safecrack-events` |
| L13.2.24 | Backend Engineering / Advanced Backend | Background jobs | [note](../research/idempotent-event-processing.md) · [publish.ts](../../workers/platform/src/indexer/publish.ts) `handleQueue` |
| L13.2.25 | Backend Engineering / Advanced Backend | Cron jobs | [ADR 0003](../adr/0003-indexing-strategy.md) · [scheduled.ts](../../workers/platform/src/indexer/scheduled.ts) (poll every minute, reconcile every 10) · [cron budget note](../research/worker-cron-budget.md) · [ADR 0019](../adr/0019-scheduled-worker-budget.md) · [job schedule](../../workers/platform/src/jobs.ts) |
| L13.2.26 | Backend Engineering / Advanced Backend | Job scheduling |  |
| L13.2.27 | Backend Engineering / Advanced Backend | Event processing | [note](../research/idempotent-event-processing.md) · [apply.ts](../../workers/platform/src/indexer/apply.ts) |
| L13.2.28 | Backend Engineering / Advanced Backend | Event sourcing fundamentals | [note](../research/idempotent-event-processing.md) (the read model as a rebuildable view of the chain log) · [scripts/reindex.mjs](../../scripts/reindex.mjs) |
| L13.2.29 | Backend Engineering / Advanced Backend | Idempotency | `docs/adr/0002-platform-core.md` section 1 (chain rows keyed by event id, upserts); single-use nonces in `docs/research/siws-sessions.md`; [note](../research/idempotent-event-processing.md) · [apply.ts](../../workers/platform/src/indexer/apply.ts) · tests in [indexer-apply.test.ts](../../workers/platform/test/indexer-apply.test.ts) |
| L13.2.30 | Backend Engineering / Advanced Backend | Retry mechanisms | [note](../research/helius-webhooks.md) (Helius retries) · [note](../research/idempotent-event-processing.md) (queue retries) · [sync.ts](../../workers/platform/src/indexer/sync.ts) (cursor only moves after success) |
| L13.2.31 | Backend Engineering / Advanced Backend | Dead-letter queues | [note](../research/idempotent-event-processing.md) (what happens after `max_retries`; a DLQ isn't configured yet) |
| L13.2.32 | Backend Engineering / Advanced Backend | Distributed transactions |  |
| L13.2.33 | Backend Engineering / Advanced Backend | Concurrency | `docs/research/siws-sessions.md` (atomic nonce `UPDATE ... RETURNING`); `docs/research/turnstile-rate-limits.md` (Durable Objects are single-threaded) |
| L13.2.34 | Backend Engineering / Advanced Backend | Race conditions | `docs/research/siws-sessions.md` (two sign-ins racing for one nonce); [note](../research/idempotent-event-processing.md) (webhook vs poll, overlapping crons, chain moving during a rebuild) |
| L13.2.35 | Backend Engineering / Advanced Backend | Distributed locking |  |
| L13.2.36 | Backend Engineering / Advanced Backend | Rate limiting | `docs/research/turnstile-rate-limits.md`; `workers/platform/src/lib/rate-limit.ts` |
| L13.2.37 | Backend Engineering / Advanced Backend | Caching | `docs/adr/0002-platform-core.md` section 6; `workers/platform/src/lib/game/reads.ts` (3 s cache with request coalescing) |
| L13.2.38 | Backend Engineering / Advanced Backend | Circuit breakers |  |
| L13.2.39 | Backend Engineering / Advanced Backend | Fault tolerance |  |
| L13.2.40 | Backend Engineering / Advanced Backend | Graceful degradation | `docs/research/hono-workers-lifecycle.md` (clear 503 when RPC or hot key is missing); Turnstile fails closed in `docs/research/turnstile-rate-limits.md` |
| L13.2.41 | Backend Engineering / Advanced Backend | Horizontal scaling |  |
| L13.3.01 | Database Engineering | Relational databases | `docs/research/d1-drizzle.md` |
| L13.3.02 | Database Engineering | SQL | `docs/research/d1-drizzle.md`; `workers/platform/migrations/0002_platform_core.sql` |
| L13.3.03 | Database Engineering | PostgreSQL |  |
| L13.3.04 | Database Engineering | SQLite | `docs/research/d1-drizzle.md` |
| L13.3.05 | Database Engineering | Database normalization |  |
| L13.3.06 | Database Engineering | Database relationships |  |
| L13.3.07 | Database Engineering | Primary keys | `docs/adr/0002-platform-core.md` section 1; `workers/platform/migrations/0002_platform_core.sql` |
| L13.3.08 | Database Engineering | Foreign keys | `sessions.wallet REFERENCES players` in `workers/platform/migrations/0002_platform_core.sql` |
| L13.3.09 | Database Engineering | Constraints | `workers/platform/migrations/0002_platform_core.sql` (NOT NULL, PRIMARY KEY) |
| L13.3.10 | Database Engineering | Indexes | `docs/research/d1-drizzle.md` (D1 bills rows scanned); `docs/adr/0002-platform-core.md` section 1 |
| L13.3.11 | Database Engineering | Composite indexes |  |
| L13.3.12 | Database Engineering | Database migrations | `docs/research/d1-drizzle.md`; `docs/adr/0002-platform-core.md` section 1 |
| L13.3.13 | Database Engineering | Transactions | `docs/research/d1-drizzle.md` (`batch` instead of BEGIN/COMMIT); `workers/platform/src/auth/session.ts` |
| L13.3.14 | Database Engineering | ACID properties |  |
| L13.3.15 | Database Engineering | Joins |  |
| L13.3.16 | Database Engineering | Aggregations |  |
| L13.3.17 | Database Engineering | Query optimization | `docs/research/d1-drizzle.md` (indexes vs rows scanned) |
| L13.3.18 | Database Engineering | Query execution plans |  |
| L13.3.19 | Database Engineering | Connection pooling |  |
| L13.3.20 | Database Engineering | Isolation levels |  |
| L13.3.21 | Database Engineering | Row-level locking |  |
| L13.3.22 | Database Engineering | Optimistic concurrency | `docs/research/siws-sessions.md` (`UPDATE ... WHERE used_at IS NULL RETURNING`) |
| L13.3.23 | Database Engineering | Database replication |  |
| L13.3.24 | Database Engineering | Read replicas |  |
| L13.3.25 | Database Engineering | Database partitioning |  |
| L13.3.26 | Database Engineering | Backups | `docs/research/d1-drizzle.md` (Time Travel); [backups-without-r2](../research/backups-without-r2.md); [ADR 0035](../adr/0035-observability-and-reliability.md) d4; `scripts/backup-d1.mjs` |
| L13.3.27 | Database Engineering | Disaster recovery | [restore runbook](../ops/runbooks/restore.md); [drills](../ops/drills/); `scripts/restore-drill.mjs` |
| L13.3.28 | Database Engineering | Data retention | `docs/research/siws-sessions.md` (expired nonces and sessions pruned); [ADR 0013](../adr/0013-safety-model.md) decision 6 and `workers/platform/src/safety/retention.ts` (reports, removed text, log); [Chat SQLite retention](../research/chat-on-durable-objects.md) and [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts) (author-deleted text) |
| L13.3.29 | Database Engineering | Audit logs |  |
| L13.3.30 | Database Engineering | Data modeling | `docs/adr/0002-platform-core.md` section 1 (conventions) |
| L13.3.31 | Database Engineering | Multi-tenant architecture |  |
| L13.3.32 | Database Engineering | SQL versus NoSQL |  |
| L13.3.33 | Database Engineering | Caching layers | `docs/adr/0002-platform-core.md` section 6 |
| L13.3.34 | Database Engineering | Materialized views |  |
| L13.3.35 | Database Engineering / Technologies | PostgreSQL |  |
| L13.3.36 | Database Engineering / Technologies | Supabase |  |
| L13.3.37 | Database Engineering / Technologies | Cloudflare D1 | `docs/research/d1-drizzle.md`; ADR 0001 |
| L13.3.38 | Database Engineering / Technologies | Redis |  |
| L13.3.39 | Database Engineering / Technologies | Drizzle ORM | `docs/research/d1-drizzle.md`; `workers/platform/src/lib/db/schema/` |
| L13.3.40 | Database Engineering / Technologies | Prisma ORM |  |
| L13.4.01 | Solana Blockchain Development / Solana Fundamentals | Blockchain architecture |  |
| L13.4.02 | Solana Blockchain Development / Solana Fundamentals | Solana architecture |  |
| L13.4.03 | Solana Blockchain Development / Solana Fundamentals | Accounts model |  |
| L13.4.04 | Solana Blockchain Development / Solana Fundamentals | Account ownership |  |
| L13.4.05 | Solana Blockchain Development / Solana Fundamentals | Programs |  |
| L13.4.06 | Solana Blockchain Development / Solana Fundamentals | Instructions | [note](../research/solana-transactions-and-rpc-history.md) · [decode.ts](../../workers/platform/src/indexer/decode.ts), [idl-coder.ts](../../workers/platform/src/indexer/idl-coder.ts) (instruction data + accounts) |
| L13.4.07 | Solana Blockchain Development / Solana Fundamentals | Transactions | [note](../research/solana-transactions-and-rpc-history.md) · [decode.ts](../../workers/platform/src/indexer/decode.ts) · recorded devnet txs in [fixtures](../../workers/platform/test/fixtures/indexer-transactions.json) |
| L13.4.08 | Solana Blockchain Development / Solana Fundamentals | Transaction signatures | [note](../research/solana-transactions-and-rpc-history.md) (signatures as tx ids, `getSignaturesForAddress` paging) · [sync.ts](../../workers/platform/src/indexer/sync.ts) |
| L13.4.09 | Solana Blockchain Development / Solana Fundamentals | Transaction confirmation | [note](../research/solana-transactions-and-rpc-history.md) (commitment levels) · [ADR 0003](../adr/0003-indexing-strategy.md) (why `confirmed`) |
| L13.4.10 | Solana Blockchain Development / Solana Fundamentals | Transaction finality | [note](../research/solana-transactions-and-rpc-history.md) (`confirmed` vs `finalized`) · [ADR 0003](../adr/0003-indexing-strategy.md) · [reconcile.ts](../../workers/platform/src/indexer/reconcile.ts) as the safety net |
| L13.4.11 | Solana Blockchain Development / Solana Fundamentals | Validators |  |
| L13.4.12 | Solana Blockchain Development / Solana Fundamentals | RPC architecture | [note](../research/solana-transactions-and-rpc-history.md) (history methods, credits, Workers get 403 on public devnet) · [rpc.ts](../../workers/platform/src/indexer/rpc.ts) |
| L13.4.13 | Solana Blockchain Development / Solana Fundamentals | WebSocket subscriptions | [note](../research/solana-transactions-and-rpc-history.md) and [note](../research/helius-webhooks.md) (why the indexer uses a Helius webhook instead of `logsSubscribe`) |
| L13.4.14 | Solana Blockchain Development / Solana Fundamentals | Clusters |  |
| L13.4.15 | Solana Blockchain Development / Solana Fundamentals | Devnet |  |
| L13.4.16 | Solana Blockchain Development / Solana Fundamentals | Testnet |  |
| L13.4.17 | Solana Blockchain Development / Solana Fundamentals | Mainnet |  |
| L13.4.18 | Solana Blockchain Development / Solana Fundamentals | Transaction fees |  |
| L13.4.19 | Solana Blockchain Development / Solana Fundamentals | Compute units |  |
| L13.4.20 | Solana Blockchain Development / Solana Fundamentals | SPL tokens |  |
| L13.4.21 | Solana Blockchain Development / Solana Fundamentals | Associated token accounts | [pm-amm](../research/pm-amm.md) (a buy needs the YES, NO and collateral accounts; the relayer pays their rent); `buyInstructions` in [pmamm.ts](../../app/src/features/call-markets/pmamm.ts) |
| L13.4.22 | Solana Blockchain Development / Solana Fundamentals | USDC |  |
| L13.4.23 | Solana Blockchain Development / Solana Fundamentals | Token decimals |  |
| L13.4.24 | Solana Blockchain Development / Rust | Rust syntax |  |
| L13.4.25 | Solana Blockchain Development / Rust | Ownership |  |
| L13.4.26 | Solana Blockchain Development / Rust | Borrowing |  |
| L13.4.27 | Solana Blockchain Development / Rust | Lifetimes |  |
| L13.4.28 | Solana Blockchain Development / Rust | Structs |  |
| L13.4.29 | Solana Blockchain Development / Rust | Enums |  |
| L13.4.30 | Solana Blockchain Development / Rust | Traits |  |
| L13.4.31 | Solana Blockchain Development / Rust | Error handling |  |
| L13.4.32 | Solana Blockchain Development / Rust | Memory management |  |
| L13.4.33 | Solana Blockchain Development / Rust | Async fundamentals |  |
| L13.4.34 | Solana Blockchain Development / Anchor And Program Development | Anchor framework | [upgrades note](../research/anchor-accounts-and-upgrades.md); [ADR 0004](../adr/0004-chain-v2-escrows-beginner-legs-events.md); `programs/safecrack/src/lib.rs` |
| L13.4.35 | Solana Blockchain Development / Anchor And Program Development | Program architecture | [ADR 0004](../adr/0004-chain-v2-escrows-beginner-legs-events.md); `programs/safecrack/src/` (lib, state, math, merkle) |
| L13.4.36 | Solana Blockchain Development / Anchor And Program Development | PDAs | [PDAs and escrows](../research/pdas-and-escrows.md); `state.rs` seeds |
| L13.4.37 | Solana Blockchain Development / Anchor And Program Development | CPIs | [PDAs and escrows](../research/pdas-and-escrows.md) (token CPIs signed by PDAs); `send_tokens` in `programs/safecrack/src/lib.rs` |
| L13.4.38 | Solana Blockchain Development / Anchor And Program Development | Account validation | [security checklist](../research/program-security-checklist.md) rows 1-4; `#[derive(Accounts)]` structs in `programs/safecrack/src/lib.rs` |
| L13.4.39 | Solana Blockchain Development / Anchor And Program Development | Instruction design | [ADR 0004](../adr/0004-chain-v2-escrows-beginner-legs-events.md) (duel and tournament flows); [PDAs and escrows](../research/pdas-and-escrows.md) |
| L13.4.40 | Solana Blockchain Development / Anchor And Program Development | Account constraints | [PDAs and escrows](../research/pdas-and-escrows.md); [security checklist](../research/program-security-checklist.md) |
| L13.4.41 | Solana Blockchain Development / Anchor And Program Development | Program state | [upgrades note](../research/anchor-accounts-and-upgrades.md) (account layout); `state.rs` |
| L13.4.42 | Solana Blockchain Development / Anchor And Program Development | Program deployment | [upgrades note](../research/anchor-accounts-and-upgrades.md); `ops/upgrade-program.mjs` |
| L13.4.43 | Solana Blockchain Development / Anchor And Program Development | Program upgrades | [upgrades note](../research/anchor-accounts-and-upgrades.md); `programs/safecrack/tests/compat.rs` |
| L13.4.44 | Solana Blockchain Development / Anchor And Program Development | IDL generation | [upgrades note](../research/anchor-accounts-and-upgrades.md); `idl/safecrack.json`; [note](../research/solana-transactions-and-rpc-history.md) (Anchor discriminators, events in `Program data:` logs) · [idl-coder.ts](../../workers/platform/src/indexer/idl-coder.ts) decodes straight from `idl/safecrack.json` |
| L13.4.45 | Solana Blockchain Development / Anchor And Program Development | TypeScript clients | `ops/lib.mjs`, `ops/canary.mjs` (Anchor TS client); `packages/shared/src/chain-events.ts` |
| L13.4.46 | Solana Blockchain Development / Anchor And Program Development | Smart contract testing | [canary results](../research/chain-v2-canary.md); `programs/safecrack/tests/` (LiteSVM) |
| L13.4.47 | Solana Blockchain Development / Transaction Engineering | Transaction construction |  |
| L13.4.48 | Solana Blockchain Development / Transaction Engineering | Transaction signing |  |
| L13.4.49 | Solana Blockchain Development / Transaction Engineering | Transaction simulation |  |
| L13.4.50 | Solana Blockchain Development / Transaction Engineering | Transaction submission |  |
| L13.4.51 | Solana Blockchain Development / Transaction Engineering | Transaction confirmation | [note](../research/solana-transactions-and-rpc-history.md) · [ADR 0003](../adr/0003-indexing-strategy.md) |
| L13.4.52 | Solana Blockchain Development / Transaction Engineering | Blockhash management |  |
| L13.4.53 | Solana Blockchain Development / Transaction Engineering | Transaction retries |  |
| L13.4.54 | Solana Blockchain Development / Transaction Engineering | Priority fees |  |
| L13.4.55 | Solana Blockchain Development / Transaction Engineering | Compute budget |  |
| L13.4.56 | Solana Blockchain Development / Transaction Engineering | Versioned transactions |  |
| L13.4.57 | Solana Blockchain Development / Transaction Engineering | Address Lookup Tables |  |
| L13.4.58 | Solana Blockchain Development / Transaction Engineering | Transaction status monitoring | [note](../research/helius-webhooks.md) · [ADR 0003](../adr/0003-indexing-strategy.md) · [sync.ts](../../workers/platform/src/indexer/sync.ts) (forward poll) · [scripts/reindex.mjs](../../scripts/reindex.mjs) |
| L13.4.59 | Solana Blockchain Development / Blockchain Security | Signer validation | [security checklist](../research/program-security-checklist.md) |
| L13.4.60 | Solana Blockchain Development / Blockchain Security | Account ownership validation | [security checklist](../research/program-security-checklist.md) |
| L13.4.61 | Solana Blockchain Development / Blockchain Security | PDA validation | [security checklist](../research/program-security-checklist.md) row 3; [PDAs and escrows](../research/pdas-and-escrows.md) |
| L13.4.62 | Solana Blockchain Development / Blockchain Security | Access control | [security checklist](../research/program-security-checklist.md) |
| L13.4.63 | Solana Blockchain Development / Blockchain Security | Arithmetic overflow | [security checklist](../research/program-security-checklist.md) |
| L13.4.64 | Solana Blockchain Development / Blockchain Security | Integer precision | [security checklist](../research/program-security-checklist.md) |
| L13.4.65 | Solana Blockchain Development / Blockchain Security | CPI security | [security checklist](../research/program-security-checklist.md) |
| L13.4.66 | Solana Blockchain Development / Blockchain Security | Account substitution attacks | [security checklist](../research/program-security-checklist.md) |
| L13.4.67 | Solana Blockchain Development / Blockchain Security | Token authority validation | [security checklist](../research/program-security-checklist.md) |
| L13.4.68 | Solana Blockchain Development / Blockchain Security | Treasury security | [security checklist](../research/program-security-checklist.md) row 9; [merkle distributors](../research/merkle-distributors.md) |
| L13.4.69 | Solana Blockchain Development / Blockchain Security | Program upgrade authority | [security checklist](../research/program-security-checklist.md) row 12; [upgrades note](../research/anchor-accounts-and-upgrades.md) |
| L13.4.70 | Solana Blockchain Development / Blockchain Security | Smart contract audits | [security checklist](../research/program-security-checklist.md) |
| L13.4.71 | Solana Blockchain Development / Blockchain Security | Fuzz testing | [security checklist](../research/program-security-checklist.md) (fuzz section); `math.rs` tests |
| L13.4.72 | Solana Blockchain Development / Blockchain Security | Invariant testing | [security checklist](../research/program-security-checklist.md); `money_is_conserved_over_random_rounds` in `tests/features.rs` |
| L13.5.01 | Oracles And Market Data | Oracle fundamentals |  |
| L13.5.02 | Oracles And Market Data | On-chain versus off-chain data |  |
| L13.5.03 | Oracles And Market Data | Price feeds | [oracles-pyth-switchboard](../research/oracles-pyth-switchboard.md); `workers/platform/src/oracle/feeds.ts` |
| L13.5.04 | Oracles And Market Data | Oracle updates |  |
| L13.5.05 | Oracles And Market Data | Price confidence intervals | [oracles-pyth-switchboard](../research/oracles-pyth-switchboard.md); `confBps()` in `oracle/feeds.ts`; `oracle.rs` |
| L13.5.06 | Oracles And Market Data | Price freshness | [oracles-pyth-switchboard](../research/oracles-pyth-switchboard.md); `verdictOf()` in `oracle/feeds.ts` |
| L13.5.07 | Oracles And Market Data | Stale price detection | [ADR 0034](../adr/0034-solana-extras.md) D1; `test/oracle.test.ts` |
| L13.5.08 | Oracles And Market Data | Timestamps | `publish_time` vs check time in `oracle/status.ts` |
| L13.5.09 | Oracles And Market Data | Oracle manipulation |  |
| L13.5.10 | Oracles And Market Data | Data availability | Hermes now needs a key: [ADR 0034](../adr/0034-solana-extras.md) D1 |
| L13.5.11 | Oracles And Market Data | Multiple data sources | Switchboard decision: [ADR 0034](../adr/0034-solana-extras.md) D2 |
| L13.5.12 | Oracles And Market Data | Historical market data || [d1-dataset-exports](../research/d1-dataset-exports.md); prices export `GET /api/v1/exports/prices.csv`; `workers/platform/src/insights/exports.ts` |
| L13.5.13 | Oracles And Market Data | SOL/USD | `ORACLE_FEEDS[0]` in `oracle/feeds.ts` |
| L13.5.14 | Oracles And Market Data | BTC/USD | `ORACLE_FEEDS[1]` in `oracle/feeds.ts` |
| L13.5.15 | Oracles And Market Data | OHLCV |  |
| L13.5.16 | Oracles And Market Data | Market volatility || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (market: calm, normal, wild); `marketCondition()` in `packages/shared/src/stats.ts` |
| L13.5.17 | Oracles And Market Data | Price snapshots || `price_snapshots` (indexer, ADR 0003) read by `roundDetail()` in `workers/platform/src/insights/history.ts`; `app/src/features/insights/RoundPage.tsx` |
| L13.5.18 | Oracles And Market Data | Price comparisons || `signedMoveBps()` in `workers/platform/src/insights/crowd.ts` (SOL and BTC moves side by side); round page prices card |
| L13.5.19 | Oracles And Market Data | Market data normalization |  |
| L13.5.20 | Oracles And Market Data | WebSocket market feeds |  |
| L13.5.21 | Oracles And Market Data | Data validation |  |
| L13.5.22 | Oracles And Market Data | Settlement methodology |  |
| L13.5.23 | Oracles And Market Data | Deterministic settlement |  |
| L13.5.24 | Oracles And Market Data | Missing oracle update handling |  |
| L13.5.25 | Oracles And Market Data | Disputed outcome handling |  |
| L13.5.26 | Oracles And Market Data / Technologies | Pyth |  |
| L13.5.27 | Oracles And Market Data / Technologies | Switchboard |  |
| L13.5.28 | Oracles And Market Data / Technologies | Helius |  |
| L13.5.29 | Oracles And Market Data / Technologies | QuickNode |  |
| L13.5.30 | Oracles And Market Data / Technologies | CoinGecko API |  |
| L13.6.01 | Real-Time Systems | WebSockets | [transports](../research/realtime-transports.md) (WebSockets vs SSE vs polling); [vault-room.ts](../../workers/platform/src/realtime/vault-room.ts) |
| L13.6.02 | Real-Time Systems | Server-Sent Events | [transports](../research/realtime-transports.md) (why not SSE on Workers) |
| L13.6.03 | Real-Time Systems | Persistent connections | [transports](../research/realtime-transports.md); [DO note](../research/durable-objects-realtime.md) (hibernation keeps sockets open) |
| L13.6.04 | Real-Time Systems | Pub/Sub | [ADR 0005](../adr/0005-realtime-vault-protocol.md) (one room per vault, events in, messages out); [realtime/index.ts](../../workers/platform/src/realtime/index.ts) |
| L13.6.05 | Real-Time Systems | Broadcasting | [vault-room.ts](../../workers/platform/src/realtime/vault-room.ts) (`emit`/`broadcast`) |
| L13.6.06 | Real-Time Systems | Presence systems | [ordering note](../research/realtime-ordering.md) (presence throttled, no seq); [vault-room.ts](../../workers/platform/src/realtime/vault-room.ts) |
| L13.6.07 | Real-Time Systems | Connection lifecycle | [DO note](../research/durable-objects-realtime.md) (lifecycle, hibernation); [realtime-client.ts](../../packages/shared/src/realtime-client.ts) (status machine) |
| L13.6.08 | Real-Time Systems | Heartbeats | [ordering note](../research/realtime-ordering.md) (auto-response ping/pong, 50 s silence) |
| L13.6.09 | Real-Time Systems | Reconnection | [ordering note](../research/realtime-ordering.md) (jittered backoff, polling fallback, offline); [realtime-client.ts](../../packages/shared/src/realtime-client.ts) |
| L13.6.10 | Real-Time Systems | Message ordering | [ordering note](../research/realtime-ordering.md) (seq, ring buffer replay, epoch) |
| L13.6.11 | Real-Time Systems | Event delivery | [delivery note](../research/message-delivery-ordering-unread.md); [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts) |
| L13.6.12 | Real-Time Systems | State synchronization | [delivery note](../research/message-delivery-ordering-unread.md) (snapshot vs replay); [chat-client.ts](../../packages/shared/src/chat-client.ts) |
| L13.6.13 | Real-Time Systems | Connection scaling | [chat DO note](../research/chat-on-durable-objects.md) (one object per room, 300 sockets); [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts) |
| L13.6.14 | Real-Time Systems | Backpressure | [ADR 0015](../adr/0015-chat-room-protocol-persistence-dm-rules.md) (frame cap 4 KB closes 1009, strikes, cooldown, daily cap per wallet and room); [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts) |
| L13.6.15 | Real-Time Systems | Rate limiting | [ADR 0015](../adr/0015-chat-room-protocol-persistence-dm-rules.md) (5 per 10 s, slow mode, 30/min typing); [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts) |
| L13.6.16 | Real-Time Systems | Room-based communication | [chat DO note](../research/chat-on-durable-objects.md); [rooms.ts](../../workers/platform/src/chat/rooms.ts) (`roomIdFor`) |
| L13.6.17 | Real-Time Systems | Multiplayer architecture |  |
| L13.6.18 | Real-Time Systems | Shared state |  |
| L13.6.19 | Real-Time Systems | Spectator systems | [ADR 0025](../adr/0025-spectator-and-community-challenges.md); [live-counts note](../research/spectator-experience-and-live-counts.md); [reactions note](../research/reactions-at-scale-on-durable-objects.md); [spectate.ts](../../packages/shared/src/spectate.ts) |
| L13.6.20 | Real-Time Systems | Live leaderboards |  |
| L13.6.21 | Real-Time Systems | Real-time chat | [ADR 0015](../adr/0015-chat-room-protocol-persistence-dm-rules.md); [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts); [chat-client.ts](../../packages/shared/src/chat-client.ts); [RoomView.tsx](../../app/src/features/chat/RoomView.tsx) |
| L13.6.22 | Real-Time Systems | Concurrent actions |  |
| L13.6.23 | Real-Time Systems / Technologies | Cloudflare Durable Objects |  |
| L13.6.24 | Real-Time Systems / Technologies | Supabase Realtime |  |
| L13.6.25 | Real-Time Systems / Technologies | Redis Pub/Sub |  |
| L13.6.26 | Real-Time Systems / Technologies | WebSockets |  |
| L13.7.01 | Cloudflare Engineering / Cloudflare Fundamentals | Edge computing |  |
| L13.7.02 | Cloudflare Engineering / Cloudflare Fundamentals | Serverless architecture |  |
| L13.7.03 | Cloudflare Engineering / Cloudflare Fundamentals | CDN |  |
| L13.7.04 | Cloudflare Engineering / Cloudflare Fundamentals | DNS |  |
| L13.7.05 | Cloudflare Engineering / Cloudflare Fundamentals | Caching | [routes/realtime.ts](../../workers/platform/src/routes/realtime.ts) (snapshot cached 5 s at the edge) |
| L13.7.06 | Cloudflare Engineering / Cloudflare Fundamentals | Cache invalidation |  |
| L13.7.07 | Cloudflare Engineering / Cloudflare Fundamentals | TLS |  |
| L13.7.08 | Cloudflare Engineering / Cloudflare Fundamentals | Reverse proxies |  |
| L13.7.09 | Cloudflare Engineering / Cloudflare Fundamentals | Global networking |  |
| L13.7.10 | Cloudflare Engineering / Cloudflare Fundamentals | Edge security |  |
| L13.7.11 | Cloudflare Engineering / Workers | Worker architecture |  |
| L13.7.12 | Cloudflare Engineering / Workers | Request handlers | [routes/realtime.ts](../../workers/platform/src/routes/realtime.ts) |
| L13.7.13 | Cloudflare Engineering / Workers | Routing |  |
| L13.7.14 | Cloudflare Engineering / Workers | Middleware |  |
| L13.7.15 | Cloudflare Engineering / Workers | Environment bindings | [realtime/index.ts](../../workers/platform/src/realtime/index.ts) (`VAULT_ROOM` binding, RPC stub) |
| L13.7.16 | Cloudflare Engineering / Workers | Secrets |  |
| L13.7.17 | Cloudflare Engineering / Workers | API development |  |
| L13.7.18 | Cloudflare Engineering / Workers | Scheduled jobs |  |
| L13.7.19 | Cloudflare Engineering / Workers | Deployment |  |
| L13.7.20 | Cloudflare Engineering / Workers | Service bindings |  |
| L13.7.21 | Cloudflare Engineering / Durable Objects | Stateful serverless computing | [DO note](../research/durable-objects-realtime.md); [vault-room.ts](../../workers/platform/src/realtime/vault-room.ts) |
| L13.7.22 | Cloudflare Engineering / Durable Objects | Durable state | [DO note](../research/durable-objects-realtime.md) (SQLite storage, output gates); [vault-room.ts](../../workers/platform/src/realtime/vault-room.ts) |
| L13.7.23 | Cloudflare Engineering / Durable Objects | Strong consistency | [DO note](../research/durable-objects-realtime.md) (single-threaded object, re-read state after network awaits) |
| L13.7.24 | Cloudflare Engineering / Durable Objects | WebSocket hibernation | [DO note](../research/durable-objects-realtime.md); [transports](../research/realtime-transports.md); [vault-room.ts](../../workers/platform/src/realtime/vault-room.ts); [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts) (tags, `serializeAttachment`, alarm) |
| L13.7.25 | Cloudflare Engineering / Durable Objects | Real-time coordination | [ADR 0005](../adr/0005-realtime-vault-protocol.md); [vault-room.ts](../../workers/platform/src/realtime/vault-room.ts) |
| L13.7.26 | Cloudflare Engineering / Durable Objects | Object lifecycle | [DO note](../research/durable-objects-realtime.md) (wake, hibernate after 10 s, alarms); [loop.ts](../../workers/crank/src/loop.ts) (alarm that re-arms itself) |
| L13.7.27 | Cloudflare Engineering / Durable Objects | Concurrency control | [DO note](../research/durable-objects-realtime.md) (input/output gates, shared in-flight poll) |
| L13.7.28 | Cloudflare Engineering / Durable Objects | Multiplayer architecture | [ADR 0005](../adr/0005-realtime-vault-protocol.md) (room-per-vault template for chat and tournaments) |
| L13.7.29 | Cloudflare Engineering / Queues | Message producers | [notification-architecture](../research/notification-architecture.md) (fan-out plans); [events.ts](../../workers/platform/src/notifications/events.ts) `enqueueFanout`; [ADR 0014](../adr/0014-notification-channels.md) |
| L13.7.30 | Cloudflare Engineering / Queues | Message consumers | [notification-architecture](../research/notification-architecture.md) (at-least-once, idempotent consumer); [events.ts](../../workers/platform/src/notifications/events.ts) `notificationsConsumer`; [notify.test.ts](../../workers/platform/test/notify.test.ts) |
| L13.7.31 | Cloudflare Engineering / Queues | Message batching | [notification-architecture](../research/notification-architecture.md) (pages of 5 under the shared 50-subrequest limit); [ADR 0014](../adr/0014-notification-channels.md) §8; [jobs.ts](../../workers/platform/src/notifications/jobs.ts) |
| L13.7.32 | Cloudflare Engineering / Queues | Delivery guarantees | [webhook-delivery.md](../research/webhook-delivery.md) (Queues free limits and at-least-once) |
| L13.7.33 | Cloudflare Engineering / Queues | Retry policies | [deliver.ts](../../workers/platform/src/webhooks/deliver.ts) (`message.retry({ delaySeconds })`, schedule in ADR 0028) |
| L13.7.34 | Cloudflare Engineering / Queues | Dead-letter queues | [webhook-delivery.md](../research/webhook-delivery.md); `safecrack-webhooks-dlq` in [wrangler.jsonc](../../workers/platform/wrangler.jsonc) |
| L13.7.35 | Cloudflare Engineering / Queues | Background processing |  |
| L13.7.36 | Cloudflare Engineering / Workflows | Durable execution | [Workflows note](../research/crank-on-workers.md); [ADR 0022](../adr/0022-crank-on-workers.md); [lifecycle.ts](../../workers/crank/src/lifecycle.ts) (durable steps) |
| L13.7.37 | Cloudflare Engineering / Workflows | Multi-step workflows | [lifecycle.ts](../../workers/crank/src/lifecycle.ts) (lock, prices, close, pay) |
| L13.7.38 | Cloudflare Engineering / Workflows | Workflow persistence | [ADR 0022](../adr/0022-crank-on-workers.md) (what is stored per step, and why clock reads live inside steps) |
| L13.7.39 | Cloudflare Engineering / Workflows | Retry handling | [lifecycle.ts](../../workers/crank/src/lifecycle.ts) (retry policy, `NonRetryableError`); [crank.test.ts](../../workers/crank/test/crank.test.ts) |
| L13.7.40 | Cloudflare Engineering / Workflows | Scheduled execution | [lifecycle.ts](../../workers/crank/src/lifecycle.ts) (`step.sleepUntil`); [loop.ts](../../workers/crank/src/loop.ts) (DO alarm) |
| L13.7.41 | Cloudflare Engineering / Workflows | Failure recovery | [ADR 0022](../adr/0022-crank-on-workers.md) (backstop, sweep, single-writer guard); [crank-runbook](../ops/crank-runbook.md) |
| L13.7.42 | Cloudflare Engineering / Storage And Ai | D1 |  |
| L13.7.43 | Cloudflare Engineering / Storage And Ai | KV |  |
| L13.7.44 | Cloudflare Engineering / Storage And Ai | R2 | [r2-media-safety](../research/r2-media-safety.md) · [media.ts](../../workers/platform/src/discussions/media.ts) (R2 `FILES`, behind a flag) |
| L13.7.45 | Cloudflare Engineering / Storage And Ai | Hyperdrive |  |
| L13.7.46 | Cloudflare Engineering / Storage And Ai | Workers AI |  |
| L13.7.47 | Cloudflare Engineering / Storage And Ai | Vectorize |  |
| L13.7.48 | Cloudflare Engineering / Storage And Ai | Browser Rendering |  |
| L13.7.49 | Cloudflare Engineering / Storage And Ai | Turnstile |  |
| L13.7.50 | Cloudflare Engineering / Storage And Ai | Cloudflare Access |  |
| L13.7.51 | Cloudflare Engineering / Development | Wrangler CLI |  |
| L13.7.52 | Cloudflare Engineering / Development | Bindings |  |
| L13.7.53 | Cloudflare Engineering / Development | Local development | [devnet-rpc-proxy.mjs](../../scripts/devnet-rpc-proxy.mjs) (wrangler dev + devnet); [DO note](../research/durable-objects-realtime.md) (CF-Worker 403 finding) |
| L13.7.54 | Cloudflare Engineering / Development | Environment configuration |  |
| L13.7.55 | Cloudflare Engineering / Development | Staging |  |
| L13.7.56 | Cloudflare Engineering / Development | Production deployments |  |
| L13.7.57 | Cloudflare Engineering / Development | Monitoring |  |
| L13.7.58 | Cloudflare Engineering / Development | Logging |  |
| L13.8.01 | Authentication And Wallet Engineering | Authentication versus authorization | `docs/research/siws-sessions.md`; `workers/platform/src/auth/session.ts` |
| L13.8.02 | Authentication And Wallet Engineering | Identity management |  |
| L13.8.03 | Authentication And Wallet Engineering | Session-based authentication | `docs/research/siws-sessions.md`; `docs/adr/0002-platform-core.md` section 2 |
| L13.8.04 | Authentication And Wallet Engineering | Token-based authentication | `docs/research/siws-sessions.md` (session token vs JWT) |
| L13.8.05 | Authentication And Wallet Engineering | JWT | `docs/research/siws-sessions.md` (why not JWT) |
| L13.8.06 | Authentication And Wallet Engineering | OAuth 2.0 |  |
| L13.8.07 | Authentication And Wallet Engineering | Passwordless authentication | `docs/research/siws-sessions.md` (wallet signature instead of a password) |
| L13.8.08 | Authentication And Wallet Engineering | Social login |  |
| L13.8.09 | Authentication And Wallet Engineering | Account recovery |  |
| L13.8.10 | Authentication And Wallet Engineering | Multi-factor authentication |  |
| L13.8.11 | Authentication And Wallet Engineering | Wallet authentication | `docs/research/siws-sessions.md`; `workers/platform/src/routes/auth.ts` |
| L13.8.12 | Authentication And Wallet Engineering | Message signing | `docs/research/siws-sessions.md`; `workers/platform/src/auth/siws.ts` |
| L13.8.13 | Authentication And Wallet Engineering | Sign-In with Solana | `docs/research/siws-sessions.md`; `workers/platform/src/auth/siws.ts` |
| L13.8.14 | Authentication And Wallet Engineering | Signature verification | `docs/research/siws-sessions.md` (Ed25519 with WebCrypto); `workers/platform/src/auth/siws.ts`; relay co-sign checks in `workers/platform/src/lib/game/tickets.ts` |
| L13.8.15 | Authentication And Wallet Engineering | Nonce generation | `docs/research/siws-sessions.md`; `workers/platform/src/routes/auth.ts` |
| L13.8.16 | Authentication And Wallet Engineering | Replay attack prevention | `docs/research/siws-sessions.md`; `workers/platform/test/auth.test.ts` |
| L13.8.17 | Authentication And Wallet Engineering | Wallet ownership verification | `docs/research/siws-sessions.md` |
| L13.8.18 | Authentication And Wallet Engineering | Wallet linking |  |
| L13.8.19 | Authentication And Wallet Engineering | Embedded wallets |  |
| L13.8.20 | Authentication And Wallet Engineering | Wallet session management | `docs/research/siws-sessions.md`; `workers/platform/src/auth/session.ts` |
| L13.8.21 | Authentication And Wallet Engineering / Technologies | Privy |  |
| L13.8.22 | Authentication And Wallet Engineering / Technologies | Dynamic |  |
| L13.8.23 | Authentication And Wallet Engineering / Technologies | Solana Wallet Standard | `docs/research/siws-sessions.md` (`solana:signIn`) |
| L13.8.24 | Authentication And Wallet Engineering / Technologies | Solana Wallet Adapter |  |
| L13.9.01 | Social And Community Engineering | Social graph architecture |  |
| L13.9.02 | Social And Community Engineering | User profiles |[profile-privacy-public-chains](../research/profile-privacy-public-chains.md); [ADR 0010](../adr/0010-avatar-storage-and-handle-rules.md); `packages/shared/src/handles.ts`, `workers/platform/src/profiles/`, `app/src/features/profiles/ProfilePage.tsx` |
| L13.9.03 | Social And Community Engineering | Follow systems |  |
| L13.9.04 | Social And Community Engineering | Followers and following |  |
| L13.9.05 | Social And Community Engineering | Activity feeds |  |
| L13.9.06 | Social And Community Engineering | Content creation | [threaded-discussions-on-d1](../research/threaded-discussions-on-d1.md) (one post model) · [ADR 0016](../adr/0016-discussions-post-model-trending-images.md) · [posts.ts](../../workers/platform/src/discussions/posts.ts) `createPost` |
| L13.9.07 | Social And Community Engineering | Comments | [threaded-discussions-on-d1](../research/threaded-discussions-on-d1.md) (counters, thread reads) · [posts.ts](../../workers/platform/src/discussions/posts.ts) `thread`, `replyPage` |
| L13.9.08 | Social And Community Engineering | Nested replies | [threaded-discussions-on-d1](../research/threaded-discussions-on-d1.md) (adjacency list, depth cap 4) · [ADR 0016](../adr/0016-discussions-post-model-trending-images.md) · [ThreadPage.tsx](../../app/src/features/discussions/ThreadPage.tsx) |
| L13.9.09 | Social And Community Engineering | Likes and reactions | [trending-ranking](../research/trending-ranking.md) (reaction weights) · [engage.ts](../../workers/platform/src/discussions/engage.ts) `react` |
| L13.9.10 | Social And Community Engineering | Reposts | [ADR 0016](../adr/0016-discussions-post-model-trending-images.md) (public-only reposts and quotes) · [engage.ts](../../workers/platform/src/discussions/engage.ts) `repost` |
| L13.9.11 | Social And Community Engineering | Bookmarks | [threaded-discussions-on-d1](../research/threaded-discussions-on-d1.md) (idempotent set/unset) · [engage.ts](../../workers/platform/src/discussions/engage.ts) `bookmark` (500 cap in SQL) |
| L13.9.12 | Social And Community Engineering | Direct messaging | [DM rules note](../research/dm-requests-and-harassment.md); [ADR 0015](../adr/0015-chat-room-protocol-persistence-dm-rules.md); [dm.ts](../../workers/platform/src/chat/dm.ts) |
| L13.9.13 | Social And Community Engineering | Group messaging | [ADR 0015](../adr/0015-chat-room-protocol-persistence-dm-rules.md); [groups.ts](../../workers/platform/src/chat/groups.ts); [Groups.tsx](../../app/src/features/chat/Groups.tsx) |
| L13.9.14 | Social And Community Engineering | Community chat | [community-systems-design](../research/community-systems-design.md); [ADR 0018](../adr/0018-communities-roles-privacy-discovery.md); `workers/platform/src/communities/index.ts` (chat room per community via `ensureRoom`), `routes/communities.ts` (`chatRoomId`); [chat DO note](../research/chat-on-durable-objects.md) |
| L13.9.15 | Social And Community Engineering | Chat rooms | [chat DO note](../research/chat-on-durable-objects.md); [ADR 0015](../adr/0015-chat-room-protocol-persistence-dm-rules.md); [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts) |
| L13.9.16 | Social And Community Engineering | Presence systems | [delivery note](../research/message-delivery-ordering-unread.md) (presence count, typing in memory); [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts) |
| L13.9.17 | Social And Community Engineering | Message delivery | [delivery note](../research/message-delivery-ordering-unread.md) (cid dedupe, resume); [chat-client.ts](../../packages/shared/src/chat-client.ts) |
| L13.9.18 | Social And Community Engineering | Message ordering | [delivery note](../research/message-delivery-ordering-unread.md) (per-room seq, gap resume); [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts) |
| L13.9.19 | Social And Community Engineering | Message persistence | [ADR 0015](../adr/0015-chat-room-protocol-persistence-dm-rules.md) (one row write per message, ring); [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts) |
| L13.9.20 | Social And Community Engineering | Unread counts | [delivery note](../research/message-delivery-ordering-unread.md) (head minus read marker, batched D1 writes); [chat.ts routes](../../workers/platform/src/routes/chat.ts) |
| L13.9.21 | Social And Community Engineering | Typing indicators | [delivery note](../research/message-delivery-ordering-unread.md); [chat-client.ts](../../packages/shared/src/chat-client.ts) (`typing`, 5 s expiry) |
| L13.9.22 | Social And Community Engineering | Read receipts | [DM rules note](../research/dm-requests-and-harassment.md); [chat-room.ts](../../workers/platform/src/realtime/chat-room.ts) (`read` frames, off in groups over 20) |
| L13.9.23 | Social And Community Engineering | Community memberships | [community-systems-design](../research/community-systems-design.md); [ADR 0018](../adr/0018-communities-roles-privacy-discovery.md); `workers/platform/src/communities/membership.ts` (join, leave, requests, invites, exact counters with `changes()`) |
| L13.9.24 | Social And Community Engineering | Community roles | [ADR 0018](../adr/0018-communities-roles-privacy-discovery.md); `packages/shared/src/communities.ts` (`canDo`, `canSetRole`), `workers/platform/src/communities/policy.ts` (`communityRole`) |
| L13.9.25 | Social And Community Engineering | Permissions | [ADR 0018](../adr/0018-communities-roles-privacy-discovery.md); `packages/shared/src/communities.ts` (role matrix), `workers/platform/src/communities/policy.ts` (scope policy), `test/communities-policy.test.ts` |
| L13.9.26 | Social And Community Engineering | Group administration | [community-systems-design](../research/community-systems-design.md); `workers/platform/src/communities/membership.ts` (bans, transfers, invites), `routes/communities.ts` |
| L13.9.27 | Social And Community Engineering | Community moderation | [moderation-systems](../research/moderation-systems.md); [ADR 0013](../adr/0013-safety-model.md); `workers/platform/src/safety/actions.ts`, `app/src/features/safety/ModPage.tsx` ; [ADR 0018](../adr/0018-communities-roles-privacy-discovery.md); `workers/platform/src/communities/policy.ts`, `communities/index.ts` (content adapter), `GET /communities/:slug/modlog` |
| L13.9.28 | Social And Community Engineering | Reporting systems | [moderation-systems](../research/moderation-systems.md) (reports); `workers/platform/src/safety/reports.ts`, `app/src/features/safety/ReportButton.tsx` |
| L13.9.29 | Social And Community Engineering | Content moderation | [ADR 0013](../adr/0013-safety-model.md) decision 3; `workers/platform/src/safety/index.ts` (`checkContent`), `classifier.ts` |
| L13.9.30 | Social And Community Engineering | Spam detection | [spam-and-bot-heuristics](../research/spam-and-bot-heuristics.md); `workers/platform/src/safety/heuristics.ts`, `test/safety-heuristics.test.ts` |
| L13.9.31 | Social And Community Engineering | Notification systems | [notification-architecture](../research/notification-architecture.md); [web-push-vapid](../research/web-push-vapid.md); [ADR 0014](../adr/0014-notification-channels.md); [notify.ts](../../workers/platform/src/notifications/notify.ts) |
| L13.9.32 | Social And Community Engineering | Social sharing | [open-graph-unfurling](../research/open-graph-unfurling.md), [workers-image-generation](../research/workers-image-generation.md); [ADR 0007](../adr/0007-sharing-and-referrals.md); `workers/platform/src/share/og.ts`, `cards.ts`, `app/src/features/share/` |
| L13.9.33 | Social And Community Engineering | Deep linking | [open-graph-unfurling](../research/open-graph-unfurling.md) (deep links), [solana-actions-blinks](../research/solana-actions-blinks.md); `packages/shared/src/share.ts` (`sharePath`), `workers/platform/src/share/actions.ts` |
| L13.10.01 | Gamification And Competitive Systems | Game loops | [progression-xp-curves](../research/progression-xp-curves.md) (loop vs progression); `workers/platform/src/progression/fold.ts`; [game-mode-design](../research/game-mode-design.md) (one loop, twelve variations); `scripts/create-mode-pool.mjs` presets |
| L13.10.02 | Gamification And Competitive Systems | Progression systems | [progression-xp-curves](../research/progression-xp-curves.md); [ADR 0009](../adr/0009-streaks-and-xp-rules.md); `packages/shared/src/progression.ts` |
| L13.10.03 | Gamification And Competitive Systems | Experience points | [ADR 0009](../adr/0009-streaks-and-xp-rules.md) (XP table); [idempotent-ledgers](../research/idempotent-ledgers.md); `XP` in `packages/shared/src/progression.ts` |
| L13.10.04 | Gamification And Competitive Systems | Achievement systems | [progression-xp-curves](../research/progression-xp-curves.md) (achievement design); `ACHIEVEMENTS` in `packages/shared/src/progression.ts`; `app/src/features/progression/AchievementShelf.tsx` |
| L13.10.05 | Gamification And Competitive Systems | Streak mechanics | [streak-mechanics-ethics](../research/streak-mechanics-ethics.md); [ADR 0009](../adr/0009-streaks-and-xp-rules.md) (streak definitions); `fold.ts`, `liveStreaks` in `workers/platform/src/routes/progression.ts` |
| L13.10.06 | Gamification And Competitive Systems | Challenge systems | [ADR 0025](../adr/0025-spectator-and-community-challenges.md) (community challenges); [design note](../research/community-challenge-design.md); [community-challenges.ts](../../packages/shared/src/community-challenges.ts) (`scoreChallenge`); [ADR 0009](../adr/0009-streaks-and-xp-rules.md) (challenges); `questSet` in `packages/shared/src/progression.ts`; `app/src/features/progression/QuestsPage.tsx` |
| L13.10.07 | Gamification And Competitive Systems | Player levels | [progression-xp-curves](../research/progression-xp-curves.md) (XP curves); `xpForLevel`/`levelForXp` in `packages/shared/src/progression.ts` |
| L13.10.08 | Gamification And Competitive Systems | Reward systems | [ADR 0009](../adr/0009-streaks-and-xp-rules.md) (rewards are XP and badges only); claim route in `workers/platform/src/routes/progression.ts` |
| L13.10.09 | Gamification And Competitive Systems | Leaderboard architecture || [leaderboard-architecture-d1](../research/leaderboard-architecture-d1.md); [ADR 0011](../adr/0011-leaderboard-ranking-and-wash-tails.md); `workers/platform/src/leaderboards/job.ts`, `rebuild.ts`, `aggregate.ts` (per-day totals) |
| L13.10.10 | Gamification And Competitive Systems | Ranking algorithms || [ranking-small-samples](../research/ranking-small-samples.md) (Wilson lower bound); [ADR 0011](../adr/0011-leaderboard-ranking-and-wash-tails.md); `workers/platform/src/leaderboards/ranking.ts` |
| L13.10.11 | Gamification And Competitive Systems | Tournament management | [tournament-formats-and-scoring](../research/tournament-formats-and-scoring.md); [ADR 0020](../adr/0020-tournaments-scoring-entry-series-indexing.md) (A scoring, B entry rules, C series and finals); `packages/shared/src/tournament-scoring.ts`, `workers/platform/src/tournaments/job.ts` |
| L13.10.12 | Gamification And Competitive Systems | Tournament brackets | [tournament-prize-distribution](../research/tournament-prize-distribution.md); [ADR 0020](../adr/0020-tournaments-scoring-entry-series-indexing.md); `splitPrizes` in `packages/shared/src/tournament-scoring.ts`; `ops/tournament-score.mjs`, `workers/platform/src/tournaments/prizes.ts` |
| L13.10.13 | Gamification And Competitive Systems | Tournament scoring | [deterministic-scoring-scripts](../research/deterministic-scoring-scripts.md); [ADR 0020](../adr/0020-tournaments-scoring-entry-series-indexing.md) (`rules_hash`); `ops/tournament-score.test.mjs` (the Worker and the script run one file) |
| L13.10.14 | Gamification And Competitive Systems | Team competitions | [team-competition-design](../research/team-competition-design.md), [roles-and-invites-patterns](../research/roles-and-invites-patterns.md); [ADR 0033](../adr/0033-teams-scoring-scope-limits.md) (mean of the whole roster, `team` scope, limits); `packages/shared/src/teams.ts` (`scoreTeam`, `canDo`), `workers/platform/src/teams/rounds.ts`, `matches.ts`, `members.ts` |
| L13.10.15 | Gamification And Competitive Systems | Head-to-head systems | [matchmaking and rivalries](../research/head-to-head-matchmaking-and-rivalries.md); [duel transaction flows](../research/duel-transaction-flows.md); [ADR 0024](../adr/0024-head-to-head-challenges.md); `workers/platform/src/challenges/`, `packages/shared/src/challenges.ts` || L13.10.16 | Gamification And Competitive Systems | Player statistics | [player-statistics](../research/player-statistics.md); `packages/shared/src/stats.ts`, `workers/platform/src/profiles/rollup.ts`, `app/src/features/profiles/MeStatsPage.tsx` |
| L13.10.17 | Gamification And Competitive Systems | Competitive balance || [game-mode-design](../research/game-mode-design.md) (difficulty from leg thresholds, live yes-rates); [ADR 0012](../adr/0012-vault-modes-mapping-and-pool-cap.md) |
| L13.10.18 | Gamification And Competitive Systems | Anti-cheat systems || [anti-cheat-sybil](../research/anti-cheat-sybil.md); [ADR 0011](../adr/0011-leaderboard-ranking-and-wash-tails.md) (wash-tail rules); `workers/platform/src/leaderboards/flags.ts` |
| L13.10.19 | Gamification And Competitive Systems | Reward fairness | [ADR 0009](../adr/0009-streaks-and-xp-rules.md) (daily ticket XP cap, versioned rules); [idempotent-ledgers](../research/idempotent-ledgers.md) (anyone can recompute) |
| L13.10.20 | Gamification And Competitive Systems | Player psychology |  |
| L13.10.21 | Gamification And Competitive Systems | Responsible game design |  |
| L13.11.01 | Analytics And Data Engineering / Product Analytics | Event tracking || [analytics-events](../research/analytics-events.md); `app/src/lib/analytics.ts`; insights views: `insights_viewed`, `insights_searched`, `round_viewed`, `export_clicked` |
| L13.10.21 | Gamification And Competitive Systems | Responsible game design | [streak-mechanics-ethics](../research/streak-mechanics-ethics.md); calm wording in `app/src/features/progression/logic.ts` |
| L13.11.01 | Analytics And Data Engineering / Product Analytics | Event tracking || [analytics-events](../research/analytics-events.md); `app/src/lib/analytics.ts` |
| L13.11.02 | Analytics And Data Engineering / Product Analytics | Event schemas || [analytics-events](../research/analytics-events.md) (event table) |
| L13.11.03 | Analytics And Data Engineering / Product Analytics | User identification || [analytics-events](../research/analytics-events.md) (Identity) |
| L13.11.04 | Analytics And Data Engineering / Product Analytics | User segmentation | [funnels-retention-cohorts](../research/funnels-retention-cohorts.md) (segments by first-ticket week); `workers/platform/src/analytics/` |
| L13.11.05 | Analytics And Data Engineering / Product Analytics | Conversion funnels |; [dashboards.md](../analytics/dashboards.md) (funnels as code); `/admin/analytics` Retention tab | [analytics-events](../research/analytics-events.md) (the main funnel) |
| L13.11.06 | Analytics And Data Engineering / Product Analytics | Retention analysis | [funnels-retention-cohorts](../research/funnels-retention-cohorts.md); [ADR 0037](../adr/0037-analytics-rollups-small-cells-retention-eval.md) (D1, D7, D30 definition); `workers/platform/src/analytics/rollup.ts` |
| L13.11.07 | Analytics And Data Engineering / Product Analytics | Cohort analysis | [funnels-retention-cohorts](../research/funnels-retention-cohorts.md); ADR 0037 (weekly first-ticket cohorts, small cohorts merged) |
| L13.11.08 | Analytics And Data Engineering / Product Analytics | Churn analysis | [funnels-retention-cohorts](../research/funnels-retention-cohorts.md); ADR 0037 (churn = no ticket in 14 days) |
| L13.11.09 | Analytics And Data Engineering / Product Analytics | Feature adoption | [dashboards.md](../analytics/dashboards.md) (new events `community_joined`, `community_post_created`, `tournament_joined`, `assistant_asked`, `ai_answer_rated`); `packages/shared/src/analytics.ts` |
| L13.11.10 | Analytics And Data Engineering / Product Analytics | User journeys || [analytics-events](../research/analytics-events.md) (the main funnel) |
| L13.11.11 | Analytics And Data Engineering / Product Analytics | Session replay || [analytics-events](../research/analytics-events.md) (privacy: masked inputs) |
| L13.11.12 | Analytics And Data Engineering / Product Analytics | Heatmaps |  |
| L13.11.13 | Analytics And Data Engineering / Product Analytics | A/B testing |  |
| L13.11.14 | Analytics And Data Engineering / Product Analytics | Feature flags || [analytics-events](../research/analytics-events.md) (feature flags); `app/src/lib/flags.ts` |
| L13.11.15 | Analytics And Data Engineering / Product Analytics | Experimentation |  |
| L13.11.16 | Analytics And Data Engineering / Data Engineering | Data collection |  |
| L13.11.17 | Analytics And Data Engineering / Data Engineering | Data ingestion |  |
| L13.11.18 | Analytics And Data Engineering / Data Engineering | ETL |  |
| L13.11.19 | Analytics And Data Engineering / Data Engineering | Data transformation |  |
| L13.11.20 | Analytics And Data Engineering / Data Engineering | Data pipelines || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (how it fits the limits); [ADR 0008](../adr/0008-insights-exports.md) (decision 1); `workers/platform/src/insights/rollup.ts` |
| L13.11.21 | Analytics And Data Engineering / Data Engineering | Data validation |  |
| L13.11.22 | Analytics And Data Engineering / Data Engineering | Data quality |  |
| L13.11.23 | Analytics And Data Engineering / Data Engineering | Data warehousing |  |
| L13.11.24 | Analytics And Data Engineering / Data Engineering | Data aggregation || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (what we count); `round_crowd`, `crowd_daily` in `workers/platform/migrations/0016_insights.sql` |
| L13.11.25 | Analytics And Data Engineering / Data Engineering | Batch processing || [ADR 0008](../adr/0008-insights-exports.md) (decision 1: cursor, chunks, resume); `workers/platform/src/insights/rollup.ts`, `src/insights/job.ts` |
| L13.11.26 | Analytics And Data Engineering / Data Engineering | Stream processing |  |
| L13.11.27 | Analytics And Data Engineering / Data Engineering | Historical datasets || [d1-dataset-exports](../research/d1-dataset-exports.md); [ADR 0008](../adr/0008-insights-exports.md) (export format, CC0); `GET /api/v1/exports/schema` |
| L13.11.28 | Analytics And Data Engineering / Data Engineering | Analytical queries || [d1-dataset-exports](../research/d1-dataset-exports.md) (keyset paging, rows read); `workers/platform/src/insights/history.ts`, `src/insights/summary.ts` |
| L13.11.29 | Analytics And Data Engineering / Statistics | Descriptive statistics || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (what we count: shares, majority, ties); `workers/platform/src/insights/summary.ts`; also [player-statistics](../research/player-statistics.md) (per-player stats in `packages/shared/src/stats.ts`) |
| L13.11.30 | Analytics And Data Engineering / Statistics | Probability || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (the idea: Condorcet jury theorem); also [player-statistics](../research/player-statistics.md) (per-player stats in `packages/shared/src/stats.ts`) |
| L13.11.31 | Analytics And Data Engineering / Statistics | Correlation || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (correlation and expected value: calls in one vault move together); also [player-statistics](../research/player-statistics.md) (per-player stats in `packages/shared/src/stats.ts`) |
| L13.11.32 | Analytics And Data Engineering / Statistics | Regression || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (alternatives: logistic regression on the crowd export); also [player-statistics](../research/player-statistics.md) (per-player stats in `packages/shared/src/stats.ts`) |
| L13.11.33 | Analytics And Data Engineering / Statistics | Distribution || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (split per call, buckets before lock); `splitOf()` in `workers/platform/src/insights/crowd.ts`; also [player-statistics](../research/player-statistics.md) (per-player stats in `packages/shared/src/stats.ts`) |
| L13.11.34 | Analytics And Data Engineering / Statistics | Expected value || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (expected value of the crowd ticket); also [player-statistics](../research/player-statistics.md) (per-player stats in `packages/shared/src/stats.ts`) |
| L13.11.35 | Analytics And Data Engineering / Statistics | Statistical significance || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (Wilson lower bound; why we don't claim significance); `wilsonLowerBound` in `packages/shared/src/stats.ts`; also [player-statistics](../research/player-statistics.md) (per-player stats in `packages/shared/src/stats.ts`) |
| L13.11.36 | Analytics And Data Engineering / Statistics | Sampling || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (sampling and the 10-vault check); `workers/platform/test/insights.test.ts`; also [player-statistics](../research/player-statistics.md) (per-player stats in `packages/shared/src/stats.ts`) |
| L13.11.37 | Analytics And Data Engineering / Statistics | Time-series analysis || [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md) (over time, before the lock); `curveOf()`, `shiftOf()` in `workers/platform/src/insights/crowd.ts`; `app/src/features/insights/charts.tsx`; also [player-statistics](../research/player-statistics.md) (per-player stats in `packages/shared/src/stats.ts`) |
| L13.11.38 | Analytics And Data Engineering / Statistics | Model evaluation |  |
| L13.11.39 | Analytics And Data Engineering / Technologies | PostHog |  |
| L13.11.40 | Analytics And Data Engineering / Technologies | PostgreSQL |  |
| L13.11.41 | Analytics And Data Engineering / Technologies | Python |  |
| L13.11.42 | Analytics And Data Engineering / Technologies | Pandas |  |
| L13.11.43 | Analytics And Data Engineering / Technologies | Grafana |  |
| L13.11.44 | Analytics And Data Engineering / Technologies | OpenTelemetry |  |
| L13.11.45 | Analytics And Data Engineering / Technologies | Metabase |  |
| L13.11.46 | Analytics And Data Engineering / Technologies | Apache Superset |  |
| L13.12.01 | Ai Engineering | Large language models |  |
| L13.12.02 | Ai Engineering | Model inference |  |
| L13.12.03 | Ai Engineering | Prompt engineering |  |
| L13.12.04 | Ai Engineering | Structured outputs |  |
| L13.12.05 | Ai Engineering | Function calling |  |
| L13.12.06 | Ai Engineering | Tool calling |  |
| L13.12.07 | Ai Engineering | Embeddings || [vectorize-free-tier](../research/vectorize-free-tier.md) (bge-small, 384 dimensions); `workers/platform/src/aicommunity/embed.ts` |
| L13.12.08 | Ai Engineering | Vector databases || [vectorize-free-tier](../research/vectorize-free-tier.md) (limits, what fits); [ADR 0026](../adr/0026-ai-market-community.md) decision 7; `aicommunity/search.ts` |
| L13.12.09 | Ai Engineering | RAG || [llm-summaries-cached](../research/llm-summaries-cached.md); digests read stored posts and write a summary: `aicommunity/digest.ts`, `search.ts` (retrieve from D1, never from the index) |
| L13.12.10 | Ai Engineering | AI evaluation || [ADR 0026](../adr/0026-ai-market-community.md) (results); `evals/market.json`, `evals/community.json`; `workers/platform/test/ai-evals.test.ts` |
| L13.12.11 | Ai Engineering | Hallucination prevention || [llm-summaries-cached](../research/llm-summaries-cached.md); `aimarket/validate.ts` (every number must come from the facts); `aicommunity/classifier.ts` (untrusted text) |
| L13.12.01 | Ai Engineering | Large language models || [workers-ai-tool-calling](../research/workers-ai-tool-calling.md); [ADR 0023](../adr/0023-ai-gateway-budget-grounding.md) |
| L13.12.02 | Ai Engineering | Model inference || [workers-ai-tool-calling](../research/workers-ai-tool-calling.md); `workers/platform/src/ai/gateway.ts` |
| L13.12.03 | Ai Engineering | Prompt engineering || [ADR 0023](../adr/0023-ai-gateway-budget-grounding.md); `workers/platform/src/ai/assistant/prompt.ts` (assistant PR) |
| L13.12.04 | Ai Engineering | Structured outputs || [ADR 0023](../adr/0023-ai-gateway-budget-grounding.md); `packages/shared/src/ai.ts` (`ModelAnswer`) |
| L13.12.05 | Ai Engineering | Function calling || [workers-ai-tool-calling](../research/workers-ai-tool-calling.md); `workers/platform/src/ai/gateway.ts` |
| L13.12.06 | Ai Engineering | Tool calling || [workers-ai-tool-calling](../research/workers-ai-tool-calling.md); `workers/platform/src/ai/tools/registry.ts` |
| L13.12.10 | Ai Engineering | AI evaluation || [ADR 0023](../adr/0023-ai-gateway-budget-grounding.md); `evals/assistant.json` (assistant PR) |
| L13.12.11 | Ai Engineering | Hallucination prevention || [prompt-injection-defences](../research/prompt-injection-defences.md); `workers/platform/src/ai/guard.ts` (assistant PR) |
| L13.12.12 | Ai Engineering | Context management |  |
| L13.12.13 | Ai Engineering | Model selection |  |
| L13.12.14 | Ai Engineering | AI security |  |
| L13.12.15 | Ai Engineering | Data privacy |  |
| L13.12.01 | Ai Engineering | Large language models | [llm-inference-basics](../research/llm-inference-basics.md); `/assistant/how-it-works` (flag `how_it_works`) |
| L13.12.02 | Ai Engineering | Model inference | [llm-inference-basics](../research/llm-inference-basics.md) (tokens, neurons, latency) |
| L13.12.03 | Ai Engineering | Prompt engineering | [prompt-engineering-structured-outputs](../research/prompt-engineering-structured-outputs.md); the recorded prompt on `/assistant/how-it-works` |
| L13.12.04 | Ai Engineering | Structured outputs | [prompt-engineering-structured-outputs](../research/prompt-engineering-structured-outputs.md) |
| L13.12.05 | Ai Engineering | Function calling | [tool-calling-function-calling](../research/tool-calling-function-calling.md) |
| L13.12.06 | Ai Engineering | Tool calling | [tool-calling-function-calling](../research/tool-calling-function-calling.md); the tool call and result on `/assistant/how-it-works` |
| L13.12.07 | Ai Engineering | Embeddings | [embeddings-vector-search-rag](../research/embeddings-vector-search-rag.md) |
| L13.12.08 | Ai Engineering | Vector databases | [embeddings-vector-search-rag](../research/embeddings-vector-search-rag.md) (Vectorize free limits) |
| L13.12.09 | Ai Engineering | RAG | [embeddings-vector-search-rag](../research/embeddings-vector-search-rag.md) |
| L13.12.10 | Ai Engineering | AI evaluation | [ai-evaluation-hallucination](../research/ai-evaluation-hallucination.md); [ADR 0037](../adr/0037-analytics-rollups-small-cells-retention-eval.md) (eval rules); `scripts/ai-eval.mjs`, `scripts/ai-eval.test.mjs`, `evals/seed-analytics.json`; [ai-eval-results](../analytics/ai-eval-results.md) |
| L13.12.11 | Ai Engineering | Hallucination prevention | [ai-evaluation-hallucination](../research/ai-evaluation-hallucination.md); the number validator on `/assistant/how-it-works` (`app/src/features/assistant/trace.ts`) |
| L13.12.12 | Ai Engineering | Context management | [llm-inference-basics](../research/llm-inference-basics.md) (context window) |
| L13.12.13 | Ai Engineering | Model selection | [llm-inference-basics](../research/llm-inference-basics.md) (choosing a model, why ids change) |
| L13.12.14 | Ai Engineering | AI security | [ai-security-data-privacy](../research/ai-security-data-privacy.md); injection and hidden-wallet cases in `evals/seed-analytics.json` |
| L13.12.15 | Ai Engineering | Data privacy | [ai-security-data-privacy](../research/ai-security-data-privacy.md); no prompts or answers stored (ADR 0037) |
| L13.12.14 | Ai Engineering | AI security || [prompt-injection-defences](../research/prompt-injection-defences.md) |
| L13.12.15 | Ai Engineering | Data privacy || [prompt-injection-defences](../research/prompt-injection-defences.md); `migrations/0029_ai.sql` (counts only, no text stored) |
| L13.12.16 | Ai Engineering | Machine learning fundamentals |  |
| L13.12.17 | Ai Engineering | Classification |  |
| L13.12.18 | Ai Engineering | Regression |  |
| L13.12.19 | Ai Engineering | Feature engineering |  |
| L13.12.20 | Ai Engineering | Training versus inference |  |
| L13.12.21 | Ai Engineering | Overfitting |  |
| L13.12.22 | Ai Engineering | Data leakage |  |
| L13.12.23 | Ai Engineering | Model drift |  |
| L13.12.24 | Ai Engineering / Technologies | OpenAI API |  |
| L13.12.25 | Ai Engineering / Technologies | Workers AI |  |
| L13.12.26 | Ai Engineering / Technologies | Vectorize |  |
| L13.12.27 | Ai Engineering / Technologies | pgvector |  |
| L13.12.28 | Ai Engineering / Technologies | Python |  |
| L13.12.29 | Ai Engineering / Technologies | Scikit-learn |  |
| L13.13.01 | Api And Developer Platform Engineering | API-first architecture | [ADR 0021](../adr/0021-public-api-keys-metering-privacy.md); [public-verify.ts](../../packages/shared/src/public-verify.ts) (a proof a caller can re-run) |
| L13.13.02 | Api And Developer Platform Engineering | REST API design | [public-api-design.md](../research/public-api-design.md); [routes/public.ts](../../workers/platform/src/routes/public.ts) |
| L13.13.03 | Api And Developer Platform Engineering | OpenAPI | [ADR 0021](../adr/0021-public-api-keys-metering-privacy.md); `GET /api/v1/public/openapi.json` ([lib/openapi.ts](../../workers/platform/src/lib/openapi.ts)) |
| L13.13.04 | Api And Developer Platform Engineering | API documentation | [public/describe.ts](../../workers/platform/src/public/describe.ts) (every route has an example), [public-api-design.md](../research/public-api-design.md), `GET /api/v1/public/openapi.json`; [developer-portal-patterns](../research/developer-portal-patterns.md) (docs rendered from OpenAPI); `app/src/features/developers/Docs.tsx` |
| L13.13.04 | Api And Developer Platform Engineering | API documentation | [developer-portal-patterns](../research/developer-portal-patterns.md) (docs rendered from OpenAPI); `app/src/features/developers/Docs.tsx` |
>>=======
| L13.13.04 | Api And Developer Platform Engineering | API documentation | [developer-portal-patterns](../research/developer-portal-patterns.md) (docs rendered from OpenAPI); `app/src/features/developers/Docs.tsx` |
| L13.13.05 | Api And Developer Platform Engineering | API versioning | [public-api-design.md](../research/public-api-design.md) (what may change inside v1) |
| L13.13.06 | Api And Developer Platform Engineering | API authentication | [ADR 0021](../adr/0021-public-api-keys-metering-privacy.md); [public/auth.ts](../../workers/platform/src/public/auth.ts) |
| L13.13.07 | Api And Developer Platform Engineering | API keys | [ADR 0021](../adr/0021-public-api-keys-metering-privacy.md); [public/keys.ts](../../workers/platform/src/public/keys.ts), [shared/public-api.ts](../../packages/shared/src/public-api.ts) |
| L13.13.08 | Api And Developer Platform Engineering | OAuth |  |
| L13.13.09 | Api And Developer Platform Engineering | Rate limiting | [ADR 0021](../adr/0021-public-api-keys-metering-privacy.md); [public/meter.ts](../../workers/platform/src/public/meter.ts) |
| L13.13.10 | Api And Developer Platform Engineering | API metering | [ADR 0021](../adr/0021-public-api-keys-metering-privacy.md); [public/meter.ts](../../workers/platform/src/public/meter.ts) |
| L13.13.11 | Api And Developer Platform Engineering | Usage tracking | [public/meter.ts](../../workers/platform/src/public/meter.ts); `api_usage_daily` in migration 0027 |
| L13.13.12 | Api And Developer Platform Engineering | SDK development | [sdk-packaging.md](../research/sdk-packaging.md); [ADR 0028](../adr/0028-webhooks-and-sdk.md); [packages/sdk](../../packages/sdk) |
| L13.13.13 | Api And Developer Platform Engineering | TypeScript SDKs | [packages/sdk/src/client.ts](../../packages/sdk/src/client.ts) (typed client, errors, retries with jitter); [README](../../packages/sdk/README.md) |
| L13.13.14 | Api And Developer Platform Engineering | npm publishing | [sdk-packaging.md](../research/sdk-packaging.md) (tarball now, `npm publish` is a HUMAN-NEEDED step); [sdk-release.yml](../../.github/workflows/sdk-release.yml) |
| L13.13.15 | Api And Developer Platform Engineering | Semantic versioning | [sdk-packaging.md](../research/sdk-packaging.md) (versioning section); [ADR 0028](../adr/0028-webhooks-and-sdk.md) section 3 |
| L13.13.16 | Api And Developer Platform Engineering | Type definitions | [sdk types.ts](../../packages/sdk/src/types.ts) and the drift test [contract.test.ts](../../packages/sdk/test/contract.test.ts) |
| L13.13.17 | Api And Developer Platform Engineering | API client generation |  |
| L13.13.18 | Api And Developer Platform Engineering | Webhook architecture | [webhook-delivery.md](../research/webhook-delivery.md); [ADR 0028](../adr/0028-webhooks-and-sdk.md); [webhooks/fanout.ts](../../workers/platform/src/webhooks/fanout.ts), [deliver.ts](../../workers/platform/src/webhooks/deliver.ts) |
| L13.13.19 | Api And Developer Platform Engineering | Webhook signatures | [webhook-delivery.md](../research/webhook-delivery.md) (signing); [shared/webhooks.ts](../../packages/shared/src/webhooks.ts); [sdk webhooks.ts](../../packages/sdk/src/webhooks.ts) |
| L13.13.20 | Api And Developer Platform Engineering | Webhook retries | [webhook-delivery.md](../research/webhook-delivery.md) (retries on Queues); [deliver.ts](../../workers/platform/src/webhooks/deliver.ts); [webhooks-delivery.test.ts](../../workers/platform/test/webhooks-delivery.test.ts) |
| L13.13.21 | Api And Developer Platform Engineering | Event delivery guarantees | [webhook-delivery.md](../research/webhook-delivery.md) (idempotency, at-least-once); [ADR 0028](../adr/0028-webhooks-and-sdk.md) section 2 |
| L13.13.22 | Api And Developer Platform Engineering | Embeddable widgets || [embeddable-widgets](../research/embeddable-widgets.md); [ADR 0029](../adr/0029-embed-widget-frame-policy-portal-scope.md); `workers/platform/src/embed/` (loader, frame policy), `app/src/features/embed/` (the widget) |
| L13.13.23 | Api And Developer Platform Engineering | Iframes |  |
| L13.13.24 | Api And Developer Platform Engineering | Cross-origin communication |  |
| L13.13.25 | Api And Developer Platform Engineering | Developer portals || [developer-portal-patterns](../research/developer-portal-patterns.md); [ADR 0029](../adr/0029-embed-widget-frame-policy-portal-scope.md); `app/src/features/developers/` |
| L13.13.26 | Api And Developer Platform Engineering | API playgrounds |  |
| L13.13.27 | Api And Developer Platform Engineering | Sandbox environments |  |
| L13.13.28 | Api And Developer Platform Engineering | Developer onboarding |  |
| L13.14.01 | Security And Reliability Engineering / Web Security | OWASP Top 10 | [owasp-review](../research/owasp-review.md); [threat-notes](../security/threat-notes.md); [ADR 0036](../adr/0036-security-abuse-limits-legal.md) |
| L13.14.02 | Security And Reliability Engineering / Web Security | XSS | [owasp-review](../research/owasp-review.md) (A05); [xss-corpus.test.ts](../../workers/platform/test/security/xss-corpus.test.ts); [csp-for-the-app](../research/csp-for-the-app.md) |
| L13.14.03 | Security And Reliability Engineering / Web Security | CSRF | [owasp-review](../research/owasp-review.md) (A07); [http.ts](../../workers/platform/src/security/http.ts) (`sameOriginWrites`); [csrf-origin.test.ts](../../workers/platform/test/security/csrf-origin.test.ts) |
| L13.14.04 | Security And Reliability Engineering / Web Security | SQL injection | [owasp-review](../research/owasp-review.md) (A05); [sql-lint.test.ts](../../workers/platform/test/security/sql-lint.test.ts) |
| L13.14.05 | Security And Reliability Engineering / Web Security | SSRF | [owasp-review](../research/owasp-review.md) (A01); [ssrf.ts](../../workers/platform/src/security/ssrf.ts); [ssrf.test.ts](../../workers/platform/test/security/ssrf.test.ts); [ADR 0036](../adr/0036-security-abuse-limits-legal.md) F |
| L13.14.06 | Security And Reliability Engineering / Web Security | Broken access control | [owasp-review](../research/owasp-review.md) (A01); [authz-matrix.test.ts](../../workers/platform/test/security/authz-matrix.test.ts); [admin-guard.ts](../../workers/platform/src/security/admin-guard.ts) |
| L13.14.07 | Security And Reliability Engineering / Web Security | Session hijacking | [owasp-review](../research/owasp-review.md) (A07); [admin-guard.ts](../../workers/platform/src/security/admin-guard.ts) (sign-in under 10 minutes for admin writes); [siws-sessions](../research/siws-sessions.md) |
| L13.14.08 | Security And Reliability Engineering / Web Security | Secure cookies | [owasp-review](../research/owasp-review.md) (A07); `__Host-sc_session` in [session.ts](../../workers/platform/src/auth/session.ts); [siws-sessions](../research/siws-sessions.md) |
| L13.14.09 | Security And Reliability Engineering / Web Security | CSP | [csp-for-the-app](../research/csp-for-the-app.md); [http.ts](../../workers/platform/src/security/http.ts); [headers.test.ts](../../workers/platform/test/security/headers.test.ts); [ADR 0036](../adr/0036-security-abuse-limits-legal.md) D |
| L13.14.10 | Security And Reliability Engineering / Web Security | CORS | [owasp-review](../research/owasp-review.md) (A02: CORS open only on the cookie-free `/game/*` routes); [http.ts](../../workers/platform/src/security/http.ts) |
| L13.14.11 | Security And Reliability Engineering / Web Security | Input validation | [ADR 0016](../adr/0016-discussions-post-model-trending-images.md) (limits, link rules) · [discussions.ts](../../packages/shared/src/discussions.ts) `checkBody`, zod schemas · [r2-media-safety](../research/r2-media-safety.md) (magic bytes) |
| L13.14.12 | Security And Reliability Engineering / Web Security | Output encoding | [ADR 0016](../adr/0016-discussions-post-model-trending-images.md) · [Body.tsx](../../app/src/features/discussions/Body.tsx) (escaped text, `rel="noopener noreferrer nofollow ugc"`) · [r2-media-safety](../research/r2-media-safety.md) (nosniff, sandbox CSP) |
| L13.14.13 | Security And Reliability Engineering / Web Security | Dependency vulnerabilities | [owasp-review](../research/owasp-review.md) (A03); [security.yml](../../.github/workflows/security.yml); [waivers](../security/waivers.md); [deny.toml](../../deny.toml) |
| L13.14.14 | Security And Reliability Engineering / Blockchain Security | Private key security | [secrets](../security/secrets.md); [.gitleaks.toml](../../.gitleaks.toml); [program-security-checklist](../research/program-security-checklist.md) row 9 |
| L13.14.15 | Security And Reliability Engineering / Blockchain Security | Wallet signing security | [siws-sessions](../research/siws-sessions.md); [wallet-standard](../research/wallet-standard.md); [owasp-review](../research/owasp-review.md) (A04, A08) |
| L13.14.16 | Security And Reliability Engineering / Blockchain Security | Smart contract vulnerabilities | [program-audit](../security/program-audit.md); [invariants.rs](../../programs/safecrack/tests/invariants.rs); [fuzz.rs](../../programs/safecrack/tests/fuzz.rs) |
| L13.14.17 | Security And Reliability Engineering / Blockchain Security | Oracle manipulation |  |
| L13.14.18 | Security And Reliability Engineering / Blockchain Security | Replay attacks | [relay-tamper.test.ts](../../workers/platform/test/security/relay-tamper.test.ts) (replayed signature); nonces in [nonce.ts](../../workers/platform/src/auth/nonce.ts) |
| L13.14.19 | Security And Reliability Engineering / Blockchain Security | Treasury security | [program-audit](../security/program-audit.md); [secrets](../security/secrets.md) (`HOT_KEY` blast radius) |
| L13.14.20 | Security And Reliability Engineering / Blockchain Security | Access control | [authz-matrix.test.ts](../../workers/platform/test/security/authz-matrix.test.ts); [program-audit](../security/program-audit.md) row 5; [admin-guard.ts](../../workers/platform/src/security/admin-guard.ts) |
| L13.14.21 | Security And Reliability Engineering / Blockchain Security | Economic exploits | [abuse-economics](../research/abuse-economics.md); [ADR 0036](../adr/0036-security-abuse-limits-legal.md) A; [invariants.rs](../../programs/safecrack/tests/invariants.rs) |
| L13.14.22 | Security And Reliability Engineering / Blockchain Security | Sybil attacks | [abuse-economics](../research/abuse-economics.md); [abuse.ts](../../workers/platform/src/security/abuse.ts); [abuse-sim.test.ts](../../workers/platform/test/security/abuse-sim.test.ts) |
| L13.14.23 | Security And Reliability Engineering / Blockchain Security | Front-running |  |
| L13.14.24 | Security And Reliability Engineering / Blockchain Security | MEV fundamentals |  |
| L13.14.25 | Security And Reliability Engineering / Blockchain Security | Program security audits | [program-audit](../security/program-audit.md); [program-audit-method](../research/program-audit-method.md) |
| L13.14.26 | Security And Reliability Engineering / Abuse Prevention | Bot detection | [spam-and-bot-heuristics](../research/spam-and-bot-heuristics.md) (new-account limits); `workers/platform/src/safety/accounts.ts` |
| L13.14.27 | Security And Reliability Engineering / Abuse Prevention | Rate limiting |  |
| L13.14.28 | Security And Reliability Engineering / Abuse Prevention | Sybil resistance | [referral-sybil-abuse](../research/referral-sybil-abuse.md); [ADR 0007](../adr/0007-sharing-and-referrals.md) (decision 2); `workers/platform/src/share/referrals.ts` (`flagIfSuspicious`, IP buckets); [anti-cheat-sybil](../research/anti-cheat-sybil.md); `workers/platform/src/leaderboards/flags.ts` |
| L13.14.27 | Security And Reliability Engineering / Abuse Prevention | Rate limiting | [rate-limit-table.test.ts](../../workers/platform/test/security/rate-limit-table.test.ts); [rate-limit.ts](../../workers/platform/src/lib/rate-limit.ts); [turnstile-rate-limits](../research/turnstile-rate-limits.md) |
| L13.14.29 | Security And Reliability Engineering / Abuse Prevention | Multi-account abuse || [anti-cheat-sybil](../research/anti-cheat-sybil.md) (faucet network buckets, single-poster share; burner links are noted, not built); [ADR 0011](../adr/0011-leaderboard-ranking-and-wash-tails.md) |
| L13.14.30 | Security And Reliability Engineering / Abuse Prevention | Referral abuse | [referral-sybil-abuse](../research/referral-sybil-abuse.md); `workers/platform/src/share/referrals.ts` (`claimReferral`), `workers/platform/test/referrals.test.ts` |
| L13.14.30 | Security And Reliability Engineering / Abuse Prevention | Referral abuse | [abuse-economics](../research/abuse-economics.md); `judgeReferral` in [abuse.ts](../../workers/platform/src/security/abuse.ts); [ADR 0036](../adr/0036-security-abuse-limits-legal.md) A |
| L13.14.31 | Security And Reliability Engineering / Abuse Prevention | Reward farming || [anti-cheat-sybil](../research/anti-cheat-sybil.md) (boards never pay); [ranking-small-samples](../research/ranking-small-samples.md) (lucky-ticket farming) |
| L13.14.32 | Security And Reliability Engineering / Abuse Prevention | Spam detection | [spam-and-bot-heuristics](../research/spam-and-bot-heuristics.md); `workers/platform/src/safety/heuristics.ts` |
| L13.14.33 | Security And Reliability Engineering / Abuse Prevention | API abuse | `workers/platform/src/safety/index.ts` (`canPostIn` rate and new-account limits), report and appeal caps in `reports.ts` / `appeals.ts` |
| L13.14.34 | Security And Reliability Engineering / Abuse Prevention | Fraud detection | [abuse-economics](../research/abuse-economics.md) (hold, never silent ban); `riskOf` in [abuse.ts](../../workers/platform/src/security/abuse.ts) |
| L13.14.35 | Security And Reliability Engineering / Reliability | Observability |  |
| L13.14.36 | Security And Reliability Engineering / Reliability | Structured logging |  |
| L13.14.37 | Security And Reliability Engineering / Reliability | Metrics |  |
| L13.14.38 | Security And Reliability Engineering / Reliability | Distributed tracing |  |
| L13.14.39 | Security And Reliability Engineering / Reliability | Health checks |  |
| L13.14.40 | Security And Reliability Engineering / Reliability | Uptime monitoring |  |
| L13.14.41 | Security And Reliability Engineering / Reliability | Incident response |  |
| L13.14.42 | Security And Reliability Engineering / Reliability | Disaster recovery |  |
| L13.14.43 | Security And Reliability Engineering / Reliability | Backups |  |
| L13.14.35 | Security And Reliability Engineering / Reliability | Observability | [ADR 0035](../adr/0035-observability-and-reliability.md); [slos](../ops/slos.md); [observability/](../../workers/platform/src/observability/) |
| L13.14.36 | Security And Reliability Engineering / Reliability | Structured logging | [log.ts](../../workers/platform/src/lib/log.ts) (one JSON shape, requestId); [error-tracking-free](../research/error-tracking-free.md) |
| L13.14.37 | Security And Reliability Engineering / Reliability | Metrics | [sampler.ts](../../workers/platform/src/observability/sampler.ts) (one `health_samples` row a minute); [quota.ts](../../workers/platform/src/observability/quota.ts) |
| L13.14.38 | Security And Reliability Engineering / Reliability | Distributed tracing | [otel-grafana](../research/otel-grafana.md) (not wired: needs Grafana secrets) |
| L13.14.39 | Security And Reliability Engineering / Reliability | Health checks | [health.ts](../../workers/platform/src/observability/health.ts) (`/health/deep`); [probes.ts](../../workers/platform/src/observability/probes.ts) |
| L13.14.40 | Security And Reliability Engineering / Reliability | Uptime monitoring | [uptime-and-status](../research/uptime-and-status.md); `.github/workflows/uptime.yml` |
| L13.14.41 | Security And Reliability Engineering / Reliability | Incident response | [runbooks](../ops/runbooks/README.md); [incident template](../ops/runbooks/incident-template.md); [postmortem template](../ops/runbooks/postmortem-template.md) |
| L13.14.42 | Security And Reliability Engineering / Reliability | Disaster recovery | [restore runbook](../ops/runbooks/restore.md); [drills](../ops/drills/) |
| L13.14.43 | Security And Reliability Engineering / Reliability | Backups | [backups-without-r2](../research/backups-without-r2.md); `.github/workflows/backup.yml` |
| L13.14.44 | Security And Reliability Engineering / Reliability | Fault tolerance |  |
| L13.14.45 | Security And Reliability Engineering / Reliability | Load testing |  |
| L13.14.46 | Security And Reliability Engineering / Reliability | Stress testing |  |
| L13.14.47 | Security And Reliability Engineering / Reliability | Performance testing |  |
| L13.14.48 | Security And Reliability Engineering / Reliability | Service-level indicators |  |
| L13.14.49 | Security And Reliability Engineering / Reliability | Service-level objectives |  |
| L13.15.01 | Devops And Production Engineering | Git |  |
| L13.15.02 | Devops And Production Engineering | Branching |  |
| L13.15.03 | Devops And Production Engineering | Pull requests |  |
| L13.15.04 | Devops And Production Engineering | Code reviews |  |
| L13.15.05 | Devops And Production Engineering | CI/CD |  |
| L13.15.06 | Devops And Production Engineering | Build pipelines |  |
| L13.15.07 | Devops And Production Engineering | Automated deployments |  |
| L13.15.08 | Devops And Production Engineering | Environment management |  |
| L13.15.09 | Devops And Production Engineering | Development environments |  |
| L13.15.10 | Devops And Production Engineering | Staging environments |  |
| L13.15.11 | Devops And Production Engineering | Production environments |  |
| L13.15.12 | Devops And Production Engineering | Rollbacks |  |
| L13.15.13 | Devops And Production Engineering | Release management |  |
| L13.15.14 | Devops And Production Engineering | Docker |  |
| L13.15.15 | Devops And Production Engineering | Containerization |  |
| L13.15.16 | Devops And Production Engineering | Networking |  |
| L13.15.17 | Devops And Production Engineering | DNS |  |
| L13.15.18 | Devops And Production Engineering | TLS |  |
| L13.15.19 | Devops And Production Engineering | Reverse proxies |  |
| L13.15.20 | Devops And Production Engineering | Load balancing |  |
| L13.15.21 | Devops And Production Engineering | Horizontal scaling |  |
| L13.15.22 | Devops And Production Engineering | Infrastructure as Code |  |
| L13.15.23 | Devops And Production Engineering | Terraform | [terraform-free-state](../research/terraform-free-state.md); `infra/terraform/` |
| L13.15.24 | Devops And Production Engineering | Automated testing |  |
| L13.15.25 | Devops And Production Engineering | Security testing |  |
| L13.15.26 | Devops And Production Engineering | Performance monitoring |  |
| L13.15.27 | Devops And Production Engineering / Technologies | GitHub Actions |  |
| L13.15.28 | Devops And Production Engineering / Technologies | Docker |  |
| L13.15.29 | Devops And Production Engineering / Technologies | Terraform | [ADR 0035](../adr/0035-observability-and-reliability.md) d5; `infra/terraform/` |
| L13.15.30 | Devops And Production Engineering / Technologies | Cloudflare |  |
| L13.15.31 | Devops And Production Engineering / Technologies | Sentry |  |
| L13.15.32 | Devops And Production Engineering / Technologies | Grafana |  |
| L13.15.33 | Devops And Production Engineering / Technologies | OpenTelemetry |  |
| L13.15.34 | Devops And Production Engineering / Technologies | Playwright |  |
| L13.15.35 | Devops And Production Engineering / Technologies | Vitest |  |
| L13.16.01 | Product Management And Game Economics / Product Management | Product discovery |  |
| L13.16.02 | Product Management And Game Economics / Product Management | User research |  |
| L13.16.03 | Product Management And Game Economics / Product Management | Problem validation |  |
| L13.16.04 | Product Management And Game Economics / Product Management | User personas |  |
| L13.16.05 | Product Management And Game Economics / Product Management | Jobs To Be Done |  |
| L13.16.06 | Product Management And Game Economics / Product Management | User journeys |  |
| L13.16.07 | Product Management And Game Economics / Product Management | Feature prioritization |  |
| L13.16.08 | Product Management And Game Economics / Product Management | MVP development |  |
| L13.16.09 | Product Management And Game Economics / Product Management | Product roadmaps |  |
| L13.16.10 | Product Management And Game Economics / Product Management | Product-market fit |  |
| L13.16.11 | Product Management And Game Economics / Product Management | Competitive analysis |  |
| L13.16.12 | Product Management And Game Economics / Product Management | Product positioning |  |
| L13.16.13 | Product Management And Game Economics / Product Management | Product differentiation |  |
| L13.16.14 | Product Management And Game Economics / Product Management | Product metrics |  |
| L13.16.15 | Product Management And Game Economics / Game Economics | Prize pool mechanics || [game-mode-design](../research/game-mode-design.md); `programs/safecrack` pots per pool; [ADR 0012](../adr/0012-vault-modes-mapping-and-pool-cap.md) A |
| L13.16.16 | Product Management And Game Economics / Game Economics | Shared reward calculations |  |
| L13.16.17 | Product Management And Game Economics / Game Economics | Rollover mechanics || [game-mode-design](../research/game-mode-design.md) (harder vaults roll over more; valve per pool) |
| L13.16.18 | Product Management And Game Economics / Game Economics | Economic incentives | [pm-amm](../research/pm-amm.md) (why an LP seeds a 15-minute market, uniform LVR, who pays); `ops/pmamm-keeper.mjs` |
| L13.16.19 | Product Management And Game Economics / Game Economics | Reward sustainability |  |
| L13.16.20 | Product Management And Game Economics / Game Economics | Treasury accounting |  |
| L13.16.21 | Product Management And Game Economics / Game Economics | Fee structures | [pm-amm](../research/pm-amm.md) (2% fee on the collateral leg, split DAO and creator); [ADR 0038](../adr/0038-call-markets-pm-amm.md) |
| L13.16.22 | Product Management And Game Economics / Game Economics | Revenue models |  |
| L13.16.23 | Product Management And Game Economics / Game Economics | Sponsored competitions || [game-mode-design](../research/game-mode-design.md) (sponsor shown only with an indexed `PotFunded`); `workers/platform/src/modes/registry.ts` |
| L13.16.24 | Product Management And Game Economics / Game Economics | Partner economics || [partner-sponsorship-models](../research/partner-sponsorship-models.md); [ADR 0030](../adr/0030-partner-sponsorship-money-flow.md); `workers/platform/src/partners/campaigns.ts` (`fundingProof`) |
| L13.16.25 | Product Management And Game Economics / Game Economics | Game theory |  |
| L13.16.26 | Product Management And Game Economics / Game Economics | Probability || [game-mode-design](../research/game-mode-design.md) (win chance per ticket from observed yes-rates, nested move bands) |
| L13.16.27 | Product Management And Game Economics / Game Economics | Expected value || [game-mode-design](../research/game-mode-design.md) (best-ticket win chance per mode) |
| L13.16.28 | Product Management And Game Economics / Game Economics | Risk management |  |
| L13.16.29 | Product Management And Game Economics / Game Economics | Token economics fundamentals |  |
| L13.16.30 | Product Management And Game Economics / Legal And Compliance | Gambling regulation | [legal-notes](../research/legal-notes.md) (DRAFT, not legal advice); [ADR 0036](../adr/0036-security-abuse-limits-legal.md) C |
| L13.16.31 | Product Management And Game Economics / Legal And Compliance | Prediction market regulation | [legal-notes](../research/legal-notes.md) (prediction markets) |
| L13.16.32 | Product Management And Game Economics / Legal And Compliance | Jurisdictional restrictions | [legal-notes](../research/legal-notes.md) (questions for a lawyer, item 9) |
| L13.16.33 | Product Management And Game Economics / Legal And Compliance | Consumer protection | [legal-notes](../research/legal-notes.md); Terms in `app/src/features/legal/content/` |
| L13.16.34 | Product Management And Game Economics / Legal And Compliance | AML/KYC considerations | [legal-notes](../research/legal-notes.md): no KYC by design; 18+ is self-declared ([ADR 0036](../adr/0036-security-abuse-limits-legal.md) C) |
| L13.16.35 | Product Management And Game Economics / Legal And Compliance | Privacy regulations | [legal-notes](../research/legal-notes.md) (NDPA 2023, GDPR, CCPA); privacy page in `app/src/features/legal/` |
| L13.16.36 | Product Management And Game Economics / Legal And Compliance | Data protection | [legal-notes](../research/legal-notes.md); [retention.ts](../../workers/platform/src/safety/retention.ts); [export.ts](../../workers/platform/src/safety/export.ts) |
| L13.16.37 | Product Management And Game Economics / Legal And Compliance | Digital asset regulation | [legal-notes](../research/legal-notes.md) (play-USDC has no value, devnet only) |
| L13.16.38 | Product Management And Game Economics / Legal And Compliance | Advertising restrictions |  |
| L13.16.39 | Product Management And Game Economics / Legal And Compliance | Terms of service | [legal-notes](../research/legal-notes.md); `app/src/features/legal/`; `LEGAL_VERSION` in [security.ts](../../packages/shared/src/security.ts) |
| L13.16.40 | Product Management And Game Economics / Legal And Compliance | Responsible gaming | [streak-mechanics-ethics](../research/streak-mechanics-ethics.md); [play-limits.ts](../../workers/platform/src/security/play-limits.ts); `app/src/features/play-limits/`; [play-limits.test.ts](../../workers/platform/test/security/play-limits.test.ts); [ADR 0036](../adr/0036-security-abuse-limits-legal.md) B |
