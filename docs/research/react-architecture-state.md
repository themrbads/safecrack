# React app architecture and state

Researched 2026-12-04 for the app-foundation workstream. Decisions are in [ADR 0006](../adr/0006-app-foundation-router-state-workspace.md).

## The problem

The app was one 1,900-line `App.jsx`. Every screen, every timer and every bit of server data lived in one component's `useState`. The roadmap adds profiles, communities, tournaments and a developer portal, each with its own URL. Several agents will work on the app at the same time. With one file they would all edit the same lines and collide, and nothing would stop a typo in a prop from reaching players.

## What we built

```
app/src/
  app/         routes.tsx (URLs), AppShell.tsx (header, tabs, loading/offline, toasts), tabs.ts
  features/    vault/  ticket-builder/  tail/  live/  you/  settings/  reveal/  placeholders/
  components/  Vault, Pins, Chip, Icon, Brand, Figure (shared, no game logic)
  state/       game.ts (server state), ui.ts, wallet.ts, history.ts, clock.ts, settings.ts, actions.ts
  lib/         pure helpers: game rules, format, api, chain, wallets/, analytics, flags, errors
  test/        Vitest setup and fixtures
```

A feature folder owns its screen and the components only it uses. Anything two features need moves to `components/` (UI) or `lib/` (logic). `lib/` never imports React state, so it is easy to test.

## TypeScript

The app now builds in `strict` mode with `noUncheckedIndexedAccess` (from `tsconfig.base.json`). That last flag makes `array[i]` possibly `undefined`, which caught real gaps in the old code: the landing page assumed every row existed. `npm run typecheck` runs `tsc -p app`. Vite only strips types and doesn't check them, so the check is a separate CI step.

## Routing: React Router 7

`createBrowserRouter` with `basename` = `<BASE_URL>play`, so the same build works at `/play/` on the Worker and `/safecrack/play/` on GitHub Pages.

| URL | Screen |
|---|---|
| `/play/` | Vault (the ticket builder) |
| `/play/tail`, `/play/live`, `/play/you` | the other tabs |
| `/play/vault/:roundId`, `/play/u/:handle`, `/play/c/:community`, `/play/t/:tournament`, `/play/dev` | placeholders for later waves |
| anything else | back to `/play/` |

Old shared links still work. `/play/?tail=<owner>-<picks>` is redirected by the index route's loader to `/play/tail?tail=…`, and `?api=` is read before the router starts (`lib/api.ts`).

The server must answer every extensionless `/play/*` path with `play/index.html`. On the Worker, platform-core added `/play/*` to `run_worker_first`. In `vite dev` and `vite preview`, a small plugin in `vite.config.ts` does the same. GitHub Pages has no rewrites, so `app/scripts/pages-dist.mjs` copies the app to `play/tail.html`, `play/you.html` and `play/live.html` (Pages serves `/play/you` from `you.html`, so tab links answer 200) and to `404.html` for every other path (a 404 status that browsers ignore). CI checks this build with `PAGES=1` (`e2e/pages.spec.ts`), served without rewrites by `e2e/pages-server.mjs`: deep links, the router basename, and that API calls go to `VITE_API_URL`.

Why React Router rather than TanStack Router: React Router is what the team and most tutorials know. Its data mode (loaders and redirects) covers what we need. It adds about 20 kB gzipped. TanStack Router has better type-safe params, but it would be one more new thing to learn, and our params are few.

## State: three kinds, three homes

| Kind | Example | Where | Why |
|---|---|---|---|
| Server state | rounds, tickets, balance | TanStack Query (`state/game.ts`) | caching, refetch on focus, polling, dedupe, error state for free |
| Shared UI state | the five calls being set, the ticket in its undo window, toasts, the connected wallet | Zustand stores (`state/*.ts`) | any screen and any plain function (`actions.ts`) can read and change it without prop drilling or a Provider |
| Local UI state | an open help panel | `useState` in the component | nobody else needs it |

**TanStack Query.** `useGameState()` keeps the `/state` answer under the key `["state", owner]`. It polls every 4 s (`refetchInterval`).

**Realtime (flag `realtime_vaults`, off by default).** `app/LiveLink.tsx` is loaded lazily and only with the flag on. It opens realtime's `useVaultRoom` socket on the Worker's origin and copies the room into a small store (`state/live.ts`). The socket's snapshot has counts but no legs, prices or balance, so `/state` stays the base. `lib/live.ts` overlays the socket's ticket, stake and pick counts on each vault, taking whichever is further along. While the socket is live, `/state` polls every 30 s instead of 4 s. A `round` event (a vault locked, settled or opened) and any "stale" signal fetch `/state` at once. If the socket is down, polling carries on as before (e2e: "realtime_vaults on with no VaultRoom socket"). `placeholderData: keepPreviousData` keeps the old screen while a new owner's state loads. `retry: false` makes a down server show the offline screen at once rather than after three silent retries.

**Expectations (optimistic UI).** After a buy, the round server can lag: balance, ticket list and counts each catch up at a different moment. `expectAfterBuy` records where each number must get to. `withExpected` shows whichever is further along, server or expectation, so numbers never go backwards. `reconcile` drops an expectation once the server has the ticket (`ticket_confirmed`), or after a minute without it (the receipt says "Not seen yet").

**Zustand** was chosen over Redux Toolkit (more ceremony for the same thing) and React Context (every consumer re-renders on any change, and plain functions can't read it). A store is one `create()` call. Components subscribe to a slice (`useUi((u) => u.queued)`), so they re-render only when that slice changes. `useUi.getState()` works outside React, which the buy flow and the Escape-to-undo handler need.

**The clock** is one Zustand store ticking once a second, in server time (offset from `/state`'s `now`). Every countdown reads it, so there is one timer for the whole app.

## Errors and loading

- `AppShell` shows a skeleton until the first `/state`, then the offline screen with Try again if it failed.
- A `ScreenBoundary` (an error boundary) around the routed screen shows "Something went wrong on this screen" instead of a blank page, and reports the error (`lib/errors.ts`).
- `buy` turns errors into player words (`buyErrorText`): the vault closed, the wallet cancelled, the wallet changed the ticket.

## Testing

- **Vitest + React Testing Library** (`*.test.ts(x)` next to the code). The builder test renders the real app shell on a memory router, with `fetch` stubbed and `buyTicket` mocked. It sets five calls, locks, then tests Undo, Escape, the shorter undo window near the lock, the immediate send when no time is left, and the keyboard. The reveal test uses fake timers for the 0.7 s pacing and the faster pace after a miss.
- **Playwright** (`app/e2e/`) runs against the production build, with the API answered in the browser by `mock-api.ts`. It covers land → practice → app → faucet → five calls → lock → receipt, a `?tail=` link, routes, the server being down and a relay error, at 400 px (phone) and 1280 px (desktop). Each journey runs an axe WCAG 2 AA scan. It uses the machine's Chrome (`channel: "chrome"`), so no browser download.
- web3.js tests run in Vitest's `node` environment. Under jsdom, `Uint8Array` comes from another realm, and web3.js's `instanceof` checks fail.

## Limits and what's next

- The `/play/` bundle is about 197 kB gzipped, mostly `@solana/web3.js`. Lazy-loading the tabs and moving to `@solana/kit` would shrink it. That's for a later pass.
- Polling costs one Worker request per player every 4 s, or every 30 s with the realtime socket live. Once `realtime_vaults` is on for everyone, the remaining poll could move to the socket too.

## Sources (read 2026-12-04)

- React Router 7, data routers and `createBrowserRouter`: https://reactrouter.com/start/data/routing
- TanStack Query v5, `useQuery`, `refetchInterval`, `placeholderData`: https://tanstack.com/query/v5/docs/framework/react/reference/useQuery
- TanStack Query, "Updates from mutation responses" (`setQueryData`, for the socket): https://tanstack.com/query/v5/docs/framework/react/guides/updates-from-mutation-responses
- Zustand v5 README and "Practice with no store actions": https://zustand.docs.pmnd.rs/
- TypeScript `noUncheckedIndexedAccess`: https://www.typescriptlang.org/tsconfig/#noUncheckedIndexedAccess
- Vite multi-page apps and `build.rollupOptions.input`: https://vite.dev/guide/build#multi-page-app
- GitHub Pages custom 404 page: https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-custom-404-page-for-your-github-pages-site
- Playwright `channel: "chrome"`: https://playwright.dev/docs/browsers#google-chrome--microsoft-edge
- axe-core for Playwright: https://playwright.dev/docs/accessibility-testing
