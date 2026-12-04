# Sign-In With Solana, and sessions vs JWT

Written 2026-12-04 by workstream platform-core. Code: `workers/platform/src/auth/`, `src/routes/auth.ts`. Decision: `docs/adr/0002-platform-core.md`.

## The problem

Wallets don't have passwords. To know "this request comes from the owner of wallet X", the server asks the wallet to sign a one-time message and checks the signature. The risks are **replay** (someone reuses a signature they saw), **phishing** (a site gets you to sign a message meant for another site), and **stolen sessions**.

## The standard

- **CAIP-122** is the chain-agnostic "Sign-In with X" message, based on Ethereum's EIP-4361 (SIWE). It has a domain, address, statement, URI, version, chain id, nonce, issued-at, expiration and more.
- **SIWS** is Solana's version, from Phantom and the Wallet Standard (`solana:signIn` feature). Message text starts with `<domain> wants you to sign in with your Solana account:` then the address, then optional statement, then `Key: value` lines.
- Wallets that support `signIn` build and show the message themselves and can warn when the domain doesn't match the page. Wallets that only support `signMessage` (and our burner wallet) sign the exact text we send.

## How our flow works

1. `POST /api/v1/auth/nonce { address }` → the server makes a **stateless** nonce: 16 random hex characters followed by an HMAC-SHA256 (key `NONCE_SECRET`) over the random part, address, domain, URI, issued-at and expiration time. Nothing is stored. It returns the structured input and the exact message text. Domain = the request's host, URI = its origin, chain id = `devnet`, expiration = 10 minutes.
2. The app asks the wallet to sign (`signIn` or `signMessage`).
3. `POST /api/v1/auth/verify { address, message, signature }` → the server:
   - rebuilds the message it would have asked for (from the nonce, issued-at and expiration in the signed text, plus this request's host and origin) and requires the signed text to be **exactly** that. A changed statement, URI, missing expiration or extra resources all fail,
   - checks the nonce's HMAC (an invented nonce fails with "Unknown nonce"), the expiry and the issued-at age,
   - verifies Ed25519 with WebCrypto (`crypto.subtle.verify("Ed25519", ...)`), which runs natively and fits 10 ms CPU easily,
   - counts the per-IP (10 a minute) and daily (5,000) sign-in limits, only now, so junk requests can't use them up,
   - **then** marks the nonce used: `INSERT INTO auth_nonces ... ON CONFLICT DO NOTHING RETURNING`. If two requests race, only one gets a row back. The only D1 write in the whole flow happens after a valid signature.

Why stateless: the old design wrote a D1 row for every nonce request, so anyone could spend the 100k daily writes by asking for nonces. Now a nonce costs one HMAC (microseconds) and no storage.
4. On success, the server creates a session and sets the cookie `__Host-sc_session` (HttpOnly, Secure, SameSite=Lax, Path=/, 30 days).

Replays fail with "Nonce already used". A message signed for another site fails the domain check. An old nonce fails with "Sign-in expired, start again". All are covered by `workers/platform/test/auth.test.ts`.

## Sessions vs JWT

| | Server session (chosen) | JWT in a cookie |
|---|---|---|
| Log out / revoke | Delete the row; it's gone everywhere at once | Token stays valid until expiry unless you keep a deny-list (a session table again) |
| Cost per request | One D1 read by primary key | A signature check, no read |
| What leaks if the DB leaks | Only SHA-256 hashes of tokens, useless to an attacker | Nothing stored, but the signing key is the crown jewel |
| Size | 43-character cookie | Hundreds of bytes |

D1's free tier is 5M reads a day, and only `/me` and future signed-in routes need the session, so one read per request is cheap. Revocation matters more here (a lost burner phone). So: **opaque random token, stored as its SHA-256**.

**Why `__Host-`?** Browsers only accept a `__Host-` cookie if it's Secure, has `Path=/`, and has no `Domain`. Then a sibling subdomain can't overwrite it. **Why Lax?** It's sent on normal top-level navigations (opening a shared link) but not on cross-site POSTs, which blocks basic CSRF. The game endpoints that the old app calls from other origins use CORS `*` and no cookies, so they're unaffected.

## Limits and gaps

- No wallet linking yet (one wallet = one player). That's Wave 2 (profiles).
- `localhost` isn't https, but browsers treat it as a secure context, so `__Host-` cookies still work in `wrangler dev`.
- Wallet support for `signIn` varies. The burner and `signMessage` path always works.

## Sources (read 2026-12-04)

- CAIP-122: https://chainagnostic.org/CAIPs/caip-122
- EIP-4361 (SIWE): https://eips.ethereum.org/EIPS/eip-4361
- Phantom SIWS spec: https://github.com/phantom/sign-in-with-solana
- Wallet Standard `solana:signIn`: https://github.com/anza-xyz/wallet-standard
- WebCrypto Ed25519 in Workers: https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
- Cookie prefixes: https://developer.mozilla.org/en-US/docs/Web/HTTP/Cookies#cookie_prefixes
- OWASP session management: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
