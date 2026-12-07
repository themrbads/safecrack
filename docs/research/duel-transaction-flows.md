# Duel transaction flows: build, sign, confirm, expire

Written 2026-12-06 by the `head-to-head` workstream.

## The problem

A duel is five different on-chain steps (`create_duel`, `accept_duel`, `link_duel_ticket`, `settle_duel`, `cancel_duel`) that a player triggers from a phone, often with a burner wallet that holds no SOL. They need the same guarantees as ticket buying: the player signs only what they were told, the relayer pays only fees it chose to pay, and a stuck transaction never loses money.

## How tickets work today (what we reuse)

`POST /api/v1/game/prepare` builds an unsigned **legacy** transaction with the relayer (hot key) as fee payer and `enter` as the only Safecrack instruction. The app checks it (`preparedProblem`), the wallet signs, `POST /game/relay` re-checks (`checkRelayTx`: relayer pays and appears only as `payer`, optional capped compute-budget and Lighthouse assertions, one `enter`), verifies the player's signatures, co-signs and sends. Legacy messages only: no lookup tables that could hide accounts.

## Choice: same shape, new instruction whitelist

Duels get `POST /api/v1/challenges/tx/prepare` and `/tx/relay`, in `workers/platform/src/challenges/tx.ts`, built the same way:

| Instruction | Player signs | Relayer pays | Notes |
|---|---|---|---|
| `create_duel` | challenger | fee **and rent** for `Duel` and escrow (`payer`), refunded to `rent_payer` on close | `challenger_token` must be the challenger's ATA |
| `accept_duel` | opponent | fee | opponent's ATA |
| `link_duel_ticket` | player | fee | ticket must be the player's, for this round |
| `cancel_duel` | challenger before lock; after lock anyone, so the relayer signs as `authority` | fee | refund goes to the challenger's ATA |
| `settle_duel` | nobody | fee | permissionless; payee ATAs already exist because both sides staked from them |

`settle_duel` and a post-lock `cancel_duel` need no player signature, so the Worker builds, signs with the relayer and sends them in one call (`POST /challenges/:id/settle`, `/cancel` after lock). The crank does the same for every round that settled.

**v1 versus legacy transactions.** v1 transactions exist (research `solana-transactions-and-rpc-history.md`), but the relayer, the ticket flow and the wallet adapter all use legacy messages today, a duel instruction needs well under the 1232-byte limit (10 accounts), and Phantom's Lighthouse injection is handled for legacy messages. Legacy is the choice; there is nothing a duel needs from v1.

**Why not have the wallet pay the rent.** Players do not hold SOL; asking a burner for SOL breaks the "no setup" promise. The relayer fronts the rent, which comes back at settle or cancel. Exposure is bounded by the abuse limits (10 pending, 20 a day per wallet) and by the existing `guardSpend` budget.

## Confirm

After the wallet signature the app sends the transaction through `/tx/relay`, which returns the signature (preflight on, so a bad transaction fails with the program's message and costs the relayer nothing). The app then calls `POST /challenges {txSig, opponent?, message?}`. The Worker:

1. confirms the transaction at `confirmed` commitment and reads the `Duel` account **once** (`getAccountInfo`), decoding it with the indexer's IDL coder;
2. checks the account really is a `Duel` of this program, that `challenger` equals the session wallet, that the round is on a live pool and not yet locked, and that the `opponent` field matches the handle the player named (default key for an open challenge);
3. stores the row. If the RPC read fails the indexer's `duels` row (written by the `DuelCreated` handler) is the fallback; if neither exists the answer is "still confirming, try again" and nothing is stored.

Why the Worker reads instead of trusting the client: otherwise anyone could store a challenge that points at someone else's duel or a different round.

## Expiry near lock

- A blockhash lives about 60 s (about 150 blocks; the repo caches it for 5 s). The app does not build a duel transaction when the round locks within **30 s**, and the button says "Too close to lock".
- `lock_ts` is copied into the `Duel` at create. The expiry job (every 5 minutes) marks any `invited` challenge whose `lock_ts` has passed `expired`. The challenger sees "Cancel and get your stake back" (`cancel_duel`, anyone after lock).
- A `linked` side that is missing at lock means the program refunds both when settled. The stepper tells the second player how long they have, using the same countdown clock as the vault page.
- Accept and link are **idempotent in the Worker**: replaying `/tx/relay` for a transaction that already landed returns the program's "already linked" message, mapped to a calm "You already did this".

## Failure paths

| Failure | What the app does |
|---|---|
| RPC down at confirm | Keep the signature, show "Waiting for the chain", poll `GET /challenges/:id`; the indexer fallback fills in |
| Transaction delayed or dropped | The row is created only after the duel exists on chain, so there is nothing to clean up; the wallet's stake never left |
| Double submit | `challenges.duel` is unique; second `POST` returns the existing row |
| Round locked while signing | Program rejects (`RoundLocked`); show "This vault locked, pick the next one" with the next open round |
| Wallet changed the transaction | Same `signedProblem` check as tickets |

## Wallet Standard

The existing app signer (`TicketSigner`, burner or Wallet Standard) signs legacy `Transaction` objects. The duel steps reuse it; no new wallet code is needed (see `docs/research/wallet-standard.md`).

## Sources

- `workers/platform/src/lib/game/tickets.ts`, `routes/game.ts`, `app/src/lib/chain.ts` (read 2026-12-06).
- `idl/safecrack.json` accounts and args for the five duel instructions (read 2026-12-06).
- `docs/research/solana-transactions-and-rpc-history.md`, `docs/research/wallet-standard.md`, `docs/research/chain-v2-canary.md`.
