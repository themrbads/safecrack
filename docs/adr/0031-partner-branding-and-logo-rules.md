# 0031. Partner branding and logo rules

- Status: accepted (2026-12-06)
- Decides: roadmap 8.6.09, 8.6.10, 9.6.03
- Research: [partner-abuse-and-impersonation.md](../research/partner-abuse-and-impersonation.md)

## Decision

- Brand = accent (6-digit hex), tagline (80), description (600), links (https only, 5 max), logo.
- Logo: PNG or WebP, at most 32 KB, magic bytes checked, stored as a D1 blob, one upload an hour per partner. Served from `/api/v1/p/:slug/logo` with a fixed content type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, `Cache-Control: public, max-age=300`. Only for approved partners. No SVG, no hotlinks.
- Accent contrast is computed with the WCAG formula against the light and dark surface tokens. Below 4.5:1 for text use or 3:1 for fills the page uses the safe fallback (the ink token) and the dashboard shows a warning.
- Partner text is plain text: no HTML anywhere, escaped on render, control characters stripped, content-checked.
- Slugs: 3 to 32 chars, lowercase letters, digits and dashes, reserved words refused, skeleton key unique and also checked against community slugs and handles.
- A branded page always shows the Safecrack mark and "Sponsored by <partner>"; the mark is not a partner field and the theme layer cannot hide it.
