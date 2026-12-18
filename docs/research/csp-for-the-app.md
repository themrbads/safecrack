# Content Security Policy for the Safecrack app

Written 2026-12-07 by workstream security-compliance. Code: `workers/platform/src/security/http.ts`. Test: `workers/platform/test/security/headers.test.ts` plus a Playwright check that the main flows raise no violation.

## The problem

If an attacker ever gets a script into a page (a missed escape in chat text, a bad dependency), that script runs with the player's session and can ask the wallet to sign. A Content Security Policy (CSP) is a header that tells the browser which sources may run scripts, load styles, open connections and embed frames. It does not fix the bug; it limits what the bug can do.

## How it works

The server sends `Content-Security-Policy`. Each directive lists allowed sources: `'self'` (our own origin), a host, `'none'`, or a hash of one inline script. Anything else is blocked and the browser can send a report. **Report-only mode** (`Content-Security-Policy-Report-Only`) uses the same text but only reports, so we can watch for breakage before we block anything.

## What the app loads (checked in `app/index.html`, `app/play/index.html`, `app/src`)

| Need | Host | Why |
|---|---|---|
| Scripts, styles, images, manifest, service worker | `'self'` | Vite builds everything into our own assets |
| One inline script (sets the light or dark theme before first paint) | hash `sha256-I50p2ZkfjnO4t/VIm7MJly/cMpwkLNgaYxsxKmqbt1k=` | Avoids `'unsafe-inline'` for scripts. `headers.test.ts` re-computes the hash from `app/play/index.html` so an edit to the script fails the test |
| Inline styles | `'unsafe-inline'` in `style-src` only | React sets `style` attributes. Styles cannot run code in current browsers, so this is the accepted trade |
| Fonts | `fonts.googleapis.com` (CSS), `fonts.gstatic.com` (files) | IBM Plex, loaded in `index.html` |
| API and WebSockets | `'self'` and `wss:` | The Worker serves the app and the API from one origin. WebSocket rooms use `wss:` |
| Product analytics and flags | `us.i.posthog.com`, `us-assets.i.posthog.com` | `src/lib/analytics.ts`, loaded on demand, off when Do Not Track is set |
| Error capture | `*.ingest.sentry.io` | Optional, only when `SENTRY_DSN` is set (HUMAN-NEEDED H1) |
| Turnstile | script and frame `challenges.cloudflare.com` | Faucet check (flag `turnstile`) |
| Wallets | nothing | Wallet Standard wallets are browser extensions that inject themselves; nothing is fetched from a wallet host |
| Solana RPC from the browser | `*.helius-rpc.com`, `api.devnet.solana.com` | The app talks to our API, not RPC. These are allowed only because `@solana/web3.js` is a dependency and may open a connection; remove them once the report counts show zero hits |
| Images | `'self'`, `data:`, `blob:` | Avatars are preset ids drawn locally; profile and post images come from our own `/api/v1/media` |

Not allowed at all: `object-src 'none'`, `frame-ancestors` other than `'self'` (no other site may embed the app in a page; the embed workstream will add its own policy for its own route), `base-uri 'self'`, `form-action 'self'`.

## The policy (report-only first)

```
default-src 'self';
script-src 'self' 'sha256-I50p2ZkfjnO4t/VIm7MJly/cMpwkLNgaYxsxKmqbt1k=' https://challenges.cloudflare.com;
style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
font-src 'self' https://fonts.gstatic.com;
img-src 'self' data: blob:;
connect-src 'self' wss: https://us.i.posthog.com https://us-assets.i.posthog.com https://*.ingest.sentry.io https://*.helius-rpc.com https://api.devnet.solana.com;
frame-src https://challenges.cloudflare.com;
worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self';
report-uri /api/v1/csp-report
```

(The code in `http.ts` is the source of truth; this block is the same text for reading.) API answers use `default-src 'none'; frame-ancestors 'none'`.

Other headers sent with it: `Strict-Transport-Security` (1 year, includeSubDomains), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera, microphone, geolocation, payment, usb off), `Cross-Origin-Opener-Policy: same-origin-allow-popups` (wallet and sign-in popups need `window.opener`, so plain `same-origin` would break them).

## Reports

`POST /api/v1/csp-report` accepts the browser's report, keeps **only a count per day and violated directive** in `csp_counts`, and stores no URL, no sample and no IP, because a report can carry text from the page. It is rate limited (20 a minute per network in one isolate, and 2,000 a day for everyone) and always answers 204, so a broken page can never turn it into a cost. Reading the counts: `SELECT * FROM csp_counts ORDER BY day DESC`.

## Enforce plan

1. Staging runs report-only with `FEATURE_CSP_ENFORCE` off. Browse the main flows (play, tickets, chat, discussions, profile, settings, faucet) on phone and desktop.
2. **7 clean days** (no rows in `csp_counts` except known browser-extension noise, which the report can't tell apart; judge by directive and count) → set `FEATURE_CSP_ENFORCE=on` on staging, then production. The same text then ships as `Content-Security-Policy`.
3. Rollback is the var: set it to anything but `on` and the header goes back to report-only on the next deploy.
4. Each new feature that loads a new host must edit `http.ts` and `headers.test.ts` in the same PR. The Playwright check fails on any violation in the main flows.

## Limits

- `'unsafe-inline'` for styles means a CSS-injection bug could still restyle the page (hide a button, imitate a prompt). Moving to nonces is possible later but needs the build to stamp them.
- `wss:` lets any WebSocket host through for `connect-src`. Tightening it to our own host needs the Worker to write the host into the header per request; planned as a follow-up.
- A browser extension that injects script can trigger reports; counts are a signal, not proof.

## Alternatives

- **`<meta http-equiv>` CSP in the HTML**: cannot do report-only or `frame-ancestors`, so rejected.
- **`app/public/_headers`**: only works on Cloudflare Pages / Netlify style hosting; the app is served by the Worker's static assets, so the Worker adds headers itself.  The landing page is served by the same Worker, so it gets the same headers; no `_headers` file is needed.
- **Trusted Types**: stronger against DOM XSS, but the build and libraries need work; later.

## Sources (read 2026-12-07)

- MDN, Content Security Policy: https://developer.mozilla.org/en-US/docs/Web/HTTP/CSP
- OWASP Cheat Sheet Series, Content Security Policy
- Cloudflare Turnstile client-side docs (script and frame host): https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/
