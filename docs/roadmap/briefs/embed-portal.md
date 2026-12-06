# Brief: embed-portal (Wave 6, after `public-api`'s foundation PR; webhook screen after `sdk-webhooks`' API)

Read `AGENTS.md` first. Tracker rows: workstream `embed-portal` (F9.4.01 to 10, F9.5.01 to 11, P14.08, P15.01 to 08).

## Goal
Two things. An **embeddable vault widget** any website can add with one script tag or an iframe, and a **developer portal** where a developer signs in, gets a key, reads the docs, sets webhooks, tries the sandbox, and sees usage.

## You own
- `workers/platform/src/embed/` (widget data, loader script, frame headers), routes `/embed/*`, `/embed.js` and `/api/v1/embed/*` (plus one mount line, one worker file `routes/embed.ts`).
- `app/src/features/developers/` (portal screens, routes under `/developers`) and `app/src/features/embed/` (the widget app, a separate small entry built to `app/dist/embed/`), its tests, research notes, ADRs. D1 only if needed (`wt claim d1`); try not to need any.

## Consumes
`public-api` (key and usage endpoints `/api/v1/developer/*`, OpenAPI at `/api/v1/public/openapi.json`, sandbox keys), `sdk-webhooks` (webhook endpoint API, SDK package, `verifyWebhook` docs), `realtime` (vault state), `insights` (crowd), `tournaments` (info card, "wired when owners ship"), `sharing-growth` (`/r/:code` referral links for deep links), `app-foundation` (router, tokens, flags), `ui-system` (shared components).

## UI (MANDATORY, applies to every screen below)
- Read `docs/design/UI-STANDARDS.md` (being written by the `ui-system` session; if it isn't merged yet, use `app/src/tokens.css`, IBM Plex and the existing components, and re-check when it lands before opening the PR).
- Build only from the shared components in `app/src/components/ui`. Need something missing? Add it there, generic, with a short usage note, not inside your feature folder. No one-off buttons, cards, tables or inputs.
- Brand words: vault, pot, call, ticket. Phone width (~400 px) and desktop both designed, not just shrunk.
- States for every screen: loading, empty, error, rate-limited, offline, flag off. Keyboard and screen reader labels; focus rings; contrast.
- Playwright screenshots at **1440 px and 400 px** of every screen and state worth reviewing, using `channel: "chrome"` (`/usr/bin/google-chrome-stable`; **never `npx playwright install`**). Save under `docs/research/embed-portal-screens/<screen>-1440.png` and `-400.png`, optimised, and look at them yourself before the PR; fix what you see.
- The widget is a UI too: screenshot it at its own sizes (a 320 px wide embed and a 480 px wide embed), light and dark, inside a plain demo page on a foreign-looking host.

## Research first
`docs/research/embeddable-widgets.md`: iframe versus script injection versus web component with shadow DOM, `postMessage` resizing, clickjacking and `frame-ancestors`, CSP of the host page, third-party cookie blocking (the widget must work with **no cookies and no storage**), loader size, accessibility inside iframes. Also `docs/research/developer-portal-patterns.md` (Stripe, Helius and Neon docs and dashboards: what a first-time developer needs in 5 minutes), and how to render OpenAPI without a heavy library.

## Build
1. **Widget (F9.4, P15):** the Worker serves `/embed/vault` (the iframe page) and `/embed.js` (under 3 KB gzipped, no dependencies) that turns `<div data-safecrack="vault" data-theme="dark" data-accent="#e0b04a">` into an iframe with `loading="lazy"`, resizes it from a `postMessage` whose origin is checked on both sides, and falls back to a plain link if the script fails. Content: mini vault (state, five calls, pot, tickets), live countdown run on the client from the lock time (one fetch every 10 s, not a socket, so a widget on a busy site can't use up the DO budget), crowd split bar, tournament card when one is running, "Play on Safecrack" deep link with `?ref=embed&host=<hostname>` plus an optional referral code. Config by attributes or query: `vault` (id or `current`), `layout` compact or full, `theme` light, dark or auto, `accent` (validated 6-digit hex), `brand` (text up to 24 chars), `logo` (https URL, loaded as an `img` only), `lang`. Escape and validate everything; unknown values fall back to defaults. Pot and crowd numbers come from `GET /api/v1/embed/vault` (cached `s-maxage=5`, no key, IP-limited), which uses the same serializers as the public API (no wallets at all).
2. **Frame rules:** only `/embed/*` may be framed (`Content-Security-Policy: frame-ancestors *` there, and the rest of the site keeps `frame-ancestors 'self'`; test both). No cookies set, no sign-in inside the frame, no wallet connect: buying happens on Safecrack in a new tab. Rate-limit the data route per IP and per `Origin`.
3. **Portal (F9.5, P14.08):** routes `/developers` (landing and a 3-step quick start), `/developers/keys` (register, create, rotate, revoke, last used, shown once), `/developers/docs` (API reference rendered from OpenAPI with your own small component, try-it for sandbox keys), `/developers/sdk` (install lines using the GitHub tarball until npm is live, method list), `/developers/guides` (three: read a vault, verify a settlement, receive webhooks, with copy buttons), `/developers/webhooks` (endpoints, event picker, secret reveal, test ping, delivery log, replay), `/developers/usage` (calls per day, errors, throttled, per key, simple chart), `/developers/limits` (tiers and headers), `/developers/sandbox` (try calls with a `sk_test_` key, no real data), `/developers/embed` (widget builder with a live preview and a copy button for the snippet), `/developers/examples` (links to two example apps under `examples/` in the repo: a Node script and a static page), `/developers/help` (troubleshooting table: 401, 403, 429, bad signature, widget blank, CORS). Registration reuses the wallet session plus the `public-api` developer endpoint.
4. **Examples:** `examples/node-vault-watcher` and `examples/static-embed`, each runnable with one command, no dependencies beyond the SDK.
5. **Flags:** `FEATURE_DEVELOPER_PORTAL=off` and `FEATURE_EMBED=off`, PostHog `developer_portal` and `embed_widget`. Off means the routes answer 404 and the app hides the "Developers" link. Gate with `=== "on"`.

## Budget and abuse
The portal reads usage from `api_usage_daily` (one indexed query per page view, cached 60 s per developer). The widget costs one cached read per viewer every 10 s; cap viewers per IP. The widget must not call anything with a key. Never show a full key after creation. The docs page is static after first load (OpenAPI fetched once, cached with ETag).

## Done when
- Tests: loader ignores a wrong-origin message; hostile `accent`, `brand`, `logo` (`javascript:`, data URI, huge) and `vault` values are escaped or rejected; `/embed/vault` is frameable and `/play` is not; widget works with cookies and storage blocked; no wallet or hidden-player data in the widget payload; key is shown once; flag off gives 404; keys, usage and webhook screens handle API 429 and 500.
- Playwright (`channel: "chrome"`): register, create and revoke a key, send a webhook test ping, sandbox call, build and copy an embed snippet, at 1440 and 400 px, flags off hides the link. Widget e2e on a foreign-origin demo page served from a second local port.
- Screenshots saved and reviewed (see UI). Shared components used, any new one added to `app/src/components/ui`.
- Research notes as above. ADRs: widget delivery method, frame policy, portal scope. CURRICULUM rows for embeddable widgets, developer portal and API documentation filled. Rows set to `review`.
