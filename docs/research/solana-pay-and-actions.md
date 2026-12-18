# Solana Pay and Actions (transaction requests)

Written 2026-12-06 for workstream `solana-extras` (F8.5.01). Plain words on purpose.

## Problem it solves
A player on a laptop sees a vault. They want to buy a ticket from the wallet on their phone without copying addresses. A QR code can do that if the wallet knows what to do with it.

## How it works
Solana Pay has two request types.
- **Transfer request**: a URL like `solana:<recipient>?amount=5&spl-token=<mint>&reference=<key>&label=..&message=..`. The wallet builds a plain token transfer. It cannot call our program, so it can't buy a ticket (a ticket is a program instruction with five calls in it).
- **Transaction request**: the QR holds `solana:<https link>`. The wallet then talks to that link:
  1. `GET` returns `{ "label": "Safecrack", "icon": "<absolute https url>" }`. The wallet shows both.
  2. `POST` with body `{ "account": "<player pubkey>" }` returns `{ "transaction": "<base64>", "message": "optional text" }`.
  The wallet signs only with the `account` it sent. If the transaction wants any other signature the wallet must refuse it as malicious. That means our server must NOT pre-sign with the hot key as a required signer (see below).
- If the link has its own query string, the whole link must be URL-encoded after `solana:`. A link with no query string may be left as is. (From the spec and tutorials; not re-checked against the live spec page, which was unreachable on 2026-12-06.)

## Relation to Actions and Blinks
Solana **Actions** are the same idea with extra fields: `GET` returns title, description, icon, `links.actions[]` (buttons with parameters); `POST` returns the transaction. Blinks are Actions shown as buttons in other apps (link unfurling). So one `sharing-growth` Actions endpoint can serve both a Solana Pay QR (wallet sends `account`) and a Blink. We reuse it and do not write a second one.

## Limits and gotchas
- The transaction is built for the player's account, so it needs a recent blockhash (about 30 s). The wallet fetches it when the QR is scanned, so this is fine, but the server must build it per `POST`, never cache it.
- Player must be the fee payer and the ticket owner. Hot-key sponsored relays (`checkRelayTx`) are a different path; for the QR we only need the safety checks (right program, right pool, right stake, right accounts), so we run `checkRelayTx` over the transaction before returning it.
- CORS: wallets call from the phone, not a browser page, but Actions need `Access-Control-Allow-Origin: *` and `Access-Control-Allow-Headers` for Blinks on web.
- Play-USDC is a devnet token; wallets show devnet only if the user switched the network. The QR must say so.
- Needs the player to have play-USDC and a ticket pick. A QR cannot carry a whole five-call pick unless the link carries it as parameters.

## Alternatives
- Transfer request to a deposit address: simple, but needs an off-chain deposit flow (custody). Rejected: money logic belongs on-chain.
- Deep link to the PWA vault page: always works, no wallet magic. This is the fallback.

## How it fits Safecrack
QR on the vault page opens a transaction request to the `sharing-growth` Actions endpoint (`/api/v1/actions/...`). While that endpoint is not on `main`, the QR encodes the vault page link instead and says "opens the vault". The QR encoder is hand-written (no network, no big dependency).

## Sources (read 2026-12-06)
- Solana Pay spec search results quoting https://docs.solanapay.com/spec (host did not resolve from this machine; GET/POST shapes taken from the search snippet)
- https://solana.com/docs/tools/solana-pay/specification/version1 (rate limited when fetched; link format rules NOT re-verified)
- https://solana.com/docs/advanced/actions (listed in search, not opened)
