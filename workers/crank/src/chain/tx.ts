// Build, size-check, sign and encode a crank transaction (legacy format, like the old crank).
import { getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createKeyPairSignerFromBytes,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getTransactionEncoder,
  type Instruction,
  type KeyPairSigner,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
} from "@solana/kit";
import { ConfigError } from "./errors";
import type { Blockhash } from "./ports";

/** Small priority fee so crank transactions land when devnet is busy (old crank: 20,000 micro-lamports). */
export const PRIORITY_MICRO_LAMPORTS = 20_000n;
/** Solana's packet limit for a transaction. */
export const MAX_TX_BYTES = 1232;

const lifetime = (b: Blockhash) => ({
  blockhash: b.blockhash as never,
  lastValidBlockHeight: b.lastValidBlockHeight,
});
const withPriority = (ixs: readonly Instruction[]) => [
  getSetComputeUnitPriceInstruction({ microLamports: PRIORITY_MICRO_LAMPORTS }),
  ...ixs,
];

/** Size of the transaction on the wire, signatures included, without signing it. */
export function txSize(feePayer: string, ixs: readonly Instruction[]): number {
  const message = pipe(
    createTransactionMessage({ version: "legacy" }),
    (m) => setTransactionMessageFeePayer(feePayer as Address, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: "11111111111111111111111111111111" as never, lastValidBlockHeight: 0n },
        m,
      ),
    (m) => appendTransactionMessageInstructions(withPriority(ixs), m),
  );
  return getTransactionEncoder().encode(compileTransaction(message)).length;
}

let cachedSigner: { raw: string; signer: Promise<KeyPairSigner> } | undefined;

/** The ops signer, parsed once per isolate. Errors never quote the secret. */
export function opsSigner(raw: string | undefined): Promise<KeyPairSigner> {
  if (!raw) return Promise.reject(new ConfigError("OPS_KEY is not set"));
  if (cachedSigner?.raw !== raw) {
    const signer = (async () => {
      let bytes: Uint8Array;
      try {
        bytes = Uint8Array.from(JSON.parse(raw) as number[]);
      } catch {
        throw new ConfigError("OPS_KEY is not a JSON array of 64 bytes");
      }
      try {
        return await createKeyPairSignerFromBytes(bytes);
      } catch {
        throw new ConfigError("OPS_KEY is not a valid key pair");
      }
    })();
    cachedSigner = { raw, signer };
    signer.catch(() => {
      if (cachedSigner?.signer === signer) cachedSigner = undefined;
    });
  }
  return cachedSigner.signer;
}

export async function signTx(
  signer: KeyPairSigner,
  ixs: readonly Instruction[],
  blockhash: Blockhash,
): Promise<{ wire: string; signature: string }> {
  const message = pipe(
    createTransactionMessage({ version: "legacy" }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime(blockhash), m),
    (m) => appendTransactionMessageInstructions(withPriority(ixs), m),
  );
  const tx = await signTransactionMessageWithSigners(message);
  return { wire: getBase64EncodedWireTransaction(tx), signature: getSignatureFromTransaction(tx) };
}
