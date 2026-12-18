# Link previews: Open Graph, X cards and how Safecrack unfurls

Researched 2026-12-04 for the sharing-growth workstream. Code: `workers/platform/src/share/og.ts` and `targets.ts`, `packages/shared/src/share.ts`. Decision: [ADR 0007](../adr/0007-sharing-and-referrals.md).

## The problem

Someone pastes a Safecrack link into X, Telegram, Discord or iMessage. The app is a single-page React app, so the HTML is the same empty shell for every page. Crawlers don't run JavaScript, so without help every link previews as the same generic "Safecrack" card. A ticket link should preview as *that* ticket: the five calls, the vault number and the pot.

## How unfurling works

1. The platform (X, Discord, Telegram, Slack, WhatsApp) fetches the URL with its own crawler (for example `Twitterbot`, `Discordbot`, `TelegramBot`). It does not run scripts.
2. It reads `<meta>` tags in the `<head>`:
   - **Open Graph** (ogp.me): `og:title`, `og:description`, `og:image`, `og:url`, `og:type`, `og:site_name`, plus `og:image:width`, `og:image:height` and `og:image:alt`.
   - **X cards**: `twitter:card` = `summary_large_image` for the big image. X falls back to the `og:` tags for title, description and image when `twitter:*` ones are missing. Images about 2:1 work (1200×630 is the common size), under 5 MB, as PNG, JPEG, WebP or GIF.
3. It downloads `og:image`, usually once, and **caches the preview** for a while: hours to days depending on the platform. A changed page doesn't re-unfurl in a message that's already posted. Telegram's @WebpageBot and X's composer refresh on demand.
4. Crawlers follow redirects and dislike slow pages. A preview that takes seconds may silently fall back to text only.

## How Safecrack does it

- The Worker answers `/play/vault/*`, `/play/u/*`, `/play/t/*`, `/play/c/*` and `/play/r/*` itself (`run_worker_first`), fetches the app shell from static assets, and runs **HTMLRewriter** over it:
  - It removes the shell's own `<title>`, description, `og:*` and `twitter:*` tags.
  - Then it appends the page's tags to `<head>`. HTMLRewriter streams (it never holds the whole page) and escapes appended text by default. We build the tags ourselves, so `escapeAttr` escapes `& < > " '` in every value (tested with a hostile handle).
- `metaForPath` turns the path into a share target, for example `/play/vault/76?t=<ticket>` → ticket model. Anything unknown or malformed gets the default tags. Private profiles and hidden wallets fall back too, so a preview never shows more than the page itself would.
- `og:image` is `/og/<card id>.png?v=<hash>` on the **same origin as the request**, so staging links point to staging cards. Rendering and caching the card is covered in [workers-image-generation.md](workers-image-generation.md).
- Share links are always `/play/...` deep links. The same URL opens the right screen in the app, and the same `sharePath()` in `packages/shared/src/share.ts` builds it for both the app and the Worker.

## Share intents (posting without an API)

Posting through the X API has no free tier, so the app opens intent URLs and lets the player post:

| Channel | URL | Notes |
|---|---|---|
| X | `https://x.com/intent/tweet?text=…&url=…` | X adds the link after the text and unfurls it |
| Telegram | `https://t.me/share/url?url=…&text=…` | opens the chat picker |
| Discord | none | Discord has no share intent. We copy "text + newline + link" for pasting, and Discord unfurls the link |
| Phone | `navigator.share({title, text, url})` | Web Share API, shown only when the browser has it |
| Copy | `navigator.clipboard.writeText(url)` | always available |

Each tap sends `share_clicked {kind, channel}` to PostHog.

## Limits and gotchas

- Preview caches mean a fixed card for a given URL. That's why a ticket's card URL carries a content hash (`?v=`): a new pot or result gives a new image URL.
- Some crawlers ignore `og:image` over a few MB or when it's slow, so cards are kept at 33–50 KB.
- Cookies: `/play/r/<code>` sets a cookie, so that response is `private, no-store`. Other share pages are `public, max-age=60`.

## Alternatives considered

- **Server-render the whole app** (React SSR on the Worker). Too much CPU for 10 ms and a big change to the app. Only the head needs to change, and HTMLRewriter does that cheaply.
- **Separate share pages** (`/s/<id>` that redirect). This adds a hop, and the shared URL isn't the real app URL.
- **Prerender services** (prerender.io and similar) are paid.

## Sources (read 2026-12-04)

- The Open Graph protocol, https://ogp.me/
- Cloudflare HTMLRewriter, https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/ (streaming, `append` escapes text unless `{html: true}`)
- X web intent, https://developer.x.com/en/docs/x-for-websites/tweet-button/guides/web-intent
- X summary card with large image: https://developer.x.com/en/docs/x-for-websites/cards/overview/summary-card-with-large-image. On 2026-12-04 this page answered HTTP 402 to our fetcher, so the image rules above come from the card markup docs as published through 2025.
- Telegram share link, https://core.telegram.org/widgets/share
- Web Share API (MDN), https://developer.mozilla.org/en-US/docs/Web/API/Navigator/share
