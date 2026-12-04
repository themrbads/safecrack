# PDAs and escrow patterns

Written by the chain-v2 workstream, 2026-12-04. Covers roadmap 13.4 (PDAs, CPIs, account constraints, instruction design) and the program side of 3.6 (head-to-head).

## The problem

Two players want to bet 10 play-USDC against each other on the same vault. Neither trusts the other to pay, and nobody (not even Safecrack's ops key) should be able to walk off with the stakes. The money has to sit somewhere that **only the program's rules** can move.

## How a PDA works

A Program Derived Address is an address computed from a program id plus some "seeds" (any bytes), pushed off the ed25519 curve so that **no private key exists for it**:

```
address, bump = find_program_address([b"duel", round, challenger, duel_id_le], program_id)
```

- The same seeds always give the same address, so anyone can find a duel from its round, challenger and id without an index.
- `bump` is the byte (255 down to 0) that pushed the address off the curve. We store it in the account (`Duel.bump`, `Duel.escrow_bump`) so later instructions don't recompute it.
- Only the program that derived a PDA can "sign" for it, by calling `invoke_signed` with the seeds. That is what makes it a safe vault: there is no key to steal.

## Escrow: a token account whose authority is a PDA

SPL tokens live in token accounts; each has an **owner/authority** that can move them. Safecrack's duel escrow is a token account:

```
escrow   = PDA(["duel_escrow", duel])          (Anchor: token::authority = duel)
duel     = PDA(["duel", round, challenger, id])
```

To pay out, the program does a CPI (cross-program invocation) to the Token program's `transfer_checked`, signed with the duel's seeds. No other program and no wallet can do this, so the rules in `settle_duel` / `cancel_duel` are the only way out.

The pool vault (`["vault", pool]`) and the tournament vault (`["tournament_vault", tournament]`) use the same pattern.

### One escrow per duel, not one shared escrow

| Option | Pros | Cons |
|---|---|---|
| **Per-duel escrow (chosen)** | Each duel's money is separate; settling one can't touch another; the escrow closes and its rent comes back | ~0.002 SOL rent per duel while it is open (refunded) |
| Duel money in the pool vault | No extra account | Mixes two kinds of money in one balance; breaks the `vault == carry + stakes` check the crank and tests rely on |
| One global duel vault + ledger | One account | A bug in the ledger math can pay one duel from another's money |

## Patterns we used, and why

1. **Seeds that make collisions impossible.** The duel PDA includes the round and the challenger, so two players can never fight over the same address, and `duel_id` lets one challenger run many duels on one round.
2. **Copy what you need, don't keep pointers to closable accounts.** The crank closes tickets after paying them, so `link_duel_ticket` copies the ticket's picks into the duel. A pointer would be dead by settle time.
3. **Rent goes back to whoever paid it.** `Duel.rent_payer` is stored and checked with `address = duel.rent_payer` when closing, so a caller can't redirect the rent to themselves.
4. **Close the escrow in the same instruction that empties it.** `settle_duel` transfers everything, then closes the token account. Tokens sent to the escrow by mistake go to the winner instead of blocking the close (ADR 0004 B, "Edge").
5. **Who may call is part of the design.** `settle_duel` can be called by anyone: the result is decided by the round, so a crank (or the loser) can't hold it hostage. `cancel_duel` is the challenger's, or anyone's once the round locked, so an unaccepted stake is never stuck.
6. **Init with `init`, never `init_if_needed`, for one-time things.** The tournament `PrizeReceipt` uses `init` so a second claim fails with "already in use". The canary saw exactly this on devnet.

## Limits

- A transaction may hold at most 64 accounts (1232 bytes total); `settle_duel` uses 8.
- Max 4 levels of CPI depth; we use 1 (program → Token).
- PDA derivation costs compute (each bump try is a hash); stored bumps avoid this.
- Account data is capped at 10 MiB; our accounts are under 300 bytes.

## Sources (read 2026-12-04)

- Solana docs, Program Derived Addresses: https://solana.com/docs/core/pda
- Solana docs, Cross Program Invocation: https://solana.com/docs/core/cpi
- Anchor, account constraints (`seeds`, `bump`, `token::authority`, `close`, `has_one`): https://www.anchor-lang.com/docs/references/account-constraints
- SPL Token, `transfer_checked`: https://www.solana-program.com/docs/token
- Code: `programs/safecrack/src/lib.rs` (`create_duel` … `cancel_duel`, `send_tokens`, `close_escrow`), tests in `programs/safecrack/tests/duel.rs`
