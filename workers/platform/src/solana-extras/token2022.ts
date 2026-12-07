// Owned by workstream: solana-extras. Token-2022 instruction builders for one credential:
// a non-transferable mint with metadata stored in the mint, supply exactly 1, mint authority
// dropped. Written by hand (no new dependency); the byte layouts come from the token-2022 and
// token-metadata interface sources (docs/research/token-2022-extensions.md) and are pinned by
// test/credentials.test.ts. Not yet run on a validator: the devnet smoke is in HUMAN-NEEDED.
import {
  AccountRole,
  type Address,
  address,
  getAddressEncoder,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";

export const TOKEN_2022_PROGRAM: Address = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
export const SYSTEM_PROGRAM: Address = address("11111111111111111111111111111111");

/** Token-2022 outer instruction tags (first byte). */
export const TAG = {
  setAuthority: 6,
  mintToChecked: 14,
  initializeMint2: 20,
  initializeNonTransferableMint: 32,
  metadataPointerExtension: 39,
} as const;
/** First 8 bytes of sha256("spl_token_metadata_interface:initialize_account"). */
export const METADATA_INITIALIZE = Uint8Array.from([
  0xd2, 0xe1, 0x1e, 0xa2, 0x58, 0xb8, 0x4d, 0x8d,
]);

/** 165 (padded base) + 1 (account type) + 4 (NonTransferable header) + 68 (MetadataPointer). */
export const MINT_SPACE_AT_CREATE = 238;
const LAMPORTS_PER_BYTE_2Y = 6_960n; // 3,480 per byte-year, two years = rent exempt
const ACCOUNT_OVERHEAD = 128n;
/** Spare bytes funded beyond the computed size: an underfunded mint fails the whole transaction. */
const SIZE_MARGIN = 8;
/** Token account: 165 + 1 type + 4 ImmutableOwner + 4 NonTransferableAccount. */
export const TOKEN_ACCOUNT_SPACE = 174;

const enc = new TextEncoder();
const u32 = (n: number) =>
  Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
function u64(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const addressEncoder = getAddressEncoder();
const key = (a: Address): Uint8Array => Uint8Array.from(addressEncoder.encode(a));
const borshString = (s: string) => {
  const b = enc.encode(s);
  return concat(u32(b.length), b);
};

export interface CredentialText {
  name: string;
  symbol: string;
  uri: string;
}

/** Bytes of the TokenMetadata extension for these strings (header + two keys + strings + empty list). */
export function metadataExtensionSize(t: CredentialText): number {
  const len = (s: string) => 4 + enc.encode(s).length;
  return 4 + 32 + 32 + len(t.name) + len(t.symbol) + len(t.uri) + 4;
}

export function mintRentLamports(t: CredentialText): bigint {
  const size = MINT_SPACE_AT_CREATE + metadataExtensionSize(t) + SIZE_MARGIN;
  return (BigInt(size) + ACCOUNT_OVERHEAD) * LAMPORTS_PER_BYTE_2Y;
}
export const tokenAccountRentLamports = () =>
  (BigInt(TOKEN_ACCOUNT_SPACE) + ACCOUNT_OVERHEAD) * LAMPORTS_PER_BYTE_2Y;
/** What one credential costs the hot key in rent (fees come on top, about 5,000 lamports a signature). */
export const credentialCostLamports = (t: CredentialText) =>
  mintRentLamports(t) + tokenAccountRentLamports();

export const signerMeta = (signer: TransactionSigner, writable: boolean) => ({
  address: signer.address,
  role: writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER,
  signer,
});
const w = (a: Address) => ({ address: a, role: AccountRole.WRITABLE });
const r = (a: Address) => ({ address: a, role: AccountRole.READONLY });

export function createAccountIx(
  payer: TransactionSigner,
  newAccount: TransactionSigner,
  lamports: bigint,
  space: number,
): Instruction {
  return {
    programAddress: SYSTEM_PROGRAM,
    accounts: [signerMeta(payer, true), signerMeta(newAccount, true)],
    data: concat(u32(0), u64(lamports), u64(BigInt(space)), key(TOKEN_2022_PROGRAM)),
  } as Instruction;
}

export const initNonTransferableIx = (mint: Address): Instruction => ({
  programAddress: TOKEN_2022_PROGRAM,
  accounts: [w(mint)],
  data: Uint8Array.of(TAG.initializeNonTransferableMint),
});

/** MetadataPointer: no authority (immutable), metadata lives in the mint itself. */
export const initMetadataPointerIx = (mint: Address): Instruction => ({
  programAddress: TOKEN_2022_PROGRAM,
  accounts: [w(mint)],
  data: concat(Uint8Array.of(TAG.metadataPointerExtension, 0), new Uint8Array(32), key(mint)),
});

export const initializeMint2Ix = (mint: Address, mintAuthority: Address): Instruction => ({
  programAddress: TOKEN_2022_PROGRAM,
  accounts: [w(mint)],
  data: concat(Uint8Array.of(TAG.initializeMint2, 0), key(mintAuthority), Uint8Array.of(0)),
});

export function initializeMetadataIx(
  mint: Address,
  updateAuthority: Address,
  mintAuthority: TransactionSigner,
  t: CredentialText,
): Instruction {
  return {
    programAddress: TOKEN_2022_PROGRAM,
    accounts: [w(mint), r(updateAuthority), r(mint), signerMeta(mintAuthority, false)],
    data: concat(
      METADATA_INITIALIZE,
      borshString(t.name),
      borshString(t.symbol),
      borshString(t.uri),
    ),
  } as Instruction;
}

export const mintToCheckedIx = (
  mint: Address,
  tokenAccount: Address,
  mintAuthority: TransactionSigner,
): Instruction =>
  ({
    programAddress: TOKEN_2022_PROGRAM,
    accounts: [w(mint), w(tokenAccount), signerMeta(mintAuthority, false)],
    data: concat(Uint8Array.of(TAG.mintToChecked), u64(1n), Uint8Array.of(0)),
  }) as Instruction;

/** SetAuthority(MintTokens -> none): supply stays 1 forever. */
export const dropMintAuthorityIx = (
  mint: Address,
  currentAuthority: TransactionSigner,
): Instruction =>
  ({
    programAddress: TOKEN_2022_PROGRAM,
    accounts: [w(mint), signerMeta(currentAuthority, false)],
    data: Uint8Array.of(TAG.setAuthority, 0, 0),
  }) as Instruction;
