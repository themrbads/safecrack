// Owned by workstream: platform-core. Play-USDC faucet, ported from ops/server.mjs. The hot key
// *transfers* from its own token account (funded by scripts/platform-hot-key.mjs) instead of
// minting, so this Worker never holds the mint authority.
import { getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import {
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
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
import type { Env } from "../env";
import { ApiException } from "../errors";
import { log } from "../log";
import { rateLimit, refundLimit } from "../rate-limit";
import { confirmSignature, latestBlockhash, type Rpc, sendSigned } from "../solana/rpc";
import { guardSpend } from "./budget";
import { MINT, USDC, USDC_DECIMALS } from "./deployment";
import { ownerTokenAccount, tokenAmount } from "./reads";
import { PRIORITY_MICRO_LAMPORTS } from "./tickets";
import { recordFaucetClaim } from "../../leaderboards/flags";

export const FAUCET_AMOUNT = 50 * USDC;
/** Only top up wallets that are running low. */
export const FAUCET_MAX_BALANCE = 25 * USDC;
export const FAUCET_COOLDOWN_SECS = 10 * 60;
/** Per network address; generous because mobile carriers share IPs (CGNAT). */
export const FAUCET_PER_IP_PER_HOUR = 20;

export interface FaucetResult {
  signature: string;
  amount: number;
  confirmed: boolean;
}

export async function runFaucet(
  env: Env,
  rpc: Rpc,
  hot: KeyPairSigner,
  owner: Address,
  ip: string,
): Promise<FaucetResult> {
  if (owner === hot.address) throw new ApiException("bad_request", "bad owner");
  // Limits come before any RPC read, wallet first so a wallet in cooldown doesn't use up its
  // network's quota. The wallet's slot is given back whenever no play-USDC was sent, so naming
  // someone else's wallet can't lock them out (it can only send them play-USDC).
  const walletKey = `faucet:wallet:${owner}`;
  await rateLimit(env, walletKey, 1, FAUCET_COOLDOWN_SECS, "Try again in a few minutes");
  let sent = false;
  let budgetSpent = false;
  try {
    await rateLimit(
      env,
      `faucet:ip:${ip}`,
      FAUCET_PER_IP_PER_HOUR,
      3600,
      "Too many faucet requests from this network, try later",
    );
    const ata = await ownerTokenAccount(owner);
    const existing = await tokenAmount(rpc, ata);
    if (existing !== null && existing >= BigInt(FAUCET_MAX_BALANCE)) {
      throw new ApiException("bad_request", "You still have play-USDC");
    }
    await guardSpend(env, rpc, hot.address, "faucet");
    budgetSpent = true;

    const source = await ownerTokenAccount(hot.address);
    const blockhash = await latestBlockhash(rpc);
    const message = pipe(
      createTransactionMessage({ version: "legacy" }),
      (m) => setTransactionMessageFeePayerSigner(hot, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) =>
        appendTransactionMessageInstructions(
          [
            getSetComputeUnitPriceInstruction({ microLamports: PRIORITY_MICRO_LAMPORTS }),
            getCreateAssociatedTokenIdempotentInstruction({ payer: hot, ata, owner, mint: MINT }),
            getTransferCheckedInstruction({
              source,
              mint: MINT,
              destination: ata,
              authority: hot,
              amount: BigInt(FAUCET_AMOUNT),
              decimals: USDC_DECIMALS,
            }),
          ],
          m,
        ),
    );
    const signed = await signTransactionMessageWithSigners(message);
    const signature = await sendSigned(rpc, signed, "Faucet");
    // From here the transfer may land even if confirming fails, so keep the cooldown.
    sent = true;
    // Same-network check for wash-tail links (workstream: leaderboards). Never throws.
    await recordFaucetClaim(env, owner, ip);
    const confirmed = await confirmSignature(rpc, signature);
    log("info", "faucet", { owner, signature, confirmed });
    return { signature, amount: FAUCET_AMOUNT, confirmed };
  } catch (err) {
    if (!sent) {
      await refundLimit(env, walletKey);
      if (budgetSpent) await refundLimit(env, "budget:faucet");
    }
    throw err;
  }
}
