# Cloudflare D1 with Drizzle ORM

Written 2026-12-04 by workstream platform-core. Code: `workers/platform/migrations/0002_platform_core.sql`, `src/lib/db/`. Conventions: `docs/adr/0002-platform-core.md`.

## The problem

The platform needs a relational store for off-chain data (players, sign-in nonces, sessions, feedback, and later profiles, follows, communities) and for the indexer's read model of the chain. It must be free and on the same platform as the Worker (ADR 0001).

## How D1 works inside

- D1 is **SQLite** managed by Cloudflare. Each database lives in a Durable Object in one location, with a primary and optional read replicas. Queries go over the network from the Worker, so each query costs a few milliseconds of wall time but almost no CPU.
- It's the real SQLite engine: `RETURNING`, `ON CONFLICT ... DO UPDATE` (upsert), foreign keys (enforced), JSON functions, partial indexes and `STRICT` tables all work.
- **Transactions:** there's no interactive `BEGIN ... COMMIT` from a Worker. Use `db.batch([...])`: the statements run in order, all or nothing. For "check then write" races, put the check inside one statement (`UPDATE ... WHERE used_at IS NULL RETURNING`), which is what sign-in nonces do.
- **Migrations:** plain `.sql` files in `migrations/`, applied in order by `wrangler d1 migrations apply`. Applied files are recorded in a `d1_migrations` table. Never edit a merged migration; add a new one.
- **Time Travel:** point-in-time restore for the last 30 days (7 on free). That's our backup story.

## Free limits (checked 2026-12-04)

| Limit | Free plan |
|---|---|
| Rows read | 5 million / day |
| Rows written | 100,000 / day |
| Storage | 5 GB total, 500 MB per database, 10 databases |
| Queries per Worker invocation | 50 |

"Rows read" counts rows **scanned**, not returned. A query without an index on a 100k-row table costs 100k reads. So every lookup we do is by primary key or has an index (`sessions(wallet)`, `sessions(expires_at)`, `auth_nonces(expires_at)`, `feedback(created_at)`). At 100k writes a day, avoid writing on every request: `last_seen` on sessions is touched at most once an hour.

## Drizzle

Drizzle is a TypeScript query builder that maps closely to SQL (no hidden queries, no runtime engine). `drizzle(env.DB, { schema })` wraps the D1 binding. We write the SQL migrations by hand and keep a Drizzle mirror in `src/lib/db/schema/`. A test (`test/health.test.ts`) compares every Drizzle table's columns with `PRAGMA table_info` so they can't drift. `drizzle-kit generate` can create migrations from the schema, but hand-written SQL is easier to review and is what Wrangler applies anyway.

Each workstream adds its own schema module (`schema/core.ts` is ours) and re-exports it from `schema/index.ts`. That keeps merge conflicts to one line.

## Alternatives

- **Prisma**: needs a driver adapter and a WASM query engine. Heavier bundle, slower cold start.
- **Kysely**: good, but Drizzle's D1 support is first-class and its types come from the schema.
- **Raw `env.DB.prepare()`**: fine for a few queries. We still use it for the atomic nonce update, where the SQL is clearer than the builder.
- **Supabase/Postgres**: rejected in ADR 0001 (second platform, pauses when idle).

## Sources (read 2026-12-04)

- D1 overview and limits: https://developers.cloudflare.com/d1/platform/limits/, https://developers.cloudflare.com/d1/platform/pricing/
- D1 Worker API (`batch`, `prepare`): https://developers.cloudflare.com/d1/worker-api/d1-database/
- Migrations: https://developers.cloudflare.com/d1/reference/migrations/
- Time Travel: https://developers.cloudflare.com/d1/reference/time-travel/
- SQLite `RETURNING`: https://www.sqlite.org/lang_returning.html
- Drizzle + D1: https://orm.drizzle.team/docs/connect-cloudflare-d1
