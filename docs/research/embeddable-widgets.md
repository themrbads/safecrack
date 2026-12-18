# Embeddable widgets: how a vault goes on someone else's page

Written by `embed-portal`, 2026-12-06. Decision: [ADR 0029](../adr/0029-embed-widget-frame-policy-portal-scope.md).

## The problem
A blog, a Discord-style site or a Solana tool should be able to show a live Safecrack vault with one snippet. The page that holds it is not ours, may have a strict CSP, may run an ad blocker, and its visitors may block third-party cookies. We must not be able to hurt the host page, and nobody may use us to trick visitors (clickjacking).

## The three ways to do it
| | iframe | script injects into the page | web component with shadow DOM |
|---|---|---|---|
| Isolation from the host | Strong: own origin, own CSS, own JS | None: our code runs with the host's powers | CSS isolated, JS is not |
| Host page CSP | Host needs `frame-src` for our origin | Host needs `script-src` and `connect-src` | Same as script |
| Styling clashes | None | Possible | Mostly none |
| Size on the host | Loader only (~2 KB) | Whole widget on the host's page | Whole widget on the host's page |
| Who can break whom | We cannot touch the host | We could read the host's DOM and cookies, so hosts are right to distrust it | Same |
| Auto height | Needs `postMessage` | Free | Free |

Choice: **iframe, started by a tiny loader script.** It is the only option where a visitor and a host owner can both see that we cannot read their page. The cost is the height problem, solved with a checked `postMessage`.

## Rules that matter (what the docs say)
- **frame-ancestors decides who may embed a page.** It is an HTTP header only (a `<meta>` tag is ignored) and does not fall back to `default-src`; without it anything can embed the page. Every ancestor in a nested chain must be allowed. [MDN frame-ancestors, read 2026-12-06]
- **postMessage:** check `event.origin` and `event.source` on receive, verify the message's shape, and always give an exact `targetOrigin`, never `"*"`. A target that does not match the receiver's real origin means the message is simply not delivered. [MDN postMessage, 2026-12-06]
- **iframe attributes:** `loading="lazy"` waits until the frame is near the viewport (and only works with JavaScript on). `sandbox` without `allow-popups` silently kills `target=_blank` links; without `allow-popups-to-escape-sandbox` the opened tab inherits the sandbox. Mixing `allow-scripts` with `allow-same-origin` is discouraged only when the framed page is the *same origin* as the host; ours is not, and we want the same-origin `fetch` to our own API to work. A `title` on the iframe is what screen readers announce. [MDN iframe, 2026-12-06]
- **Third-party cookies:** Firefox (Total Cookie Protection) and Safari (ITP) partition or block them by default; Chrome keeps them but blocks in Incognito. Partitioned state (CHIPS) is per top-level site. [MDN third-party cookies, 2026-12-06] So the widget uses **no cookies and no storage at all**: it never reads or writes them, and the Worker sets no `Set-Cookie` on any embed response (tested).

## Our design
1. **`/embed.js` (loader, ES5, no dependencies, 2 KB gzipped).** Finds `<div data-safecrack="vault">`, builds the iframe URL with `encodeURIComponent`, adds `host` and `parent` (the host page's hostname and origin), sets `sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"` and `referrerpolicy="no-referrer"`, and lazy-loads it. No top-navigation permission, so the frame can never move the host page. Listens for height messages and accepts one only if `origin` is ours, `source` is that frame's window, and the height is a number from 60 to 1200. If no valid message arrives in 10 s (ad blocker, CSP, outage) it swaps in a plain "Play on Safecrack" link. The exception is a host page with no usable origin (opened from `file://`, or itself sandboxed without `allow-same-origin`): the frame has no origin to post its height to, so it would never send a message. There the loader sends no `parent`, never swaps to the link, and the widget keeps its default height (260 px compact, 420 px full). The snippet also puts that link inside the div, which is what shows if the script never loads.
2. **`/embed/vault` (frame page).** The Worker validates every setting (`parseEmbedConfig`, shared with the portal's builder and the loader), writes them into a JSON block (`<` escaped), and answers with its own CSP: `default-src 'none'; script-src 'self'; style-src 'self'; img-src https:; connect-src 'self'; frame-ancestors *`. Accent colour is set from script through the style object (allowed under that CSP), the brand name goes in with `textContent`, the logo only as an `<img src>`; so a hostile value has nowhere to run.
3. **The frame posts its height to `parent`**, the validated origin the loader gave it. If a hostile link lies about `parent`, the browser drops the message; nothing leaks because the message is only a number.
4. **Data:** `GET /api/v1/embed/vault`, no key, no cookie, `s-maxage=5`, aggregates only. One answer is built per 5 s per isolate whatever the number of viewers. The widget asks every 10 s, only while it is on screen and the tab is visible, and stops after 10 minutes without interaction ("Paused, tap to resume").
5. **Countdown on the client** from `lockTs` and the server's `now` (so the visitor's clock being wrong does not matter), one fetch per 10 s, no socket. A socket per viewer would burn the Durable Object budget on one busy site.
6. **Accessibility inside an iframe:** the iframe has a `title`; inside, the countdown is a `<time>` with `aria-live="off"` and a separate polite status line for state changes (open, locked, settled) so a screen reader is not told every second; colour is never the only signal (YES filled, NO outlined, as in the app); focus rings come from the app tokens; the whole card is reachable by keyboard and the one link opens a new tab.

## Free-limit numbers
- Workers Free: 100,000 requests a day for the whole app. A widget visitor costs 6 requests a minute while the widget is visible. One viewer for an hour is 360 requests; the cap per IP (30 a minute) and per site (900 a minute) bound the damage, and the widget's pause rule limits idle tabs. If a site brings real traffic, the answer is a partner arrangement, not more free quota (HUMAN-NEEDED note below).
- D1: a cache miss reads 4 rows (the pool, three rounds), at most once per 5 s per isolate. 17,280 misses a day per isolate at the absolute worst, about 70,000 rows, well under 1% of 5M.
- Static files (`/embed/widget.js`, `.css`, the loader's `Cache-Control`) are not billed as Worker requests when served by the assets engine; `/embed.js` runs the Worker (1 request per page view, cached for an hour by browsers and the CDN).

## Not done / later
- Tournament card: the tournaments workstream has not merged. `src/embed/tournament.ts` is the seam; the widget already draws the card when the payload has one.
- Web component wrapper: skipped on purpose (it would put our code on the host page).
- Fonts: the widget uses the IBM Plex names with a system fallback and no web-font download, so the host's visitors do not call Google Fonts through us.

## Sources
- MDN, CSP frame-ancestors, Window.postMessage, `<iframe>`, Third-party cookies. Read 2026-12-06.
- Cloudflare Workers docs, static assets (`run_worker_first`, `_headers` applies to static files only, not to Worker responses). Read 2026-12-06.
