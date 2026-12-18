// Owned by workstream: solana-extras. The real ChainPort for credentials: builds the one mint
// transaction (see token2022.ts for the order), signs with the platform hot key and the derived
// mint key, sends it and waits for confirmation.
import { getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
} from "@solana-program/token";
import {
  type Address,
  appendTransactionMessageInstructions,
  createTransactionMessage,
  type KeyPairSigner,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { getHotKey } from "../lib/solana/hot-key";
import { confirmSignature, getRpc, latestBlockhash, type Rpc, sendSigned } from "../lib/solana/rpc";
import type { ChainPort } from "./credentials";
import {
  createAccountIx,
  dropMintAuthorityIx,
  initializeMetadataIx,
  initializeMint2Ix,
  initMetadataPointerIx,
  initNonTransferableIx,
  MINT_SPACE_AT_CREATE,
  mintRentLamports,
  mintToCheckedIx,
  TOKEN_2022_PROGRAM,
  type CredentialText,
} from "./token2022";

const PRIORITY_MICRO_LAMPORTS = 1_000;

/** The unsigned-then-signed mint transaction. Exported so a test can inspect it without sending. */
export async function buildMintTransaction(args: {
  rpc: Pick<Rpc, "getLatestBlockhash">;
  hot: KeyPairSigner;
  mint: KeyPairSigner;
  wallet: Address;
  text: CredentialText;
  blockhash: Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0];
}) {
  const { hot, mint, wallet, text } = args;
  const [ata] = await findAssociatedTokenPda({
    owner: wallet,
    mint: mint.address,
    tokenProgram: TOKEN_2022_PROGRAM,
  });
  const message = pipe(
    createTransactionMessage({ version: "legacy" }),
    (m) => setTransactionMessageFeePayerSigner(hot, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(args.blockhash, m),
    (m) =>
      appendTransactionMessageInstructions(
        [
          getSetComputeUnitPriceInstruction({ microLamports: PRIORITY_MICRO_LAMPORTS }),
          createAccountIx(hot, mint, mintRentLamports(text), MINT_SPACE_AT_CREATE),
          initNonTransferableIx(mint.address),
          initMetadataPointerIx(mint.address),
          initializeMint2Ix(mint.address, hot.address),
          initializeMetadataIx(mint.address, hot.address, hot, text),
          getCreateAssociatedTokenIdempotentInstruction({
            payer: hot,
            ata,
            owner: wallet,
            mint: mint.address,
            tokenProgram: TOKEN_2022_PROGRAM,
          }),
          mintToCheckedIx(mint.address, ata, hot),
          dropMintAuthorityIx(mint.address, hot),
        ],
        m,
      ),
  );
  return { message, ata, signed: () => signTransactionMessageWithSigners(message) };
}

export function realChain(env: Pick<Env, "RPC_URL" | "HOT_KEY">): ChainPort {
  const rpc = getRpc(env);
  return {
    async accountExists(addr) {
      try {
        const { value } = await rpc
          .getAccountInfo(addr, { encoding: "base64", commitment: "confirmed" })
          .send();
        return value !== null;
      } catch {
        throw new ApiException("upstream_unavailable", "Could not reach Solana, try again");
      }
    },
    async hotLamports() {
      const hot = await getHotKey(env);
      try {
        return (await rpc.getBalance(hot.address, { commitment: "confirmed" }).send()).value;
      } catch {
        throw new ApiException("upstream_unavailable", "Could not reach Solana, try again");
      }
    },
    async mint({ wallet, mint, text }) {
      const hot = await getHotKey(env);
      const blockhash = await latestBlockhash(rpc);
      const built = await buildMintTransaction({ rpc, hot, mint, wallet, text, blockhash });
      const signed = await built.signed();
      const signature = await sendSigned(rpc, signed, "Credential mint");
      // Past this point the mint may land even if confirming fails; a plain Error (not ApiException)
      // keeps the budget spent and the next claim attempt checks the chain first.
      if (!(await confirmSignature(rpc, signature)))
        throw new Error("credential mint not confirmed in time");
      return signature;
    },
  };
}
