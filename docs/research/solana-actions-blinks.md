# Solana Actions and Blinks

Researched 2026-12-04 for the sharing-growth workstream. Code: `workers/platform/src/share/actions.ts`, tests in `workers/platform/test/share.test.ts`. Decision: [ADR 0007](../adr/0007-sharing-and-referrals.md) (Blink scope).

## What they are

A **Solana Action** is an HTTP API that returns a transaction for the user to sign. A **Blink** ("blockchain link") is a client, such as the dial.to page or a wallet extension, that turns an Action URL into buttons right where the link is shown. A shared Safecrack vault can then offer "Tail this ticket" or "Pick five calls" without opening the app.

## How it works

1. **Discovery.** The site serves `/actions.json` with `rules: [{pathPattern, apiPath}]`. These map our normal page URLs to Action endpoints. Ours maps `/play/vault/*` to `/api/v1/actions/vault/*`.
2. **GET** on the Action returns metadata: `type: "action"`, `icon` (we use the share card), `title`, `description`, `label`, and `links.actions[]`. Each linked action has an `href`, a label and optional `parameters` (text, select, radio and so on). The response can also include `disabled` and `error`.
3. **POST** with `{account}` (the user's wallet) returns `{type: "transaction", transaction: <base64>, message?}`, or `{type: "external-link", externalLink}` to send the user somewhere.
4. The client shows the transaction to the wallet, the user signs, and the client sends it.

Required on every response:

- CORS: `Access-Control-Allow-Origin: *`, the right methods and headers, and `OPTIONS` answered.
- `X-Action-Version: 2.4` and `X-Blockchain-Ids: solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (the devnet genesis id), exposed with `Access-Control-Expose-Headers`.
- Errors as JSON `{message}` with a 4xx status.

## Trust and safety

The transaction comes from our server, but the **user's wallet signs it**. Two risks follow:

- **We must not be tricked into co-signing something bad.** Safecrack's relayer pays fees and co-signs ticket buys. So before co-signing, `assertSafeActionTx` decodes the built transaction and runs the same `checkRelayTx` as `/relay`:
  - only our program and the allowed instructions;
  - the relayer is the fee payer and nothing else.

  It also checks that the ticket owner is the `account` that asked. Tests cover a wrong owner, a swapped fee payer and garbage bytes.
- **Spam costs us SOL.** Each buy goes through:
  - `guardSpend("relay")`;
  - rate limits (10 a minute per IP, 6 a minute per account);
  - a play-USDC balance check before anything is signed.

## Unfurling on X needs a registry

Blink clients show buttons only for Actions in **Dialect's registry**. You join by applying to Dialect. Unregistered Actions still work on `https://dial.to/?action=solana-action:<url>` and in the app. Registering is a human step (HUMAN-NEEDED).

## How it fits Safecrack

- **By default (`FEATURE_SHARE=on`)**, the GET shows the vault card plus an "Open in Safecrack" button (external link to the deep link). No money moves.
- **With `FEATURE_BLINK_BUY=on`**, it adds "Tail this ticket" (when the link has `?tail=`) and a five-call form. POST builds the ticket with the same `prepareTicketTx` as the app, checks it, and co-signs as relayer. It refuses when the vault is closed or about to lock (30 s margin), or when the balance is too low.
- Results and payouts stay on chain. The Action only builds the same buy the app builds.

## Limits

- Free: one Worker request per GET or POST. The buy uses one RPC call for the blockhash and one for the balance.
- A blockhash lasts about 30 s, so the wallet must sign quickly. Expired ones fail on chain, not with us.
- Wallet support differs. Some only show Blinks for registered hosts.

## Alternatives

- **Solana Pay transaction requests**: the older, similar protocol (QR codes). Actions grew out of it and are what Blink clients read.
- **Just deep links**: always works and is what we keep for everyone. A Blink is a bonus on top.

## Sources (read 2026-12-04)

- Solana Actions and Blinks guide, https://solana.com/docs/advanced/actions
- Actions spec types, https://github.com/solana-developers/solana-actions/blob/main/packages/solana-actions-spec/index.d.ts
- Dialect, chains and headers, https://docs.dialect.to/blinks/blinks-provider/advanced/chains
- Dialect registry, https://docs.dialect.to/blinks/blinks-provider/registry (apply to be listed)
