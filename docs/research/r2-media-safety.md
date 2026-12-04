# Image uploads: R2 and keeping them safe

Written 2026-12-04 by the discussions workstream. Used by [ADR 0016](../adr/0016-discussions-post-model-trending-images.md).

## The problem

Posts can carry up to 2 images. User-uploaded files are the classic way into stored XSS, tracking pixels, privacy leaks (EXIF location) and storage bills. R2 has a free tier (10 GB stored, 1M writes and 10M reads a month, no egress fee), but turning R2 on may ask for a payment method, which AGENTS.md rules out. So images are behind the flag `FEATURE_DISCUSSION_IMAGES`, and text posting never depends on them.

## Threats and answers

| Threat | Answer |
|---|---|
| Script in an SVG or HTML file with an image content-type | Never trust the client's type. Sniff magic bytes: WebP (`RIFF…WEBP`), PNG, JPEG only. SVG, GIF and everything else are refused. |
| Browser sniffs a served file as HTML | Serve with the sniffed type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition: inline`. |
| EXIF GPS in a phone photo | The app resizes to 1280 px and re-encodes to WebP in a canvas, which drops all metadata. The server can't strip it, so this is a promise of our own app, not of the API. Noted in the UI copy. |
| Huge files, bills | 600 KB per image, 10 uploads and 50 MB per wallet per day, and an 8 GB global stop (R2 free is 10 GB) from a `media_usage` counter. |
| Hot-linking and unmoderatable URLs | The bucket is private. Images are served by id through `/api/v1/media/:id`, which checks the row is live. A removed post's images stop serving at once. Images of public posts are cached for an hour at most (so a takedown reaches browsers soon); images of community posts, or not yet attached, are served only to people who may read them and are never stored by shared caches (`private, no-store`). |
| Orphans | An upload not attached to a post within 1 hour is deleted by a cron job every 10 minutes. Removed images are deleted after 14 days (so a moderator can still restore a post). |
| Someone attaches another person's upload | A post can only carry media owned by its author, not yet attached, and live. |
| R2 down or not enabled | Upload answers a clean 503 "Images are off for now". Text posts keep working (tested). A failed put refunds the daily limit. |
| CSAM and other illegal images | We have no scanning on the free tier. Images stay off by default; moderation's report flow and the flag are the control until Heris decides on a scanner. Listed in the PR. |

## What we don't do

- No link previews or unfurling. Fetching a URL on a user's behalf is a server-side request forgery risk and costs CPU. Links are shown as text with the host only, opened in a new tab with `rel="noopener noreferrer nofollow ugc"`.
- No image resizing on the server (Cloudflare Images isn't free).

## Sources (read 2026-12-04)

- R2 pricing and free tier: https://developers.cloudflare.com/r2/pricing/
- R2 Workers API (put, get, delete): https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
- OWASP file upload cheat sheet: https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html
- MDN, `X-Content-Type-Options`: https://developer.mozilla.org/docs/Web/HTTP/Headers/X-Content-Type-Options
- MDN, CSP `sandbox`: https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/sandbox
- Magic bytes (file signatures): https://en.wikipedia.org/wiki/List_of_file_signatures
