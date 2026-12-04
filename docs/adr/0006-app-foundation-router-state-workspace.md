# 0006. App foundation: router, state and workspace

- Status: proposed (2026-12-04)
- Decides: brief `app-foundation` (TRACKER F8.1.*, F10.5.*); covers the three app decisions in one record, because `wt claim adr` gives one number per task
- Deciders: app-foundation agent; reviewed by the orchestrator
- Research: [react-architecture-state](../research/react-architecture-state.md), [wallet-standard](../research/wallet-standard.md), [analytics-events](../research/analytics-events.md)

## Context

The app was one `App.jsx` with all state in `useState`, its own `package-lock.json`, and no URLs beyond `?tail=`. Later waves add profiles, communities, tournaments and a developer portal. Several agents will change the app at once. The Worker will serve the app at `/play/`, and GitHub Pages must keep serving it at `/safecrack/play/`.

## Decision 1: React Router 7 (data mode)

`createBrowserRouter` with `basename = BASE_URL + "play"`, the four tabs as routes, placeholders for `/vault/:roundId`, `/u/:handle`, `/c/:community`, `/t/:tournament` and `/dev`, and a loader that redirects `/?tail=` to `/tail?tail=`.

- **Rejected: TanStack Router.** It has better typed params, but it's another library to learn, and our params are few.
- **Rejected: tabs in local state** (as before). There are no shareable URLs and the Back button doesn't work.
- Servers must answer extensionless `/play/*` paths with `play/index.html`. The Worker does this with `run_worker_first` (platform-core), Vite with a small plugin, and Pages with `404.html`.

## Decision 2: TanStack Query for server state, Zustand for shared UI state

- `/state` lives in TanStack Query under `["state", owner]` and polls every 4 s until the realtime socket (`useVaultRoom`) pushes updates with `setQueryData`.
- Shared UI state (the calls being set, the undo window, toasts, the wallet, local history, settings) lives in small Zustand stores, readable from plain functions (`state/actions.ts`).
- Purely local state stays in `useState`.
- **Rejected: Redux Toolkit.** More boilerplate for the same result.
- **Rejected: React Context for shared state.** Every consumer re-renders, and it can't be read outside React.
- **Rejected: SWR.** It's close to Query but has weaker devtools and mutation support. Query is also what the roadmap names.

## Decision 3: the app joins the root npm workspace

`app` is listed in the root `package.json` workspaces next to `workers/*` and `packages/*`. There's one root `package-lock.json`, and `app/package-lock.json` is deleted. The app can import `@safecrack/shared` (event names, schemas, leg math) directly.

- CI runs `npm ci` once at the root. `npm run typecheck`, `npm test` and `npm run lint` cover the app. The Pages workflow builds with `npm run build -w app`.
- **Rejected: keeping the app separate.** That means two lockfiles, duplicate installs (bad for Heris's data), and copying shared types by hand.
- **Risk:** lockfile conflicts when several tasks add packages. If one happens, take `main`'s `package-lock.json` and run `npm install --prefer-offline` again rather than merging it by hand.

## Consequences

- New screens are a folder in `app/src/features/` plus a route. Shared logic goes in `lib/` with tests.
- Realtime counts are overlaid on `/state` (behind `realtime_vaults`) rather than replacing it, because the socket's snapshot has no legs, prices or balance. Polling slows to 30 s while the socket is live.
- The Safecrack program id is a build-time constant (`deployments/devnet.json`). The app checks the server's prepared transaction against it and never trusts a server-reported program id.
- The app is strict TypeScript and is linted by Biome with the repo config. A small override for `app/**` allows a 140-character line width and the patterns the existing code relies on.
