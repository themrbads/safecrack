# Anchor account layout and program upgrades

Written by the chain-v2 workstream, 2026-12-04. Covers roadmap 13.4 (Anchor, program state, deployment, upgrades, IDL).

## The problem

Safecrack's program is live on devnet with real accounts in it: pools, rounds and tickets that players and the crank read every few seconds. We had to add instructions (duels, tournaments, sponsor funding) without breaking a single one of those accounts, and without the Solana CLI on this machine.

## How an Anchor account is stored

An account is a byte array owned by a program. Anchor writes it as:

```
[ 8-byte discriminator ][ Borsh-encoded fields, in declaration order ]
```

- **Discriminator** = first 8 bytes of `sha256("account:<StructName>")`. Anchor checks it on every load, so a `Round` can never be passed where a `Ticket` is expected.
- **Borsh** writes fields back to back with no padding and no field names: `u8` is 1 byte, `u64` 8 bytes little-endian, `Pubkey` 32 bytes, `bool` 1 byte, fixed arrays are their elements in a row.
- **Size** is fixed when the account is created (`space = 8 + Pool::INIT_SPACE`). `#[derive(InitSpace)]` computes it from the fields.

So the layout *is* the field list. Renaming a field is harmless; adding, removing, reordering or retyping one moves every byte after it, and the new program would read garbage from old accounts. That is why the brief forbids touching `Pool`, `Round` and `Ticket`.

### What we changed safely

| Change | Why it is safe |
|---|---|
| New account types `Duel`, `Tournament`, `PrizeReceipt` | Their own discriminators; old accounts never match them. |
| New leg kind `LEG_OFF = 4` | `Leg.kind` was already a `u8`; a new value is not a new byte. |
| New instructions | Instruction discriminators are `sha256("global:<name>")[..8]`; old ones keep theirs. |
| New events | Event discriminators are `sha256("event:<Name>")[..8]`; old events untouched (ADR 0004 D). |
| New error variants **at the end** | Error codes are `6000 + position`. Inserting in the middle would renumber every code after it. |

### How we proved it

`programs/safecrack/tests/compat.rs` holds raw bytes copied from devnet (`tests/fixtures/`): the live crypto pool, its vault, the mint, a settled round, an open round and a ticket. The test decodes each with the new structs, encodes it again and checks the bytes are identical. A second test loads the live pool at its real address into LiteSVM and runs `fund_pot`, the crank's next `open_round`, `enter` and a full duel against it.

`ops/` was also checked: the new IDL decodes the live pool and tickets through `@anchor-lang/core` (same instruction, account and event definitions for everything that existed; only additions).

## How an upgrade works (BPF upgradeable loader, "loader v3")

A deployed program is two accounts:

- **Program** (`67nw…`): 36 bytes, points to its ProgramData account. Its address never changes.
- **ProgramData** (`PDA([program_id], loader)`): 45-byte header (slot, upgrade authority) + the program bytes.

An upgrade is three steps (all signed by the upgrade authority, here `~/.config/solana/potshot-devnet-deployer.json`):

1. **Buffer.** Create an account owned by the loader, `InitializeBuffer`, then `Write` the `.so` in ~900-byte chunks (one transaction each, because a transaction is at most 1232 bytes). A 401 KB program is ~450 transactions.
2. **Extend** (only if the new build is bigger than the ProgramData account): `ExtendProgram` grows the account and the payer tops up its rent. Since SIMD-0431 the extension must be at least 10 KiB.
3. **Upgrade.** Copies the buffer into ProgramData, closes the buffer and refunds its rent to a "spill" account (we use the deployer).

`ops/upgrade-program.mjs` does exactly this with `@solana/web3.js`, so no 150 MB Solana CLI download was needed. It checks the buffer byte for byte against the file before upgrading, and `--close-buffer` recovers the rent of a buffer from a failed run.

### Cost and size

Rent is per byte of account. On 2026-12-04 the devnet RPC quoted 1.034 SOL to rent-exempt a 401 KB buffer (`getMinimumBalanceForRentExemption`), lower than the classic 6,960 lamports per byte; always ask the RPC rather than computing it. The buffer rent comes back; only the extension (0.21 SOL for +82 KB) is kept.

The first chain-v2 build was 512 KB (from 320 KB). Building with `opt-level = "z"` (optimize for size, in the root `Cargo.toml`) brought it to 401 KB. All LiteSVM tests still pass under the default 200k compute units per instruction, so the extra compute from size optimization is not a problem here.

## Limits and gotchas

- SBPF v3 only for new deploys (SIMD-0500); Anchor 1.2 builds v3 by default. Build in CI with Solana 4.4.x (see `.github/workflows/ci.yml`).
- Never change the upgrade authority casually: whoever holds it can replace the program and take every vault. Moving it to a multisig is a mainnet task.
- An upgrade is instant for everyone: the Railway crank kept running through it, because no existing instruction changed.

## Alternatives considered

- **Deploy a second program** for the new features: costs a full program's rent, and duels need to read `Round` accounts, which is simpler inside the same program.
- **`realloc` the old accounts** to add fields: possible with Anchor, but every live account would have to be migrated by a transaction, and a missed one breaks.

## Sources (read 2026-12-04)

- Anchor accounts and space: https://www.anchor-lang.com/docs/references/space
- Anchor events: https://www.anchor-lang.com/docs/features/events
- Loader v3 instructions: https://docs.rs/crate/solana-loader-v3-interface/latest/source/src/instruction.rs
- Solana program deployment: https://solana.com/docs/programs/deploying
- Live RPC answers (rent, ProgramData size 319,637 bytes before the upgrade): Helius devnet, 2026-12-04

## Devnet ProgramData extension, 2026-12-04

The verified upload was followed by a request to add 3,808 bytes. In a read-only simulation, the devnet loader rejected that request and logged the 10,240-byte minimum. A 10,240-byte request against the same account succeeded in simulation. That rules out account order or fee-payer funding as the cause of the extension rejection. The alternative checked instruction is currently disabled on devnet.

The deploy helper reserves at least 10 KiB when the ELF outgrows ProgramData, or just the remaining capacity near the account limit. It includes the real extension in its rent quote. The upgrade script stops with an error if the deployer balance is short, before sending anything, so the current program stays live.

Sources checked 2026-12-04. [Solana program deployment](https://solana.com/developers/docs/core/programs/program-deployment) and [SIMD-0431](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0431-minimum-extend-program-size.md).
