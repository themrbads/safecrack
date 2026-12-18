# 0029. Vault widget delivery, frame policy and developer portal scope

- Status: accepted (2026-12-06)
- Decides: tracker rows F9.4.*, P15.*, F9.5.*, P14.08 (workstream `embed-portal`)
- Deciders: embed-portal workstream, under ADR 0001 (free tiers only), ADR 0002 (D1 read model, chain owns money) and ADR 0021 (public API)
- Research: [embeddable-widgets.md](../research/embeddable-widgets.md), [developer-portal-patterns.md](../research/developer-portal-patterns.md)

## Context
Sites should be able to show a live vault, and developers should be able to get a key and call the API. The free plan allows 100k Worker requests a day for everything, and nothing here may let one site use it up. Nothing here moves money.

## Decision 1: how the widget is delivered
- **An iframe started by a 2 KB loader** (`/embed.js`), not injected markup and not a web component. The loader builds `<iframe src=/embed/vault?…>`, `loading="lazy"`, `sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"` (no top-navigation, so the frame cannot move the host page), `referrerpolicy="no-referrer"`, and a `title`.
- The frame page is a **small vanilla TypeScript entry** (`app/src/features/embed/`, built to `app/dist/embed/widget.js` and `widget.css`), not the React app: React and the shared UI would add about 60 KB to a stranger's page. It reuses the design tokens (`tokens.css`) so it looks like Safecrack; it does not use `app/src/components/ui` for the same reason. The portal screens use the shared components. The frame page loads the script with `type="module"`: the bundler may put code the widget shares with the portal (the settings rules) in a small shared chunk, and a module script can import it where a classic script cannot.
- **Settings** are validated by one function (`parseEmbedConfig` in `packages/shared/src/embed.ts`) used by the loader's rules, the Worker and the builder: `vault`, `layout`, `theme`, `accent` (six hex digits), `brand` (24 characters, no control characters or angle brackets), `logo` (https, no credentials, 300 characters, only ever an `<img src>`), `lang`, `ref`. Anything else falls back to the default.
- **Resize** by `postMessage({type:"safecrack:embed", height})` sent to the validated `parent` origin; the loader accepts it only from our origin and the right window, and only for 60 to 1200 px. No message in 10 s: the loader swaps in a plain link, except on a page with an opaque origin (`file://`, sandboxed), which cannot receive the message: there the frame stays at its default height.
- **Data**: `GET /api/v1/embed/vault`, public, no cookie, `s-maxage=5`, built once per 5 s per isolate from D1 (`rounds`, `pools`), copied field by field into the payload (no wallet, no ticket row, no pool address). The crowd bar needs 5 tickets, so a small vault cannot reveal one player's calls. Polling: one request per 10 s while the widget is visible; paused after 10 minutes without interaction. Per IP 30 a minute and per site 900 a minute (per isolate, `localLimit`, so approximate: a burst can pass a little over the number when several isolates serve it; Durable Objects are not spent on this route).
- **No cookies, no storage**, in the frame, the loader or the Worker's responses. Buying happens on Safecrack in a new tab (`/play/?ref=embed&host=<hostname>`, or `/r/<code>` when the embedder passes a referral code).

## Decision 2: frame policy
- `/embed/vault` is the only page that sends `frame-ancestors *`, with `default-src 'none'`, `script-src 'self'`, `style-src 'self'`, `img-src https:`, `connect-src 'self'`, `base-uri 'none'`, `form-action 'none'`. No `X-Frame-Options` there.
- Every other response from the Worker (the app, the API, assets it serves) gets `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN` (`src/embed/frame.ts`, applied in `src/index.ts`), appended to any CSP already present because policies add up. Static files the assets engine serves without the Worker get the same rule from `app/public/_headers`. WebSocket upgrades are not wrapped.
- Reason: a site that can frame the app can overlay it (clickjacking) on the play and wallet-signing screens. Only the widget frame is built to be framed: no sign-in, no wallet connect, no state-changing action.
- Tested both ways: the widget frame is frameable and `/play/` is not.

## Decision 3: developer portal scope
- Screens under `/play/developers/*` (the app's router lives under `/play`): landing and 3-step quick start, keys, docs, SDK, guides, webhooks, usage, limits, sandbox, embed builder, examples, help.
- **No new auth and no new backend for keys:** it signs in with the wallet session and calls the `public-api` developer endpoints (`/api/v1/developer/*`). Webhook screens call the `sdk-webhooks` API; until that merges they show a "not live yet" state.
- **Docs are rendered from OpenAPI** by a small component, not Swagger UI or Redoc. "Try it" works for `sk_test_` keys only. A live key is never pasted into a web page.
- Keys are shown once, in the creation response; the page keeps the value only in memory until the person closes the dialog.
- **Flags:** Worker `FEATURE_EMBED` and `FEATURE_DEVELOPER_PORTAL` (default `off`, `=== "on"` only; off answers 404 for `/embed.js`, `/embed/*`, `/api/v1/embed/*` and `/play/developers*`); PostHog `embed_widget` and `developer_portal` hide the link and the screens in the app.
- No D1 migration.

## Consequences
- A widget on a very busy site can still use Worker requests (6 a minute per visible widget). The caps and the pause rule limit it; real traffic needs a partner arrangement. Noted in HUMAN-NEEDED.
- Fonts in the frame are a system stack with the IBM Plex names first, because loading Google Fonts from a stranger's page would send their visitors' IPs to Google through us.
- A hostile embedder can still send a visitor to Safecrack with a made-up `host` parameter. It only labels a visit (`ref=embed`); it never changes what anyone is paid.
