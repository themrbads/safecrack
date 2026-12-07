# Safecrack: rules for every agent

Safecrack is a Solana devnet prediction game: every 15 minutes a vault of five YES/NO calls on SOL and BTC, 5 play-USDC tickets, perfect tickets split the pot, otherwise it rolls over. Heris's master roadmap grows it into a full ecosystem (game modes, profiles, social, communities, tournaments, AI, developer platform, partners). **All of it gets built, by agents.** Heris steps in only for things in `docs/roadmap/HUMAN-NEEDED.md`.

## Read before you touch anything

1. `docs/vision/master-roadmap.md`: the verbatim vision. Only Heris edits it.
2. `docs/roadmap/WAVES.md`: waves, workstreams, dependencies, the hackathon freeze.
3. `docs/roadmap/briefs/<your-workstream>.md`: your scope, files you own, definition of done.
4. Your rows in `docs/roadmap/TRACKER.md` (filter by your workstream).
5. `docs/adr/` (decisions already made) and `docs/research/` (what others learned).

## Hard rules

- **$0 forever, no credit card.** Use only free tiers: Cloudflare Workers Free (Workers, D1, KV, Durable Objects with SQLite, Queues, Workflows, Workers AI, Vectorize, Turnstile, static assets), Helius free, PostHog free, Grafana Cloud free, native Web Push, Pyth, CoinGecko free API. Never add a paid service or one that needs a card. If something can't be done for free, write it in HUMAN-NEEDED.md with the cheapest option, build the free fallback, and move on.
- **Design for the free limits.** 10 ms CPU per Worker request; D1 5M reads and 100k writes per day; DO 100k requests per day; Queues 10k ops per day; Workers AI 10k neurons per day. Precompute, cache, batch, and use WebSockets instead of polling.
- **Source of truth (roadmap Part 17.1).** The Solana program owns tickets, money, results, payouts and escrows. D1 holds a read model you can rebuild from chain, plus off-chain app data. Durable Objects hold temporary live state. PostHog is analytics only. Never let off-chain state decide who gets paid unless an ADR says how anyone can verify it.
- **Events and idempotency (17.2, 17.3).** Use the event envelope and names in `packages/shared/src/events.ts`. Chain-derived event ids are deterministic (`signature:ixIndex:type`). Every consumer must be safe to run twice.
- **Secrets (17.4).** Keys live in `~/.config/solana/` or Worker secrets (`wrangler secret put`). Never in the repo, never in logs, never in the app bundle. gitleaks runs in CI.
- **Research before building (roadmap Part 19).** Before using any technology, read its official docs (roadmap Part 18 links), check the current API and the free limits, and write `docs/research/<topic>.md`: the problem it solves, how it works inside, limits, alternatives, how it fits Safecrack, sources with dates. Make a choice? Write an ADR (`docs/adr/NNNN-title.md`; take the number with `wt claim adr`). Then fill the matching rows of `docs/learn/CURRICULUM.md` with links to your note, ADR and code. Heris learns from these, so write them plainly.
- **Solana facts change.** Check `.agent/knowledge` facts in the study base and live RPC before trusting memory. Blockhash ~30 s; v1 transactions exist; devnet `requestAirdrop` is closed; stack is `@solana/kit` plus Anchor 1.x; build SBPF v3 with Solana CLI 4.4.x. Rust builds and tests run in CI (no local anchor).
- **Don't break the live game.** Program upgrades must keep existing `Pool`/`Round`/`Ticket` layouts readable (add new accounts instead; prove it with a test). New instructions go to a canary pool first.

## How to work

- One workstream = one `wt` task folder = one session. Stay in your folder. Use `wt run <cmd>` for dev servers (each task gets its own ports and Wrangler registry).
- D1 migrations: take the number with `wt claim d1`, file `workers/platform/migrations/NNNN_name.sql`. Never edit a merged migration.
- Stay inside the files your brief says you own. Need a change in someone else's area? Make the smallest change, and say so in the PR.
- Shared contracts live in `packages/shared`. Change them only additively (new fields optional, new event types). Breaking changes need an ADR.
- Unfinished user-facing work goes behind a PostHog feature flag (off by default), so `main` is always demoable.
- Tests: Vitest for logic, `@cloudflare/vitest-pool-workers` for Workers, LiteSVM in `programs/safecrack/tests` for the program, Playwright for e2e with `channel: "chrome"`. **Never run `npx playwright install`**; Chrome is at `/usr/bin/google-chrome-stable`. Test failure paths (Part 17.5: API down, tx delayed, stale oracle, socket drop, job fails, double submit).
- Heris's mobile data is limited: `npm ci --prefer-offline`, no unnecessary downloads, no large binary assets in git.
- Finish: update your TRACKER rows (status, PR, notes) → `wt sync` → `wt pr`. The orchestrator reviews and merges. Don't merge your own PR.
- Blocked on Heris? Add an entry to `docs/roadmap/HUMAN-NEEDED.md` (what, why, how long it takes Heris, fallback in use) and keep going with the fallback. Don't stop and wait.

## Definition of done

- Tracker rows covered by the PR set to `review` (the orchestrator sets `shipped` after merge and deploy).
- Typecheck, lint and tests pass locally and in CI. New behaviour has tests, including at least one failure path.
- Research note and, if a choice was made, an ADR exist. CURRICULUM rows filled.
- No secrets, no paid services, nothing over free limits by design.
- Works on phone width (~400 px) and desktop. Uses the existing design tokens (`app/src/tokens.css`), the shared parts in `app/src/components/ui/`, the brand words (vault, pot, call, ticket) and IBM Plex, and follows `docs/design/UI-STANDARDS.md` with its UI checklist in the PR.

## Map

```
programs/safecrack/     Anchor program (source of truth for money and results)
idl/                    program IDL
ops/                    legacy Node crank + server (runs on Railway until crank-cloudflare replaces it)
app/                    React PWA (play/) and landing page
workers/platform/       Cloudflare Worker: API, auth, realtime DOs, indexer, static assets
packages/shared/        shared types, zod schemas, event names, leg math
docs/vision/            verbatim roadmap        docs/roadmap/   tracker, waves, briefs, HUMAN-NEEDED
docs/adr/               decisions               docs/research/  research notes   docs/learn/  curriculum map
scripts/gen_tracker.py  regenerates TRACKER.md from the roadmap (keeps existing statuses only if you merge by hand; don't rerun on a live tracker)
```
