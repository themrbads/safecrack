# 0001. Platform choices under a $0, no-card rule

- Status: accepted (2026-12-04)
- Decides: roadmap Part 12.10, and rows F12.* in TRACKER.md
- Deciders: Heris (rule: "free always, no spending"), orchestrator

## Context

The roadmap lists overlapping platforms and asks us to choose by requirements, pricing, reliability, developer experience, security and integration effort. Heris added a hard rule: everything must stay free with no card on file. Free limits below were read from the official pricing pages on 2026-12-04. Recheck them before relying on a number, because providers change them.

## Decisions

| Question | Choice | Main reason | Rejected because |
|---|---|---|---|
| Cloudflare D1 vs Supabase | **D1** (+ Drizzle ORM) | Free: 5M rows read and 100k rows written per day, 10 databases of 500 MB each. Same platform and same deploy as everything else. | Supabase free projects pause when idle, and a second platform means a second deploy, a second set of secrets and a second failure mode. |
| Helius vs QuickNode | **Helius free** | 1M credits a month, 10 RPC requests per second, webhooks included, no card. Already our RPC. | QuickNode duplicates it. |
| Workers AI vs OpenAI API | **Workers AI** (10k neurons a day) + Vectorize | Free, no key, on the same platform. | OpenAI costs money. Gemini's free tier is allowed only as a fallback for public data, because its free-tier prompts are used for training. |
| Cloudflare Queues vs other queues | **Queues** (10k operations a day, free) + **Workflows** | Built-in retries and dead-letter queues. Batched to stay under the daily cap. | Redis or another hosted queue would add a paid or second platform. |
| Durable Objects vs Supabase Realtime or Redis | **Durable Objects** (SQLite-backed, free) with WebSocket hibernation | One object per room gives ordering and strong consistency. Idle sockets cost nothing. | Same reasons as Supabase above. |
| Cloudflare Pages vs Vercel | **Workers static assets** on `workers.dev` | Asset requests are free and unlimited. The site and API share one origin, which makes cookies and per-page share previews simple. | Vercel splits the origin. Pages is being folded into Workers. |
| Privy vs Dynamic | **Wallet Standard (Phantom, Solflare) + our own burner wallet as the embedded wallet.** Privy optional behind a flag. | Free with no cliff. | Privy is free under 500 MAU, then $299 a month. Dynamic has no free production tier. |
| Analytics, flags, experiments | **PostHog** | 1M events, flags and 100k exceptions a month, free. | |
| Errors and tracing | **Sentry Developer** if signup needs no card, else PostHog errors; **Grafana Cloud free** for OpenTelemetry | Both free. | |
| Push notifications | **Native Web Push (VAPID)** | No vendor, free. iOS 16.4+ needs the PWA installed. | OneSignal isn't needed. |
| Email | **None at $0.** In-app + push instead. | Resend needs a verified domain we own. | Revisit if a domain is ever bought. |
| X | **Share-intent links** | Free. | The X API has no free tier. |
| Oracles | **Pyth** settles on-chain. **Switchboard** devnet is an off-chain cross-check on the verify page. | A second on-chain oracle adds attack surface and code for no fairness gain at this stage. | |
| Market history | Pyth history + CoinGecko free API | Free. | |
| Share images | Rendered once (Browser Rendering, 10 min a day free, or WASM), cached | The 10 ms CPU limit rules out rendering on every request. | |
| Crank hosting | Railway free until Wave 7, then a Cloudflare Worker with Durable Object alarms + Workflows | Railway's trial credit ends around 3 Jan 2027. Cloudflare is free indefinitely. | |
| Infrastructure as code | Terraform with the Cloudflare provider | Free CLI. | |

## Consequences

- One platform (Cloudflare) for app, API, realtime, storage, jobs and AI. Fewer moving parts, one deploy.
- We design around hard free caps that fail rather than bill. The tightest is **10 ms CPU per Worker request**. Heavy work moves to Workflows steps, queue consumers, Durable Objects or precomputation. Polling is replaced with WebSockets to save D1 reads.
- AI features get per-user daily caps and cached outputs, because of the 10k neurons a day.
- Email and X API posting are recorded as not possible in `docs/roadmap/HUMAN-NEEDED.md`.
