# Threat notes

2026-12-07, workstream security-compliance. Short on purpose: what could go wrong, what we did, what we accept. Longer reasoning: `docs/research/owasp-review.md`, `abuse-economics.md`, `docs/security/program-audit.md`, ADR 0036.

| Threat | What an attacker tries | Fix in place | Accepted risk |
|---|---|---|---|
| **Sybil, faucet farming** | Many wallets, each claiming play-USDC | Turnstile, per-wallet cooldown, per-network hourly cap, **global daily send cap**, **distinct wallets per network per day**, risk score that holds (never bans) | Several phones or data plans beat network caps. Prize is play money |
| **Referral farming** | Fake "new players" for rewards | Reward after 3 different play days, 24 h hold, caps per network and cluster, ring and self-referral denied, clawback flag | A patient attacker playing on 3 days with real-looking behaviour earns a small reward |
| **Reward and XP farming** | Replaying events | Deterministic event ids (`signature:ixIndex:type`), consumers safe to run twice | None known |
| **Relay abuse** | Using our fee payer for other programs, draining SOL | `checkRelayTx` allows only the known program, pools and instruction list; signatures checked before quota; per-wallet and per-network limits; daily budget | A player can burn their own allowance of tickets on junk picks; each costs them 5 play-USDC |
| **Cross-site writes (CSRF)** | A site makes the browser send a write with the player's cookie | SameSite=Lax cookie **plus** same-origin check (`Sec-Fetch-Site`, `Origin`) on every cookie write | A non-browser client can omit both headers, but then it has no cookie to abuse |
| **Stored or reflected XSS** | Script in chat, posts or profile text | React escapes by default; no raw HTML injection; payload corpus test; CSP (report-only, then enforced) limits damage | Style injection (`'unsafe-inline'` styles) |
| **SSRF** | Making the Worker fetch an internal address (link previews, outgoing webhooks) | One helper (`src/security/ssrf.ts`): https only, port 443, no credentials, private, loopback, link-local and metadata ranges blocked, redirects followed by hand with the same checks, timeout and size cap | A public name that resolves to a private address is stopped by Cloudflare's network, not by us |
| **SQL injection** | Breaking out of a query | Bound parameters and Drizzle everywhere; lint test fails any `.prepare(` with a template string | None known |
| **Admin takeover** | A stolen session performs admin writes | Admin writes need a sign-in under 10 minutes old and write an audit row (flag `FEATURE_ADMIN_FRESH_SIGNIN`). No admin password exists | Someone with the wallet itself is the admin |
| **Secret leak** | Keys in git, logs or the app bundle | Inventory (`secrets.md`), gitleaks with Solana key rules in CI, names-only checks, rotation windows (24 h) | Local `.dev.vars` on a developer machine |
| **Supply chain** | Hijacked or vulnerable package | npm audit (high fails), cargo audit and deny, OSV-Scanner, actions pinned by SHA, lockfile CI install | New zero-day between weekly scans. **Open now:** high advisories in `react-router` and `ws` need a lockfile or version bump |
| **Webhook forgery** | Fake Helius notifications | Secret header; the indexer re-reads the chain, so a fake changes nothing about state | Wasted work until rate limits kick in |
| **Play limits bypass** | A player wants to keep playing during a cool-off | Enforced server-side in prepare, relay and faucet by owner address | **On-chain transactions sent outside the app cannot be blocked without a program change.** A player can also use a second wallet. The limits are a tool the player chose, not a guard |
| **Under-18 player** | Lies at the gate | Self-declaration, copy says so | No ID check by design (no KYC, no paid service) |
| **Missing account deletion** | A player asks to be forgotten | Export exists; own posts and messages can be deleted; privacy page says requests are handled by hand | One-click account deletion route not built yet; add before production |

## Program (money)

Covered separately in `docs/security/program-audit.md` and by `programs/safecrack/tests/invariants.rs` and `fuzz.rs`. A self-audit lowers risk; it does not replace an independent audit before any real-money plan.
