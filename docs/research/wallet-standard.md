# Wallet Standard: Phantom and Solflare next to the burner

Researched 2026-12-04 for the app-foundation workstream. The code is in `app/src/lib/wallets/` and `app/src/state/wallet.ts`.

## The problem

Every player gets a burner wallet: a keypair kept in this browser, funded by the play-USDC faucet, with no install and no pop-ups. That stays the default. Players who already use Phantom or Solflare should be able to play with that wallet too, and later link the burner to it so their history follows them.

## How the Wallet Standard works

Wallets don't wait to be detected any more. Each one *registers itself* with the page. The page listens through `getWallets()` from `@wallet-standard/app`:

```ts
const wallets = getWallets();
wallets.get();                       // the wallets registered so far
wallets.on("register", (...w) => {}); // ones that load later
```

A wallet is an object with `name`, `icon`, `chains` (e.g. `solana:devnet`) and `features`. A feature is a named capability with a fixed shape:

| Feature | What we use it for |
|---|---|
| `standard:connect` | ask for an account; `{ silent: true }` reconnects without a pop-up if the site was approved before |
| `standard:disconnect` | forget the site |
| `solana:signTransaction` | sign the ticket transaction without sending it (we send through the relayer) |
| `solana:signMessage` | sign the burner-link statement |
| `solana:signIn` | Sign In With Solana (SIWS): the wallet builds and signs the sign-in message |

There's no per-wallet adapter code. A wallet is usable if it has `standard:connect`, `solana:signTransaction` and a `solana:` chain (`usable()` in `standard.ts`). Phantom, Solflare and Backpack all register this way today.

## Buying with a real wallet: the relayer pays the fee

The burner and the real wallet share one buy flow (`lib/chain.ts`, `buyTicket`):

1. **prepare.** The server builds the ticket transaction with the *relayer* as fee payer and the player as a signer, then returns it unsigned.
2. **check** (`preparedProblem`). The app refuses it unless:
   - the fee payer is set and is not the player;
   - every instruction is the Safecrack program or the Compute Budget program, and there is exactly one Safecrack instruction;
   - that instruction is `enter` (its 8-byte discriminator, 41 bytes of data) with the picks and poster the player chose;
   - the player sits in `enter`'s owner slot and the fee payer in its payer slot, and the player's account is writable nowhere.

   The Safecrack program id is pinned at build time from `deployments/devnet.json` (`lib/program.ts`). The `programId` the server reports is only compared with it: a server that names another program can't sell tickets.
3. **sign.** The burner signs with `partialSign`. A real wallet gets the serialized transaction through `solana:signTransaction` (with `requireAllSignatures: false`, because the relayer slot is still empty) and hands back the signed bytes.
4. **check again** (`signedProblem`). Same fee payer, every instruction we asked for still there, nothing added except Lighthouse checks (below), and the owner's signature present.
5. **relay.** The server adds the relayer's signature and sends it.

Players never need SOL for fees. This is why we use `signTransaction` rather than `signAndSendTransaction`: the wallet must not send it, because the relayer hasn't signed yet.

## Phantom and partially signed transactions

Two things to know, from Phantom's docs and an open x402 issue:

- **Phantom may add Lighthouse instructions** (program `L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`) before it signs. They are assertions ("this account's balance must be X after the transaction") that protect the user from drainers. That changes the message, so the relayer must sign *after* the wallet. That's already our order.
- Phantom's docs say a transaction that already carries another signature may be shown with a warning, or refused, because changing the message would break that signature. We avoid this by sending the transaction to the wallet *with no signatures yet*. The relayer signs last.

So the app accepts extra instructions only from Lighthouse. Platform-core's `/relay` accepts up to 4 Lighthouse instructions, and only if they don't touch the relayer's accounts. Anything else gets "Your wallet changed the ticket, so it was not sent". The tests are in `app/src/lib/chain.test.ts`.

## Test servers (`?api=`)

`?api=https://…` points the app at another round server, which is handy for testing. A hostile server could try to slip a different transaction past the player, so:

- the override lasts for this tab's session only (`sessionStorage`), and older builds' permanent overrides are deleted;
- while one is in use, a banner names the server and offers "Use the real server";
- the checks above don't trust anything the server says, so a hostile server can only fail to sell a ticket.

## Account switches and disconnects

Wallets announce changes through `standard:events` (`on("change", …)`). When the player switches account in Phantom, the app switches to that address (new signer, new `/state`). When the wallet drops the site (no accounts), the app goes back to the burner. Changes from a wallet that is no longer the one in use are ignored. `wallet_connected` is tracked once per real connect, not on silent reconnects.

## Linking the burner (behind a flag)

`wallet-link` flag, off by default. Both keys sign the same plain statement (`linkMessage`): "Safecrack: link burner X to wallet Y…". Anyone can check the link with two ed25519 verifications (`verifyLink`). For now it's kept in this browser (`safecrack.links.v1`). When the server gets a link endpoint, the same statement and signatures can be posted as they are.

Sign-in (SIWS, `lib/auth.ts`, `sign-in` flag on the You tab) uses platform-core's `/api/v1/auth/nonce` and `/verify`. A wallet with `solana:signIn` builds the message itself. Otherwise we sign the server's message with `signMessage`. The burner signs it with ed25519 directly (`burnerSignMessage`). Nonces are single-use, last 10 minutes and are bound to the address.

## Flags and defaults

- `sign-in` (off): a Sign in button on the You tab. The server sets an HttpOnly session cookie, so it works only where the Worker serves the app (same origin).
- `wallet-connect` (off): shows Phantom, Solflare and others on the You tab. The burner is still the default, and "Use the burner" switches back.
- The last connected wallet is remembered (`safecrack.wallet.v1`) and reconnected silently on the next visit.
- The You tab links to the wallet's transaction history on Solana Explorer (devnet).

## Alternatives considered

| Option | Why not |
|---|---|
| `@solana/wallet-adapter-react` | Its old per-wallet adapters are deprecated in favour of the Standard. It pulls in a Provider tree and UI kit we don't need. |
| Privy / Dynamic embedded wallets | Not free beyond small limits (ADR 0001). The burner already does this job. |
| `signAndSendTransaction` | The wallet would send before the relayer signs, so the player would pay the fee. |

## Sources (read 2026-12-04)

- Wallet Standard repo and spec: https://github.com/wallet-standard/wallet-standard
- Solana Wallet Standard features (`solana:signTransaction`, `solana:signIn`): https://github.com/anza-xyz/wallet-standard/tree/master/packages/core/features
- Phantom, "Sign In With Solana": https://docs.phantom.com/solana/signing-a-message and https://github.com/phantom/sign-in-with-solana
- Phantom, signing transactions and multi-signer transactions: https://docs.phantom.com/solana/sending-a-transaction
- Lighthouse assertions added by Phantom (x402 issue 4437): https://github.com/x402-foundation/x402/issues/4437
- Lighthouse program: https://github.com/Jac0xb/lighthouse
