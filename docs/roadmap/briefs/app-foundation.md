# Brief: app-foundation (Wave 1)

Read `AGENTS.md` first. Tracker rows: workstream `app-foundation` (Parts 8.1, 10.5, and every Part 2 row marked `partial`).

## Goal
Turn the app into a typed, modular codebase that ~25 later workstreams can add screens to without colliding. Add real wallets and analytics. **Behaviour and look don't change** except the listed fixes.

## You own
`app/` (all of it), `.github/workflows/pages.yml`, Playwright config and tests, and the root `package.json` `workspaces` entry for `app` if you choose to join the workspace (ADR). `app/src/lib/useVaultRoom.ts` is written by `realtime`: wire it in when it lands, and keep polling until then.

## Build
1. **TypeScript:**
   - Convert incrementally (`allowJs` first, then rename), strict mode by the end.
   - Split the 1,683-line `app/src/App.jsx` into feature folders: `features/vault`, `features/ticket-builder`, `features/tail`, `features/live`, `features/you`, `features/settings`, `features/reveal`, plus `lib/` (api, chain, feel, theme).
   - Keep components small and named the way the code already names things.
2. **Routing:**
   - A router (pick React Router or TanStack Router; ADR) with URL routes for today's tabs, plus placeholders later waves fill: `/u/:handle`, `/c/:community`, `/t/:tournament`, `/vault/:roundId`, `/dev`.
   - Deep links must keep `?tail=` and `?api=` working.
3. **State:** TanStack Query for server state (wrapping `lib/api`), Zustand for local UI state (picks, undo timer, settings). Remove ad-hoc refresh loops except the polling fallback.
4. **Wallets:**
   - Wallet Standard discovery (Phantom, Solflare, any standard wallet) next to the existing burner, which stays the zero-setup default.
   - Buying with a real wallet: the server prepares the tx with the relayer as fee payer, the wallet signs (`signTransaction`), the server relays. Research how Phantom handles partially-signed txs and whether it injects instructions, then check `checkRelayTx` still passes.
   - "Link my burner to my wallet": sign in with both (SIWS from `platform-core`). Record the link server-side when that API exists; until then, keep it local behind a flag.
   - Show the wallet transaction history link (explorer).
5. **Analytics (PostHog, key from `VITE_POSTHOG_KEY`; no-op without it):**
   - Events for every Part 10.5 metric: `landing_viewed`, `practice_started` / `practice_completed`, `wallet_connected` (kind), `faucet_claimed`, `ticket_built`, `ticket_submitted` / `ticket_confirmed` / `ticket_failed` (reason), `ticket_tailed`, `reveal_viewed`, `share_clicked`, `install_prompted` / `installed`.
   - Identify by wallet. Respect Do Not Track. Turn session replay on with inputs masked.
   - Add a `useFlag(name)` hook for feature flags. Error tracking: PostHog exceptions, or Sentry if `VITE_SENTRY_DSN` is set.
   - Write the event schema in `docs/research/analytics-events.md`.
6. **Part 2 partial fixes:** brass pointer on the dial; confirm/finish pin+key controls; per-ticket "new" marker in the live list; handoff animation when a ticket rolls into the next vault; a distinct locking state; YES/NO percentages shown in the crowd view; separate sound and vibration switches.
7. **Hosting:**
   - Build with base `/` for the Worker (`platform-core` serves `app/dist`). Keep a GitHub Pages build working (base `/safecrack/`) until cutover.
   - Make the API base default to same-origin `/api/v1/game` when served by the Worker, and fall back to the current resolution otherwise.
8. **Tests:**
   - Vitest + React Testing Library for the ticket builder (undo, near-lock undo, Escape), the reveal timing, and the theme.
   - Playwright (`channel: "chrome"`, never install browsers) e2e with a mocked API: land → practice → open app → faucet → build → buy → see the receipt; plus tail via `?tail=`; on phone and desktop viewports.
   - Add an axe accessibility check.

## Done when
- No visual regressions beyond the listed fixes. Compare screenshots before and after at 400, 820 and 1280 px, and save them under `docs/research/app-foundation-screens/` (small PNGs).
- CI runs typecheck, unit and e2e for the app.
- Research notes: React architecture + state (Query vs Zustand vs Context), Wallet Standard, the PostHog event schema. ADRs: router, state, workspace. CURRICULUM rows for 13.1 and 13.11 (event tracking) filled.
