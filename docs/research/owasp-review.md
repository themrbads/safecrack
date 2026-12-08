# OWASP review of the Safecrack API and app

Written 2026-12-07 by workstream security-compliance. Decision record: `docs/adr/0036-security-abuse-limits-legal.md`. Program side (Solana): `docs/security/program-audit.md`. Threat summary: `docs/security/threat-notes.md`.

## The problem

Before real people use the production Worker, we want one place that says: which web risks exist here, where the code stops each one, and which test proves it. OWASP is the shared checklist for that. This is a self-review by the authoring agents, not an independent test.

## What OWASP gives us

- **OWASP Top 10:2025**, the current edition (the previous one was 2021). It ranks categories of risk, not single bugs. Source: https://top10.owasp.org/2025 (read 2026-12-07).
- **OWASP ASVS 5.0.0** (Application Security Verification Standard, released May 2025). A numbered list of checks in chapters (encoding, validation, API, files, authentication, sessions, authorization, cryptography, configuration, data protection, logging and more), each tagged level 1, 2 or 3. **Level 1** is the baseline every app should reach and is what we aim at. Source: https://github.com/OWASP/ASVS (read 2026-12-07).

## Routes and surfaces in scope

| Surface | Where | Notes |
|---|---|---|
| Session cookie | `src/auth/session.ts` | `__Host-sc_session`, HttpOnly, Secure, SameSite=Lax, path `/`. D1 stores only the SHA-256 of the token |
| Sign-in (SIWS) | `src/routes/auth.ts`, `src/auth/siws.ts`, `nonce.ts` | Stateless HMAC nonce, wallet signature checked with Ed25519, domain and expiry checked |
| Game: prepare, relay, faucet | `src/routes/game.ts`, `src/lib/game/` | Cookie-free, CORS open on purpose. The wallet is the identity |
| Chat and discussion text, profile text | `src/routes/chat.ts`, `discussions.ts`, `profiles.ts` | User text, shown by the React app |
| Image upload | `POST /api/v1/media` (`src/discussions/media.ts`) | 600 KB cap; R2 is off, so small images in D1 |
| Webhooks in | `/api/v1/internal/helius`, `/internal/indexer/*` | Secret header and bearer token |
| Webhooks out, link previews | `sdk-webhooks`, `discussions` links | Not shipped yet; they must use `src/security/ssrf.ts` |
| Admin | `/api/v1/admin/*` (moderation, modes, leaderboard flags) | `ADMIN_WALLETS` and moderator rows |

## Top 10:2025 mapped to Safecrack

Result words: **verified** = the code already did it and a test proves it; **fixed** = this workstream changed code or config; **accepted** = a known gap written down with the reason. "Test" names a file in `workers/platform/test/security/` unless noted.

| # | Category | What it means here | Result | Where | Test |
|---|---|---|---|---|---|
| A01 | Broken Access Control (SSRF is now part of this) | A player reading or changing another player's data (IDOR), a non-admin hitting an admin route, a server fetching an internal URL for an attacker | **fixed**: matrix test walks the OpenAPI document; every route must have an explicit rule. Admin writes need a fresh sign-in and leave an audit row. SSRF helper for every user-supplied URL | `src/security/admin-guard.ts`, `src/security/ssrf.ts`; privacy through `getProfileCards` and the safety registry (existing) | `authz-matrix.test.ts`, `admin-fresh.test.ts`, `ssrf.test.ts` |
| A02 | Security Misconfiguration | Missing headers, open CORS, debug left on | **fixed**: HSTS, nosniff, Referrer-Policy, Permissions-Policy, COOP and a CSP on every response. CORS is open only on the cookie-free `/game/*` routes | `src/security/http.ts` | `headers.test.ts` |
| A03 | Software Supply Chain Failures | A vulnerable or hijacked dependency, a leaked token in CI | **fixed**: `security.yml` runs npm audit (high fails), cargo audit, cargo deny, OSV-Scanner and gitleaks weekly and on every PR; actions pinned by SHA; `permissions: contents: read`. **Open**: the first run found high advisories in `react-router` and `ws` (see PR notes) | `.github/workflows/security.yml`, `docs/security/waivers.md` | CI itself; `scripts/check-audit-waivers.test.mjs` |
| A04 | Cryptographic Failures | Weak randomness, secrets in code, keys in logs | **verified**: tokens are 256 random bits, only the hash is stored; nonces are HMAC; secrets only as Worker secrets; gitleaks has Solana key rules. **fixed**: rotation windows for `NONCE_SECRET` and `HELIUS_WEBHOOK_SECRET` | `src/security/rotation.ts`, `.gitleaks.toml`, `docs/security/secrets.md` | `secret-rotation.test.ts` |
| A05 | Injection | SQL injection, stored XSS, command injection | **verified**: every query is a bound parameter or Drizzle. **fixed**: a lint test fails if a file gains a `.prepare(` whose text is built at run time (174 existing sites are listed per file as a baseline: placeholder runs and fixed fragments, spot-checked, never request data) or if a `${}` holds request data. React escapes text; no `dangerouslySetInnerHTML` outside reviewed code. An XSS payload corpus runs through chat, posts and profiles | `src/**` | `sql-lint.test.ts`, `xss-corpus.test.ts` |
| A06 | Insecure Design | The rules themselves allow abuse (farming, spam, no limit) | **fixed**: abuse holds (never silent bans), faucet cap, referral rules, play limits, per-route rate limits, and a per-session cap of 120 writes a minute on every write route that has no limit of its own (`writeBackstop`, only while `FEATURE_ABUSE_RULES` is on). See `abuse-economics.md` | `src/security/abuse.ts`, `play-limits.ts` | `abuse-sim.test.ts`, `play-limits.test.ts`, `rate-limit-table.test.ts` |
| A07 | Authentication Failures | Stolen sessions, replayed sign-ins, brute force | **verified**: SIWS nonce is single-use and expires; session row deleted on logout; the cookie cannot be read by script. **fixed**: write requests with a browser cookie must be same-origin (CSRF check on top of SameSite=Lax); admin writes need a sign-in under 10 minutes old | `src/auth/`, `src/security/http.ts` | `auth.test.ts` (existing), `csrf-origin.test.ts`, `admin-fresh.test.ts` |
| A08 | Software or Data Integrity Failures | Trusting unsigned data: webhooks, client-sent transactions | **verified**: Helius webhook needs the secret header and the indexer re-reads the chain; the relay only co-signs a transaction that passes `checkRelayTx` (known program, known pool, exact instruction list). **fixed**: tamper tests on `checkRelayTx` (extra instruction, wrong program, fee payer drain, replayed signature) | `src/lib/game/tickets.ts` | `relay-tamper.test.ts` |
| A09 | Security Logging and Alerting Failures | No trail for admin actions, no signal on attacks | **fixed**: `admin_audit` rows (wallet, route, status, no body); CSP violations counted per day; abuse signals. **accepted**: no paging. Alerts come from `observability-reliability` | `src/security/admin-guard.ts`, `/api/v1/csp-report` | `admin-fresh.test.ts`, `headers.test.ts` |
| A10 | Mishandling of Exceptional Conditions | Errors that leak internals or leave money half-moved | **verified**: one error shape (`handleError`), 500s say "Internal error" and log the stack server-side; the faucet and relay refund their limits when the send fails; job steps are idempotent | `src/lib/errors.ts`, `src/lib/rate-limit.ts` | `limits.test.ts`, `game.test.ts` (existing) |

## ASVS 5.0 level 1 by chapter (what we checked)

| Chapter | Summary of what level 1 asks | Result |
|---|---|---|
| Encoding and sanitization | Output is encoded for where it lands | verified (React, JSON); XSS corpus |
| Validation and business logic | Server validates type, length, range; business limits hold | verified: zod on every body and query (`jsonBody`, `queryParams`); limits per route |
| Web frontend security | CSP, no inline script, safe cookies | fixed: CSP report-only then enforce; one inline script allowed by hash |
| API and web service | Content types checked, CSRF handled | fixed: same-origin check; JSON only |
| File handling | Size and type limits, no execution | verified: 600 KB, type sniffing in `media.ts`; no user file is ever served as HTML |
| Authentication, session management | Strong secrets, expiry, logout | verified (above). No passwords exist |
| Authorization | Deny by default, object-level checks | fixed: matrix test |
| Cryptography, secure communication | Proven algorithms, TLS | verified: Web Crypto, Ed25519, HSTS |
| Configuration | Secrets outside code, hardened headers | fixed: inventory + gitleaks + headers |
| Data protection | Minimum data, no sensitive data in URLs or logs | verified: no IPs stored (only a salted daily hash when abuse rules are on), no ID documents; see `legal-notes.md` |
| Logging and error handling | Errors don't leak, security events logged | fixed (A09, A10) |

## Limits and honest gaps

- The Worker cannot resolve DNS, so the SSRF helper blocks literal addresses and known internal names, not a public name that points to a private address. Cloudflare's network itself refuses Worker connections to private ranges, which covers that case. We rely on both.
- The cookie-free `/game/*` routes accept cross-origin calls by design (the old app calls them from another origin). They have no ambient credentials to abuse, but they cost money, so they are covered by rate limits and budgets instead of an origin check.
- A self-review catches what we thought to test. Before any real-money plan, a paid review is still needed.

## Alternatives considered

- **ZAP or other active scanners against staging.** Free, but heavy for this machine and noisy against a Worker; left as an optional manual run.
- **Cloudflare WAF managed rules.** Not on the free plan in full; the Worker-level checks above do the same job for our few routes.

## Sources (read 2026-12-07)

- OWASP Top 10:2025: https://top10.owasp.org/2025
- OWASP ASVS 5.0: https://github.com/OWASP/ASVS
- Cloudflare Workers security model (no DNS control, private ranges refused): https://developers.cloudflare.com/workers/
- Existing notes: `siws-sessions.md`, `turnstile-rate-limits.md`, `spam-and-bot-heuristics.md`
