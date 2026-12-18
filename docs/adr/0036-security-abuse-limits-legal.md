# ADR 0036: Security, abuse holds, play limits and legal acceptance

Status: accepted, 2026-12-07 (workstream security-compliance). Research: `docs/research/owasp-review.md`, `csp-for-the-app.md`, `abuse-economics.md`, `legal-notes.md` (draft), `program-audit-method.md`. Code: `workers/platform/src/security/`. Migration `0039` (one file for all tables below). Everything here is **off unless its Worker var is exactly `"on"`** and fails closed.

| Var | Controls | Default |
|---|---|---|
| `FEATURE_ABUSE_RULES` | A: abuse signals, holds, faucet caps | off |
| `FEATURE_PLAY_LIMITS` | B: limits, reminders, cool-off | off |
| `FEATURE_AGE_GATE` | C: 18+ gate and legal acceptance | off |
| `FEATURE_CSP_ENFORCE` | D: enforce the CSP (off = report-only) | off |
| `FEATURE_ADMIN_FRESH_SIGNIN` | E: fresh sign-in and audit for admin writes | off |

The legal pages themselves are static and always reachable once a human has read them.

## A. Abuse holds

**Decision.** Abuse rules **hold** rewards and **never ban silently**. Each fact is an `abuse_signals` row (wallet, signal, weight, day, daily-salted network hash). `riskOf(wallet)` sums the weights from the last 7 days; 10 or more is a hold. A held reward is a row in `abuse_holds` (`held` → `released` or `clawback`), released by timer or by an admin (`GET /api/v1/admin/abuse/holds`, `POST /api/v1/admin/abuse/holds/{id}`, `GET /api/v1/admin/abuse/risk/{wallet}`).

- **Network hash:** `HMAC(IP_HASH_SECRET, utcDay + ip)`. It changes every day, so it counts a network inside one day and cannot link days. The IP is never stored.
- **Faucet** (on top of Turnstile and the existing per-wallet and per-network limits): a global cap of 2,000 sends a day, at most 10 different wallets per network hash per day, and the wallet's risk score. A brand-new wallet (our own first-seen time, no extra RPC call) weighs 1.
- **Referrals** (rules in `judgeReferral`, owned by `sharing-growth` when it lands): the reward counts only after the new player has played on **3 different days**, then waits **24 h**; at most 3 rewards a day per network hash and 5 per referrer per device cluster; rings and self-referral are denied; held rewards carry a clawback flag.
- **XP and achievements:** dedupe on `signature:ixIndex:type` (ADR 0009); no new rule.
- **Wash tails and rings:** reuse the ADR 0011 detectors; this ADR does not change them.

**Why.** Shared mobile networks make "same network" a weak proof of one person. A delay costs an honest player little; a ban costs a lot and is hard to undo. **Rejected:** device fingerprinting (collects more than we want), proof-of-personhood (third-party sign-up), captcha everywhere.

**Consequence.** The abuse signals table is not a blacklist. Privacy copy states: no IPs stored; daily salted hashes only. The earlier leaderboard bucket (ADR 0011: a salted hash of the network prefix, kept up to 14 days while `FEATURE_LEADERBOARDS` is on) is the one longer-lived network value, and the privacy page lists it.

## B. Play limits and their enforcement boundary

**Decision.** A player may set, per wallet: a **daily ticket limit**, a **session reminder** of 30, 60 or 90 minutes, and a **cool-off** of 24 hours, 7 days or 30 days.

- **Lowering** a limit applies at once. **Raising or removing** it waits 24 hours (stored as `pending` with `pending_at`). A cool-off **can never be ended early**, only extended; there is no route that shortens it.
- **Enforced on the server**, by owner address, in `POST /game/prepare`, `POST /game/relay` and `POST /game/faucet`. A refusal is `403` with `details: { reason: "cool_off" | "daily_limit", until }`. Tickets are counted per wallet per UTC day in `play_counters`, only for wallets that set a daily limit.
- The reminder is shown by the app; the server stores the choice.
- **Copy rules:** no streak pressure and no guilt (`streak-mechanics-ethics.md`); the "ends on" time comes from the server clock.
- **PostHog events carry no wallet.**

**The boundary, stated plainly.** The program is permissionless: anyone with a wallet can send an `enter` transaction directly, without our app, API or relay. **We cannot block that without a program change** (and a program change that reads a per-wallet lock would cost every player extra accounts and compute). So play limits control the app, the relay and the faucet; they do not make play impossible. The UI says so. Another wallet also gets around a limit. They are a self-control tool the player chose, not a guarantee.

**Why server-side.** A limit that lives only in the browser is erased by clearing site data, which defeats the point of a cool-off.

## C. Legal acceptance and the age gate

**Decision.**
- The Terms, Privacy Policy, Cookie note and Responsible Play page are versioned files in `app/src/features/legal/content/`. The version is `LEGAL_VERSION` in `packages/shared/src/security.ts`.
- First visit to `/play` shows a modal **before wallet connect**: "I am 18 or older and I have read the Terms and Privacy Policy", with the exact notice text in `AGE_GATE_COPY`. Answering no shows a friendly exit screen and a local flag. This is self-declaration; the copy says so. **No KYC, no ID documents, no age stored.**
- After sign-in the app calls `POST /api/v1/legal/accept`; the Worker stores `legal_acceptances(wallet, version, accepted_at)`, like `safety_acceptances` for the guidelines. A new `LEGAL_VERSION` asks again.
- `GET /api/v1/security/config` tells the app which switches are on.
- Texts are a **draft** (`legal-notes.md`). **They cannot ship to production until Heris or Isaac has read them** (HUMAN-NEEDED). Until then production keeps `FEATURE_AGE_GATE` off.

**Why.** Cheapest honest control: it shows the rule, records agreement, collects nothing extra. **Rejected:** ID checks (cost, data), country blocking (needs more data).

## D. Headers and CSP

**Decision.** Every API answer gets HSTS, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, COOP and `default-src 'none'`. App HTML gets the CSP of `csp-for-the-app.md` as **`Content-Security-Policy-Report-Only`** with `report-uri /api/v1/csp-report`. That endpoint only **counts** violations per day and directive (`csp_counts`), stores no URL, and is rate limited. After **7 clean days** on staging, `FEATURE_CSP_ENFORCE=on` sends the same text as `Content-Security-Policy`. Rollback is turning the var off. **Rejected:** meta-tag CSP (no report-only, no `frame-ancestors`).

## E. Admin actions

**Decision.** Writes under `/api/v1/admin/*` need a session created by a SIWS signature **under 10 minutes ago**; an older session answers 401 "sign in again". After a successful write the Worker adds an `admin_audit` row (wallet, method, route, status; **never the body**). Reads are unchanged. The guard is mounted once on `/api/v1/admin/*`, so later admin routes are covered without edits. There is no admin password or key. The platform Worker holds no `OPS_KEY` (checked).

## F. SSRF allowlist helper

**Decision.** Every server-side fetch of a URL a user or partner supplied (link previews, outgoing webhooks from `sdk-webhooks`) goes through `src/security/ssrf.ts`: https and port 443 only, no credentials, no loopback, private, link-local or metadata addresses or internal names, redirects followed by hand (max 3) with the same checks, timeout, response size cap. **Limit:** Workers can't resolve DNS; a public name pointing at a private address is stopped by Cloudflare's network, not by us.

## Also decided here

- **Secrets:** `NONCE_SECRET` and `HELIUS_WEBHOOK_SECRET` accept `*_PREVIOUS` for 24 hours during rotation. Inventory: `docs/security/secrets.md`; `scripts/check-secrets.mjs` compares names.
- **Scans:** `.github/workflows/security.yml` (npm audit, cargo audit, cargo deny, OSV-Scanner, gitleaks) on every PR and weekly. High findings fail; a waiver needs a dated line in `docs/security/waivers.md`. All free, no sign-up.
- **Program:** self-audit and invariant tests (`docs/security/program-audit.md`); not an independent audit.

## Consequences

- Admins review held rewards through `GET/POST /admin/abuse/holds` and `GET /admin/abuse/risk/:wallet` (flag-gated, `ADMIN_WALLETS`).
- `writeBackstop` adds a per-isolate cap of 120 writes a minute per session on write routes, so no write route is unlimited (`rate-limit-table.test.ts` lists each route's limit).
- The SQL lint is a ratchet: it records the dynamic `.prepare()` sites that exist today and fails when a file gains one.
- Five new flags, seven new tables, no change to the program or to any existing table.
- All limits are free-tier safe: one D1 read per guarded request when the flag is on; D1 writes only for wallets that set a limit, and for abuse signals on faucet claims.
- Open for a human: legal review, Dependabot switch, `IP_HASH_SECRET` (HUMAN-NEEDED H-SEC).
