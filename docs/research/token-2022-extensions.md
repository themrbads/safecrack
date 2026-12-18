# Token-2022 extensions for credentials

Written 2026-12-06 for `solana-extras` (F8.5.02, 03, 05). Devnet only.

## Problem it solves
A player earns a badge (for example "cracked 3 vaults"). We want a proof they can show in any wallet that they can't sell, so it means "I did this".

## How it works inside
Token-2022 is the newer token program. A mint can carry **extensions** stored after the normal 82-byte mint data, in TLV form (2-byte type, 2-byte length, data).
- **NonTransferable**: the mint's tokens can't be moved between wallets (can be burned). Token accounts of such a mint get the NonTransferableAccount and ImmutableOwner extensions automatically.
- **MetadataPointer**: says where the metadata lives. Pointing it at the mint itself means the mint stores the metadata.
- **TokenMetadata**: name, symbol, uri (our JSON at `/api/v1/credentials/:id.json`), and optional key/value pairs, stored in the mint.

## Exact bytes (verified in the token-2022 interface source, 2026-12-06)
Outer tag = first instruction byte.
| Instruction | Bytes | Accounts |
|---|---|---|
| InitializeNonTransferableMint | `[32]` | 0 mint (writable) |
| MetadataPointer Initialize | `[39][0][authority 32][metadata address 32]` (all zero = none) | 0 mint (writable) |
| InitializeMint2 | `[20][decimals u8][mint authority 32][freeze option: 0 or 1+32]` | 0 mint (writable) |
| TokenMetadata Initialize | 8-byte discriminator `d2e11ea258b84d8d` then borsh strings `name`, `symbol`, `uri` (u32 LE length + UTF-8) | 0 metadata=mint (writable), 1 update authority, 2 mint, 3 mint authority (signer) |
| MintToChecked | `[14][amount u64 LE][decimals u8]` | mint, token account, mint authority (signer) |
| SetAuthority (drop mint authority) | `[6][authority type 0=MintTokens][0 = none]` | mint, current authority (signer) |
The metadata discriminator is the first 8 bytes of sha256("spl_token_metadata_interface:initialize_account"). (Computed locally.)

Order in one transaction: `createAccount` (owner = Token-2022 program) → InitializeNonTransferableMint → MetadataPointer Initialize → InitializeMint2 (decimals 0) → TokenMetadata Initialize → create the player's associated token account (Token-2022 program, idempotent) → MintToChecked 1 → SetAuthority(MintTokens → none), so supply is fixed at 1. Extensions must be initialized BEFORE InitializeMint2; TokenMetadata Initialize comes AFTER it.

## Size and rent (devnet maths, 2026-12-06)
Rent-exempt = (data bytes + 128) × 3,480 lamports per byte-year × 2 years = (size + 128) × 6,960.
- Mint with extensions: 165 (padded base) + 1 (account type) + 4 (NonTransferable header) + 68 (MetadataPointer: 4 + 64) = **238 bytes** at creation.
- TokenMetadata TLV: 4 header + 32 update authority + 32 mint + strings (4 + length each) + 4 (empty extra list). For name 24, symbol 4, uri 61 that is 175 bytes, so final size **413 bytes**.
- The program grows the mint itself during metadata Initialize, but the new bytes must already be paid for. So `createAccount` allocates 238 bytes but is funded for the final size: (413 + 128) × 6,960 = **3,765,360 lamports** (about 0.0038 SOL).
- Player's token account (165 + 1 + 4 ImmutableOwner + 4 NonTransferableAccount = 174 bytes): (174 + 128) × 6,960 = **2,101,920 lamports**.
- About **5.87M lamports (0.0059 SOL) per credential**, plus about 5,000 per signature. 20 mints a day is about 0.12 SOL a day on devnet. The mint cap and a SOL floor on the hot key stop it. Recompute from the real strings in code; don't hardcode.

## Limits and gotchas
- Each credential is its own mint (one per achievement and wallet). A shared "achievement mint" with many holders is cheaper but would need the player's account rent only, and the metadata is then the same for everyone. Either works with NonTransferable. Per-wallet mint is simpler for "check the token account first, retry is safe": derive the mint address from a seed (use a PDA-less approach: store the mint keypair seed deterministically as hash(secret, wallet, achievement), or keep the mint address in D1 first).
- Wallet display of Token-2022 metadata is uneven on devnet. The URI JSON should hold name, description, image (small, ours), attributes.
- Burn is allowed, so a player can remove it. Good for privacy.
- Public link: anyone can see the wallet owns the credential. Hidden-wallet players must be told first (their choice).
- Not run against a validator in this note: the byte layouts come from source, so the code needs a test that builds the transaction and checks the discriminators, and a devnet smoke by Heris or CI.

## Alternatives
- Metaplex NFT (Core or Token Metadata): needs the Metaplex program and costs more rent; not needed.
- Soulbound via a Safecrack program account: would change our program. Rejected.
- Off-chain badge only (progression table): free and already built; the chain credential is the optional extra.

## Sources
- https://github.com/solana-program/token-2022 `interface/src/instruction.rs` (tag numbers), `interface/src/extension/metadata_pointer/instruction.rs` (read 2026-12-06)
- https://github.com/solana-program/token-metadata `interface/src/instruction.rs` (account order, hash inputs; read 2026-12-06)
- https://solana.com/docs/tokens/extensions (rate limited, not read)
