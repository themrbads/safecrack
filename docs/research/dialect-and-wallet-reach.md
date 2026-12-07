# Dialect, Blinks, Mobile Wallet Adapter and .sol names

Written 2026-12-06 for `solana-extras` (F8.5.04, 07 to 09, F12.7.08).

## Problem it solves
More people should be able to reach a vault from the wallet they already use, and see Safecrack where Solana people already are.

## Dialect (notifications and Blinks)
- **Blinks registry**: Dialect keeps a registry of trusted Action URLs. Unregistered Blinks still work on dial.to but wallets and X show a warning (status `trusted`, `none`, `blocked`). Registering is by **emailing hello@dialect.to** with a working, tested Action (the docs describe no form). No fee is mentioned in the docs I could read. A public list is at `https://registry.dial.to/v1/list` (updated daily).
- **Alerts / notifications**: Dialect Alerts sends in-app, email and push messages. Docs say there is a free development environment; they require an API key requested from Dialect. I could NOT confirm a free production tier or whether a card is needed. `docs.dialect.to` did not resolve from this machine, so everything here comes from search snippets.
- **Decision this supports**: do not add a `dialect` channel to `notifications` unless a key arrives free without a card. Draft `docs/partnerships/dialect-registry-email.md` for Heris to send (HUMAN-NEEDED). Blinks work without registration (warning shown), so nothing blocks the build.

## Mobile Wallet Adapter (MWA) and Seeker
- MWA 2.0 is how a web app on Android talks to a wallet app on the same phone (Android intents). Web apps use the package **`@solana-mobile/wallet-standard-mobile`** and call `registerMwa({ appIdentity, authorizationCache, chains, chainSelector, onWalletNotFound })` once at start-up. It then appears in the Wallet Standard registry like any other wallet.
- Works in **Android Chrome, including installed Chrome PWAs**. Other Android browsers and iOS: no. Compatible wallets: Seed Vault Wallet, Solflare, Phantom. Needs a secure context (https), and a community note says it registers only when the user agent is Android.
- Seeker (Solana phone) ships Seed Vault Wallet, so the same path covers it. The docs page I read did not mention Seeker by name.
- **Safecrack plan**: our app already uses Wallet Standard (`@wallet-standard/app`). Add `registerMwa` only if the gzipped bundle grows by under 20 KB (brief rule); measure with `vite build` before and after. If over, lazy-load it only on Android user agents. Record the number in the PR. Not tested on a real device or emulator here.
- Chains: devnet. Pass `chains: ['solana:devnet']`.

## .sol names
- The old public proxy `sns-sdk-proxy.bonfida.workers.dev` appears to be gone. A newer proxy `sdk-proxy.sns.id` was reported to work for `.sol` but scheduled for retirement. Third-party pull requests report that `.sol` reads are being phased out in favour of `.sns`: this was NOT verified in official docs and needs a recheck before building.
- Reading a name needs only an RPC (`getAccountInfo` on derived addresses), no key. Cost is a few subrequests per lookup and it is not worth it on the hot path.
- **Decision this supports**: F8.5.04 stays `partial`: show a name only if the player proves ownership by signing a message, and cache it in D1 with a TTL. If the resolver situation is unclear on build day, mark the row `partial` with that reason.

## Alternatives
Wallet-adapter-react: heavier. WalletConnect: needs a project id and is another service.

## Sources (2026-12-06)
- https://docs.solanamobile.com/get-started/web/installation and https://docs.solanamobile.com/mobile-wallet-adapter/web-apps (via search and fetch; secure-context and Seeker text not on the pages)
- https://docs.dialect.to/blinks/blinks-provider/blink-registry (via search snippet; host unreachable for direct fetch)
- https://github.com/Bonfida/sns-sdk and third-party PRs (maskarajr/unrl #4, OOBE-PROTOCOL/synapse-client-sdk #53) for proxy status: low confidence.
