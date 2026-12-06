# Brief: partners (Wave 6, after `public-api`'s foundation PR)

Read `AGENTS.md` first. Tracker rows: workstream `partners` (F8.6.01 to 16, F9.6.01 to 07, P16.01 to 08).

## Goal
Let ecosystem projects apply to become partners, sponsor a vault or a competition with their own branding and prize pool, run a campaign, and see how it did, with Safecrack staying in control of money and safety.

## You own
- `workers/platform/src/partners/`, `workers/platform/src/routes/partners.ts` (plus one mount line), routes `/api/v1/partners/*`, `/api/v1/p/:slug` (public branded read) and admin routes under `/api/v1/admin/partners/*` (gated by `ADMIN_WALLETS` and the moderation roles).
- `app/src/features/partners/` (apply form, partner dashboard `/partners/:slug`, public co-branded page `/p/:slug`), one `jobs.ts` line (`partnersJob`: roll up campaign stats), your D1 migrations (`wt claim d1`), research notes and ADRs.
- Tooling script `scripts/partner-vault.mjs` (admin only, runs with the ops key outside agent sessions).

## Consumes
`public-api` (scopes and tiers on API keys: partner permissions are key scopes such as `partner:campaign:read`), `vault-modes` (pools and themes for sponsored vaults), `chain-v2` (`fund_pot`, `PotFunded` event carries the funder), `indexer`, `tournaments` (co-branded competitions, "wired when owners ship"), `communities` (announcement target), `notifications` (`notify()`), `moderation` (`safety` content check and `ADMIN_WALLETS`), `progression` (rewards are XP and badges sent as events with deterministic ids), `sharing-growth` (referral links and share cards), `embed-portal` (partner widget presets).

## UI (MANDATORY, applies to every screen below)
- Read `docs/design/UI-STANDARDS.md` (written by the `ui-system` session; until it merges use `app/src/tokens.css`, IBM Plex and existing components, and re-check before the PR).
- Build only from shared components in `app/src/components/ui`; add missing generic ones there, not in your feature folder. Brand words: vault, pot, call, ticket.
- Partner branding is a **theme layer on those components** (accent colour, logo, tagline through CSS variables), never a fork of them. Contrast is checked: if a partner accent fails contrast on the surface, the page uses the safe fallback and the dashboard warns.
- States: loading, empty, error, pending approval, suspended, flag off. Phone and desktop designed.
- Playwright screenshots at **1440 px and 400 px**, `channel: "chrome"` (**never `npx playwright install`**), saved to `docs/research/partners-screens/<screen>-1440.png` and `-400.png` for: apply form, pending state, dashboard (campaign list, analytics, announcements, reward config, API scopes), public `/p/:slug` page, and an admin approval view. Look at them and fix what you see before the PR.

## Research first
`docs/research/partner-sponsorship-models.md`: how prediction and gaming apps run sponsored pools, quests and co-branded events (Galxe, Layer3, Jupiter, Superteam style); what partners ask for; what can't go wrong with money. `docs/research/partner-abuse-and-impersonation.md`: fake partners, lookalike brands, logo abuse, wash campaigns. ADR: sponsorship money flow.

## Build
1. **Registration and approval (P16.01, F8.6.01 to 07):** `partners` (id, slug unique, name, kind: defi, nft, infra, wallet, token, dev_community, ecosystem_org; status pending, approved, suspended; owner wallet; brand JSON; links; created_at), `partner_members` (partner, wallet, role owner or editor). Apply form with Turnstile; text goes through the `safety` content check; slug rules block reserved words and names that match an existing brand or handle. Nothing is public until an admin approves; approval is logged. Partners can't pick any role other than their own.
2. **Money rule (F8.6.08, F8.6.11):** the Solana program owns money. A partner **never gives the Worker a key and the Worker never moves partner money**. A sponsored prize is the partner's own wallet calling `fund_pot` on their sponsored vault; the indexer's `PotFunded` event (funder, amount, signature) is the proof, and the dashboard shows it with an explorer link. Creating the sponsored vault or pool is an admin step (`scripts/partner-vault.mjs` using vault-modes' pool tooling on a canary first); the partner submits a request (`partner_campaigns` row: vault theme, start, length, funding plan) and admin approves. Devnet play-USDC only.
3. **Branding (F8.6.09, 10, F9.6.03):** `brand` is accent (6-digit hex), tagline up to 80 chars, description up to 600 chars, links (https), logo. Logo is a PNG or WebP up to 32 KB stored as a D1 blob and served from `/api/v1/p/:slug/logo` with `nosniff` and the magic bytes checked (no SVG, no external hotlinks, so a partner can't track visitors). Every piece of text is escaped in HTML and cards. Branded vault pages show "Sponsored by <partner>" and can't hide the Safecrack mark.
4. **Campaigns and analytics (F8.6.13, 14, F9.6.05):** `partner_campaigns`, `partner_campaign_daily` (campaign, day, views, embed views, link clicks, signups, tickets, unique players, pot added). Counts only, no per-player rows for partners. Hide any cell under 5 players. Rolled up by `partnersJob` at `tick % 10` from indexer tables and PostHog-free counters (link clicks come from a tiny `GET /p/:slug/go` redirect that increments an in-isolate counter flushed once a minute). Dashboard shows funnel, daily chart, pot added, tickets in the sponsored vault.
5. **Announcements (F8.6.12):** a partner writes up to 1 announcement a day (280 chars); content check, then **admin approval** before it appears on the vault page and goes through `notify()` to followers of that partner and players of that vault (an additive notification kind, ask `notifications` owner's contract file for the smallest change). Never sent to people who didn't follow.
6. **Rewards (F9.6.07):** configure XP and a badge for "played the sponsored vault" and "won it", sent to `progression` as events (`partner:<campaign>:<wallet>`) so they can't pay twice. No money or tokens from the Worker.
7. **Co-branded competitions and white-label (F8.6.15, F9.6.01, 02, 04):** a competition page `/p/:slug/c/:id` shows both brands and the standings (from `tournaments`/`leaderboards`, anonymous viewer, `getProfileCards`). "Configurable game experience" means choosing from vault-modes' existing themes and call sets, not new rules. No custom domains (they cost money); state that in the ADR.
8. **API permissions (P16.08, F9.6.06):** admin sets key scopes and the `partner` tier on a partner's `public-api` keys; the dashboard shows what is allowed. Scopes are checked by `public-api`'s middleware, not a second system.
9. **Flags:** `FEATURE_PARTNERS=off`, PostHog `partners`. Off means every `/partners` and `/p` route answers 404 and no partner branding renders. Gate with `=== "on"`.

## Budget and abuse
Writes: one row per apply, per campaign change, and one `partner_campaign_daily` upsert per campaign per minute at most. Cron: one line, at most 2 D1 calls per tick (counted in `jobs.ts`), the rest in pages with a cursor. Cap 20 partners per admin approval day, 3 campaigns open per partner, logo upload 1 per hour. Privacy: partner analytics and pages never show wallets, handles of hidden players or per-player pick data.

## Done when
- Tests: unapproved partner invisible everywhere; slug squatting and lookalike names refused; a partner can't edit another partner; logo with wrong magic bytes or over 32 KB refused; hostile brand text escaped; `PotFunded` from a wallet other than the partner's is not credited; analytics hide cells under 5 and never carry a wallet; announcement not delivered before approval; reward event twice is a no-op; suspended partner's pages and keys stop working; flag off gives 404; contrast fallback used for a bad accent.
- Playwright and screenshots as in UI. Admin approval e2e on staging with a test partner.
- Research notes, ADRs (sponsorship money flow, branding and logo rules, partner analytics privacy), CURRICULUM rows for partner economics and partner dashboards filled. Rows set to `review`.
