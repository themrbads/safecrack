# Partner abuse and impersonation

Written 2026-12-06 by workstream partners. Code: `partners/slug.ts`, `partners/logo.ts`, `partners/store.ts`. Decisions: ADR 0031 (branding and logo rules).

## The problem

A partner page is a page with a brand on it, shown to players with the Safecrack mark next to it. That is worth abusing: a fake "Jupiter" asking players to connect a wallet, a lookalike of an existing community, a logo that tracks visitors or carries a script, a wash campaign that fakes numbers to sell sponsorships.

## Threats and answers

| Threat | Answer |
| --- | --- |
| Fake partner or squatted name | Nothing is public until an admin approves; approval is logged with who and when. Cap 20 approvals a day. |
| Lookalike slug (`s0l`, `jup1ter`) | Reserved words plus a skeleton key (lowercase, confusable characters folded: 0 to o, 1 to l, 5 to s, rn to m, vv to w, separators dropped) stored unique, also checked against community slugs and claimed handles. |
| Hostile text in name, tagline, description | zod length caps, control characters stripped, text goes through `checkContent` (kind `community`), every render is escaped by React; no HTML anywhere. |
| Logo that tracks or runs code | PNG or WebP only, at most 32 KB, magic bytes checked, stored in D1 and served from our origin with `nosniff`, a fixed content type and `Content-Security-Policy: sandbox`. No SVG (scripts), no hotlinks (tracking pixels). OWASP says a signature check alone is not enough, which is why the bytes are never interpreted, only served with a fixed type. |
| Logo covering the Safecrack mark | The Safecrack mark is rendered by the page shell outside the partner theme and is not a partner field. |
| Bad accent colour (unreadable) | WCAG contrast ratio (L1+0.05)/(L2+0.05) against the surfaces: 4.5:1 for text, 3:1 for non-text. If it fails the page uses the safe fallback accent and the dashboard says so. |
| Editing someone else's partner | Every write checks `partner_members` for the caller; roles are `owner` or `editor`; only the owner adds members, and only as editors. |
| Wash campaign (fake funding) | Funding counts only from `PotFunded` events whose funder is a partner member wallet and whose pool is the campaign's pool. Counts under 5 players are hidden so numbers can't be probed per player. |
| Announcement spam | 1 a day, 280 chars, content check, admin approval before anything shows or sends, only followers get a notification. |
| Suspended partner keeps working | Every public read, key scope grant and announcement send checks `status = approved`; suspension stops them at once. |

## Sources

- [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) (accessed 2026-12-06): validate type and signature, don't trust the content type, serve with a fixed type and `nosniff`.
- [WCAG 2.2](https://www.w3.org/TR/WCAG22/): contrast ratio formula, SC 1.4.3 (4.5:1 text) and 1.4.11 (3:1 non-text).
- communities ADR 0018 (the same skeleton idea for slugs).
